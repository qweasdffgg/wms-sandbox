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
 * Architectural Prologis/GLP light-charcoal epoxy floor texture (#263140)
 * aligned 1-to-1 with integer-mm WarehouseTopology:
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

    // Medium-bright clean industrial light-charcoal epoxy concrete (#2E3C4F)
    ctx.fillStyle = '#2E3C4F'
    ctx.fillRect(0, 0, width, height)

    const rand = makeDeterministicRand(7001)
    for (let i = 0; i < 4800; i += 1) {
      const gx = Math.floor(rand() * width)
      const gy = Math.floor(rand() * height)
      const v = 38 + Math.floor(rand() * 16)
      ctx.fillStyle = `rgba(${v + 4}, ${v + 12}, ${v + 24}, 0.26)`
      ctx.fillRect(gx, gy, 3, 2)
    }

    // Crisp sealed concrete expansion joint grid (every 2000mm)
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.075)'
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

    // Five clean architectural functional zones (restrained slate/ice/emerald/amber accents)
    const zoneStyles: Readonly<
      Record<string, { fill: string; border: string; label: string; sub: string }>
    > = {
      receiving: {
        fill: 'rgba(56, 189, 248, 0.07)',
        border: 'rgba(148, 163, 184, 0.42)',
        label: 'RECEIVING',
        sub: 'INBOUND DOCK',
      },
      staging: {
        fill: 'rgba(245, 158, 11, 0.045)',
        border: 'rgba(234, 179, 8, 0.48)',
        label: 'STAGING',
        sub: 'QC & PUTAWAY',
      },
      storage: {
        fill: 'rgba(15, 23, 42, 0.14)',
        border: 'rgba(234, 179, 8, 0.42)',
        label: 'STORAGE',
        sub: 'HIGH-BAY RACKING',
      },
      packing: {
        fill: 'rgba(16, 185, 129, 0.065)',
        border: 'rgba(16, 185, 129, 0.45)',
        label: 'PACKING',
        sub: 'CHECK & PACK',
      },
      shipping: {
        fill: 'rgba(217, 107, 39, 0.06)',
        border: 'rgba(245, 158, 11, 0.44)',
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
        const cx = x0 + w / 2
        ctx.save()
        ctx.fillStyle = 'rgba(241, 245, 249, 0.48)'
        ctx.font = '700 22px "Inter", "Segoe UI", sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(style.label, cx, height * 0.5 - 12)
        ctx.fillStyle = 'rgba(148, 163, 184, 0.42)'
        ctx.font = '600 11px "JetBrains Mono", Consolas, monospace'
        ctx.fillText(style.sub, cx, height * 0.5 + 14)
        ctx.restore()
      }
    }

    // Crisp yellow/white safety cross-aisle lanes (front & back transport corridors)
    const rackBank = getRackBankZBounds(topology)
    const storageZone = topology.zones.find((z) => z.zone === 'storage')
    if (storageZone) {
      const xStart = storageZone.minXMm * sx
      const xEnd = storageZone.maxXMm * sx
      const frontY = topology.frontCrossAisleCenterZMm * sz
      const backY = topology.backCrossAisleCenterZMm * sz

      // Main yellow safety perimeter boundary lines around rack block
      ctx.strokeStyle = 'rgba(234, 179, 8, 0.65)'
      ctx.lineWidth = 3
      const rackTopY = rackBank.minZMm * sz - 10
      const rackBotY = rackBank.maxZMm * sz + 10
      ctx.beginPath()
      ctx.moveTo(xStart, rackTopY)
      ctx.lineTo(xEnd, rackTopY)
      ctx.moveTo(xStart, rackBotY)
      ctx.lineTo(xEnd, rackBotY)
      ctx.stroke()

      // Clean white dashed forklift centerline along both cross-aisles
      ctx.save()
      ctx.strokeStyle = 'rgba(241, 245, 249, 0.36)'
      ctx.lineWidth = 2
      ctx.setLineDash([14, 10])
      ctx.beginPath()
      ctx.moveTo(xStart, frontY)
      ctx.lineTo(xEnd, frontY)
      ctx.moveTo(xStart, backY)
      ctx.lineTo(xEnd, backY)
      ctx.stroke()
      ctx.restore()

      // Pedestrian zebra safety crosswalks at Staging & Packing aisle entrances
      ctx.fillStyle = 'rgba(241, 245, 249, 0.28)'
      for (const cwX of [xStart - 22, xEnd + 8]) {
        for (let wy = frontY - 22; wy <= frontY + 18; wy += 9) {
          ctx.fillRect(cwX, wy, 14, 4)
        }
        for (let wy = backY - 22; wy <= backY + 18; wy += 9) {
          ctx.fillRect(cwX, wy, 14, 4)
        }
      }
    }

    // Subtle darker floor anchor footprints under rack banks
    const rackObstacles = getRackObstacles(topology)
    for (const obs of rackObstacles) {
      const rx = obs.minXMm * sx
      const ry = obs.minZMm * sz
      const rw = (obs.maxXMm - obs.minXMm) * sx
      const rh = (obs.maxZMm - obs.minZMm) * sz
      ctx.fillStyle = 'rgba(15, 23, 42, 0.36)'
      ctx.fillRect(rx, ry, rw, rh)
      ctx.strokeStyle = 'rgba(234, 179, 8, 0.34)'
      ctx.lineWidth = 1.5
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1)
    }

    // Sharp aisle centerlines & high-legibility A01..A08 stencils
    for (let aisle = 1; aisle <= topology.aisleCount; aisle += 1) {
      const bounds = getAisleClearwayXBounds(topology, aisle)
      const cx = ((bounds.minXMm + bounds.maxXMm) * 0.5) * sx
      const yTop = rackBank.minZMm * sz
      const yBot = rackBank.maxZMm * sz

      ctx.save()
      ctx.strokeStyle = 'rgba(241, 245, 249, 0.16)'
      ctx.lineWidth = 1.5
      ctx.setLineDash([8, 10])
      ctx.beginPath()
      ctx.moveTo(cx, yTop + 6)
      ctx.lineTo(cx, yBot - 6)
      ctx.stroke()
      ctx.restore()

      const tag = `A${String(aisle).padStart(2, '0')}`
      ctx.fillStyle = 'rgba(248, 250, 252, 0.68)'
      ctx.font = '700 14px "JetBrains Mono", Consolas, monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(tag, cx, yBot + 24)
      ctx.fillText(tag, cx, yTop - 22)
    }

    // Crisp safety chevron dock edge warnings along West Receiving & East Shipping aprons
    const drawChevronStrip = (xPos: number, stripW: number, colorHex: string): void => {
      ctx.save()
      ctx.beginPath()
      ctx.rect(xPos, 18, stripW, height - 36)
      ctx.clip()
      ctx.fillStyle = 'rgba(15, 23, 42, 0.55)'
      ctx.fillRect(xPos, 18, stripW, height - 36)
      ctx.strokeStyle = colorHex
      ctx.lineWidth = 5
      for (let y = -40; y < height + 40; y += 22) {
        ctx.beginPath()
        ctx.moveTo(xPos - 4, y)
        ctx.lineTo(xPos + stripW + 6, y + 12)
        ctx.stroke()
      }
      ctx.restore()
    }
    drawChevronStrip(8, 18, 'rgba(234, 179, 8, 0.72)')
    drawChevronStrip(width - 26, 18, 'rgba(245, 158, 11, 0.72)')

    // Clean I/O Depot floor boxes (Staging In & Packing Out)
    const drawDepotBox = (xMm: number, zMm: number, color: string, label: string): void => {
      const px = xMm * sx
      const pz = zMm * sz
      ctx.strokeStyle = color
      ctx.lineWidth = 2.5
      ctx.strokeRect(px - 24, pz - 18, 48, 36)
      ctx.fillStyle = color
      ctx.font = '700 10px "JetBrains Mono", Consolas, monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, px, pz + 28)
    }
    drawDepotBox(
      topology.stagingDepotMm.xMm,
      topology.stagingDepotMm.zMm,
      'rgba(234, 179, 8, 0.8)',
      'IN-DEPOT',
    )
    drawDepotBox(
      topology.packingDepotMm.xMm,
      topology.packingDepotMm.zMm,
      'rgba(16, 185, 129, 0.85)',
      'PACK-I/O',
    )
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  tex.needsUpdate = true
  return tex
}

/**
 * Clean architectural hardened concrete logistics park apron texture
 * (Prologis/GLP light-to-medium cool concrete slabs, zero muddy dark green).
 */
export function createLogisticsParkConcreteTexture(): THREE.CanvasTexture {
  const size = 1024
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    ctx.fillStyle = '#273446'
    ctx.fillRect(0, 0, size, size)

    const rand = makeDeterministicRand(3347)
    // Ultra-subtle architectural poured concrete slab finish (zero checkerboard artifacts)
    const tile = 256
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        const delta = Math.floor((rand() - 0.5) * 2)
        ctx.fillStyle = `rgb(${39 + delta}, ${52 + delta}, ${70 + delta})`
        ctx.fillRect(x, y, tile, tile)
      }
    }

    // Fine mineral concrete grain
    for (let i = 0; i < 6500; i += 1) {
      const x = Math.floor(rand() * size)
      const y = Math.floor(rand() * size)
      const bright = rand() > 0.5
      ctx.fillStyle = bright ? 'rgba(203, 213, 225, 0.035)' : 'rgba(10, 15, 26, 0.065)'
      ctx.fillRect(x, y, 2, 2)
    }

    // Refined hairline concrete expansion joints
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)'
    ctx.lineWidth = 1
    for (let p = 0; p <= size; p += tile) {
      ctx.beginPath()
      ctx.moveTo(p + 0.5, 0)
      ctx.lineTo(p + 0.5, size)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0, p + 0.5)
      ctx.lineTo(size, p + 0.5)
      ctx.stroke()
    }
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(4, 2)
  tex.anisotropy = 8
  tex.needsUpdate = true
  return tex
}

/**
 * Matte light-gray corrugated aluminum box semi-trailer wall texture
 * with vertical stiffening ribs and crisp safety retroreflective stripe.
 */
export function createTrailerCorrugatedTexture(): THREE.CanvasTexture {
  const width = 512
  const height = 256
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    // Brushed cool-aluminum body (toned so ACESFilmic preserves crisp rib definition without blowing out to white)
    const grad = ctx.createLinearGradient(0, 0, 0, height)
    grad.addColorStop(0, '#B8C5D4')
    grad.addColorStop(0.55, '#A6B5C8')
    grad.addColorStop(1, '#93A3B8')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, width, height)

    // Fine vertical corrugated side ribs
    for (let x = 0; x < width; x += 12) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.15)'
      ctx.fillRect(x, 8, 2, height - 24)
      ctx.fillStyle = 'rgba(15, 23, 42, 0.18)'
      ctx.fillRect(x + 3, 8, 2, height - 24)
    }

    // Top & bottom extruded aluminum rail trims
    ctx.fillStyle = '#7E90A6'
    ctx.fillRect(0, 0, width, 10)
    ctx.fillRect(0, height - 16, width, 16)

    // Restrained corporate slate-blue band
    ctx.fillStyle = 'rgba(30, 58, 95, 0.78)'
    ctx.fillRect(0, height * 0.48, width, 18)

    // Bottom retroreflective DOT-style safety tape
    for (let x = 10; x < width - 10; x += 28) {
      ctx.fillStyle = x % 56 === 10 ? '#CBD5E1' : '#D97706'
      ctx.fillRect(x, height - 12, 16, 5)
    }
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

/**
 * Authentic corrugated kraft cardboard carton texture (#A6825C / #8C6B48)
 * with packing tape seam, PP strapping bands, and barcode shipping label.
 */
export function createCartonTexture(): THREE.CanvasTexture {
  const size = 256
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    // Rich authentic kraft cardboard gradient
    const grad = ctx.createLinearGradient(0, 0, size, size)
    grad.addColorStop(0, '#B8946B')
    grad.addColorStop(0.5, '#A6825C')
    grad.addColorStop(1, '#91704C')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, size, size)

    // Subtle horizontal corrugated flute micro-ribbing
    for (let y = 8; y < size - 8; y += 8) {
      ctx.fillStyle = 'rgba(255, 248, 235, 0.035)'
      ctx.fillRect(6, y, size - 12, 2)
      ctx.fillStyle = 'rgba(42, 26, 12, 0.045)'
      ctx.fillRect(6, y + 3, size - 12, 2)
    }

    const rand = makeDeterministicRand(5151)
    for (let i = 0; i < 1400; i += 1) {
      const x = Math.floor(rand() * size)
      const y = Math.floor(rand() * size)
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(42,26,12,0.07)'
      ctx.fillRect(x, y, 4, 1)
    }

    // Crisp outer fold shadow border
    ctx.strokeStyle = 'rgba(54, 34, 16, 0.42)'
    ctx.lineWidth = 6
    ctx.strokeRect(3, 3, size - 6, size - 6)

    // Center carton flap seam + kraft sealing tape
    ctx.fillStyle = 'rgba(238, 224, 198, 0.46)'
    ctx.fillRect(size / 2 - 14, 4, 28, size - 8)
    ctx.strokeStyle = 'rgba(72, 48, 24, 0.32)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(size / 2, 4)
    ctx.lineTo(size / 2, size - 4)
    ctx.stroke()

    // Two dark polypropylene strapping bands
    ctx.fillStyle = 'rgba(30, 41, 59, 0.44)'
    ctx.fillRect(46, 0, 5, size)
    ctx.fillRect(size - 51, 0, 5, size)

    // Crisp white barcode shipping label on corner
    ctx.fillStyle = '#F1F5F9'
    ctx.fillRect(22, 24, 68, 42)
    ctx.fillStyle = '#1E293B'
    for (let bx = 28; bx < 84; bx += 4) {
      ctx.fillRect(bx, 30, bx % 8 === 0 ? 2.5 : 1.2, 20)
    }
    ctx.fillStyle = '#475569'
    ctx.fillRect(28, 55, 42, 4)
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

/**
 * Natural slatted kiln-dried wood pallet texture with deckboard gaps & nail points.
 */
export function createWoodPalletTexture(): THREE.CanvasTexture {
  const size = 256
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    ctx.fillStyle = '#3A2A1B'
    ctx.fillRect(0, 0, size, size)

    const plankCount = 6
    const plankH = size / plankCount
    const rand = makeDeterministicRand(8811)

    for (let i = 0; i < plankCount; i += 1) {
      const y = i * plankH + 3
      const h = plankH - 6
      const tone = 162 + Math.floor(rand() * 22)
      ctx.fillStyle = `rgb(${tone}, ${Math.round(tone * 0.78)}, ${Math.round(tone * 0.54)})`
      ctx.fillRect(2, y, size - 4, h)

      ctx.strokeStyle = 'rgba(58, 38, 18, 0.25)'
      ctx.lineWidth = 1
      for (let g = 0; g < 3; g += 1) {
        const gy = y + 4 + rand() * Math.max(2, h - 8)
        ctx.beginPath()
        ctx.moveTo(4, gy)
        ctx.lineTo(size - 4, gy)
        ctx.stroke()
      }

      ctx.fillStyle = 'rgba(30, 22, 16, 0.55)'
      for (const nx of [18, size / 2, size - 18]) {
        ctx.fillRect(nx - 2, y + h / 2 - 2, 4, 4)
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.needsUpdate = true
  return tex
}

/**
 * Crisp emerald-teal flowing directional chevron strip for optimal floor picking routes.
 */
export function createRouteChevronTexture(): THREE.CanvasTexture {
  const width = 128
  const height = 64
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    ctx.clearRect(0, 0, width, height)
    // Translucent emerald base ribbon with subtle horizontal sheen (clean alpha boundary for LessDepth anti-overlap)
    const ribbonGrad = ctx.createLinearGradient(0, 6, 0, height - 6)
    ribbonGrad.addColorStop(0, 'rgba(16, 185, 129, 0.76)')
    ribbonGrad.addColorStop(0.5, 'rgba(16, 185, 129, 0.62)')
    ribbonGrad.addColorStop(1, 'rgba(16, 185, 129, 0.76)')
    ctx.fillStyle = ribbonGrad
    ctx.fillRect(0, 6, width, height - 12)

    // Crisp bright architectural edge rails
    ctx.fillStyle = 'rgba(167, 243, 208, 0.95)'
    ctx.fillRect(0, 6, width, 3.5)
    ctx.fillRect(0, height - 9.5, width, 3.5)

    // Repeating forward directional chevrons (+U direction)
    ctx.strokeStyle = '#ECFDF5'
    ctx.lineWidth = 4.5
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const cx of [32, 96]) {
      ctx.beginPath()
      ctx.moveTo(cx - 11, 18)
      ctx.lineTo(cx + 8, height / 2)
      ctx.lineTo(cx - 11, height - 18)
      ctx.stroke()
    }
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}
