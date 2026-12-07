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
  readonly instanceIndex: number
  readonly side: 'west' | 'east'
  readonly bayIndex: number
  readonly wallX: number
  readonly z: number
  readonly widthZ: number
  readonly closedHeight: number
  readonly topY: number
  currentOpen: number
}

/**
 * Modern Prologis / GLP Architectural Steel-Frame Warehouse Shell:
 * - Cold light-slate corrugated steel cladding (#283548), high-level clerestory daylight windows,
 *   precise H-beam structural columns & clean transverse portal roof rafters (#64748B)
 * - Smart 3/4 cutaway cleanly hides near-camera (+Z South & +X East upper) walls and roof deck
 *   with zero cluttered longitudinal LED bars crossing over floor markings
 * - Explicit closed-shell mode (`剖切` OFF) renders a 100% solid opaque exterior
 *   (`transparent: false, depthWrite: true`, zero ghostly X-ray bleed) on all 5 hubs
 * - 6 motorized roll-up loading dock doors batched into a single InstancedMesh (1 DrawCall)
 */
export class WarehouseShell {
  public readonly group = new THREE.Group()
  private readonly cutawayMesh: THREE.InstancedMesh
  private readonly cutawayMat: THREE.MeshStandardMaterial
  private readonly overheadRaftersMesh: THREE.InstancedMesh
  private readonly shutterMesh: THREE.InstancedMesh
  private readonly shutters: AnimatedDockShutter[] = []
  private readonly disposables: Array<{ dispose(): void }> = []
  private readonly scratchDummy = new THREE.Object3D()

  private currentOpacity = 0
  private cutawayOpaqueState = false
  private hideNearEastShutters = true
  private shutterLayoutDirty = true

  public constructor(topology: WarehouseTopology) {
    this.group.name = 'warehouse-shell-architectural'

    const lenM = topology.totalLengthXMm / 1000
    const depthM = topology.totalDepthZMm / 1000
    const heightM = topology.clearHeightYMm / 1000

    const staticBoxes: ShellBox[] = []
    const cutawayBoxes: ShellBox[] = []
    const overheadBoxes: ShellBox[] = []
    const windowBoxes: ShellBox[] = []

    const colStep = Math.max(8, lenM / Math.max(6, Math.round(lenM / 10)))
    const doorZPositions = [depthM * 0.24, depthM * 0.5, depthM * 0.76] as const
    const doorWidthZ = 3.1
    const doorTopY = 3.65

    // -----------------------------------------------------------------------
    // 1. Structural Steel H-Columns & Clean Transverse Portal Rafters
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
        cy: (heightM - 1.0 + 0.7) / 2,
        cz: depthM + 0.18,
        sx: 0.34,
        sy: Math.max(1, heightM - 1.7),
        sz: 0.36,
        colorHex: 0x475569,
      })

      // Clean transverse steel H-beam portal rafters (zero cluttered longitudinal bars in cutaway!)
      overheadBoxes.push({
        cx: clampedX,
        cy: heightM - 0.16,
        cz: depthM / 2,
        sx: 0.22,
        sy: 0.3,
        sz: depthM,
        colorHex: 0x64748b,
      })
      overheadBoxes.push({
        cx: clampedX,
        cy: heightM - 0.54,
        cz: depthM / 2,
        sx: 0.1,
        sy: 0.1,
        sz: depthM - 0.8,
        colorHex: 0x475569,
      })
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
      colorHex: 0xbae6fd,
    })

    // -----------------------------------------------------------------------
    // 3. West (Receiving, far-left permanent) & East (Shipping, near-right smart cutaway) Dock Walls
    // -----------------------------------------------------------------------
    const boxGeo = new THREE.BoxGeometry(1, 1, 1)
    const shutterMat = new THREE.MeshStandardMaterial({
      color: 0x73849c,
      roughness: 0.44,
      metalness: 0.54,
    })

    const buildDockEndWall = (wallX: number, isShipping: boolean): void => {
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
          colorHex: 0xbae6fd,
        })
      } else {
        // Solid East Shipping upper cladding + architectural parapet fascia when closed (zero corner overlap)
        upperTarget.push({
          cx: wallX,
          cy: (heightM - 1.0 + doorTopY) / 2,
          cz: depthM / 2,
          sx: 0.26,
          sy: Math.max(0.8, heightM - 1.0 - doorTopY),
          sz: depthM - 0.04,
          colorHex: 0x2a384c,
        })
        upperTarget.push({
          cx: wallX,
          cy: heightM - 0.43,
          cz: depthM / 2,
          sx: 0.32,
          sy: 1.14,
          sz: depthM + 0.06,
          colorHex: 0x3b495e,
        })
      }

      // Lower concrete piers & dock openings (trimmed cleanly at 1.8m on East in cutaway)
      let cursorZ = 0
      for (let bayIndex = 0; bayIndex < doorZPositions.length; bayIndex += 1) {
        const dz = doorZPositions[bayIndex]!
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

        const headerTarget = isShipping && bayIndex >= 1 ? cutawayBoxes : staticBoxes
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
        const jambH = isShipping && bayIndex >= 1 ? 1.8 : doorTopY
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

        this.shutters.push({
          instanceIndex: this.shutters.length,
          side: isShipping ? 'east' : 'west',
          bayIndex,
          wallX,
          z: dz,
          widthZ: doorWidthZ,
          closedHeight: doorTopY,
          topY: doorTopY,
          currentOpen: 0,
        })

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
        if (isShipping) {
          cutawayBoxes.push({
            cx: wallX,
            cy: (doorTopY + 1.8) / 2,
            cz: cursorZ + endPierW / 2,
            sx: 0.28,
            sy: doorTopY - 1.8,
            sz: endPierW,
            colorHex: 0x334155,
          })
        }
      }
    }

    buildDockEndWall(-0.15, false)
    buildDockEndWall(lenM + 0.15, true)

    // Single InstancedMesh for all 6 animated roll-up dock shutters (1 DrawCall!)
    this.shutterMesh = new THREE.InstancedMesh(boxGeo, shutterMat, this.shutters.length)
    this.shutterMesh.name = 'warehouse-dock-shutters-instanced'
    this.shutterMesh.castShadow = false
    this.shutterMesh.receiveShadow = true
    this.shutterMesh.frustumCulled = false
    this.applyShutterMatrices()
    this.group.add(this.shutterMesh)

    // Near South camera-side low architectural curb (only 0.44m tall — zero obstruction!)
    staticBoxes.push({
      cx: lenM / 2,
      cy: 0.22,
      cz: depthM + 0.14,
      sx: lenM + 0.4,
      sy: 0.44,
      sz: 0.24,
      colorHex: 0x334155,
    })

    // -----------------------------------------------------------------------
    // 4. Solid Architectural Cutaway Envelope (Zero-Overlap South Wall + Roof Deck + Skylights + Coping)
    // -----------------------------------------------------------------------
    const southClerestoryBottomY = heightM - 1.85
    const southClerestoryTopY = heightM - 1.0

    // Concrete dado wainscot (0.44..2.00) + main insulated steel cladding (2.00..southClerestoryBottomY)
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: 1.22,
      cz: depthM + 0.15,
      sx: lenM + 0.44,
      sy: 1.56,
      sz: 0.28,
      colorHex: 0x364559,
    })
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: (southClerestoryBottomY + 2.0) / 2,
      cz: depthM + 0.15,
      sx: lenM + 0.42,
      sy: Math.max(1, southClerestoryBottomY - 2.0),
      sz: 0.26,
      colorHex: 0x2b3a4f,
    })
    // Recessed clerestory glazing accent band (strictly non-overlapping Y range)
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: (southClerestoryBottomY + southClerestoryTopY) / 2,
      cz: depthM + 0.15,
      sx: lenM + 0.38,
      sy: southClerestoryTopY - southClerestoryBottomY,
      sz: 0.2,
      colorHex: 0x5c85b5,
    })
    // Top roof parapet fascia (southClerestoryTopY..heightM+0.14) + brushed-steel roof edge coping
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: (southClerestoryTopY + heightM + 0.14) / 2,
      cz: depthM + 0.15,
      sx: lenM + 0.52,
      sy: heightM + 0.14 - southClerestoryTopY,
      sz: 0.32,
      colorHex: 0x3b4b61,
    })
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: heightM + 0.22,
      cz: depthM + 0.15,
      sx: lenM + 0.68,
      sy: 0.16,
      sz: 0.42,
      colorHex: 0x64748b,
    })
    cutawayBoxes.push({
      cx: lenM + 0.16,
      cy: heightM + 0.22,
      cz: depthM / 2,
      sx: 0.4,
      sy: 0.16,
      sz: depthM - 0.14,
      colorHex: 0x64748b,
    })
    // Insulated standing-seam roof membrane deck (cleanly inset inside parapet coping — zero z-fighting!)
    cutawayBoxes.push({
      cx: lenM / 2,
      cy: heightM + 0.08,
      cz: depthM / 2,
      sx: lenM - 0.04,
      sy: 0.22,
      sz: depthM - 0.04,
      colorHex: 0x253245,
    })
    // Crisp architectural skylight daylight strips cleanly atop roof deck
    for (let sx = 8; sx < lenM - 6; sx += 12) {
      cutawayBoxes.push({
        cx: sx,
        cy: heightM + 0.23,
        cz: depthM / 2,
        sx: 3.0,
        sy: 0.08,
        sz: depthM - 4.4,
        colorHex: 0x7a92b0,
      })
    }

    const staticMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.54,
      metalness: 0.44,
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
      color: 0xbae6fd,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 0.28,
      roughness: 0.18,
      metalness: 0.15,
      transparent: true,
      opacity: 0.58,
    })
    const windowMesh = this.buildInstancedBoxes(
      'warehouse-clerestory-windows',
      boxGeo,
      windowMat,
      windowBoxes,
      false,
    )
    this.group.add(windowMesh)

    // Clean transverse architectural steel rafters (no cluttered longitudinal LED bars)
    const overheadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.65,
    })
    this.overheadRaftersMesh = this.buildInstancedBoxes(
      'warehouse-overhead-trusses',
      boxGeo,
      overheadMat,
      overheadBoxes,
      false,
    )
    this.group.add(this.overheadRaftersMesh)

    this.cutawayMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.56,
      metalness: 0.36,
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
    mesh.computeBoundingSphere()
    return mesh
  }

  private applyShutterMatrices(): void {
    for (let i = 0; i < this.shutters.length; i += 1) {
      const s = this.shutters[i]!
      const hidden = this.hideNearEastShutters && s.side === 'east' && s.bayIndex >= 1
      if (hidden) {
        this.scratchDummy.position.set(0, -100, 0)
        this.scratchDummy.scale.set(0, 0, 0)
      } else {
        const visibleH = Math.max(0.24, s.closedHeight * (1 - s.currentOpen * 0.88))
        this.scratchDummy.position.set(s.wallX, s.topY - visibleH / 2, s.z)
        this.scratchDummy.scale.set(0.12, visibleH, s.widthZ)
      }
      this.scratchDummy.rotation.set(0, 0, 0)
      this.scratchDummy.updateMatrix()
      this.shutterMesh.setMatrixAt(s.instanceIndex, this.scratchDummy.matrix)
    }
    this.shutterMesh.instanceMatrix.needsUpdate = true
    this.shutterLayoutDirty = false
  }

  public updateCutaway(
    cutawayEnabled: boolean,
    _cameraDistanceM: number,
    cameraMode: CameraMode,
    dtSeconds: number,
  ): void {
    // Strictly respect user's explicit cutaway toggle (never force-open small hubs when `剖切` is OFF)
    const shouldHideEnvelope = cutawayEnabled || cameraMode === 'ortho2d'
    const targetOpacity = shouldHideEnvelope ? 0 : 1.0

    const lerpRate = Math.min(1, dtSeconds * 9)
    this.currentOpacity += (targetOpacity - this.currentOpacity) * lerpRate
    if (Math.abs(targetOpacity - this.currentOpacity) < 0.015) {
      this.currentOpacity = targetOpacity
    }

    // Switch cleanly to true opaque depth-writing material when fully closed (eliminates X-ray bleed!)
    const shouldBeOpaque = !shouldHideEnvelope && this.currentOpacity >= 0.98
    if (shouldBeOpaque !== this.cutawayOpaqueState) {
      this.cutawayOpaqueState = shouldBeOpaque
      this.cutawayMat.transparent = !shouldBeOpaque
      this.cutawayMat.depthWrite = shouldBeOpaque
      this.cutawayMat.needsUpdate = true
    }

    this.cutawayMat.opacity = shouldBeOpaque ? 1.0 : this.currentOpacity
    this.cutawayMesh.visible = this.currentOpacity > 0.015

    // Keep architectural transverse rafters visible in 3D cutaway; hide in 2D Ortho or under closed solid roof
    this.overheadRaftersMesh.visible = cameraMode !== 'ortho2d' && !shouldBeOpaque

    if (this.hideNearEastShutters !== shouldHideEnvelope) {
      this.hideNearEastShutters = shouldHideEnvelope
      this.shutterLayoutDirty = true
    }
  }

  public isSolidClosed(): boolean {
    return !this.cutawayMat.transparent && this.cutawayMesh.visible
  }

  public updateDockDoors(snapshot: DockDoorStateSnapshot, dtSeconds: number): void {
    const blend = Math.min(1, dtSeconds * 4.5)
    let dirty = this.shutterLayoutDirty

    for (let i = 0; i < this.shutters.length; i += 1) {
      const s = this.shutters[i]!
      const targets = s.side === 'west' ? snapshot.westOpenRatios : snapshot.eastOpenRatios
      const target = targets[s.bayIndex] ?? 0
      const delta = (target - s.currentOpen) * blend
      if (Math.abs(delta) > 1e-4) {
        s.currentOpen += delta
        dirty = true
      } else if (Math.abs(target - s.currentOpen) > 1e-4) {
        s.currentOpen = target
        dirty = true
      }
    }

    if (dirty) {
      this.applyShutterMatrices()
    }
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose()
    }
    this.disposables.length = 0
  }
}
