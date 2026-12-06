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
import { createCartonTexture, createEpoxyFloorTexture } from './textures'

interface RackMemberRecord {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly level: RackLevel | 0 // 0 = vertical upright column
  readonly colorHex: number
}

interface AgvLocalPart {
  readonly lx: number
  readonly ly: number
  readonly lz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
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

const AGV_PARTS: readonly AgvLocalPart[] = [
  // Main low-profile AGV chassis
  { lx: 0, ly: 0.24, lz: 0, sx: 1.05, sy: 0.34, sz: 1.48, colorHex: 0x262d3a },
  // Front international orange safety bumper
  { lx: 0, ly: 0.18, lz: 0.78, sx: 1.08, sy: 0.18, sz: 0.12, colorHex: 0xff4d00 },
  // Signal mint status LED strip
  { lx: 0, ly: 0.44, lz: 0.42, sx: 0.88, sy: 0.08, sz: 0.22, colorHex: 0x00e599 },
  // Vertical picker mast left & right rails
  { lx: -0.34, ly: 1.08, lz: -0.45, sx: 0.1, sy: 1.72, sz: 0.12, colorHex: 0x4b5563 },
  { lx: 0.34, ly: 1.08, lz: -0.45, sx: 0.1, sy: 1.72, sz: 0.12, colorHex: 0x4b5563 },
  // Load platform / tote deck
  { lx: 0, ly: 0.56, lz: -0.05, sx: 0.84, sy: 0.28, sz: 0.86, colorHex: 0x94a3b8 },
]

/**
 * Renders the complete L2 warehouse interior strictly synchronized with
 * integer-mm WarehouseTopology (mapped 1 unit = 1 meter).
 *
 * Strictly budgeted at 8 DrawCalls max:
 *   1. Epoxy floor plane (5 functional zones + markings)
 *   2. Rack steel uprights & beams InstancedMesh
 *   3. Pallet bases InstancedMesh
 *   4. Cargo cartons / pickable slot volumes InstancedMesh (Raycast isolated target)
 *   5. Optimal picking route ribbon (#00E599)
 *   6. Baseline comparison picking route dashed line (#FF4D00)
 *   7. Articulated industrial AGV InstancedMesh
 *   8. Vertical target level light beam
 */
export class WarehouseInterior {
  public readonly group = new THREE.Group()
  public readonly pickableSlotsMesh: THREE.InstancedMesh

  private readonly topology: WarehouseTopology
  private readonly rackMembers: RackMemberRecord[]
  private readonly rackMesh: THREE.InstancedMesh
  private readonly palletMesh: THREE.InstancedMesh
  private readonly optimalRouteMesh: THREE.Mesh
  private readonly baselineRouteLine: THREE.Line
  private readonly agvMesh: THREE.InstancedMesh
  private readonly targetBeamMesh: THREE.Mesh
  private readonly targetBeamMat: THREE.MeshBasicMaterial

  private readonly disposables: Array<{ dispose(): void }> = []
  private readonly dummy = new THREE.Object3D()
  private readonly tempColor = new THREE.Color()

  private slots: readonly SlotState[] = []
  private slotIndexById = new Map<SlotId, number>()
  private visibleLevelSet = new Set<RackLevel>([1, 2, 3, 4])

  // AGV animation path cache
  private pathSegments: PathSegmentCache[] = []
  private pathTotalLength = 0
  private pathStops: PathStopTarget[] = []
  private agvProgressDist = 0
  private agvPauseTimer = 0
  private activeStopTarget: PathStopTarget | null = null
  private lastVisitedStopIdx = -1

  public constructor(topology: WarehouseTopology, initialSlots: readonly SlotState[]) {
    this.topology = topology
    this.group.name = 'warehouse-interior'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000

    // -----------------------------------------------------------------------
    // DrawCall 1: Epoxy Industrial Floor with 5 Functional Zones
    // -----------------------------------------------------------------------
    const floorTex = createEpoxyFloorTexture(topology)
    const floorGeo = new THREE.PlaneGeometry(lenM, depthM)
    floorGeo.rotateX(-Math.PI / 2)
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.62,
      metalness: 0.14,
    })
    const floorMesh = new THREE.Mesh(floorGeo, floorMat)
    floorMesh.position.set(lenM / 2, 0, depthM / 2)
    floorMesh.name = 'warehouse-epoxy-floor'
    this.group.add(floorMesh)
    this.disposables.push(floorTex, floorGeo, floorMat)

    // -----------------------------------------------------------------------
    // DrawCall 2: L1-L4 Steel Racking Uprights & Load Beams (InstancedMesh)
    // -----------------------------------------------------------------------
    this.rackMembers = this.buildRackMemberSpecs(topology)
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1)
    const rackMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.55,
      metalness: 0.58,
    })
    this.rackMesh = new THREE.InstancedMesh(unitBoxGeo, rackMat, this.rackMembers.length)
    this.rackMesh.name = 'warehouse-racks-instanced'
    this.applyRackMatrices()
    this.group.add(this.rackMesh)
    this.disposables.push(unitBoxGeo, rackMat)

    // -----------------------------------------------------------------------
    // DrawCall 3: Pallet Bases (InstancedMesh)
    // -----------------------------------------------------------------------
    const slotCapacity = Math.max(1, topology.totalSlots)
    const palletMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.08,
    })
    this.palletMesh = new THREE.InstancedMesh(unitBoxGeo, palletMat, slotCapacity)
    this.palletMesh.name = 'warehouse-pallets-instanced'
    this.group.add(this.palletMesh)
    this.disposables.push(palletMat)

    // -----------------------------------------------------------------------
    // DrawCall 4: Cargo Cartons / Pickable Slots (Raycast Isolated InstancedMesh)
    // -----------------------------------------------------------------------
    const cartonTex = createCartonTexture()
    const cartonMat = new THREE.MeshStandardMaterial({
      map: cartonTex,
      color: 0xffffff,
      roughness: 0.68,
      metalness: 0.12,
    })
    this.pickableSlotsMesh = new THREE.InstancedMesh(unitBoxGeo, cartonMat, slotCapacity)
    this.pickableSlotsMesh.name = 'warehouse-slots-pickable'
    this.group.add(this.pickableSlotsMesh)
    this.disposables.push(cartonTex, cartonMat)

    // -----------------------------------------------------------------------
    // DrawCall 5: Optimal Picking Route Ribbon (#00E599 Signal Mint)
    // -----------------------------------------------------------------------
    const optGeo = new THREE.BufferGeometry()
    const optMat = new THREE.MeshBasicMaterial({
      color: 0x00e599,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
    })
    this.optimalRouteMesh = new THREE.Mesh(optGeo, optMat)
    this.optimalRouteMesh.name = 'route-optimal-ribbon'
    this.optimalRouteMesh.visible = false
    this.group.add(this.optimalRouteMesh)
    this.disposables.push(optMat)

    // -----------------------------------------------------------------------
    // DrawCall 6: Baseline Comparison Route (#FF4D00 International Orange Dashed)
    // -----------------------------------------------------------------------
    const baseGeo = new THREE.BufferGeometry()
    const baseMat = new THREE.LineDashedMaterial({
      color: 0xff4d00,
      dashSize: 0.75,
      gapSize: 0.45,
      transparent: true,
      opacity: 0.82,
    })
    this.baselineRouteLine = new THREE.Line(baseGeo, baseMat)
    this.baselineRouteLine.name = 'route-baseline-dashed'
    this.baselineRouteLine.visible = false
    this.group.add(this.baselineRouteLine)
    this.disposables.push(baseMat)

    // -----------------------------------------------------------------------
    // DrawCall 7: Industrial AGV Order Picker (InstancedMesh)
    // -----------------------------------------------------------------------
    const agvMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.52,
    })
    this.agvMesh = new THREE.InstancedMesh(unitBoxGeo, agvMat, AGV_PARTS.length)
    this.agvMesh.name = 'warehouse-agv-instanced'
    for (let i = 0; i < AGV_PARTS.length; i += 1) {
      const part = AGV_PARTS[i] as AgvLocalPart
      this.tempColor.setHex(part.colorHex)
      this.agvMesh.setColorAt(i, this.tempColor)
    }
    if (this.agvMesh.instanceColor) {
      this.agvMesh.instanceColor.needsUpdate = true
    }
    this.placeAgvAt(
      topology.packingDepotMm.xMm / 1000,
      topology.frontCrossAisleCenterZMm / 1000,
      -Math.PI / 2,
    )
    this.group.add(this.agvMesh)
    this.disposables.push(agvMat)

    // -----------------------------------------------------------------------
    // DrawCall 8: Vertical Level Targeting Light Beam
    // -----------------------------------------------------------------------
    const beamGeo = new THREE.CylinderGeometry(0.14, 0.34, 1, 14, 1, true)
    this.targetBeamMat = new THREE.MeshBasicMaterial({
      color: 0xff4d00,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.targetBeamMesh = new THREE.Mesh(beamGeo, this.targetBeamMat)
    this.targetBeamMesh.name = 'agv-vertical-target-beam'
    this.targetBeamMesh.visible = false
    this.group.add(this.targetBeamMesh)
    this.disposables.push(beamGeo, this.targetBeamMat)

    if (initialSlots.length > 0) {
      this.syncSlots(initialSlots, 'occupancy', {}, () => undefined, null)
    }
  }

  private buildRackMemberSpecs(topology: WarehouseTopology): RackMemberRecord[] {
    const members: RackMemberRecord[] = []
    const storage = getStorageZoneBounds(topology)
    const rackBank = getRackBankZBounds(topology)
    const rackDepthM = RACK_DEPTH_MM / 1000
    const bayPitchM = BAY_PITCH_MM / 1000
    const rackLengthZM = (rackBank.maxZMm - rackBank.minZMm) / 1000
    const rackMinZM = rackBank.minZMm / 1000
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

        // Vertical steel uprights at every bay boundary
        for (let col = 0; col <= topology.baysPerSide; col += 1) {
          const z = rackMinZM + col * bayPitchM
          for (const px of [xFront, xBack]) {
            members.push({
              cx: px,
              cy: topHeightM / 2,
              cz: z,
              sx: 0.085,
              sy: topHeightM,
              sz: 0.085,
              level: 0,
              colorHex: 0x333c4a,
            })
          }
        }

        // Continuous front & back load beams per rack level (2 beams per level per rack row!)
        for (let lv = 1; lv <= topology.levelCount; lv += 1) {
          const level = lv as RackLevel
          const beamY = LEVEL_SPECS[level].minYMm / 1000 + 0.07
          const isGolden = level === GOLDEN_ZONE_LEVEL
          const beamColor = isGolden ? 0xc2410c : 0x475569
          for (const px of [xFront, xBack]) {
            members.push({
              cx: px,
              cy: beamY,
              cz: rackCenterZM,
              sx: 0.075,
              sy: 0.11,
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

  private applyRackMatrices(): void {
    let maxVisibleY = LEVEL_SPECS[1].maxYMm / 1000
    for (const lv of this.visibleLevelSet) {
      const topY = LEVEL_SPECS[lv].maxYMm / 1000
      if (topY > maxVisibleY) {
        maxVisibleY = topY
      }
    }

    for (let i = 0; i < this.rackMembers.length; i += 1) {
      const m = this.rackMembers[i] as RackMemberRecord
      if (m.level === 0) {
        // Trim upright column cleanly to highest visible level
        const clippedH = Math.min(m.sy, maxVisibleY)
        this.dummy.position.set(m.cx, clippedH / 2, m.cz)
        this.dummy.scale.set(m.sx, clippedH, m.sz)
      } else if (this.visibleLevelSet.has(m.level)) {
        this.dummy.position.set(m.cx, m.cy, m.cz)
        this.dummy.scale.set(m.sx, m.sy, m.sz)
      } else {
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
      }
      this.dummy.rotation.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.rackMesh.setMatrixAt(i, this.dummy.matrix)
      this.tempColor.setHex(m.colorHex)
      this.rackMesh.setColorAt(i, this.tempColor)
    }

    this.rackMesh.instanceMatrix.needsUpdate = true
    if (this.rackMesh.instanceColor) {
      this.rackMesh.instanceColor.needsUpdate = true
    }
  }

  public setVisibleLevels(levels: readonly RackLevel[]): void {
    this.visibleLevelSet = new Set(levels)
    this.applyRackMatrices()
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

    // Compute velocity percentile scale for live ABC heatmap
    let maxVelocity = 1
    for (const v of Object.values(skuVelocity)) {
      if (v > maxVelocity) {
        maxVelocity = v
      }
    }

    const totalCount = Math.min(slots.length, this.pickableSlotsMesh.count)
    for (let i = 0; i < totalCount; i += 1) {
      const slot = slots[i] as SlotState
      this.slotIndexById.set(slot.slotId, i)

      const isVisibleLevel = this.visibleLevelSet.has(slot.address.level)
      if (!isVisibleLevel) {
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
        continue
      }

      const cx = slot.centerMm.xMm / 1000
      const cz = slot.centerMm.zMm / 1000
      const baseBeamTopY = slot.boundsMm.minYMm / 1000 + 0.12
      const clearHeightM = LEVEL_SPECS[slot.address.level].clearHeightMm / 1000
      const isSelected = slot.slotId === selectedSlotId

      if (slot.onHandQty > 0 && slot.skuId !== null) {
        const sku = getSkuById(slot.skuId)
        const fillRatio = sku ? Math.min(1, slot.onHandQty / Math.max(1, sku.unitsPerPallet)) : 0.65

        // Pallet base instance
        const palletH = 0.13
        this.dummy.position.set(cx, baseBeamTopY + palletH / 2, cz)
        this.dummy.scale.set(1.06, palletH, 1.16)
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)
        this.tempColor.setHex(isSelected ? 0x00e599 : 0x5c4c3a)
        this.palletMesh.setColorAt(i, this.tempColor)

        // Cargo carton instance seated on pallet
        const maxCargoH = Math.max(0.45, clearHeightM - 0.24)
        const cargoH = Math.min(maxCargoH, 0.36 + fillRatio * (maxCargoH - 0.36))
        const cargoW = sku?.isHeavyPallet ? 1.04 : 0.96
        const cargoD = sku?.isHeavyPallet ? 1.12 : 1.06
        this.dummy.position.set(cx, baseBeamTopY + palletH + cargoH / 2, cz)
        this.dummy.scale.set(cargoW, cargoH, cargoD)
        this.dummy.updateMatrix()
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)

        const hex = isSelected
          ? 0xf8fafc
          : this.resolveSlotColorHex(slot, sku, overlayMode, skuVelocity, maxVelocity)
        this.tempColor.setHex(hex)
        this.pickableSlotsMesh.setColorAt(i, this.tempColor)
      } else {
        // Hide pallet for empty slot
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)

        // Low-profile subtle slot footprint pad (keeps empty slots clickable without clutter)
        this.dummy.position.set(cx, baseBeamTopY + 0.025, cz)
        this.dummy.scale.set(0.92, 0.04, 1.04)
        this.dummy.updateMatrix()
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
        this.tempColor.setHex(isSelected ? 0x00e599 : 0x1d232e)
        this.pickableSlotsMesh.setColorAt(i, this.tempColor)
      }
    }

    // Zero any trailing unused instances
    for (let i = totalCount; i < this.pickableSlotsMesh.count; i += 1) {
      this.dummy.position.set(0, -100, 0)
      this.dummy.scale.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.palletMesh.setMatrixAt(i, this.dummy.matrix)
      this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
    }

    this.palletMesh.instanceMatrix.needsUpdate = true
    if (this.palletMesh.instanceColor) {
      this.palletMesh.instanceColor.needsUpdate = true
    }
    this.pickableSlotsMesh.instanceMatrix.needsUpdate = true
    if (this.pickableSlotsMesh.instanceColor) {
      this.pickableSlotsMesh.instanceColor.needsUpdate = true
    }
    this.pickableSlotsMesh.computeBoundingSphere()
  }

  private resolveSlotColorHex(
    slot: SlotState,
    sku: SkuDefinition | undefined,
    overlayMode: SlotOverlayMode,
    skuVelocity: Readonly<Record<string, number>>,
    maxVelocity: number,
  ): number {
    if (overlayMode === 'weight-load') {
      const ratio = slot.maxWeightKg > 0 ? slot.currentWeightKg / slot.maxWeightKg : 0
      if (ratio >= 0.85) return 0xef4444
      if (ratio >= 0.65) return 0xff4d00
      if (ratio >= 0.35) return 0xf59e0b
      return 0x00e599
    }

    if (overlayMode === 'abc-heatmap') {
      const vel = slot.skuId ? (skuVelocity[slot.skuId] ?? 0) : 0
      const normVel = vel / maxVelocity
      if (normVel >= 0.55 || (vel === 0 && sku?.abcClass === 'A')) {
        return 0xff4d00 // International Orange hot zone
      }
      if (normVel >= 0.22 || (vel === 0 && sku?.abcClass === 'B')) {
        return 0xd97706 // Warm amber medium zone
      }
      return 0x2c3b52 // Cool slate slow reserve
    }

    // Default 'occupancy'
    if (slot.reservedQty > 0) {
      return 0xf59e0b // Active wave allocation lock
    }
    if (sku?.isHeavyPallet) {
      return 0x64748b // Industrial heavy steel-slate crate
    }
    if (slot.status === 'full') {
      return 0x00c888 // Healthy stocked pallet
    }
    return 0x4b6a88 // Partial stock carton
  }

  public updateRoutes(
    optimalRoute: RouteResult | null,
    baselineRoute: RouteResult | null,
    showBaseline: boolean,
  ): void {
    // 1. Optimal route ribbon (#00E599)
    if (optimalRoute && optimalRoute.waypoints.length >= 2) {
      const ribbonGeo = this.buildFlatRibbonGeometry(optimalRoute, 0.34, 0.085)
      this.optimalRouteMesh.geometry.dispose()
      this.optimalRouteMesh.geometry = ribbonGeo
      this.optimalRouteMesh.visible = true
      this.rebuildAgvPathCache(optimalRoute)
    } else {
      this.optimalRouteMesh.visible = false
      this.pathSegments = []
      this.pathTotalLength = 0
      this.pathStops = []
      this.targetBeamMesh.visible = false
    }

    // 2. Baseline dashed comparison route (#FF4D00)
    if (showBaseline && baselineRoute && baselineRoute.waypoints.length >= 2) {
      const points = baselineRoute.waypoints.map(
        (wp) => new THREE.Vector3(wp.xMm / 1000, 0.145, wp.zMm / 1000),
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

  private buildFlatRibbonGeometry(
    route: RouteResult,
    widthM: number,
    elevationY: number,
  ): THREE.BufferGeometry {
    const halfW = widthM / 2
    const positions: number[] = []

    for (let i = 1; i < route.waypoints.length; i += 1) {
      const p0 = route.waypoints[i - 1]!
      const p1 = route.waypoints[i]!
      const x0 = p0.xMm / 1000
      const z0 = p0.zMm / 1000
      const x1 = p1.xMm / 1000
      const z1 = p1.zMm / 1000
      const dx = x1 - x0
      const dz = z1 - z0
      const len = Math.hypot(dx, dz)
      if (len < 1e-4) {
        continue
      }
      // Perpendicular normal in XZ plane + slight overlap extension to seal 90-deg corners
      const nx = (-dz / len) * halfW
      const nz = (dx / len) * halfW
      const ex = (dx / len) * halfW
      const ez = (dz / len) * halfW

      const ax = x0 - ex + nx
      const az = z0 - ez + nz
      const bx = x0 - ex - nx
      const bz = z0 - ez - nz
      const cx = x1 + ex + nx
      const cz = z1 + ez + nz
      const dxp = x1 + ex - nx
      const dzp = z1 + ez - nz

      positions.push(
        ax, elevationY, az,
        bx, elevationY, bz,
        cx, elevationY, cz,
        bx, elevationY, bz,
        dxp, elevationY, dzp,
        cx, elevationY, cz,
      )
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.computeVertexNormals()
    return geo
  }

  private rebuildAgvPathCache(route: RouteResult): void {
    const segments: PathSegmentCache[] = []
    const stops: PathStopTarget[] = []
    let accDist = 0

    for (let i = 1; i < route.waypoints.length; i += 1) {
      const p0 = route.waypoints[i - 1]!
      const p1 = route.waypoints[i]!
      const x0 = p0.xMm / 1000
      const z0 = p0.zMm / 1000
      const x1 = p1.xMm / 1000
      const z1 = p1.zMm / 1000
      const len = Math.hypot(x1 - x0, z1 - z0)
      if (len > 1e-4) {
        segments.push({ x0, z0, x1, z1, length: len, startDist: accDist })
        accDist += len
      }
      if (p1.kind === 'pick-stop' && p1.slotId !== undefined) {
        const slotIdx = this.slotIndexById.get(p1.slotId)
        const slot = slotIdx !== undefined ? this.slots[slotIdx] : undefined
        if (slot) {
          stops.push({
            distAlongPath: accDist,
            slotX: slot.centerMm.xMm / 1000,
            slotZ: slot.centerMm.zMm / 1000,
            slotY: slot.centerMm.yMm / 1000,
            level: slot.address.level,
          })
        }
      }
    }

    this.pathSegments = segments
    this.pathTotalLength = accDist
    this.pathStops = stops
    this.agvProgressDist = 0
    this.agvPauseTimer = 0
    this.activeStopTarget = null
    this.lastVisitedStopIdx = -1
  }

  public updateAnimation(dtSeconds: number, speedMultiplier: number, isPlaying: boolean): void {
    if (this.pathTotalLength <= 0 || this.pathSegments.length === 0) {
      this.targetBeamMesh.visible = false
      return
    }

    if (isPlaying) {
      if (this.agvPauseTimer > 0) {
        this.agvPauseTimer = Math.max(0, this.agvPauseTimer - dtSeconds)
        if (this.agvPauseTimer === 0) {
          this.activeStopTarget = null
        }
      } else {
        // Visual AGV speed scaled pleasantly for 1x / 5x / 20x playback
        const visualMps = 4.2 + Math.log2(Math.max(1, speedMultiplier)) * 3.8
        const prevDist = this.agvProgressDist
        this.agvProgressDist += visualMps * dtSeconds

        // Detect crossing a pick-stop along the path -> trigger vertical level light beam
        for (let i = 0; i < this.pathStops.length; i += 1) {
          const st = this.pathStops[i] as PathStopTarget
          if (
            i !== this.lastVisitedStopIdx &&
            st.distAlongPath >= prevDist &&
            st.distAlongPath <= this.agvProgressDist
          ) {
            this.agvProgressDist = st.distAlongPath
            this.lastVisitedStopIdx = i
            this.activeStopTarget = st
            this.agvPauseTimer = 0.52 / Math.max(1, Math.sqrt(speedMultiplier))
            break
          }
        }

        if (this.agvProgressDist >= this.pathTotalLength) {
          this.agvProgressDist = 0
          this.lastVisitedStopIdx = -1
          this.activeStopTarget = null
        }
      }
    }

    // Interpolate AGV world position & heading along current segment
    let seg = this.pathSegments[this.pathSegments.length - 1] as PathSegmentCache
    for (let i = 0; i < this.pathSegments.length; i += 1) {
      const s = this.pathSegments[i] as PathSegmentCache
      if (this.agvProgressDist <= s.startDist + s.length) {
        seg = s
        break
      }
    }
    const localT = Math.min(1, Math.max(0, (this.agvProgressDist - seg.startDist) / seg.length))
    const x = seg.x0 + (seg.x1 - seg.x0) * localT
    const z = seg.z0 + (seg.z1 - seg.z0) * localT
    const yaw = Math.atan2(seg.x1 - seg.x0, seg.z1 - seg.z0)
    this.placeAgvAt(x, z, yaw)

    // Render vertical targeting beam directly onto target slot level height (L1-L4)
    if (this.activeStopTarget !== null) {
      const targetH = Math.max(0.9, this.activeStopTarget.slotY)
      this.targetBeamMesh.position.set(
        this.activeStopTarget.slotX,
        targetH / 2,
        this.activeStopTarget.slotZ,
      )
      this.targetBeamMesh.scale.set(1, targetH, 1)
      this.targetBeamMat.color.setHex(
        this.activeStopTarget.level === GOLDEN_ZONE_LEVEL ? 0x00e599 : 0xff4d00,
      )
      this.targetBeamMesh.visible = true
    } else {
      this.targetBeamMesh.visible = false
    }
  }

  private placeAgvAt(x: number, z: number, yawRad: number): void {
    const cosY = Math.cos(yawRad)
    const sinY = Math.sin(yawRad)

    for (let i = 0; i < AGV_PARTS.length; i += 1) {
      const part = AGV_PARTS[i] as AgvLocalPart
      const wx = x + part.lx * cosY + part.lz * sinY
      const wz = z - part.lx * sinY + part.lz * cosY
      this.dummy.position.set(wx, part.ly, wz)
      this.dummy.rotation.set(0, yawRad, 0)
      this.dummy.scale.set(part.sx, part.sy, part.sz)
      this.dummy.updateMatrix()
      this.agvMesh.setMatrixAt(i, this.dummy.matrix)
    }
    this.agvMesh.instanceMatrix.needsUpdate = true
  }

  public getSlotByInstanceId(instanceId: number): SlotState | null {
    const slot = this.slots[instanceId]
    if (!slot || !this.visibleLevelSet.has(slot.address.level)) {
      return null
    }
    return slot
  }

  public getSlotWorldCenter(slotId: SlotId): THREE.Vector3 | null {
    const idx = this.slotIndexById.get(slotId)
    if (idx === undefined) {
      return null
    }
    const slot = this.slots[idx]
    if (!slot || !this.visibleLevelSet.has(slot.address.level)) {
      return null
    }
    return new THREE.Vector3(
      slot.centerMm.xMm / 1000,
      slot.centerMm.yMm / 1000,
      slot.centerMm.zMm / 1000,
    )
  }

  public getTopology(): WarehouseTopology {
    return this.topology
  }

  public dispose(): void {
    this.optimalRouteMesh.geometry.dispose()
    this.baselineRouteLine.geometry.dispose()
    for (const item of this.disposables) {
      item.dispose()
    }
    this.disposables.length = 0
  }
}
