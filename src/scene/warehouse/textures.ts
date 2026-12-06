import * as THREE from 'three'
import {
  getAisleClearwayXBounds,
  getRackBankZBounds,
  getRackObstacles,
} from '@/engine/topology'
import type { WarehouseTopology } from '@/engine/types'

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function makeDeterministicRand(seedInit: number): () => number {
  let s = seedInit >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/**
 * High-resolution industrial matte epoxy floor texture aligned 1-to-1 with
 * integer-mm WarehouseTopology:
 *   canvas X -> world X [0, totalLengthXMm]
 *   canvas Y -> world Z [0, totalDepthZMm]
 */
export function createEpoxyFloorTexture(topology: WarehouseTopology): THREE.CanvasTexture {
  const width = 2048
  const height = 1024
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    const sx = width / topology.totalLengthXMm
    const sz = height / topology.totalDepthZMm

    // Matte epoxy industrial concrete base with micro-texture grain
    ctx.fillStyle = '#1A2029'
    ctx.fillRect(0, 0, width, height)

    const rand = makeDeterministicRand(7001)
    for (let i = 0; i < 4200; i += 1) {
      const gx = Math.floor(rand() * width)
      const gy = Math.floor(rand() * height)
      const v = 24 + Math.floor(rand() * 14)
      ctx.fillStyle = `rgba(${v}, ${v + 4}, ${v + 10}, 0.35)`
      ctx.fillRect(gx, gy, 3, 2)
    }

    // Concrete expansion joint grid (every 2000mm)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)'
    ctx.lineWidth = 1
    for (let x = 0; x <= topology.totalLengthXMm; x += 2000) {
      const px = Math.round(x * sx) + 0.5
      ctx.beginPath()
      ctx.moveTo(px, 0)
      ctx.lineTo(px, height)
      ctx.stroke()
    }
    for (let z = 0; z <= topology.totalDepthZMm; z += 2000) {
      const pz = Math.round(z * sz) + 0.5
      ctx.beginPath()
      ctx.moveTo(0, pz)
      ctx.lineTo(width, pz)
      ctx.stroke()
    }

    // Five functional zone washes + yellow/orange industrial safety walkways
    const zoneStyles: Readonly<
      Record<string, { fill: string; border: string; label: string; sub: string }>
    > = {
      receiving: {
        fill: 'rgba(56, 189, 248, 0.065)',
        border: 'rgba(56, 189, 248, 0.42)',
        label: 'RECEIVING',
        sub: 'INBOUND DOCK',
      },
      staging: {
        fill: 'rgba(245, 158, 11, 0.055)',
        border: 'rgba(250, 204, 21, 0.42)',
        label: 'STAGING',
        sub: 'QC & PUTAWAY',
      },
      storage: {
        fill: 'rgba(148, 163, 184, 0.025)',
        border: 'rgba(250, 204, 21, 0.28)',
        label: 'STORAGE',
        sub: 'L1-L4 RACKING',
      },
      packing: {
        fill: 'rgba(0, 229, 153, 0.075)',
        border: 'rgba(0, 229, 153, 0.45)',
        label: 'PACKING',
        sub: 'CHECK & PACK',
      },
      shipping: {
        fill: 'rgba(255, 77, 0, 0.06)',
        border: 'rgba(255, 77, 0, 0.42)',
        label: 'SHIPPING',
        sub: 'OUTBOUND DOCK',
      },
    }

    for (const zone of topology.zones) {
      const style = zoneStyles[zone.zone]
      if (!style) continue
      const x0 = zone.minXMm * sx
      const w = (zone.maxXMm - zone.minXMm) * sx
      ctx.fillStyle = style.fill
      ctx.fillRect(x0, 0, w, height)

      ctx.strokeStyle = style.border
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.moveTo(x0, 14)
      ctx.lineTo(x0, height - 14)
      ctx.stroke()

      if (zone.zone !== 'storage') {
        ctx.save()
        ctx.fillStyle = 'rgba(229, 231, 235, 0.34)'
        ctx.font = '700 22px "JetBrains Mono", Consolas, monospace'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(style.label, x0 + w / 2, height * 0.5 - 12)
        ctx.fillStyle = 'rgba(203, 213, 225, 0.28)'
        ctx.font = '500 12px "JetBrains Mono", Consolas, monospace'
        ctx.fillText(style.sub, x0 + w / 2, height * 0.5 + 14)
        ctx.restore()
      }
    }

    // Safety yellow/black hazard zebra strips at Receiving & Shipping dock thresholds
    const drawZebraStrip = (xPx: number, stripW: number, color: string): void => {
      ctx.save()
      ctx.beginPath()
      ctx.rect(xPx, 16, stripW, height - 32)
      ctx.clip()
      ctx.fillStyle = 'rgba(11, 12, 14, 0.9)'
      ctx.fillRect(xPx, 16, stripW, height - 32)
      ctx.strokeStyle = color
      ctx.lineWidth = 9
      for (let y = -height; y < height * 2; y += 26) {
        ctx.beginPath()
        ctx.moveTo(xPx - 10, y)
        ctx.lineTo(xPx + stripW + 10, y + 26)
        ctx.stroke()
      }
      ctx.restore()
    }
    drawZebraStrip(8, 24, 'rgba(250, 204, 21, 0.85)')
    drawZebraStrip(width - 32, 24, 'rgba(255, 77, 0, 0.85)')

    // Painted green pedestrian safety corridor border along Front & Back cross-aisles
    const storageZone = topology.zones.find((z) => z.zone === 'storage')
    if (storageZone) {
      const stX0 = storageZone.minXMm * sx
      const stX1 = storageZone.maxXMm * sx
      const frontZPx = topology.frontCrossAisleCenterZMm * sz
      const backZPx = topology.backCrossAisleCenterZMm * sz

      // Safety yellow cross-aisle edge lines
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.42)'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.moveTo(stX0, frontZPx - 28)
      ctx.lineTo(stX1, frontZPx - 28)
      ctx.moveTo(stX0, frontZPx + 28)
      ctx.lineTo(stX1, frontZPx + 28)
      ctx.moveTo(stX0, backZPx - 28)
      ctx.lineTo(stX1, backZPx - 28)
      ctx.moveTo(stX0, backZPx + 28)
      ctx.lineTo(stX1, backZPx + 28)
      ctx.stroke()

      // Dashed AGV guide centerline
      ctx.strokeStyle = 'rgba(0, 229, 153, 0.35)'
      ctx.lineWidth = 2
      ctx.setLineDash([16, 12])
      ctx.beginPath()
      ctx.moveTo(topology.stagingDepotMm.xMm * sx, frontZPx)
      ctx.lineTo(topology.packingDepotMm.xMm * sx, frontZPx)
      ctx.moveTo(stX0 + 14, backZPx)
      ctx.lineTo(stX1 - 14, backZPx)
      ctx.stroke()
      ctx.setLineDash([])
    }

    // Rack footprint pads & aisle centerline markers + stenciled aisle labels (A01..A08)
    const rackBank = getRackBankZBounds(topology)
    const obstacles = getRackObstacles(topology)
    ctx.fillStyle = 'rgba(11, 12, 14, 0.62)'
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.25)'
    ctx.lineWidth = 1.8
    for (const rack of obstacles) {
      const rx = rack.minXMm * sx
      const rw = (rack.maxXMm - rack.minXMm) * sx
      const rz = rack.minZMm * sz
      const rh = (rack.maxZMm - rack.minZMm) * sz
      ctx.fillRect(rx, rz, rw, rh)
      ctx.strokeRect(rx, rz, rw, rh)
    }

    ctx.font = '700 16px "JetBrains Mono", Consolas, monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let aisle = 1; aisle <= topology.aisleCount; aisle += 1) {
      const cw = getAisleClearwayXBounds(topology, aisle)
      const cx = cw.centerXMm * sx
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
      ctx.lineWidth = 1.5
      ctx.setLineDash([10, 10])
      ctx.beginPath()
      ctx.moveTo(cx, rackBank.minZMm * sz)
      ctx.lineTo(cx, rackBank.maxZMm * sz)
      ctx.stroke()
      ctx.setLineDash([])

      const label = `A${String(aisle).padStart(2, '0')}`
      ctx.fillStyle = 'rgba(250, 204, 21, 0.65)'
      ctx.fillText(label, cx, topology.frontCrossAisleCenterZMm * sz - 18)
      ctx.fillText(label, cx, topology.backCrossAisleCenterZMm * sz + 18)
    }

    // Packing & Staging depot floor reticles
    const drawDepotPad = (xMm: number, zMm: number, color: string, tag: string): void => {
      const px = xMm * sx
      const pz = zMm * sz
      ctx.strokeStyle = color
      ctx.lineWidth = 3
      ctx.strokeRect(px - 30, pz - 30, 60, 60)
      ctx.fillStyle = color
      ctx.font = '700 11px "JetBrains Mono", Consolas, monospace'
      ctx.textAlign = 'center'
      ctx.fillText(tag, px, pz + 46)
    }
    drawDepotPad(
      topology.stagingDepotMm.xMm,
      topology.stagingDepotMm.zMm,
      'rgba(250, 204, 21, 0.85)',
      'IN-DEPOT',
    )
    drawDepotPad(
      topology.packingDepotMm.xMm,
      topology.packingDepotMm.zMm,
      'rgba(0, 229, 153, 0.92)',
      'PACK-I/O',
    )
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  texture.needsUpdate = true
  return texture
}

/**
 * Dark matte port-yard asphalt apron texture with parking stalls and yard lanes.
 */
export function createAsphaltYardTexture(): THREE.CanvasTexture {
  const size = 1024
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    ctx.fillStyle = '#14181F'
    ctx.fillRect(0, 0, size, size)

    const rand = makeDeterministicRand(1337)
    for (let i = 0; i < 9000; i += 1) {
      const x = Math.floor(rand() * size)
      const y = Math.floor(rand() * size)
      const v = 18 + Math.floor(rand() * 22)
      ctx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 5})`
      ctx.fillRect(x, y, 2, 2)
    }

    // Painted yard perimeter safety lane
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.34)'
    ctx.lineWidth = 4
    ctx.strokeRect(22, 22, size - 44, size - 44)

    // Dock court reversing guide lanes on West and East aprons
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)'
    ctx.lineWidth = 3
    for (let i = 0; i < 6; i += 1) {
      const y = 210 + i * 102
      ctx.strokeRect(52, y, 150, 58)
      ctx.strokeRect(size - 202, y, 150, 58)
    }

    // Internal circulation dashed lane
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)'
    ctx.lineWidth = 2.5
    ctx.setLineDash([28, 22])
    ctx.beginPath()
    ctx.moveTo(0, size * 0.12)
    ctx.lineTo(size, size * 0.12)
    ctx.moveTo(0, size * 0.88)
    ctx.lineTo(size, size * 0.88)
    ctx.stroke()
    ctx.setLineDash([])
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

/**
 * Dual-lane urban arterial asphalt road texture with crosswalks, curbs, and double-yellow center divider.
 */
export function createArterialRoadTexture(): THREE.CanvasTexture {
  const width = 1024
  const height = 256
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    // Concrete sidewalks along top & bottom edges
    ctx.fillStyle = '#252B36'
    ctx.fillRect(0, 0, width, height)

    // Asphalt roadbed
    ctx.fillStyle = '#12151C'
    ctx.fillRect(0, 26, width, height - 52)

    const rand = makeDeterministicRand(9021)
    for (let i = 0; i < 4500; i += 1) {
      const x = Math.floor(rand() * width)
      const y = 26 + Math.floor(rand() * (height - 52))
      const v = 16 + Math.floor(rand() * 20)
      ctx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 4})`
      ctx.fillRect(x, y, 2, 2)
    }

    // Crisp white road shoulder lines
    ctx.fillStyle = 'rgba(229, 231, 235, 0.65)'
    ctx.fillRect(0, 32, width, 4)
    ctx.fillRect(0, height - 36, width, 4)

    // Double yellow/amber center median
    ctx.fillStyle = 'rgba(245, 158, 11, 0.88)'
    ctx.fillRect(0, height / 2 - 5, width, 3.5)
    ctx.fillRect(0, height / 2 + 2, width, 3.5)

    // Dashed inner lane dividers
    ctx.fillStyle = 'rgba(229, 231, 235, 0.45)'
    for (let x = 20; x < width; x += 92) {
      ctx.fillRect(x, 76, 44, 3)
      ctx.fillRect(x, height - 79, 44, 3)
    }

    // Crisp pedestrian zebra crosswalk stripes
    ctx.fillStyle = 'rgba(229, 231, 235, 0.72)'
    for (let y = 38; y < height - 42; y += 18) {
      ctx.fillRect(width * 0.46, y, 52, 10)
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.repeat.set(3, 1)
  texture.anisotropy = 8
  texture.needsUpdate = true
  return texture
}

export interface CityFacadeTexturePair {
  readonly map: THREE.CanvasTexture
  readonly emissiveMap: THREE.CanvasTexture
}

/**
 * Generates high-resolution illuminated urban skyscraper glass curtain-wall textures
 * (diffuse + matching glowing window emissiveMap) so background Tokyo Bay buildings look crisp & alive.
 */
export function createCityBuildingFacadeTextures(seedOffset: number): CityFacadeTexturePair {
  const width = 512
  const height = 512
  const mapCanvas = createCanvas(width, height)
  const emCanvas = createCanvas(width, height)
  const mCtx = mapCanvas.getContext('2d')
  const eCtx = emCanvas.getContext('2d')

  if (mCtx && eCtx) {
    mCtx.fillStyle = '#141923'
    mCtx.fillRect(0, 0, width, height)
    eCtx.fillStyle = '#000000'
    eCtx.fillRect(0, 0, width, height)

    const rand = makeDeterministicRand(4200 + seedOffset * 911)
    const cols = 12
    const rows = 20
    const padX = 8
    const padY = 8
    const cellW = width / cols
    const cellH = height / rows

    for (let r = 0; r < rows; r += 1) {
      // Floor concrete spandrel band
      mCtx.fillStyle = '#1E2533'
      mCtx.fillRect(0, r * cellH, width, 4)

      const floorLitChance = 0.24 + rand() * 0.35
      for (let c = 0; c < cols; c += 1) {
        const wx = c * cellW + padX * 0.5
        const wy = r * cellH + padY * 0.7
        const ww = cellW - padX
        const wh = cellH - padY * 1.1

        const roll = rand()
        if (roll < floorLitChance) {
          const isWarm = rand() < 0.62
          const paneColor = isWarm
            ? rand() < 0.5
              ? '#FDE68A'
              : '#FDBA74'
            : '#BAE6FD'
          mCtx.fillStyle = paneColor
          mCtx.fillRect(wx, wy, ww, wh)

          eCtx.fillStyle = paneColor
          eCtx.fillRect(wx + 1, wy + 1, ww - 2, wh - 2)
        } else {
          // Dark reflective glass curtain pane
          mCtx.fillStyle = '#0E1522'
          mCtx.fillRect(wx, wy, ww, wh)
          mCtx.fillStyle = 'rgba(148, 163, 184, 0.14)'
          mCtx.fillRect(wx, wy, ww, 3)
        }
      }
    }
  }

  const map = new THREE.CanvasTexture(mapCanvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  map.wrapT = THREE.RepeatWrapping
  map.anisotropy = 4

  const emissiveMap = new THREE.CanvasTexture(emCanvas)
  emissiveMap.colorSpace = THREE.SRGBColorSpace
  emissiveMap.wrapS = THREE.RepeatWrapping
  emissiveMap.wrapT = THREE.RepeatWrapping
  emissiveMap.anisotropy = 4

  return { map, emissiveMap }
}

/**
 * Rich corrugated cardboard + translucent stretch-wrap + shipping barcode label carton texture.
 */
export function createCartonTexture(): THREE.CanvasTexture {
  const size = 256
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    // Warm natural corrugated kraft base (tints gracefully with instanceColor)
    ctx.fillStyle = '#D9C2A3'
    ctx.fillRect(0, 0, size, size)

    // Subtle cardboard corrugation lines
    ctx.strokeStyle = 'rgba(92, 64, 38, 0.14)'
    ctx.lineWidth = 1.5
    for (let y = 4; y < size; y += 6) {
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(size, y)
      ctx.stroke()
    }

    // Multi-box stack dividers (visually implies 4 stacked cartons per pallet!)
    ctx.strokeStyle = 'rgba(30, 22, 16, 0.45)'
    ctx.lineWidth = 4
    ctx.strokeRect(3, 3, size - 6, size - 6)
    ctx.beginPath()
    ctx.moveTo(0, size / 2)
    ctx.lineTo(size, size / 2)
    ctx.moveTo(size / 2, 0)
    ctx.lineTo(size / 2, size)
    ctx.stroke()

    // Packaging tape strips along box tops
    ctx.fillStyle = 'rgba(255, 248, 232, 0.34)'
    ctx.fillRect(0, 14, size, 12)
    ctx.fillRect(0, size / 2 + 12, size, 12)

    // Translucent pallet stretch-wrap diagonal sheen highlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)'
    ctx.beginPath()
    ctx.moveTo(0, 56)
    ctx.lineTo(size, 24)
    ctx.lineTo(size, 64)
    ctx.lineTo(0, 96)
    ctx.closePath()
    ctx.fill()

    // Crisp white thermal WMS shipping labels with barcode lines
    const drawLabel = (lx: number, ly: number): void => {
      ctx.fillStyle = '#F8FAFC'
      ctx.fillRect(lx, ly, 46, 28)
      ctx.fillStyle = '#0F172A'
      for (let x = lx + 4; x < lx + 42; x += 4) {
        ctx.fillRect(x, ly + 8, x % 8 === 0 ? 2.5 : 1.5, 15)
      }
    }
    drawLabel(18, 36)
    drawLabel(size / 2 + 18, size / 2 + 34)
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

/**
 * Industrial slatted wooden / composite pallet texture.
 */
export function createWoodPalletTexture(): THREE.CanvasTexture {
  const size = 128
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    ctx.fillStyle = '#3B2C1E'
    ctx.fillRect(0, 0, size, size)

    ctx.fillStyle = '#8B6B4A'
    for (let y = 4; y < size; y += 20) {
      ctx.fillRect(2, y, size - 4, 15)
      ctx.fillStyle = '#755739'
      ctx.fillRect(2, y + 12, size - 4, 3)
      ctx.fillStyle = '#8B6B4A'
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

/**
 * Dark Tokyo Bay harbor water texture with subtle moonlight/city reflection bands.
 */
export function createHarborWaterTexture(): THREE.CanvasTexture {
  const size = 512
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, size)
    grad.addColorStop(0, '#070D17')
    grad.addColorStop(0.5, '#0D192B')
    grad.addColorStop(1, '#060B14')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, size, size)

    for (let y = 6; y < size; y += 10) {
      ctx.fillStyle = y % 20 === 0 ? 'rgba(56, 189, 248, 0.065)' : 'rgba(253, 230, 138, 0.03)'
      ctx.fillRect(0, y, size, 2)
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(14, 14)
  texture.needsUpdate = true
  return texture
}
