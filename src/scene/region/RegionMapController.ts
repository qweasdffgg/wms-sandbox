import type { Feature, FeatureCollection, LineString, Point, Polygon } from 'geojson'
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
const PARK_PINE_HEX = '#1B353E'
const URBAN_STEEL_HEX = '#263B54'

// Unified restrained architectural tactical palette
const EMERALD_HEX = '#10B981'
const EMERALD_BRIGHT_HEX = '#34D399'
const EMERALD_PULSE_HEX = '#A7F3D0'
const AMBER_HEX = '#F59E0B'
const AMBER_PULSE_HEX = '#FDE68A'
const ICE_BLUE_HEX = '#38BDF8'
const ICE_BRIGHT_HEX = '#E0F2FE'
const CRITICAL_RED_HEX = '#EF4444'
const CRITICAL_PULSE_HEX = '#FCA5A5'

const FLEET_GEOJSON_MIN_INTERVAL_MS = 13.5
const PULSE_PAINT_MIN_INTERVAL_MS = 32

type CorridorVisualStatus = 'normal' | 'active' | 'urgent' | 'critical'

interface PrebuiltCorridor {
  readonly id: string
  readonly name: string
  readonly code: string
  readonly fromHubId: string
  readonly toHubId: string
  readonly mutableCoords: [number, number][]
}

const NATIONAL_CORRIDORS: readonly PrebuiltCorridor[] = JAPAN_HIGHWAY_CORRIDORS.filter(
  (h) => h.id !== 'HWY-TOKAIDO-DIRECT',
).map((h) => ({
  id: h.id,
  name: h.name,
  code: h.code,
  fromHubId: h.fromHubId,
  toHubId: h.toHubId,
  mutableCoords: h.coordinates.map(([lon, lat]): [number, number] => [lon, lat]),
}))

const URBAN_BRANCHES_GEOJSON: FeatureCollection<LineString> = {
  type: 'FeatureCollection',
  features: JAPAN_URBAN_BRANCHES.map((branch) => ({
    type: 'Feature' as const,
    properties: { id: branch.id, hubId: branch.hubId, name: branch.name },
    geometry: {
      type: 'LineString' as const,
      coordinates: branch.coordinates.map(([lon, lat]) => [lon, lat]),
    },
  })),
}

const SCHEDULED_TRUNK_SHUTTLES: readonly {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly qty: number
  readonly initialPhase: number
}[] = [
  { id: 'TRK-TRUNK-1', from: 'JP-TYO', to: 'JP-NGO', qty: 36, initialPhase: 0.14 },
  { id: 'TRK-TRUNK-2', from: 'JP-NGO', to: 'JP-OSA', qty: 28, initialPhase: 0.37 },
  { id: 'TRK-TRUNK-3', from: 'JP-OSA', to: 'JP-FUK', qty: 24, initialPhase: 0.61 },
  { id: 'TRK-TRUNK-4', from: 'JP-TYO', to: 'JP-SPK', qty: 32, initialPhase: 0.83 },
]

function deterministicPhase(key: string): number {
  let hash = 2166136261
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return ((hash >>> 0) % 997) / 997
}

function markCorridorPair(set: Set<string>, fromId: string, toId: string): void {
  set.add(`${fromId}->${toId}`)
  set.add(`${toId}->${fromId}`)
  // Tokaido Direct (TYO <-> OSA) physically traverses Tomei (TYO <-> NGO) + Meishin (NGO <-> OSA)
  if (
    (fromId === 'JP-TYO' && toId === 'JP-OSA') ||
    (fromId === 'JP-OSA' && toId === 'JP-TYO')
  ) {
    set.add('JP-TYO->JP-NGO')
    set.add('JP-NGO->JP-TYO')
    set.add('JP-NGO->JP-OSA')
    set.add('JP-OSA->JP-NGO')
  }
}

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
  readonly progressKey: string
  readonly kind: 'transfer' | 'urgent-support' | 'urban-delivery'
  readonly routeName: string
  readonly fromHubId: string
  readonly destination: string
  readonly quantity: number
  readonly speedKmh: number
  readonly coordinates: readonly LngLatTuple[]
  readonly ratePerSec: number
}

interface ActiveCorridorFlow {
  readonly key: string
  readonly status: 'active' | 'urgent' | 'critical'
  readonly coordinates: readonly LngLatTuple[]
  readonly ratePerSec: number
}

interface HubMarkerBinding {
  readonly hub: HubConfig
  readonly marker: maplibregl.Marker
  readonly rootEl: HTMLDivElement
  readonly labelEl: HTMLDivElement
  lastAccent: string
  lastLabel: string
  lastSelected: boolean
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

function createTruckArrowSprite(
  primaryHex: string,
  highlightHex: string,
  glowHex: string,
): ImageData {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return new ImageData(size, size)
  }

  ctx.clearRect(0, 0, size, size)

  const grad = ctx.createRadialGradient(24, 24, 3, 24, 24, 21)
  grad.addColorStop(0, glowHex)
  grad.addColorStop(0.6, 'rgba(11, 23, 40, 0.08)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)

  ctx.save()
  ctx.translate(24, 24)
  ctx.fillStyle = primaryHex
  ctx.strokeStyle = OCEAN_NAVY_HEX
  ctx.lineWidth = 2.2
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(0, -14)
  ctx.lineTo(10, 11)
  ctx.lineTo(0, 5.5)
  ctx.lineTo(-10, 11)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()

  // Crisp inner directional spine for crisp legibility over dark ocean & slate terrain
  ctx.strokeStyle = highlightHex
  ctx.lineWidth = 1.6
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(0, -8.5)
  ctx.lineTo(0, 2.5)
  ctx.stroke()

  ctx.fillStyle = '#FFFFFF'
  ctx.beginPath()
  ctx.arc(0, -9.5, 2.0, 0, Math.PI * 2)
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
  private pendingDiveHubId: string | null = null
  private pendingDiveTimeoutId: number | null = null
  private pendingDiveMoveEndHandler: (() => void) | null = null
  private diveToken = 0

  private isPlaying = true
  private playbackSpeed = 5
  private elapsedTime = 0
  private selectedHubId: string | null = 'JP-TYO'
  private selectedVehicleId: string | null = null
  private hubTelemetry: Readonly<Record<string, HubNetworkTelemetry>> = {}
  private activeArcs: readonly NetworkCrossHubArc[] = []
  private fleetUnits: ActiveVehicleUnit[] = []
  private activeCorridorFlows: ActiveCorridorFlow[] = []
  private readonly vehicleProgress = new Map<string, number>()
  private readonly corridorFlowProgress = new Map<string, number>()
  private latestVehiclePoses = new Map<string, FleetVehicleTelemetry>()
  private lastHighwayStatusSignature = ''
  private hasActivePulsingCorridors = false
  private stateDirtyWhileHidden = false
  private installedLayerCount = 15

  private rafId: number | null = null
  private lastFrameTime = 0
  private lastFleetPushMs = 0
  private lastPulseUpdateMs = 0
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
      const zoomOffset = h <= 730 ? 0.37 : 0.25
      const zoom = Math.max(4.25, Number((cfg.zoom - zoomOffset).toFixed(2)))
      return {
        center: [cfg.center[0], cfg.center[1] + 0.1],
        zoom,
        minZoom: Math.min(cfg.minZoom, Math.max(4.25, Number((zoom - 0.13).toFixed(2)))),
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
        sourceId === 'dem-hillshade' ||
        sourceId === 'dem-terrain' ||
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
      this.lastHighwayStatusSignature = ''
      this.applyTacticalCartographicTheme(map)
      this.installTerrainCoastlinesAndBuildings(map)
      this.installWorldMaskAndTacticalGrid(map)
      this.installTransportLayers(map)
      this.rebuildFleetUnits()
      this.updateHighwayGeoJson(true)
      this.pushFleetGeoJson()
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
    this.cancelPendingHubDive()
    this.regionPack = nextPack
    this.indexHubs(nextPack.hubs)
    if (!this.map) {
      return
    }

    const cfg = nextPack.mapConfig
    const overviewCam = this.computeOverviewCamera()
    this.map.setMinZoom(overviewCam.minZoom)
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
            map.setPaintProperty(layer.id, 'fill-color', '#263B54')
          } else if (id.includes('landuse') || id.includes('residential') || sl === 'landuse') {
            map.setPaintProperty(layer.id, 'fill-color', URBAN_STEEL_HEX)
            map.setPaintProperty(layer.id, 'fill-opacity', 0.76)
          } else {
            map.setPaintProperty(layer.id, 'fill-color', LAND_SLATE_HEX)
          }
        } else if (layer.type === 'line') {
          if (id.includes('boundary_country') || id.includes('admin_0')) {
            map.setLayoutProperty(layer.id, 'visibility', 'none')
          } else if (id.includes('boundary_state') || id.includes('boundary_county') || sl.includes('boundar')) {
            map.setPaintProperty(layer.id, 'line-color', ICE_BLUE_HEX)
            map.setPaintProperty(layer.id, 'line-opacity', 0.14)
          } else if (id.includes('waterway') || sl === 'water') {
            map.setPaintProperty(layer.id, 'line-color', '#10243C')
          } else if (id.includes('_case')) {
            map.setPaintProperty(layer.id, 'line-color', '#0C192C')
            map.setPaintProperty(layer.id, 'line-opacity', 0.62)
          } else if (id.includes('mot') || id.includes('motorway')) {
            map.setPaintProperty(layer.id, 'line-color', [
              'interpolate',
              ['linear'],
              ['zoom'],
              4.5,
              '#C78C32',
              9.5,
              AMBER_HEX,
            ])
            map.setPaintProperty(layer.id, 'line-opacity', [
              'interpolate',
              ['linear'],
              ['zoom'],
              4.5,
              0.46,
              9.5,
              0.72,
            ])
            map.setLayerZoomRange(layer.id, 4.5, 24)
          } else if (id.includes('trunk')) {
            map.setPaintProperty(layer.id, 'line-color', [
              'interpolate',
              ['linear'],
              ['zoom'],
              5.0,
              '#8E6A3A',
              9.5,
              '#D97706',
            ])
            map.setPaintProperty(layer.id, 'line-opacity', [
              'interpolate',
              ['linear'],
              ['zoom'],
              5.0,
              0.42,
              9.5,
              0.66,
            ])
            map.setLayerZoomRange(layer.id, 5.0, 24)
          } else if (id.includes('pri') || id.includes('primary')) {
            map.setPaintProperty(layer.id, 'line-color', '#64748B')
            map.setPaintProperty(layer.id, 'line-opacity', 0.68)
          } else if (id.includes('sec') || id.includes('secondary')) {
            map.setPaintProperty(layer.id, 'line-color', '#475569')
            map.setPaintProperty(layer.id, 'line-opacity', 0.64)
          } else if (id.includes('minor') || id.includes('service') || id.includes('street') || id.includes('road')) {
            map.setPaintProperty(layer.id, 'line-color', '#344861')
            map.setPaintProperty(layer.id, 'line-opacity', 0.64)
          } else if (id.includes('rail')) {
            map.setPaintProperty(layer.id, 'line-color', '#2E435D')
            map.setPaintProperty(layer.id, 'line-opacity', 0.36)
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

    // 1. Error-isolated AWS Terrarium DEM elevation + high-relief NW-lit hillshade
    // Uses two separate raster-dem sources (`dem-hillshade` & `dem-terrain`) per MapLibre best practice (zero warnings)
    try {
      if (!map.getSource('dem-hillshade')) {
        map.addSource('dem-hillshade', {
          type: 'raster-dem',
          tiles: [TERRARIUM_DEM_TILE],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 14,
        })
      }

      if (!map.getSource('dem-terrain')) {
        map.addSource('dem-terrain', {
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
            source: 'dem-hillshade',
            maxzoom: 12.5,
            paint: {
              'hillshade-exaggeration': [
                'interpolate',
                ['linear'],
                ['zoom'],
                4.2,
                0.88,
                8.5,
                0.72,
                11.2,
                0.24,
                12.4,
                0,
              ],
              'hillshade-highlight-color': '#8BB4D9',
              'hillshade-shadow-color': '#08111E',
              'hillshade-accent-color': '#2B4868',
              'hillshade-illumination-direction': 315,
              'hillshade-illumination-anchor': 'map',
            },
          },
          firstWaterId ?? firstSymbolId,
        )
      }

      map.setTerrain({
        source: 'dem-terrain',
        exaggeration: 1.45,
      })

      // Match 3D extrusion lighting azimuth (315° NW) to DEM hillshade illumination
      map.setLight({
        anchor: 'map',
        color: '#DCEEFF',
        intensity: 0.48,
        position: [1.35, 315, 42],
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

    // 2. Zoom-adaptive dual-layer glowing coastline rim (soft ice-blue halo + crisp shoreline core)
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
              'line-color': ICE_BLUE_HEX,
              'line-width': ['interpolate', ['linear'], ['zoom'], 4.3, 4.6, 10, 3.0, 14, 2.0],
              'line-blur': 2.5,
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 4.3, 0.24, 10, 0.16, 14, 0.1],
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
              'line-color': '#7DD3FC',
              'line-width': ['interpolate', ['linear'], ['zoom'], 4.3, 1.15, 10, 1.0, 14, 0.85],
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 4.3, 0.62, 12, 0.44],
            },
          },
          afterWaterId,
        )
      } catch {
        // Non-fatal if source lacks polygon shoreline layer
      }
    }

    // 3. Dedicated Japanese expressway skeleton visible immediately from zoom 4.3+
    if (vectorSourceId === 'protomaps' && !map.getLayer('wms-national-expressways')) {
      try {
        map.addLayer(
          {
            id: 'wms-national-expressways',
            type: 'line',
            source: 'protomaps',
            'source-layer': 'roads',
            minzoom: 4.2,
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
                '#A67B3E',
                '#D99B38',
              ],
              'line-width': ['interpolate', ['linear'], ['zoom'], 4.3, 0.8, 8, 1.45, 10.5, 2.1],
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 4.3, 0.48, 8, 0.62, 10.5, 0.72],
            },
          },
          firstSymbolId,
        )
      } catch {
        // Non-fatal
      }
    }

    // 4. Translucent-metallic architectural 3D extruded city buildings (zoom >= 11, crisp in Tokyo Bay 3D)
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
                '#24364C',
                25,
                '#334D6B',
                65,
                '#47698F',
                120,
                '#628AB5',
                200,
                '#86B4DD',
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
              'fill-extrusion-opacity': 0.82,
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
    if (!map.hasImage('truck-emerald')) {
      map.addImage(
        'truck-emerald',
        createTruckArrowSprite(EMERALD_HEX, EMERALD_PULSE_HEX, 'rgba(16, 185, 129, 0.54)'),
      )
    }
    if (!map.hasImage('truck-amber')) {
      map.addImage(
        'truck-amber',
        createTruckArrowSprite(AMBER_HEX, AMBER_PULSE_HEX, 'rgba(245, 158, 11, 0.58)'),
      )
    }
    if (!map.hasImage('van-ice')) {
      map.addImage(
        'van-ice',
        createTruckArrowSprite(ICE_BLUE_HEX, ICE_BRIGHT_HEX, 'rgba(56, 189, 248, 0.52)'),
      )
    }

    // 1. Urban Delivery Branches GeoJSON Source & Layer (static prebuilt collection)
    if (!map.getSource('wms-urban-branches')) {
      map.addSource('wms-urban-branches', {
        type: 'geojson',
        data: URBAN_BRANCHES_GEOJSON,
      })
      map.addLayer({
        id: 'wms-urban-branches-line',
        type: 'line',
        source: 'wms-urban-branches',
        paint: {
          'line-color': ICE_BLUE_HEX,
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 1.15, 12, 2.8],
          'line-opacity': 0.54,
          'line-dasharray': [2, 2],
        },
      })
    }

    // 2. Real Japanese Expressways Glowing Trunk Source & Layers (diff-gated, zero redundant pushes)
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
            'critical',
            CRITICAL_RED_HEX,
            'urgent',
            AMBER_HEX,
            'active',
            EMERALD_HEX,
            EMERALD_HEX,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.3, 6.5, 10, 12.0],
          'line-opacity': [
            'match',
            ['get', 'status'],
            'critical',
            0.34,
            'urgent',
            0.3,
            'active',
            0.26,
            0.15,
          ],
          'line-blur': 4.5,
        },
      })
      // Subtle GPU-driven breathing pulse halo ONLY along active inter-hub transfer / urgent / critical corridors
      map.addLayer({
        id: 'wms-highways-active-pulse',
        type: 'line',
        source: 'wms-highways',
        filter: ['!=', ['get', 'status'], 'normal'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'status'],
            'critical',
            CRITICAL_RED_HEX,
            'urgent',
            AMBER_HEX,
            EMERALD_BRIGHT_HEX,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.3, 9.5, 10, 15.5],
          'line-opacity': 0.24,
          'line-blur': 6,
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
            'critical',
            CRITICAL_RED_HEX,
            'urgent',
            AMBER_HEX,
            'active',
            EMERALD_BRIGHT_HEX,
            EMERALD_HEX,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.3, 2.2, 10, 3.6],
          'line-opacity': [
            'match',
            ['get', 'status'],
            'normal',
            0.66,
            0.96,
          ],
        },
      })
    }

    // 3. Single Unified Dynamic GeoJSON Source (corridor flow pulses + fleet wake trails + truck sprites)
    // Halves MapLibre GeoJSON worker messages and locks truck sprites & wake trails into the exact same tile frame!
    if (!map.getSource('wms-fleet-dynamic')) {
      map.addSource('wms-fleet-dynamic', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        maxzoom: 16,
        buffer: 32,
        tolerance: 0.4,
      })

      // Subtle directional flow-pulse highlights gliding along active CDC -> RDC/FDC corridors
      map.addLayer({
        id: 'wms-corridor-flow-line',
        type: 'line',
        source: 'wms-fleet-dynamic',
        filter: ['==', ['get', 'featureKind'], 'corridor-flow'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'status'],
            'critical',
            CRITICAL_PULSE_HEX,
            'urgent',
            AMBER_PULSE_HEX,
            EMERALD_PULSE_HEX,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.3, 3.0, 10, 4.8],
          'line-opacity': 0.8,
          'line-blur': 0.8,
        },
      })

      // Moving fleet glowing wake trails
      map.addLayer({
        id: 'wms-fleet-trails-line',
        type: 'line',
        source: 'wms-fleet-dynamic',
        filter: ['==', ['get', 'featureKind'], 'trail'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'kind'],
            'urgent-support',
            AMBER_HEX,
            'urban-delivery',
            ICE_BLUE_HEX,
            EMERALD_HEX,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 3.2, 12, 5.0],
          'line-opacity': 0.78,
          'line-blur': 0.5,
        },
      })

      // Moving fleet directional truck / van markers
      map.addLayer({
        id: 'wms-fleet-trucks-symbol',
        type: 'symbol',
        source: 'wms-fleet-dynamic',
        filter: ['==', ['get', 'featureKind'], 'truck'],
        layout: {
          'icon-image': [
            'match',
            ['get', 'kind'],
            'urgent-support',
            'truck-amber',
            'urban-delivery',
            'van-ice',
            'truck-emerald',
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 4.3, 0.62, 10, 0.86, 14, 1.0],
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

    // Track accurate custom tactical overlay layer count for telemetry badge
    const customLayerIds = [
      'wms-japan-hillshade',
      'wms-coastline-glow',
      'wms-coastline-core',
      'wms-national-expressways',
      'wms-3d-buildings',
      'region-world-mask-fill',
      'wms-nautical-grid-lines',
      'wms-map-frame-border',
      'wms-map-frame-corners',
      'wms-urban-branches-line',
      'wms-highways-glow',
      'wms-highways-active-pulse',
      'wms-highways-core',
      'wms-corridor-flow-line',
      'wms-fleet-trails-line',
      'wms-fleet-trucks-symbol',
    ]
    let count = 0
    for (const lid of customLayerIds) {
      if (map.getLayer(lid)) {
        count += 1
      }
    }
    this.installedLayerCount = count
  }

  private mountHubMarkers(map: maplibregl.Map): void {
    for (const hub of this.regionPack.hubs) {
      const rootEl = document.createElement('div')
      // Stagger Nagoya & Fukuoka above beacon, Osaka bottom-left, Tokyo nudged slightly right:
      // Guarantees zero label overlap or HUD clipping across both 1440×900 and 1280×720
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
      const initialLabel = `${hub.hubId} · ${hub.tier}`
      labelEl.textContent = initialLabel
      if (hub.hubId === 'JP-TYO') {
        labelEl.style.left = 'calc(50% + 10px)'
      }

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

      this.hubMarkers.set(hub.hubId, {
        hub,
        marker,
        rootEl,
        labelEl,
        lastAccent: '',
        lastLabel: initialLabel,
        lastSelected: false,
      })
    }

    this.refreshMarkerStyles()
  }

  private refreshMarkerStyles(): void {
    for (const [hubId, binding] of this.hubMarkers) {
      const telemetry = this.hubTelemetry[hubId]
      const accent =
        telemetry?.loadStatus === 'critical'
          ? CRITICAL_RED_HEX
          : telemetry?.loadStatus === 'busy'
            ? AMBER_HEX
            : EMERALD_HEX
      if (binding.lastAccent !== accent) {
        binding.rootEl.style.setProperty('--hub-accent', accent)
        binding.lastAccent = accent
      }

      const selected = hubId === this.selectedHubId
      if (binding.lastSelected !== selected) {
        binding.rootEl.classList.toggle('is-selected', selected)
        binding.lastSelected = selected
      }

      const utilPct = telemetry ? `${Math.round(telemetry.slotUtilizationRatio * 100)}%` : ''
      const nextLabel = utilPct ? `${hubId} · ${utilPct}` : `${hubId} · ${binding.hub.tier}`
      if (binding.lastLabel !== nextLabel) {
        binding.labelEl.textContent = nextLabel
        binding.lastLabel = nextLabel
      }
    }
  }

  private updateHighwayGeoJson(force = false): void {
    if (!this.styleReady || !this.map) {
      return
    }
    const source = this.map.getSource('wms-highways') as maplibregl.GeoJSONSource | undefined
    if (!source) {
      return
    }

    const urgentPairs = new Set<string>()
    const activeTransferPairs = new Set<string>()
    for (const arc of this.activeArcs) {
      if (arc.kind === 'urgent-support') {
        markCorridorPair(urgentPairs, arc.fromHubId, arc.toHubId)
      } else {
        markCorridorPair(activeTransferPairs, arc.fromHubId, arc.toHubId)
      }
    }

    const statuses: CorridorVisualStatus[] = []
    let signature = ''
    let anyActive = false

    for (let i = 0; i < NATIONAL_CORRIDORS.length; i += 1) {
      const hwy = NATIONAL_CORRIDORS[i]!
      const pairKey = `${hwy.fromHubId}->${hwy.toHubId}`
      const fromCrit = this.hubTelemetry[hwy.fromHubId]?.loadStatus === 'critical'
      const toCrit = this.hubTelemetry[hwy.toHubId]?.loadStatus === 'critical'
      let status: CorridorVisualStatus = 'normal'
      if (fromCrit || toCrit) {
        status = 'critical'
      } else if (urgentPairs.has(pairKey)) {
        status = 'urgent'
      } else if (activeTransferPairs.has(pairKey)) {
        status = 'active'
      }
      statuses.push(status)
      if (status !== 'normal') {
        anyActive = true
      }
      signature += `${i > 0 ? '|' : ''}${hwy.id}:${status}`
    }

    this.hasActivePulsingCorridors = anyActive
    if (!force && signature === this.lastHighwayStatusSignature) {
      return
    }
    this.lastHighwayStatusSignature = signature

    const features: Feature<LineString>[] = NATIONAL_CORRIDORS.map((hwy, idx) => ({
      type: 'Feature',
      properties: {
        id: hwy.id,
        name: hwy.name,
        code: hwy.code,
        status: statuses[idx]!,
      },
      geometry: {
        type: 'LineString',
        coordinates: hwy.mutableCoords,
      },
    }))

    source.setData({ type: 'FeatureCollection', features })
  }

  private ensureVehicleProgress(progressKey: string, defaultPhase: number): void {
    if (!this.vehicleProgress.has(progressKey)) {
      this.vehicleProgress.set(progressKey, defaultPhase)
    }
  }

  private ensureCorridorFlowProgress(flowKey: string, defaultPhase: number): void {
    if (!this.corridorFlowProgress.has(flowKey)) {
      this.corridorFlowProgress.set(flowKey, defaultPhase)
    }
  }

  private rebuildFleetUnits(): void {
    const units: ActiveVehicleUnit[] = []
    const flows: ActiveCorridorFlow[] = []
    const seenFlowKeys = new Set<string>()

    // 1. Live simulator inter-hub transfers & urgent support dispatches
    // Progress is keyed by stable corridor+kind key so 500ms state updates NEVER reset or jump vehicles!
    for (const arc of this.activeArcs) {
      const coords = findHighwayCoordinates(arc.fromHubId, arc.toHubId)
      if (!coords) {
        continue
      }
      const toHub = this.hubById.get(arc.toHubId)
      const progressKey = `ARC:${arc.kind}:${arc.fromHubId}->${arc.toHubId}`
      this.ensureVehicleProgress(progressKey, (deterministicPhase(progressKey) + 0.47) % 1)

      units.push({
        id: `TRK-${arc.arcId}`,
        progressKey,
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
        ratePerSec: arc.kind === 'urgent-support' ? 0.048 : 0.032,
      })

      const flowKey = `FLOW:${arc.kind}:${arc.fromHubId}->${arc.toHubId}`
      if (!seenFlowKeys.has(flowKey)) {
        seenFlowKeys.add(flowKey)
        const fromCrit = this.hubTelemetry[arc.fromHubId]?.loadStatus === 'critical'
        const toCrit = this.hubTelemetry[arc.toHubId]?.loadStatus === 'critical'
        const flowStatus: 'active' | 'urgent' | 'critical' =
          fromCrit || toCrit
            ? 'critical'
            : arc.kind === 'urgent-support'
              ? 'urgent'
              : 'active'
        this.ensureCorridorFlowProgress(flowKey, deterministicPhase(flowKey))
        flows.push({
          key: flowKey,
          status: flowStatus,
          coordinates: coords,
          ratePerSec: arc.kind === 'urgent-support' ? 0.095 : 0.068,
        })
      }
    }

    // 2. Always-on scheduled backbone trunk shuttles across Japan's 4 primary corridors
    // Keeping these continuous prevents sudden disappearance/popping when activeArcs crosses 4
    for (const d of SCHEDULED_TRUNK_SHUTTLES) {
      const coords = findHighwayCoordinates(d.from, d.to)
      if (!coords) {
        continue
      }
      const toHub = this.hubById.get(d.to)
      this.ensureVehicleProgress(d.id, d.initialPhase)
      units.push({
        id: d.id,
        progressKey: d.id,
        kind: 'transfer',
        routeName: `${d.from} → ${d.to} 干线班车`,
        fromHubId: d.from,
        destination: toHub ? `${toHub.name} (${toHub.hubId})` : d.to,
        quantity: d.qty,
        speedKmh: 80,
        coordinates: coords,
        ratePerSec: 0.028,
      })
    }

    // 3. Urban port/CBD distribution vans for all 5 hubs
    for (let i = 0; i < JAPAN_URBAN_BRANCHES.length; i += 1) {
      const branch = JAPAN_URBAN_BRANCHES[i]!
      const hubPending = this.hubTelemetry[branch.hubId]?.pendingOrderCount ?? 6
      const id = `VAN-${branch.id}`
      this.ensureVehicleProgress(id, (i * 0.17 + 0.08) % 1)
      units.push({
        id,
        progressKey: id,
        kind: 'urban-delivery',
        routeName: branch.name,
        fromHubId: branch.hubId,
        destination: branch.destinationName,
        quantity: Math.max(4, Math.min(28, hubPending * 2)),
        speedKmh: 54,
        coordinates: branch.coordinates,
        ratePerSec: 0.065,
      })
    }

    this.fleetUnits = units
    this.activeCorridorFlows = flows
  }

  private advanceFleetProgress(dt: number): void {
    const speedScale = 0.75 + Math.log2(Math.max(1, this.playbackSpeed)) * 0.45

    for (const unit of this.fleetUnits) {
      const prev = this.vehicleProgress.get(unit.progressKey) ?? 0
      let next = prev + dt * unit.ratePerSec * speedScale
      if (next >= 1) {
        next -= Math.floor(next)
      }
      this.vehicleProgress.set(unit.progressKey, next)
    }

    for (const flow of this.activeCorridorFlows) {
      const prev = this.corridorFlowProgress.get(flow.key) ?? 0
      let next = prev + dt * flow.ratePerSec * speedScale
      if (next >= 1) {
        next -= Math.floor(next)
      }
      this.corridorFlowProgress.set(flow.key, next)
    }
  }

  private pushFleetGeoJson(): void {
    if (!this.styleReady || !this.map) {
      return
    }
    const dynamicSrc = this.map.getSource('wms-fleet-dynamic') as
      | maplibregl.GeoJSONSource
      | undefined
    if (!dynamicSrc) {
      return
    }

    const features: Feature<Point | LineString>[] = []
    this.latestVehiclePoses.clear()

    // 1. Directional flow-pulse light dashes along active CDC -> RDC/FDC corridors (2 evenly spaced pulses/corridor)
    for (const flow of this.activeCorridorFlows) {
      const baseT = this.corridorFlowProgress.get(flow.key) ?? 0
      for (let p = 0; p < 2; p += 1) {
        const pulseT = (baseT + p * 0.5) % 1
        const pulseCoords = sliceRouteTrail(flow.coordinates, pulseT, 0.065)
        features.push({
          type: 'Feature',
          properties: {
            featureKind: 'corridor-flow',
            status: flow.status,
          },
          geometry: {
            type: 'LineString',
            coordinates: pulseCoords,
          },
        })
      }
    }

    // 2. Moving vehicles + synchronized glowing wake trails
    for (const unit of this.fleetUnits) {
      const t = this.vehicleProgress.get(unit.progressKey) ?? 0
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

      features.push({
        type: 'Feature',
        properties: {
          featureKind: 'trail',
          vehicleId: unit.id,
          kind: unit.kind,
        },
        geometry: {
          type: 'LineString',
          coordinates: trailCoords,
        },
      })

      features.push({
        type: 'Feature',
        properties: {
          featureKind: 'truck',
          vehicleId: unit.id,
          kind: unit.kind,
          bearing: pose.bearingDeg,
        },
        geometry: {
          type: 'Point',
          coordinates: [pose.lon, pose.lat],
        },
      })
    }

    dynamicSrc.setData({ type: 'FeatureCollection', features })
  }

  /**
   * Immediately cancels any in-flight hub drill-down animation, clearing its safety timeout,
   * detaching its `moveend` listener, halting active camera flight, and resetting dive state.
   */
  public cancelPendingHubDive(): void {
    const wasFlying = this.isFlyingToHub
    this.diveToken += 1
    this.isFlyingToHub = false
    this.pendingDiveHubId = null
    if (this.pendingDiveTimeoutId !== null) {
      window.clearTimeout(this.pendingDiveTimeoutId)
      this.pendingDiveTimeoutId = null
    }
    if (this.pendingDiveMoveEndHandler !== null) {
      this.map?.off('moveend', this.pendingDiveMoveEndHandler)
      this.pendingDiveMoveEndHandler = null
    }
    if (wasFlying) {
      this.map?.stop()
    }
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

    // Defer DOM/GeoJSON updates completely while hidden in L2 Warehouse mode
    if (!this.visible) {
      this.stateDirtyWhileHidden = true
      return
    }

    this.stateDirtyWhileHidden = false
    this.refreshMarkerStyles()
    this.rebuildFleetUnits()
    this.updateHighwayGeoJson()
    if (!this.isPlaying && this.styleReady) {
      this.pushFleetGeoJson()
    }
    this.emitProjections()
  }

  public focusHub(hubId: string): void {
    this.cancelPendingHubDive()
    const hub = this.hubById.get(hubId)
    if (!hub) {
      return
    }
    this.selectedHubId = hubId
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.refreshMarkerStyles()
    this.setOverviewTiltLocked(false)
    this.map?.stop()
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
    this.cancelPendingHubDive()
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.setOverviewTiltLocked(true)
    const overviewCam = this.computeOverviewCamera()
    this.map?.stop()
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
    this.cancelPendingHubDive()
    this.selectedHubId = this.regionPack.hubs[0]?.hubId ?? 'JP-TYO'
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.callbacks.onHubSelected(this.selectedHubId)
    this.refreshMarkerStyles()
    this.setOverviewTiltLocked(false)
    const cfg = this.regionPack.mapConfig
    this.map?.stop()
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
   * Cancels prior timers/moveend hooks cleanly so rapid L1<->L2 toggles can never leak or ghost-trigger.
   */
  public flyToHubAndDrillDown(hubId: string): void {
    const hub = this.hubById.get(hubId)
    if (!hub) {
      return
    }
    if (this.isFlyingToHub && this.pendingDiveHubId === hubId) {
      return
    }
    if (!this.map) {
      this.cancelPendingHubDive()
      this.callbacks.onHubDrillDown(hubId)
      return
    }

    this.cancelPendingHubDive()
    const myToken = this.diveToken
    this.isFlyingToHub = true
    this.pendingDiveHubId = hubId
    this.selectedHubId = null
    this.selectedVehicleId = null
    this.callbacks.onHubProjectionUpdated(null)
    this.callbacks.onVehicleSelected(null, null)
    this.setOverviewTiltLocked(false)

    // Stop any prior camera animation BEFORE binding `moveend` so its cancel cannot fire finishDive early
    this.map.stop()

    const finishDive = (): void => {
      if (myToken !== this.diveToken || !this.isFlyingToHub || this.disposed) {
        return
      }
      this.cancelPendingHubDive()
      this.callbacks.onHubDrillDown(hubId)
    }

    this.pendingDiveMoveEndHandler = finishDive
    this.map.once('moveend', finishDive)
    this.pendingDiveTimeoutId = window.setTimeout(finishDive, 1750)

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
    const wasVisible = this.visible
    this.visible = isVisible

    if (!isVisible) {
      this.cancelPendingHubDive()
      this.map?.stop()
      return
    }

    if (!this.disposed && this.map) {
      const overviewCam = this.computeOverviewCamera()
      this.map.setMinZoom(overviewCam.minZoom)
      this.map.resize()
      this.map.triggerRepaint()
      this.lastFrameTime = performance.now()

      if (this.stateDirtyWhileHidden || !wasVisible) {
        this.stateDirtyWhileHidden = false
        this.refreshMarkerStyles()
        this.rebuildFleetUnits()
        this.updateHighwayGeoJson()
        if (this.styleReady) {
          this.pushFleetGeoJson()
        }
      }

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
        this.advanceFleetProgress(dt)

        // Cap GeoJSON worker updates at ~60 Hz so high-refresh displays never flood MapLibre's worker
        if (now - this.lastFleetPushMs >= FLEET_GEOJSON_MIN_INTERVAL_MS) {
          this.lastFleetPushMs = now
          this.pushFleetGeoJson()
          if (this.selectedVehicleId) {
            this.emitProjections()
          }
        }

        // Smooth GPU-uniform breathing pulse on active CDC -> RDC/FDC corridors (~30 Hz, zero worker cost)
        if (
          this.hasActivePulsingCorridors &&
          this.map &&
          now - this.lastPulseUpdateMs >= PULSE_PAINT_MIN_INTERVAL_MS &&
          this.map.getLayer('wms-highways-active-pulse')
        ) {
          this.lastPulseUpdateMs = now
          const pulseOpacity = 0.18 + 0.16 * (0.5 + 0.5 * Math.sin(this.elapsedTime * 2.4))
          this.map.setPaintProperty('wms-highways-active-pulse', 'line-opacity', pulseOpacity)
        }
      }

      this.fpsAccum += dt
      this.frameCount += 1
      if (this.fpsAccum >= 0.3) {
        const fps = Math.round(this.frameCount / this.fpsAccum)
        const layerCount = this.styleReady ? this.installedLayerCount : 0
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
    this.cancelPendingHubDive()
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
