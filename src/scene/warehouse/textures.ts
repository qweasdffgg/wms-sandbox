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

/**
 * Generates an industrial matte epoxy warehouse floor texture aligned 1-to-1
 * with the integer-mm WarehouseTopology:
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

    // Matte obsidian-slate epoxy base
    ctx.fillStyle = '#151920'
    ctx.fillRect(0, 0, width, height)

    // Subtle concrete joint grid (every 2000mm)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)'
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

    // Five functional zone washes + boundary lines
    const zoneStyles: Readonly<
      Record<string, { fill: string; border: string; label: string; sub: string }>
    > = {
      receiving: {
        fill: 'rgba(56, 189, 248, 0.055)',
        border: 'rgba(56, 189, 248, 0.35)',
        label: 'RECEIVING',
        sub: 'INBOUND DOCK',
      },
      staging: {
        fill: 'rgba(245, 158, 11, 0.05)',
        border: 'rgba(245, 158, 11, 0.32)',
        label: 'STAGING',
        sub: 'QC & PUTAWAY',
      },
      storage: {
        fill: 'rgba(148, 163, 184, 0.02)',
        border: 'rgba(255, 255, 255, 0.16)',
        label: 'STORAGE',
        sub: 'L1-L4 RACKING',
      },
      packing: {
        fill: 'rgba(0, 229, 153, 0.065)',
        border: 'rgba(0, 229, 153, 0.42)',
        label: 'PACKING',
        sub: 'CHECK & PACK',
      },
      shipping: {
        fill: 'rgba(255, 77, 0, 0.055)',
        border: 'rgba(255, 77, 0, 0.38)',
        label: 'SHIPPING',
        sub: 'OUTBOUND DOCK',
      },
    }

    for (const zone of topology.zones) {
      const style = zoneStyles[zone.zone]
      if (!style) {
        continue
      }
      const x0 = zone.minXMm * sx
      const w = (zone.maxXMm - zone.minXMm) * sx
      ctx.fillStyle = style.fill
      ctx.fillRect(x0, 0, w, height)

      // Crisp 1-2px zone divider line
      ctx.strokeStyle = style.border
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(x0, 14)
      ctx.lineTo(x0, height - 14)
      ctx.stroke()

      // Stenciled industrial zone header on North & South strips
      if (zone.zone !== 'storage') {
        ctx.save()
        ctx.fillStyle = 'rgba(229, 231, 235, 0.28)'
        ctx.font = '700 22px "JetBrains Mono", Consolas, monospace'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(style.label, x0 + w / 2, height * 0.5 - 12)
        ctx.fillStyle = 'rgba(156, 163, 175, 0.24)'
        ctx.font = '500 12px "JetBrains Mono", Consolas, monospace'
        ctx.fillText(style.sub, x0 + w / 2, height * 0.5 + 14)
        ctx.restore()
      }
    }

    // Safety hazard zebra strips along West (Receiving) and East (Shipping) dock thresholds
    const drawZebraStrip = (xPx: number, stripW: number, color: string): void => {
      ctx.save()
      ctx.beginPath()
      ctx.rect(xPx, 16, stripW, height - 32)
      ctx.clip()
      ctx.fillStyle = 'rgba(11, 12, 14, 0.85)'
      ctx.fillRect(xPx, 16, stripW, height - 32)
      ctx.strokeStyle = color
      ctx.lineWidth = 8
      for (let y = -height; y < height * 2; y += 26) {
        ctx.beginPath()
        ctx.moveTo(xPx - 10, y)
        ctx.lineTo(xPx + stripW + 10, y + 26)
        ctx.stroke()
      }
      ctx.restore()
    }
    drawZebraStrip(8, 22, 'rgba(245, 158, 11, 0.72)')
    drawZebraStrip(width - 30, 22, 'rgba(255, 77, 0, 0.75)')

    // Cross-aisle AGV highway guide lines (Front & Back cross-aisles)
    const storageZone = topology.zones.find((z) => z.zone === 'storage')
    if (storageZone) {
      const stX0 = storageZone.minXMm * sx
      const stX1 = storageZone.maxXMm * sx
      const frontZPx = topology.frontCrossAisleCenterZMm * sz
      const backZPx = topology.backCrossAisleCenterZMm * sz

      ctx.strokeStyle = 'rgba(0, 229, 153, 0.25)'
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
    ctx.fillStyle = 'rgba(11, 12, 14, 0.55)'
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'
    ctx.lineWidth = 1.5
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
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'
      ctx.lineWidth = 1.5
      ctx.setLineDash([10, 10])
      ctx.beginPath()
      ctx.moveTo(cx, rackBank.minZMm * sz)
      ctx.lineTo(cx, rackBank.maxZMm * sz)
      ctx.stroke()
      ctx.setLineDash([])

      const label = `A${String(aisle).padStart(2, '0')}`
      ctx.fillStyle = 'rgba(229, 231, 235, 0.45)'
      ctx.fillText(label, cx, topology.frontCrossAisleCenterZMm * sz - 24)
      ctx.fillText(label, cx, topology.backCrossAisleCenterZMm * sz + 24)
    }

    // Packing & Staging depot floor reticles
    const drawDepotPad = (xMm: number, zMm: number, color: string, tag: string): void => {
      const px = xMm * sx
      const pz = zMm * sz
      ctx.strokeStyle = color
      ctx.lineWidth = 2.5
      ctx.strokeRect(px - 28, pz - 28, 56, 56)
      ctx.fillStyle = color
      ctx.font = '700 11px "JetBrains Mono", Consolas, monospace'
      ctx.textAlign = 'center'
      ctx.fillText(tag, px, pz + 44)
    }
    drawDepotPad(
      topology.stagingDepotMm.xMm,
      topology.stagingDepotMm.zMm,
      'rgba(245, 158, 11, 0.72)',
      'IN-DEPOT',
    )
    drawDepotPad(
      topology.packingDepotMm.xMm,
      topology.packingDepotMm.zMm,
      'rgba(0, 229, 153, 0.85)',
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
 * Generates dark matte port-yard asphalt texture with painted truck bays & lanes.
 */
export function createAsphaltYardTexture(): THREE.CanvasTexture {
  const size = 1024
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    ctx.fillStyle = '#101318'
    ctx.fillRect(0, 0, size, size)

    // Subtle deterministic asphalt aggregate texture (pure modular noise, zero Math.random)
    let seed = 1337
    const nextRand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 4294967296
    }
    for (let i = 0; i < 6500; i += 1) {
      const x = Math.floor(nextRand() * size)
      const y = Math.floor(nextRand() * size)
      const v = 16 + Math.floor(nextRand() * 20)
      ctx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 6})`
      ctx.fillRect(x, y, 2, 2)
    }

    // Perimeter asphalt roadway lines & truck bay guides
    ctx.strokeStyle = 'rgba(229, 231, 235, 0.14)'
    ctx.lineWidth = 3
    ctx.strokeRect(24, 24, size - 48, size - 48)

    ctx.strokeStyle = 'rgba(255, 77, 0, 0.16)'
    ctx.lineWidth = 2
    ctx.setLineDash([28, 22])
    ctx.beginPath()
    ctx.moveTo(0, size * 0.14)
    ctx.lineTo(size, size * 0.14)
    ctx.moveTo(0, size * 0.86)
    ctx.lineTo(size, size * 0.86)
    ctx.stroke()
    ctx.setLineDash([])

    // White parking stalls on West and East dock courts
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)'
    ctx.lineWidth = 2
    for (let i = 0; i < 6; i += 1) {
      const y = 240 + i * 95
      ctx.strokeRect(64, y, 130, 56)
      ctx.strokeRect(size - 194, y, 130, 56)
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

/**
 * Generates corrugated carton / industrial shrink-wrap texture that tints cleanly
 * with THREE.InstancedMesh per-instance colors.
 */
export function createCartonTexture(): THREE.CanvasTexture {
  const size = 256
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    // Neutral light base so instanceColor controls exact palette cleanly
    ctx.fillStyle = '#E6E9EF'
    ctx.fillRect(0, 0, size, size)

    // Subtle corrugated carton seams
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.18)'
    ctx.lineWidth = 3
    ctx.strokeRect(4, 4, size - 8, size - 8)

    // Horizontal packing tape & shrink-wrap sheen highlights
    ctx.fillStyle = 'rgba(255, 255, 255, 0.24)'
    ctx.fillRect(0, 48, size, 16)
    ctx.fillRect(0, 176, size, 12)

    ctx.fillStyle = 'rgba(15, 23, 42, 0.14)'
    ctx.fillRect(0, 122, size, 10)
    ctx.fillRect(122, 0, 10, size)

    // Tiny shipping label & barcode stencil corner
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)'
    ctx.fillRect(24, 24, 58, 34)
    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)'
    for (let x = 28; x < 76; x += 5) {
      ctx.fillRect(x, 34, x % 2 === 0 ? 2 : 3, 18)
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

/**
 * Generates dark Tokyo Bay harbor water texture with subtle ripple bands.
 */
export function createHarborWaterTexture(): THREE.CanvasTexture {
  const size = 512
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, size)
    grad.addColorStop(0, '#070B12')
    grad.addColorStop(0.5, '#0B1320')
    grad.addColorStop(1, '#060A10')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, size, size)

    for (let y = 8; y < size; y += 12) {
      ctx.fillStyle = y % 24 === 0 ? 'rgba(56, 189, 248, 0.045)' : 'rgba(255, 255, 255, 0.025)'
      ctx.fillRect(0, y, size, 2)
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(12, 12)
  texture.needsUpdate = true
  return texture
}
