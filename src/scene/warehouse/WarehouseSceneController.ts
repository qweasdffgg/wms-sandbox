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

export class WarehouseSceneController {
  private readonly container: HTMLElement
  private readonly callbacks: SceneControllerCallbacks
  private readonly renderer: THREE.WebGLRenderer
  private readonly ownsRenderer: boolean
  private readonly scene: THREE.Scene
  private readonly perspectiveCamera: THREE.PerspectiveCamera
  private readonly orthoCamera: THREE.OrthographicCamera
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera
  private readonly controls: OrbitControls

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

  // Smooth camera transition state
  private transitionAlpha = 1
  private readonly camFromPos = new THREE.Vector3()
  private readonly camToPos = new THREE.Vector3()
  private readonly targetFrom = new THREE.Vector3()
  private readonly targetTo = new THREE.Vector3()

  // Pointer click vs drag discrimination
  private pointerDownX = 0
  private pointerDownY = 0
  private pointerMoved = false

  // Standalone animation loop & telemetry (unused when driven by shared rAF)
  private rafId: number | null = null
  private lastFrameTime = 0
  private fpsAccumTime = 0
  private fpsFrameCount = 0
  private lastDrawCalls = 0
  private disposed = false

  private readonly resizeObserver: ResizeObserver | null

  public constructor(
    container: HTMLElement,
    callbacks: SceneControllerCallbacks,
    sharedRenderer?: THREE.WebGLRenderer,
  ) {
    this.container = container
    this.callbacks = callbacks
    this.ownsRenderer = sharedRenderer === undefined

    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)
    const aspect = width / height

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x0b0c0e)
    this.scene.fog = new THREE.FogExp2(0x0b0c0e, 0.0038)

    this.perspectiveCamera = new THREE.PerspectiveCamera(44, aspect, 0.4, 650)
    this.orthoCamera = new THREE.OrthographicCamera(-50 * aspect, 50 * aspect, 50, -50, 0.5, 400)
    this.activeCamera = this.perspectiveCamera

    if (sharedRenderer) {
      this.renderer = sharedRenderer
      this.resizeObserver = null
    } else {
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      })
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      this.renderer.setSize(width, height)
      this.renderer.shadowMap.enabled = false
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping
      this.renderer.toneMappingExposure = 1.18
      this.renderer.outputColorSpace = THREE.SRGBColorSpace
      this.renderer.domElement.style.display = 'block'
      this.renderer.domElement.style.width = '100%'
      this.renderer.domElement.style.height = '100%'
      container.appendChild(this.renderer.domElement)
      this.resizeObserver = new ResizeObserver(() => {
        this.handleResize()
      })
      this.resizeObserver.observe(container)
    }

    // Industrial twilight + clean high-bay illumination (zero shadow-pass DrawCall overhead)
    const hemiLight = new THREE.HemisphereLight(0x8ba7cc, 0x161a22, 0.95)
    hemiLight.position.set(0, 60, 0)
    this.scene.add(hemiLight)

    const keyLight = new THREE.DirectionalLight(0xfff4e2, 1.55)
    keyLight.position.set(62, 74, -48)
    this.scene.add(keyLight)

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.52)
    rimLight.position.set(-54, 38, 65)
    this.scene.add(rimLight)

    this.controls = new OrbitControls(this.activeCamera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.075
    this.controls.maxPolarAngle = Math.PI * 0.485
    this.controls.minDistance = 12
    this.controls.maxDistance = 195
    this.controls.enabled = false

    if (this.ownsRenderer) {
      this.setActive(true)
      this.lastFrameTime = performance.now()
      this.startLoop()
    }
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
      if (this.selectedSlotId) {
        this.callbacks.onProjectionUpdated(this.projectSlotToScreen(this.selectedSlotId))
      }
    } else {
      this.unbindPointerEvents()
    }
  }

  public loadHub(topology: WarehouseTopology, sync: SceneSyncPayload): void {
    // Cleanly dispose previous hub meshes before instantiating new hub topology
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
    if (!this.interior) {
      return
    }
    this.interior.setVisibleLevels(sync.visibleLevels)
    this.interior.syncSlots(
      sync.slots,
      sync.overlayMode,
      sync.skuVelocity,
      sync.getSkuById,
      sync.selectedSlotId,
    )
    if (this.selectedSlotId) {
      this.callbacks.onProjectionUpdated(this.projectSlotToScreen(this.selectedSlotId))
    } else {
      this.callbacks.onProjectionUpdated(null)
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
    if (this.cameraMode === mode) {
      return
    }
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

  /**
   * Projects a slot's 3D world center into container-relative 2D pixel coordinates
   * to anchor the spatial callout card and SVG tether line.
   */
  public projectSlotToScreen(slotId: SlotId): SlotScreenProjection | null {
    if (!this.interior) {
      return null
    }
    const worldPos = this.interior.getSlotWorldCenter(slotId)
    if (!worldPos) {
      return null
    }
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
      this.orthoCamera.position.set(cx, 110, cz + 0.05)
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

    // 3D Perspective elevated cutaway view (+Z looking toward -Z so +X Receiving->Shipping reads Left->Right)
    this.perspectiveCamera.aspect = aspect
    this.perspectiveCamera.up.set(0, 1, 0)
    this.perspectiveCamera.updateProjectionMatrix()

    const desiredPos = new THREE.Vector3(
      cx + lenM * 0.2,
      Math.max(32, lenM * 0.42),
      depthM + depthM * 1.15,
    )
    const desiredTarget = new THREE.Vector3(cx, 2.2, cz)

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
    if (this.disposed) {
      return
    }
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    const aspect = width / height

    if (this.ownsRenderer) {
      this.renderer.setSize(width, height)
    }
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
    const dist = Math.hypot(event.clientX - this.pointerDownX, event.clientY - this.pointerDownY)
    if (dist > 5) {
      this.pointerMoved = true
    }
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0 || this.pointerMoved || !this.interior) {
      return
    }

    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      return
    }

    this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

    // RAYCAST ISOLATION: strictly test ONLY the pickable slot InstancedMesh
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

  public renderFrame(dt: number): number {
    if (this.disposed) {
      return 0
    }

    if (this.transitionAlpha < 1) {
      this.transitionAlpha = Math.min(1, this.transitionAlpha + dt * 3.5)
      const eased = 1 - (1 - this.transitionAlpha) ** 3
      this.perspectiveCamera.position.lerpVectors(this.camFromPos, this.camToPos, eased)
      this.controls.target.lerpVectors(this.targetFrom, this.targetTo, eased)
    }

    this.controls.update()

    if (this.shell) {
      const camDist = this.activeCamera.position.distanceTo(this.controls.target)
      this.shell.updateCutaway(this.cutawayEnabled, camDist, this.cameraMode, dt)
    }

    this.interior?.updateAnimation(dt, this.playbackSpeed, this.isPlaying)

    this.renderer.render(this.scene, this.activeCamera)
    this.lastDrawCalls = this.renderer.info.render.calls

    if (this.selectedSlotId !== null) {
      this.callbacks.onProjectionUpdated(this.projectSlotToScreen(this.selectedSlotId))
    }

    return this.lastDrawCalls
  }

  private startLoop(): void {
    const tick = (now: number): void => {
      if (this.disposed) {
        return
      }
      this.rafId = requestAnimationFrame(tick)

      const dt = Math.min(0.1, Math.max(0.001, (now - this.lastFrameTime) / 1000))
      this.lastFrameTime = now

      this.renderFrame(dt)

      // Report throttled FPS & exact WebGL DrawCall telemetry (~4 Hz)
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
    if (this.disposed) {
      return
    }
    this.disposed = true
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.resizeObserver?.disconnect()
    this.setActive(false)
    this.controls.dispose()

    this.yard?.dispose()
    this.shell?.dispose()
    this.interior?.dispose()
    if (this.ownsRenderer) {
      this.renderer.dispose()
      if (this.renderer.domElement.parentElement === this.container) {
        this.container.removeChild(this.renderer.domElement)
      }
    }
  }
}
