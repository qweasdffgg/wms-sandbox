import * as THREE from 'three'
import type { GeoCoordinate } from '@/engine/types'

export const JP_GEO_BOUNDS = {
  minLon: 128.5,
  maxLon: 146.5,
  minLat: 30.2,
  maxLat: 45.8,
} as const

export const TERRAIN_WIDTH_X = 126
export const TERRAIN_DEPTH_Z = 136
export const TERRAIN_MAX_HEIGHT_Y = 7.4

export interface WorldXZ {
  readonly x: number
  readonly z: number
}

/**
 * Projects geographic longitude/latitude into L1 3D world XZ coordinates.
 * East -> +X, North -> -Z.
 */
export function lonLatToWorldXZ(lon: number, lat: number): WorldXZ {
  const u = (lon - JP_GEO_BOUNDS.minLon) / (JP_GEO_BOUNDS.maxLon - JP_GEO_BOUNDS.minLon)
  const v = (lat - JP_GEO_BOUNDS.minLat) / (JP_GEO_BOUNDS.maxLat - JP_GEO_BOUNDS.minLat)
  return {
    x: (u - 0.5) * TERRAIN_WIDTH_X,
    z: (0.5 - v) * TERRAIN_DEPTH_Z,
  }
}

export function worldXZToLonLat(x: number, z: number): GeoCoordinate {
  const u = x / TERRAIN_WIDTH_X + 0.5
  const v = 0.5 - z / TERRAIN_DEPTH_Z
  return {
    lon: JP_GEO_BOUNDS.minLon + u * (JP_GEO_BOUNDS.maxLon - JP_GEO_BOUNDS.minLon),
    lat: JP_GEO_BOUNDS.minLat + v * (JP_GEO_BOUNDS.maxLat - JP_GEO_BOUNDS.minLat),
  }
}

// Detailed offline simplified polygons for Japan's 4 main islands (zero external GeoJSON/APIs)
const JAPAN_ISLAND_POLYGONS: readonly (readonly [number, number][])[] = [
  // Honshu (tracing Shimonoseki -> Seto Inland -> Osaka Bay -> Kii -> Ise Bay -> Izu -> Tokyo Bay -> Boso -> Tohoku -> Tsugaru -> Noto -> San'in)
  [
    [130.92, 33.96],
    [131.65, 34.02],
    [132.45, 34.28],
    [133.42, 34.48],
    [134.55, 34.72],
    [135.22, 34.68], // Kobe
    [135.42, 34.64], // Osaka Bay
    [135.12, 34.22], // Wakayama
    [135.75, 33.46], // Kii South Cape
    [136.35, 34.05],
    [136.82, 34.48], // Shima
    [136.75, 35.02], // Ise Bay West
    [136.94, 35.06], // Nagoya Port
    [137.18, 34.68],
    [138.22, 34.64], // Omaezaki
    [138.52, 35.02], // Suruga Bay
    [138.95, 34.68], // Izu Peninsula
    [139.25, 35.28], // Sagami Bay
    [139.68, 35.24], // Miura
    [139.77, 35.62], // Tokyo Bay
    [140.02, 35.58], // Chiba
    [139.88, 34.94], // Boso South
    [140.42, 35.22],
    [140.86, 35.74], // Choshi
    [140.68, 36.42], // Ibaraki
    [141.02, 37.38], // Fukushima
    [141.05, 38.26], // Sendai Bay
    [141.68, 38.85], // Sanriku
    [142.06, 39.64], // Miyako
    [141.52, 40.52], // Hachinohe
    [141.36, 41.42], // Shimokita
    [140.76, 40.86], // Mutsu Bay
    [140.35, 41.25], // Tsugaru
    [139.96, 40.22], // Akita
    [139.82, 39.12], // Sakata
    [139.06, 37.94], // Niigata
    [138.24, 37.18], // Joetsu
    [137.15, 36.82], // Toyama Bay
    [137.25, 37.48], // Noto Peninsula Tip
    [136.68, 37.12],
    [136.45, 36.46], // Kanazawa
    [135.95, 35.66], // Tsuruga
    [135.22, 35.72], // Tango
    [134.22, 35.52], // Tottori
    [133.05, 35.54], // Matsue
    [131.78, 34.82], // Masuda
    [130.92, 33.96],
  ],
  // Hokkaido
  [
    [140.08, 41.44], // Matsumae
    [140.76, 41.78], // Hakodate
    [141.02, 42.34], // Muroran
    [141.65, 42.62], // Tomakomai
    [143.24, 41.94], // Cape Erimo
    [144.38, 42.98], // Kushiro
    [145.62, 43.36], // Nemuro
    [145.16, 44.28], // Shiretoko
    [144.25, 44.04], // Abashiri
    [143.22, 44.52],
    [142.42, 45.05],
    [141.92, 45.52], // Cape Soya
    [141.62, 44.55],
    [141.32, 43.32], // Ishikari Bay (near Sapporo)
    [140.58, 43.32], // Shakotan
    [139.84, 42.56],
    [140.08, 41.44],
  ],
  // Shikoku
  [
    [132.16, 33.36],
    [132.96, 32.78], // Ashizuri
    [133.56, 33.48], // Kochi Bay
    [134.18, 33.26], // Muroto
    [134.72, 33.86], // Tokushima
    [134.58, 34.22],
    [133.96, 34.36], // Takamatsu
    [133.05, 34.08], // Imabari
    [132.68, 33.84], // Matsuyama
    [132.16, 33.36],
  ],
  // Kyushu
  [
    [130.36, 33.88], // Kitakyushu
    [131.65, 33.48], // Kunisaki
    [131.92, 32.96], // Saiki
    [131.52, 32.02], // Miyazaki
    [131.18, 31.36], // Osumi
    [130.65, 31.02], // Cape Sata
    [130.56, 31.58], // Kagoshima Bay
    [130.18, 31.28], // Satsuma
    [130.16, 32.18], // Amakusa
    [129.84, 32.75], // Nagasaki
    [129.62, 33.34], // Hirado
    [130.12, 33.56], // Karatsu
    [130.42, 33.62], // Fukuoka Hakata Bay
    [130.36, 33.88],
  ],
]

interface GaussianFeature {
  readonly lon: number
  readonly lat: number
  readonly amp: number
  readonly sx: number
  readonly sy: number
}

// Authentic Japanese mountain massifs (Japanese Alps, Mt. Fuji, Tohoku, Daisetsuzan, Aso, Kii, Shikoku)
const MOUNTAIN_PEAKS: readonly GaussianFeature[] = [
  { lon: 138.73, lat: 35.36, amp: 1.08, sx: 0.28, sy: 0.24 }, // Mt. Fuji iconic cone
  { lon: 137.65, lat: 36.42, amp: 0.96, sx: 0.52, sy: 0.65 }, // Northern Alps (Hida)
  { lon: 137.82, lat: 35.78, amp: 0.85, sx: 0.45, sy: 0.55 }, // Central Alps (Kiso)
  { lon: 138.22, lat: 35.62, amp: 0.92, sx: 0.36, sy: 0.52 }, // Southern Alps (Akaishi)
  { lon: 139.05, lat: 36.82, amp: 0.68, sx: 0.65, sy: 0.62 }, // Echigo / Mikuni range
  { lon: 140.42, lat: 38.45, amp: 0.62, sx: 0.48, sy: 1.15 }, // Tohoku Ou Spine South
  { lon: 140.82, lat: 39.85, amp: 0.66, sx: 0.52, sy: 1.05 }, // Tohoku Ou Spine North
  { lon: 142.86, lat: 43.66, amp: 0.78, sx: 0.78, sy: 0.68 }, // Hokkaido Daisetsuzan
  { lon: 142.85, lat: 42.68, amp: 0.58, sx: 0.42, sy: 0.58 }, // Hokkaido Hidaka Spine
  { lon: 135.92, lat: 34.12, amp: 0.58, sx: 0.55, sy: 0.48 }, // Kii Mountains
  { lon: 133.48, lat: 35.22, amp: 0.52, sx: 1.15, sy: 0.38 }, // Chugoku Spine
  { lon: 133.24, lat: 33.76, amp: 0.56, sx: 0.68, sy: 0.32 }, // Shikoku Ishizuchi Range
  { lon: 131.1, lat: 32.88, amp: 0.62, sx: 0.52, sy: 0.52 }, // Kyushu Mt. Aso
  { lon: 130.86, lat: 31.93, amp: 0.52, sx: 0.45, sy: 0.42 }, // Kyushu Kirishima
]

// Flat coastal alluvial plains where the 5 logistics hubs reside
const COASTAL_PLAINS: readonly GaussianFeature[] = [
  { lon: 139.82, lat: 35.85, amp: 0.85, sx: 0.65, sy: 0.55 }, // Kanto Plain (Tokyo)
  { lon: 136.85, lat: 35.15, amp: 0.85, sx: 0.42, sy: 0.38 }, // Nobi Plain (Nagoya)
  { lon: 135.48, lat: 34.68, amp: 0.85, sx: 0.38, sy: 0.32 }, // Osaka Plain
  { lon: 130.42, lat: 33.6, amp: 0.82, sx: 0.42, sy: 0.35 }, // Fukuoka / Chikushi Plain
  { lon: 141.45, lat: 43.1, amp: 0.85, sx: 0.55, sy: 0.45 }, // Ishikari Plain (Sapporo)
]

function pointInPolygon(lon: number, lat: number, poly: readonly [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = (poly[i] as [number, number])[0]
    const yi = (poly[i] as [number, number])[1]
    const xj = (poly[j] as [number, number])[0]
    const yj = (poly[j] as [number, number])[1]
    const intersects = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    if (intersects) {
      inside = !inside
    }
  }
  return inside
}

function minDistanceToPolygonEdges(
  lon: number,
  lat: number,
  poly: readonly [number, number][],
): number {
  let minSq = Number.POSITIVE_INFINITY
  for (let i = 0; i < poly.length - 1; i += 1) {
    const a = poly[i] as [number, number]
    const b = poly[i + 1] as [number, number]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const lenSq = dx * dx + dy * dy
    const t =
      lenSq > 1e-10
        ? Math.max(0, Math.min(1, ((lon - a[0]) * dx + (lat - a[1]) * dy) / lenSq))
        : 0
    const px = a[0] + t * dx
    const py = a[1] + t * dy
    const distSq = (lon - px) * (lon - px) + (lat - py) * (lat - py)
    if (distSq < minSq) {
      minSq = distSq
    }
  }
  return Math.sqrt(minSq)
}

export interface TerrainSample {
  readonly isLand: boolean
  readonly worldY: number
  readonly normalizedElevation: number
}

/**
 * Evaluates realistic offline DEM elevation for any coordinate across the Japan archipelago.
 */
export function sampleJapanTerrain(lon: number, lat: number): TerrainSample {
  let isLand = false
  let minCoastDist = Number.POSITIVE_INFINITY

  for (const poly of JAPAN_ISLAND_POLYGONS) {
    if (pointInPolygon(lon, lat, poly)) {
      isLand = true
    }
    const d = minDistanceToPolygonEdges(lon, lat, poly)
    if (d < minCoastDist) {
      minCoastDist = d
    }
  }

  if (!isLand) {
    // Deep ocean bathymetry dropping gently away from continental shelf
    const shelfDepth = Math.min(1, minCoastDist / 2.2)
    return {
      isLand: false,
      worldY: -0.15 - shelfDepth * 1.15,
      normalizedElevation: -shelfDepth,
    }
  }

  // Smooth coastal bevel rise from sea level inland
  const inlandFactor = Math.min(1, minCoastDist / 0.28)
  const baseLand = 0.08 + inlandFactor * 0.14

  let mountainSum = 0
  for (const peak of MOUNTAIN_PEAKS) {
    const dx = (lon - peak.lon) / peak.sx
    const dy = (lat - peak.lat) / peak.sy
    mountainSum += peak.amp * Math.exp(-(dx * dx + dy * dy))
  }

  let plainSuppression = 0
  for (const plain of COASTAL_PLAINS) {
    const dx = (lon - plain.lon) / plain.sx
    const dy = (lat - plain.lat) / plain.sy
    plainSuppression = Math.max(plainSuppression, plain.amp * Math.exp(-(dx * dx + dy * dy)))
  }

  // Deterministic geological ridge harmonics (zero Math.random)
  const ridgeNoise =
    0.055 * Math.sin(lon * 6.4 + lat * 4.8) * Math.cos(lon * 3.9 - lat * 5.7) +
    0.03 * Math.sin(lon * 13.5 - lat * 11.2)

  const shapedMountains = Math.max(0, mountainSum * (1 - plainSuppression * 0.85))
  const normElev = Math.min(
    1,
    Math.max(0.05, baseLand + shapedMountains * (0.35 + 0.65 * inlandFactor) + ridgeNoise * inlandFactor),
  )

  return {
    isLand: true,
    worldY: normElev * TERRAIN_MAX_HEIGHT_Y,
    normalizedElevation: normElev,
  }
}

/**
 * Offline 3D Japanese Archipelago DEM Terrain for L1 Multi-Warehouse Control Tower.
 * Strictly capped at 3 DrawCalls:
 *   1. High-resolution displaced DEM mesh with per-vertex topographic coloring
 *   2. Glowing archipelago coastline outline LineSegments
 *   3. Latitude/longitude graticule & oceanic bathymetry reference grid LineSegments
 */
export class JapanTerrain {
  public readonly group = new THREE.Group()
  private readonly disposables: Array<{ dispose(): void }> = []

  public constructor() {
    this.group.name = 'japan-dem-terrain'

    // -----------------------------------------------------------------------
    // DrawCall 1: High-Resolution Displaced DEM Terrain Mesh
    // -----------------------------------------------------------------------
    const segX = 176
    const segZ = 176
    const terrainGeo = new THREE.PlaneGeometry(TERRAIN_WIDTH_X, TERRAIN_DEPTH_Z, segX, segZ)
    terrainGeo.rotateX(-Math.PI / 2)

    const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute
    const vertexCount = posAttr.count
    const colors = new Float32Array(vertexCount * 3)

    const colTrench = new THREE.Color(0x06080d)
    const colShelf = new THREE.Color(0x0b121e)
    const colPlain = new THREE.Color(0x1b212c)
    const colFoothill = new THREE.Color(0x2c3546)
    const colAlpine = new THREE.Color(0x6c7f99)
    const tmpColor = new THREE.Color()

    for (let i = 0; i < vertexCount; i += 1) {
      const vx = posAttr.getX(i)
      const vz = posAttr.getZ(i)
      const { lon, lat } = worldXZToLonLat(vx, vz)
      const sample = sampleJapanTerrain(lon, lat)

      posAttr.setY(i, sample.worldY)

      if (!sample.isLand) {
        const shelfT = 1 - Math.min(1, Math.abs(sample.normalizedElevation))
        tmpColor.copy(colTrench).lerp(colShelf, shelfT * shelfT)
      } else if (sample.normalizedElevation < 0.32) {
        const t = sample.normalizedElevation / 0.32
        tmpColor.copy(colPlain).lerp(colFoothill, t * 0.65)
      } else {
        const t = Math.min(1, (sample.normalizedElevation - 0.32) / 0.62)
        tmpColor.copy(colFoothill).lerp(colAlpine, t)
      }

      colors[i * 3] = tmpColor.r
      colors[i * 3 + 1] = tmpColor.g
      colors[i * 3 + 2] = tmpColor.b
    }

    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    terrainGeo.computeVertexNormals()

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.14,
      flatShading: false,
    })
    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat)
    terrainMesh.name = 'japan-dem-terrain-mesh'
    this.group.add(terrainMesh)
    this.disposables.push(terrainGeo, terrainMat)

    // -----------------------------------------------------------------------
    // DrawCall 2: Glowing Coastline Contour Outline
    // -----------------------------------------------------------------------
    const coastPositions: number[] = []
    for (const poly of JAPAN_ISLAND_POLYGONS) {
      for (let i = 0; i < poly.length - 1; i += 1) {
        const p0 = poly[i] as [number, number]
        const p1 = poly[i + 1] as [number, number]
        const w0 = lonLatToWorldXZ(p0[0], p0[1])
        const w1 = lonLatToWorldXZ(p1[0], p1[1])
        coastPositions.push(w0.x, 0.24, w0.z, w1.x, 0.24, w1.z)
      }
    }
    const coastGeo = new THREE.BufferGeometry()
    coastGeo.setAttribute('position', new THREE.Float32BufferAttribute(coastPositions, 3))
    const coastMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
    })
    const coastLines = new THREE.LineSegments(coastGeo, coastMat)
    coastLines.name = 'japan-coastline-glow'
    this.group.add(coastLines)
    this.disposables.push(coastGeo, coastMat)

    // -----------------------------------------------------------------------
    // DrawCall 3: Subtle Geographic Lat/Lon Graticule Reference Grid
    // -----------------------------------------------------------------------
    const gridPositions: number[] = []
    const gridY = -0.04
    for (let lon = 130; lon <= 146; lon += 2) {
      const a = lonLatToWorldXZ(lon, JP_GEO_BOUNDS.minLat)
      const b = lonLatToWorldXZ(lon, JP_GEO_BOUNDS.maxLat)
      gridPositions.push(a.x, gridY, a.z, b.x, gridY, b.z)
    }
    for (let lat = 32; lat <= 44; lat += 2) {
      const a = lonLatToWorldXZ(JP_GEO_BOUNDS.minLon, lat)
      const b = lonLatToWorldXZ(JP_GEO_BOUNDS.maxLon, lat)
      gridPositions.push(a.x, gridY, a.z, b.x, gridY, b.z)
    }
    const gridGeo = new THREE.BufferGeometry()
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPositions, 3))
    const gridMat = new THREE.LineBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.12,
    })
    const gridLines = new THREE.LineSegments(gridGeo, gridMat)
    gridLines.name = 'japan-geo-grid'
    this.group.add(gridLines)
    this.disposables.push(gridGeo, gridMat)
  }

  public dispose(): void {
    for (const item of this.disposables) {
      item.dispose()
    }
    this.disposables.length = 0
  }
}
