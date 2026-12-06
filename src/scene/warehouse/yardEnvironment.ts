import * as THREE from 'three'
import type { WarehouseTopology } from '@/engine/types'
import { createAsphaltYardTexture, createHarborWaterTexture } from './textures'

interface BoxInstanceSpec {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly colorHex: number
}

/**
 * Realistic Tokyo Bay Port Logistics Park exterior environment.
 * Strictly capped at 3 DrawCalls total:
 *   1. Asphalt yard apron plane
 *   2. Distant Tokyo Bay harbor water plane
 *   3. Single batched InstancedMesh (concrete docks, 6 docked box trucks,
 *      intermodal containers, quay wall, light poles, and 4 distant port gantry cranes)
 */
export class YardEnvironment {
  public readonly group = new THREE.Group()
  private readonly disposables: Array<{ dispose(): void }> = []

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'yard-environment'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const centerX = lenM / 2
    const centerZ = depthM / 2

    // -----------------------------------------------------------------------
    // DrawCall 1: Asphalt Yard Apron
    // -----------------------------------------------------------------------
    const yardW = lenM + 72
    const yardD = depthM + 48
    const asphaltTex = createAsphaltYardTexture()
    const asphaltGeo = new THREE.PlaneGeometry(yardW, yardD)
    asphaltGeo.rotateX(-Math.PI / 2)
    const asphaltMat = new THREE.MeshStandardMaterial({
      map: asphaltTex,
      roughness: 0.92,
      metalness: 0.05,
    })
    const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat)
    asphaltMesh.position.set(centerX, -0.06, centerZ)
    this.group.add(asphaltMesh)
    this.disposables.push(asphaltTex, asphaltGeo, asphaltMat)

    // -----------------------------------------------------------------------
    // DrawCall 2: Distant Tokyo Bay Harbor Water Plane
    // -----------------------------------------------------------------------
    const waterTex = createHarborWaterTexture()
    const waterGeo = new THREE.PlaneGeometry(520, 520)
    waterGeo.rotateX(-Math.PI / 2)
    const waterMat = new THREE.MeshStandardMaterial({
      map: waterTex,
      roughness: 0.35,
      metalness: 0.55,
    })
    const waterMesh = new THREE.Mesh(waterGeo, waterMat)
    waterMesh.position.set(centerX, -1.65, centerZ)
    this.group.add(waterMesh)
    this.disposables.push(waterTex, waterGeo, waterMat)

    // -----------------------------------------------------------------------
    // DrawCall 3: All Exterior Industrial Props in ONE InstancedMesh
    // -----------------------------------------------------------------------
    const instances: BoxInstanceSpec[] = []

    // Harbor quay wall slabs surrounding the asphalt island
    instances.push({
      cx: centerX,
      cy: -0.85,
      cz: centerZ + yardD / 2 + 0.6,
      sx: yardW + 2,
      sy: 1.6,
      sz: 1.2,
      colorHex: 0x262b35,
    })
    instances.push({
      cx: centerX,
      cy: -0.85,
      cz: centerZ - yardD / 2 - 0.6,
      sx: yardW + 2,
      sy: 1.6,
      sz: 1.2,
      colorHex: 0x262b35,
    })

    // Concrete loading dock aprons (West = Receiving, East = Shipping)
    instances.push({
      cx: -1.6,
      cy: 0.45,
      cz: centerZ,
      sx: 3.2,
      sy: 1.0,
      sz: depthM - 1.5,
      colorHex: 0x323844,
    })
    instances.push({
      cx: lenM + 1.6,
      cy: 0.45,
      cz: centerZ,
      sx: 3.2,
      sy: 1.0,
      sz: depthM - 1.5,
      colorHex: 0x323844,
    })

    // Docked box trucks (3 inbound on West dock, 3 outbound on East dock)
    const addBoxTruck = (dockX: number, z: number, facingEast: boolean): void => {
      const dir = facingEast ? 1 : -1
      // Trailer body (9.2m long, 2.5m wide, 2.7m high)
      const trailerCx = dockX + dir * 4.8
      instances.push({
        cx: trailerCx,
        cy: 2.35,
        cz: z,
        sx: 9.2,
        sy: 2.65,
        sz: 2.45,
        colorHex: facingEast ? 0xcfd6e2 : 0xb8c3d4,
      })
      // Subtle accent stripe along trailer side
      instances.push({
        cx: trailerCx,
        cy: 2.45,
        cz: z,
        sx: 9.25,
        sy: 0.24,
        sz: 2.5,
        colorHex: facingEast ? 0xff4d00 : 0x00e599,
      })
      // Chassis frame
      instances.push({
        cx: dockX + dir * 6.0,
        cy: 0.72,
        cz: z,
        sx: 11.4,
        sy: 0.42,
        sz: 2.1,
        colorHex: 0x1c2028,
      })
      // Tractor cab
      const cabCx = dockX + dir * 10.65
      instances.push({
        cx: cabCx,
        cy: 2.0,
        cz: z,
        sx: 2.2,
        sy: 2.3,
        sz: 2.35,
        colorHex: 0x2a3140,
      })
      // Windshield dark band
      instances.push({
        cx: cabCx + dir * 0.45,
        cy: 2.35,
        cz: z,
        sx: 1.4,
        sy: 0.78,
        sz: 2.4,
        colorHex: 0x0d1117,
      })
      // Front & rear axle wheel blocks
      for (const offset of [1.8, 3.2, 10.7]) {
        instances.push({
          cx: dockX + dir * offset,
          cy: 0.45,
          cz: z,
          sx: 0.95,
          sy: 0.9,
          sz: 2.35,
          colorHex: 0x12151a,
        })
      }
      // Dock bumper pad
      instances.push({
        cx: dockX,
        cy: 0.95,
        cz: z,
        sx: 0.3,
        sy: 0.45,
        sz: 2.4,
        colorHex: 0x111318,
      })
    }

    const truckZOffsets = [depthM * 0.24, depthM * 0.5, depthM * 0.76]
    for (const tz of truckZOffsets) {
      addBoxTruck(-3.3, tz, false)
      addBoxTruck(lenM + 3.3, tz, true)
    }

    // Intermodal shipping container staging stacks along near apron (+Z side)
    const containerColors = [0x1f3a56, 0x2c3645, 0x7c2d12, 0x1e3a3a]
    for (let i = 0; i < 6; i += 1) {
      const cx = 6 + i * 11.5
      const cz = depthM + 13.5
      const colorA = containerColors[i % containerColors.length] ?? 0x2c3645
      const colorB = containerColors[(i + 2) % containerColors.length] ?? 0x1f3a56
      instances.push({ cx, cy: 1.3, cz, sx: 9.6, sy: 2.6, sz: 2.45, colorHex: colorA })
      if (i % 2 === 0) {
        instances.push({ cx, cy: 3.9, cz, sx: 9.6, sy: 2.6, sz: 2.45, colorHex: colorB })
      }
    }

    // Perimeter industrial light masts
    const lightZPositions = [-17, depthM + 17]
    for (const lz of lightZPositions) {
      for (let lx = -14; lx <= lenM + 14; lx += 24) {
        instances.push({ cx: lx, cy: 6.5, cz: lz, sx: 0.24, sy: 13, sz: 0.24, colorHex: 0x3a4252 })
        instances.push({ cx: lx, cy: 13.1, cz: lz, sx: 1.4, sy: 0.25, sz: 0.6, colorHex: 0xe5e7eb })
      }
    }

    // Distant Tokyo Bay port quay gantry cranes along the far horizon (-Z waterfront)
    const craneZ = -42
    for (let i = 0; i < 4; i += 1) {
      const cx = centerX - 48 + i * 32
      // 4 support legs
      for (const dx of [-3.6, 3.6]) {
        for (const dz of [-3.2, 3.2]) {
          instances.push({
            cx: cx + dx,
            cy: 11.5,
            cz: craneZ + dz,
            sx: 0.9,
            sy: 23,
            sz: 0.9,
            colorHex: 0x3b4252,
          })
        }
      }
      // Upper portal cross-beam
      instances.push({
        cx,
        cy: 22.8,
        cz: craneZ,
        sx: 9.2,
        sy: 1.5,
        sz: 7.4,
        colorHex: 0x4b5563,
      })
      // Cantilever harbor crane boom (signature industrial international orange silhouette)
      instances.push({
        cx,
        cy: 24.4,
        cz: craneZ - 7.5,
        sx: 2.0,
        sy: 1.6,
        sz: 36,
        colorHex: 0xb83804,
      })
      // A-frame apex
      instances.push({
        cx,
        cy: 29.0,
        cz: craneZ + 1.0,
        sx: 6.2,
        sy: 9.2,
        sz: 1.2,
        colorHex: 0x9a3006,
      })
    }

    const boxGeo = new THREE.BoxGeometry(1, 1, 1)
    const propsMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.28,
    })
    const propsMesh = new THREE.InstancedMesh(boxGeo, propsMat, instances.length)
    propsMesh.name = 'yard-props-instanced'

    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    for (let i = 0; i < instances.length; i += 1) {
      const spec = instances[i] as BoxInstanceSpec
      dummy.position.set(spec.cx, spec.cy, spec.cz)
      dummy.scale.set(spec.sx, spec.sy, spec.sz)
      dummy.rotation.set(0, 0, 0)
      dummy.updateMatrix()
      propsMesh.setMatrixAt(i, dummy.matrix)
      color.setHex(spec.colorHex)
      propsMesh.setColorAt(i, color)
    }
    propsMesh.instanceMatrix.needsUpdate = true
    if (propsMesh.instanceColor) {
      propsMesh.instanceColor.needsUpdate = true
    }

    this.group.add(propsMesh)
    this.disposables.push(boxGeo, propsMat)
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
