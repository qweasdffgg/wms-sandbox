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
import type { HubConfig } from '@/engine/types'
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

const JAPAN_OVERVIEW_CAMERA = {
  center: [137.4, 37.6] as [number, number],
  zoom: 5.1,
  pitch: 38,
  bearing: 0,
}

const TOKYO_BAY_CITY_CAMERA = {
  center: [139.7745, 35.6192] as [number, number],
  zoom: 13.8,
  pitch: 60,
  bearing: -20,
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
        id: 'wms-bg-obsidian',
        type: 'background',
        paint: {
          'background-color': '#0B0C0E',
        },
      },
      {
        id: 'wms-carto-dark-raster-layer',
        type: 'raster',
        source: 'carto-dark-raster',
        paint: {
          'raster-opacity': 1,
          'raster-fade-duration': 200,
        },
      },
    ],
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
  // Tier 1: Native CARTO Dark Matter vector style (coastlines, highways, roads & buildings)
  if (await probeStyleUrl(CARTO_DARK_VECTOR_STYLE, STYLE_PROBE_TIMEOUT_MS)) {
    return {
      tier: 'carto-dark-vector',
      style: CARTO_DARK_VECTOR_STYLE,
    }
  }

  // Tier 2: OpenFreeMap Positron vector style (restyled dark industrial in style.load)
  if (await probeStyleUrl(OPENFREEMAP_POSITRON_STYLE, STYLE_PROBE_TIMEOUT_MS)) {
    return {
      tier: 'openfreemap-positron-dark',
      style: OPENFREEMAP_POSITRON_STYLE,
    }
  }

  // Tier 3: Guaranteed HD dark raster tile fallback (never black screen)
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

  // Soft radial beacon aura
  const grad = ctx.createRadialGradient(24, 24, 3, 24, 24, 22)
  grad.addColorStop(0, glowHex)
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)

  // Sharp directional transport truck chevron pointing North (0 deg bearing)
  ctx.save()
  ctx.translate(24, 24)
  ctx.fillStyle = primaryHex
  ctx.strokeStyle = '#0B0C0E'
  ctx.lineWidth = 2.2
  ctx.beginPath()
  ctx.moveTo(0, -14)
  ctx.lineTo(10, 11)
  ctx.lineTo(0, 5)
  ctx.lineTo(-10, 11)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()

  // Bright headlight dot at nose
  ctx.fillStyle = '#FFFFFF'
  ctx.beginPath()
  ctx.arc(0, -9, 2.1, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  return ctx.getImageData(0, 0, size, size)
}

/**
 * V2 L1 Real Japan 3D Control Tower powered by MapLibre GL JS:
 * - Vite-bundled MapLibre v6 module worker (zero 404/504 worker failures)
 * - Pre-probed 3-tier basemap resilience (CARTO Dark Vector -> OpenFreeMap Darkened -> CARTO Dark Raster)
 * - Real 3D extruded city buildings (fill-extrusion at zoom >= 11)
 * - Error-isolated AWS Terrarium DEM elevation relief + hillshade
 * - Real Japanese expressways (Tomei, Meishin, Sanyo, Tohoku/Seikan/Do-o) & urban delivery branches
 * - Live animated transport fleet with directional sprites, wake trails & click inspection
 */
export class RegionMapController {
  private readonly container: HTMLElement
  private readonly callbacks: RegionMapCallbacks
  private readonly hubs: readonly HubConfig[]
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
    hubs: readonly HubConfig[],
    callbacks: RegionMapCallbacks,
  ) {
    this.container = container
    this.hubs = hubs
    this.callbacks = callbacks
    for (const h of hubs) {
      this.hubById.set(h.hubId, h)
    }

    this.rebuildFleetUnits()
    this.lastFrameTime = performance.now()
    this.startAnimationLoop()
    void this.initializeMap()
  }

  private async initializeMap(): Promise<void> {
    const resolved = await resolveBestBasemap()
    if (this.disposed) {
      return
    }
    this.activeTier = resolved.tier
    this.container.dataset.basemapTier = resolved.tier

    const map = new maplibregl.Map({
      container: this.container,
      style: resolved.style,
      center: JAPAN_OVERVIEW_CAMERA.center,
      zoom: JAPAN_OVERVIEW_CAMERA.zoom,
      pitch: JAPAN_OVERVIEW_CAMERA.pitch,
      bearing: JAPAN_OVERVIEW_CAMERA.bearing,
      maxPitch: 72,
      minZoom: 4.1,
      maxZoom: 17.8,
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
      if (this.activeTier === 'openfreemap-positron-dark') {
        this.applyDarkIndustrialTheme(map)
      }
      this.installTerrainAndBuildings(map)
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
   * Restyles OpenFreeMap Positron vector layers into dark obsidian industrial palette
   * when Tier 2 fallback is active.
   */
  private applyDarkIndustrialTheme(map: maplibregl.Map): void {
    const style = map.getStyle()
    const layers = style?.layers ?? []
    for (const layer of layers) {
      const id = layer.id.toLowerCase()
      try {
        if (layer.type === 'background') {
          map.setPaintProperty(layer.id, 'background-color', '#0B0E14')
        } else if (layer.type === 'fill') {
          if (id.includes('water')) {
            map.setPaintProperty(layer.id, 'fill-color', '#080D16')
          } else if (id.includes('park') || id.includes('wood') || id.includes('green')) {
            map.setPaintProperty(layer.id, 'fill-color', '#10181C')
          } else if (id.includes('building')) {
            map.setPaintProperty(layer.id, 'fill-color', '#1A202B')
          } else {
            map.setPaintProperty(layer.id, 'fill-color', '#131720')
          }
        } else if (layer.type === 'line') {
          if (id.includes('water')) {
            map.setPaintProperty(layer.id, 'line-color', '#0E1929')
          } else if (id.includes('motorway') || id.includes('trunk')) {
            map.setPaintProperty(layer.id, 'line-color', '#334155')
          } else if (id.includes('boundary')) {
            map.setPaintProperty(layer.id, 'line-color', '#2B3548')
          } else {
            map.setPaintProperty(layer.id, 'line-color', '#212936')
          }
        } else if (layer.type === 'symbol') {
          map.setPaintProperty(layer.id, 'text-color', '#9CA3AF')
          map.setPaintProperty(layer.id, 'text-halo-color', '#0B0C0E')
        }
      } catch {
        // Ignore immutable or non-applicable paint properties on individual layers
      }
    }
  }

  private installTerrainAndBuildings(map: maplibregl.Map): void {
    const style = map.getStyle()
    const layers = style?.layers ?? []
    const firstSymbolId = layers.find((l: maplibregl.LayerSpecification) => l.type === 'symbol')?.id
    // Place mountain hillshade BELOW water/roads/buildings so ocean bays and urban streets are never veiled
    const firstWaterId = layers.find(
      (l: maplibregl.LayerSpecification) =>
        l.id.toLowerCase().includes('water') ||
        (l as { 'source-layer'?: string })['source-layer'] === 'water',
    )?.id

    // 1. Error-isolated AWS Terrarium DEM elevation source + hillshade + 3D terrain relief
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
              'hillshade-shadow-color': '#05070B',
              'hillshade-highlight-color': '#384863',
              'hillshade-accent-color': '#1F2A3C',
              'hillshade-exaggeration': 0.52,
            },
          },
          firstWaterId ?? firstSymbolId,
        )
      }

      map.setTerrain({
        source: 'dem',
        exaggeration: 1.6,
      })
    } catch {
      // Silently isolate DEM errors so basemap always renders cleanly
    }

    // Subtle urban road legibility boost on CARTO Dark Matter so Tokyo Bay expressways & streets pop clearly
    if (this.activeTier === 'carto-dark-vector') {
      for (const layer of layers) {
        if (layer.type !== 'line') continue
        const id = layer.id.toLowerCase()
        try {
          if (id.includes('road_mot_fill') || id.includes('road_trunk_fill')) {
            map.setPaintProperty(layer.id, 'line-color', '#475569')
          } else if (id.includes('road_pri_fill') || id.includes('road_sec_fill')) {
            map.setPaintProperty(layer.id, 'line-color', '#334155')
          } else if (id.includes('road_minor_fill')) {
            map.setPaintProperty(layer.id, 'line-color', '#243042')
          }
        } catch {
          // Ignore non-applicable road layers
        }
      }
    }

    // 2. Real 3D extruded city buildings (auto-detect vector building source in CARTO Protomaps / OpenFreeMap)
    if (!map.getLayer('wms-3d-buildings') && style?.sources) {
      let buildingSourceId: string | null = null
      let buildingSourceLayer = 'building'

      for (const layer of layers) {
        const candidate = layer as {
          source?: string
          'source-layer'?: string
        }
        if (
          candidate.source &&
          candidate['source-layer'] &&
          candidate['source-layer'].toLowerCase().includes('building')
        ) {
          buildingSourceId = candidate.source
          buildingSourceLayer = candidate['source-layer']
          break
        }
      }

      if (buildingSourceId) {
        try {
          map.addLayer(
            {
              id: 'wms-3d-buildings',
              source: buildingSourceId,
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
                  '#242D3B',
                  30,
                  '#334155',
                  75,
                  '#475D7C',
                  150,
                  '#6480A8',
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
                'fill-extrusion-opacity': 0.92,
                'fill-extrusion-vertical-gradient': true,
              },
            },
            firstSymbolId,
          )
        } catch {
          // Graceful skip if style lacks vector building footprints
        }
      }
    }
  }

  private installTransportLayers(map: maplibregl.Map): void {
    // Register crisp directional truck arrow sprites
    if (!map.hasImage('truck-mint')) {
      map.addImage(
        'truck-mint',
        createTruckArrowSprite('#00E599', 'rgba(0, 229, 153, 0.52)'),
      )
    }
    if (!map.hasImage('truck-orange')) {
      map.addImage(
        'truck-orange',
        createTruckArrowSprite('#FF4D00', 'rgba(255, 77, 0, 0.58)'),
      )
    }
    if (!map.hasImage('van-cyan')) {
      map.addImage(
        'van-cyan',
        createTruckArrowSprite('#38BDF8', 'rgba(56, 189, 248, 0.48)'),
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
          'line-opacity': 0.52,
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
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 6.5, 10, 12],
          'line-opacity': 0.28,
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
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 2.2, 10, 3.8],
          'line-opacity': 0.92,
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
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 12, 5.5],
          'line-opacity': 0.78,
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
          'icon-size': ['interpolate', ['linear'], ['zoom'], 4.5, 0.62, 10, 0.85, 14, 1.0],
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
    for (const hub of this.hubs) {
      const rootEl = document.createElement('div')
      rootEl.className = 'wms-hub-marker'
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

      // MapLibre standard [lng, lat] with exact center anchor on the 24x24 beacon core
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

    // 1. Live inter-hub highway semi-trucks directly mapped from Worker activeArcs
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

    // Ensure baseline trunk expressway fleet is visible even before transfers spawn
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

    // 2. Urban delivery vans running real port -> city arterial branches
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
    this.map?.flyTo({
      center: [hub.coordinates.lon, hub.coordinates.lat],
      zoom: Math.max(this.map.getZoom(), 11.4),
      pitch: 56,
      bearing: -16,
      duration: 950,
      essential: true,
    })
  }

  public flyToJapanOverview(): void {
    this.isFlyingToHub = false
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.map?.flyTo({
      center: JAPAN_OVERVIEW_CAMERA.center,
      zoom: JAPAN_OVERVIEW_CAMERA.zoom,
      pitch: JAPAN_OVERVIEW_CAMERA.pitch,
      bearing: JAPAN_OVERVIEW_CAMERA.bearing,
      duration: 950,
      essential: true,
    })
  }

  public flyToTokyoBayCity(): void {
    this.isFlyingToHub = false
    this.selectedHubId = 'JP-TYO'
    this.selectedVehicleId = null
    this.callbacks.onVehicleSelected(null, null)
    this.callbacks.onHubSelected('JP-TYO')
    this.refreshMarkerStyles()
    this.map?.flyTo({
      center: TOKYO_BAY_CITY_CAMERA.center,
      zoom: TOKYO_BAY_CITY_CAMERA.zoom,
      pitch: TOKYO_BAY_CITY_CAMERA.pitch,
      bearing: TOKYO_BAY_CITY_CAMERA.bearing,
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
      pitch: 62,
      bearing: -22,
      duration: 1500,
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
        const layerCount = this.styleReady ? 12 : 0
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
