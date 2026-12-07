import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type {
  RackLevel,
  RouteResult,
  SkuDefinition,
  SlotId,
  SlotState,
  WarehouseTopology,
} from '@/engine/types'
import type { CameraMode, SlotOverlayMode, SlotScreenProjection } from '@/stores/wmsStore'
import { WarehouseInterior } from './warehouseInterior'
import { WarehouseShell } from './warehouseShell'
import { YardEnvironment } from './yardEnvironment'

export interface SceneControllerCallbacks {
  readonly onSlotSelected: (slotId: SlotId | null) => void
  readonly onProjectionUpdated: (projection: SlotScreenProjection | null) => void
  readonly onTelemetryUpdated: (fps: number, drawCalls: number) => void
}

export interface SceneSyncPayload {
  readonly slots: readonly SlotState[]
  readonly overlayMode: SlotOverlayMode
  readonly skuVelocity: Readonly<Record<string, number>>
  readonly getSkuById: (skuId: string) => SkuDefinition | undefined
  readonly selectedSlotId: SlotId | null
  readonly visibleLevels: readonly RackLevel[]
}

/**
 * Architectural Prologis / GLP Industrial Warehouse 3D Digital Twin Controller:
 * - True PBR IBL environment via RoomEnvironment + PMREMGenerator (environmentIntensity = 0.72)
 * - Clean cold slate-blue atmosphere (#0E1624) with crisp linear horizon fog (zero muddy dark green)
 * - Three-point architectural lighting with hub-fitted dynamic PCFShadowMap frustums
 * - Analytical golden 3/4 architectural framing (39.5° elevation, 39° azimuth) optically centered
 *   in the safe zone across all 5 hubs (JP-TYO..JP-SPK) and both 1440×900 & 1280×720 viewports
 * - Perspective <-> 2D Orthographic smooth switching, isolated slot raycasting & 3D re-slot pulse
 */
export class WarehouseSceneController {
  private readonly container: HTMLElement
  private readonly callbacks: SceneControllerCallbacks
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  private readonly envRenderTarget: THREE.WebGLRenderTarget
  private readonly perspectiveCamera: THREE.PerspectiveCamera
  private readonly orthoCamera: THREE.OrthographicCamera
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera
  private readonly controls: OrbitControls

  private readonly sunLight: THREE.DirectionalLight
  private readonly skyFillLight: THREE.DirectionalLight
  private readonly interiorLightsGroup = new THREE.Group()

  private readonly raycaster = new THREE.Raycaster()
  private readonly pointerNdc = new THREE.Vector2()
  private readonly projectedVec = new THREE.Vector3()

  private yard: YardEnvironment | null = null
  private shell: WarehouseShell | null = null
  private interior: WarehouseInterior | null = null
  private currentTopology: WarehouseTopology | null = null

  private cameraMode: CameraMode = 'perspective'
  private cutawayEnabled = true
  private performanceMode = false
  private isPlaying = true
  private playbackSpeed = 5
  private selectedSlotId: SlotId | null = null
  private active = false
  private needsReframeOnValidSize = false

  private transitionAlpha = 1
  private readonly camFromPos = new THREE.Vector3()
  private readonly camToPos = new THREE.Vector3()
  private readonly targetFrom = new THREE.Vector3()
  private readonly targetTo = new THREE.Vector3()

  private pointerDownX = 0
  private pointerDownY = 0
  private pointerMoved = false

  private rafId: number | null = null
  private lastFrameTime = 0
  private fpsAccumTime = 0
  private fpsFrameCount = 0
  private lastDrawCalls = 0
  private disposed = false

  private readonly resizeObserver: ResizeObserver

  public constructor(container: HTMLElement, callbacks: SceneControllerCallbacks) {
    this.container = container
    this.callbacks = callbacks

    const fallbackW = typeof window !== 'undefined' ? Math.max(1, window.innerWidth) : 1440
    const fallbackH = typeof window !== 'undefined' ? Math.max(1, window.innerHeight) : 900
    const width = container.clientWidth >= 10 ? container.clientWidth : fallbackW
    const height = container.clientHeight >= 10 ? container.clientHeight : fallbackH
    const aspect = width / height

    // Clean cold slate-blue atmosphere & crisp linear horizon fog (keeps entire warehouse + apron 100% sharp)
    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x0e1624)
    this.scene.fog = new THREE.Fog(0x0e1624, 175, 410)

    this.perspectiveCamera = new THREE.PerspectiveCamera(40, aspect, 0.5, 650)
    this.orthoCamera = new THREE.OrthographicCamera(-50 * aspect, 50 * aspect, 50, -50, 0.5, 400)
    this.activeCamera = this.perspectiveCamera

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(width, height)
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.18
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    container.appendChild(this.renderer.domElement)

    // True PBR Studio Environment Map via RoomEnvironment + PMREMGenerator
    const pmremGenerator = new THREE.PMREMGenerator(this.renderer)
    const roomEnv = new RoomEnvironment()
    this.envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04)
    this.scene.environment = this.envRenderTarget.texture
    this.scene.environmentIntensity = 0.72
    roomEnv.dispose()
    pmremGenerator.dispose()

    // Three-Point Architectural Illumination
    const hemiLight = new THREE.HemisphereLight(0xc2d8f5, 0x1e293b, 0.92)
    hemiLight.position.set(0, 80, 0)
    this.scene.add(hemiLight)

    // Soft cool-white architectural key light casting tightly-fitted PCF soft shadows
    this.sunLight = new THREE.DirectionalLight(0xf2f7ff, 2.35)
    this.sunLight.position.set(82, 92, 68)
    this.sunLight.castShadow = true
    this.sunLight.shadow.mapSize.set(2048, 2048)
    this.sunLight.shadow.camera.near = 15
    this.sunLight.shadow.camera.far = 220
    this.sunLight.shadow.camera.left = -64
    this.sunLight.shadow.camera.right = 64
    this.sunLight.shadow.camera.top = 48
    this.sunLight.shadow.camera.bottom = -48
    this.sunLight.shadow.bias = -0.00045
    this.sunLight.shadow.normalBias = 0.045
    this.sunLight.shadow.radius = 2.0
    this.scene.add(this.sunLight)
    this.scene.add(this.sunLight.target)

    // Cool sky fill light from opposite NW for crisp architectural bevel & racking definition
    this.skyFillLight = new THREE.DirectionalLight(0x93c5fd, 0.48)
    this.skyFillLight.position.set(-68, 54, -58)
    this.scene.add(this.skyFillLight)
    this.scene.add(this.skyFillLight.target)

    this.scene.add(this.interiorLightsGroup)

    this.controls = new OrbitControls(this.activeCamera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.065
    this.controls.maxPolarAngle = Math.PI * 0.45
    this.controls.minDistance = 14
    this.controls.maxDistance = 195
    this.controls.enabled = false

    this.resizeObserver = new ResizeObserver(() => {
      this.handleResize()
    })
    this.resizeObserver.observe(container)

    this.lastFrameTime = performance.now()
    this.startLoop()
  }

  public setActive(isActive: boolean): void {
    if (this.active === isActive) {
      return
    }
    this.active = isActive
    this.controls.enabled = isActive
    if (isActive) {
      this.bindPointerEvents()
      this.handleResize()
      this.lastFrameTime = performance.now()
      if (this.selectedSlotId) {
        this.callbacks.onProjectionUpdated(this.projectSlotToScreen(this.selectedSlotId))
      }
    } else {
      this.unbindPointerEvents()
    }
  }

  public loadHub(topology: WarehouseTopology, sync: SceneSyncPayload): void {
    if (this.yard) {
      this.scene.remove(this.yard.group)
      this.yard.dispose()
      this.yard = null
    }
    if (this.shell) {
      this.scene.remove(this.shell.group)
      this.shell.dispose()
      this.shell = null
    }
    if (this.interior) {
      this.scene.remove(this.interior.group)
      this.interior.dispose()
      this.interior = null
    }

    this.currentTopology = topology
    this.selectedSlotId = sync.selectedSlotId

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const heightM = topology.clearHeightYMm / 1000
    const cx = lenM / 2
    const cz = depthM / 2

    // Dynamically fit sunLight shadow frustum to active hub footprint + outer loading dock aprons
    this.fitSunShadowFrustum(lenM, depthM, heightM)

    // Aim NW cool architectural fill light cleanly at active warehouse center
    this.skyFillLight.position.set(cx - Math.max(48, lenM * 0.8), 54, cz - Math.max(38, depthM * 1.6))
    this.skyFillLight.target.position.set(cx, 0, cz)
    this.skyFillLight.target.updateMatrixWorld()

    // Broad cool-white high-bay overhead interior LED illumination across the rack hall
    this.interiorLightsGroup.clear()
    const highBayXs = [lenM * 0.22, lenM * 0.5, lenM * 0.78]
    const bayLightRange = Math.max(58, lenM * 0.85)
    for (const lx of highBayXs) {
      const bayLight = new THREE.PointLight(0xf4f8ff, 50, bayLightRange, 1.25)
      bayLight.position.set(lx, heightM - 0.85, cz)
      this.interiorLightsGroup.add(bayLight)
    }

    this.yard = new YardEnvironment(topology)
    this.yard.setVisible(!this.performanceMode)
    this.scene.add(this.yard.group)

    this.shell = new WarehouseShell(topology)
    this.scene.add(this.shell.group)

    this.interior = new WarehouseInterior(topology, sync.slots)
    this.interior.setVisibleLevels(sync.visibleLevels)
    this.interior.syncSlots(
      sync.slots,
      sync.overlayMode,
      sync.skuVelocity,
      sync.getSkuById,
      sync.selectedSlotId,
    )
    this.scene.add(this.interior.group)

    this.frameCameraToTopology(topology, this.cameraMode, false)
  }

  /**
   * Tightly projects the active hub's building + outer West/East dock bays and semi-trucks
   * into sunLight's orthographic shadow camera space so every 2048×2048 shadow texel delivers
   * crisp, artifact-free architectural shadows from JP-TYO down to JP-FUK/JP-SPK.
   */
  private fitSunShadowFrustum(lenM: number, depthM: number, heightM: number): void {
    const cx = lenM / 2
    const cz = depthM / 2
    const lightDist = Math.max(76, Math.max(lenM, depthM) * 1.15)

    this.sunLight.position.set(cx + lightDist * 0.52, lightDist * 0.86, cz + lightDist * 0.45)
    this.sunLight.target.position.set(cx, 0, cz)
    this.sunLight.updateMatrixWorld(true)
    this.sunLight.target.updateMatrixWorld(true)

    const shadowCam = this.sunLight.shadow.camera
    shadowCam.position.copy(this.sunLight.position)
    shadowCam.up.set(0, 1, 0)
    shadowCam.lookAt(this.sunLight.target.position)
    shadowCam.updateMatrixWorld(true)

    const invLightMat = new THREE.Matrix4().copy(shadowCam.matrixWorld).invert()
    const corner = new THREE.Vector3()

    const minX = -26
    const maxX = lenM + 26
    const minY = -0.35
    const maxY = heightM + 0.6
    const minZ = -10
    const maxZ = depthM + 10

    let lsMinX = Infinity
    let lsMaxX = -Infinity
    let lsMinY = Infinity
    let lsMaxY = -Infinity
    let lsMinZ = Infinity
    let lsMaxZ = -Infinity

    for (const x of [minX, maxX]) {
      for (const y of [minY, maxY]) {
        for (const z of [minZ, maxZ]) {
          corner.set(x, y, z).applyMatrix4(invLightMat)
          if (corner.x < lsMinX) lsMinX = corner.x
          if (corner.x > lsMaxX) lsMaxX = corner.x
          if (corner.y < lsMinY) lsMinY = corner.y
          if (corner.y > lsMaxY) lsMaxY = corner.y
          if (corner.z < lsMinZ) lsMinZ = corner.z
          if (corner.z > lsMaxZ) lsMaxZ = corner.z
        }
      }
    }

    const padXY = 2.5
    shadowCam.left = lsMinX - padXY
    shadowCam.right = lsMaxX + padXY
    shadowCam.bottom = lsMinY - padXY
    shadowCam.top = lsMaxY + padXY
    shadowCam.near = Math.max(5, -lsMaxZ - 6)
    shadowCam.far = Math.max(shadowCam.near + 45, -lsMinZ + 12)
    shadowCam.updateProjectionMatrix()
  }

  public syncInterior(sync: SceneSyncPayload): void {
    this.selectedSlotId = sync.selectedSlotId
    if (!this.interior) return
    this.interior.setVisibleLevels(sync.visibleLevels)
    this.interior.syncSlots(
      sync.slots,
      sync.overlayMode,
      sync.skuVelocity,
      sync.getSkuById,
      sync.selectedSlotId,
    )
    if (this.active) {
      this.callbacks.onProjectionUpdated(
        this.selectedSlotId ? this.projectSlotToScreen(this.selectedSlotId) : null,
      )
    }
  }

  public triggerReslotHighlight(movedSlotIds?: readonly SlotId[]): void {
    this.interior?.triggerReslotHighlight(movedSlotIds)
  }

  public updateRoutes(
    optimalRoute: RouteResult | null,
    baselineRoute: RouteResult | null,
    showBaseline: boolean,
  ): void {
    this.interior?.updateRoutes(optimalRoute, baselineRoute, showBaseline)
  }

  public setCameraMode(mode: CameraMode): void {
    if (this.cameraMode === mode) return
    this.cameraMode = mode
    if (this.currentTopology) {
      this.frameCameraToTopology(this.currentTopology, mode, true)
    }
  }

  public setCutawayEnabled(enabled: boolean): void {
    this.cutawayEnabled = enabled
  }

  public setPerformanceMode(enabled: boolean): void {
    this.performanceMode = enabled
    this.yard?.setVisible(!enabled)
  }

  public setPlaybackState(isPlaying: boolean, speed: number): void {
    this.isPlaying = isPlaying
    this.playbackSpeed = speed
  }

  public getDrawCalls(): number {
    return this.lastDrawCalls
  }

  public capturePngDataUrl(): string {
    this.renderer.render(this.scene, this.activeCamera)
    return this.renderer.domElement.toDataURL('image/png')
  }

  public projectSlotToScreen(slotId: SlotId): SlotScreenProjection | null {
    if (!this.interior) return null
    const worldPos = this.interior.getSlotWorldCenter(slotId)
    if (!worldPos) return null
    this.projectedVec.copy(worldPos)
    this.projectedVec.project(this.activeCamera)

    const width = this.container.clientWidth
    const height = this.container.clientHeight
    const visible =
      this.projectedVec.z >= -1 &&
      this.projectedVec.z <= 1 &&
      this.projectedVec.x >= -1.15 &&
      this.projectedVec.x <= 1.15 &&
      this.projectedVec.y >= -1.15 &&
      this.projectedVec.y <= 1.15

    return {
      x: ((this.projectedVec.x + 1) * 0.5) * width,
      y: ((1 - this.projectedVec.y) * 0.5) * height,
      visible,
    }
  }

  private frameCameraToTopology(
    topology: WarehouseTopology,
    mode: CameraMode,
    animate: boolean,
  ): void {
    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const heightM = topology.clearHeightYMm / 1000
    const cx = lenM / 2
    const cz = depthM / 2

    const hasValidContainerSize =
      this.container.clientWidth >= 10 && this.container.clientHeight >= 10
    this.needsReframeOnValidSize = !hasValidContainerSize

    const fallbackW = typeof window !== 'undefined' ? Math.max(1, window.innerWidth) : 1440
    const fallbackH = typeof window !== 'undefined' ? Math.max(1, window.innerHeight) : 900
    const width = hasValidContainerSize ? this.container.clientWidth : fallbackW
    const height = hasValidContainerSize ? this.container.clientHeight : fallbackH
    const aspect = width / height

    if (mode === 'ortho2d') {
      // Include outer West/East loading docks & parked/reversing semi-trucks 100% uncropped in 2D Ortho
      const spanX = lenM * 0.5 + 23.0
      const spanZ = depthM * 0.86
      const halfH = Math.max(spanZ, spanX / Math.max(0.5, aspect))
      const halfW = halfH * aspect
      this.orthoCamera.left = -halfW
      this.orthoCamera.right = halfW
      this.orthoCamera.top = halfH
      this.orthoCamera.bottom = -halfH
      this.orthoCamera.zoom = 1
      this.orthoCamera.up.set(0, 1, 0)
      this.orthoCamera.position.set(cx, 115, cz + 0.05)
      this.orthoCamera.lookAt(cx, 0, cz)
      this.orthoCamera.updateProjectionMatrix()

      this.activeCamera = this.orthoCamera
      this.controls.object = this.orthoCamera
      this.controls.target.set(cx, 0, cz)
      this.controls.enableRotate = false
      this.controls.enablePan = true
      this.controls.minZoom = 0.55
      this.controls.maxZoom = 4.5
      this.controls.update()
      this.transitionAlpha = 1
      return
    }

    this.perspectiveCamera.aspect = aspect
    this.perspectiveCamera.up.set(0, 1, 0)
    this.perspectiveCamera.updateProjectionMatrix()

    // Analytical Golden 3/4 Architectural Framing (39.5° elevation pitch, 39° front-right azimuth)
    // Optically centers the cutaway warehouse inside the safe zone (between 44px top HUD & 48px bottom dock)
    // across all 5 hubs (JP-TYO..JP-SPK) and both 1440×900 & 1280×720 widescreen aspect ratios.
    const elevRad = (39.5 * Math.PI) / 180
    const azimRad = (39.0 * Math.PI) / 180
    const viewDir = new THREE.Vector3(
      Math.cos(elevRad) * Math.sin(azimRad),
      Math.sin(elevRad),
      Math.cos(elevRad) * Math.cos(azimRad),
    ).normalize()
    const horizRight = new THREE.Vector3(Math.cos(azimRad), 0, -Math.sin(azimRad))
    const horizBack = new THREE.Vector3(-Math.sin(azimRad), 0, -Math.cos(azimRad))

    const tanV = Math.tan((this.perspectiveCamera.fov * Math.PI) / 360)
    const tanH = tanV * aspect
    const bldgCorners: THREE.Vector3[] = []
    for (const x of [0, lenM]) {
      for (const y of [0, heightM]) {
        for (const z of [0, depthM]) {
          bldgCorners.push(new THREE.Vector3(x, y, z))
        }
      }
    }

    const probeCam = this.perspectiveCamera.clone()
    const desiredTarget = new THREE.Vector3(cx, 2.0, cz)
    let dist = Math.max(lenM, depthM * 1.6) * 1.42
    const projCorner = new THREE.Vector3()

    for (let iter = 0; iter < 4; iter += 1) {
      probeCam.position.copy(desiredTarget).addScaledVector(viewDir, dist)
      probeCam.lookAt(desiredTarget)
      probeCam.updateMatrixWorld(true)

      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (let i = 0; i < bldgCorners.length; i += 1) {
        projCorner.copy(bldgCorners[i]!).project(probeCam)
        if (projCorner.x < minX) minX = projCorner.x
        if (projCorner.x > maxX) maxX = projCorner.x
        if (projCorner.y < minY) minY = projCorner.y
        if (projCorner.y > maxY) maxY = projCorner.y
      }

      const scaleNeeded = Math.max((maxX - minX) / (2 * 0.68), (maxY - minY) / (2 * 0.66))
      dist *= scaleNeeded

      // Center optically horizontally (0) and slightly above vertical center (+0.02) for 48px dock clearance
      const midX = (minX + maxX) * 0.5
      const midY = (minY + maxY) * 0.5 - 0.02
      desiredTarget.addScaledVector(horizRight, midX * dist * tanH * 0.85)
      desiredTarget.addScaledVector(horizBack, ((midY * dist * tanV) / Math.sin(elevRad)) * 0.85)
    }

    const desiredPos = desiredTarget.clone().addScaledVector(viewDir, dist)

    this.activeCamera = this.perspectiveCamera
    this.controls.object = this.perspectiveCamera
    this.controls.enableRotate = true
    this.controls.enablePan = true

    if (animate) {
      this.camFromPos.copy(this.perspectiveCamera.position)
      this.camToPos.copy(desiredPos)
      this.targetFrom.copy(this.controls.target)
      this.targetTo.copy(desiredTarget)
      this.transitionAlpha = 0
    } else {
      this.perspectiveCamera.position.copy(desiredPos)
      this.controls.target.copy(desiredTarget)
      this.controls.update()
      this.transitionAlpha = 1
    }
  }

  public handleResize(): void {
    if (this.disposed) return
    if (this.container.clientWidth < 10 || this.container.clientHeight < 10) return

    const width = this.container.clientWidth
    const height = this.container.clientHeight
    const aspect = width / height

    this.renderer.setSize(width, height)
    this.perspectiveCamera.aspect = aspect
    this.perspectiveCamera.updateProjectionMatrix()

    if (this.currentTopology) {
      if (this.needsReframeOnValidSize) {
        this.frameCameraToTopology(this.currentTopology, this.cameraMode, false)
        return
      }
      const lenM = this.currentTopology.totalLengthXMm / 1000
      const depthM = this.currentTopology.totalDepthZMm / 1000
      const halfH = Math.max(depthM * 0.86, (lenM * 0.5 + 23.0) / Math.max(0.5, aspect))
      const halfW = halfH * aspect
      this.orthoCamera.left = -halfW
      this.orthoCamera.right = halfW
      this.orthoCamera.top = halfH
      this.orthoCamera.bottom = -halfH
      this.orthoCamera.updateProjectionMatrix()
    }
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.pointerDownX = event.clientX
    this.pointerDownY = event.clientY
    this.pointerMoved = false
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (Math.hypot(event.clientX - this.pointerDownX, event.clientY - this.pointerDownY) > 5) {
      this.pointerMoved = true
    }
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0 || this.pointerMoved || !this.interior || this.shell?.isSolidClosed()) {
      return
    }
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

    this.raycaster.setFromCamera(this.pointerNdc, this.activeCamera)
    const hits = this.raycaster.intersectObject(this.interior.pickableSlotsMesh, false)

    for (let i = 0; i < hits.length; i += 1) {
      const hit = hits[i]
      if (hit && hit.instanceId !== undefined) {
        const slot = this.interior.getSlotByInstanceId(hit.instanceId)
        if (slot) {
          this.selectedSlotId = slot.slotId
          this.callbacks.onSlotSelected(slot.slotId)
          this.callbacks.onProjectionUpdated(this.projectSlotToScreen(slot.slotId))
          return
        }
      }
    }

    if (this.selectedSlotId !== null) {
      this.selectedSlotId = null
      this.callbacks.onSlotSelected(null)
      this.callbacks.onProjectionUpdated(null)
    }
  }

  private bindPointerEvents(): void {
    const dom = this.renderer.domElement
    dom.addEventListener('pointerdown', this.onPointerDown)
    dom.addEventListener('pointermove', this.onPointerMove)
    dom.addEventListener('pointerup', this.onPointerUp)
  }

  private unbindPointerEvents(): void {
    const dom = this.renderer.domElement
    dom.removeEventListener('pointerdown', this.onPointerDown)
    dom.removeEventListener('pointermove', this.onPointerMove)
    dom.removeEventListener('pointerup', this.onPointerUp)
  }

  private startLoop(): void {
    const tick = (now: number): void => {
      if (this.disposed) return
      this.rafId = requestAnimationFrame(tick)

      if (!this.active) {
        this.lastFrameTime = now
        return
      }

      const dt = Math.min(0.1, Math.max(0.001, (now - this.lastFrameTime) / 1000))
      this.lastFrameTime = now

      if (this.transitionAlpha < 1) {
        this.transitionAlpha = Math.min(1, this.transitionAlpha + dt * 3.5)
        const eased = 1 - (1 - this.transitionAlpha) ** 3
        this.perspectiveCamera.position.lerpVectors(this.camFromPos, this.camToPos, eased)
        this.controls.target.lerpVectors(this.targetFrom, this.targetTo, eased)
      }

      this.controls.update()

      if (this.yard) {
        this.yard.updateAnimation(dt, this.playbackSpeed, this.isPlaying)
      }

      if (this.shell) {
        const camDist = this.activeCamera.position.distanceTo(this.controls.target)
        this.shell.updateCutaway(this.cutawayEnabled, camDist, this.cameraMode, dt)
        if (this.yard) {
          this.shell.updateDockDoors(this.yard.getDockDoorStates(), dt)
        }
        if (this.interior) {
          this.interior.group.visible = !this.shell.isSolidClosed()
        }
      }

      this.interior?.updateAnimation(dt, this.playbackSpeed, this.isPlaying)

      this.renderer.render(this.scene, this.activeCamera)
      this.lastDrawCalls = this.renderer.info.render.calls

      if (this.selectedSlotId !== null) {
        this.callbacks.onProjectionUpdated(this.projectSlotToScreen(this.selectedSlotId))
      }

      this.fpsAccumTime += dt
      this.fpsFrameCount += 1
      if (this.fpsAccumTime >= 0.25) {
        const avgFps = Math.round(this.fpsFrameCount / this.fpsAccumTime)
        this.callbacks.onTelemetryUpdated(avgFps, this.lastDrawCalls)
        this.fpsAccumTime = 0
        this.fpsFrameCount = 0
      }
    }

    this.rafId = requestAnimationFrame(tick)
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.resizeObserver.disconnect()
    this.setActive(false)
    this.controls.dispose()

    this.yard?.dispose()
    this.shell?.dispose()
    this.interior?.dispose()
    this.envRenderTarget.dispose()
    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
  }
}
