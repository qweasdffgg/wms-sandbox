import * as THREE from 'three'
import type { WarehouseTopology } from '@/engine/types'
import {
  createLogisticsParkConcreteTexture,
  createTrailerCorrugatedTexture,
} from './textures'

interface BoxInstanceSpec {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly colorHex: number
}

interface TruckPartSpec {
  readonly px: number
  readonly py: number
  readonly pz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly hex?: number
  readonly useCabColor?: boolean
}

interface DockingSemiTruck {
  readonly side: 'west' | 'east'
  readonly bayIndex: number
  readonly dockX: number
  readonly laneX: number
  readonly dockZ: number
  readonly cycleDuration: number
  phaseTime: number
  currentX: number
  doorOpenRatio: number
}

export interface DockDoorStateSnapshot {
  readonly westOpenRatios: readonly [number, number, number]
  readonly eastOpenRatios: readonly [number, number, number]
}

// Local orientation: +X is FORWARD (tractor cab nose), -X is REAR (dock doors)
const TRUCK_TRAILER_PART: readonly [number, number, number, number, number, number] = [
  -1.25, 2.42, 0, 9.6, 2.82, 2.48,
]

const TRUCK_BODY_PARTS: readonly TruckPartSpec[] = [
  // Heavy steel under-chassis rail & rear ICC bumper
  { px: -0.1, py: 0.84, pz: 0, sx: 11.8, sy: 0.36, sz: 1.98, hex: 0x1e293b },
  { px: -5.95, py: 0.61, pz: 0, sx: 0.16, sy: 0.24, sz: 2.38, hex: 0x334155 },
  // Main flat-nose Japanese tractor cab
  { px: 4.88, py: 2.08, pz: 0, sx: 2.32, sy: 2.38, sz: 2.38, useCabColor: true },
  // Streamlined aero roof deflector fairing
  { px: 4.55, py: 3.51, pz: 0, sx: 1.56, sy: 0.56, sz: 2.18, useCabColor: true },
  // Front dark slate bumper & slatted radiator grille
  { px: 6.08, py: 0.92, pz: 0, sx: 0.22, sy: 0.48, sz: 2.42, hex: 0x1e293b },
  { px: 6.04, py: 1.5, pz: 0, sx: 0.12, sy: 0.56, sz: 1.84, hex: 0x0f172a },
  // Side aerodynamic mirrors
  { px: 5.72, py: 2.34, pz: -1.34, sx: 0.18, sy: 0.52, sz: 0.12, hex: 0x1e293b },
  { px: 5.72, py: 2.34, pz: 1.34, sx: 0.18, sy: 0.52, sz: 0.12, hex: 0x1e293b },
  // Aluminum fuel tank cylinders along chassis flanks
  { px: 2.6, py: 0.74, pz: -0.96, sx: 1.45, sy: 0.46, sz: 0.42, hex: 0x94a3b8 },
  { px: 2.6, py: 0.74, pz: 0.96, sx: 1.45, sy: 0.46, sz: 0.42, hex: 0x94a3b8 },
]

const TRUCK_GLASS_PARTS: readonly (readonly [number, number, number, number, number, number])[] = [
  [6.02, 2.48, 0, 0.12, 0.88, 2.16],
  [5.1, 2.48, -1.2, 1.12, 0.72, 0.08],
  [5.1, 2.48, 1.2, 1.12, 0.72, 0.08],
]

const TRUCK_LIGHT_PARTS: readonly {
  px: number
  py: number
  pz: number
  sx: number
  sy: number
  sz: number
  hex: number
}[] = [
  { px: 6.18, py: 1.02, pz: -0.86, sx: 0.08, sy: 0.18, sz: 0.34, hex: 0xf8fafc },
  { px: 6.18, py: 1.02, pz: 0.86, sx: 0.08, sy: 0.18, sz: 0.34, hex: 0xf8fafc },
  { px: -6.08, py: 0.92, pz: -0.92, sx: 0.08, sy: 0.18, sz: 0.32, hex: 0xdc2626 },
  { px: -6.08, py: 0.92, pz: 0.92, sx: 0.08, sy: 0.18, sz: 0.32, hex: 0xdc2626 },
]

const TRUCK_AXLE_OFFSETS = [-4.65, -3.35, 3.15, 5.12] as const
const TRUCK_WHEEL_Z_OFFSETS = [-1.14, 1.14] as const

function makeLocalBoxMatrix(
  px: number,
  py: number,
  pz: number,
  sx: number,
  sy: number,
  sz: number,
): THREE.Matrix4 {
  const mat = new THREE.Matrix4()
  mat.compose(
    new THREE.Vector3(px, py, pz),
    new THREE.Quaternion(),
    new THREE.Vector3(sx, sy, sz),
  )
  return mat
}

/**
 * Modern Architectural Logistics Park Yard (Prologis / GLP Style):
 * - Clean hardened concrete pad with crisp white dock stalls, flow arrows, yellow safety bollards,
 *   low minimalist perimeter fencing & understated landscaping strips (zero distracting pixel skyscrapers)
 * - Soft dark slate-blue horizon fade keeping 100% visual focus on the warehouse digital twin
 * - 4 detailed semi-trailer trucks cleanly docked at outer loading bays (unobstructed 3/4 sightline),
 *   batched across all 4 trucks into exactly 5 shared InstancedMeshes (trailers, bodies, glass, lights, wheels)
 *   with zero per-frame allocations in updateAnimation().
 */
export class YardEnvironment {
  public readonly group = new THREE.Group()
  private readonly disposables: Array<{ dispose(): void }> = []
  private readonly dockingTrucks: DockingSemiTruck[] = []
  private readonly bayZPositions: readonly [number, number, number]

  // 5 shared InstancedMeshes across all 4 semi-trucks (replaces 4 x 5 = 20 DrawCalls with 5!)
  private readonly trailersInst: THREE.InstancedMesh
  private readonly bodiesInst: THREE.InstancedMesh
  private readonly glassInst: THREE.InstancedMesh
  private readonly lightsInst: THREE.InstancedMesh
  private readonly wheelsInst: THREE.InstancedMesh

  // Precomputed local part matrices (immutable after construction)
  private readonly trailerLocalMatrix: THREE.Matrix4
  private readonly bodyLocalMatrices: readonly THREE.Matrix4[]
  private readonly glassLocalMatrices: readonly THREE.Matrix4[]
  private readonly lightLocalMatrices: readonly THREE.Matrix4[]
  private readonly wheelLocalMatrices: readonly THREE.Matrix4[]

  // Reusable zero-GC scratch math & door snapshot buffers
  private readonly scratchTruckMatrix = new THREE.Matrix4()
  private readonly scratchPartMatrix = new THREE.Matrix4()
  private readonly scratchPos = new THREE.Vector3()
  private readonly scratchQuatEast = new THREE.Quaternion()
  private readonly scratchQuatWest = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    Math.PI,
  )
  private readonly scratchScaleOne = new THREE.Vector3(1, 1, 1)
  private readonly westDoorRatios: [number, number, number] = [0, 0, 0]
  private readonly eastDoorRatios: [number, number, number] = [0, 0, 0]
  private readonly doorSnapshot: DockDoorStateSnapshot

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'yard-environment-architectural'
    this.doorSnapshot = {
      westOpenRatios: this.westDoorRatios,
      eastOpenRatios: this.eastDoorRatios,
    }

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const centerX = lenM / 2
    const centerZ = depthM / 2
    this.bayZPositions = [depthM * 0.24, depthM * 0.5, depthM * 0.76]

    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1)
    const wheelGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.32, 14)
    wheelGeo.rotateX(Math.PI / 2)

    const trailerTex = createTrailerCorrugatedTexture()
    const trailerMat = new THREE.MeshStandardMaterial({
      map: trailerTex,
      roughness: 0.44,
      metalness: 0.28,
    })
    const truckBodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.34,
      metalness: 0.38,
    })
    const rubberMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.88,
      metalness: 0.08,
    })
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0b1628,
      roughness: 0.12,
      metalness: 0.88,
    })
    const truckLightsMat = new THREE.MeshBasicMaterial({ color: 0xffffff })

    this.disposables.push(
      unitBoxGeo,
      wheelGeo,
      trailerTex,
      trailerMat,
      truckBodyMat,
      rubberMat,
      glassMat,
      truckLightsMat,
    )

    // -----------------------------------------------------------------------
    // 1. Far Deep Cold Slate Ground Plane (cleanly dissolves into #0E1624 fog)
    // -----------------------------------------------------------------------
    const horizonGeo = new THREE.PlaneGeometry(780, 780)
    horizonGeo.rotateX(-Math.PI / 2)
    const horizonMat = new THREE.MeshStandardMaterial({
      color: 0x0b1220,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.12,
    })
    const horizonMesh = new THREE.Mesh(horizonGeo, horizonMat)
    horizonMesh.position.set(centerX, -0.32, centerZ)
    this.group.add(horizonMesh)
    this.disposables.push(horizonGeo, horizonMat)

    // -----------------------------------------------------------------------
    // 2. Clean Hardened Concrete Logistics Park Apron (receives crisp shadows)
    // -----------------------------------------------------------------------
    const yardW = lenM + 72
    const yardD = depthM + 42
    const concreteTex = createLogisticsParkConcreteTexture()
    concreteTex.repeat.set(Math.max(2, Math.round(yardW / 34)), Math.max(2, Math.round(yardD / 32)))
    const concreteGeo = new THREE.PlaneGeometry(yardW, yardD)
    concreteGeo.rotateX(-Math.PI / 2)
    const concreteMat = new THREE.MeshStandardMaterial({
      map: concreteTex,
      roughness: 0.86,
      metalness: 0.04,
    })
    const concreteMesh = new THREE.Mesh(concreteGeo, concreteMat)
    concreteMesh.position.set(centerX, -0.04, centerZ)
    concreteMesh.receiveShadow = true
    this.group.add(concreteMesh)
    this.disposables.push(concreteTex, concreteGeo, concreteMat)

    // -----------------------------------------------------------------------
    // 3. Architectural Site Elements (Dock Slabs, Levelers, Markings, Bollards, Fencing, Green Strips)
    // -----------------------------------------------------------------------
    const siteBoxes: BoxInstanceSpec[] = []
    const markingBoxes: BoxInstanceSpec[] = []

    const yardMinX = centerX - yardW / 2
    const yardMaxX = centerX + yardW / 2
    const yardMinZ = centerZ - yardD / 2
    const yardMaxZ = centerZ + yardD / 2

    // Concrete platform apron slab skirt (top at -0.11m, 7cm clear below concreteMesh at -0.04m to prevent 2D ortho z-fighting)
    siteBoxes.push({
      cx: centerX,
      cy: -0.24,
      cz: centerZ,
      sx: yardW + 0.6,
      sy: 0.26,
      sz: yardD + 0.6,
      colorHex: 0x1c2738,
    })

    // Raised concrete dock platforms + recessed steel hydraulic dock levelers + rubber bumpers
    for (const side of ['west', 'east'] as const) {
      const isEast = side === 'east'
      const slabX = isEast ? lenM + 1.6 : -1.6
      const edgeX = isEast ? lenM + 3.25 : -3.25
      siteBoxes.push({
        cx: slabX,
        cy: 0.48,
        cz: centerZ,
        sx: 3.2,
        sy: 1.0,
        sz: depthM - 0.6,
        colorHex: 0x3b495e,
      })

      for (const dz of this.bayZPositions) {
        // Steel hydraulic dock leveler plate
        siteBoxes.push({
          cx: isEast ? lenM + 2.45 : -2.45,
          cy: 1.0,
          cz: dz,
          sx: 1.4,
          sy: 0.06,
          sz: 2.35,
          colorHex: 0x64748b,
        })
        // Twin black rubber dock bumpers
        siteBoxes.push({
          cx: edgeX,
          cy: 0.9,
          cz: dz - 1.12,
          sx: 0.2,
          sy: 0.48,
          sz: 0.28,
          colorHex: 0x0f172a,
        })
        siteBoxes.push({
          cx: edgeX,
          cy: 0.9,
          cz: dz + 1.12,
          sx: 0.2,
          sy: 0.48,
          sz: 0.28,
          colorHex: 0x0f172a,
        })

        // Crisp white semi-trailer dock parking stall guide lines
        const stallCenterX = isEast ? lenM + 11.2 : -11.2
        markingBoxes.push({
          cx: stallCenterX,
          cy: -0.025,
          cz: dz - 1.72,
          sx: 15.2,
          sy: 0.015,
          sz: 0.12,
          colorHex: 0xcbd5e1,
        })
        markingBoxes.push({
          cx: stallCenterX,
          cy: -0.025,
          cz: dz + 1.72,
          sx: 15.2,
          sy: 0.015,
          sz: 0.12,
          colorHex: 0xcbd5e1,
        })
      }

      // Safety yellow corner protective bollards protecting dock ends
      for (const bz of [0.8, depthM - 0.8]) {
        siteBoxes.push({
          cx: isEast ? lenM + 3.6 : -3.6,
          cy: 0.55,
          cz: bz,
          sx: 0.22,
          sy: 1.1,
          sz: 0.22,
          colorHex: 0xeab308,
        })
      }
    }

    // Perimeter circulation lane lines & directional flow arrows on concrete yard
    markingBoxes.push({
      cx: centerX,
      cy: -0.025,
      cz: depthM + 9.2,
      sx: yardW - 14,
      sy: 0.015,
      sz: 0.14,
      colorHex: 0x94a3b8,
    })
    markingBoxes.push({
      cx: centerX,
      cy: -0.025,
      cz: -9.2,
      sx: yardW - 14,
      sy: 0.015,
      sz: 0.14,
      colorHex: 0x94a3b8,
    })
    for (let ax = 8; ax <= lenM - 8; ax += 18) {
      markingBoxes.push({
        cx: ax,
        cy: -0.025,
        cz: depthM + 13.5,
        sx: 3.4,
        sy: 0.015,
        sz: 0.28,
        colorHex: 0xe2e8f0,
      })
      markingBoxes.push({
        cx: ax + 1.9,
        cy: -0.025,
        cz: depthM + 13.5,
        sx: 0.85,
        sy: 0.015,
        sz: 0.85,
        colorHex: 0xe2e8f0,
      })
    }

    // Minimalist architectural low greenery planter strips & sleek perimeter fencing along far edges
    const greenStrips: readonly { cx: number; cz: number; sx: number; sz: number }[] = [
      { cx: centerX, cz: yardMinZ + 2.2, sx: yardW - 6, sz: 2.6 },
      { cx: centerX, cz: yardMaxZ - 2.2, sx: yardW - 6, sz: 2.6 },
      { cx: yardMinX + 2.2, cz: centerZ, sx: 2.6, sz: yardD - 10 },
      { cx: yardMaxX - 2.2, cz: centerZ, sx: 2.6, sz: yardD - 10 },
    ]
    for (const g of greenStrips) {
      siteBoxes.push({
        cx: g.cx,
        cy: 0.14,
        cz: g.cz,
        sx: g.sx + 0.35,
        sy: 0.28,
        sz: g.sz + 0.35,
        colorHex: 0x3b495e,
      })
      siteBoxes.push({
        cx: g.cx,
        cy: 0.22,
        cz: g.cz,
        sx: g.sx,
        sy: 0.22,
        sz: g.sz,
        colorHex: 0x1e3836,
      })
    }

    // Low minimalist architectural security fence rails along perimeter
    const fenceH = 1.45
    const fenceRailSpecs: readonly [number, number, number, number][] = [
      [centerX, yardMinZ + 0.5, yardW - 1, 0.08],
      [centerX, yardMaxZ - 0.5, yardW - 1, 0.08],
      [yardMinX + 0.5, centerZ, 0.08, yardD - 1],
      [yardMaxX - 0.5, centerZ, 0.08, yardD - 1],
    ]
    for (const [fx, fz, fsx, fsz] of fenceRailSpecs) {
      siteBoxes.push({ cx: fx, cy: fenceH, cz: fz, sx: fsx, sy: 0.07, sz: fsz, colorHex: 0x475569 })
      siteBoxes.push({ cx: fx, cy: fenceH * 0.5, cz: fz, sx: fsx, sy: 0.05, sz: fsz, colorHex: 0x334155 })
    }
    for (let px = yardMinX + 0.5; px <= yardMaxX; px += 10) {
      siteBoxes.push({ cx: px, cy: fenceH / 2, cz: yardMinZ + 0.5, sx: 0.1, sy: fenceH, sz: 0.1, colorHex: 0x475569 })
      siteBoxes.push({ cx: px, cy: fenceH / 2, cz: yardMaxZ - 0.5, sx: 0.1, sy: fenceH, sz: 0.1, colorHex: 0x475569 })
    }

    // Ultra-subtle distant low-rise logistics horizon bands deep in the fog (zero glowing skyscrapers)
    for (let i = 0; i < 6; i += 1) {
      const bx = centerX - 145 + i * 58
      const bh = 6.5 + (i % 3) * 3.2
      siteBoxes.push({
        cx: bx,
        cy: bh / 2 - 0.32,
        cz: -162 - (i % 2) * 26,
        sx: 36,
        sy: bh,
        sz: 16,
        colorHex: 0x131f32,
      })
    }

    const siteMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.24,
    })
    const siteMesh = this.createInstancedBoxes('yard-site-instanced', unitBoxGeo, siteMat, siteBoxes, true)
    this.group.add(siteMesh)

    const markMat = new THREE.MeshBasicMaterial({ color: 0xffffff })
    const markMesh = this.createInstancedBoxes('yard-markings-instanced', unitBoxGeo, markMat, markingBoxes, false)
    this.group.add(markMesh)

    this.disposables.push(siteMat, markMat)

    // -----------------------------------------------------------------------
    // 4. 4 Refined Semi-Trailer Trucks Batched into 5 Shared InstancedMeshes
    //    (West Receiving bays 0, 1, 2 + Far-Back East Shipping bay 0 -> NEVER obstructs 3/4 view!)
    // -----------------------------------------------------------------------
    const dockTruckSpecs: readonly {
      side: 'west' | 'east'
      bayIndex: number
      phaseOffset: number
      cabColor: number
    }[] = [
      { side: 'west', bayIndex: 0, phaseOffset: 3, cabColor: 0xcbd5e1 },
      { side: 'west', bayIndex: 1, phaseOffset: 11, cabColor: 0xdbe3ec },
      { side: 'west', bayIndex: 2, phaseOffset: 24, cabColor: 0xc2d4e8 },
      { side: 'east', bayIndex: 0, phaseOffset: 8, cabColor: 0xcbd5e1 },
    ]

    const truckCount = dockTruckSpecs.length

    this.trailerLocalMatrix = makeLocalBoxMatrix(
      TRUCK_TRAILER_PART[0],
      TRUCK_TRAILER_PART[1],
      TRUCK_TRAILER_PART[2],
      TRUCK_TRAILER_PART[3],
      TRUCK_TRAILER_PART[4],
      TRUCK_TRAILER_PART[5],
    )
    this.bodyLocalMatrices = TRUCK_BODY_PARTS.map((p) =>
      makeLocalBoxMatrix(p.px, p.py, p.pz, p.sx, p.sy, p.sz),
    )
    this.glassLocalMatrices = TRUCK_GLASS_PARTS.map((g) =>
      makeLocalBoxMatrix(g[0], g[1], g[2], g[3], g[4], g[5]),
    )
    this.lightLocalMatrices = TRUCK_LIGHT_PARTS.map((l) =>
      makeLocalBoxMatrix(l.px, l.py, l.pz, l.sx, l.sy, l.sz),
    )
    const wheelMats: THREE.Matrix4[] = []
    for (const ax of TRUCK_AXLE_OFFSETS) {
      for (const wz of TRUCK_WHEEL_Z_OFFSETS) {
        // Radius 0.46 at y = 0.42 -> wheel bottom sits flush on concrete apron at y = -0.04m
        wheelMats.push(makeLocalBoxMatrix(ax, 0.42, wz, 1, 1, 1))
      }
    }
    this.wheelLocalMatrices = wheelMats

    // Create the 5 shared InstancedMeshes across all 4 trucks
    this.trailersInst = new THREE.InstancedMesh(unitBoxGeo, trailerMat, truckCount)
    this.trailersInst.name = 'yard-trucks-trailers'
    this.trailersInst.castShadow = true
    this.trailersInst.receiveShadow = true
    this.trailersInst.frustumCulled = false

    this.bodiesInst = new THREE.InstancedMesh(
      unitBoxGeo,
      truckBodyMat,
      truckCount * TRUCK_BODY_PARTS.length,
    )
    this.bodiesInst.name = 'yard-trucks-bodies'
    this.bodiesInst.castShadow = true
    this.bodiesInst.receiveShadow = true
    this.bodiesInst.frustumCulled = false

    this.glassInst = new THREE.InstancedMesh(
      unitBoxGeo,
      glassMat,
      truckCount * TRUCK_GLASS_PARTS.length,
    )
    this.glassInst.name = 'yard-trucks-glass'
    this.glassInst.castShadow = false
    this.glassInst.receiveShadow = true
    this.glassInst.frustumCulled = false

    this.lightsInst = new THREE.InstancedMesh(
      unitBoxGeo,
      truckLightsMat,
      truckCount * TRUCK_LIGHT_PARTS.length,
    )
    this.lightsInst.name = 'yard-trucks-lights'
    this.lightsInst.castShadow = false
    this.lightsInst.receiveShadow = false
    this.lightsInst.frustumCulled = false

    this.wheelsInst = new THREE.InstancedMesh(
      wheelGeo,
      rubberMat,
      truckCount * this.wheelLocalMatrices.length,
    )
    this.wheelsInst.name = 'yard-trucks-wheels'
    this.wheelsInst.castShadow = false
    this.wheelsInst.receiveShadow = true
    this.wheelsInst.frustumCulled = false

    const initColor = new THREE.Color()
    for (let tIdx = 0; tIdx < truckCount; tIdx += 1) {
      const spec = dockTruckSpecs[tIdx]!
      const isEast = spec.side === 'east'
      const dockX = isEast ? lenM + 9.6 : -9.6
      const laneX = isEast ? lenM + 16.5 : -16.5
      const dockZ = this.bayZPositions[spec.bayIndex] ?? centerZ

      // Set static per-instance colors for body parts and lights
      const bodyOffset = tIdx * TRUCK_BODY_PARTS.length
      for (let j = 0; j < TRUCK_BODY_PARTS.length; j += 1) {
        const p = TRUCK_BODY_PARTS[j]!
        initColor.setHex(p.useCabColor ? spec.cabColor : (p.hex ?? 0x1e293b))
        this.bodiesInst.setColorAt(bodyOffset + j, initColor)
      }

      const lightOffset = tIdx * TRUCK_LIGHT_PARTS.length
      for (let j = 0; j < TRUCK_LIGHT_PARTS.length; j += 1) {
        initColor.setHex(TRUCK_LIGHT_PARTS[j]!.hex)
        this.lightsInst.setColorAt(lightOffset + j, initColor)
      }

      const truck: DockingSemiTruck = {
        side: spec.side,
        bayIndex: spec.bayIndex,
        dockX,
        laneX,
        dockZ,
        cycleDuration: 32,
        phaseTime: spec.phaseOffset,
        currentX: dockX,
        doorOpenRatio: 0,
      }
      this.evaluateTruckCycle(truck)
      this.dockingTrucks.push(truck)
    }

    if (this.bodiesInst.instanceColor) this.bodiesInst.instanceColor.needsUpdate = true
    if (this.lightsInst.instanceColor) this.lightsInst.instanceColor.needsUpdate = true

    this.syncTruckInstanceMatrices()
    this.group.add(
      this.trailersInst,
      this.bodiesInst,
      this.glassInst,
      this.lightsInst,
      this.wheelsInst,
    )
  }

  private evaluateTruckCycle(d: DockingSemiTruck): boolean {
    const prevX = d.currentX
    const t = d.phaseTime / d.cycleDuration
    // 0..0.60: Docked & loading (shutter open) | 0.60..0.74: Pull out | 0.74..0.84: Staging | 0.84..1.0: Reverse onto bay
    if (t < 0.6) {
      d.currentX = d.dockX
      d.doorOpenRatio = 1
    } else if (t < 0.74) {
      const p = (t - 0.6) / 0.14
      const eased = p * p * (3 - 2 * p)
      d.currentX = d.dockX + (d.laneX - d.dockX) * eased
      d.doorOpenRatio = Math.max(0, 1 - p * 2.2)
    } else if (t < 0.84) {
      d.currentX = d.laneX
      d.doorOpenRatio = 0
    } else {
      const p = (t - 0.84) / 0.16
      const eased = p * p * (3 - 2 * p)
      d.currentX = d.laneX + (d.dockX - d.laneX) * eased
      d.doorOpenRatio = p > 0.78 ? (p - 0.78) / 0.22 : 0
    }
    return Math.abs(d.currentX - prevX) > 1e-4
  }

  private syncTruckInstanceMatrices(): void {
    const bodyCount = this.bodyLocalMatrices.length
    const glassCount = this.glassLocalMatrices.length
    const lightCount = this.lightLocalMatrices.length
    const wheelCount = this.wheelLocalMatrices.length

    for (let tIdx = 0; tIdx < this.dockingTrucks.length; tIdx += 1) {
      const d = this.dockingTrucks[tIdx]!
      const quat = d.side === 'east' ? this.scratchQuatEast : this.scratchQuatWest
      this.scratchPos.set(d.currentX, 0, d.dockZ)
      this.scratchTruckMatrix.compose(this.scratchPos, quat, this.scratchScaleOne)

      this.scratchPartMatrix.multiplyMatrices(this.scratchTruckMatrix, this.trailerLocalMatrix)
      this.trailersInst.setMatrixAt(tIdx, this.scratchPartMatrix)

      const bodyBase = tIdx * bodyCount
      for (let j = 0; j < bodyCount; j += 1) {
        this.scratchPartMatrix.multiplyMatrices(this.scratchTruckMatrix, this.bodyLocalMatrices[j]!)
        this.bodiesInst.setMatrixAt(bodyBase + j, this.scratchPartMatrix)
      }

      const glassBase = tIdx * glassCount
      for (let j = 0; j < glassCount; j += 1) {
        this.scratchPartMatrix.multiplyMatrices(this.scratchTruckMatrix, this.glassLocalMatrices[j]!)
        this.glassInst.setMatrixAt(glassBase + j, this.scratchPartMatrix)
      }

      const lightBase = tIdx * lightCount
      for (let j = 0; j < lightCount; j += 1) {
        this.scratchPartMatrix.multiplyMatrices(this.scratchTruckMatrix, this.lightLocalMatrices[j]!)
        this.lightsInst.setMatrixAt(lightBase + j, this.scratchPartMatrix)
      }

      const wheelBase = tIdx * wheelCount
      for (let j = 0; j < wheelCount; j += 1) {
        this.scratchPartMatrix.multiplyMatrices(this.scratchTruckMatrix, this.wheelLocalMatrices[j]!)
        this.wheelsInst.setMatrixAt(wheelBase + j, this.scratchPartMatrix)
      }
    }

    this.trailersInst.instanceMatrix.needsUpdate = true
    this.bodiesInst.instanceMatrix.needsUpdate = true
    this.glassInst.instanceMatrix.needsUpdate = true
    this.lightsInst.instanceMatrix.needsUpdate = true
    this.wheelsInst.instanceMatrix.needsUpdate = true
  }

  private createInstancedBoxes(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    specs: readonly BoxInstanceSpec[],
    castShadow: boolean,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, specs.length)
    mesh.name = name
    mesh.castShadow = castShadow
    mesh.receiveShadow = true
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    for (let i = 0; i < specs.length; i += 1) {
      const s = specs[i]!
      dummy.position.set(s.cx, s.cy, s.cz)
      dummy.scale.set(s.sx, s.sy, s.sz)
      dummy.rotation.set(0, 0, 0)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      color.setHex(s.colorHex)
      mesh.setColorAt(i, color)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
    return mesh
  }

  public updateAnimation(dtSeconds: number, speedMultiplier: number, isPlaying: boolean): void {
    if (!isPlaying) return
    const simScale = 0.6 + Math.log2(Math.max(1, speedMultiplier)) * 0.35

    let anyMoved = false
    for (let i = 0; i < this.dockingTrucks.length; i += 1) {
      const d = this.dockingTrucks[i]!
      d.phaseTime = (d.phaseTime + dtSeconds * simScale) % d.cycleDuration
      if (this.evaluateTruckCycle(d)) {
        anyMoved = true
      }
    }

    if (anyMoved) {
      this.syncTruckInstanceMatrices()
    }
  }

  public getDockDoorStates(): DockDoorStateSnapshot {
    this.westDoorRatios[0] = 0
    this.westDoorRatios[1] = 0
    this.westDoorRatios[2] = 0
    this.eastDoorRatios[0] = 0
    this.eastDoorRatios[1] = 0
    this.eastDoorRatios[2] = 0
    for (let i = 0; i < this.dockingTrucks.length; i += 1) {
      const d = this.dockingTrucks[i]!
      if (d.side === 'west' && d.bayIndex >= 0 && d.bayIndex < 3) {
        this.westDoorRatios[d.bayIndex] = Math.max(
          this.westDoorRatios[d.bayIndex] ?? 0,
          d.doorOpenRatio,
        )
      } else if (d.side === 'east' && d.bayIndex >= 0 && d.bayIndex < 3) {
        this.eastDoorRatios[d.bayIndex] = Math.max(
          this.eastDoorRatios[d.bayIndex] ?? 0,
          d.doorOpenRatio,
        )
      }
    }
    return this.doorSnapshot
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose()
    }
    this.disposables.length = 0
  }
}
