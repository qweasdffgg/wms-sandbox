import * as THREE from 'three'
import type { WarehouseTopology } from '@/engine/types'
import type { CameraMode } from '@/stores/wmsStore'
import type { DockDoorStateSnapshot } from './yardEnvironment'

interface ShellBox {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly colorHex: number
}

interface AnimatedDockShutter {
  readonly mesh: THREE.Mesh
  readonly closedHeight: number
  readonly topY: number
  currentOpen: number
}

/**
 * V2 Steel-Truss Industrial Warehouse Shell:
 * - Casts & receives crisp PCFSoftShadowMap architectural shadows
 * - Smooth cutaway fading of roof deck & near-side wall
 * - 6 motorized roll-up loading dock shutter doors synced live with docking semi-trucks
 */
export class WarehouseShell {
  public readonly group = new THREE.Group()
  private readonly cutawayMesh: THREE.InstancedMesh
  private readonly cutawayMat: THREE.MeshStandardMaterial
  private readonly westShutters: AnimatedDockShutter[] = []
  private readonly eastShutters: AnimatedDockShutter[] = []
  private readonly disposables: Array<{ dispose(): void }> = []
  private currentOpacity = 0

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'warehouse-shell-v2'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const heightM = topology.clearHeightYMm / 1000

    const staticBoxes: ShellBox[] = []
    const cutawayBoxes: ShellBox[] = []

    const colStep = Math.max(8, lenM / Math.max(6, Math.round(lenM / 10)))

    // Structural perimeter H-columns (Far z=0 permanent, Near z=depthM cutaway)
    for (let x = 0; x <= lenM + 0.01; x += colStep) {
      const clampedX = Math.min(lenM, x)
      staticBoxes.push({
        cx: clampedX,
        cy: heightM / 2,
        cz: 0,
        sx: 0.36,
        sy: heightM,
        sz: 0.36,
        colorHex: 0x2b3648,
      })
      staticBoxes.push({
        cx: clampedX,
        cy: 0.65,
        cz: depthM,
        sx: 0.36,
        sy: 1.3,
        sz: 0.36,
        colorHex: 0x2b3648,
      })
      cutawayBoxes.push({
        cx: clampedX,
        cy: (heightM + 1.3) / 2,
        cz: depthM,
        sx: 0.36,
        sy: heightM - 1.3,
        sz: 0.36,
        colorHex: 0x2b3648,
      })
      cutawayBoxes.push({
        cx: clampedX,
        cy: heightM - 0.35,
        cz: depthM / 2,
        sx: 0.24,
        sy: 0.58,
        sz: depthM,
        colorHex: 0x263142,
      })
    }

    // Far backdrop wall at z=0 with signature international orange architectural trim
    staticBoxes.push({
      cx: lenM / 2,
      cy: 0.8,
      cz: -0.15,
      sx: lenM + 0.4,
      sy: 1.6,
      sz: 0.3,
      colorHex: 0x262e3a,
    })
    staticBoxes.push({
      cx: lenM / 2,
      cy: (heightM + 1.6) / 2,
      cz: -0.15,
      sx: lenM + 0.4,
      sy: heightM - 1.6,
      sz: 0.24,
      colorHex: 0x1b212b,
    })
    staticBoxes.push({
      cx: lenM / 2,
      cy: heightM - 0.18,
      cz: -0.28,
      sx: lenM + 0.5,
      sy: 0.26,
      sz: 0.08,
      colorHex: 0xff4d00,
    })

    // West (Receiving) & East (Shipping) dock end-walls with framed openings
    const doorZPositions = [depthM * 0.24, depthM * 0.5, depthM * 0.76]
    const doorWidthZ = 3.1
    const doorTopY = 3.65

    const boxGeo = new THREE.BoxGeometry(1, 1, 1)
    const shutterMat = new THREE.MeshStandardMaterial({
      color: 0x526075,
      roughness: 0.52,
      metalness: 0.55,
    })

    const buildDockEndWall = (wallX: number, isShipping: boolean): void => {
      // Upper facade wall above dock doors
      staticBoxes.push({
        cx: wallX,
        cy: (heightM + doorTopY) / 2,
        cz: depthM / 2,
        sx: 0.28,
        sy: heightM - doorTopY,
        sz: depthM,
        colorHex: 0x1d232e,
      })

      // Concrete masonry piers between dock openings
      let cursorZ = 0
      for (const dz of doorZPositions) {
        const openStart = dz - doorWidthZ / 2
        const pierW = openStart - cursorZ
        if (pierW > 0.2) {
          staticBoxes.push({
            cx: wallX,
            cy: doorTopY / 2,
            cz: cursorZ + pierW / 2,
            sx: 0.3,
            sy: doorTopY,
            sz: pierW,
            colorHex: 0x252c38,
          })
        }
        // Overhead roll-up shutter box hood
        staticBoxes.push({
          cx: wallX,
          cy: doorTopY + 0.22,
          cz: dz,
          sx: 0.54,
          sy: 0.44,
          sz: doorWidthZ + 0.3,
          colorHex: isShipping ? 0xc2410c : 0x0f766e,
        })
        // Yellow/orange dock frame side jambs
        staticBoxes.push({
          cx: wallX,
          cy: doorTopY / 2,
          cz: dz - doorWidthZ / 2 - 0.08,
          sx: 0.34,
          sy: doorTopY,
          sz: 0.14,
          colorHex: 0xfacc15,
        })
        staticBoxes.push({
          cx: wallX,
          cy: doorTopY / 2,
          cz: dz + doorWidthZ / 2 + 0.08,
          sx: 0.34,
          sy: doorTopY,
          sz: 0.14,
          colorHex: 0xfacc15,
        })

        // Animated motorized roll-up shutter curtain mesh
        const shutterMesh = new THREE.Mesh(boxGeo, shutterMat)
        shutterMesh.position.set(wallX, doorTopY / 2, dz)
        shutterMesh.scale.set(0.12, doorTopY, doorWidthZ)
        shutterMesh.castShadow = true
        shutterMesh.receiveShadow = true
        this.group.add(shutterMesh)

        const shutterRec: AnimatedDockShutter = {
          mesh: shutterMesh,
          closedHeight: doorTopY,
          topY: doorTopY,
          currentOpen: 0,
        }
        if (isShipping) {
          this.eastShutters.push(shutterRec)
        } else {
          this.westShutters.push(shutterRec)
        }

        cursorZ = dz + doorWidthZ / 2
      }

      const endPierW = depthM - cursorZ
      if (endPierW > 0.2) {
        staticBoxes.push({
          cx: wallX,
          cy: doorTopY / 2,
          cz: cursorZ + endPierW / 2,
          sx: 0.3,
          sy: doorTopY,
          sz: endPierW,
          colorHex: 0x252c38,
        })
      }
    }

    buildDockEndWall(-0.15, false)
    buildDockEndWall(lenM + 0.15, true)

    // Near camera-side low curb
    staticBoxes.push({
      cx: lenM / 2,
      cy: 0.3,
      cz: depthM + 0.14,
      sx: lenM + 0.4,
      sy: 0.6,
      sz: 0.24,
      colorHex: 0x262e3a,
    })

    // Cutaway envelope: Near-side wall upper cladding + insulated roof deck + skylights
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: (heightM + 0.6) / 2,
      cz: depthM + 0.15,
      sx: lenM + 0.4,
      sy: heightM - 0.6,
      sz: 0.24,
      colorHex: 0x1a2029,
    })
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: heightM + 0.12,
      cz: depthM / 2,
      sx: lenM + 1.0,
      sy: 0.24,
      sz: depthM + 1.0,
      colorHex: 0x171c24,
    })
    for (let sx = 8; sx < lenM - 6; sx += 12) {
      cutawayBoxes.push({
        cx: sx,
        cy: heightM + 0.26,
        cz: depthM / 2,
        sx: 3.2,
        sy: 0.08,
        sz: depthM - 4,
        colorHex: 0x334155,
      })
    }

    const staticMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.74,
      metalness: 0.36,
    })
    const staticMesh = this.buildInstancedBoxes(
      'warehouse-shell-static',
      boxGeo,
      staticMat,
      staticBoxes,
      true,
    )
    this.group.add(staticMesh)

    this.cutawayMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.7,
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
      false,
    )
    this.cutawayMesh.visible = false
    this.group.add(this.cutawayMesh)

    this.disposables.push(boxGeo, shutterMat, staticMat, this.cutawayMat)
  }

  private buildInstancedBoxes(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    boxes: readonly ShellBox[],
    castShadow: boolean,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, boxes.length)
    mesh.name = name
    mesh.castShadow = castShadow
    mesh.receiveShadow = true
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    for (let i = 0; i < boxes.length; i += 1) {
      const b = boxes[i]!
      dummy.position.set(b.cx, b.cy, b.cz)
      dummy.scale.set(b.sx, b.sy, b.sz)
      dummy.rotation.set(0, 0, 0)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      color.setHex(b.colorHex)
      mesh.setColorAt(i, color)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    return mesh
  }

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

  /**
   * Smoothly raises motorized dock roll-up doors when a semi-truck docks at that bay.
   */
  public updateDockDoors(states: DockDoorStateSnapshot, dtSeconds: number): void {
    const applySide = (shutters: readonly AnimatedDockShutter[], targets: readonly number[]): void => {
      const rate = Math.min(1, dtSeconds * 5)
      for (let i = 0; i < shutters.length; i += 1) {
        const s = shutters[i]!
        const target = Math.max(0, Math.min(1, targets[i] ?? 0))
        s.currentOpen += (target - s.currentOpen) * rate
        const curtainH = Math.max(0.28, s.closedHeight * (1 - s.currentOpen * 0.88))
        s.mesh.scale.y = curtainH
        s.mesh.position.y = s.topY - curtainH / 2
      }
    }
    applySide(this.westShutters, states.westOpenRatios)
    applySide(this.eastShutters, states.eastOpenRatios)
  }

  public dispose(): void {
    for (const item of this.disposables) {
      item.dispose()
    }
    this.disposables.length = 0
  }
}
