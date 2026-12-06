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

interface DockingSemiTruck {
  readonly group: THREE.Group
  readonly side: 'west' | 'east'
  readonly bayIndex: number
  readonly dockX: number
  readonly laneX: number
  readonly dockZ: number
  readonly cycleDuration: number
  phaseTime: number
  doorOpenRatio: number
}

export interface DockDoorStateSnapshot {
  readonly westOpenRatios: readonly [number, number, number]
  readonly eastOpenRatios: readonly [number, number, number]
}

/**
 * High-proportion architectural Japanese semi-trailer box truck:
 * - Matte light-gray ribbed aluminum 40ft box trailer
 * - Streamlined tractor cab with aero deflector, bumper, grille, dark panoramic glass & mirrors
 * - Multi-axle steel rims & heavy rubber tires, headlights & red tail lamps
 * - Batched cleanly into 5 lightweight draw calls per truck
 */
function buildArchitecturalSemiTruck(
  cabColorHex: number,
  sharedGeos: {
    box: THREE.BoxGeometry
    wheel: THREE.CylinderGeometry
  },
  sharedMats: {
    trailer: THREE.MeshStandardMaterial
    body: THREE.MeshStandardMaterial
    rubber: THREE.MeshStandardMaterial
    glass: THREE.MeshStandardMaterial
    lights: THREE.MeshBasicMaterial
  },
): THREE.Group {
  const truck = new THREE.Group()
  const dummy = new THREE.Object3D()
  const color = new THREE.Color()

  // Local orientation: +X is FORWARD (tractor cab nose), -X is REAR (dock doors)
  // 1. Ribbed matte light-gray 40ft box trailer -> 1 DrawCall
  const trailer = new THREE.Mesh(sharedGeos.box, sharedMats.trailer)
  trailer.scale.set(9.6, 2.82, 2.48)
  trailer.position.set(-1.25, 2.46, 0)
  trailer.castShadow = true
  trailer.receiveShadow = true
  truck.add(trailer)

  // 2. Structural tractor cab, aero fairing, front bumper, grille, chassis rails & mirrors -> 1 DrawCall
  const parts: readonly {
    px: number
    py: number
    pz: number
    sx: number
    sy: number
    sz: number
    hex: number
  }[] = [
    // Heavy steel under-chassis rail & rear ICC bumper
    { px: -0.1, py: 0.88, pz: 0, sx: 11.8, sy: 0.36, sz: 1.98, hex: 0x1e293b },
    { px: -5.95, py: 0.65, pz: 0, sx: 0.16, sy: 0.24, sz: 2.38, hex: 0x334155 },
    // Main flat-nose Japanese tractor cab
    { px: 4.88, py: 2.12, pz: 0, sx: 2.32, sy: 2.38, sz: 2.38, hex: cabColorHex },
    // Streamlined aero roof deflector fairing
    { px: 4.55, py: 3.55, pz: 0, sx: 1.56, sy: 0.56, sz: 2.18, hex: cabColorHex },
    // Front dark slate bumper & slatted radiator grille
    { px: 6.08, py: 0.96, pz: 0, sx: 0.22, sy: 0.48, sz: 2.42, hex: 0x1e293b },
    { px: 6.04, py: 1.54, pz: 0, sx: 0.12, sy: 0.56, sz: 1.84, hex: 0x0f172a },
    // Side aerodynamic mirrors
    { px: 5.72, py: 2.38, pz: -1.34, sx: 0.18, sy: 0.52, sz: 0.12, hex: 0x1e293b },
    { px: 5.72, py: 2.38, pz: 1.34, sx: 0.18, sy: 0.52, sz: 0.12, hex: 0x1e293b },
    // Aluminum fuel tank cylinders along chassis flanks
    { px: 2.6, py: 0.78, pz: -0.96, sx: 1.45, sy: 0.46, sz: 0.42, hex: 0x94a3b8 },
    { px: 2.6, py: 0.78, pz: 0.96, sx: 1.45, sy: 0.46, sz: 0.42, hex: 0x94a3b8 },
  ]
  const bodyInst = new THREE.InstancedMesh(sharedGeos.box, sharedMats.body, parts.length)
  bodyInst.castShadow = true
  bodyInst.receiveShadow = true
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i]!
    dummy.position.set(p.px, p.py, p.pz)
    dummy.scale.set(p.sx, p.sy, p.sz)
    dummy.updateMatrix()
    bodyInst.setMatrixAt(i, dummy.matrix)
    color.setHex(p.hex)
    bodyInst.setColorAt(i, color)
  }
  bodyInst.instanceMatrix.needsUpdate = true
  if (bodyInst.instanceColor) bodyInst.instanceColor.needsUpdate = true
  truck.add(bodyInst)

  // 3. Tinted panoramic windshield + side door glass -> 1 DrawCall
  const glassInst = new THREE.InstancedMesh(sharedGeos.box, sharedMats.glass, 3)
  const glassParts: readonly [number, number, number, number, number, number][] = [
    [6.02, 2.52, 0, 0.12, 0.88, 2.16],
    [5.1, 2.52, -1.2, 1.12, 0.72, 0.08],
    [5.1, 2.52, 1.2, 1.12, 0.72, 0.08],
  ]
  for (let i = 0; i < glassParts.length; i += 1) {
    const g = glassParts[i]!
    dummy.position.set(g[0], g[1], g[2])
    dummy.scale.set(g[3], g[4], g[5])
    dummy.updateMatrix()
    glassInst.setMatrixAt(i, dummy.matrix)
  }
  glassInst.instanceMatrix.needsUpdate = true
  truck.add(glassInst)

  // 4. Clean LED headlights (+X) & rear tail lamps (-X) -> 1 DrawCall
  const lightsInst = new THREE.InstancedMesh(sharedGeos.box, sharedMats.lights, 4)
  const lightSpecs: readonly {
    px: number
    py: number
    pz: number
    sx: number
    sy: number
    sz: number
    hex: number
  }[] = [
    { px: 6.18, py: 1.06, pz: -0.86, sx: 0.08, sy: 0.18, sz: 0.34, hex: 0xf8fafc },
    { px: 6.18, py: 1.06, pz: 0.86, sx: 0.08, sy: 0.18, sz: 0.34, hex: 0xf8fafc },
    { px: -6.08, py: 0.96, pz: -0.92, sx: 0.08, sy: 0.18, sz: 0.32, hex: 0xdc2626 },
    { px: -6.08, py: 0.96, pz: 0.92, sx: 0.08, sy: 0.18, sz: 0.32, hex: 0xdc2626 },
  ]
  for (let i = 0; i < lightSpecs.length; i += 1) {
    const l = lightSpecs[i]!
    dummy.position.set(l.px, l.py, l.pz)
    dummy.scale.set(l.sx, l.sy, l.sz)
    dummy.updateMatrix()
    lightsInst.setMatrixAt(i, dummy.matrix)
    color.setHex(l.hex)
    lightsInst.setColorAt(i, color)
  }
  lightsInst.instanceMatrix.needsUpdate = true
  if (lightsInst.instanceColor) lightsInst.instanceColor.needsUpdate = true
  truck.add(lightsInst)

  // 5. Four axles (8 tires + silver steel wheel hubs) -> 1 DrawCall
  const axleOffsets = [-4.65, -3.35, 3.15, 5.12] as const
  const wheelInst = new THREE.InstancedMesh(sharedGeos.wheel, sharedMats.rubber, axleOffsets.length * 2)
  wheelInst.castShadow = true
  let wIdx = 0
  for (const ax of axleOffsets) {
    for (const wz of [-1.14, 1.14]) {
      dummy.position.set(ax, 0.48, wz)
      dummy.scale.set(1, 1, 1)
      dummy.updateMatrix()
      wheelInst.setMatrixAt(wIdx, dummy.matrix)
      wIdx += 1
    }
  }
  wheelInst.instanceMatrix.needsUpdate = true
  truck.add(wheelInst)

  return truck
}

/**
 * Modern Architectural Logistics Park Yard (Prologis / GLP Style):
 * - Clean hardened concrete pad with crisp white dock stalls, flow arrows, yellow safety bollards,
 *   low minimalist perimeter fencing & understated landscaping strips (zero distracting pixel skyscrapers!)
 * - Soft dark slate-blue horizon fade keeping 100% visual focus on the warehouse digital twin
 * - Detailed semi-trailer trucks cleanly docked at outer loading bays (unobstructed 3/4 sightline)
 *   with rubber dock bumpers and recessed steel hydraulic dock levelers
 */
export class YardEnvironment {
  public readonly group = new THREE.Group()
  private readonly disposables: Array<{ dispose(): void }> = []
  private readonly dockingTrucks: DockingSemiTruck[] = []
  private readonly bayZPositions: readonly [number, number, number]

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'yard-environment-architectural'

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
      roughness: 0.48,
      metalness: 0.26,
    })
    const truckBodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.38,
      metalness: 0.42,
    })
    const rubberMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.9,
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
    const horizonGeo = new THREE.PlaneGeometry(760, 760)
    horizonGeo.rotateX(-Math.PI / 2)
    const horizonMat = new THREE.MeshStandardMaterial({
      color: 0x101929,
      roughness: 0.94,
      metalness: 0.04,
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
    const concreteGeo = new THREE.PlaneGeometry(yardW, yardD)
    concreteGeo.rotateX(-Math.PI / 2)
    const concreteMat = new THREE.MeshStandardMaterial({
      map: concreteTex,
      roughness: 0.84,
      metalness: 0.05,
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
      // Crisp white straight lane flow markers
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
      // Concrete curb frame
      siteBoxes.push({
        cx: g.cx,
        cy: 0.14,
        cz: g.cz,
        sx: g.sx + 0.35,
        sy: 0.28,
        sz: g.sz + 0.35,
        colorHex: 0x3b495e,
      })
      // Muted modern sage-slate minimalist groundcover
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

    // Ultra-subtle distant minimalist port horizon silhouette far into the fog (zero glowing pixel windows!)
    for (let i = 0; i < 6; i += 1) {
      const bx = centerX - 140 + i * 56
      const bh = 8 + (i % 3) * 5
      siteBoxes.push({
        cx: bx,
        cy: bh / 2 - 0.3,
        cz: -145 - (i % 2) * 24,
        sx: 32,
        sy: bh,
        sz: 16,
        colorHex: 0x152236,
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
    // 4. 4 Refined Semi-Trailer Trucks Cleanly Docked at Outer Loading Bays
    //    (West Receiving bays 0, 1, 2 + Far-Back East Shipping bay 0 -> NEVER obstructs 3/4 view!)
    // -----------------------------------------------------------------------
    const sharedGeos = { box: unitBoxGeo, wheel: wheelGeo }
    const sharedMats = {
      trailer: trailerMat,
      body: truckBodyMat,
      rubber: rubberMat,
      glass: glassMat,
      lights: truckLightsMat,
    }

    const dockTruckSpecs: readonly {
      side: 'west' | 'east'
      bayIndex: number
      phaseOffset: number
      cabColor: number
    }[] = [
      { side: 'west', bayIndex: 0, phaseOffset: 3, cabColor: 0xe2e8f0 },
      { side: 'west', bayIndex: 1, phaseOffset: 11, cabColor: 0xf1f5f9 },
      { side: 'west', bayIndex: 2, phaseOffset: 24, cabColor: 0xdbeafe },
      { side: 'east', bayIndex: 0, phaseOffset: 8, cabColor: 0xe2e8f0 },
    ]

    for (const spec of dockTruckSpecs) {
      const truck = buildArchitecturalSemiTruck(spec.cabColor, sharedGeos, sharedMats)
      const isEast = spec.side === 'east'
      const dockX = isEast ? lenM + 9.6 : -9.6
      const laneX = isEast ? lenM + 22.5 : -22.5
      const dockZ = this.bayZPositions[spec.bayIndex] ?? centerZ

      truck.rotation.y = isEast ? 0 : Math.PI
      truck.position.set(dockX, 0, dockZ)
      this.group.add(truck)

      this.dockingTrucks.push({
        group: truck,
        side: spec.side,
        bayIndex: spec.bayIndex,
        dockX,
        laneX,
        dockZ,
        cycleDuration: 32,
        phaseTime: spec.phaseOffset,
        doorOpenRatio: 0,
      })
    }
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
    return mesh
  }

  public updateAnimation(dtSeconds: number, speedMultiplier: number, isPlaying: boolean): void {
    if (!isPlaying) return
    const simScale = 0.6 + Math.log2(Math.max(1, speedMultiplier)) * 0.35

    for (const d of this.dockingTrucks) {
      d.phaseTime = (d.phaseTime + dtSeconds * simScale) % d.cycleDuration
      const t = d.phaseTime / d.cycleDuration
      // 0..0.60: Docked & loading (shutter open) | 0.60..0.74: Pull out | 0.74..0.84: Staging | 0.84..1.0: Reverse onto bay
      if (t < 0.6) {
        d.group.position.x = d.dockX
        d.doorOpenRatio = 1
      } else if (t < 0.74) {
        const p = (t - 0.6) / 0.14
        const eased = p * p * (3 - 2 * p)
        d.group.position.x = d.dockX + (d.laneX - d.dockX) * eased
        d.doorOpenRatio = Math.max(0, 1 - p * 2.2)
      } else if (t < 0.84) {
        d.group.position.x = d.laneX
        d.doorOpenRatio = 0
      } else {
        const p = (t - 0.84) / 0.16
        const eased = p * p * (3 - 2 * p)
        d.group.position.x = d.laneX + (d.dockX - d.laneX) * eased
        d.doorOpenRatio = p > 0.78 ? (p - 0.78) / 0.22 : 0
      }
      d.group.position.z = d.dockZ
    }
  }

  public getDockDoorStates(): DockDoorStateSnapshot {
    const west: [number, number, number] = [0, 0, 0]
    const east: [number, number, number] = [0, 0, 0]
    for (const d of this.dockingTrucks) {
      if (d.side === 'west' && d.bayIndex >= 0 && d.bayIndex < 3) {
        west[d.bayIndex] = Math.max(west[d.bayIndex] ?? 0, d.doorOpenRatio)
      } else if (d.side === 'east' && d.bayIndex >= 0 && d.bayIndex < 3) {
        east[d.bayIndex] = Math.max(east[d.bayIndex] ?? 0, d.doorOpenRatio)
      }
    }
    return { westOpenRatios: west, eastOpenRatios: east }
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
