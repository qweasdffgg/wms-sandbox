import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { CorridorLane, HubConfig } from '@/engine/types'
import type { ScreenAnchorProjection } from '@/stores/wmsStore'
import type { HubNetworkTelemetry, NetworkCrossHubArc } from '@/workers/protocol'
import { JapanTerrain, lonLatToWorldXZ, sampleJapanTerrain } from './japanTerrain'

export interface RegionSceneCallbacks {
  readonly onHubSelected: (hubId: string | null) => void
  readonly onHubDrillDown: (hubId: string) => void
  readonly onProjectionUpdated: (projection: ScreenAnchorProjection | null) => void
}

interface HubAnchorRecord {
  readonly hub: HubConfig
  readonly x: number
  readonly y: number
  readonly z: number
}

interface AnimatedArcCurve {
  readonly curve: THREE.QuadraticBezierCurve3
  readonly kind: 'transfer' | 'urgent-support'
  readonly phaseOffset: number
  readonly speed: number
}

const MAX_PULSE_INSTANCES = 48
const ARC_SEGMENTS = 28

/**
 * L1 Japan Multi-Warehouse Control Tower 3D Controller.
 * Shares a single WebGLRenderer with L2 WarehouseSceneController to prevent
 * WebGL context leaks during L1 <-> L2 drill-down transitions.
 *
 * Strictly budgeted at <= 10 DrawCalls:
 *   1-3. JapanTerrain (DEM mesh, coastlines, geo grid)
 *   4.   5 Hub anchor pedestals InstancedMesh (Raycast isolated target)
 *   5.   5 Pulsing hub radar rings InstancedMesh
 *   6.   5 Vertical holographic hub beacons InstancedMesh
 *   7.   Static trunk corridor backbone LineSegments
 *   8.   Active transfer Bézier arcs LineSegments (#00E599)
 *   9.   Urgent cross-region support Bézier arcs LineSegments (#FF4D00)
 *  10.   Animated arc pulse packets InstancedMesh
 */
export class RegionSceneController {
  private readonly renderer: THREE.WebGLRenderer
  private readonly container: HTMLElement
  private readonly callbacks: RegionSceneCallbacks

  private readonly scene: THREE.Scene
  private readonly camera: THREE.PerspectiveCamera
  private readonly controls: OrbitControls
  private readonly terrain: JapanTerrain

  private readonly hubRecords: readonly HubAnchorRecord[]
  private readonly hubById = new Map<string, HubAnchorRecord>()

  private readonly hubAnchorsMesh: THREE.InstancedMesh
  private readonly hubRingsMesh: THREE.InstancedMesh
  private readonly hubBeaconsMesh: THREE.InstancedMesh
  private readonly corridorLines: THREE.LineSegments
  private readonly transferArcsLines: THREE.LineSegments
  private readonly urgentArcsLines: THREE.LineSegments
  private readonly pulsesMesh: THREE.InstancedMesh

  private readonly raycaster = new THREE.Raycaster()
  private readonly pointerNdc = new THREE.Vector2()
  private readonly projectedVec = new THREE.Vector3()
  private readonly dummy = new THREE.Object3D()
  private readonly tempColor = new THREE.Color()
  private readonly disposables: Array<{ dispose(): void }> = []

  private animatedCurves: AnimatedArcCurve[] = []
  private selectedHubId: string | null = 'JP-TYO'
  private hubTelemetry: Readonly<Record<string, HubNetworkTelemetry>> = {}
  private elapsedTime = 0
  private isPlaying = true
  private playbackSpeed = 5
  private active = false
  private lastDrawCalls = 0
  private disposed = false

  private pointerDownX = 0
  private pointerDownY = 0
  private pointerMoved = false

  public constructor(
    renderer: THREE.WebGLRenderer,
    container: HTMLElement,
    hubs: readonly HubConfig[],
    lanes: readonly CorridorLane[],
    callbacks: RegionSceneCallbacks,
  ) {
    this.renderer = renderer
    this.container = container
    this.callbacks = callbacks

    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)
    const aspect = width / height

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x0b0c0e)
    this.scene.fog = new THREE.FogExp2(0x0b0c0e, 0.0046)

    this.camera = new THREE.PerspectiveCamera(42, aspect, 0.5, 500)
    // Elevated South-East oblique overview framing Kyushu -> Honshu -> Hokkaido
    this.camera.position.set(22, 74, 82)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.075
    this.controls.target.set(-2, 0.5, 2)
    this.controls.minDistance = 28
    this.controls.maxDistance = 175
    this.controls.maxPolarAngle = Math.PI * 0.46
    this.controls.enabled = false
    this.controls.update()

    // Raking twilight directional lighting to sculpt Japanese mountain relief
    const hemiLight = new THREE.HemisphereLight(0x89a8d0, 0x0b0e14, 0.85)
    hemiLight.position.set(0, 80, 0)
    this.scene.add(hemiLight)

    const sunLight = new THREE.DirectionalLight(0xfff1dc, 1.85)
    sunLight.position.set(78, 52, 42)
    this.scene.add(sunLight)

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.65)
    rimLight.position.set(-70, 34, -55)
    this.scene.add(rimLight)

    // DrawCalls 1-3: Offline Japanese Archipelago 3D DEM Terrain
    this.terrain = new JapanTerrain()
    this.scene.add(this.terrain.group)

    // Precompute exact coastal-plain world coordinates for all 5 logistics hubs
    const records: HubAnchorRecord[] = hubs.map((hub) => {
      const xz = lonLatToWorldXZ(hub.coordinates.lon, hub.coordinates.lat)
      const sample = sampleJapanTerrain(hub.coordinates.lon, hub.coordinates.lat)
      const baseY = Math.max(0.35, sample.worldY)
      const rec: HubAnchorRecord = { hub, x: xz.x, y: baseY, z: xz.z }
      this.hubById.set(hub.hubId, rec)
      return rec
    })
    this.hubRecords = records

    // DrawCall 4: 5 Pickable Hub Hexagonal Pedestals (Raycast Isolated)
    const pedestalGeo = new THREE.CylinderGeometry(1.1, 1.55, 1.05, 6)
    const pedestalMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.35,
      metalness: 0.65,
    })
    this.hubAnchorsMesh = new THREE.InstancedMesh(pedestalGeo, pedestalMat, records.length)
    this.hubAnchorsMesh.name = 'region-hub-anchors-pickable'
    this.scene.add(this.hubAnchorsMesh)
    this.disposables.push(pedestalGeo, pedestalMat)

    // DrawCall 5: 5 Pulsing Hub Radar Rings
    const ringGeo = new THREE.RingGeometry(1.75, 2.35, 32)
    ringGeo.rotateX(-Math.PI / 2)
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
    })
    this.hubRingsMesh = new THREE.InstancedMesh(ringGeo, ringMat, records.length)
    this.hubRingsMesh.name = 'region-hub-rings-instanced'
    this.scene.add(this.hubRingsMesh)
    this.disposables.push(ringGeo, ringMat)

    // DrawCall 6: 5 Vertical Holographic Hub Beacons
    const beaconGeo = new THREE.CylinderGeometry(0.14, 0.34, 1, 12, 1, true)
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.hubBeaconsMesh = new THREE.InstancedMesh(beaconGeo, beaconMat, records.length)
    this.hubBeaconsMesh.name = 'region-hub-beacons-instanced'
    this.scene.add(this.hubBeaconsMesh)
    this.disposables.push(beaconGeo, beaconMat)

    // DrawCall 7: Faint National Trunk Corridor Backbone Lines
    const corridorGeo = this.buildBackboneCorridorGeometry(lanes)
    const corridorMat = new THREE.LineBasicMaterial({
      color: 0x64748b,
      transparent: true,
      opacity: 0.2,
    })
    this.corridorLines = new THREE.LineSegments(corridorGeo, corridorMat)
    this.corridorLines.name = 'region-corridor-backbone'
    this.scene.add(this.corridorLines)
    this.disposables.push(corridorGeo, corridorMat)

    // DrawCall 8: Active Transfer Bézier Arcs (#00E599 Signal Mint)
    const mintArcGeo = new THREE.BufferGeometry()
    const mintArcMat = new THREE.LineBasicMaterial({
      color: 0x00e599,
      transparent: true,
      opacity: 0.85,
    })
    this.transferArcsLines = new THREE.LineSegments(mintArcGeo, mintArcMat)
    this.transferArcsLines.name = 'region-transfer-arcs-mint'
    this.transferArcsLines.visible = false
    this.scene.add(this.transferArcsLines)
    this.disposables.push(mintArcMat)

    // DrawCall 9: Urgent Cross-Region Support Bézier Arcs (#FF4D00 International Orange)
    const orangeArcGeo = new THREE.BufferGeometry()
    const orangeArcMat = new THREE.LineBasicMaterial({
      color: 0xff4d00,
      transparent: true,
      opacity: 0.9,
    })
    this.urgentArcsLines = new THREE.LineSegments(orangeArcGeo, orangeArcMat)
    this.urgentArcsLines.name = 'region-urgent-arcs-orange'
    this.urgentArcsLines.visible = false
    this.scene.add(this.urgentArcsLines)
    this.disposables.push(orangeArcMat)

    // DrawCall 10: Animated Pulse Packets Gliding Along Bézier Arcs
    const pulseGeo = new THREE.OctahedronGeometry(0.42, 1)
    const pulseMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
    })
    this.pulsesMesh = new THREE.InstancedMesh(pulseGeo, pulseMat, MAX_PULSE_INSTANCES)
    this.pulsesMesh.name = 'region-arc-pulses-instanced'
    this.pulsesMesh.visible = false
    this.scene.add(this.pulsesMesh)
    this.disposables.push(pulseGeo, pulseMat)

    this.refreshHubInstances()
    this.syncArcs([])
  }

  private createArcCurve(from: HubAnchorRecord, to: HubAnchorRecord, arcLiftBoost: number): THREE.QuadraticBezierCurve3 {
    const start = new THREE.Vector3(from.x, from.y + 0.85, from.z)
    const end = new THREE.Vector3(to.x, to.y + 0.85, to.z)
    const dist = start.distanceTo(end)
    const mid = start.clone().lerp(end, 0.5)
    mid.y = Math.max(from.y, to.y) + Math.min(22, 5.5 + dist * 0.24) + arcLiftBoost
    return new THREE.QuadraticBezierCurve3(start, mid, end)
  }

  private buildBackboneCorridorGeometry(lanes: readonly CorridorLane[]): THREE.BufferGeometry {
    const positions: number[] = []
    const seen = new Set<string>()
    for (const lane of lanes) {
      const key =
        lane.fromHubId < lane.toHubId
          ? `${lane.fromHubId}-${lane.toHubId}`
          : `${lane.toHubId}-${lane.fromHubId}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      const a = this.hubById.get(lane.fromHubId)
      const b = this.hubById.get(lane.toHubId)
      if (!a || !b) {
        continue
      }
      const curve = this.createArcCurve(a, b, -1.5)
      const pts = curve.getPoints(20)
      for (let i = 1; i < pts.length; i += 1) {
        const p0 = pts[i - 1] as THREE.Vector3
        const p1 = pts[i] as THREE.Vector3
        positions.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z)
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    return geo
  }

  public setActive(isActive: boolean): void {
    if (this.active === isActive) {
      return
    }
    this.active = isActive
    this.controls.enabled = isActive
    const dom = this.renderer.domElement
    if (isActive) {
      dom.addEventListener('pointerdown', this.onPointerDown)
      dom.addEventListener('pointermove', this.onPointerMove)
      dom.addEventListener('pointerup', this.onPointerUp)
      dom.addEventListener('dblclick', this.onDoubleClick)
      this.handleResize()
      if (this.selectedHubId) {
        this.callbacks.onProjectionUpdated(this.projectHubToScreen(this.selectedHubId))
      }
    } else {
      dom.removeEventListener('pointerdown', this.onPointerDown)
      dom.removeEventListener('pointermove', this.onPointerMove)
      dom.removeEventListener('pointerup', this.onPointerUp)
      dom.removeEventListener('dblclick', this.onDoubleClick)
      dom.style.cursor = ''
    }
  }

  public handleResize(): void {
    if (this.disposed) {
      return
    }
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
  }

  public syncState(
    telemetry: Readonly<Record<string, HubNetworkTelemetry>>,
    arcs: readonly NetworkCrossHubArc[],
    selectedHubId: string | null,
    isPlaying: boolean,
    speed: number,
  ): void {
    this.hubTelemetry = telemetry
    this.selectedHubId = selectedHubId
    this.isPlaying = isPlaying
    this.playbackSpeed = speed
    this.refreshHubInstances()
    this.syncArcs(arcs)

    if (this.active) {
      this.callbacks.onProjectionUpdated(
        selectedHubId ? this.projectHubToScreen(selectedHubId) : null,
      )
    }
  }

  private resolveHubColorHex(hubId: string): number {
    const t = this.hubTelemetry[hubId]
    if (!t) {
      return 0x00e599
    }
    if (t.loadStatus === 'critical') {
      return 0xff4d00
    }
    if (t.loadStatus === 'busy') {
      return 0xf59e0b
    }
    return 0x00e599
  }

  private refreshHubInstances(): void {
    for (let i = 0; i < this.hubRecords.length; i += 1) {
      const rec = this.hubRecords[i] as HubAnchorRecord
      const isCdc = rec.hub.tier === 'CDC'
      const isSelected = rec.hub.hubId === this.selectedHubId
      const statusHex = this.resolveHubColorHex(rec.hub.hubId)
      const util = this.hubTelemetry[rec.hub.hubId]?.slotUtilizationRatio ?? 0.5

      // 1. Hexagonal anchor pedestal
      const scaleXY = isCdc ? 1.25 : 0.95
      const scaleH = isSelected ? 1.35 : 1.0
      this.dummy.position.set(rec.x, rec.y + 0.5 * scaleH, rec.z)
      this.dummy.scale.set(scaleXY, scaleH, scaleXY)
      this.dummy.rotation.set(0, Math.PI / 6, 0)
      this.dummy.updateMatrix()
      this.hubAnchorsMesh.setMatrixAt(i, this.dummy.matrix)
      this.tempColor.setHex(isSelected ? 0xf8fafc : statusHex)
      this.hubAnchorsMesh.setColorAt(i, this.tempColor)

      // 2. Radar base ring
      const pulse = 1 + 0.14 * Math.sin(this.elapsedTime * 2.8 + i * 1.1)
      const ringScale = (isCdc ? 1.35 : 1.05) * (isSelected ? 1.28 : pulse)
      this.dummy.position.set(rec.x, rec.y + 0.18, rec.z)
      this.dummy.scale.set(ringScale, 1, ringScale)
      this.dummy.rotation.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.hubRingsMesh.setMatrixAt(i, this.dummy.matrix)
      this.tempColor.setHex(isSelected ? 0x00e599 : statusHex)
      this.hubRingsMesh.setColorAt(i, this.tempColor)

      // 3. Vertical holographic light beacon
      const beaconH = (isCdc ? 6.2 : 4.4) + util * 3.8 + (isSelected ? 2.2 : 0)
      this.dummy.position.set(rec.x, rec.y + 0.6 + beaconH / 2, rec.z)
      this.dummy.scale.set(isSelected ? 1.35 : 1.0, beaconH, isSelected ? 1.35 : 1.0)
      this.dummy.rotation.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.hubBeaconsMesh.setMatrixAt(i, this.dummy.matrix)
      this.tempColor.setHex(statusHex)
      this.hubBeaconsMesh.setColorAt(i, this.tempColor)
    }

    this.hubAnchorsMesh.instanceMatrix.needsUpdate = true
    if (this.hubAnchorsMesh.instanceColor) this.hubAnchorsMesh.instanceColor.needsUpdate = true
    this.hubAnchorsMesh.computeBoundingSphere()

    this.hubRingsMesh.instanceMatrix.needsUpdate = true
    if (this.hubRingsMesh.instanceColor) this.hubRingsMesh.instanceColor.needsUpdate = true

    this.hubBeaconsMesh.instanceMatrix.needsUpdate = true
    if (this.hubBeaconsMesh.instanceColor) this.hubBeaconsMesh.instanceColor.needsUpdate = true
  }

  private syncArcs(arcs: readonly NetworkCrossHubArc[]): void {
    // If no active transfers have spawned yet, render baseline trunk CDC -> RDC/FDC telemetry flows
    const effectiveArcs: readonly NetworkCrossHubArc[] =
      arcs.length > 0
        ? arcs
        : [
            {
              arcId: 'TRUNK-TYO-NGO',
              fromHubId: 'JP-TYO',
              toHubId: 'JP-NGO',
              kind: 'transfer',
              quantity: 12,
              label: 'JP-TYO → JP-NGO',
            },
            {
              arcId: 'TRUNK-TYO-SPK',
              fromHubId: 'JP-TYO',
              toHubId: 'JP-SPK',
              kind: 'transfer',
              quantity: 10,
              label: 'JP-TYO → JP-SPK',
            },
            {
              arcId: 'TRUNK-OSA-FUK',
              fromHubId: 'JP-OSA',
              toHubId: 'JP-FUK',
              kind: 'transfer',
              quantity: 10,
              label: 'JP-OSA → JP-FUK',
            },
            {
              arcId: 'TRUNK-TYO-OSA',
              fromHubId: 'JP-TYO',
              toHubId: 'JP-OSA',
              kind: 'urgent-support',
              quantity: 8,
              label: 'JP-TYO → JP-OSA',
            },
          ]

    const mintPositions: number[] = []
    const orangePositions: number[] = []
    const nextCurves: AnimatedArcCurve[] = []

    for (let i = 0; i < effectiveArcs.length; i += 1) {
      const arc = effectiveArcs[i] as NetworkCrossHubArc
      const fromRec = this.hubById.get(arc.fromHubId)
      const toRec = this.hubById.get(arc.toHubId)
      if (!fromRec || !toRec) {
        continue
      }
      const liftBoost = arc.kind === 'urgent-support' ? 3.2 : 0.6
      const curve = this.createArcCurve(fromRec, toRec, liftBoost)
      const pts = curve.getPoints(ARC_SEGMENTS)
      const bucket = arc.kind === 'urgent-support' ? orangePositions : mintPositions

      for (let p = 1; p < pts.length; p += 1) {
        const a = pts[p - 1] as THREE.Vector3
        const b = pts[p] as THREE.Vector3
        bucket.push(a.x, a.y, a.z, b.x, b.y, b.z)
      }

      nextCurves.push({
        curve,
        kind: arc.kind,
        phaseOffset: (i * 0.27) % 1,
        speed: arc.kind === 'urgent-support' ? 0.34 : 0.22,
      })
    }

    this.animatedCurves = nextCurves

    this.transferArcsLines.geometry.dispose()
    const mintGeo = new THREE.BufferGeometry()
    if (mintPositions.length > 0) {
      mintGeo.setAttribute('position', new THREE.Float32BufferAttribute(mintPositions, 3))
      this.transferArcsLines.visible = true
    } else {
      this.transferArcsLines.visible = false
    }
    this.transferArcsLines.geometry = mintGeo

    this.urgentArcsLines.geometry.dispose()
    const orangeGeo = new THREE.BufferGeometry()
    if (orangePositions.length > 0) {
      orangeGeo.setAttribute('position', new THREE.Float32BufferAttribute(orangePositions, 3))
      this.urgentArcsLines.visible = true
    } else {
      this.urgentArcsLines.visible = false
    }
    this.urgentArcsLines.geometry = orangeGeo

    this.pulsesMesh.visible = nextCurves.length > 0
  }

  private updatePulsePackets(): void {
    if (this.animatedCurves.length === 0) {
      this.pulsesMesh.visible = false
      return
    }

    const packetsPerArc = Math.max(
      1,
      Math.min(3, Math.floor(MAX_PULSE_INSTANCES / this.animatedCurves.length)),
    )
    let instanceIdx = 0
    const speedFactor = 0.75 + Math.log2(Math.max(1, this.playbackSpeed)) * 0.35

    for (const arc of this.animatedCurves) {
      const hex = arc.kind === 'urgent-support' ? 0xff4d00 : 0x00e599
      for (let p = 0; p < packetsPerArc && instanceIdx < MAX_PULSE_INSTANCES; p += 1) {
        const t =
          (this.elapsedTime * arc.speed * speedFactor + arc.phaseOffset + p / packetsPerArc) % 1
        const pos = arc.curve.getPoint(t)
        const scale = 0.8 + 0.45 * Math.sin(t * Math.PI)
        this.dummy.position.copy(pos)
        this.dummy.scale.setScalar(scale)
        this.dummy.rotation.set(this.elapsedTime * 1.4, this.elapsedTime * 2.1, 0)
        this.dummy.updateMatrix()
        this.pulsesMesh.setMatrixAt(instanceIdx, this.dummy.matrix)
        this.tempColor.setHex(hex)
        this.pulsesMesh.setColorAt(instanceIdx, this.tempColor)
        instanceIdx += 1
      }
    }

    for (let i = instanceIdx; i < MAX_PULSE_INSTANCES; i += 1) {
      this.dummy.position.set(0, -200, 0)
      this.dummy.scale.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.pulsesMesh.setMatrixAt(i, this.dummy.matrix)
    }

    this.pulsesMesh.instanceMatrix.needsUpdate = true
    if (this.pulsesMesh.instanceColor) {
      this.pulsesMesh.instanceColor.needsUpdate = true
    }
  }

  public projectHubToScreen(hubId: string): ScreenAnchorProjection | null {
    const rec = this.hubById.get(hubId)
    if (!rec) {
      return null
    }
    this.projectedVec.set(rec.x, rec.y + 1.4, rec.z)
    this.projectedVec.project(this.camera)

    const width = this.container.clientWidth
    const height = this.container.clientHeight
    const visible =
      this.projectedVec.z >= -1 &&
      this.projectedVec.z <= 1 &&
      this.projectedVec.x >= -1.1 &&
      this.projectedVec.x <= 1.1 &&
      this.projectedVec.y >= -1.1 &&
      this.projectedVec.y <= 1.1

    return {
      x: ((this.projectedVec.x + 1) * 0.5) * width,
      y: ((1 - this.projectedVec.y) * 0.5) * height,
      visible,
    }
  }

  public renderFrame(dtSeconds: number): number {
    if (this.disposed) {
      return 0
    }
    if (this.isPlaying) {
      this.elapsedTime += dtSeconds
    }

    this.controls.update()
    this.refreshHubInstances()
    this.updatePulsePackets()

    this.renderer.render(this.scene, this.camera)
    this.lastDrawCalls = this.renderer.info.render.calls

    if (this.selectedHubId) {
      this.callbacks.onProjectionUpdated(this.projectHubToScreen(this.selectedHubId))
    }

    return this.lastDrawCalls
  }

  public getDrawCalls(): number {
    return this.lastDrawCalls
  }

  private pickHubAtClientPos(clientX: number, clientY: number): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      return null
    }
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1

    // RAYCAST ISOLATION: strictly test ONLY the 5 hub anchor pedestals
    this.raycaster.setFromCamera(this.pointerNdc, this.camera)
    const hits = this.raycaster.intersectObject(this.hubAnchorsMesh, false)
    if (hits.length > 0 && hits[0] && hits[0].instanceId !== undefined) {
      const rec = this.hubRecords[hits[0].instanceId]
      return rec ? rec.hub.hubId : null
    }
    return null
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
    const hovered = this.pickHubAtClientPos(event.clientX, event.clientY)
    this.renderer.domElement.style.cursor = hovered ? 'pointer' : 'grab'
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0 || this.pointerMoved) {
      return
    }
    const hitHubId = this.pickHubAtClientPos(event.clientX, event.clientY)
    this.selectedHubId = hitHubId
    this.callbacks.onHubSelected(hitHubId)
    this.callbacks.onProjectionUpdated(hitHubId ? this.projectHubToScreen(hitHubId) : null)
  }

  private readonly onDoubleClick = (event: MouseEvent): void => {
    const hitHubId = this.pickHubAtClientPos(event.clientX, event.clientY)
    if (hitHubId) {
      this.callbacks.onHubDrillDown(hitHubId)
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.setActive(false)
    this.controls.dispose()
    this.terrain.dispose()
    this.transferArcsLines.geometry.dispose()
    this.urgentArcsLines.geometry.dispose()
    for (const item of this.disposables) {
      item.dispose()
    }
    this.disposables.length = 0
  }
}
