import type { Feature, FeatureCollection, LineString, Polygon } from 'geojson'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import {
  JAPAN_HIGHWAY_CORRIDORS,
  JAPAN_URBAN_BRANCHES,
  findHighwayCoordinates,
  sampleRoutePose,
  sliceRouteTrail,
  type LngLatTuple,
} from '@/data/japanHighways'
import type { HubConfig, RegionMapConfig, RegionPack } from '@/engine/types'
import type { ScreenAnchorProjection } from '@/stores/wmsStore'
import type { HubNetworkTelemetry, NetworkCrossHubArc } from '@/workers/protocol'

// Ensure MapLibre GL JS v6 resolves its standalone module worker reliably in both Vite dev & Cloudflare Pages prod
maplibregl.setWorkerUrl(maplibreWorkerUrl)

const CARTO_DARK_VECTOR_STYLE =
  'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
const OPENFREEMAP_POSITRON_STYLE = 'https://tiles.openfreemap.org/styles/positron'
const CARTO_DARK_RASTER_TILES =
  'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png'
const TERRARIUM_DEM_TILE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'

const STYLE_PROBE_TIMEOUT_MS = 5000

const OCEAN_NAVY_HEX = '#0B1728'
const LAND_SLATE_HEX = '#1E2F44'
const PARK_PINE_HEX = '#193338'
const URBAN_STEEL_HEX = '#273B52'

type BasemapTier = 'carto-dark-vector' | 'openfreemap-positron-dark' | 'carto-dark-raster'

interface ResolvedBasemap {
  readonly tier: BasemapTier
  readonly style: string | maplibregl.StyleSpecification
}

export interface FleetVehicleTelemetry {
  readonly vehicleId: string
  readonly kind: 'transfer' | 'urgent-support' | 'urban-delivery'
  readonly routeName: string
  readonly fromHubId: string
  readonly destination: string
  readonly quantity: number
  readonly speedKmh: number
  readonly lon: number
  readonly lat: number
}

export interface RegionMapCallbacks {
  readonly onHubSelected: (hubId: string | null) => void
  readonly onHubDrillDown: (hubId: string) => void
  readonly onHubProjectionUpdated: (projection: ScreenAnchorProjection | null) => void
  readonly onVehicleSelected: (
    vehicle: FleetVehicleTelemetry | null,
    projection: ScreenAnchorProjection | null,
  ) => void
  readonly onTelemetryUpdated: (fps: number, drawCalls: number) => void
}

interface ActiveVehicleUnit {
  readonly id: string
  readonly kind: 'transfer' | 'urgent-support' | 'urban-delivery'
  readonly routeName: string
  readonly fromHubId: string
  readonly destination: string
  readonly quantity: number
  readonly speedKmh: number
  readonly coordinates: readonly LngLatTuple[]
  readonly phase: number
  readonly ratePerSec: number
}

interface HubMarkerBinding {
  readonly hub: HubConfig
  readonly marker: maplibregl.Marker
  readonly rootEl: HTMLDivElement
  readonly labelEl: HTMLDivElement
}

function buildDarkRasterFallbackStyle(): maplibregl.StyleSpecification {
  return {
    version: 8,
    name: 'CARTO Dark Matter HD Raster Fallback',
    sources: {
      'carto-dark-raster': {
        type: 'raster',
        tiles: [CARTO_DARK_RASTER_TILES],
        tileSize: 256,
        maxzoom: 19,
        attribution: '© OpenStreetMap contributors © CARTO',
      },
    },
    layers: [
      {
        id: 'wms-bg-navy',
        type: 'background',
        paint: {
          'background-color': OCEAN_NAVY_HEX,
        },
      },
      {
        id: 'wms-carto-dark-raster-layer',
        type: 'raster',
        source: 'carto-dark-raster',
        paint: {
          'raster-opacity': 1,
          'raster-fade-duration': 200,
          'raster-brightness-min': 0.08,
          'raster-contrast': 0.2,
        },
      },
    ],
  }
}

function buildWorldMaskGeoJson(
  mapConfig: RegionMapConfig,
): FeatureCollection<Polygon> {
  // RFC 7946: Counter-clockwise global outer ring + clockwise country hole ring(s)
  const worldOuterRing: number[][] = [
    [-180, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ]
  const holes: number[][][] = mapConfig.maskHoles.map((ring) =>
    ring.map(([lng, lat]) => [lng, lat]),
  )
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { role: 'world-mask' },
        geometry: {
          type: 'Polygon',
          coordinates: [worldOuterRing, ...holes],
        },
      },
    ],
  }
}

function buildTacticalGridGeoJson(
  mapConfig: RegionMapConfig,
): FeatureCollection<LineString> {
  const [sw, ne] = mapConfig.maxBounds
  const minLng = sw[0]
  const minLat = sw[1]
  const maxLng = ne[0]
  const maxLat = ne[1]

  // Compute tight theatre frame around the active RegionPack's country maskHoles
  let holeMinLng = Infinity
  let holeMaxLng = -Infinity
  let holeMinLat = Infinity
  let holeMaxLat = -Infinity
  for (const ring of mapConfig.maskHoles) {
    for (const [lng, lat] of ring) {
      if (lng < holeMinLng) holeMinLng = lng
      if (lng > holeMaxLng) holeMaxLng = lng
      if (lat < holeMinLat) holeMinLat = lat
      if (lat > holeMaxLat) holeMaxLat = lat
    }
  }
  const hasHoles = Number.isFinite(holeMinLng)
  const fx0 = hasHoles ? Math.max(minLng + 0.5, holeMinLng - 1.3) : minLng + 0.45
  const fx1 = hasHoles ? Math.min(maxLng - 0.5, holeMaxLng + 1.3) : maxLng - 0.45
  const fy0 = hasHoles ? Math.max(minLat + 0.4, holeMinLat - 0.7) : minLat + 0.38
  const fy1 = hasHoles ? Math.min(maxLat - 0.4, holeMaxLat + 0.65) : maxLat - 0.38

  const features: Feature<LineString>[] = []

  // 1. Subtle 2° x 2° nautical sea-chart graticule spanning the full navigable maxBounds ocean
  const firstLng = Math.ceil(minLng / 2) * 2
  for (let lng = firstLng; lng <= maxLng; lng += 2) {
    features.push({
      type: 'Feature',
      properties: { kind: 'grid' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lng, minLat],
          [lng, maxLat],
        ],
      },
    })
  }

  const firstLat = Math.ceil(minLat / 2) * 2
  for (let lat = firstLat; lat <= maxLat; lat += 2) {
    features.push({
      type: 'Feature',
      properties: { kind: 'grid' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [minLng, lat],
          [maxLng, lat],
        ],
      },
    })
  }

  // 2. Strategy-game tactical theatre border frame snugly wrapping the active country
  features.push({
    type: 'Feature',
    properties: { kind: 'frame' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [fx0, fy0],
        [fx1, fy0],
        [fx1, fy1],
        [fx0, fy1],
        [fx0, fy0],
      ],
    },
  })

  // 3. Four crisp glowing L-shaped tactical corner brackets
  const armLng = 1.25
  const armLat = 0.95
  const corners: readonly number[][][] = [
    // SW
    [
      [fx0, fy0 + armLat],
      [fx0, fy0],
      [fx0 + armLng, fy0],
    ],
    // SE
    [
      [fx1 - armLng, fy0],
      [fx1, fy0],
      [fx1, fy0 + armLat],
    ],
    // NE
    [
      [fx1, fy1 - armLat],
      [fx1, fy1],
      [fx1 - armLng, fy1],
    ],
    // NW
    [
      [fx0 + armLng, fy1],
      [fx0, fy1],
      [fx0, fy1 - armLat],
    ],
  ]

  for (const coords of corners) {
    features.push({
      type: 'Feature',
      properties: { kind: 'corner' },
      geometry: {
        type: 'LineString',
        coordinates: coords,
      },
    })
  }

  return {
    type: 'FeatureCollection',
    features,
  }
}

async function probeStyleUrl(url: string, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController()
  const timerId = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      cache: 'default',
      signal: controller.signal,
    })
    if (!res.ok) {
      return false
    }
    const contentType = res.headers.get('content-type') ?? ''
    if (contentType.includes('json') || contentType.includes('text')) {
      const text = await res.text()
      return text.trim().startsWith('{') && text.includes('"layers"')
    }
    return true
  } catch {
    return false
  } finally {
    window.clearTimeout(timerId)
  }
}

async function resolveBestBasemap(): Promise<ResolvedBasemap> {
  if (await probeStyleUrl(CARTO_DARK_VECTOR_STYLE, STYLE_PROBE_TIMEOUT_MS)) {
    return {
      tier: 'carto-dark-vector',
      style: CARTO_DARK_VECTOR_STYLE,
    }
  }
  if (await probeStyleUrl(OPENFREEMAP_POSITRON_STYLE, STYLE_PROBE_TIMEOUT_MS)) {
    return {
      tier: 'openfreemap-positron-dark',
      style: OPENFREEMAP_POSITRON_STYLE,
    }
  }
  return {
    tier: 'carto-dark-raster',
    style: buildDarkRasterFallbackStyle(),
  }
}

function createTruckArrowSprite(primaryHex: string, glowHex: string): ImageData {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return new ImageData(size, size)
  }

  ctx.clearRect(0, 0, size, size)

  const grad = ctx.createRadialGradient(24, 24, 3, 24, 24, 22)
  grad.addColorStop(0, glowHex)
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)

  ctx.save()
  ctx.translate(24, 24)
  ctx.fillStyle = primaryHex
  ctx.strokeStyle = '#0B1728'
  ctx.lineWidth = 2.2
  ctx.beginPath()
  ctx.moveTo(0, -14)
  ctx.lineTo(10, 11)
  ctx.lineTo(0, 5)
  ctx.lineTo(-10, 11)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()

  ctx.fillStyle = '#FFFFFF'
  ctx.beginPath()
  ctx.arc(0, -9, 2.2, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  return ctx.getImageData(0, 0, size, size)
}

/**
 * Tactical Pure-Region L1 Control Tower powered by MapLibre GL JS:
 * - Driven declaratively by `RegionPack.mapConfig` (center, zoom, maxBounds, maskHoles)
 * - Global inverse ocean mask (`region-world-mask`) erases 100% of foreign land & labels
 * - Strict vertical top-down overview (`pitch: 0, bearing: 0`) with strategy-game 4-edge bounds & 2° nautical grid
 * - High-contrast precision dark maritime theme (navy sea `#0B1728`, slate land `#1E2F44`, NW-lit DEM relief, glowing dual coastlines, warm amber expressways)
 * - Smooth `pitch: 58` 3D city dive into metallic blue-gray extruded Tokyo Bay buildings
 */
export class RegionMapController {
  private readonly container: HTMLElement
  private readonly callbacks: RegionMapCallbacks
  private regionPack: RegionPack
  private readonly hubById = new Map<string, HubConfig>()
  private readonly hubMarkers = new Map<string, HubMarkerBinding>()

  private map: maplibregl.Map | null = null
  private activeTier: BasemapTier = 'carto-dark-vector'
  private styleReady = false
  private rasterFallbackApplied = false
  private visible = true
  private disposed = false
  private isFlyingToHub = false

  private isPlaying = true
  private playbackSpeed = 5
  private elapsedTime = 0
  private selectedHubId: string | null = 'JP-TYO'
  private selectedVehicleId: string | null = null
  private hubTelemetry: Readonly<Record<string, HubNetworkTelemetry>> = {}
  private activeArcs: readonly NetworkCrossHubArc[] = []
  private fleetUnits: ActiveVehicleUnit[] = []
  private latestVehiclePoses = new Map<string, FleetVehicleTelemetry>()

  private rafId: number | null = null
  private lastFrameTime = 0
  private fpsAccum = 0
  private frameCount = 0

  public constructor(
    container: HTMLElement,
    regionPack: RegionPack,
    callbacks: RegionMapCallbacks,
  ) {
    this.container = container
    this.regionPack = regionPack
    this.callbacks = callbacks
    this.indexHubs(regionPack.hubs)

    this.rebuildFleetUnits()
    this.lastFrameTime = performance.now()
    this.startAnimationLoop()
    void this.initializeMap()
  }

  private indexHubs(hubs: readonly HubConfig[]): void {
    this.hubById.clear()
    for (const h of hubs) {
      this.hubById.set(h.hubId, h)
    }
  }

  /**
   * Adapts overview zoom cleanly to viewport height (e.g. 1280x720 laptop screens)
   * so all 5 Japanese hubs (JP-SPK Hokkaido -> JP-FUK Kyushu) stay comfortably
   * clear of TopHudBar and CommandDock without clipping.
   */
  private computeOverviewCamera(): { center: [number, number]; zoom: number; minZoom: number } {
    const cfg = this.regionPack.mapConfig
    const h = this.container.clientHeight || window.innerHeight || 900
    if (h <= 760) {
      const zoomOffset = h <= 730 ? 0.42 : 0.28
      const zoom = Math.max(4.2, Number((cfg.zoom - zoomOffset).toFixed(2)))
      return {
        center: [cfg.center[0], cfg.center[1] + 0.15],
        zoom,
        minZoom: Math.min(cfg.minZoom, zoom - 0.15),
      }
    }
    return {
      center: [cfg.center[0], cfg.center[1]],
      zoom: cfg.zoom,
      minZoom: cfg.minZoom,
    }
  }

  private async initializeMap(): Promise<void> {
    const resolved = await resolveBestBasemap()
    if (this.disposed) {
      return
    }
    this.activeTier = resolved.tier
    this.container.dataset.basemapTier = resolved.tier

    const cfg = this.regionPack.mapConfig
    const overviewCam = this.computeOverviewCamera()
    const map = new maplibregl.Map({
      container: this.container,
      style: resolved.style,
      center: overviewCam.center,
      zoom: overviewCam.zoom,
      minZoom: overviewCam.minZoom,
      maxZoom: cfg.maxZoom,
      pitch: 0,
      bearing: 0,
      maxPitch: 68,
      maxBounds: [
        [cfg.maxBounds[0][0], cfg.maxBounds[0][1]],
        [cfg.maxBounds[1][0], cfg.maxBounds[1][1]],
      ],
      renderWorldCopies: false,
      dragRotate: false,
      touchPitch: false,
      attributionControl: { compact: true },
      canvasContextAttributes: {
        antialias: true,
        preserveDrawingBuffer: true,
      },
    })
    this.map = map

    // Error-isolated handler: never let DEM errors affect basemap; only downgrade to raster on fatal basemap load error
    map.on('error', (event) => {
      if (this.disposed) {
        return
      }
      const raw = event as { sourceId?: string; error?: { message?: string } }
      const sourceId = raw.sourceId ?? ''
      const message = raw.error?.message ?? ''
      if (
        sourceId === 'dem' ||
        message.includes('elevation-tiles-prod') ||
        message.includes('terrarium')
      ) {
        return
      }

      if (!this.styleReady && !this.rasterFallbackApplied && this.activeTier !== 'carto-dark-raster') {
        this.rasterFallbackApplied = true
        this.activeTier = 'carto-dark-raster'
        this.container.dataset.basemapTier = this.activeTier
        map.setStyle(buildDarkRasterFallbackStyle())
      }
    })

    map.on('style.load', () => {
      if (this.disposed) {
        return
      }
      this.styleReady = true
      this.applyTacticalCartographicTheme(map)
      this.installTerrainCoastlinesAndBuildings(map)
      this.installWorldMaskAndTacticalGrid(map)
      this.installTransportLayers(map)
      this.rebuildFleetUnits()
      this.updateHighwayGeoJson()
      this.updateFleetGeoJson()
      map.resize()
      this.emitProjections()
    })

    map.on('move', () => {
      this.emitProjections()
    })

    map.on('click', (event: maplibregl.MapMouseEvent) => {
      if (!this.styleReady) {
        return
      }
      const hits = map.queryRenderedFeatures(event.point, {
        layers: map.getLayer('wms-fleet-trucks-symbol') ? ['wms-fleet-trucks-symbol'] : [],
      })
      if (hits.length > 0 && hits[0]?.properties?.vehicleId) {
        const vehicleId = String(hits[0].properties.vehicleId)
        this.selectedVehicleId = vehicleId
        this.selectedHubId = null
        this.refreshMarkerStyles()
        this.callbacks.onHubSelected(null)
        this.callbacks.onHubProjectionUpdated(null)
        this.emitProjections()
        return
      }

      if (this.selectedVehicleId !== null) {
        this.selectedVehicleId = null
        this.callbacks.onVehicleSelected(null, null)
      }
    })

    this.mountHubMarkers(map)
    if (this.visible) {
      map.resize()
      requestAnimationFrame(() => {
        if (!this.disposed && this.visible) {
          map.resize()
          this.emitProjections()
        }
      })
    }
  }

  /**
   * Rebuilds the national viewport, hard 4-edge bounds, inverse ocean mask, nautical grid,
   * and hub markers when switching active RegionPack (e.g. jp-default -> us-default).
   */
  public setRegionPack(nextPack: RegionPack): void {
    this.regionPack = nextPack
    this.indexHubs(nextPack.hubs)
    if (!this.map) {
      return
    }

    const cfg = nextPack.mapConfig
    this.map.setMinZoom(cfg.minZoom)
    this.map.setMaxZoom(cfg.maxZoom)
    this.map.setMaxBounds([
      [cfg.maxBounds[0][0], cfg.maxBounds[0][1]],
      [cfg.maxBounds[1][0], cfg.maxBounds[1][1]],
    ])

    const maskSrc = this.map.getSource('region-world-mask') as maplibregl.GeoJSONSource | undefined
    maskSrc?.setData(buildWorldMaskGeoJson(cfg))

    const gridSrc = this.map.getSource('game-map-grid') as maplibregl.GeoJSONSource | undefined
    gridSrc?.setData(buildTacticalGridGeoJson(cfg))

    for (const binding of this.hubMarkers.values()) {
      binding.marker.remove()
    }
    this.hubMarkers.clear()
    this.mountHubMarkers(this.map)
    this.flyToJapanOverview()
  }

  /**
   * High-contrast precision dark maritime strategy-map restyling across CARTO Dark Matter & OpenFreeMap Positron:
   * - Navy sea `#0B1728` vs bright slate-blue land `#1E2F44` / pine `#193338` / urban `#273B52`
   * - Warm amber expressways `#F59E0B` visible from zoom 5+, silver-slate arterials, clear city streets
   * - Zero cluttered English country/city text below zoom 9.5; crisp city district/street labels at zoom >= 9.5
   */
  private applyTacticalCartographicTheme(map: maplibregl.Map): void {
    if (this.activeTier === 'carto-dark-raster') {
      return
    }

    const style = map.getStyle()
    const layers = style?.layers ?? []

    for (const layer of layers) {
      const id = layer.id.toLowerCase()
      const sl = ((layer as { 'source-layer'?: string })['source-layer'] ?? '').toLowerCase()

      try {
        if (layer.type === 'background') {
          map.setPaintProperty(layer.id, 'background-color', LAND_SLATE_HEX)
        } else if (layer.type === 'fill') {
          if (id.includes('water') || sl === 'water') {
            map.setPaintProperty(layer.id, 'fill-color', OCEAN_NAVY_HEX)
            map.setPaintProperty(layer.id, 'fill-opacity', 1)
          } else if (
            id.includes('park') ||
            id.includes('wood') ||
            id.includes('forest') ||
            id.includes('nature') ||
            id.includes('landcover')
          ) {
            map.setPaintProperty(layer.id, 'fill-color', PARK_PINE_HEX)
            map.setPaintProperty(layer.id, 'fill-opacity', 0.72)
          } else if (id.includes('building')) {
            map.setPaintProperty(layer.id, 'fill-color', '#2B3F56')
          } else if (id.includes('landuse') || id.includes('residential') || sl === 'landuse') {
            map.setPaintProperty(layer.id, 'fill-color', URBAN_STEEL_HEX)
            map.setPaintProperty(layer.id, 'fill-opacity', 0.78)
          } else {
            map.setPaintProperty(layer.id, 'fill-color', LAND_SLATE_HEX)
          }
        } else if (layer.type === 'line') {
          if (id.includes('boundary_country') || id.includes('admin_0')) {
            map.setLayoutProperty(layer.id, 'visibility', 'none')
          } else if (id.includes('boundary_state') || id.includes('boundary_county') || sl.includes('boundar')) {
            map.setPaintProperty(layer.id, 'line-color', '#38BDF8')
            map.setPaintProperty(layer.id, 'line-opacity', 0.16)
          } else if (id.includes('waterway') || sl === 'water') {
            map.setPaintProperty(layer.id, 'line-color', '#10243C')
          } else if (id.includes('_case')) {
            map.setPaintProperty(layer.id, 'line-color', '#0D1B2E')
            map.setPaintProperty(layer.id, 'line-opacity', 0.65)
          } else if (id.includes('mot') || id.includes('motorway')) {
            map.setPaintProperty(layer.id, 'line-color', '#F59E0B')
            map.setPaintProperty(layer.id, 'line-opacity', 0.68)
            map.setLayerZoomRange(layer.id, 4.7, 24)
          } else if (id.includes('trunk')) {
            map.setPaintProperty(layer.id, 'line-color', '#D97706')
            map.setPaintProperty(layer.id, 'line-opacity', 0.62)
            map.setLayerZoomRange(layer.id, 5.2, 24)
          } else if (id.includes('pri') || id.includes('primary')) {
            map.setPaintProperty(layer.id, 'line-color', '#64748B')
            map.setPaintProperty(layer.id, 'line-opacity', 0.72)
          } else if (id.includes('sec') || id.includes('secondary')) {
            map.setPaintProperty(layer.id, 'line-color', '#475569')
            map.setPaintProperty(layer.id, 'line-opacity', 0.68)
          } else if (id.includes('minor') || id.includes('service') || id.includes('street') || id.includes('road')) {
            map.setPaintProperty(layer.id, 'line-color', '#3B4F66')
            map.setPaintProperty(layer.id, 'line-opacity', 0.68)
          } else if (id.includes('rail')) {
            map.setPaintProperty(layer.id, 'line-color', '#334863')
            map.setPaintProperty(layer.id, 'line-opacity', 0.4)
          }
        } else if (layer.type === 'symbol') {
          if (
            id.includes('country') ||
            id.includes('continent') ||
            id.includes('ocean') ||
            id.includes('sea')
          ) {
            map.setLayoutProperty(layer.id, 'visibility', 'none')
          } else {
            // Suppress cluttered overview English labels; show crisp district & street labels when zoomed into cities
            map.setLayerZoomRange(layer.id, 9.5, 24)
            map.setPaintProperty(layer.id, 'text-color', '#CBD5E1')
            map.setPaintProperty(layer.id, 'text-halo-color', OCEAN_NAVY_HEX)
            map.setPaintProperty(layer.id, 'text-halo-width', 1.4)
          }
        }
      } catch {
        // Ignore immutable or non-applicable paint/layout properties on individual layers
      }
    }
  }

  private installTerrainCoastlinesAndBuildings(map: maplibregl.Map): void {
    const style = map.getStyle()
    const layers = style?.layers ?? []
    const firstSymbolId = layers.find((l: maplibregl.LayerSpecification) => l.type === 'symbol')?.id
    const firstWaterIdx = layers.findIndex(
      (l: maplibregl.LayerSpecification) =>
        l.id.toLowerCase() === 'water' ||
        ((l as { 'source-layer'?: string })['source-layer'] === 'water' && l.type === 'fill'),
    )
    const firstWaterId = firstWaterIdx >= 0 ? layers[firstWaterIdx]?.id : undefined

    // Find the first layer right AFTER water/water_shadow so coastlines & expressways sit cleanly atop sea fill
    let afterWaterId: string | undefined = firstSymbolId
    if (firstWaterIdx >= 0) {
      for (let i = firstWaterIdx + 1; i < layers.length; i += 1) {
        const lid = layers[i]?.id.toLowerCase() ?? ''
        if (!lid.includes('water')) {
          afterWaterId = layers[i]?.id
          break
        }
      }
    }

    // 1. Error-isolated AWS Terrarium DEM elevation + high-relief NW-lit hillshade (sculpted even at pitch: 0!)
    try {
      if (!map.getSource('dem')) {
        map.addSource('dem', {
          type: 'raster-dem',
          tiles: [TERRARIUM_DEM_TILE],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 14,
        })
      }

      if (!map.getLayer('wms-japan-hillshade')) {
        map.addLayer(
          {
            id: 'wms-japan-hillshade',
            type: 'hillshade',
            source: 'dem',
            maxzoom: 12.2,
            paint: {
              'hillshade-exaggeration': 0.85,
              'hillshade-highlight-color': '#7FA6C9',
              'hillshade-shadow-color': '#09121E',
              'hillshade-accent-color': '#2E4A68',
              'hillshade-illumination-direction': 315,
              'hillshade-illumination-anchor': 'map',
            },
          },
          firstWaterId ?? firstSymbolId,
        )
      }

      map.setTerrain({
        source: 'dem',
        exaggeration: 1.5,
      })
    } catch {
      // Silently isolate DEM errors so basemap always renders cleanly
    }

    // Detect active vector source (CARTO 'protomaps' or OpenFreeMap 'openmaptiles')
    let vectorSourceId: string | null = null
    let buildingSourceLayer = 'building'
    let hasEarthLayer = false
    if (style?.sources) {
      for (const [srcId, spec] of Object.entries(style.sources)) {
        if ((spec as { type?: string }).type === 'vector') {
          vectorSourceId = srcId
          break
        }
      }
      for (const layer of layers) {
        const cand = layer as { source?: string; 'source-layer'?: string }
        if (cand.source && cand['source-layer']) {
          const sl = cand['source-layer'].toLowerCase()
          if (sl.includes('building')) {
            vectorSourceId = cand.source
            buildingSourceLayer = cand['source-layer']
          }
          if (sl === 'earth') {
            hasEarthLayer = true
          }
        }
      }
    }

    // 2. Dual-layer glowing coastline rim (4px soft cyan halo + 1.2px crisp sky-blue shoreline)
    if (vectorSourceId && !map.getLayer('wms-coastline-glow')) {
      const coastSourceLayer =
        vectorSourceId === 'protomaps' || hasEarthLayer ? 'earth' : 'water'
      try {
        map.addLayer(
          {
            id: 'wms-coastline-glow',
            type: 'line',
            source: vectorSourceId,
            'source-layer': coastSourceLayer,
            paint: {
              'line-color': '#38BDF8',
              'line-width': 4,
              'line-blur': 2.2,
              'line-opacity': 0.18,
            },
          },
          afterWaterId,
        )
        map.addLayer(
          {
            id: 'wms-coastline-core',
            type: 'line',
            source: vectorSourceId,
            'source-layer': coastSourceLayer,
            paint: {
              'line-color': '#60A5FA',
              'line-width': 1.2,
              'line-opacity': 0.65,
            },
          },
          afterWaterId,
        )
      } catch {
        // Non-fatal if source lacks polygon shoreline layer
      }
    }

    // 3. Dedicated warm-amber Japanese expressway skeleton visible immediately from zoom 4.7+
    if (vectorSourceId === 'protomaps' && !map.getLayer('wms-national-expressways')) {
      try {
        map.addLayer(
          {
            id: 'wms-national-expressways',
            type: 'line',
            source: 'protomaps',
            'source-layer': 'roads',
            minzoom: 4.5,
            maxzoom: 11,
            filter: [
              'any',
              ['==', ['get', 'kind'], 'highway'],
              ['in', ['get', 'kind_detail'], ['literal', ['motorway', 'trunk']]],
            ],
            layout: {
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': [
                'match',
                ['get', 'kind_detail'],
                'trunk',
                '#D97706',
                '#F59E0B',
              ],
              'line-width': ['interpolate', ['linear'], ['zoom'], 4.7, 0.85, 8, 1.5, 10.5, 2.2],
              'line-opacity': 0.65,
            },
          },
          firstSymbolId,
        )
      } catch {
        // Non-fatal
      }
    }

    // 4. Bright metallic blue-gray 3D extruded city buildings (zoom >= 11)
    if (vectorSourceId && !map.getLayer('wms-3d-buildings')) {
      try {
        map.addLayer(
          {
            id: 'wms-3d-buildings',
            source: vectorSourceId,
            'source-layer': buildingSourceLayer,
            type: 'fill-extrusion',
            minzoom: 11,
            filter: [
              'all',
              ['==', ['geometry-type'], 'Polygon'],
              ['>=', ['coalesce', ['get', 'layer'], 0], 0],
            ],
            paint: {
              'fill-extrusion-color': [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'render_height'], ['get', 'height'], 20],
                0,
                '#2B3F56',
                35,
                '#3B5472',
                85,
                '#4B6A8C',
                160,
                '#678CB4',
              ],
              'fill-extrusion-height': [
                'interpolate',
                ['linear'],
                ['zoom'],
                11,
                0,
                12.2,
                ['coalesce', ['get', 'render_height'], ['get', 'height'], 20],
              ],
              'fill-extrusion-base': [
                'coalesce',
                ['get', 'render_min_height'],
                ['get', 'min_height'],
                0,
              ],
              'fill-extrusion-opacity': 0.94,
              'fill-extrusion-vertical-gradient': true,
            },
          },
          firstSymbolId,
        )
      } catch {
        // Graceful skip if raster fallback lacks building polygons
      }
    }
  }

  /**
   * Installs the global inverse ocean mask ABOVE all basemap land/roads/buildings/labels
   * (100% concealing Korea, North Korea, Russia & foreign text), followed by the tactical
   * strategy-game boundary frame and 2° x 2° nautical lat/lon graticule.
   */
  private installWorldMaskAndTacticalGrid(map: maplibregl.Map): void {
    const cfg = this.regionPack.mapConfig

    if (!map.getSource('region-world-mask')) {
      map.addSource('region-world-mask', {
        type: 'geojson',
        data: buildWorldMaskGeoJson(cfg),
      })
      map.addLayer({
        id: 'region-world-mask-fill',
        type: 'fill',
        source: 'region-world-mask',
        paint: {
          'fill-color': OCEAN_NAVY_HEX,
          'fill-opacity': 1,
        },
      })
    }

    if (!map.getSource('game-map-grid')) {
      map.addSource('game-map-grid', {
        type: 'geojson',
        data: buildTacticalGridGeoJson(cfg),
      })

      // Subtle 2° x 2° nautical sea-chart graticule
      map.addLayer({
        id: 'wms-nautical-grid-lines',
        type: 'line',
        source: 'game-map-grid',
        filter: ['==', ['get', 'kind'], 'grid'],
        paint: {
          'line-color': '#38BDF8',
          'line-width': 1,
          'line-opacity': 0.08,
        },
      })

      // Strategy-game 4-edge tactical border frame
      map.addLayer({
        id: 'wms-map-frame-border',
        type: 'line',
        source: 'game-map-grid',
        filter: ['==', ['get', 'kind'], 'frame'],
        paint: {
          'line-color': '#38BDF8',
          'line-width': 1.25,
          'line-opacity': 0.3,
        },
      })

      // Highlighted L-shaped tactical corner brackets
      map.addLayer({
        id: 'wms-map-frame-corners',
        type: 'line',
        source: 'game-map-grid',
        filter: ['==', ['get', 'kind'], 'corner'],
        layout: {
          'line-cap': 'square',
          'line-join': 'miter',
        },
        paint: {
          'line-color': '#38BDF8',
          'line-width': 2.5,
          'line-opacity': 0.85,
        },
      })
    }
  }

  private installTransportLayers(map: maplibregl.Map): void {
    if (!map.hasImage('truck-mint')) {
      map.addImage(
        'truck-mint',
        createTruckArrowSprite('#00E599', 'rgba(0, 229, 153, 0.56)'),
      )
    }
    if (!map.hasImage('truck-orange')) {
      map.addImage(
        'truck-orange',
        createTruckArrowSprite('#FF4D00', 'rgba(255, 77, 0, 0.62)'),
      )
    }
    if (!map.hasImage('van-cyan')) {
      map.addImage(
        'van-cyan',
        createTruckArrowSprite('#38BDF8', 'rgba(56, 189, 248, 0.52)'),
      )
    }

    // 1. Urban Delivery Branches GeoJSON Source & Layer
    const branchFeatures = JAPAN_URBAN_BRANCHES.map((branch) => ({
      type: 'Feature' as const,
      properties: { id: branch.id, hubId: branch.hubId, name: branch.name },
      geometry: {
        type: 'LineString' as const,
        coordinates: branch.coordinates.map(([lon, lat]) => [lon, lat]),
      },
    }))

    if (!map.getSource('wms-urban-branches')) {
      map.addSource('wms-urban-branches', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: branchFeatures },
      })
      map.addLayer({
        id: 'wms-urban-branches-line',
        type: 'line',
        source: 'wms-urban-branches',
        paint: {
          'line-color': '#38BDF8',
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.2, 12, 3.0],
          'line-opacity': 0.56,
          'line-dasharray': [2, 2],
        },
      })
    }

    // 2. Real Japanese Expressways Glowing Trunk Source & Layers
    if (!map.getSource('wms-highways')) {
      map.addSource('wms-highways', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'wms-highways-glow',
        type: 'line',
        source: 'wms-highways',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'status'],
            'urgent',
            '#FF4D00',
            '#00E599',
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 7.0, 10, 12.5],
          'line-opacity': 0.3,
          'line-blur': 4,
        },
      })
      map.addLayer({
        id: 'wms-highways-core',
        type: 'line',
        source: 'wms-highways',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'status'],
            'urgent',
            '#FF4D00',
            '#00E599',
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 2.3, 10, 3.8],
          'line-opacity': 0.94,
        },
      })
    }

    // 3. Moving Fleet Wake Trails Source & Layer
    if (!map.getSource('wms-fleet-trails')) {
      map.addSource('wms-fleet-trails', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'wms-fleet-trails-line',
        type: 'line',
        source: 'wms-fleet-trails',
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'kind'],
            'urgent-support',
            '#FF4D00',
            'urban-delivery',
            '#38BDF8',
            '#00E599',
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3.6, 12, 5.6],
          'line-opacity': 0.82,
        },
      })
    }

    // 4. Moving Fleet Directional Truck Markers Source & Layer
    if (!map.getSource('wms-fleet-trucks')) {
      map.addSource('wms-fleet-trucks', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'wms-fleet-trucks-symbol',
        type: 'symbol',
        source: 'wms-fleet-trucks',
        layout: {
          'icon-image': [
            'match',
            ['get', 'kind'],
            'urgent-support',
            'truck-orange',
            'urban-delivery',
            'van-cyan',
            'truck-mint',
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 4.5, 0.65, 10, 0.88, 14, 1.02],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      })

      map.on('mouseenter', 'wms-fleet-trucks-symbol', () => {
        map.getCanvas().style.cursor = 'pointer'
      })
      map.on('mouseleave', 'wms-fleet-trucks-symbol', () => {
        map.getCanvas().style.cursor = ''
      })
    }
  }

  private mountHubMarkers(map: maplibregl.Map): void {
    for (const hub of this.regionPack.hubs) {
      const rootEl = document.createElement('div')
      // Stagger Nagoya & Fukuoka above beacon (prevents Osaka overlap & clears bottom CommandDock on 1280x720)
      const labelPosClass =
        hub.hubId === 'JP-NGO' || hub.hubId === 'JP-FUK'
          ? ' label-top'
          : hub.hubId === 'JP-OSA'
            ? ' label-bottom-left'
            : ''
      rootEl.className = `wms-hub-marker${labelPosClass}`
      rootEl.title = `${hub.name} (${hub.hubId}) — 单击查看遥测，双击飞往并下钻 3D 仓内`

      const pulseEl = document.createElement('div')
      pulseEl.className = 'wms-hub-marker-pulse'

      const coreEl = document.createElement('div')
      coreEl.className = 'wms-hub-marker-core'

      const labelEl = document.createElement('div')
      labelEl.className = 'wms-hub-marker-label'
      labelEl.textContent = `${hub.hubId} · ${hub.tier}`

      rootEl.appendChild(pulseEl)
      rootEl.appendChild(coreEl)
      rootEl.appendChild(labelEl)

      rootEl.addEventListener('click', (event) => {
        event.stopPropagation()
        this.selectedVehicleId = null
        this.callbacks.onVehicleSelected(null, null)
        this.selectedHubId = hub.hubId
        this.refreshMarkerStyles()
        this.callbacks.onHubSelected(hub.hubId)
        this.emitProjections()
      })

      rootEl.addEventListener('dblclick', (event) => {
        event.stopPropagation()
        this.flyToHubAndDrillDown(hub.hubId)
      })

      const marker = new maplibregl.Marker({
        element: rootEl,
        anchor: 'center',
      })
        .setLngLat([hub.coordinates.lon, hub.coordinates.lat])
        .addTo(map)

      this.hubMarkers.set(hub.hubId, { hub, marker, rootEl, labelEl })
    }

    this.refreshMarkerStyles()
  }

  private refreshMarkerStyles(): void {
    for (const [hubId, binding] of this.hubMarkers) {
      const telemetry = this.hubTelemetry[hubId]
      const accent =
        telemetry?.loadStatus === 'critical'
          ? '#FF4D00'
          : telemetry?.loadStatus === 'busy'
            ? '#F59E0B'
            : '#00E599'
      binding.rootEl.style.setProperty('--hub-accent', accent)
      binding.rootEl.classList.toggle('is-selected', hubId === this.selectedHubId)
      const utilPct = telemetry ? `${Math.round(telemetry.slotUtilizationRatio * 100)}%` : ''
      binding.labelEl.textContent = utilPct
        ? `${hubId} · ${utilPct}`
        : `${hubId} · ${binding.hub.tier}`
    }
  }

  private updateHighwayGeoJson(): void {
    if (!this.styleReady || !this.map) {
      return
    }
    const source = this.map.getSource('wms-highways') as maplibregl.GeoJSONSource | undefined
    if (!source) {
      return
    }

    const urgentPairs = new Set<string>()
    for (const arc of this.activeArcs) {
      if (arc.kind === 'urgent-support') {
        urgentPairs.add(`${arc.fromHubId}->${arc.toHubId}`)
        urgentPairs.add(`${arc.toHubId}->${arc.fromHubId}`)
      }
    }

    const features = JAPAN_HIGHWAY_CORRIDORS.filter((h) => h.id !== 'HWY-TOKAIDO-DIRECT').map(
      (hwy) => {
        const fromCrit = this.hubTelemetry[hwy.fromHubId]?.loadStatus === 'critical'
        const toCrit = this.hubTelemetry[hwy.toHubId]?.loadStatus === 'critical'
        const isUrgent =
          urgentPairs.has(`${hwy.fromHubId}->${hwy.toHubId}`) || fromCrit || toCrit
        return {
          type: 'Feature' as const,
          properties: {
            id: hwy.id,
            name: hwy.name,
            code: hwy.code,
            status: isUrgent ? 'urgent' : 'normal',
          },
          geometry: {
            type: 'LineString' as const,
            coordinates: hwy.coordinates.map(([lon, lat]) => [lon, lat]),
          },
        }
      },
    )

    source.setData({ type: 'FeatureCollection', features })
  }

  private rebuildFleetUnits(): void {
    const units: ActiveVehicleUnit[] = []

    for (let i = 0; i < this.activeArcs.length; i += 1) {
      const arc = this.activeArcs[i]!
      const coords = findHighwayCoordinates(arc.fromHubId, arc.toHubId)
      if (!coords) {
        continue
      }
      const toHub = this.hubById.get(arc.toHubId)
      units.push({
        id: `TRK-${arc.arcId}`,
        kind: arc.kind,
        routeName:
          arc.kind === 'urgent-support'
            ? `${arc.fromHubId} → ${arc.toHubId} 跨区急单支援`
            : `${arc.fromHubId} → ${arc.toHubId} 高速干线调拨`,
        fromHubId: arc.fromHubId,
        destination: toHub ? `${toHub.name} (${toHub.hubId})` : arc.toHubId,
        quantity: arc.quantity,
        speedKmh: arc.kind === 'urgent-support' ? 92 : 82,
        coordinates: coords,
        phase: (i * 0.23) % 1,
        ratePerSec: arc.kind === 'urgent-support' ? 0.048 : 0.032,
      })
    }

    if (units.length < 4) {
      const defaults: readonly {
        from: string
        to: string
        kind: 'transfer' | 'urgent-support'
        qty: number
      }[] = [
        { from: 'JP-TYO', to: 'JP-NGO', kind: 'transfer', qty: 36 },
        { from: 'JP-NGO', to: 'JP-OSA', kind: 'transfer', qty: 28 },
        { from: 'JP-OSA', to: 'JP-FUK', kind: 'transfer', qty: 24 },
        { from: 'JP-TYO', to: 'JP-SPK', kind: 'transfer', qty: 32 },
        { from: 'JP-TYO', to: 'JP-OSA', kind: 'urgent-support', qty: 18 },
      ]
      for (let i = 0; i < defaults.length; i += 1) {
        const d = defaults[i]!
        const coords = findHighwayCoordinates(d.from, d.to)
        if (!coords) continue
        const toHub = this.hubById.get(d.to)
        units.push({
          id: `TRK-TRUNK-${i + 1}`,
          kind: d.kind,
          routeName: `${d.from} → ${d.to} 干线班车`,
          fromHubId: d.from,
          destination: toHub ? `${toHub.name} (${toHub.hubId})` : d.to,
          quantity: d.qty,
          speedKmh: d.kind === 'urgent-support' ? 90 : 80,
          coordinates: coords,
          phase: (i * 0.19 + 0.12) % 1,
          ratePerSec: d.kind === 'urgent-support' ? 0.042 : 0.028,
        })
      }
    }

    for (let i = 0; i < JAPAN_URBAN_BRANCHES.length; i += 1) {
      const branch = JAPAN_URBAN_BRANCHES[i]!
      const hubPending = this.hubTelemetry[branch.hubId]?.pendingOrderCount ?? 6
      units.push({
        id: `VAN-${branch.id}`,
        kind: 'urban-delivery',
        routeName: branch.name,
        fromHubId: branch.hubId,
        destination: branch.destinationName,
        quantity: Math.max(4, Math.min(28, hubPending * 2)),
        speedKmh: 54,
        coordinates: branch.coordinates,
        phase: (i * 0.17) % 1,
        ratePerSec: 0.065,
      })
    }

    this.fleetUnits = units
  }

  private updateFleetGeoJson(): void {
    if (!this.styleReady || !this.map) {
      return
    }
    const truckSrc = this.map.getSource('wms-fleet-trucks') as maplibregl.GeoJSONSource | undefined
    const trailSrc = this.map.getSource('wms-fleet-trails') as maplibregl.GeoJSONSource | undefined
    if (!truckSrc || !trailSrc) {
      return
    }

    const speedScale = 0.75 + Math.log2(Math.max(1, this.playbackSpeed)) * 0.45
    const truckFeatures = []
    const trailFeatures = []
    this.latestVehiclePoses.clear()

    for (const unit of this.fleetUnits) {
      const t = (this.elapsedTime * unit.ratePerSec * speedScale + unit.phase) % 1
      const pose = sampleRoutePose(unit.coordinates, t)
      const trailCoords = sliceRouteTrail(
        unit.coordinates,
        t,
        unit.kind === 'urban-delivery' ? 0.22 : 0.085,
      )

      const telemetry: FleetVehicleTelemetry = {
        vehicleId: unit.id,
        kind: unit.kind,
        routeName: unit.routeName,
        fromHubId: unit.fromHubId,
        destination: unit.destination,
        quantity: unit.quantity,
        speedKmh: unit.speedKmh,
        lon: pose.lon,
        lat: pose.lat,
      }
      this.latestVehiclePoses.set(unit.id, telemetry)

      truckFeatures.push({
        type: 'Feature' as const,
        properties: {
          vehicleId: unit.id,
          kind: unit.kind,
          bearing: pose.bearingDeg,
        },
        geometry: {
          type: 'Point' as const,
          coordinates: [pose.lon, pose.lat],
        },
      })

      trailFeatures.push({
        type: 'Feature' as const,
        properties: {
          vehicleId: unit.id,
          kind: unit.kind,
        },
        geometry: {
          type: 'LineString' as const,
          coordinates: trailCoords.map(([lon, lat]) => [lon, lat]),
        },
      })
    }

    truckSrc.setData({ type: 'FeatureCollection', features: truckFeatures })
    trailSrc.setData({ type: 'FeatureCollection', features: trailFeatures })
  }

  private emitProjections(): void {
    if (!this.visible || this.disposed || !this.map) {
      return
    }

    if (this.selectedHubId) {
      this.callbacks.onHubProjectionUpdated(this.projectHubToScreen(this.selectedHubId))
    }

    if (this.selectedVehicleId) {
      const v = this.latestVehiclePoses.get(this.selectedVehicleId) ?? null
      if (v) {
        const pt = this.map.project([v.lon, v.lat])
        this.callbacks.onVehicleSelected(v, { x: pt.x, y: pt.y, visible: true })
      } else {
        this.callbacks.onVehicleSelected(null, null)
      }
    }
  }

  private setOverviewTiltLocked(locked: boolean): void {
    if (!this.map) {
      return
    }
    if (locked) {
      this.map.dragRotate.disable()
      this.map.touchPitch.disable()
    } else {
      this.map.dragRotate.enable()
      this.map.touchPitch.enable()
    }
  }

  public projectHubToScreen(hubId: string): ScreenAnchorProjection | null {
    if (!this.map) {
      return null
    }
    const hub = this.hubById.get(hubId)
    if (!hub) {
      return null
    }
    const pt = this.map.project([hub.coordinates.lon, hub.coordinates.lat])
    const canvas = this.map.getCanvas()
    const w = canvas.clientWidth || 1280
    const h = canvas.clientHeight || 720
    const visible = pt.x >= -60 && pt.x <= w + 60 && pt.y >= -60 && pt.y <= h + 60
    return { x: pt.x, y: pt.y, visible }
  }

  public syncState(
    telemetry: Readonly<Record<string, HubNetworkTelemetry>>,
    arcs: readonly NetworkCrossHubArc[],
    selectedHubId: string | null,
    isPlaying: boolean,
    speed: number,
  ): void {
    this.hubTelemetry = telemetry
    this.activeArcs = arcs
    this.selectedHubId = selectedHubId
    this.isPlaying = isPlaying
    this.playbackSpeed = speed

    this.refreshMarkerStyles()
    this.rebuildFleetUnits()
    this.updateHighwayGeoJson()
    this.emitProjections()
  }

  public focusHub(hubId: string): void {
    const hub = this.hubById.get(hubId)
    if (!hub) {
      return
    }
    this.selectedHubId = hubId
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.refreshMarkerStyles()
    this.setOverviewTiltLocked(false)
    this.map?.flyTo({
      center: [hub.coordinates.lon, hub.coordinates.lat],
      zoom: Math.max(this.map.getZoom(), 11.8),
      pitch: 58,
      bearing: -16,
      duration: 950,
      essential: true,
    })
  }

  /**
   * Returns cleanly to strict vertical top-down strategy overview (`pitch: 0, bearing: 0`)
   * using the active RegionPack's declarative `mapConfig`.
   */
  public flyToJapanOverview(): void {
    this.isFlyingToHub = false
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.setOverviewTiltLocked(true)
    const overviewCam = this.computeOverviewCamera()
    this.map?.setMinZoom(overviewCam.minZoom)
    this.map?.flyTo({
      center: overviewCam.center,
      zoom: overviewCam.zoom,
      pitch: 0,
      bearing: 0,
      duration: 900,
      essential: true,
    })
  }

  /**
   * Unlocks 3D orbit tilt and smoothly dives into the active RegionPack's 3D city focus
   * (Tokyo Bay 3D City at `pitch: 58`, `zoom: 13.8`) to inspect bright 3D buildings & roads.
   */
  public flyToTokyoBayCity(): void {
    this.isFlyingToHub = false
    this.selectedHubId = this.regionPack.hubs[0]?.hubId ?? 'JP-TYO'
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.callbacks.onHubSelected(this.selectedHubId)
    this.refreshMarkerStyles()
    this.setOverviewTiltLocked(false)
    const cfg = this.regionPack.mapConfig
    this.map?.flyTo({
      center: [cfg.cityFocusCenter[0], cfg.cityFocusCenter[1]],
      zoom: cfg.cityFocusZoom,
      pitch: 58,
      bearing: -20,
      duration: 1200,
      essential: true,
    })
  }

  /**
   * Executes a cinematic flyTo dive into the hub's real 3D extruded port city
   * before seamlessly transitioning to the L2 Three.js 3D Warehouse Digital Twin.
   */
  public flyToHubAndDrillDown(hubId: string): void {
    const hub = this.hubById.get(hubId)
    if (!hub || this.isFlyingToHub) {
      return
    }
    if (!this.map) {
      this.callbacks.onHubDrillDown(hubId)
      return
    }

    this.isFlyingToHub = true
    this.selectedHubId = null
    this.selectedVehicleId = null
    this.callbacks.onHubProjectionUpdated(null)
    this.callbacks.onVehicleSelected(null, null)
    this.setOverviewTiltLocked(false)

    const finishDive = (): void => {
      if (!this.isFlyingToHub || this.disposed) {
        return
      }
      this.isFlyingToHub = false
      this.callbacks.onHubDrillDown(hubId)
    }

    this.map.once('moveend', finishDive)
    window.setTimeout(finishDive, 1750)

    this.map.flyTo({
      center: [hub.coordinates.lon, hub.coordinates.lat],
      zoom: 14.5,
      pitch: 58,
      bearing: -22,
      duration: 1450,
      essential: true,
    })
  }

  public resetOverviewCamera(): void {
    this.flyToJapanOverview()
  }

  public setVisible(isVisible: boolean): void {
    this.visible = isVisible
    if (isVisible && !this.disposed && this.map) {
      this.map.resize()
      this.lastFrameTime = performance.now()
      requestAnimationFrame(() => {
        if (!this.disposed && this.visible && this.map) {
          this.map.resize()
          this.emitProjections()
        }
      })
    }
  }

  public capturePngDataUrl(): string {
    if (!this.map) {
      return ''
    }
    this.map.triggerRepaint()
    return this.map.getCanvas().toDataURL('image/png')
  }

  private startAnimationLoop(): void {
    const tick = (now: number): void => {
      if (this.disposed) {
        return
      }
      this.rafId = requestAnimationFrame(tick)

      if (!this.visible) {
        this.lastFrameTime = now
        return
      }

      const dt = Math.min(0.1, Math.max(0.001, (now - this.lastFrameTime) / 1000))
      this.lastFrameTime = now

      if (this.isPlaying && this.styleReady) {
        this.elapsedTime += dt
        this.updateFleetGeoJson()
        if (this.selectedVehicleId) {
          this.emitProjections()
        }
      }

      this.fpsAccum += dt
      this.frameCount += 1
      if (this.fpsAccum >= 0.3) {
        const fps = Math.round(this.frameCount / this.fpsAccum)
        const layerCount = this.styleReady ? 14 : 0
        this.callbacks.onTelemetryUpdated(fps, layerCount)
        this.fpsAccum = 0
        this.frameCount = 0
      }
    }

    this.rafId = requestAnimationFrame(tick)
  }

  public dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    for (const binding of this.hubMarkers.values()) {
      binding.marker.remove()
    }
    this.hubMarkers.clear()
    this.map?.remove()
    this.map = null
  }
}
