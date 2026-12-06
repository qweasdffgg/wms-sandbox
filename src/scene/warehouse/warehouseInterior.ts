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

/**
 * Architectural Industrial Warehouse Interior (Prologis / GLP Style):
 * - Bright satin-matte light-charcoal epoxy floor (#263140) with clean safety aisles & zone markings
 * - Matte steel-blue uprights (#2B4C7E) with diagonal X-bracing, restrained safety-orange beams (#D96B27),
 *   and yellow floor column crash protectors (#EAB308)
 * - Natural slatted wooden / industrial-blue HDPE pallets + multi-spec kraft corrugated cartons
 *   (#A6825C / #8C6B48) & light-gray stretch-wrapped industrial pallets
 * - Crisp emerald-teal flowing chevron picking route (#10B981) + subtle amber baseline (#F59E0B)
 * - Compact, finely proportioned counterbalance forklift (instanced ROPS & wheels for low DrawCalls)
 *   with real dual-stage elevating mast & forks + inbound staging AGV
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
  private readonly routeChevronTex: THREE.CanvasTexture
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
    this.group.name = 'warehouse-interior-architectural'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000

    // -----------------------------------------------------------------------
    // 1. Bright Satin-Matte Industrial Epoxy Floor (#263140, zero specular blobs)
    // -----------------------------------------------------------------------
    const floorTex = createEpoxyFloorTexture(topology)
    const floorGeo = new THREE.PlaneGeometry(lenM, depthM)
    floorGeo.rotateX(-Math.PI / 2)
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.8,
      metalness: 0.05,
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
      roughness: 0.42,
      metalness: 0.58,
    })
    this.rackMesh = new THREE.InstancedMesh(unitBoxGeo, rackMat, this.rackMembers.length)
    this.rackMesh.name = 'warehouse-racks-instanced'
    this.rackMesh.castShadow = true
    this.rackMesh.receiveShadow = true
    this.applyRackMatrices()
    this.group.add(this.rackMesh)
    this.disposables.push(unitBoxGeo, rackMat)

    // -----------------------------------------------------------------------
    // 3. Natural Wood & Industrial Blue HDPE Pallet Bases
    // -----------------------------------------------------------------------
    const slotCapacity = Math.max(1, topology.totalSlots)
    const woodTex = createWoodPalletTexture()
    const palletMat = new THREE.MeshStandardMaterial({
      map: woodTex,
      color: 0xffffff,
      roughness: 0.82,
      metalness: 0.06,
    })
    this.palletMesh = new THREE.InstancedMesh(unitBoxGeo, palletMat, slotCapacity)
    this.palletMesh.name = 'warehouse-pallets-instanced'
    this.palletMesh.castShadow = true
    this.palletMesh.receiveShadow = true
    this.group.add(this.palletMesh)
    this.disposables.push(woodTex, palletMat)

    // -----------------------------------------------------------------------
    // 4. Multi-Spec Kraft Corrugated Cartons & Stretch-Wrapped Pallets (Raycast Target)
    // -----------------------------------------------------------------------
    const cartonTex = createCartonTexture()
    const cartonMat = new THREE.MeshStandardMaterial({
      map: cartonTex,
      color: 0xffffff,
      roughness: 0.68,
      metalness: 0.05,
    })
    this.pickableSlotsMesh = new THREE.InstancedMesh(unitBoxGeo, cartonMat, slotCapacity)
    this.pickableSlotsMesh.name = 'warehouse-slots-pickable'
    this.pickableSlotsMesh.castShadow = true
    this.pickableSlotsMesh.receiveShadow = true
    this.group.add(this.pickableSlotsMesh)
    this.disposables.push(cartonTex, cartonMat)

    // -----------------------------------------------------------------------
    // 5. Crisp Translucent Heat-Zone / Selection Rim Outline InstancedMesh
    // -----------------------------------------------------------------------
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      wireframe: true,
      transparent: true,
      opacity: 0.82,
    })
    this.slotRimMesh = new THREE.InstancedMesh(unitBoxGeo, rimMat, slotCapacity)
    this.slotRimMesh.name = 'warehouse-slots-rim-overlay'
    this.group.add(this.slotRimMesh)
    this.disposables.push(rimMat)

    // -----------------------------------------------------------------------
    // 6. Crisp Flowing Emerald-Teal Optimal Route Ribbon (#10B981) & Amber Baseline (#F59E0B)
    // -----------------------------------------------------------------------
    this.routeChevronTex = createRouteChevronTexture()
    const optGeo = new THREE.BufferGeometry()
    const optMat = new THREE.MeshBasicMaterial({
      map: this.routeChevronTex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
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
    // 7. Compact Refined Counterbalance Forklift (Batched for Ultra-Low DrawCalls)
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
    // 9. Vertical Level Alignment Light Beam (Subtle Ice-Emerald)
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
  }

  private buildCounterbalanceForklift(
    unitBoxGeo: THREE.BoxGeometry,
    woodTex: THREE.CanvasTexture,
    cartonTex: THREE.CanvasTexture,
  ): { innerMastMesh: THREE.Mesh; beaconMat: THREE.MeshBasicMaterial } {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.36,
      metalness: 0.48,
    })
    const forkMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.32,
      metalness: 0.82,
    })
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b })
    const palletMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.82 })
    const cargoMat = new THREE.MeshStandardMaterial({ map: cartonTex, roughness: 0.65 })
    const wheelGeo = new THREE.CylinderGeometry(0.23, 0.23, 0.17, 12)
    wheelGeo.rotateZ(Math.PI / 2)
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9 })
    this.disposables.push(bodyMat, forkMat, beaconMat, palletMat, cargoMat, wheelGeo, wheelMat)

    const dummy = new THREE.Object3D()
    const col = new THREE.Color()

    // Local +Z = FORWARD (mast & forks facing travel direction)
    // 1. Batched forklift body + counterweight + 4-post ROPS cage + roof + 2 outer mast rails -> 1 DrawCall!
    const frameParts: readonly [number, number, number, number, number, number, number][] = [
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
    ]
    const frameInst = new THREE.InstancedMesh(unitBoxGeo, bodyMat, frameParts.length)
    frameInst.castShadow = true
    for (let i = 0; i < frameParts.length; i += 1) {
      const p = frameParts[i]!
      dummy.position.set(p[0], p[1], p[2])
      dummy.scale.set(p[3], p[4], p[5])
      dummy.updateMatrix()
      frameInst.setMatrixAt(i, dummy.matrix)
      col.setHex(p[6])
      frameInst.setColorAt(i, col)
    }
    frameInst.instanceMatrix.needsUpdate = true
    if (frameInst.instanceColor) frameInst.instanceColor.needsUpdate = true
    this.forkliftGroup.add(frameInst)

    // 2. Micro amber warning beacon atop ROPS -> 1 DrawCall
    const beacon = new THREE.Mesh(unitBoxGeo, beaconMat)
    beacon.scale.set(0.14, 0.13, 0.14)
    beacon.position.set(0, 2.06, -0.76)
    this.forkliftGroup.add(beacon)

    // 3. 4 Industrial rubber tires batched -> 1 DrawCall
    const wheelInst = new THREE.InstancedMesh(wheelGeo, wheelMat, 4)
    wheelInst.castShadow = true
    const wheelCoords: readonly [number, number][] = [
      [-0.5, -0.8],
      [0.5, -0.8],
      [-0.5, 0.3],
      [0.5, 0.3],
    ]
    for (let i = 0; i < wheelCoords.length; i += 1) {
      const w = wheelCoords[i]!
      dummy.position.set(w[0], 0.23, w[1])
      dummy.scale.set(1, 1, 1)
      dummy.updateMatrix()
      wheelInst.setMatrixAt(i, dummy.matrix)
    }
    wheelInst.instanceMatrix.needsUpdate = true
    this.forkliftGroup.add(wheelInst)

    // 4. Telescoping inner mast stage -> 1 DrawCall
    const innerMastMesh = new THREE.Mesh(unitBoxGeo, forkMat)
    innerMastMesh.scale.set(0.52, 2.0, 0.07)
    innerMastMesh.position.set(0, 1.22, 0.6)
    this.forkliftGroup.add(innerMastMesh)

    // 5. Elevating fork carriage (backrest + twin forks batched -> 1 DrawCall) + 3D pallet + carton
    const carriageInst = new THREE.InstancedMesh(unitBoxGeo, forkMat, 3)
    const carriageParts: readonly [number, number, number, number, number, number][] = [
      [0, 0.34, 0.66, 0.92, 0.62, 0.07],
      [-0.26, 0.04, 1.18, 0.1, 0.045, 1.02],
      [0.26, 0.04, 1.18, 0.1, 0.045, 1.02],
    ]
    for (let i = 0; i < carriageParts.length; i += 1) {
      const c = carriageParts[i]!
      dummy.position.set(c[0], c[1], c[2])
      dummy.scale.set(c[3], c[4], c[5])
      dummy.updateMatrix()
      carriageInst.setMatrixAt(i, dummy.matrix)
    }
    carriageInst.instanceMatrix.needsUpdate = true
    this.forkCarriageGroup.add(carriageInst)

    const carriedPallet = new THREE.Mesh(unitBoxGeo, palletMat)
    carriedPallet.scale.set(0.94, 0.12, 0.94)
    carriedPallet.position.set(0, 0.13, 1.2)
    carriedPallet.castShadow = true
    this.forkCarriageGroup.add(carriedPallet)

    const carriedCargo = new THREE.Mesh(unitBoxGeo, cargoMat)
    carriedCargo.scale.set(0.86, 0.64, 0.86)
    carriedCargo.position.set(0, 0.51, 1.2)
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
      color: 0x334155,
      roughness: 0.38,
      metalness: 0.62,
    })
    const ledMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    const palletMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.82 })
    const cargoMat = new THREE.MeshStandardMaterial({
      map: cartonTex,
      color: 0xdbeafe,
      roughness: 0.65,
    })
    this.disposables.push(agvBodyMat, ledMat, palletMat, cargoMat)

    const base = new THREE.Mesh(unitBoxGeo, agvBodyMat)
    base.scale.set(1.1, 0.26, 1.34)
    base.position.set(0, 0.15, 0)
    base.castShadow = true
    this.stagingAgvGroup.add(base)

    const led = new THREE.Mesh(unitBoxGeo, ledMat)
    led.scale.set(1.13, 0.05, 1.36)
    led.position.set(0, 0.22, 0)
    this.stagingAgvGroup.add(led)

    const pal = new THREE.Mesh(unitBoxGeo, palletMat)
    pal.scale.set(0.96, 0.12, 0.96)
    pal.position.set(0, 0.34, 0)
    pal.castShadow = true
    this.stagingAgvGroup.add(pal)

    const box = new THREE.Mesh(unitBoxGeo, cargoMat)
    box.scale.set(0.88, 0.68, 0.88)
    box.position.set(0, 0.74, 0)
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

          // Diagonal X-bracing struts & horizontal tie bars on end frames (visual structural realism!)
          if (col === 0 || col === topology.baysPerSide) {
            for (let lv = 1; lv <= topology.levelCount; lv += 1) {
              const level = lv as RackLevel
              const yMid =
                (LEVEL_SPECS[level].minYMm + LEVEL_SPECS[level].maxYMm) / 2000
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
          const beamColor = level === GOLDEN_ZONE_LEVEL ? 0xe0742f : 0xd96b27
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
        this.dummy.rotation.set(0, 0, 0)
      } else if (m.level === 0) {
        const clippedH = Math.min(m.sy, maxVisibleY)
        const cy = m.sy > 1 ? clippedH / 2 : Math.min(m.cy, clippedH - 0.1)
        this.dummy.position.set(m.cx, cy, m.cz)
        this.dummy.scale.set(m.sx, m.sy > 1 ? clippedH : m.sy, m.sz)
        this.dummy.rotation.set(0, 0, 0)
      } else if (this.visibleLevelSet.has(m.level)) {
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
            : 0xc9a87c
        this.tempColor.setHex(palletHex)
        this.palletMesh.setColorAt(i, this.tempColor)

        // Multi-spec authentic corrugated kraft cartons & light-gray stretch-wrapped pallets
        const maxCargoH = Math.max(0.45, clearHeightM - 0.22)
        const cargoH = Math.min(maxCargoH, 0.44 + fillRatio * (maxCargoH - 0.44))
        const cargoW = sku?.isHeavyPallet ? 1.04 : 0.92 + (i % 3) * 0.03
        const cargoD = sku?.isHeavyPallet ? 1.12 : 1.0 + (i % 2) * 0.06
        const cargoCenterY = baseBeamTopY + palletH + cargoH / 2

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
            cargoHex = 0xea580c
          } else if (normVel >= 0.2 || (vel === 0 && sku?.abcClass === 'B')) {
            cargoHex = 0xd97706
          } else {
            cargoHex = 0x38bdf8
          }
        } else if (overlayMode === 'weight-load') {
          const ratio = slot.maxWeightKg > 0 ? slot.currentWeightKg / slot.maxWeightKg : 0
          if (ratio >= 0.8) cargoHex = 0xdc2626
          else if (ratio >= 0.55) cargoHex = 0xea580c
          else if (ratio >= 0.3) cargoHex = 0xd97706
          else cargoHex = 0x10b981
        } else {
          // Pure authentic cargo colors in default Occupancy mode (zero neon blocks!)
          cargoHex = sku?.isHeavyPallet
            ? 0xb8c4d4 // Light-gray stretch-wrapped industrial pallet
            : i % 3 === 0
              ? 0xd6bfa2 // Light kraft corrugated carton
              : 0xf0e4d4 // Warm standard kraft carton
        }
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
        this.dummy.position.set(0, -100, 0)
        this.dummy.scale.set(0, 0, 0)
        this.dummy.updateMatrix()
        this.palletMesh.setMatrixAt(i, this.dummy.matrix)

        // Subtle clickable wire-decking plate for empty slot
        this.dummy.position.set(cx, baseBeamTopY + 0.02, cz)
        this.dummy.scale.set(0.92, 0.03, 1.04)
        this.dummy.updateMatrix()
        this.pickableSlotsMesh.setMatrixAt(i, this.dummy.matrix)
        this.tempColor.setHex(isSelected ? 0x38bdf8 : 0x334155)
        this.pickableSlotsMesh.setColorAt(i, this.tempColor)

        if (isSelected) {
          this.dummy.position.set(cx, baseBeamTopY + 0.35, cz)
          this.dummy.scale.set(0.98, 0.7, 1.08)
          this.dummy.updateMatrix()
          this.slotRimMesh.setMatrixAt(i, this.dummy.matrix)
          this.tempColor.setHex(0x38bdf8)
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
      return 0x38bdf8
    }
    if (overlayMode === 'weight-load') {
      const ratio = slot.maxWeightKg > 0 ? slot.currentWeightKg / slot.maxWeightKg : 0
      if (ratio >= 0.8) return 0xef4444
      if (ratio >= 0.55) return 0xf97316
      if (ratio >= 0.3) return 0xf59e0b
      return 0x10b981
    }
    if (overlayMode === 'abc-heatmap') {
      const vel = slot.skuId ? (skuVelocity[slot.skuId] ?? 0) : 0
      const normVel = vel / maxVelocity
      if (normVel >= 0.5 || (vel === 0 && sku?.abcClass === 'A')) return 0xf97316
      if (normVel >= 0.2 || (vel === 0 && sku?.abcClass === 'B')) return 0xf59e0b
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

  private buildFlatRibbonGeometry(
    route: RouteResult,
    widthM: number,
    elevationY: number,
  ): THREE.BufferGeometry {
    const halfW = widthM / 2
    const positions: number[] = []
    const uvs: number[] = []
    let accDist = 0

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

      const u0 = accDist / 1.8
      const u1 = (accDist + len) / 1.8
      accDist += len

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
    this.targetBeamMesh.visible = false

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

  public updateAnimation(dtSeconds: number, speedMultiplier: number, isPlaying: boolean): void {
    this.animClock += dtSeconds

    // Subtle flowing emerald-teal chevrons along floor optimal route
    if (this.optimalRouteMesh.visible) {
      this.routeChevronTex.offset.x -= dtSeconds * (isPlaying ? 1.15 : 0.35)
    }

    // Subtle amber warning beacon pulse on forklift
    const pulse = 0.65 + 0.35 * Math.sin(this.animClock * 9)
    this.forkliftBeaconMat.color.setRGB(0.96 * pulse, 0.62 * pulse, 0.04 * pulse)

    if (isPlaying) {
      const speedScale = 0.65 + Math.log2(Math.max(1, speedMultiplier)) * 0.4
      this.stagingAgvPhase = (this.stagingAgvPhase + dtSeconds * 0.18 * speedScale) % 1
      const stX = this.topology.stagingDepotMm.xMm / 1000
      const stZ = this.topology.frontCrossAisleCenterZMm / 1000
      const stZ2 = this.topology.backCrossAisleCenterZMm / 1000
      const p = this.stagingAgvPhase
      const goBack = p < 0.5
      const localT = goBack ? p * 2 : (p - 0.5) * 2
      const eased = localT * localT * (3 - 2 * localT)
      this.stagingAgvGroup.position.set(
        stX + 1.8,
        0,
        goBack ? stZ + (stZ2 - stZ) * eased : stZ2 + (stZ - stZ2) * eased,
      )
      this.stagingAgvGroup.rotation.y = goBack ? Math.PI : 0
    }

    if (!isPlaying || this.pathTotalLength <= 0.1 || this.pathSegments.length === 0) {
      return
    }

    const travelSpeedMps = 4.6 * (0.7 + Math.log2(Math.max(1, speedMultiplier)) * 0.45)

    let desiredForkY = 0.25
    if (this.forkliftPauseTimer > 0) {
      this.forkliftPauseTimer -= dtSeconds
      if (this.activeStopTarget) {
        const elapsed = this.forkliftPauseDuration - Math.max(0, this.forkliftPauseTimer)
        const liftProgress = Math.min(1, elapsed / Math.max(0.25, this.forkliftPauseDuration * 0.42))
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
        if (i > this.lastVisitedStopIdx && prevDist <= stop.distAlongPath && nextDist >= stop.distAlongPath) {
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

    this.currentForkHeightM += (desiredForkY - this.currentForkHeightM) * Math.min(1, dtSeconds * 9)
    this.forkCarriageGroup.position.y = this.currentForkHeightM
    const innerMastH = Math.max(2.0, this.currentForkHeightM + 1.05)
    this.innerMastMesh.scale.y = innerMastH
    this.innerMastMesh.position.y = innerMastH / 2 + 0.2

    const seg =
      this.pathSegments.find(
        (s) =>
          this.forkliftProgressDist >= s.startDist &&
          this.forkliftProgressDist <= s.startDist + s.length + 1e-4,
      ) ?? this.pathSegments[this.pathSegments.length - 1]

    if (seg) {
      const t = Math.max(0, Math.min(1, (this.forkliftProgressDist - seg.startDist) / seg.length))
      const x = seg.x0 + (seg.x1 - seg.x0) * t
      const z = seg.z0 + (seg.z1 - seg.z0) * t
      this.forkliftGroup.position.set(x, 0, z)
      this.forkliftGroup.rotation.y = Math.atan2(seg.x1 - seg.x0, seg.z1 - seg.z0)
    }
  }

  public getSlotByInstanceId(instanceId: number): SlotState | null {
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
