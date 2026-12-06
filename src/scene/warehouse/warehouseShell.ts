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
 * Modern Prologis / GLP Architectural Steel-Frame Warehouse Shell:
 * - Cold light-slate corrugated steel cladding (#283548), high-level clerestory daylight windows,
 *   precise H-beam structural columns & open-web roof trusses (#64748B)
 * - Ceiling-hung cool-white industrial high-bay LED linear light strips
 * - Smart 3/4 cutaway gracefully hides near-camera (+Z front & +X East upper) walls and roof deck
 *   while preserving full architectural steel depth along far walls & overhead rafters
 * - 6 motorized roll-up loading dock doors synced live with docked semi-trucks
 */
export class WarehouseShell {
  public readonly group = new THREE.Group()
  private readonly cutawayMesh: THREE.InstancedMesh
  private readonly cutawayMat: THREE.MeshStandardMaterial
  private readonly overheadTrussGroup = new THREE.Group()
  private readonly westShutters: AnimatedDockShutter[] = []
  private readonly eastShutters: AnimatedDockShutter[] = []
  private readonly disposables: Array<{ dispose(): void }> = []
  private currentOpacity = 0

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'warehouse-shell-architectural'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const heightM = topology.clearHeightYMm / 1000

    const staticBoxes: ShellBox[] = []
    const cutawayBoxes: ShellBox[] = []
    const overheadBoxes: ShellBox[] = []
    const ledStripBoxes: ShellBox[] = []
    const windowBoxes: ShellBox[] = []

    const colStep = Math.max(8, lenM / Math.max(6, Math.round(lenM / 10)))
    const doorZPositions = [depthM * 0.24, depthM * 0.5, depthM * 0.76]
    const doorWidthZ = 3.1
    const doorTopY = 3.65

    // -----------------------------------------------------------------------
    // 1. Structural Steel H-Columns, Overhead Rafters & High-Bay LED Light Strips
    // -----------------------------------------------------------------------
    for (let x = 0; x <= lenM + 0.01; x += colStep) {
      const clampedX = Math.min(lenM, x)
      // Far North (z=0) full-height structural H-columns
      staticBoxes.push({
        cx: clampedX,
        cy: heightM / 2,
        cz: 0.02,
        sx: 0.34,
        sy: heightM,
        sz: 0.34,
        colorHex: 0x475569,
      })
      // Near South (z=depthM) low structural pedestals (permanent anchor) + upper cutaway columns
      staticBoxes.push({
        cx: clampedX,
        cy: 0.35,
        cz: depthM,
        sx: 0.34,
        sy: 0.7,
        sz: 0.34,
        colorHex: 0x475569,
      })
      cutawayBoxes.push({
        cx: clampedX,
        cy: (heightM + 0.7) / 2,
        cz: depthM,
        sx: 0.34,
        sy: heightM - 0.7,
        sz: 0.34,
        colorHex: 0x475569,
      })

      // Overhead steel H-beam rafters & slender open-web truss bottom chords (hidden in 2D Ortho only)
      overheadBoxes.push({
        cx: clampedX,
        cy: heightM - 0.16,
        cz: depthM / 2,
        sx: 0.22,
        sy: 0.32,
        sz: depthM,
        colorHex: 0x64748b,
      })
      overheadBoxes.push({
        cx: clampedX,
        cy: heightM - 0.62,
        cz: depthM / 2,
        sx: 0.12,
        sy: 0.12,
        sz: depthM - 0.6,
        colorHex: 0x475569,
      })
    }

    // Longitudinal roof steel purlin rails & ceiling-hung cool-white industrial LED linear light bars
    const purlinZs = [depthM * 0.22, depthM * 0.5, depthM * 0.78]
    for (const pz of purlinZs) {
      overheadBoxes.push({
        cx: lenM / 2,
        cy: heightM - 0.36,
        cz: pz,
        sx: lenM,
        sy: 0.14,
        sz: 0.16,
        colorHex: 0x64748b,
      })
      // High-bay industrial LED linear luminaires suspended beneath purlins
      for (let lx = 6; lx <= lenM - 6; lx += 8.5) {
        overheadBoxes.push({
          cx: lx,
          cy: heightM - 0.66,
          cz: pz,
          sx: 3.4,
          sy: 0.1,
          sz: 0.32,
          colorHex: 0x334155,
        })
        ledStripBoxes.push({
          cx: lx,
          cy: heightM - 0.72,
          cz: pz,
          sx: 3.2,
          sy: 0.05,
          sz: 0.22,
          colorHex: 0xf8fafc,
        })
      }
    }

    // -----------------------------------------------------------------------
    // 2. Far North Backdrop Wall (z=0): Clean Cold-Gray Steel + Clerestory Daylight Ribbon
    // -----------------------------------------------------------------------
    const clerestoryBottomY = heightM - 2.3
    const clerestoryTopY = heightM - 0.85

    // Concrete dado wainscot lower band
    staticBoxes.push({
      cx: lenM / 2,
      cy: 1.0,
      cz: -0.15,
      sx: lenM + 0.4,
      sy: 2.0,
      sz: 0.3,
      colorHex: 0x334155,
    })
    // Main cold-gray insulated steel cladding up to clerestory ribbon
    staticBoxes.push({
      cx: lenM / 2,
      cy: (clerestoryBottomY + 2.0) / 2,
      cz: -0.15,
      sx: lenM + 0.4,
      sy: Math.max(1, clerestoryBottomY - 2.0),
      sz: 0.24,
      colorHex: 0x283548,
    })
    // Top roof fascia parapet above clerestory windows
    staticBoxes.push({
      cx: lenM / 2,
      cy: (heightM + clerestoryTopY) / 2,
      cz: -0.15,
      sx: lenM + 0.44,
      sy: Math.max(0.4, heightM - clerestoryTopY),
      sz: 0.28,
      colorHex: 0x334155,
    })
    // Subtle architectural brushed-steel roof coping line
    staticBoxes.push({
      cx: lenM / 2,
      cy: heightM + 0.06,
      cz: -0.18,
      sx: lenM + 0.56,
      sy: 0.16,
      sz: 0.36,
      colorHex: 0x64748b,
    })
    // High-level frosted clerestory daylight ribbon window along North wall
    windowBoxes.push({
      cx: lenM / 2,
      cy: (clerestoryBottomY + clerestoryTopY) / 2,
      cz: -0.14,
      sx: lenM - 0.8,
      sy: clerestoryTopY - clerestoryBottomY,
      sz: 0.12,
      colorHex: 0x93c5fd,
    })

    // -----------------------------------------------------------------------
    // 3. West (Receiving, far-left permanent) & East (Shipping, near-right smart cutaway) Dock Walls
    // -----------------------------------------------------------------------
    const boxGeo = new THREE.BoxGeometry(1, 1, 1)
    const shutterMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.48,
      metalness: 0.52,
    })

    const buildDockEndWall = (wallX: number, isShipping: boolean): void => {
      // Upper cladding above dock doors: permanent on far West wall, cutaway on near-camera East wall!
      const upperTarget = isShipping ? cutawayBoxes : staticBoxes
      if (!isShipping) {
        upperTarget.push({
          cx: wallX,
          cy: (clerestoryBottomY + doorTopY) / 2,
          cz: depthM / 2,
          sx: 0.26,
          sy: Math.max(1, clerestoryBottomY - doorTopY),
          sz: depthM,
          colorHex: 0x283548,
        })
        upperTarget.push({
          cx: wallX,
          cy: (heightM + clerestoryTopY) / 2,
          cz: depthM / 2,
          sx: 0.28,
          sy: Math.max(0.4, heightM - clerestoryTopY),
          sz: depthM,
          colorHex: 0x334155,
        })
        windowBoxes.push({
          cx: wallX,
          cy: (clerestoryBottomY + clerestoryTopY) / 2,
          cz: depthM / 2,
          sx: 0.12,
          sy: clerestoryTopY - clerestoryBottomY,
          sz: depthM - 1.2,
          colorHex: 0x93c5fd,
        })
      } else {
        upperTarget.push({
          cx: wallX,
          cy: (heightM + doorTopY) / 2,
          cz: depthM / 2,
          sx: 0.26,
          sy: heightM - doorTopY,
          sz: depthM,
          colorHex: 0x283548,
        })
      }

      // Lower concrete piers & dock openings (trimmed cleanly at doorTopY on East so 3/4 view stays open!)
      let cursorZ = 0
      for (const dz of doorZPositions) {
        const openStart = dz - doorWidthZ / 2
        const pierW = openStart - cursorZ
        if (pierW > 0.2) {
          staticBoxes.push({
            cx: wallX,
            cy: (isShipping ? 1.8 : doorTopY) / 2,
            cz: cursorZ + pierW / 2,
            sx: 0.28,
            sy: isShipping ? 1.8 : doorTopY,
            sz: pierW,
            colorHex: 0x334155,
          })
          if (isShipping) {
            cutawayBoxes.push({
              cx: wallX,
              cy: (doorTopY + 1.8) / 2,
              cz: cursorZ + pierW / 2,
              sx: 0.28,
              sy: doorTopY - 1.8,
              sz: pierW,
              colorHex: 0x334155,
            })
          }
        }

        // Dock door header beam (cutaway on near East wall except bay 0 where truck is docked)
        const headerTarget = isShipping && dz > depthM * 0.35 ? cutawayBoxes : staticBoxes
        headerTarget.push({
          cx: wallX,
          cy: doorTopY + 0.18,
          cz: dz,
          sx: 0.46,
          sy: 0.36,
          sz: doorWidthZ + 0.28,
          colorHex: isShipping ? 0x475569 : 0x334155,
        })

        // Clean safety-yellow door frame jambs
        const jambH = isShipping && dz > depthM * 0.35 ? 1.8 : doorTopY
        staticBoxes.push({
          cx: wallX,
          cy: jambH / 2,
          cz: dz - doorWidthZ / 2 - 0.08,
          sx: 0.32,
          sy: jambH,
          sz: 0.12,
          colorHex: 0xeab308,
        })
        staticBoxes.push({
          cx: wallX,
          cy: jambH / 2,
          cz: dz + doorWidthZ / 2 + 0.08,
          sx: 0.32,
          sy: jambH,
          sz: 0.12,
          colorHex: 0xeab308,
        })

        // Animated motorized roll-up shutter curtain (keep East near bays subtle low height when cutaway)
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
          cy: (isShipping ? 1.8 : doorTopY) / 2,
          cz: cursorZ + endPierW / 2,
          sx: 0.28,
          sy: isShipping ? 1.8 : doorTopY,
          sz: endPierW,
          colorHex: 0x334155,
        })
      }
    }

    buildDockEndWall(-0.15, false)
    buildDockEndWall(lenM + 0.15, true)

    // Near South camera-side low architectural curb (only 0.45m tall — zero obstruction!)
    staticBoxes.push({
      cx: lenM / 2,
      cy: 0.22,
      cz: depthM + 0.14,
      sx: lenM + 0.4,
      sy: 0.44,
      sz: 0.24,
      colorHex: 0x334155,
    })

    // Cutaway envelope: Near South wall upper cladding + insulated roof deck + skylight strips
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: (heightM + 0.44) / 2,
      cz: depthM + 0.15,
      sx: lenM + 0.4,
      sy: heightM - 0.44,
      sz: 0.24,
      colorHex: 0x283548,
    })
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: heightM + 0.1,
      cz: depthM / 2,
      sx: lenM + 0.8,
      sy: 0.22,
      sz: depthM + 0.8,
      colorHex: 0x1e293b,
    })
    for (let sx = 8; sx < lenM - 6; sx += 12) {
      cutawayBoxes.push({
        cx: sx,
        cy: heightM + 0.23,
        cz: depthM / 2,
        sx: 3.0,
        sy: 0.06,
        sz: depthM - 4,
        colorHex: 0x64748b,
      })
    }

    const staticMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.58,
      metalness: 0.42,
    })
    const staticMesh = this.buildInstancedBoxes(
      'warehouse-shell-static',
      boxGeo,
      staticMat,
      staticBoxes,
      true,
    )
    this.group.add(staticMesh)

    // Frosted clerestory daylight ribbon windows (subtle cool skylight glow)
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0x93c5fd,
      emissive: new THREE.Color(0x60a5fa),
      emissiveIntensity: 0.32,
      roughness: 0.2,
      metalness: 0.1,
      transparent: true,
      opacity: 0.62,
    })
    const windowMesh = this.buildInstancedBoxes(
      'warehouse-clerestory-windows',
      boxGeo,
      windowMat,
      windowBoxes,
      false,
    )
    this.group.add(windowMesh)

    // Overhead structural steel rafters + high-bay LED linear light bars
    const overheadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.46,
      metalness: 0.64,
    })
    const overheadMesh = this.buildInstancedBoxes(
      'warehouse-overhead-trusses',
      boxGeo,
      overheadMat,
      overheadBoxes,
      false,
    )
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc })
    const ledMesh = this.buildInstancedBoxes(
      'warehouse-highbay-leds',
      boxGeo,
      ledMat,
      ledStripBoxes,
      false,
    )
    this.overheadTrussGroup.add(overheadMesh, ledMesh)
    this.group.add(this.overheadTrussGroup)

    this.cutawayMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.34,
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

    this.disposables.push(
      boxGeo,
      shutterMat,
      staticMat,
      windowMat,
      overheadMat,
      ledMat,
      this.cutawayMat,
    )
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
    const shouldHideEnvelope = cutawayEnabled || cameraMode === 'ortho2d' || autoCutawayByZoom
    const targetOpacity = shouldHideEnvelope ? 0 : 0.92

    // Keep architectural roof trusses & LED light bars visible in 3D perspective; hide cleanly in 2D Ortho top-down
    this.overheadTrussGroup.visible = cameraMode !== 'ortho2d'

    // Hide East bay 1 & 2 shutters when cutaway is active so front-right 3/4 view into Shipping/Packing is spotless
    for (let i = 1; i < this.eastShutters.length; i += 1) {
      const s = this.eastShutters[i]
      if (s) {
        s.mesh.visible = !shouldHideEnvelope
      }
    }

    const lerpRate = Math.min(1, dtSeconds * 8)
    this.currentOpacity += (targetOpacity - this.currentOpacity) * lerpRate
    if (Math.abs(targetOpacity - this.currentOpacity) < 0.01) {
      this.currentOpacity = targetOpacity
    }

    this.cutawayMat.opacity = this.currentOpacity
    this.cutawayMesh.visible = this.currentOpacity > 0.015
  }

  public updateDockDoors(snapshot: DockDoorStateSnapshot, dtSeconds: number): void {
    const updateSide = (
      shutters: readonly AnimatedDockShutter[],
      targets: readonly [number, number, number],
    ): void => {
      for (let i = 0; i < shutters.length; i += 1) {
        const s = shutters[i]
        const target = targets[i] ?? 0
        if (!s) continue
        s.currentOpen += (target - s.currentOpen) * Math.min(1, dtSeconds * 4.5)
        const visibleH = Math.max(0.24, s.closedHeight * (1 - s.currentOpen * 0.88))
        s.mesh.scale.y = visibleH
        s.mesh.position.y = s.topY - visibleH / 2
      }
    }
    updateSide(this.westShutters, snapshot.westOpenRatios)
    updateSide(this.eastShutters, snapshot.eastOpenRatios)
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose()
    }
    this.disposables.length = 0
  }
}
