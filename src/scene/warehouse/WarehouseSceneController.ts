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
 * - True PBR IBL environment via RoomEnvironment + PMREMGenerator (environmentIntensity = 0.65)
 * - Clean cold slate-blue atmosphere (#0E1624) with crisp linear horizon fog (zero muddy dark green)
 * - Three-point architectural lighting: cool-white PCFSoftShadowMap key + slate hemisphere + interior LED lights
 * - Locked golden 3/4 high architectural camera (~40° pitch, ~42° azimuth) centered in the 65% safe zone
 * - Perspective <-> 2D Orthographic smooth switching + isolated slot raycasting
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

    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)
    const aspect = width / height

    // Clean cold slate-blue atmosphere & crisp linear horizon fog (keeps warehouse 100% sharp!)
    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x0e1624)
    this.scene.fog = new THREE.Fog(0x0e1624, 150, 370)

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
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.16
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    container.appendChild(this.renderer.domElement)

    // True PBR Studio Environment Map via RoomEnvironment + PMREMGenerator (eliminates dead-black plastic look!)
    const pmremGenerator = new THREE.PMREMGenerator(this.renderer)
    const roomEnv = new RoomEnvironment()
    this.envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04)
    this.scene.environment = this.envRenderTarget.texture
    this.scene.environmentIntensity = 0.65
    roomEnv.dispose()
    pmremGenerator.dispose()

    // Three-Point Architectural Illumination
    const hemiLight = new THREE.HemisphereLight(0xb8d0f0, 0x1e293b, 0.85)
    hemiLight.position.set(0, 80, 0)
    this.scene.add(hemiLight)

    // Soft cool-white architectural key light casting artifact-free PCF soft shadows
    this.sunLight = new THREE.DirectionalLight(0xeef5ff, 2.25)
    this.sunLight.position.set(82, 92, 68)
    this.sunLight.castShadow = true
    this.sunLight.shadow.mapSize.set(2048, 2048)
    this.sunLight.shadow.camera.near = 15
    this.sunLight.shadow.camera.far = 260
    this.sunLight.shadow.camera.left = -74
    this.sunLight.shadow.camera.right = 74
    this.sunLight.shadow.camera.top = 58
    this.sunLight.shadow.camera.bottom = -58
    this.sunLight.shadow.bias = -0.00075
    this.sunLight.shadow.normalBias = 0.065
    this.scene.add(this.sunLight)
    this.scene.add(this.sunLight.target)

    // Subtle cool sky fill light from NW for crisp architectural bevel definition
    const skyFillLight = new THREE.DirectionalLight(0x93c5fd, 0.42)
    skyFillLight.position.set(-68, 52, -62)
    this.scene.add(skyFillLight)

    this.scene.add(this.interiorLightsGroup)

    this.controls = new OrbitControls(this.activeCamera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.075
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
    const cx = lenM / 2
    const cz = depthM / 2

    // Center shadow frustum around active warehouse + outer dock aprons
    this.sunLight.position.set(cx + 52, 86, cz + 46)
    this.sunLight.target.position.set(cx, 0, cz)
    this.sunLight.target.updateMatrixWorld()

    // Broad cool-white high-bay overhead interior LED illumination across the rack hall
    this.interiorLightsGroup.clear()
    const highBayXs = [lenM * 0.22, lenM * 0.5, lenM * 0.78]
    for (const lx of highBayXs) {
      const bayLight = new THREE.PointLight(0xf0f6ff, 44, 72, 1.28)
      bayLight.position.set(lx, topology.clearHeightYMm / 1000 - 0.9, cz)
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
    const cx = lenM / 2
    const cz = depthM / 2

    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    const aspect = width / height

    if (mode === 'ortho2d') {
      const spanX = lenM * 0.62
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

    // Golden 3/4 High Architectural Vantage (~40° elevation pitch, ~42° front-right azimuth)
    // Frames the entire cutaway steel warehouse & outer loading bays cleanly inside the 65% central safe zone
    const radius = Math.max(lenM, depthM * 1.55) * 1.44
    const elevRad = (40 * Math.PI) / 180
    const azimRad = (42 * Math.PI) / 180
    const horizR = radius * Math.cos(elevRad)

    const desiredPos = new THREE.Vector3(
      cx + horizR * Math.sin(azimRad),
      2.0 + radius * Math.sin(elevRad),
      cz + horizR * Math.cos(azimRad),
    )
    const desiredTarget = new THREE.Vector3(cx + 0.8, 1.8, cz + 0.6)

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
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    const aspect = width / height

    this.renderer.setSize(width, height)
    this.perspectiveCamera.aspect = aspect
    this.perspectiveCamera.updateProjectionMatrix()

    if (this.currentTopology) {
      const lenM = this.currentTopology.totalLengthXMm / 1000
      const depthM = this.currentTopology.totalDepthZMm / 1000
      const halfH = Math.max(depthM * 0.86, (lenM * 0.62) / Math.max(0.5, aspect))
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
    if (event.button !== 0 || this.pointerMoved || !this.interior) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

    this.raycaster.setFromCamera(this.pointerNdc, this.activeCamera)
    const hits = this.raycaster.intersectObject(this.interior.pickableSlotsMesh, false)

    if (hits.length > 0 && hits[0] && hits[0].instanceId !== undefined) {
      const slot = this.interior.getSlotByInstanceId(hits[0].instanceId)
      if (slot) {
        this.selectedSlotId = slot.slotId
        this.callbacks.onSlotSelected(slot.slotId)
        this.callbacks.onProjectionUpdated(this.projectSlotToScreen(slot.slotId))
        return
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
