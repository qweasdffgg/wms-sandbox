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
  createWoodPalletTexture,
} from './textures'

interface RackMemberRecord {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly level: RackLevel | 0 // 0 = upright / yellow crash guard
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

/**
 * V2 Detailed Industrial Warehouse Interior:
 * - Industrial deep-blue steel uprights (#1E3A5F), classic safety-orange load beams (#EA580C),
 *   and bright yellow rack-end floor crash bollards (#FACC15), casting PCF soft shadows.
 * - Real slatted wooden pallets + corrugated cardboard / stretch-wrap cargo textures
 *   paired with crisp non-obscuring heat-zone rim highlights for Occupancy / ABC / Weight modes.
 * - Articulated counterbalance forklift with real elevating dual-stage mast & forks
 *   carrying a 3D palletized load up to exact target rack levels (L1-L4), plus an inbound putaway AGV.
 */
export class WarehouseInterior {
  public readonly group = new THREE.Group()
  public readonly pickableSlotsMesh: THREE.InstancedMesh

  private readonly topology: WarehouseTopology
  private readonly rackMembers: RackMemberRecord[]
  private readonly rackMesh: THREE.InstancedMesh
  private readonly palletMesh: THREE.InstancedMesh
  private readonly slotRimMesh: THREE.InstancedMesh
  private readonly optimalRouteMesh: THREE.Mesh
  private readonly baselineRouteLine: THREE.Line
  private readonly targetBeamMesh: THREE.Mesh
  private readonly targetBeamMat: THREE.MeshBasicMaterial

  // Articulated counterbalance forklift with real elevating mast & fork carriage
  private readonly forkliftGroup = new THREE.Group()
  private readonly forkCarriageGroup = new THREE.Group()
  private readonly innerMastMesh: THREE.Mesh
  private readonly forkliftBeaconMat: THREE.MeshBasicMaterial

  // Secondary staging -> storage inbound putaway AGV carrying an inbound pallet
  private readonly stagingAgvGroup = new THREE.Group()
  private stagingAgvPhase = 0

  private readonly disposables: Array<{ dispose(): void }> = []
  private readonly dummy = new THREE.Object3D()
  private readonly tempColor = new THREE.Color()

  private slots: readonly SlotState[] = []
  private slotIndexById = new Map<SlotId, number>()
  private visibleLevelSet = new Set<RackLevel>([1, 2, 3, 4])

  // Forklift picking animation state
  private pathSegments: PathSegmentCache[] = []
  private pathTotalLength = 0
  private pathStops: PathStopTarget[] = []
  private forkliftProgressDist = 0
  private forkliftPauseTimer = 0
  private forkliftPauseDuration = 1.4
  private currentForkHeightM = 0.25
  private activeStopTarget: PathStopTarget | null = null
  private lastVisitedStopIdx = -1
  private animClock = 0

  public constructor(topology: WarehouseTopology, initialSlots: readonly SlotState[]) {
    this.topology = topology
    this.group.name = 'warehouse-interior-v2'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000

    // -----------------------------------------------------------------------
    // 1. Matte Epoxy Industrial Floor (receives crisp rack, truck & forklift shadows)
    // -----------------------------------------------------------------------
    const floorTex = createEpoxyFloorTexture(topology)
    const floorGeo = new THREE.PlaneGeometry(lenM, depthM)
    floorGeo.rotateX(-Math.PI / 2)
    // Matte epoxy floor (high roughness eliminates overhead point-light glare blobs in 2D Ortho view)
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.88,
      metalness: 0.04,
    })
    const floorMesh = new THREE.Mesh(floorGeo, floorMat)
    floorMesh.position.set(lenM / 2, 0, depthM / 2)
    floorMesh.receiveShadow = true
    floorMesh.name = 'warehouse-epoxy-floor'
    this.group.add(floorMesh)
    this.disposables.push(floorTex, floorGeo, floorMat)

    // -----------------------------------------------------------------------
    // 2. Industrial Steel Racking: Blue Uprights (#1E3A5F), Safety-Orange Beams (#EA580C), Yellow Guards
    // -----------------------------------------------------------------------
    this.rackMembers = this.buildRackMemberSpecs(topology)
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1)
    const rackMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.44,
      metalness: 0.56,
    })
    this.rackMesh = new THREE.InstancedMesh(unitBoxGeo, rackMat, this.rackMembers.length)
    this.rackMesh.name = 'warehouse-racks-instanced'
    this.rackMesh.castShadow = true
    this.rackMesh.receiveShadow = true
    this.applyRackMatrices()
    this.group.add(this.rackMesh)
    this.disposables.push(unitBoxGeo, rackMat)

    // -----------------------------------------------------------------------
    // 3. Slatted Wooden / HDPE Pallet Bases
    // -----------------------------------------------------------------------
    const slotCapacity = Math.max(1, topology.totalSlots)
    const woodTex = createWoodPalletTexture()
    const palletMat = new THREE.MeshStandardMaterial({
      map: woodTex,
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.06,
    })
    this.palletMesh = new THREE.InstancedMesh(unitBoxGeo, palletMat, slotCapacity)
    this.palletMesh.name = 'warehouse-pallets-instanced'
    this.palletMesh.castShadow = true
    this.palletMesh.receiveShadow = true
    this.group.add(this.palletMesh)
    this.disposables.push(woodTex, palletMat)

    // -----------------------------------------------------------------------
    // 4. Corrugated Carton & Stretch-Wrapped Cargo (Raycast Isolated Target)
    // -----------------------------------------------------------------------
    const cartonTex = createCartonTexture()
    const cartonMat = new THREE.MeshStandardMaterial({
      map: cartonTex,
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.08,
    })
    this.pickableSlotsMesh = new THREE.InstancedMesh(unitBoxGeo, cartonMat, slotCapacity)
    this.pickableSlotsMesh.name = 'warehouse-slots-pickable'
    this.pickableSlotsMesh.castShadow = true
    this.pickableSlotsMesh.receiveShadow = true
    this.group.add(this.pickableSlotsMesh)
    this.disposables.push(cartonTex, cartonMat)

    // -----------------------------------------------------------------------
    // 5. Crisp Non-Obscuring Heat-Zone / Selection Rim Outline InstancedMesh
    // -----------------------------------------------------------------------
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      wireframe: true,
      transparent: true,
      opacity: 0.85,
    })
    this.slotRimMesh = new THREE.InstancedMesh(unitBoxGeo, rimMat, slotCapacity)
    this.slotRimMesh.name = 'warehouse-slots-rim-overlay'
    this.group.add(this.slotRimMesh)
    this.disposables.push(rimMat)

    // -----------------------------------------------------------------------
    // 6. Optimal Picking Route Ribbon (#00E599) & Baseline Dashed Comparison (#FF4D00)
    // -----------------------------------------------------------------------
    const optGeo = new THREE.BufferGeometry()
    const optMat = new THREE.MeshBasicMaterial({
      color: 0x00e599,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
    })
    this.optimalRouteMesh = new THREE.Mesh(optGeo, optMat)
    this.optimalRouteMesh.name = 'route-optimal-ribbon'
    this.optimalRouteMesh.visible = false
    this.group.add(this.optimalRouteMesh)
    this.disposables.push(optMat)

    const baseGeo = new THREE.BufferGeometry()
    const baseMat = new THREE.LineDashedMaterial({
      color: 0xff4d00,
      dashSize: 0.75,
      gapSize: 0.45,
      transparent: true,
      opacity: 0.84,
    })
    this.baselineRouteLine = new THREE.Line(baseGeo, baseMat)
    this.baselineRouteLine.name = 'route-baseline-dashed'
    this.baselineRouteLine.visible = false
    this.group.add(this.baselineRouteLine)
    this.disposables.push(baseMat)

    // -----------------------------------------------------------------------
    // 7. Articulated Counterbalance Forklift Carrying Real 3D Pallet Cargo
    // -----------------------------------------------------------------------
    const builtForklift = this.buildCounterbalanceForklift(unitBoxGeo, woodTex, cartonTex)
    this.innerMastMesh = builtForklift.innerMastMesh
    this.forkliftBeaconMat = builtForklift.beaconMat
    this.forkliftGroup.position.set(
      topology.packingDepotMm.xMm / 1000,
      0,
      topology.frontCrossAisleCenterZMm / 1000,
    )
    this.forkliftGroup.rotation.y = -Math.PI / 2
    this.group.add(this.forkliftGroup)

    // -----------------------------------------------------------------------
    // 8. Secondary Inbound Putaway AGV Operating Between Staging & Storage
    // -----------------------------------------------------------------------
    this.buildStagingAgv(unitBoxGeo, woodTex, cartonTex)
    this.group.add(this.stagingAgvGroup)

    // -----------------------------------------------------------------------
    // 9. Vertical Level Alignment Light Beam
    // -----------------------------------------------------------------------
    const beamGeo = new THREE.CylinderGeometry(0.12, 0.28, 1, 14, 1, true)
    this.targetBeamMat = new THREE.MeshBasicMaterial({
      color: 0x00e599,
      transparent: true,
      opacity: 0.44,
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
  }

  private buildCounterbalanceForklift(
    unitBoxGeo: THREE.BoxGeometry,
    woodTex: THREE.CanvasTexture,
    cartonTex: THREE.CanvasTexture,
  ): { innerMastMesh: THREE.Mesh; beaconMat: THREE.MeshBasicMaterial } {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xea580c, // Industrial counterbalance orange
      roughness: 0.36,
      metalness: 0.42,
    })
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x1e2430,
      roughness: 0.55,
      metalness: 0.65,
    })
    const forkMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.35,
      metalness: 0.82,
    })
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 })
    const palletMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.85 })
    const cargoMat = new THREE.MeshStandardMaterial({ map: cartonTex, roughness: 0.62 })
    const wheelGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.18, 12)
    wheelGeo.rotateZ(Math.PI / 2)
    this.disposables.push(bodyMat, darkSteelMat, forkMat, beaconMat, palletMat, cargoMat, wheelGeo)

    // Local +Z = FORWARD (mast & forks facing travel direction)
    // Heavy counterweight chassis
    const chassis = new THREE.Mesh(unitBoxGeo, bodyMat)
    chassis.scale.set(1.08, 0.66, 1.56)
    chassis.position.set(0, 0.52, -0.32)
    chassis.castShadow = true
    this.forkliftGroup.add(chassis)

    // Rear counterweight bumper
    const counterWeight = new THREE.Mesh(unitBoxGeo, darkSteelMat)
    counterWeight.scale.set(1.12, 0.42, 0.32)
    counterWeight.position.set(0, 0.44, -1.04)
    this.forkliftGroup.add(counterWeight)

    // 4-Post Overhead ROPS Safety Guard Cage
    for (const px of [-0.46, 0.46]) {
      for (const pz of [-0.92, 0.26]) {
        const post = new THREE.Mesh(unitBoxGeo, darkSteelMat)
        post.scale.set(0.06, 1.15, 0.06)
        post.position.set(px, 1.42, pz)
        post.castShadow = true
        this.forkliftGroup.add(post)
      }
    }
    const roofCage = new THREE.Mesh(unitBoxGeo, darkSteelMat)
    roofCage.scale.set(1.0, 0.07, 1.28)
    roofCage.position.set(0, 2.02, -0.33)
    roofCage.castShadow = true
    this.forkliftGroup.add(roofCage)

    // Flashing Amber Warning Beacon atop ROPS roof
    const beacon = new THREE.Mesh(unitBoxGeo, beaconMat)
    beacon.scale.set(0.18, 0.16, 0.18)
    beacon.position.set(0, 2.14, -0.78)
    this.forkliftGroup.add(beacon)

    // 4 Rubber Industrial Tires
    for (const wx of [-0.52, 0.52]) {
      for (const wz of [-0.82, 0.32]) {
        const wheel = new THREE.Mesh(wheelGeo, darkSteelMat)
        wheel.position.set(wx, 0.24, wz)
        wheel.castShadow = true
        this.forkliftGroup.add(wheel)
      }
    }

    // Outer Fixed Steel Mast Rails
    for (const mx of [-0.34, 0.34]) {
      const rail = new THREE.Mesh(unitBoxGeo, darkSteelMat)
      rail.scale.set(0.09, 2.35, 0.12)
      rail.position.set(mx, 1.32, 0.56)
      rail.castShadow = true
      this.forkliftGroup.add(rail)
    }

    // Telescoping Inner Mast Stage (scales dynamically as forks climb to L2/L3/L4!)
    const innerMastMesh = new THREE.Mesh(unitBoxGeo, forkMat)
    innerMastMesh.scale.set(0.56, 2.0, 0.08)
    innerMastMesh.position.set(0, 1.25, 0.62)
    this.forkliftGroup.add(innerMastMesh)

    // Elevating Fork Carriage + Backrest + Real 3D Pallet + Corrugated Cargo Stack
    const backrest = new THREE.Mesh(unitBoxGeo, darkSteelMat)
    backrest.scale.set(0.96, 0.65, 0.08)
    backrest.position.set(0, 0.35, 0.68)
    this.forkCarriageGroup.add(backrest)

    for (const fx of [-0.28, 0.28]) {
      const fork = new THREE.Mesh(unitBoxGeo, forkMat)
      fork.scale.set(0.11, 0.05, 1.05)
      fork.position.set(fx, 0.04, 1.2)
      this.forkCarriageGroup.add(fork)
    }

    const carriedPallet = new THREE.Mesh(unitBoxGeo, palletMat)
    carriedPallet.scale.set(0.96, 0.12, 0.96)
    carriedPallet.position.set(0, 0.13, 1.22)
    carriedPallet.castShadow = true
    this.forkCarriageGroup.add(carriedPallet)

    const carriedCargo = new THREE.Mesh(unitBoxGeo, cargoMat)
    carriedCargo.scale.set(0.88, 0.66, 0.88)
    carriedCargo.position.set(0, 0.52, 1.22)
    carriedCargo.castShadow = true
    this.forkCarriageGroup.add(carriedCargo)

    this.forkCarriageGroup.position.set(0, 0.25, 0)
    this.forkliftGroup.add(this.forkCarriageGroup)

    return { innerMastMesh, beaconMat }
  }

  private buildStagingAgv(
    unitBoxGeo: THREE.BoxGeometry,
    woodTex: THREE.CanvasTexture,
    cartonTex: THREE.CanvasTexture,
  ): void {
    const agvBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.4,
      metalness: 0.6,
    })
    const mintLedMat = new THREE.MeshBasicMaterial({ color: 0x00e599 })
    const palletMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.85 })
    const cargoMat = new THREE.MeshStandardMaterial({
      map: cartonTex,
      color: 0xdbeafe,
      roughness: 0.6,
    })
    this.disposables.push(agvBodyMat, mintLedMat, palletMat, cargoMat)

    const base = new THREE.Mesh(unitBoxGeo, agvBodyMat)
    base.scale.set(1.15, 0.28, 1.38)
    base.position.set(0, 0.16, 0)
    base.castShadow = true
    this.stagingAgvGroup.add(base)

    const led = new THREE.Mesh(unitBoxGeo, mintLedMat)
    led.scale.set(1.18, 0.06, 1.4)
    led.position.set(0, 0.24, 0)
    this.stagingAgvGroup.add(led)

    const pal = new THREE.Mesh(unitBoxGeo, palletMat)
    pal.scale.set(1.0, 0.12, 1.0)
    pal.position.set(0, 0.36, 0)
    pal.castShadow = true
    this.stagingAgvGroup.add(pal)

    const box = new THREE.Mesh(unitBoxGeo, cargoMat)
    box.scale.set(0.92, 0.72, 0.92)
    box.position.set(0, 0.78, 0)
    box.castShadow = true
    this.stagingAgvGroup.add(box)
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

        // Deep industrial steel blue uprights (#1E3A5F)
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
              colorHex: 0x1e3a5f,
            })
          }
          // Horizontal end-frame cross tie bars at top & mid height
          if (col === 0 || col === topology.baysPerSide) {
            members.push({
              cx: rackCenterX,
              cy: topHeightM - 0.15,
              cz: z,
              sx: rackDepthM - 0.08,
              sy: 0.07,
              sz: 0.07,
              level: 0,
              colorHex: 0x1e3a5f,
            })
          }
        }

        // Bright safety-yellow floor column crash barriers at cross-aisle ends (#FACC15)
        for (const endZ of [rackMinZM - 0.14, rackMaxZM + 0.14]) {
          members.push({
            cx: rackCenterX,
            cy: 0.28,
            cz: endZ,
            sx: rackDepthM + 0.12,
            sy: 0.56,
            sz: 0.14,
            level: 0,
            isGuard: true,
            colorHex: 0xfacc15,
          })
        }

        // Classic industrial safety-orange horizontal load beams (#EA580C)
        for (let lv = 1; lv <= topology.levelCount; lv += 1) {
          const level = lv as RackLevel
          const beamY = LEVEL_SPECS[level].minYMm / 1000 + 0.07
          const beamColor = level === GOLDEN_ZONE_LEVEL ? 0xff5a1f : 0xea580c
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

  private applyRackMatrices(): void {
    let maxVisibleY = LEVEL_SPECS[1].maxYMm / 1000
    for (const lv of this.visibleLevelSet) {
      const topY = LEVEL_SPECS[lv].maxYMm / 1000
      if (topY > maxVisibleY) {
        maxVisibleY = topY
      }
    }

    for (let i = 0; i < this.rackMembers.length; i += 1) {
      const m = this.rackMembers[i]!
      if (m.isGuard) {
        this.dummy.position.set(m.cx, m.cy, m.cz)
        this.dummy.scale.set(m.sx, m.sy, m.sz)
      } else if (m.level === 0) {
        const clippedH = Math.min(m.sy, maxVisibleY)
        const cy = m.sy > 1 ? clippedH / 2 : Math.min(m.cy, clippedH - 0.1)
        this.dummy.position.set(m.cx, cy, m.cz)
        this.dummy.scale.set(m.sx, m.sy > 1 ? clippedH : m.sy, m.sz)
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

    let maxVelocity = 1
    for (const v of Object.values(skuVelocity)) {
      if (v > maxVelocity) maxVelocity = v
    }

    const totalCount = Math.min(slots.length, this.pickableSlotsMesh.count)
    for (let i = 0; i < totalCount; i += 1) {
      const slot = slots[i]!
      this.slotIndexById.set(slot.slotId, i)

      if (!this.visibleLevelSet.has(slot.address.level)) {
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
        const sku = getSkuById(slot.skuId)
        const fillRatio = sku ? Math.min(1, slot.onHandQty / Math.max(1, sku.unitsPerPallet)) : 0.65

        // Wooden pallet base
        const palletH = 0.13
        this.dummy.position.set(cx, baseBeamTopY + palletH / 2, cz)
        this.dummy.scale.set(1.06, palletH, 1.16)
        this.dummy.rotation.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)
        this.tempColor.setHex(isSelected ? 0x00e599 : 0xc7a783)
        this.palletMesh.setColorAt(i, this.tempColor)

        // Realistic corrugated carton / heavy crate cargo (preserve kraft texture clarity!)
        const maxCargoH = Math.max(0.45, clearHeightM - 0.22)
        const cargoH = Math.min(maxCargoH, 0.42 + fillRatio * (maxCargoH - 0.42))
        const cargoW = sku?.isHeavyPallet ? 1.04 : 0.94
        const cargoD = sku?.isHeavyPallet ? 1.12 : 1.04
        const cargoCenterY = baseBeamTopY + palletH + cargoH / 2

        this.dummy.position.set(cx, cargoCenterY, cz)
        this.dummy.scale.set(cargoW, cargoH, cargoD)
        this.dummy.updateMatrix()
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)

        // Semantic tint in ABC / Weight overlay modes so heatmap transitions read unmistakably in 3D & 2D Ortho;
        // preserve natural kraft cardboard / industrial steel crate palette in default Occupancy mode
        let cargoHex: number
        if (isSelected) {
          cargoHex = 0xffffff
        } else if (overlayMode === 'abc-heatmap') {
          const vel = slot.skuId ? (skuVelocity[slot.skuId] ?? 0) : 0
          const normVel = vel / maxVelocity
          if (normVel >= 0.5 || (vel === 0 && sku?.abcClass === 'A')) {
            cargoHex = 0xff5a1f
          } else if (normVel >= 0.2 || (vel === 0 && sku?.abcClass === 'B')) {
            cargoHex = 0xf59e0b
          } else {
            cargoHex = 0x38bdf8
          }
        } else if (overlayMode === 'weight-load') {
          const ratio = slot.maxWeightKg > 0 ? slot.currentWeightKg / slot.maxWeightKg : 0
          if (ratio >= 0.8) cargoHex = 0xef4444
          else if (ratio >= 0.55) cargoHex = 0xff5a1f
          else if (ratio >= 0.3) cargoHex = 0xf59e0b
          else cargoHex = 0x00e599
        } else {
          cargoHex = sku?.isHeavyPallet
            ? 0x94a3b8
            : slot.reservedQty > 0
              ? 0xfef3c7
              : 0xf4ece1
        }
        this.tempColor.setHex(cargoHex)
        this.pickableSlotsMesh.setColorAt(i, this.tempColor)

        // Crisp glowing heat-zone / status rim outline around active, hot, heavy, or selected cargo
        const rimColor = this.resolveRimOverlayColor(
          slot,
          sku,
          overlayMode,
          skuVelocity,
          maxVelocity,
          isSelected,
        )
        if (rimColor !== null) {
          this.dummy.position.set(cx, cargoCenterY, cz)
          this.dummy.scale.set(cargoW + 0.05, cargoH + 0.04, cargoD + 0.05)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
          this.tempColor.setHex(rimColor)
          this.slotRimMesh.setColorAt(i, this.tempColor)
        } else {
          this.dummy.position.set(0, -100, 0)
          this.dummy.scale.set(0, 0, 0)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
        }
      } else {
        // Hide pallet for empty slot
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)

        // Subtle clickable empty slot deck plate
        this.dummy.position.set(cx, baseBeamTopY + 0.02, cz)
        this.dummy.scale.set(0.92, 0.035, 1.04)
        this.dummy.updateMatrix()
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
        this.tempColor.setHex(isSelected ? 0x00e599 : 0x252c38)
        this.pickableSlotsMesh.setColorAt(i, this.tempColor)

        if (isSelected) {
          this.dummy.position.set(cx, baseBeamTopY + 0.35, cz)
          this.dummy.scale.set(0.98, 0.7, 1.08)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
          this.tempColor.setHex(0x00e599)
          this.slotRimMesh.setColorAt(i, this.tempColor)
        } else {
          this.dummy.position.set(0, -100, 0)
          this.dummy.scale.set(0, 0, 0)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
        }
      }
    }

    for (let i = totalCount; i < this.pickableSlotsMesh.count; i += 1) {
      this.dummy.position.set(0, -100, 0)
      this.dummy.scale.set(0, 0, 0)
      this.dummy.updateMatrix()
      this.palletMesh.setMatrixAt(i, this.dummy.matrix)
      this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
      this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
    }

    this.palletMesh.instanceMatrix.needsUpdate = true
    if (this.palletMesh.instanceColor) this.palletMesh.instanceColor.needsUpdate = true
    this.pickableSlotsMesh.instanceMatrix.needsUpdate = true
    if (this.pickableSlotsMesh.instanceColor) this.pickableSlotsMesh.instanceColor.needsUpdate = true
    this.slotRimMesh.instanceMatrix.needsUpdate = true
    if (this.slotRimMesh.instanceColor) this.slotRimMesh.instanceColor.needsUpdate = true
    this.pickableSlotsMesh.computeBoundingSphere()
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
      return 0x00e599
    }
    if (overlayMode === 'weight-load') {
      const ratio = slot.maxWeightKg > 0 ? slot.currentWeightKg / slot.maxWeightKg : 0
      if (ratio >= 0.8) return 0xef4444
      if (ratio >= 0.55) return 0xff4d00
      if (ratio >= 0.3) return 0xf59e0b
      return 0x00e599
    }
    if (overlayMode === 'abc-heatmap') {
      const vel = slot.skuId ? (skuVelocity[slot.skuId] ?? 0) : 0
      const normVel = vel / maxVelocity
      if (normVel >= 0.5 || (vel === 0 && sku?.abcClass === 'A')) return 0xff4d00
      if (normVel >= 0.2 || (vel === 0 && sku?.abcClass === 'B')) return 0xf59e0b
      return 0x38bdf8
    }
    // In default occupancy mode, highlight actively reserved wave pick locks & full L2 golden slots
    if (slot.reservedQty > 0) return 0xf59e0b
    if (slot.address.level === GOLDEN_ZONE_LEVEL && sku?.abcClass === 'A') return 0x00e599
    return null
  }

  public updateRoutes(
    optimalRoute: RouteResult | null,
    baselineRoute: RouteResult | null,
    showBaseline: boolean,
  ): void {
    if (optimalRoute && optimalRoute.waypoints.length >= 2) {
      const ribbonGeo = this.buildFlatRibbonGeometry(optimalRoute, 0.34, 0.065)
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
      if (len < 1e-4) continue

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

  private rebuildForkliftPathCache(route: RouteResult): void {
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
            slotY: slot.boundsMm.minYMm / 1000 + 0.16,
            level: slot.address.level,
          })
        }
      }
    }

    this.pathSegments = segments
    this.pathTotalLength = accDist
    this.pathStops = stops
    this.forkliftProgressDist = 0
    this.forkliftPauseTimer = 0
    this.currentForkHeightM = 0.25
    this.activeStopTarget = null
    this.lastVisitedStopIdx = -1
  }

  public updateAnimation(dtSeconds: number, speedMultiplier: number, isPlaying: boolean): void {
    this.animClock += dtSeconds

    // Subtle flashing safety amber beacon atop counterbalance forklift
    const beaconFlash = Math.sin(this.animClock * 9) > 0
    this.forkliftBeaconMat.color.setHex(beaconFlash ? 0xfacc15 : 0x78350f)

    // Secondary putaway AGV patrolling Receiving -> Staging -> Storage Front Cross-Aisle
    if (isPlaying) {
      const agvSpeed = 0.14 + Math.log2(Math.max(1, speedMultiplier)) * 0.06
      this.stagingAgvPhase = (this.stagingAgvPhase + dtSeconds * agvSpeed) % 1
    }
    const stagingStartX = 6
    const stagingEndX = this.topology.stagingDepotMm.xMm / 1000 + 12
    const frontZ = this.topology.frontCrossAisleCenterZMm / 1000
    const pingPong =
      this.stagingAgvPhase < 0.5
        ? this.stagingAgvPhase * 2
        : (1 - this.stagingAgvPhase) * 2
    this.stagingAgvGroup.position.set(
      stagingStartX + (stagingEndX - stagingStartX) * pingPong,
      0,
      frontZ + 1.15,
    )
    this.stagingAgvGroup.rotation.y = this.stagingAgvPhase < 0.5 ? Math.PI / 2 : -Math.PI / 2

    if (this.pathTotalLength <= 0 || this.pathSegments.length === 0) {
      this.targetBeamMesh.visible = false
      return
    }

    if (isPlaying) {
      if (this.forkliftPauseTimer > 0) {
        this.forkliftPauseTimer = Math.max(0, this.forkliftPauseTimer - dtSeconds)
        if (this.forkliftPauseTimer === 0) {
          this.activeStopTarget = null
        }
      } else {
        const visualMps = 4.0 + Math.log2(Math.max(1, speedMultiplier)) * 3.4
        const prevDist = this.forkliftProgressDist
        this.forkliftProgressDist += visualMps * dtSeconds

        for (let i = 0; i < this.pathStops.length; i += 1) {
          const st = this.pathStops[i]!
          if (
            i !== this.lastVisitedStopIdx &&
            st.distAlongPath >= prevDist &&
            st.distAlongPath <= this.forkliftProgressDist
          ) {
            this.forkliftProgressDist = st.distAlongPath
            this.lastVisitedStopIdx = i
            this.activeStopTarget = st
            this.forkliftPauseDuration = 1.25 / Math.max(1, Math.sqrt(speedMultiplier))
            this.forkliftPauseTimer = this.forkliftPauseDuration
            break
          }
        }

        if (this.forkliftProgressDist >= this.pathTotalLength) {
          this.forkliftProgressDist = 0
          this.lastVisitedStopIdx = -1
          this.activeStopTarget = null
        }
      }
    }

    // Interpolate forklift pose along active optimal route
    let seg = this.pathSegments[this.pathSegments.length - 1]!
    for (let i = 0; i < this.pathSegments.length; i += 1) {
      const s = this.pathSegments[i]!
      if (this.forkliftProgressDist <= s.startDist + s.length) {
        seg = s
        break
      }
    }
    const localT = Math.min(1, Math.max(0, (this.forkliftProgressDist - seg.startDist) / seg.length))
    const x = seg.x0 + (seg.x1 - seg.x0) * localT
    const z = seg.z0 + (seg.z1 - seg.z0) * localT
    const yaw = Math.atan2(seg.x1 - seg.x0, seg.z1 - seg.z0)
    this.forkliftGroup.position.set(x, 0, z)
    this.forkliftGroup.rotation.y = yaw

    // Real vertical elevation of fork carriage & telescoping mast to exact target rack level (L1-L4)!
    let desiredForkY = 0.25
    if (this.activeStopTarget !== null) {
      const progress =
        this.forkliftPauseDuration > 0
          ? 1 - this.forkliftPauseTimer / this.forkliftPauseDuration
          : 0.5
      // Smooth raise -> hold at target rack level -> lower cleanly
      const liftEnvelope = Math.sin(Math.min(1, Math.max(0, progress)) * Math.PI)
      desiredForkY = 0.25 + (this.activeStopTarget.slotY - 0.25) * Math.min(1, liftEnvelope * 1.45)

      const targetH = Math.max(1.1, this.activeStopTarget.slotY + 0.5)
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

    this.currentForkHeightM += (desiredForkY - this.currentForkHeightM) * Math.min(1, dtSeconds * 10)
    this.forkCarriageGroup.position.y = this.currentForkHeightM
    const mastTop = Math.max(2.1, this.currentForkHeightM + 0.9)
    this.innerMastMesh.scale.y = mastTop
    this.innerMastMesh.position.y = mastTop / 2 + 0.15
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
    if (idx === undefined) return null
    const slot = this.slots[idx]
    if (!slot || !this.visibleLevelSet.has(slot.address.level)) return null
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
