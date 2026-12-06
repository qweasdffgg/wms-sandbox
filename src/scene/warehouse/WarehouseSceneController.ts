import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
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
 * V2 L2 Realistic 3D Warehouse Digital Twin Controller:
 * - PCFSoftShadowMap real-time directional sun shadows + ACESFilmicToneMapping
 * - Warm-white high-bay interior point lights + twilight industrial sky hemisphere
 * - Perspective <-> 2D Orthographic smooth switching
 * - Raycast isolated strictly to pickable rack slots
 * - Clean visibility/pause lifecycle when L1 MapLibre map is active
 */
export class WarehouseSceneController {
  private readonly container: HTMLElement
  private readonly callbacks: SceneControllerCallbacks
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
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

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x111827)
    this.scene.fog = new THREE.FogExp2(0x111827, 0.00145)

    this.perspectiveCamera = new THREE.PerspectiveCamera(44, aspect, 0.4, 720)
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
    this.renderer.toneMappingExposure = 1.35
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    container.appendChild(this.renderer.domElement)

    // Twilight / Dusk Industrial Illumination + Crisp PCF Soft Shadows
    const hemiLight = new THREE.HemisphereLight(0xc2dbfa, 0x2a364a, 1.32)
    hemiLight.position.set(0, 75, 0)
    this.scene.add(hemiLight)

    this.sunLight = new THREE.DirectionalLight(0xfff0db, 2.35)
    this.sunLight.position.set(95, 78, 64)
    this.sunLight.castShadow = true
    this.sunLight.shadow.mapSize.set(2048, 2048)
    this.sunLight.shadow.camera.near = 10
    this.sunLight.shadow.camera.far = 260
    this.sunLight.shadow.camera.left = -82
    this.sunLight.shadow.camera.right = 82
    this.sunLight.shadow.camera.top = 60
    this.sunLight.shadow.camera.bottom = -60
    this.sunLight.shadow.bias = -0.00045
    this.scene.add(this.sunLight)
    this.scene.add(this.sunLight.target)

    const harborRimLight = new THREE.DirectionalLight(0x60a5fa, 0.85)
    harborRimLight.position.set(-64, 48, -72)
    this.scene.add(harborRimLight)

    this.scene.add(this.interiorLightsGroup)

    this.controls = new OrbitControls(this.activeCamera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.075
    this.controls.maxPolarAngle = Math.PI * 0.482
    this.controls.minDistance = 11
    this.controls.maxDistance = 215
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

    // Center shadow frustum cleanly around the active warehouse + dock court
    this.sunLight.position.set(cx + 58, 72, cz + 48)
    this.sunLight.target.position.set(cx, 0, cz)
    this.sunLight.target.updateMatrixWorld()

    // Rebuild warm-white industrial high-bay interior overhead point lights + exterior dock & road floodlights
    this.interiorLightsGroup.clear()
    const highBayXs = [lenM * 0.22, lenM * 0.5, lenM * 0.78]
    for (const lx of highBayXs) {
      const bayLight = new THREE.PointLight(0xfff4e2, 46, 56, 1.35)
      bayLight.position.set(lx, topology.clearHeightYMm / 1000 - 0.8, cz)
      this.interiorLightsGroup.add(bayLight)
    }
    // Exterior West/East dock court + South arterial road warm floodlights so trucks & road shine crisply
    const roadGlow = new THREE.PointLight(0xfde68a, 44, 76, 1.35)
    roadGlow.position.set(cx, 12.5, depthM + 16.5)
    this.interiorLightsGroup.add(roadGlow)

    const westDockGlow = new THREE.PointLight(0xe0f2fe, 34, 48, 1.4)
    westDockGlow.position.set(-14, 11, cz)
    this.interiorLightsGroup.add(westDockGlow)

    const eastDockGlow = new THREE.PointLight(0xe0f2fe, 34, 48, 1.4)
    eastDockGlow.position.set(lenM + 14, 11, cz)
    this.interiorLightsGroup.add(eastDockGlow)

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
      const spanZ = depthM * 0.82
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

    // Elevated cutaway hero angle showcasing warehouse interior + West/East docking trucks + South arterial road + Tokyo Bay skyline
    const desiredPos = new THREE.Vector3(
      cx + lenM * 0.2,
      Math.max(40, lenM * 0.5),
      depthM + depthM * 1.98,
    )
    const desiredTarget = new THREE.Vector3(cx, 1.8, cz + 4.8)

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
      const halfH = Math.max(depthM * 0.82, (lenM * 0.62) / Math.max(0.5, aspect))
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
    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
  }
}
