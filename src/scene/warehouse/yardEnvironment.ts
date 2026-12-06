import * as THREE from 'three'
import type { WarehouseTopology } from '@/engine/types'
import {
  createArterialRoadTexture,
  createAsphaltYardTexture,
  createCityBuildingFacadeTextures,
  createHarborWaterTexture,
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

interface TrafficTruck {
  readonly group: THREE.Group
  readonly laneZ: number
  readonly dir: 1 | -1
  readonly speedMps: number
  xPos: number
  readonly minX: number
  readonly maxX: number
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

function buildDetailedSemiTruck(
  trailerColorHex: number,
  stripeColorHex: number,
  cabColorHex: number,
  sharedGeos: {
    box: THREE.BoxGeometry
    wheel: THREE.CylinderGeometry
  },
  sharedMats: {
    body: THREE.MeshStandardMaterial
    rubber: THREE.MeshStandardMaterial
    glass: THREE.MeshStandardMaterial
    lights: THREE.MeshBasicMaterial
  },
): THREE.Group {
  const truck = new THREE.Group()
  const dummy = new THREE.Object3D()
  const color = new THREE.Color()

  // Local orientation: +X is FORWARD (tractor cab nose), -X is REAR (trailer dock doors)
  // 1. Batched structural body (trailer + company livery stripe + chassis + tractor cab + aero fairing) -> 1 DrawCall!
  const bodyParts: readonly {
    px: number
    py: number
    pz: number
    sx: number
    sy: number
    sz: number
    hex: number
  }[] = [
    { px: -1.3, py: 2.45, pz: 0, sx: 9.4, sy: 2.75, sz: 2.48, hex: trailerColorHex },
    { px: -1.3, py: 2.55, pz: 0, sx: 9.44, sy: 0.28, sz: 2.52, hex: stripeColorHex },
    { px: -0.2, py: 0.88, pz: 0, sx: 11.6, sy: 0.38, sz: 2.05, hex: 0x1a1f28 },
    { px: 4.85, py: 2.15, pz: 0, sx: 2.35, sy: 2.45, sz: 2.38, hex: cabColorHex },
    { px: 4.5, py: 3.6, pz: 0, sx: 1.5, sy: 0.55, sz: 2.2, hex: cabColorHex },
  ]
  const bodyInst = new THREE.InstancedMesh(sharedGeos.box, sharedMats.body, bodyParts.length)
  bodyInst.castShadow = true
  bodyInst.receiveShadow = true
  for (let i = 0; i < bodyParts.length; i += 1) {
    const p = bodyParts[i]!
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

  // 2. Dark tinted panoramic windshield -> 1 DrawCall
  const windshield = new THREE.Mesh(sharedGeos.box, sharedMats.glass)
  windshield.scale.set(0.16, 0.92, 2.18)
  windshield.position.set(5.98, 2.55, 0)
  truck.add(windshield)

  // 3. Glowing LED Headlights (+X) & Red Taillights (-X) batched -> 1 DrawCall!
  const lightsInst = new THREE.InstancedMesh(sharedGeos.box, sharedMats.lights, 4)
  const lightSpecs: readonly { px: number; py: number; pz: number; sx: number; sy: number; sz: number; hex: number }[] = [
    { px: 6.04, py: 1.32, pz: -0.82, sx: 0.12, sy: 0.24, sz: 0.38, hex: 0xfef08a },
    { px: 6.04, py: 1.32, pz: 0.82, sx: 0.12, sy: 0.24, sz: 0.38, hex: 0xfef08a },
    { px: -6.02, py: 1.12, pz: -0.82, sx: 0.1, sy: 0.22, sz: 0.36, hex: 0xef4444 },
    { px: -6.02, py: 1.12, pz: 0.82, sx: 0.1, sy: 0.22, sz: 0.36, hex: 0xef4444 },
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

  // 4. 4 Axles (8 heavy rubber wheels) batched into 1 InstancedMesh -> 1 DrawCall!
  const axleOffsets = [-4.6, -3.3, 3.2, 5.1] as const
  const wheelInst = new THREE.InstancedMesh(sharedGeos.wheel, sharedMats.rubber, axleOffsets.length * 2)
  wheelInst.castShadow = true
  let wIdx = 0
  for (const ax of axleOffsets) {
    for (const wz of [-1.14, 1.14]) {
      dummy.position.set(ax, 0.5, wz)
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
 * V2 Realistic Tokyo Bay Port District, Lit City Skyline, Dual-Lane Arterial Road,
 * Bidirectional City Truck Traffic, and Animated Semi-Trucks Reversing onto Loading Docks.
 */
export class YardEnvironment {
  public readonly group = new THREE.Group()
  private readonly disposables: Array<{ dispose(): void }> = []
  private readonly trafficTrucks: TrafficTruck[] = []
  private readonly dockingTrucks: DockingSemiTruck[] = []
  private readonly bayZPositions: readonly [number, number, number]

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'yard-environment-v2'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const centerX = lenM / 2
    const centerZ = depthM / 2
    this.bayZPositions = [depthM * 0.24, depthM * 0.5, depthM * 0.76]

    // Shared primitive geometries & materials
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1)
    const wheelGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.32, 12)
    wheelGeo.rotateX(Math.PI / 2)

    const truckBodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.44,
      metalness: 0.28,
    })
    const rubberMat = new THREE.MeshStandardMaterial({
      color: 0x0e1116,
      roughness: 0.92,
      metalness: 0.05,
    })
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0b1524,
      roughness: 0.14,
      metalness: 0.85,
    })
    const truckLightsMat = new THREE.MeshBasicMaterial({ color: 0xffffff })
    this.disposables.push(
      unitBoxGeo,
      wheelGeo,
      truckBodyMat,
      rubberMat,
      glassMat,
      truckLightsMat,
    )

    // -----------------------------------------------------------------------
    // 1. Asphalt Logistics Park Apron (receives crisp warehouse & truck shadows!)
    // -----------------------------------------------------------------------
    const yardW = lenM + 84
    const yardD = depthM + 44
    const asphaltTex = createAsphaltYardTexture()
    const asphaltGeo = new THREE.PlaneGeometry(yardW, yardD)
    asphaltGeo.rotateX(-Math.PI / 2)
    const asphaltMat = new THREE.MeshStandardMaterial({
      map: asphaltTex,
      roughness: 0.88,
      metalness: 0.08,
    })
    const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat)
    asphaltMesh.position.set(centerX, -0.05, centerZ)
    asphaltMesh.receiveShadow = true
    this.group.add(asphaltMesh)
    this.disposables.push(asphaltTex, asphaltGeo, asphaltMat)

    // -----------------------------------------------------------------------
    // 2. Dual-Lane Urban Arterial Asphalt Road along Near Perimeter (+Z)
    // -----------------------------------------------------------------------
    const roadZ = depthM + 16.5
    const roadLen = lenM + 260
    const roadTex = createArterialRoadTexture()
    const roadGeo = new THREE.PlaneGeometry(roadLen, 16)
    roadGeo.rotateX(-Math.PI / 2)
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex,
      roughness: 0.84,
      metalness: 0.08,
    })
    const roadMesh = new THREE.Mesh(roadGeo, roadMat)
    roadMesh.position.set(centerX, -0.03, roadZ)
    roadMesh.receiveShadow = true
    this.group.add(roadMesh)
    this.disposables.push(roadTex, roadGeo, roadMat)

    // -----------------------------------------------------------------------
    // 3. Dark Reflective Tokyo Bay Harbor Water Plane
    // -----------------------------------------------------------------------
    const waterTex = createHarborWaterTexture()
    const waterGeo = new THREE.PlaneGeometry(620, 620)
    waterGeo.rotateX(-Math.PI / 2)
    const waterMat = new THREE.MeshStandardMaterial({
      map: waterTex,
      roughness: 0.28,
      metalness: 0.65,
    })
    const waterMesh = new THREE.Mesh(waterGeo, waterMat)
    waterMesh.position.set(centerX, -1.75, centerZ - 40)
    this.group.add(waterMesh)
    this.disposables.push(waterTex, waterGeo, waterMat)

    // -----------------------------------------------------------------------
    // 4. Illuminated Urban City Skyline Backdrop (3 Batched Facade InstancedMeshes)
    // -----------------------------------------------------------------------
    const skylineGroups: BoxInstanceSpec[][] = [[], [], []]
    const roofBeaconInstances: BoxInstanceSpec[] = []

    const addBuildingCluster = (
      xStart: number,
      xEnd: number,
      zBase: number,
      zJitterSpan: number,
      minH: number,
      maxH: number,
      stepX: number,
    ): void => {
      let seed = Math.abs(Math.round(xStart * 31 + zBase * 17)) + 101
      const nextR = (): number => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed / 4294967296
      }
      for (let bx = xStart; bx <= xEnd; bx += stepX) {
        const bw = 11 + nextR() * 14
        const bd = 11 + nextR() * 13
        const bh = minH + nextR() * (maxH - minH)
        const bz = zBase + (nextR() - 0.5) * zJitterSpan
        const variant = Math.floor(nextR() * 3) as 0 | 1 | 2
        skylineGroups[variant]!.push({
          cx: bx,
          cy: bh / 2 - 1.5,
          cz: bz,
          sx: bw,
          sy: bh,
          sz: bd,
          colorHex: 0xffffff,
        })
        // Tall skyscraper red aviation beacon atop roof
        if (bh > 42) {
          roofBeaconInstances.push({
            cx: bx,
            cy: bh - 0.8,
            cz: bz,
            sx: 0.9,
            sy: 0.9,
            sz: 0.9,
            colorHex: 0xff4d00,
          })
        }
      }
    }

    // Far Tokyo Bay metropolitan skyline across the waterfront (-Z backdrop)
    addBuildingCluster(centerX - 165, centerX + 165, -96, 36, 22, 68, 22)
    // Mid-rise adjacent waterfront logistics & office buildings West & East flanks
    addBuildingCluster(-118, -56, -10, 48, 12, 34, 22)
    addBuildingCluster(lenM + 58, lenM + 122, -10, 48, 12, 36, 22)

    for (let v = 0; v < 3; v += 1) {
      const specs = skylineGroups[v]!
      if (specs.length === 0) continue
      const pair = createCityBuildingFacadeTextures(v)
      const bMat = new THREE.MeshStandardMaterial({
        map: pair.map,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: pair.emissiveMap,
        emissiveIntensity: 0.72,
        roughness: 0.55,
        metalness: 0.35,
      })
      const mesh = this.createInstancedBoxes(`city-skyline-${v}`, unitBoxGeo, bMat, specs, false)
      this.group.add(mesh)
      this.disposables.push(pair.map, pair.emissiveMap, bMat)
    }

    if (roofBeaconInstances.length > 0) {
      const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff4d00 })
      const beaconMesh = this.createInstancedBoxes(
        'city-roof-beacons',
        unitBoxGeo,
        beaconMat,
        roofBeaconInstances,
        false,
      )
      this.group.add(beaconMesh)
      this.disposables.push(beaconMat)
    }

    // -----------------------------------------------------------------------
    // 5. Industrial Park Infrastructure (Docks, Elevated Viaduct, Cranes, Containers, Streetlamps)
    // -----------------------------------------------------------------------
    const infraBoxes: BoxInstanceSpec[] = []
    const lampGlowBoxes: BoxInstanceSpec[] = []

    // Harbor quay wall slabs
    infraBoxes.push({
      cx: centerX,
      cy: -0.9,
      cz: centerZ - yardD / 2 - 0.6,
      sx: yardW + 6,
      sy: 1.7,
      sz: 1.4,
      colorHex: 0x262d38,
    })

    // Concrete loading dock slabs (West Receiving & East Shipping)
    infraBoxes.push({
      cx: -1.7,
      cy: 0.52,
      cz: centerZ,
      sx: 3.4,
      sy: 1.1,
      sz: depthM - 1.2,
      colorHex: 0x353d4a,
    })
    infraBoxes.push({
      cx: lenM + 1.7,
      cy: 0.52,
      cz: centerZ,
      sx: 3.4,
      sy: 1.1,
      sz: depthM - 1.2,
      colorHex: 0x353d4a,
    })

    // Rubber dock bumpers at all 6 dock doors
    for (const tz of this.bayZPositions) {
      infraBoxes.push({ cx: -3.48, cy: 0.96, cz: tz - 1.1, sx: 0.22, sy: 0.52, sz: 0.32, colorHex: 0x111318 })
      infraBoxes.push({ cx: -3.48, cy: 0.96, cz: tz + 1.1, sx: 0.22, sy: 0.52, sz: 0.32, colorHex: 0x111318 })
      infraBoxes.push({ cx: lenM + 3.48, cy: 0.96, cz: tz - 1.1, sx: 0.22, sy: 0.52, sz: 0.32, colorHex: 0x111318 })
      infraBoxes.push({ cx: lenM + 3.48, cy: 0.96, cz: tz + 1.1, sx: 0.22, sy: 0.52, sz: 0.32, colorHex: 0x111318 })
    }

    // Elevated Metropolitan Expressway Viaduct behind the logistics park (-Z = -34m)
    const viaductZ = -34
    infraBoxes.push({
      cx: centerX,
      cy: 9.8,
      cz: viaductZ,
      sx: roadLen,
      sy: 1.35,
      sz: 12.5,
      colorHex: 0x2a313e,
    })
    // Guardrail parapets
    infraBoxes.push({
      cx: centerX,
      cy: 10.9,
      cz: viaductZ - 5.9,
      sx: roadLen,
      sy: 0.95,
      sz: 0.45,
      colorHex: 0x475569,
    })
    infraBoxes.push({
      cx: centerX,
      cy: 10.9,
      cz: viaductZ + 5.9,
      sx: roadLen,
      sy: 0.95,
      sz: 0.45,
      colorHex: 0x475569,
    })
    for (let px = centerX - 140; px <= centerX + 140; px += 28) {
      infraBoxes.push({ cx: px, cy: 4.5, cz: viaductZ, sx: 2.2, sy: 10.6, sz: 3.4, colorHex: 0x333c4b })
      infraBoxes.push({ cx: px, cy: 13.8, cz: viaductZ, sx: 0.2, sy: 5.5, sz: 0.2, colorHex: 0x64748b })
      lampGlowBoxes.push({ cx: px, cy: 16.5, cz: viaductZ, sx: 1.4, sy: 0.25, sz: 2.2, colorHex: 0xfde68a })
    }

    // 4 Harbor Port Container Gantry Cranes beyond viaduct
    const craneZ = -56
    for (let i = 0; i < 4; i += 1) {
      const cx = centerX - 54 + i * 36
      for (const dx of [-3.8, 3.8]) {
        for (const dz of [-3.4, 3.4]) {
          infraBoxes.push({ cx: cx + dx, cy: 12, cz: craneZ + dz, sx: 0.95, sy: 24, sz: 0.95, colorHex: 0x3b4454 })
        }
      }
      infraBoxes.push({ cx, cy: 23.8, cz: craneZ, sx: 9.6, sy: 1.6, sz: 7.8, colorHex: 0x4b5563 })
      infraBoxes.push({ cx, cy: 25.4, cz: craneZ - 8, sx: 2.2, sy: 1.7, sz: 38, colorHex: 0xd9480f })
      infraBoxes.push({ cx, cy: 30.2, cz: craneZ + 1.2, sx: 6.4, sy: 9.6, sz: 1.2, colorHex: 0xb83804 })
    }

    // Stacked 40ft intermodal shipping containers along North waterfront staging quay (-Z = -13.5m)
    const containerPalette = [0x1e3a5f, 0x2c3645, 0x9a3412, 0x115e59]
    for (let i = 0; i < 6; i += 1) {
      const cx = 6 + i * 11.8
      const cz = -13.5
      infraBoxes.push({
        cx,
        cy: 1.3,
        cz,
        sx: 9.8,
        sy: 2.6,
        sz: 2.45,
        colorHex: containerPalette[i % containerPalette.length] ?? 0x2c3645,
      })
      if (i % 2 === 0) {
        infraBoxes.push({
          cx,
          cy: 3.9,
          cz,
          sx: 9.8,
          sy: 2.6,
          sz: 2.45,
          colorHex: containerPalette[(i + 2) % containerPalette.length] ?? 0x1e3a5f,
        })
      }
    }

    // Arterial Road Streetlamps with glowing warm LED fixtures
    for (let lx = centerX - 110; lx <= centerX + 110; lx += 24) {
      infraBoxes.push({ cx: lx, cy: 4.5, cz: roadZ - 7.8, sx: 0.22, sy: 9.0, sz: 0.22, colorHex: 0x475569 })
      infraBoxes.push({ cx: lx, cy: 8.9, cz: roadZ - 6.7, sx: 0.22, sy: 0.22, sz: 2.2, colorHex: 0x475569 })
      lampGlowBoxes.push({ cx: lx, cy: 8.75, cz: roadZ - 5.7, sx: 0.9, sy: 0.18, sz: 0.55, colorHex: 0xfef08a })
    }

    const infraMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.3,
    })
    const infraMesh = this.createInstancedBoxes('yard-infra-instanced', unitBoxGeo, infraMat, infraBoxes, true)
    this.group.add(infraMesh)
    this.disposables.push(infraMat)

    const lampGlowMat = new THREE.MeshBasicMaterial({ color: 0xfef08a })
    const lampMesh = this.createInstancedBoxes('yard-lamp-fixtures', unitBoxGeo, lampGlowMat, lampGlowBoxes, false)
    this.group.add(lampMesh)
    this.disposables.push(lampGlowMat)

    // -----------------------------------------------------------------------
    // 6. Bidirectional Continuous Arterial Road Truck Traffic (6 Detailed Trucks)
    // -----------------------------------------------------------------------
    const sharedGeos = { box: unitBoxGeo, wheel: wheelGeo }
    const sharedMats = {
      body: truckBodyMat,
      rubber: rubberMat,
      glass: glassMat,
      lights: truckLightsMat,
    }

    const trafficSpecs: readonly { laneOffset: number; dir: 1 | -1; x0: number; speed: number; color: number; stripe: number }[] = [
      { laneOffset: -3.2, dir: -1, x0: centerX + 26, speed: 12.5, color: 0xd8dee9, stripe: 0x00e599 },
      { laneOffset: -3.2, dir: -1, x0: centerX - 24, speed: 11.0, color: 0x1e3a5f, stripe: 0x38bdf8 },
      { laneOffset: -3.2, dir: -1, x0: centerX - 88, speed: 13.2, color: 0xcbd5e1, stripe: 0xff4d00 },
      { laneOffset: 3.2, dir: 1, x0: centerX - 48, speed: 11.8, color: 0xe2e8f0, stripe: 0xff4d00 },
      { laneOffset: 3.2, dir: 1, x0: centerX + 8, speed: 12.8, color: 0x115e59, stripe: 0x00e599 },
      { laneOffset: 3.2, dir: 1, x0: centerX + 76, speed: 10.6, color: 0xd8dee9, stripe: 0xf59e0b },
    ]

    for (const spec of trafficSpecs) {
      const truck = buildDetailedSemiTruck(
        spec.color,
        spec.stripe,
        0x2a3342,
        sharedGeos,
        sharedMats,
      )
      truck.position.set(spec.x0, 0, roadZ + spec.laneOffset)
      truck.rotation.y = spec.dir === 1 ? 0 : Math.PI
      this.group.add(truck)
      this.trafficTrucks.push({
        group: truck,
        laneZ: roadZ + spec.laneOffset,
        dir: spec.dir,
        speedMps: spec.speed,
        xPos: spec.x0,
        minX: centerX - roadLen / 2 + 12,
        maxX: centerX + roadLen / 2 - 12,
      })
    }

    // -----------------------------------------------------------------------
    // 7. 4 Animated Semi-Trucks Maneuvering & Reversing onto Receiving/Shipping Docks
    // -----------------------------------------------------------------------
    const dockTruckSpecs: readonly {
      side: 'west' | 'east'
      bayIndex: number
      phaseOffset: number
      color: number
      stripe: number
    }[] = [
      { side: 'west', bayIndex: 0, phaseOffset: 2, color: 0xdce3ee, stripe: 0x00e599 },
      { side: 'west', bayIndex: 2, phaseOffset: 15, color: 0xc7d2e2, stripe: 0x38bdf8 },
      { side: 'east', bayIndex: 0, phaseOffset: 6, color: 0xe2e8f0, stripe: 0xff4d00 },
      { side: 'east', bayIndex: 1, phaseOffset: 20, color: 0xd1dae6, stripe: 0xff4d00 },
    ]

    for (const spec of dockTruckSpecs) {
      const truck = buildDetailedSemiTruck(
        spec.color,
        spec.stripe,
        0x252d3c,
        sharedGeos,
        sharedMats,
      )
      // West trucks back trailer (-X) against dock at x=-3.6 -> cab faces West (-X, rotY = PI)
      // East trucks back trailer (-X) against dock at x=lenM+3.6 -> cab faces East (+X, rotY = 0)
      const isEast = spec.side === 'east'
      const dockX = isEast ? lenM + 9.6 : -9.6
      const laneX = isEast ? lenM + 29 : -29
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
        cycleDuration: 28,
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

  /**
   * Advances arterial road traffic and semi-truck bay docking/reversing animations.
   */
  public updateAnimation(dtSeconds: number, speedMultiplier: number, isPlaying: boolean): void {
    if (!this.group.visible || !isPlaying) {
      return
    }
    const timeFactor = 0.8 + Math.log2(Math.max(1, speedMultiplier)) * 0.45

    // 1. Continuous bidirectional urban road traffic
    for (const t of this.trafficTrucks) {
      t.xPos += t.dir * t.speedMps * dtSeconds * timeFactor
      if (t.dir === 1 && t.xPos > t.maxX) {
        t.xPos = t.minX
      } else if (t.dir === -1 && t.xPos < t.minX) {
        t.xPos = t.maxX
      }
      t.group.position.set(t.xPos, 0, t.laneZ)
    }

    // 2. Loading dock maneuvering: Approach -> Reverse onto Dock -> Docked (door open!) -> Depart
    for (const d of this.dockingTrucks) {
      d.phaseTime = (d.phaseTime + dtSeconds * timeFactor) % d.cycleDuration
      const t = d.phaseTime
      const isEast = d.side === 'east'
      const baseRot = isEast ? 0 : Math.PI

      if (t < 5) {
        // Reversing straight back from yard lane into concrete loading dock bay
        const u = t / 5
        const eased = 1 - (1 - u) ** 2
        const x = d.laneX + (d.dockX - d.laneX) * eased
        d.group.position.set(x, 0, d.dockZ)
        d.group.rotation.y = baseRot
        d.doorOpenRatio = Math.max(0, (u - 0.6) / 0.4)
      } else if (t < 19) {
        // Docked squarely at concrete loading platform; roll-up door raised open
        d.group.position.set(d.dockX, 0, d.dockZ)
        d.group.rotation.y = baseRot
        d.doorOpenRatio = 1
      } else if (t < 24) {
        // Pulling forward out of loading bay back onto yard circulation lane
        const u = (t - 19) / 5
        const eased = u * u
        const x = d.dockX + (d.laneX - d.dockX) * eased
        d.group.position.set(x, 0, d.dockZ)
        d.group.rotation.y = baseRot
        d.doorOpenRatio = Math.max(0, 1 - u * 2.4)
      } else {
        // Brief turnaround sweep along outer yard lane before next truck backs in
        const u = (t - 24) / 4
        const zShift = Math.sin(u * Math.PI) * 5.2
        d.group.position.set(d.laneX, 0, d.dockZ + zShift)
        d.group.rotation.y = baseRot + Math.sin(u * Math.PI * 2) * 0.14
        d.doorOpenRatio = 0
      }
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
    for (const item of this.disposables) {
      item.dispose()
    }
    this.disposables.length = 0
  }
}
