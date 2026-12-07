import * as THREE from 'three'
import {
  AISLE_PITCH_MM,
  AISLE_WIDTH_MM,
  BAY_PITCH_MM,
  GOLDEN_ZONE_LEVEL,
  LEVEL_SPECS,
  PERIMETER_CLEARANCE_MM,
  RACK_DEPTH_MM,
} from '@/engine/constants'
import { getRackBankZBounds, getStorageZoneBounds } from '@/engine/topology'
import type {
  RackLevel,
  RouteResult,
  SkuDefinition,
  SlotId,
  SlotState,
  WarehouseTopology,
} from '@/engine/types'
import type { SlotOverlayMode } from '@/stores/wmsStore'
import {
  createCartonTexture,
  createEpoxyFloorTexture,
  createRouteChevronTexture,
  createWoodPalletTexture,
} from './textures'

interface RackMemberRecord {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly rotZ?: number
  readonly level: RackLevel | 0 // 0 = upright / bracing / yellow crash guard
  readonly isGuard?: boolean
  readonly colorHex: number
}

interface PathSegmentCache {
  readonly x0: number
  readonly z0: number
  readonly x1: number
  readonly z1: number
  readonly length: number
  readonly startDist: number
}

interface PathStopTarget {
  readonly distAlongPath: number
  readonly slotX: number
  readonly slotZ: number
  readonly slotY: number
  readonly level: RackLevel
}

interface Point2D {
  readonly x: number
  readonly z: number
}

const UP_AXIS = new THREE.Vector3(0, 1, 0)
const SCALE_ONE = new THREE.Vector3(1, 1, 1)

// Local +Z = FORWARD (mast & forks facing travel direction)
// Batches forklift chassis, counterweight, ROPS, outer mast rails, 4 rubber tires & roof beacon
const FORKLIFT_STATIC_PARTS: readonly (readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
])[] = [
  // Main restrained amber-copper counterbalance chassis
  [0, 0.5, -0.32, 1.04, 0.62, 1.52, 0xd97706],
  // Dark steel rear counterweight bumper
  [0, 0.44, -1.02, 1.08, 0.42, 0.3, 0x1e293b],
  // 4 ROPS safety cage posts
  [-0.44, 1.38, -0.88, 0.055, 1.12, 0.055, 0x1e293b],
  [0.44, 1.38, -0.88, 0.055, 1.12, 0.055, 0x1e293b],
  [-0.44, 1.38, 0.24, 0.055, 1.12, 0.055, 0x1e293b],
  [0.44, 1.38, 0.24, 0.055, 1.12, 0.055, 0x1e293b],
  // ROPS overhead canopy guard
  [0, 1.96, -0.32, 0.96, 0.06, 1.24, 0x1e293b],
  // Twin fixed outer mast rails
  [-0.32, 1.28, 0.54, 0.08, 2.3, 0.11, 0x1e293b],
  [0.32, 1.28, 0.54, 0.08, 2.3, 0.11, 0x1e293b],
  // 4 industrial dark rubber tires (batched directly into vehicleBodyInst -> 0 extra DrawCalls!)
  [-0.5, 0.22, -0.8, 0.17, 0.44, 0.44, 0x0f172a],
  [0.5, 0.22, -0.8, 0.17, 0.44, 0.44, 0x0f172a],
  [-0.5, 0.22, 0.3, 0.17, 0.44, 0.44, 0x0f172a],
  [0.5, 0.22, 0.3, 0.17, 0.44, 0.44, 0x0f172a],
  // Roof amber warning beacon (index 13, color pulsed live in updateAnimation)
  [0, 2.06, -0.76, 0.15, 0.14, 0.15, 0xfbbf24],
]

const FORKLIFT_BEACON_INSTANCE_IDX = 13

const VEHICLE_DYNAMIC_COLORS: readonly number[] = [
  0x94a3b8, // inner telescoping mast
  0x94a3b8, // backrest
  0x94a3b8, // left fork
  0x94a3b8, // right fork
  0x334155, // staging AGV chassis base
  0x38bdf8, // staging AGV ice-blue LED trim
]

function makeLocalBoxMatrix(
  px: number,
  py: number,
  pz: number,
  sx: number,
  sy: number,
  sz: number,
): THREE.Matrix4 {
  const mat = new THREE.Matrix4()
  mat.compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz))
  return mat
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  let delta = target - current
  while (delta > Math.PI) delta -= Math.PI * 2
  while (delta < -Math.PI) delta += Math.PI * 2
  return current + delta * (1 - Math.exp(-lambda * dt))
}

function computeVisibleLevelMask(levels: readonly RackLevel[]): number {
  let mask = 0
  for (let i = 0; i < levels.length; i += 1) {
    mask |= 1 << levels[i]!
  }
  return mask
}

/**
 * Architectural Industrial Warehouse Interior (Prologis / GLP Style):
 * - Bright satin-matte light-charcoal epoxy floor (#2E3C4F) with clean safety aisles & zone markings
 * - Matte steel-blue uprights (#2B4C7E) with diagonal X-bracing, restrained safety-orange beams (#D96B27),
 *   and yellow floor column crash protectors (#EAB308), with bitmask-cached visibility rebuilds
 * - Natural slatted wooden / industrial-blue HDPE pallets + multi-spec kraft corrugated cartons
 *   & stretch-wrapped industrial heavy pallets
 * - Seamless mitered emerald-teal flowing chevron picking route (#10B981) with twin-lane dead-end
 *   U-turn loops + LessDepth hardware anti-overlap (zero 90° or 180° double-alpha seams!)
 * - Single-DrawCall batched counterbalance forklift & inbound staging AGV (smooth shortest-angle heading)
 * - Zero-GC 1.45s emerald/ice architectural 3D re-slotting pulse via triggerReslotHighlight()
 */
export class WarehouseInterior {
  public readonly group = new THREE.Group()
  public readonly pickableSlotsMesh: THREE.InstancedMesh

  private readonly topology: WarehouseTopology
  private readonly slotCapacity: number
  private readonly forkliftCarrierIdx: number
  private readonly agvCarrierIdx: number

  private readonly rackMembers: RackMemberRecord[]
  private readonly rackMesh: THREE.InstancedMesh
  private readonly palletMesh: THREE.InstancedMesh
  private readonly slotRimMesh: THREE.InstancedMesh
  private readonly optimalRouteMesh: THREE.Mesh
  private readonly routeChevronTex: THREE.CanvasTexture
  private readonly baselineRouteLine: THREE.Line
  private readonly targetBeamMesh: THREE.Mesh
  private readonly targetBeamMat: THREE.MeshBasicMaterial

  // Single InstancedMesh for BOTH Counterbalance Forklift + Inbound Staging AGV (1 DrawCall!)
  private readonly vehicleBodyInst: THREE.InstancedMesh
  private readonly forkliftStaticLocalMats: readonly THREE.Matrix4[]
  private readonly agvBaseLocalMat: THREE.Matrix4
  private readonly agvLedLocalMat: THREE.Matrix4
  private readonly agvPalletLocalMat: THREE.Matrix4
  private readonly agvCargoLocalMat: THREE.Matrix4

  private readonly disposables: Array<{ dispose(): void }> = []

  // Zero-GC scratch objects
  private readonly dummy = new THREE.Object3D()
  private readonly tempColor = new THREE.Color()
  private readonly scratchVehicleMatrix = new THREE.Matrix4()
  private readonly scratchLocalMatrix = new THREE.Matrix4()
  private readonly scratchPartMatrix = new THREE.Matrix4()
  private readonly scratchPos = new THREE.Vector3()
  private readonly scratchScale = new THREE.Vector3()
  private readonly scratchQuat = new THREE.Quaternion()
  private readonly identityQuat = new THREE.Quaternion()

  // Slot & level visibility state
  private slots: readonly SlotState[] = []
  private readonly slotIndexById = new Map<SlotId, number>()
  private visibleLevelMask = (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4)
  private hasBaseRims = false

  // Preallocated slot baseline arrays for zero-GC 3D Re-Slotting pulse & clean restoration
  private readonly baseSlotColorHex: Uint32Array
  private readonly baseRimColorHex: Int32Array
  private readonly slotPosX: Float32Array
  private readonly slotPosY: Float32Array
  private readonly slotPosZ: Float32Array
  private readonly slotScaleX: Float32Array
  private readonly slotScaleY: Float32Array
  private readonly slotScaleZ: Float32Array
  private readonly slotOccupiedFlag: Uint8Array
  private readonly pulseDedupStamp: Uint32Array
  private readonly pulseSlotIndices: number[] = []
  private pulseGeneration = 0
  private reslotPulseActive = false
  private reslotPulseElapsed = 0
  private readonly reslotPulseDuration = 1.45
  private readonly pulseBaseColor = new THREE.Color()
  private readonly pulseHighlightColor = new THREE.Color()
  private readonly pulseRimColor = new THREE.Color()
  private readonly pulseEmerald = new THREE.Color(0x10b981)
  private readonly pulseMint = new THREE.Color(0x6ee7b7)
  private readonly pulseIce = new THREE.Color(0x38bdf8)

  // Forklift & AGV animation state
  private pathSegments: PathSegmentCache[] = []
  private pathTotalLength = 0
  private pathStops: PathStopTarget[] = []
  private forkliftProgressDist = 0
  private forkliftPauseTimer = 0
  private forkliftPauseDuration = 1.4
  private currentForkHeightM = 0.25
  private forkliftX = 0
  private forkliftZ = 0
  private forkliftHeadingY = -Math.PI / 2
  private hasForkliftHeading = false
  private activeStopTarget: PathStopTarget | null = null
  private lastVisitedStopIdx = -1
  private stagingAgvPhase = 0
  private agvX = 0
  private agvZ = 0
  private agvHeadingY = Math.PI
  private animClock = 0

  public constructor(topology: WarehouseTopology, initialSlots: readonly SlotState[]) {
    this.topology = topology
    this.group.name = 'warehouse-interior-architectural'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const heightM = topology.clearHeightYMm / 1000

    this.slotCapacity = Math.max(1, topology.totalSlots)
    this.forkliftCarrierIdx = this.slotCapacity
    this.agvCarrierIdx = this.slotCapacity + 1

    this.baseSlotColorHex = new Uint32Array(this.slotCapacity)
    this.baseRimColorHex = new Int32Array(this.slotCapacity).fill(-1)
    this.slotPosX = new Float32Array(this.slotCapacity)
    this.slotPosY = new Float32Array(this.slotCapacity)
    this.slotPosZ = new Float32Array(this.slotCapacity)
    this.slotScaleX = new Float32Array(this.slotCapacity)
    this.slotScaleY = new Float32Array(this.slotCapacity)
    this.slotScaleZ = new Float32Array(this.slotCapacity)
    this.slotOccupiedFlag = new Uint8Array(this.slotCapacity)
    this.pulseDedupStamp = new Uint32Array(this.slotCapacity)

    const warehouseSphereCenter = new THREE.Vector3(lenM / 2, heightM / 2, depthM / 2)
    const warehouseSphereRadius = Math.hypot(lenM, heightM, depthM) * 0.55 + 4

    // -----------------------------------------------------------------------
    // 1. Bright Satin-Matte Industrial Epoxy Floor (#2E3C4F, zero specular blobs)
    // -----------------------------------------------------------------------
    const floorTex = createEpoxyFloorTexture(topology)
    const floorGeo = new THREE.PlaneGeometry(lenM, depthM)
    floorGeo.rotateX(-Math.PI / 2)
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.76,
      metalness: 0.06,
    })
    const floorMesh = new THREE.Mesh(floorGeo, floorMat)
    floorMesh.position.set(lenM / 2, 0, depthM / 2)
    floorMesh.receiveShadow = true
    floorMesh.name = 'warehouse-epoxy-floor'
    this.group.add(floorMesh)
    this.disposables.push(floorTex, floorGeo, floorMat)

    // -----------------------------------------------------------------------
    // 2. Architectural Steel Racking: Blue Uprights (#2B4C7E) + Diagonal Bracing + Orange Beams (#D96B27)
    // -----------------------------------------------------------------------
    this.rackMembers = this.buildRackMemberSpecs(topology)
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1)
    const rackMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.38,
      metalness: 0.56,
    })
    this.rackMesh = new THREE.InstancedMesh(unitBoxGeo, rackMat, this.rackMembers.length)
    this.rackMesh.name = 'warehouse-racks-instanced'
    this.rackMesh.castShadow = true
    this.rackMesh.receiveShadow = true
    this.rackMesh.boundingSphere = new THREE.Sphere(
      warehouseSphereCenter.clone(),
      warehouseSphereRadius,
    )
    this.applyRackMatrices(true)
    this.group.add(this.rackMesh)
    this.disposables.push(unitBoxGeo, rackMat)

    // -----------------------------------------------------------------------
    // 3. Natural Wood & Industrial Blue HDPE Pallet Bases (+ 2 mobile carrier pallets)
    // -----------------------------------------------------------------------
    const woodTex = createWoodPalletTexture()
    const palletMat = new THREE.MeshStandardMaterial({
      map: woodTex,
      color: 0xffffff,
      roughness: 0.82,
      metalness: 0.05,
    })
    this.palletMesh = new THREE.InstancedMesh(unitBoxGeo, palletMat, this.slotCapacity + 2)
    this.palletMesh.name = 'warehouse-pallets-instanced'
    this.palletMesh.castShadow = false
    this.palletMesh.receiveShadow = true
    this.palletMesh.boundingSphere = new THREE.Sphere(
      warehouseSphereCenter.clone(),
      warehouseSphereRadius,
    )
    this.tempColor.setHex(0xd4b488)
    this.palletMesh.setColorAt(this.forkliftCarrierIdx, this.tempColor)
    this.palletMesh.setColorAt(this.agvCarrierIdx, this.tempColor)
    this.group.add(this.palletMesh)
    this.disposables.push(woodTex, palletMat)

    // -----------------------------------------------------------------------
    // 4. Multi-Spec Kraft Corrugated Cartons & Stretch-Wrapped Pallets (+ 2 mobile cargo cartons)
    // -----------------------------------------------------------------------
    const cartonTex = createCartonTexture()
    const cartonMat = new THREE.MeshStandardMaterial({
      map: cartonTex,
      color: 0xffffff,
      roughness: 0.64,
      metalness: 0.04,
    })
    this.pickableSlotsMesh = new THREE.InstancedMesh(unitBoxGeo, cartonMat, this.slotCapacity + 2)
    this.pickableSlotsMesh.name = 'warehouse-slots-pickable'
    this.pickableSlotsMesh.castShadow = true
    this.pickableSlotsMesh.receiveShadow = true
    this.pickableSlotsMesh.boundingSphere = new THREE.Sphere(
      warehouseSphereCenter.clone(),
      warehouseSphereRadius,
    )
    this.tempColor.setHex(0xf2e6d5)
    this.pickableSlotsMesh.setColorAt(this.forkliftCarrierIdx, this.tempColor)
    this.tempColor.setHex(0xdbeafe)
    this.pickableSlotsMesh.setColorAt(this.agvCarrierIdx, this.tempColor)
    this.group.add(this.pickableSlotsMesh)
    this.disposables.push(cartonTex, cartonMat)

    // -----------------------------------------------------------------------
    // 5. Crisp Translucent Heat-Zone / Selection / Re-Slot Pulse Rim InstancedMesh
    // -----------------------------------------------------------------------
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      wireframe: true,
      transparent: true,
      opacity: 0.86,
    })
    this.slotRimMesh = new THREE.InstancedMesh(unitBoxGeo, rimMat, this.slotCapacity)
    this.slotRimMesh.name = 'warehouse-slots-rim-overlay'
    this.slotRimMesh.boundingSphere = new THREE.Sphere(
      warehouseSphereCenter.clone(),
      warehouseSphereRadius,
    )
    this.slotRimMesh.visible = false
    this.group.add(this.slotRimMesh)
    this.disposables.push(rimMat)

    // -----------------------------------------------------------------------
    // 6. Seamless Mitered Emerald-Teal Route Ribbon (#10B981) & Amber Baseline (#F59E0B)
    //    Uses depthWrite: true + LessDepth + alphaTest so self-crossings NEVER double-alpha!
    // -----------------------------------------------------------------------
    this.routeChevronTex = createRouteChevronTexture()
    const optGeo = new THREE.BufferGeometry()
    const optMat = new THREE.MeshBasicMaterial({
      map: this.routeChevronTex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.94,
      alphaTest: 0.08,
      depthWrite: true,
      depthFunc: THREE.LessDepth,
    })
    this.optimalRouteMesh = new THREE.Mesh(optGeo, optMat)
    this.optimalRouteMesh.name = 'route-optimal-ribbon'
    this.optimalRouteMesh.visible = false
    this.group.add(this.optimalRouteMesh)
    this.disposables.push(this.routeChevronTex, optMat)

    const baseGeo = new THREE.BufferGeometry()
    const baseMat = new THREE.LineDashedMaterial({
      color: 0xf59e0b,
      dashSize: 0.72,
      gapSize: 0.45,
      transparent: true,
      opacity: 0.78,
    })
    this.baselineRouteLine = new THREE.Line(baseGeo, baseMat)
    this.baselineRouteLine.name = 'route-baseline-dashed'
    this.baselineRouteLine.visible = false
    this.group.add(this.baselineRouteLine)
    this.disposables.push(baseMat)

    // -----------------------------------------------------------------------
    // 7. Batched Counterbalance Forklift + Inbound Putaway AGV (1 DrawCall Total!)
    // -----------------------------------------------------------------------
    this.forkliftStaticLocalMats = FORKLIFT_STATIC_PARTS.map((p) =>
      makeLocalBoxMatrix(p[0], p[1], p[2], p[3], p[4], p[5]),
    )
    this.agvBaseLocalMat = makeLocalBoxMatrix(0, 0.15, 0, 1.1, 0.26, 1.34)
    this.agvLedLocalMat = makeLocalBoxMatrix(0, 0.22, 0, 1.13, 0.05, 1.36)
    this.agvPalletLocalMat = makeLocalBoxMatrix(0, 0.34, 0, 0.96, 0.12, 0.96)
    this.agvCargoLocalMat = makeLocalBoxMatrix(0, 0.74, 0, 0.88, 0.68, 0.88)

    const vehicleBodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.36,
      metalness: 0.54,
    })
    const totalBodyParts = FORKLIFT_STATIC_PARTS.length + VEHICLE_DYNAMIC_COLORS.length
    this.vehicleBodyInst = new THREE.InstancedMesh(unitBoxGeo, vehicleBodyMat, totalBodyParts)
    this.vehicleBodyInst.name = 'warehouse-vehicles-body-instanced'
    this.vehicleBodyInst.castShadow = false
    this.vehicleBodyInst.receiveShadow = true
    this.vehicleBodyInst.frustumCulled = false
    for (let i = 0; i < FORKLIFT_STATIC_PARTS.length; i += 1) {
      this.tempColor.setHex(FORKLIFT_STATIC_PARTS[i]![6])
      this.vehicleBodyInst.setColorAt(i, this.tempColor)
    }
    for (let i = 0; i < VEHICLE_DYNAMIC_COLORS.length; i += 1) {
      this.tempColor.setHex(VEHICLE_DYNAMIC_COLORS[i]!)
      this.vehicleBodyInst.setColorAt(FORKLIFT_STATIC_PARTS.length + i, this.tempColor)
    }
    if (this.vehicleBodyInst.instanceColor) this.vehicleBodyInst.instanceColor.needsUpdate = true
    this.group.add(this.vehicleBodyInst)
    this.disposables.push(vehicleBodyMat)

    // Initialize default resting poses for Forklift & Staging AGV
    this.forkliftX = topology.packingDepotMm.xMm / 1000
    this.forkliftZ = topology.frontCrossAisleCenterZMm / 1000
    this.forkliftHeadingY = -Math.PI / 2
    this.agvX = topology.stagingDepotMm.xMm / 1000 + 1.8
    this.agvZ = topology.frontCrossAisleCenterZMm / 1000
    this.agvHeadingY = Math.PI

    // -----------------------------------------------------------------------
    // 8. Vertical Level Alignment Light Beam (Subtle Ice-Emerald)
    // -----------------------------------------------------------------------
    const beamGeo = new THREE.CylinderGeometry(0.1, 0.24, 1, 14, 1, true)
    this.targetBeamMat = new THREE.MeshBasicMaterial({
      color: 0x10b981,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.targetBeamMesh = new THREE.Mesh(beamGeo, this.targetBeamMat)
    this.targetBeamMesh.name = 'forklift-vertical-target-beam'
    this.targetBeamMesh.visible = false
    this.group.add(this.targetBeamMesh)
    this.disposables.push(beamGeo, this.targetBeamMat)

    if (initialSlots.length > 0) {
      this.syncSlots(initialSlots, 'occupancy', {}, () => undefined, null)
    }
    this.updateVehicleInstances()
  }

  private isLevelVisible(level: RackLevel): boolean {
    return (this.visibleLevelMask & (1 << level)) !== 0
  }

  private buildRackMemberSpecs(topology: WarehouseTopology): RackMemberRecord[] {
    const members: RackMemberRecord[] = []
    const storage = getStorageZoneBounds(topology)
    const rackBank = getRackBankZBounds(topology)
    const rackDepthM = RACK_DEPTH_MM / 1000
    const bayPitchM = BAY_PITCH_MM / 1000
    const rackLengthZM = (rackBank.maxZMm - rackBank.minZMm) / 1000
    const rackMinZM = rackBank.minZMm / 1000
    const rackMaxZM = rackBank.maxZMm / 1000
    const rackCenterZM = rackMinZM + rackLengthZM / 2
    const topHeightM = LEVEL_SPECS[topology.levelCount].maxYMm / 1000

    for (let aisle = 1; aisle <= topology.aisleCount; aisle += 1) {
      const blockStartXMm =
        storage.minXMm + PERIMETER_CLEARANCE_MM + (aisle - 1) * AISLE_PITCH_MM
      const leftRackCenterXM = (blockStartXMm + RACK_DEPTH_MM / 2) / 1000
      const rightRackCenterXM =
        (blockStartXMm + RACK_DEPTH_MM + AISLE_WIDTH_MM + RACK_DEPTH_MM / 2) / 1000

      for (const rackCenterX of [leftRackCenterXM, rightRackCenterXM]) {
        const xFront = rackCenterX - rackDepthM / 2 + 0.05
        const xBack = rackCenterX + rackDepthM / 2 - 0.05
        const braceLen = Math.hypot(rackDepthM - 0.1, 1.35)
        const braceAngle = Math.atan2(1.35, rackDepthM - 0.1)

        // Matte industrial steel-blue uprights (#2B4C7E) + end-frame diagonal cross-bracing
        for (let col = 0; col <= topology.baysPerSide; col += 1) {
          const z = rackMinZM + col * bayPitchM
          for (const px of [xFront, xBack]) {
            members.push({
              cx: px,
              cy: topHeightM / 2,
              cz: z,
              sx: 0.095,
              sy: topHeightM,
              sz: 0.095,
              level: 0,
              colorHex: 0x2b4c7e,
            })
          }

          // Diagonal X-bracing struts & horizontal tie bars on end frames
          if (col === 0 || col === topology.baysPerSide) {
            for (let lv = 1; lv <= topology.levelCount; lv += 1) {
              const level = lv as RackLevel
              const yMid = (LEVEL_SPECS[level].minYMm + LEVEL_SPECS[level].maxYMm) / 2000
              members.push({
                cx: rackCenterX,
                cy: yMid,
                cz: z,
                sx: braceLen,
                sy: 0.042,
                sz: 0.042,
                rotZ: lv % 2 === 0 ? braceAngle : -braceAngle,
                level,
                colorHex: 0x3b629b,
              })
            }
            members.push({
              cx: rackCenterX,
              cy: topHeightM - 0.12,
              cz: z,
              sx: rackDepthM - 0.08,
              sy: 0.065,
              sz: 0.065,
              level: 0,
              colorHex: 0x2b4c7e,
            })
          }
        }

        // Yellow floor rack-end column crash barriers (#EAB308)
        for (const endZ of [rackMinZM - 0.14, rackMaxZM + 0.14]) {
          members.push({
            cx: rackCenterX,
            cy: 0.26,
            cz: endZ,
            sx: rackDepthM + 0.12,
            sy: 0.52,
            sz: 0.14,
            level: 0,
            isGuard: true,
            colorHex: 0xeab308,
          })
        }

        // Restrained industrial safety-orange horizontal load beams (#D96B27)
        for (let lv = 1; lv <= topology.levelCount; lv += 1) {
          const level = lv as RackLevel
          const beamY = LEVEL_SPECS[level].minYMm / 1000 + 0.07
          const beamColor = level === GOLDEN_ZONE_LEVEL ? 0xe57a32 : 0xd96b27
          for (const px of [xFront, xBack]) {
            members.push({
              cx: px,
              cy: beamY,
              cz: rackCenterZM,
              sx: 0.085,
              sy: 0.12,
              sz: rackLengthZM,
              level,
              colorHex: beamColor,
            })
          }
        }
      }
    }

    return members
  }

  private applyRackMatrices(initColors: boolean): void {
    let maxVisibleY = LEVEL_SPECS[1].maxYMm / 1000
    for (let lv = 1; lv <= 4; lv += 1) {
      const level = lv as RackLevel
      if (this.isLevelVisible(level)) {
        const topY = LEVEL_SPECS[level].maxYMm / 1000
        if (topY > maxVisibleY) {
          maxVisibleY = topY
        }
      }
    }

    for (let i = 0; i < this.rackMembers.length; i += 1) {
      const m = this.rackMembers[i]!
      if (m.isGuard) {
        this.dummy.position.set(m.cx, m.cy, m.cz)
        this.dummy.scale.set(m.sx, m.sy, m.sz)
        this.dummy.rotation.set(0, 0, 0)
      } else if (m.level === 0) {
        const clippedH = Math.min(m.sy, maxVisibleY)
        const cy = m.sy > 1 ? clippedH / 2 : Math.min(m.cy, clippedH - 0.1)
        this.dummy.position.set(m.cx, cy, m.cz)
        this.dummy.scale.set(m.sx, m.sy > 1 ? clippedH : m.sy, m.sz)
        this.dummy.rotation.set(0, 0, 0)
      } else if (this.isLevelVisible(m.level)) {
        this.dummy.position.set(m.cx, m.cy, m.cz)
        this.dummy.scale.set(m.sx, m.sy, m.sz)
        this.dummy.rotation.set(0, 0, m.rotZ ?? 0)
      } else {
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.rotation.set(0, 0, 0)
      }
      this.dummy.updateMatrix()
      this.rackMesh.setMatrixAt(i, this.dummy.matrix)
      if (initColors) {
        this.tempColor.setHex(m.colorHex)
        this.rackMesh.setColorAt(i, this.tempColor)
      }
    }

    this.rackMesh.instanceMatrix.needsUpdate = true
    if (initColors && this.rackMesh.instanceColor) {
      this.rackMesh.instanceColor.needsUpdate = true
    }
  }

  public setVisibleLevels(levels: readonly RackLevel[]): void {
    const nextMask = computeVisibleLevelMask(levels)
    if (nextMask === this.visibleLevelMask) {
      return
    }
    this.visibleLevelMask = nextMask
    this.applyRackMatrices(false)
  }

  public syncSlots(
    slots: readonly SlotState[],
    overlayMode: SlotOverlayMode,
    skuVelocity: Readonly<Record<string, number>>,
    getSkuById: (skuId: string) => SkuDefinition | undefined,
    selectedSlotId: SlotId | null,
  ): void {
    this.slots = slots
    this.slotIndexById.clear()

    let maxVelocity = 1
    for (const v of Object.values(skuVelocity)) {
      if (v > maxVelocity) maxVelocity = v
    }

    let anyBaseRim = false
    const totalCount = Math.min(slots.length, this.slotCapacity)
    for (let i = 0; i < totalCount; i += 1) {
      const slot = slots[i]!
      this.slotIndexById.set(slot.slotId, i)

      if (!this.isLevelVisible(slot.address.level)) {
        this.slotOccupiedFlag[i] = 0
        this.baseRimColorHex[i] = -1
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
        this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
        continue
      }

      const cx = slot.centerMm.xMm / 1000
      const cz = slot.centerMm.zMm / 1000
      const baseBeamTopY = slot.boundsMm.minYMm / 1000 + 0.13
      const clearHeightM = LEVEL_SPECS[slot.address.level].clearHeightMm / 1000
      const isSelected = slot.slotId === selectedSlotId

      if (slot.onHandQty > 0 && slot.skuId !== null) {
        this.slotOccupiedFlag[i] = 1
        const sku = getSkuById(slot.skuId)
        const fillRatio = sku ? Math.min(1, slot.onHandQty / Math.max(1, sku.unitsPerPallet)) : 0.65

        // Warm wood pallet for standard cartons; industrial blue HDPE pallet for heavy pallets
        const palletH = 0.13
        this.dummy.position.set(cx, baseBeamTopY + palletH / 2, cz)
        this.dummy.scale.set(1.06, palletH, 1.16)
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)
        const palletHex = isSelected
          ? 0x38bdf8
          : sku?.isHeavyPallet
            ? 0x3b6ea5
            : 0xd4b488
        this.tempColor.setHex(palletHex)
        this.palletMesh.setColorAt(i, this.tempColor)

        // Multi-spec authentic corrugated kraft cartons & light-gray stretch-wrapped pallets
        const maxCargoH = Math.max(0.45, clearHeightM - 0.22)
        const cargoH = Math.min(maxCargoH, 0.44 + fillRatio * (maxCargoH - 0.44))
        const cargoW = sku?.isHeavyPallet ? 1.04 : 0.92 + (i % 3) * 0.03
        const cargoD = sku?.isHeavyPallet ? 1.12 : 1.0 + (i % 2) * 0.06
        const cargoCenterY = baseBeamTopY + palletH + cargoH / 2

        this.slotPosX[i] = cx
        this.slotPosY[i] = cargoCenterY
        this.slotPosZ[i] = cz
        this.slotScaleX[i] = cargoW
        this.slotScaleY[i] = cargoH
        this.slotScaleZ[i] = cargoD

        this.dummy.position.set(cx, cargoCenterY, cz)
        this.dummy.scale.set(cargoW, cargoH, cargoD)
        this.dummy.updateMatrix()
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)

        let cargoHex: number
        if (isSelected) {
          cargoHex = 0xe0f2fe
        } else if (overlayMode === 'abc-heatmap') {
          const vel = slot.skuId ? (skuVelocity[slot.skuId] ?? 0) : 0
          const normVel = vel / maxVelocity
          if (normVel >= 0.5 || (vel === 0 && sku?.abcClass === 'A')) {
            cargoHex = 0xea580c // Vivid burnt orange-red (A-class fast mover)
          } else if (normVel >= 0.2 || (vel === 0 && sku?.abcClass === 'B')) {
            cargoHex = 0xfacc15 // Warm golden-yellow (B-class medium mover, matches App.vue legend)
          } else {
            cargoHex = 0x38bdf8 // Crisp ice-blue (C-class slow mover)
          }
        } else if (overlayMode === 'weight-load') {
          const ratio = slot.maxWeightKg > 0 ? slot.currentWeightKg / slot.maxWeightKg : 0
          if (ratio >= 0.8) cargoHex = 0xdc2626
          else if (ratio >= 0.55) cargoHex = 0xea580c
          else if (ratio >= 0.3) cargoHex = 0xeab308
          else cargoHex = 0x10b981
        } else {
          // Pure authentic cargo colors in default Occupancy mode (zero neon blocks)
          cargoHex = sku?.isHeavyPallet
            ? 0xc5d1e0 // Light-gray stretch-wrapped industrial pallet
            : i % 3 === 0
              ? 0xdec7a8 // Light kraft corrugated carton
              : 0xf2e6d5 // Warm standard kraft carton
        }
        this.baseSlotColorHex[i] = cargoHex
        this.tempColor.setHex(cargoHex)
        this.pickableSlotsMesh.setColorAt(i, this.tempColor)

        const rimColor = this.resolveRimOverlayColor(
          slot,
          sku,
          overlayMode,
          skuVelocity,
          maxVelocity,
          isSelected,
        )
        if (rimColor !== null) {
          anyBaseRim = true
          this.baseRimColorHex[i] = rimColor
          this.dummy.position.set(cx, cargoCenterY, cz)
          this.dummy.scale.set(cargoW + 0.05, cargoH + 0.04, cargoD + 0.05)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
          this.tempColor.setHex(rimColor)
          this.slotRimMesh.setColorAt(i, this.tempColor)
        } else {
          this.baseRimColorHex[i] = -1
          this.dummy.position.set(0, -100, 0)
          this.dummy.scale.set(0, 0, 0)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
        }
      } else {
        this.slotOccupiedFlag[i] = 0
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)

        // Subtle clickable wire-decking plate for empty slot
        const emptyY = baseBeamTopY + 0.02
        this.slotPosX[i] = cx
        this.slotPosY[i] = baseBeamTopY + 0.35
        this.slotPosZ[i] = cz
        this.slotScaleX[i] = 0.94
        this.slotScaleY[i] = 0.68
        this.slotScaleZ[i] = 1.04

        this.dummy.position.set(cx, emptyY, cz)
        this.dummy.scale.set(0.92, 0.03, 1.04)
        this.dummy.updateMatrix()
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
        const emptyHex = isSelected ? 0x38bdf8 : 0x334155
        this.baseSlotColorHex[i] = emptyHex
        this.tempColor.setHex(emptyHex)
        this.pickableSlotsMesh.setColorAt(i, this.tempColor)

        if (isSelected) {
          anyBaseRim = true
          this.baseRimColorHex[i] = 0x38bdf8
          this.dummy.position.set(cx, baseBeamTopY + 0.35, cz)
          this.dummy.scale.set(0.98, 0.7, 1.08)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
          this.tempColor.setHex(0x38bdf8)
          this.slotRimMesh.setColorAt(i, this.tempColor)
        } else {
          this.baseRimColorHex[i] = -1
          this.dummy.position.set(0, -100, 0)
          this.dummy.scale.set(0, 0, 0)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
        }
      }
    }

    for (let i = totalCount; i < this.slotCapacity; i += 1) {
      this.slotOccupiedFlag[i] = 0
      this.baseRimColorHex[i] = -1
      this.dummy.position.set(0, -100, 0)
      this.dummy.scale.set(0, 0, 0)
      this.dummy.rotation.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.palletMesh.setMatrixAt(i, this.dummy.matrix)
      this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
      this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
    }

    this.hasBaseRims = anyBaseRim
    this.slotRimMesh.visible = this.hasBaseRims || this.reslotPulseActive

    this.palletMesh.instanceMatrix.needsUpdate = true
    if (this.palletMesh.instanceColor) this.palletMesh.instanceColor.needsUpdate = true
    this.pickableSlotsMesh.instanceMatrix.needsUpdate = true
    if (this.pickableSlotsMesh.instanceColor) this.pickableSlotsMesh.instanceColor.needsUpdate = true
    this.slotRimMesh.instanceMatrix.needsUpdate = true
    if (this.slotRimMesh.instanceColor) this.slotRimMesh.instanceColor.needsUpdate = true

    // Preserve active 3D re-slot pulse smoothly across 500ms store ticks
    if (this.reslotPulseActive) {
      this.applyReslotPulseVisuals()
    }
  }

  /**
   * Triggers a crisp ~1.45s emerald/ice architectural pulse on moved slots
   * (or occupied L2 golden-zone slots when movedSlotIds is empty/omitted).
   */
  public triggerReslotHighlight(movedSlotIds?: readonly SlotId[]): void {
    if (this.reslotPulseActive) {
      this.restorePulsedSlotsToBaseline()
    }

    this.pulseGeneration += 1
    const gen = this.pulseGeneration
    this.pulseSlotIndices.length = 0

    if (movedSlotIds && movedSlotIds.length > 0) {
      for (let i = 0; i < movedSlotIds.length; i += 1) {
        const idx = this.slotIndexById.get(movedSlotIds[i]!)
        if (idx === undefined || idx >= this.slotCapacity) continue
        const slot = this.slots[idx]
        if (!slot || !this.isLevelVisible(slot.address.level)) continue
        if (this.pulseDedupStamp[idx] === gen) continue
        this.pulseDedupStamp[idx] = gen
        this.pulseSlotIndices.push(idx)
      }
    }

    // Fallback: occupied L2 golden-zone slots (or any occupied visible slots if L2 is hidden)
    if (this.pulseSlotIndices.length === 0) {
      const preferGolden = this.isLevelVisible(GOLDEN_ZONE_LEVEL)
      const limit = Math.min(this.slots.length, this.slotCapacity)
      for (let i = 0; i < limit; i += 1) {
        const slot = this.slots[i]!
        if (slot.onHandQty <= 0 || !this.isLevelVisible(slot.address.level)) continue
        if (preferGolden && slot.address.level !== GOLDEN_ZONE_LEVEL) continue
        this.pulseSlotIndices.push(i)
      }
    }

    if (this.pulseSlotIndices.length === 0) {
      this.reslotPulseActive = false
      return
    }

    this.reslotPulseElapsed = 0
    this.reslotPulseActive = true
    this.slotRimMesh.visible = true
    this.applyReslotPulseVisuals()
  }

  private applyReslotPulseVisuals(): void {
    const u = Math.min(1, Math.max(0, this.reslotPulseElapsed / this.reslotPulseDuration))
    let intensity: number
    if (u < 0.12) {
      const k = u / 0.12
      intensity = k * k * (3 - 2 * k)
    } else {
      const decayT = (u - 0.12) / 0.88
      const envelope = Math.pow(Math.max(0, 1 - decayT), 1.55)
      const shimmer = 0.78 + 0.22 * Math.cos(decayT * Math.PI * 3.5)
      intensity = envelope * shimmer
    }

    // Smooth emerald -> luminous mint -> crisp ice-blue progression
    const colorShift = Math.min(1, u * 1.15)
    this.pulseHighlightColor.copy(this.pulseMint).lerp(this.pulseIce, colorShift)
    this.pulseRimColor.copy(this.pulseEmerald).lerp(this.pulseIce, colorShift)

    const blendFactor = intensity * 0.72
    const rimExpand = 0.055 + intensity * 0.055

    for (let k = 0; k < this.pulseSlotIndices.length; k += 1) {
      const idx = this.pulseSlotIndices[k]!
      const slot = this.slots[idx]
      if (!slot || !this.isLevelVisible(slot.address.level)) continue

      this.pulseBaseColor.setHex(this.baseSlotColorHex[idx] ?? 0xf2e6d5)
      this.pulseBaseColor.lerp(this.pulseHighlightColor, blendFactor)
      this.pickableSlotsMesh.setColorAt(idx, this.pulseBaseColor)

      this.dummy.position.set(this.slotPosX[idx]!, this.slotPosY[idx]!, this.slotPosZ[idx]!)
      this.dummy.scale.set(
        this.slotScaleX[idx]! + rimExpand,
        this.slotScaleY[idx]! + rimExpand * 0.85,
        this.slotScaleZ[idx]! + rimExpand,
      )
      this.dummy.rotation.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.slotRimMesh.setMatrixAt(idx, this.dummy.matrix)
      this.slotRimMesh.setColorAt(idx, this.pulseRimColor)
    }

    if (this.pickableSlotsMesh.instanceColor) {
      this.pickableSlotsMesh.instanceColor.needsUpdate = true
    }
    this.slotRimMesh.instanceMatrix.needsUpdate = true
    if (this.slotRimMesh.instanceColor) {
      this.slotRimMesh.instanceColor.needsUpdate = true
    }
  }

  private restorePulsedSlotsToBaseline(): void {
    for (let k = 0; k < this.pulseSlotIndices.length; k += 1) {
      const idx = this.pulseSlotIndices[k]!
      if (idx >= this.slotCapacity) continue
      const slot = this.slots[idx]

      if (slot && this.isLevelVisible(slot.address.level)) {
        this.tempColor.setHex(this.baseSlotColorHex[idx] ?? 0x334155)
        this.pickableSlotsMesh.setColorAt(idx, this.tempColor)
      }

      const baseRim = this.baseRimColorHex[idx] ?? -1
      if (baseRim >= 0 && slot && this.isLevelVisible(slot.address.level)) {
        const isOcc = this.slotOccupiedFlag[idx] === 1
        this.dummy.position.set(this.slotPosX[idx]!, this.slotPosY[idx]!, this.slotPosZ[idx]!)
        this.dummy.scale.set(
          this.slotScaleX[idx]! + (isOcc ? 0.05 : 0.04),
          this.slotScaleY[idx]! + (isOcc ? 0.04 : 0.02),
          this.slotScaleZ[idx]! + (isOcc ? 0.05 : 0.04),
        )
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.slotRimMesh.setMatrixAt(idx, this.dummy.matrix)
        this.tempColor.setHex(baseRim)
        this.slotRimMesh.setColorAt(idx, this.tempColor)
      } else {
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.slotRimMesh.setMatrixAt(idx, this.dummy.matrix)
      }
    }

    if (this.pickableSlotsMesh.instanceColor) {
      this.pickableSlotsMesh.instanceColor.needsUpdate = true
    }
    this.slotRimMesh.instanceMatrix.needsUpdate = true
    if (this.slotRimMesh.instanceColor) {
      this.slotRimMesh.instanceColor.needsUpdate = true
    }
    this.pulseSlotIndices.length = 0
    this.reslotPulseActive = false
    this.slotRimMesh.visible = this.hasBaseRims
  }

  private resolveRimOverlayColor(
    slot: SlotState,
    sku: SkuDefinition | undefined,
    overlayMode: SlotOverlayMode,
    skuVelocity: Readonly<Record<string, number>>,
    maxVelocity: number,
    isSelected: boolean,
  ): number | null {
    if (isSelected) {
      return 0x38bdf8
    }
    if (overlayMode === 'weight-load') {
      const ratio = slot.maxWeightKg > 0 ? slot.currentWeightKg / slot.maxWeightKg : 0
      if (ratio >= 0.8) return 0xef4444
      if (ratio >= 0.55) return 0xea580c
      if (ratio >= 0.3) return 0xeab308
      return 0x10b981
    }
    if (overlayMode === 'abc-heatmap') {
      const vel = slot.skuId ? (skuVelocity[slot.skuId] ?? 0) : 0
      const normVel = vel / maxVelocity
      if (normVel >= 0.5 || (vel === 0 && sku?.abcClass === 'A')) return 0xea580c
      if (normVel >= 0.2 || (vel === 0 && sku?.abcClass === 'B')) return 0xfacc15
      return 0x38bdf8
    }
    // Keep default Occupancy mode clean and architectural: subtle rim only for actively wave-reserved picks
    if (slot.reservedQty > 0) return 0x38bdf8
    return null
  }

  public updateRoutes(
    optimalRoute: RouteResult | null,
    baselineRoute: RouteResult | null,
    showBaseline: boolean,
  ): void {
    if (optimalRoute && optimalRoute.waypoints.length >= 2) {
      const ribbonGeo = this.buildFlatRibbonGeometry(optimalRoute, 0.56, 0.075)
      this.optimalRouteMesh.geometry.dispose()
      this.optimalRouteMesh.geometry = ribbonGeo
      this.optimalRouteMesh.visible = true
      this.rebuildForkliftPathCache(optimalRoute)
    } else {
      this.optimalRouteMesh.visible = false
      this.pathSegments = []
      this.pathTotalLength = 0
      this.pathStops = []
      this.targetBeamMesh.visible = false
    }

    if (showBaseline && baselineRoute && baselineRoute.waypoints.length >= 2) {
      const points = baselineRoute.waypoints.map(
        (wp) => new THREE.Vector3(wp.xMm / 1000, 0.125, wp.zMm / 1000),
      )
      const lineGeo = new THREE.BufferGeometry().setFromPoints(points)
      this.baselineRouteLine.geometry.dispose()
      this.baselineRouteLine.geometry = lineGeo
      this.baselineRouteLine.computeLineDistances()
      this.baselineRouteLine.visible = true
    } else {
      this.baselineRouteLine.visible = false
    }
  }

  /**
   * Expands 180-degree dead-end aisle dips (e.g. Return / Midpoint / Largest-Gap / DP
   * dips into dead-end aisles like A06/A07) into crisp separated twin-lane U-turn loops
   * (±0.32m inside the 2.8m aisle clearway) so inbound and outbound chevrons never stack
   * on the same centerline or double-alpha at T-junctions.
   */
  private expandDeadEndUTurns(cleanPts: readonly Point2D[], halfW: number): Point2D[] {
    const n = cleanPts.length
    if (n < 3) return cleanPts.slice()

    const laneOffset = halfW + 0.04 // 0.32m -> 0.08m clean lane separation inside 2.8m aisle
    const expanded: Point2D[] = [cleanPts[0]!]

    let i = 1
    while (i < n) {
      const prev = cleanPts[i - 1]!
      const cur = cleanPts[i]!
      const next = i + 1 < n ? cleanPts[i + 1] : undefined

      if (next) {
        const dx0 = cur.x - prev.x
        const dz0 = cur.z - prev.z
        const dx1 = next.x - cur.x
        const dz1 = next.z - cur.z
        const l0 = Math.hypot(dx0, dz0)
        const l1 = Math.hypot(dx1, dz1)

        if (l0 > 0.3 && l1 > 0.3) {
          const inX = dx0 / l0
          const inZ = dz0 / l0
          const outX = dx1 / l1
          const outZ = dz1 / l1
          const dot = inX * outX + inZ * outZ
          const returnsToSameJunction = Math.hypot(next.x - prev.x, next.z - prev.z) < 0.05

          if (dot <= -0.95 && returnsToSameJunction) {
            const nInX = -inZ
            const nInZ = inX

            let entrySide = 1
            if (expanded.length >= 2) {
              const beforePrev = expanded[expanded.length - 2]!
              const px = prev.x - beforePrev.x
              const pz = prev.z - beforePrev.z
              const pLen = Math.hypot(px, pz)
              if (pLen > 1e-4) {
                const align = (px * nInX + pz * nInZ) / pLen
                if (Math.abs(align) > 0.3) {
                  entrySide = align < 0 ? 1 : -1
                }
              }
            } else if (i + 2 < n) {
              const afterNext = cleanPts[i + 2]!
              const nx = afterNext.x - next.x
              const nz = afterNext.z - next.z
              const nLen = Math.hypot(nx, nz)
              if (nLen > 1e-4) {
                const align = (nx * nInX + nz * nInZ) / nLen
                if (Math.abs(align) > 0.3) {
                  entrySide = align > 0 ? 1 : -1
                }
              }
            }

            const ox = nInX * entrySide * laneOffset
            const oz = nInZ * entrySide * laneOffset

            // Replace shared T-junction entry point with offset entry, twin-lane loop & offset exit
            expanded[expanded.length - 1] = { x: prev.x + ox, z: prev.z + oz }
            expanded.push({ x: cur.x + ox, z: cur.z + oz })
            expanded.push({ x: cur.x - ox, z: cur.z - oz })
            expanded.push({ x: next.x - ox, z: next.z - oz })
            i += 2
            continue
          }
        }
      }

      expanded.push(cur)
      i += 1
    }

    return expanded
  }

  /**
   * Builds a seamless, miter-joined flat ribbon geometry along the picking route:
   * - Collapses duplicate and strictly collinear intermediate pick points
   * - Expands dead-end 180° aisle dips into crisp twin-lane U-turn loops (zero center overlap)
   * - Emits exact 45-degree miter joins at every 90-degree turn (zero overlapping squares)
   * - Renders at uniform elevationY paired with LessDepth hardware depth testing so any
   *   residual crossing or shared cross-aisle never produces double-alpha seams
   */
  private buildFlatRibbonGeometry(
    route: RouteResult,
    widthM: number,
    elevationY: number,
  ): THREE.BufferGeometry {
    const halfW = widthM / 2

    // 1. Deduplicate consecutive waypoints
    const rawPts: Point2D[] = []
    for (let i = 0; i < route.waypoints.length; i += 1) {
      const wp = route.waypoints[i]!
      const x = wp.xMm / 1000
      const z = wp.zMm / 1000
      const prev = rawPts[rawPts.length - 1]
      if (!prev || Math.hypot(x - prev.x, z - prev.z) > 1e-4) {
        rawPts.push({ x, z })
      }
    }

    // 2. Collapse strictly collinear forward intermediate waypoints (keep corners & 180-deg reversals)
    const cleanPts: Point2D[] = []
    for (let i = 0; i < rawPts.length; i += 1) {
      const cur = rawPts[i]!
      if (cleanPts.length >= 2) {
        const prev = cleanPts[cleanPts.length - 1]!
        const prev2 = cleanPts[cleanPts.length - 2]!
        const dx0 = prev.x - prev2.x
        const dz0 = prev.z - prev2.z
        const dx1 = cur.x - prev.x
        const dz1 = cur.z - prev.z
        const l0 = Math.hypot(dx0, dz0)
        const l1 = Math.hypot(dx1, dz1)
        if (l0 > 1e-4 && l1 > 1e-4) {
          const dot = (dx0 * dx1 + dz0 * dz1) / (l0 * l1)
          if (dot > 0.999) {
            cleanPts[cleanPts.length - 1] = cur
            continue
          }
        }
      }
      cleanPts.push(cur)
    }

    // 3. Expand dead-end 180° aisle U-turns into separated twin-lane loops
    const ribbonPts = this.expandDeadEndUTurns(cleanPts, halfW)

    // 4. Split into non-reversing chains at any remaining 180-degree reversal (dot <= -0.95)
    const chains: Point2D[][] = []
    if (ribbonPts.length >= 2) {
      let currentChain: Point2D[] = [ribbonPts[0]!, ribbonPts[1]!]
      for (let i = 2; i < ribbonPts.length; i += 1) {
        const a = currentChain[currentChain.length - 2]!
        const b = currentChain[currentChain.length - 1]!
        const c = ribbonPts[i]!
        const dx0 = b.x - a.x
        const dz0 = b.z - a.z
        const dx1 = c.x - b.x
        const dz1 = c.z - b.z
        const l0 = Math.hypot(dx0, dz0)
        const l1 = Math.hypot(dx1, dz1)
        const dot = l0 > 1e-4 && l1 > 1e-4 ? (dx0 * dx1 + dz0 * dz1) / (l0 * l1) : 1
        if (dot <= -0.95) {
          chains.push(currentChain)
          currentChain = [b, c]
        } else {
          currentChain.push(c)
        }
      }
      chains.push(currentChain)
    }

    const positions: number[] = []
    const uvs: number[] = []
    let accDist = 0

    for (let cIdx = 0; cIdx < chains.length; cIdx += 1) {
      const pts = chains[cIdx]!
      const m = pts.length
      if (m < 2) continue

      const segCount = m - 1
      const segLens = new Float32Array(segCount)
      const normX = new Float32Array(segCount)
      const normZ = new Float32Array(segCount)

      for (let i = 0; i < segCount; i += 1) {
        const p0 = pts[i]!
        const p1 = pts[i + 1]!
        const dx = p1.x - p0.x
        const dz = p1.z - p0.z
        const len = Math.max(1e-4, Math.hypot(dx, dz))
        segLens[i] = len
        normX[i] = -dz / len
        normZ[i] = dx / len
      }

      const leftX = new Float32Array(m)
      const leftZ = new Float32Array(m)
      const rightX = new Float32Array(m)
      const rightZ = new Float32Array(m)

      for (let k = 0; k < m; k += 1) {
        const p = pts[k]!
        if (k === 0) {
          const nx = normX[0]!
          const nz = normZ[0]!
          leftX[k] = p.x + nx * halfW
          leftZ[k] = p.z + nz * halfW
          rightX[k] = p.x - nx * halfW
          rightZ[k] = p.z - nz * halfW
        } else if (k === m - 1) {
          const nx = normX[segCount - 1]!
          const nz = normZ[segCount - 1]!
          leftX[k] = p.x + nx * halfW
          leftZ[k] = p.z + nz * halfW
          rightX[k] = p.x - nx * halfW
          rightZ[k] = p.z - nz * halfW
        } else {
          const nx0 = normX[k - 1]!
          const nz0 = normZ[k - 1]!
          const nx1 = normX[k]!
          const nz1 = normZ[k]!
          let mx = nx0 + nx1
          let mz = nz0 + nz1
          const mLen = Math.hypot(mx, mz)
          if (mLen < 1e-5) {
            mx = nx1
            mz = nz1
          } else {
            mx /= mLen
            mz /= mLen
          }
          const denom = mx * nx0 + mz * nz0
          const miterDist = Math.min(halfW * 1.5, halfW / Math.max(0.35, denom))
          leftX[k] = p.x + mx * miterDist
          leftZ[k] = p.z + mz * miterDist
          rightX[k] = p.x - mx * miterDist
          rightZ[k] = p.z - mz * miterDist
        }
      }

      // Uniform elevationY paired with THREE.LessDepth guarantees 0 double-alpha seams anywhere!
      for (let i = 0; i < segCount; i += 1) {
        const u0 = accDist / 1.8
        accDist += segLens[i]!
        const u1 = accDist / 1.8

        const ax = leftX[i]!
        const az = leftZ[i]!
        const bx = rightX[i]!
        const bz = rightZ[i]!
        const cx = leftX[i + 1]!
        const cz = leftZ[i + 1]!
        const dxp = rightX[i + 1]!
        const dzp = rightZ[i + 1]!

        positions.push(
          ax, elevationY, az,
          bx, elevationY, bz,
          cx, elevationY, cz,
          bx, elevationY, bz,
          dxp, elevationY, dzp,
          cx, elevationY, cz,
        )
        uvs.push(
          u0, 0,
          u0, 1,
          u1, 0,
          u0, 1,
          u1, 1,
          u1, 0,
        )
      }
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    return geo
  }

  private rebuildForkliftPathCache(route: RouteResult): void {
    const segments: PathSegmentCache[] = []
    let acc = 0
    for (let i = 1; i < route.waypoints.length; i += 1) {
      const a = route.waypoints[i - 1]!
      const b = route.waypoints[i]!
      const x0 = a.xMm / 1000
      const z0 = a.zMm / 1000
      const x1 = b.xMm / 1000
      const z1 = b.zMm / 1000
      const len = Math.hypot(x1 - x0, z1 - z0)
      if (len > 1e-4) {
        segments.push({ x0, z0, x1, z1, length: len, startDist: acc })
        acc += len
      }
    }

    this.pathSegments = segments
    this.pathTotalLength = acc
    this.forkliftProgressDist = 0
    this.forkliftPauseTimer = 0
    this.lastVisitedStopIdx = -1
    this.activeStopTarget = null
    this.hasForkliftHeading = false
    this.targetBeamMesh.visible = false

    if (segments.length > 0) {
      const first = segments[0]!
      this.forkliftX = first.x0
      this.forkliftZ = first.z0
      this.forkliftHeadingY = Math.atan2(first.x1 - first.x0, first.z1 - first.z0)
      this.hasForkliftHeading = true
      this.updateVehicleInstances()
    }

    const pickWaypointBySlot = new Map<string, { xMm: number; zMm: number }>()
    for (const wp of route.waypoints) {
      if (wp.kind === 'pick-stop' && wp.slotId) {
        pickWaypointBySlot.set(wp.slotId, { xMm: wp.xMm, zMm: wp.zMm })
      }
    }

    const stops: PathStopTarget[] = []
    for (const stop of route.orderedStops) {
      const idx = this.slotIndexById.get(stop.slotId)
      const slot = idx !== undefined ? this.slots[idx] : undefined
      const wp = pickWaypointBySlot.get(stop.slotId)
      if (!slot && !wp) {
        continue
      }
      const slotX = slot ? slot.centerMm.xMm / 1000 : wp!.xMm / 1000
      const slotZ = slot ? slot.centerMm.zMm / 1000 : wp!.zMm / 1000
      const slotY = LEVEL_SPECS[stop.level].minYMm / 1000 + 0.16

      let bestDist = 0
      let bestSq = Infinity
      const targetX = (wp ? wp.xMm : slot!.centerMm.xMm) / 1000
      const targetZ = (wp ? wp.zMm : slot!.centerMm.zMm) / 1000
      for (const seg of segments) {
        const vx = seg.x1 - seg.x0
        const vz = seg.z1 - seg.z0
        const lenSq = vx * vx + vz * vz
        const proj =
          lenSq > 1e-6
            ? Math.max(0, Math.min(1, ((targetX - seg.x0) * vx + (targetZ - seg.z0) * vz) / lenSq))
            : 0
        const px = seg.x0 + vx * proj
        const pz = seg.z0 + vz * proj
        const dSq = (px - targetX) ** 2 + (pz - targetZ) ** 2
        if (dSq < bestSq) {
          bestSq = dSq
          bestDist = seg.startDist + proj * seg.length
        }
      }
      stops.push({ distAlongPath: bestDist, slotX, slotZ, slotY, level: stop.level })
    }
    stops.sort((a, b) => a.distAlongPath - b.distAlongPath)
    this.pathStops = stops
  }

  private updateVehicleInstances(): void {
    // 1. Forklift world transform
    this.scratchPos.set(this.forkliftX, 0, this.forkliftZ)
    this.scratchQuat.setFromAxisAngle(UP_AXIS, this.forkliftHeadingY)
    this.scratchVehicleMatrix.compose(this.scratchPos, this.scratchQuat, SCALE_ONE)

    const staticCount = this.forkliftStaticLocalMats.length
    for (let i = 0; i < staticCount; i += 1) {
      this.scratchPartMatrix.multiplyMatrices(
        this.scratchVehicleMatrix,
        this.forkliftStaticLocalMats[i]!,
      )
      this.vehicleBodyInst.setMatrixAt(i, this.scratchPartMatrix)
    }

    // Telescoping inner mast (index = staticCount)
    const forkY = this.currentForkHeightM
    const innerMastH = Math.max(2.0, forkY + 1.05)
    this.scratchLocalMatrix.compose(
      this.scratchPos.set(0, innerMastH / 2 + 0.2, 0.6),
      this.identityQuat,
      this.scratchScale.set(0.52, innerMastH, 0.07),
    )
    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.scratchLocalMatrix)
    this.vehicleBodyInst.setMatrixAt(staticCount, this.scratchPartMatrix)

    // Forklift backrest + twin forks (indices = staticCount + 1..3)
    this.scratchLocalMatrix.compose(
      this.scratchPos.set(0, forkY + 0.34, 0.66),
      this.identityQuat,
      this.scratchScale.set(0.92, 0.62, 0.07),
    )
    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.scratchLocalMatrix)
    this.vehicleBodyInst.setMatrixAt(staticCount + 1, this.scratchPartMatrix)

    this.scratchLocalMatrix.compose(
      this.scratchPos.set(-0.26, forkY + 0.04, 1.18),
      this.identityQuat,
      this.scratchScale.set(0.1, 0.045, 1.02),
    )
    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.scratchLocalMatrix)
    this.vehicleBodyInst.setMatrixAt(staticCount + 2, this.scratchPartMatrix)

    this.scratchLocalMatrix.compose(
      this.scratchPos.set(0.26, forkY + 0.04, 1.18),
      this.identityQuat,
      this.scratchScale.set(0.1, 0.045, 1.02),
    )
    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.scratchLocalMatrix)
    this.vehicleBodyInst.setMatrixAt(staticCount + 3, this.scratchPartMatrix)

    // Forklift carried pallet & kraft carton
    this.scratchLocalMatrix.compose(
      this.scratchPos.set(0, forkY + 0.13, 1.2),
      this.identityQuat,
      this.scratchScale.set(0.94, 0.12, 0.94),
    )
    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.scratchLocalMatrix)
    this.palletMesh.setMatrixAt(this.forkliftCarrierIdx, this.scratchPartMatrix)

    this.scratchLocalMatrix.compose(
      this.scratchPos.set(0, forkY + 0.51, 1.2),
      this.identityQuat,
      this.scratchScale.set(0.86, 0.64, 0.86),
    )
    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.scratchLocalMatrix)
    this.pickableSlotsMesh.setMatrixAt(this.forkliftCarrierIdx, this.scratchPartMatrix)

    // 2. Inbound Staging AGV world transform
    this.scratchPos.set(this.agvX, 0, this.agvZ)
    this.scratchQuat.setFromAxisAngle(UP_AXIS, this.agvHeadingY)
    this.scratchVehicleMatrix.compose(this.scratchPos, this.scratchQuat, SCALE_ONE)

    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.agvBaseLocalMat)
    this.vehicleBodyInst.setMatrixAt(staticCount + 4, this.scratchPartMatrix)

    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.agvLedLocalMat)
    this.vehicleBodyInst.setMatrixAt(staticCount + 5, this.scratchPartMatrix)

    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.agvPalletLocalMat)
    this.palletMesh.setMatrixAt(this.agvCarrierIdx, this.scratchPartMatrix)

    this.scratchPartMatrix.multiplyMatrices(this.scratchVehicleMatrix, this.agvCargoLocalMat)
    this.pickableSlotsMesh.setMatrixAt(this.agvCarrierIdx, this.scratchPartMatrix)

    this.vehicleBodyInst.instanceMatrix.needsUpdate = true
    this.palletMesh.instanceMatrix.needsUpdate = true
    this.pickableSlotsMesh.instanceMatrix.needsUpdate = true
  }

  public updateAnimation(dtSeconds: number, speedMultiplier: number, isPlaying: boolean): void {
    this.animClock += dtSeconds

    // Always progress 3D Re-Slot highlight pulse even when simulation playback is paused
    if (this.reslotPulseActive) {
      this.reslotPulseElapsed += dtSeconds
      if (this.reslotPulseElapsed >= this.reslotPulseDuration) {
        this.restorePulsedSlotsToBaseline()
      } else {
        this.applyReslotPulseVisuals()
      }
    }

    // Subtle flowing emerald-teal chevrons along floor optimal route
    if (this.optimalRouteMesh.visible) {
      this.routeChevronTex.offset.x -= dtSeconds * (isPlaying ? 1.15 : 0.35)
    }

    // Subtle amber warning beacon pulse on forklift (inside batched vehicleBodyInst)
    const pulse = 0.65 + 0.35 * Math.sin(this.animClock * 9)
    this.tempColor.setRGB(1.0 * pulse, 0.72 * pulse, 0.12 * pulse)
    this.vehicleBodyInst.setColorAt(FORKLIFT_BEACON_INSTANCE_IDX, this.tempColor)
    if (this.vehicleBodyInst.instanceColor) {
      this.vehicleBodyInst.instanceColor.needsUpdate = true
    }

    if (!isPlaying) {
      return
    }

    // Inbound staging AGV smooth shuttle with damped heading turnarounds
    const speedScale = 0.65 + Math.log2(Math.max(1, speedMultiplier)) * 0.4
    this.stagingAgvPhase = (this.stagingAgvPhase + dtSeconds * 0.18 * speedScale) % 1
    const stX = this.topology.stagingDepotMm.xMm / 1000
    const stZ = this.topology.frontCrossAisleCenterZMm / 1000
    const stZ2 = this.topology.backCrossAisleCenterZMm / 1000
    const p = this.stagingAgvPhase
    const goBack = p < 0.5
    const localT = goBack ? p * 2 : (p - 0.5) * 2
    const eased = localT * localT * (3 - 2 * localT)
    this.agvX = stX + 1.8
    this.agvZ = goBack ? stZ + (stZ2 - stZ) * eased : stZ2 + (stZ - stZ2) * eased
    this.agvHeadingY = dampAngle(this.agvHeadingY, goBack ? Math.PI : 0, 9, dtSeconds)

    if (this.pathTotalLength > 0.1 && this.pathSegments.length > 0) {
      const travelSpeedMps = 4.6 * (0.7 + Math.log2(Math.max(1, speedMultiplier)) * 0.45)

      let desiredForkY = 0.25
      if (this.forkliftPauseTimer > 0) {
        this.forkliftPauseTimer -= dtSeconds
        if (this.activeStopTarget) {
          const elapsed = this.forkliftPauseDuration - Math.max(0, this.forkliftPauseTimer)
          const liftProgress = Math.min(
            1,
            elapsed / Math.max(0.25, this.forkliftPauseDuration * 0.42),
          )
          const lowerProgress =
            elapsed > this.forkliftPauseDuration * 0.72
              ? (elapsed - this.forkliftPauseDuration * 0.72) / (this.forkliftPauseDuration * 0.28)
              : 0
          const targetLiftY = Math.max(0.25, this.activeStopTarget.slotY - 0.08)
          desiredForkY =
            lowerProgress > 0
              ? targetLiftY + (0.25 - targetLiftY) * Math.min(1, lowerProgress)
              : 0.25 + (targetLiftY - 0.25) * liftProgress

          const beamH = Math.max(0.6, this.activeStopTarget.slotY)
          this.targetBeamMesh.position.set(
            this.activeStopTarget.slotX,
            beamH / 2,
            this.activeStopTarget.slotZ,
          )
          this.targetBeamMesh.scale.set(1, beamH, 1)
          this.targetBeamMesh.visible = true
        }

        if (this.forkliftPauseTimer <= 0) {
          this.activeStopTarget = null
          this.targetBeamMesh.visible = false
        }
      } else {
        const prevDist = this.forkliftProgressDist
        let nextDist = prevDist + travelSpeedMps * dtSeconds
        if (nextDist >= this.pathTotalLength) {
          nextDist %= this.pathTotalLength
          this.lastVisitedStopIdx = -1
        }

        for (let i = 0; i < this.pathStops.length; i += 1) {
          const stop = this.pathStops[i]!
          if (
            i > this.lastVisitedStopIdx &&
            prevDist <= stop.distAlongPath &&
            nextDist >= stop.distAlongPath
          ) {
            this.lastVisitedStopIdx = i
            this.activeStopTarget = stop
            this.forkliftPauseDuration = Math.max(0.7, 1.55 / Math.sqrt(Math.max(1, speedMultiplier)))
            this.forkliftPauseTimer = this.forkliftPauseDuration
            nextDist = stop.distAlongPath
            break
          }
        }
        this.forkliftProgressDist = nextDist
      }

      this.currentForkHeightM +=
        (desiredForkY - this.currentForkHeightM) * (1 - Math.exp(-9 * dtSeconds))

      let seg = this.pathSegments[this.pathSegments.length - 1]
      for (let i = 0; i < this.pathSegments.length; i += 1) {
        const s = this.pathSegments[i]!
        if (
          this.forkliftProgressDist >= s.startDist &&
          this.forkliftProgressDist <= s.startDist + s.length + 1e-4
        ) {
          seg = s
          break
        }
      }

      if (seg) {
        const t = Math.max(0, Math.min(1, (this.forkliftProgressDist - seg.startDist) / seg.length))
        this.forkliftX = seg.x0 + (seg.x1 - seg.x0) * t
        this.forkliftZ = seg.z0 + (seg.z1 - seg.z0) * t
        const targetHeading = Math.atan2(seg.x1 - seg.x0, seg.z1 - seg.z0)
        if (!this.hasForkliftHeading) {
          this.forkliftHeadingY = targetHeading
          this.hasForkliftHeading = true
        } else {
          this.forkliftHeadingY = dampAngle(this.forkliftHeadingY, targetHeading, 11, dtSeconds)
        }
      }
    }

    this.updateVehicleInstances()
  }

  public getSlotByInstanceId(instanceId: number): SlotState | null {
    if (instanceId < 0 || instanceId >= this.slots.length) return null
    return this.slots[instanceId] ?? null
  }

  public getSlotWorldCenter(slotId: SlotId): THREE.Vector3 | null {
    const idx = this.slotIndexById.get(slotId)
    if (idx === undefined) return null
    const slot = this.slots[idx]
    if (!slot) return null
    return new THREE.Vector3(
      slot.centerMm.xMm / 1000,
      slot.centerMm.yMm / 1000,
      slot.centerMm.zMm / 1000,
    )
  }

  public dispose(): void {
    this.optimalRouteMesh.geometry.dispose()
    this.baselineRouteLine.geometry.dispose()
    for (const d of this.disposables) {
      d.dispose()
    }
    this.disposables.length = 0
  }
}
