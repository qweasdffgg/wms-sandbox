import * as THREE from 'three'
import type { WarehouseTopology } from '@/engine/types'
import type { CameraMode } from '@/stores/wmsStore'

interface ShellBox {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly colorHex: number
}

/**
 * Steel-truss warehouse architectural shell with automatic cutaway fading.
 * DrawCall cost:
 *   - 1 DrawCall when cutaway is active (roof + near South wall hidden)
 *   - 2 DrawCalls when closed shell is visible
 */
export class WarehouseShell {
  public readonly group = new THREE.Group()
  private readonly cutawayMesh: THREE.InstancedMesh
  private readonly cutawayMat: THREE.MeshStandardMaterial
  private readonly disposables: Array<{ dispose(): void }> = []
  private currentOpacity = 0

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'warehouse-shell'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const heightM = topology.clearHeightYMm / 1000

    const staticBoxes: ShellBox[] = []
    const cutawayBoxes: ShellBox[] = []

    const colStep = Math.max(8, lenM / Math.max(6, Math.round(lenM / 10)))

    // Structural perimeter H-columns (Far z=0 edge permanent, Near z=depthM edge cutaway)
    for (let x = 0; x <= lenM + 0.01; x += colStep) {
      const clampedX = Math.min(lenM, x)
      // Far backdrop column (full height)
      staticBoxes.push({
        cx: clampedX,
        cy: heightM / 2,
        cz: 0,
        sx: 0.34,
        sy: heightM,
        sz: 0.34,
        colorHex: 0x333b48,
      })
      // Near camera-side cutaway stub column (upper half fades with cutaway)
      staticBoxes.push({
        cx: clampedX,
        cy: 0.65,
        cz: depthM,
        sx: 0.34,
        sy: 1.3,
        sz: 0.34,
        colorHex: 0x333b48,
      })
      cutawayBoxes.push({
        cx: clampedX,
        cy: (heightM + 1.3) / 2,
        cz: depthM,
        sx: 0.34,
        sy: heightM - 1.3,
        sz: 0.34,
        colorHex: 0x333b48,
      })

      // Overhead roof steel truss chord (placed in cutaway group so top-down view stays 100% clear)
      cutawayBoxes.push({
        cx: clampedX,
        cy: heightM - 0.35,
        cz: depthM / 2,
        sx: 0.22,
        sy: 0.55,
        sz: depthM,
        colorHex: 0x2a323e,
      })
    }

    // Far backdrop wall at z=0 (architectural industrial ribbed steel cladding + fascia)
    staticBoxes.push({
      cx: lenM / 2,
      cy: 0.75,
      cz: -0.14,
      sx: lenM + 0.4,
      sy: 1.5,
      sz: 0.28,
      colorHex: 0x262c36,
    })
    staticBoxes.push({
      cx: lenM / 2,
      cy: (heightM + 1.5) / 2,
      cz: -0.14,
      sx: lenM + 0.4,
      sy: heightM - 1.5,
      sz: 0.22,
      colorHex: 0x1b2028,
    })
    // Signature international orange architectural fascia strip along far eave
    staticBoxes.push({
      cx: lenM / 2,
      cy: heightM - 0.18,
      cz: -0.26,
      sx: lenM + 0.5,
      sy: 0.22,
      sz: 0.08,
      colorHex: 0xff4d00,
    })

    // West (Receiving) & East (Shipping) dock facade walls with roll-up shutter doors
    const doorZPositions = [depthM * 0.24, depthM * 0.5, depthM * 0.76]
    const buildDockEndWall = (wallX: number, isShipping: boolean): void => {
      // Upper wall spandrel above dock doors
      staticBoxes.push({
        cx: wallX,
        cy: (heightM + 3.4) / 2,
        cz: depthM / 2,
        sx: 0.26,
        sy: heightM - 3.4,
        sz: depthM,
        colorHex: 0x1d222b,
      })
      // Dock door frames & roll-up shutter housings
      for (const dz of doorZPositions) {
        // Raised roll-up shutter hood
        staticBoxes.push({
          cx: wallX,
          cy: 3.55,
          cz: dz,
          sx: 0.48,
          sy: 0.42,
          sz: 3.1,
          colorHex: isShipping ? 0xb83804 : 0x0f766e,
        })
        // Partially open corrugated shutter curtain
        staticBoxes.push({
          cx: wallX,
          cy: 2.95,
          cz: dz,
          sx: 0.12,
          sy: 0.85,
          sz: 2.9,
          colorHex: 0x3b4454,
        })
      }
      // Corner piers
      staticBoxes.push({
        cx: wallX,
        cy: 1.7,
        cz: 1.2,
        sx: 0.3,
        sy: 3.4,
        sz: 2.4,
        colorHex: 0x252b36,
      })
      staticBoxes.push({
        cx: wallX,
        cy: 1.7,
        cz: depthM - 1.2,
        sx: 0.3,
        sy: 3.4,
        sz: 2.4,
        colorHex: 0x252b36,
      })
    }

    buildDockEndWall(-0.14, false)
    buildDockEndWall(lenM + 0.14, true)

    // Near camera-side low architectural plinth curb (always visible to frame the floor plan)
    staticBoxes.push({
      cx: lenM / 2,
      cy: 0.28,
      cz: depthM + 0.12,
      sx: lenM + 0.4,
      sy: 0.56,
      sz: 0.22,
      colorHex: 0x262c36,
    })

    // Cutaway envelope: Near-side wall upper cladding (z=depthM) + insulated roof deck panels
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: (heightM + 0.56) / 2,
      cz: depthM + 0.14,
      sx: lenM + 0.4,
      sy: heightM - 0.56,
      sz: 0.22,
      colorHex: 0x1a1f27,
    })
    // Roof deck slab
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: heightM + 0.12,
      cz: depthM / 2,
      sx: lenM + 1.0,
      sy: 0.24,
      sz: depthM + 1.0,
      colorHex: 0x181c23,
    })
    // Subtle roof skylight strips
    for (let sx = 8; sx < lenM - 6; sx += 12) {
      cutawayBoxes.push({
        cx: sx,
        cy: heightM + 0.26,
        cz: depthM / 2,
        sx: 3.2,
        sy: 0.08,
        sz: depthM - 4,
        colorHex: 0x2d3748,
      })
    }

    const boxGeo = new THREE.BoxGeometry(1, 1, 1)
    const staticMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.35,
    })
    const staticMesh = this.buildInstancedBoxes(
      'warehouse-shell-static',
      boxGeo,
      staticMat,
      staticBoxes,
    )
    this.group.add(staticMesh)

    this.cutawayMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.3,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    })
    this.cutawayMesh = this.buildInstancedBoxes(
      'warehouse-shell-cutaway',
      boxGeo,
      this.cutawayMat,
      cutawayBoxes,
    )
    this.cutawayMesh.visible = false
    this.group.add(this.cutawayMesh)

    this.disposables.push(boxGeo, staticMat, this.cutawayMat)
  }

  private buildInstancedBoxes(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    boxes: readonly ShellBox[],
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, boxes.length)
    mesh.name = name
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    for (let i = 0; i < boxes.length; i += 1) {
      const b = boxes[i] as ShellBox
      dummy.position.set(b.cx, b.cy, b.cz)
      dummy.scale.set(b.sx, b.sy, b.sz)
      dummy.rotation.set(0, 0, 0)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      color.setHex(b.colorHex)
      mesh.setColorAt(i, color)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true
    }
    return mesh
  }

  /**
   * Smoothly fades out roof & near-side wall when cutaway is toggled on,
   * in 2D orthographic mode, or automatically when the camera zooms close.
   */
  public updateCutaway(
    cutawayEnabled: boolean,
    cameraDistanceM: number,
    cameraMode: CameraMode,
    dtSeconds: number,
  ): void {
    const autoCutawayByZoom = cameraDistanceM < 56
    const shouldHide = cutawayEnabled || cameraMode === 'ortho2d' || autoCutawayByZoom
    const targetOpacity = shouldHide ? 0 : 0.9

    const lerpRate = Math.min(1, dtSeconds * 8)
    this.currentOpacity += (targetOpacity - this.currentOpacity) * lerpRate
    if (Math.abs(targetOpacity - this.currentOpacity) < 0.01) {
      this.currentOpacity = targetOpacity
    }

    this.cutawayMat.opacity = this.currentOpacity
    this.cutawayMesh.visible = this.currentOpacity > 0.02
  }

  public dispose(): void {
    for (const item of this.disposables) {
      item.dispose()
    }
    this.disposables.length = 0
  }
}
