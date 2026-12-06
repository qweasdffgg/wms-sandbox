import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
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

const PRIMARY_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark'
const FALLBACK_STYLE_URL = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
const TERRARIUM_DEM_TILE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'

const JAPAN_OVERVIEW_CAMERA = {
  center: [137.45, 36.75] as [number, number],
  zoom: 5.25,
  pitch: 54,
  bearing: -10,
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
 * - Zero-API-key dark basemap (OpenFreeMap dark -> Carto Dark Matter fallback)
 * - Real 3D Terrarium DEM elevation relief (Mt. Fuji, Japanese Alps, coastal plains)
 * - Real 3D extruded city buildings (fill-extrusion at zoom >= 11)
 * - Real Japanese expressways (Tomei, Meishin, Sanyo, Tohoku/Seikan) & urban branches
 * - Live animated transport fleet with directional sprites, wake trails & click inspection
 * - Smooth flyTo dive into 3D port buildings before seamless handoff into L2 3D warehouse
 */
export class RegionMapController {
  private readonly map: maplibregl.Map
  private readonly callbacks: RegionMapCallbacks
  private readonly hubs: readonly HubConfig[]
  private readonly hubById = new Map<string, HubConfig>()
  private readonly hubMarkers = new Map<string, HubMarkerBinding>()

  private styleReady = false
  private fallbackApplied = false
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
    this.hubs = hubs
    this.callbacks = callbacks
    for (const h of hubs) {
      this.hubById.set(h.hubId, h)
    }

    this.map = new maplibregl.Map({
      container,
      style: PRIMARY_STYLE_URL,
      center: JAPAN_OVERVIEW_CAMERA.center,
      zoom: JAPAN_OVERVIEW_CAMERA.zoom,
      pitch: JAPAN_OVERVIEW_CAMERA.pitch,
      bearing: JAPAN_OVERVIEW_CAMERA.bearing,
      maxPitch: 72,
      minZoom: 4.1,
      maxZoom: 17.5,
      attributionControl: { compact: true },
      canvasContextAttributes: {
        antialias: true,
        preserveDrawingBuffer: true,
      },
    })

    // Graceful automatic style fallback if primary style host is unreachable
    this.map.on('error', () => {
      if (!this.styleReady && !this.fallbackApplied && !this.disposed) {
        this.fallbackApplied = true
        this.map.setStyle(FALLBACK_STYLE_URL)
      }
    })

    this.map.on('style.load', () => {
      if (this.disposed) {
        return
      }
      this.styleReady = true
      this.installTerrainAndBuildings()
      this.installTransportLayers()
      this.rebuildFleetUnits()
      this.updateHighwayGeoJson()
      this.updateFleetGeoJson()
    })

    this.map.on('move', () => {
      this.emitProjections()
    })

    this.map.on('click', (event: maplibregl.MapMouseEvent) => {
      if (!this.styleReady) {
        return
      }
      const hits = this.map.queryRenderedFeatures(event.point, {
        layers: this.map.getLayer('wms-fleet-trucks-symbol') ? ['wms-fleet-trucks-symbol'] : [],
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

    this.mountHubMarkers()
    this.rebuildFleetUnits()
    this.lastFrameTime = performance.now()
    this.startAnimationLoop()
  }

  private installTerrainAndBuildings(): void {
    // 1. Free public AWS Terrarium DEM elevation terrain
    if (!this.map.getSource('japan-terrarium-dem')) {
      this.map.addSource('japan-terrarium-dem', {
        type: 'raster-dem',
        tiles: [TERRARIUM_DEM_TILE],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 14,
      })
    }

    try {
      this.map.setTerrain({
        source: 'japan-terrarium-dem',
        exaggeration: 1.8,
      })
    } catch {
      // Ignore if WebGL driver restricts float terrain textures
    }

    const style = this.map.getStyle()
    const layers = style?.layers ?? []
    const firstSymbolId = layers.find((l: maplibregl.LayerSpecification) => l.type === 'symbol')?.id

    // Subtle dark topographic hillshade to sculpt Mt. Fuji & Japanese Alps
    if (!this.map.getLayer('wms-japan-hillshade')) {
      try {
        this.map.addLayer(
          {
            id: 'wms-japan-hillshade',
            type: 'hillshade',
            source: 'japan-terrarium-dem',
            paint: {
              'hillshade-shadow-color': '#05070B',
              'hillshade-highlight-color': '#324056',
              'hillshade-accent-color': '#1E293B',
              'hillshade-exaggeration': 0.45,
            },
          },
          firstSymbolId,
        )
      } catch {
        // Non-fatal
      }
    }

    // 2. Real 3D extruded city buildings (visible at city/port zoom >= 11)
    if (!this.map.getLayer('wms-3d-buildings') && style?.sources) {
      let buildingSourceId: string | null = null
      let buildingSourceLayer = 'building'

      // Detect vector source carrying building footprints in OpenFreeMap or Carto styles
      for (const layer of layers) {
        const candidate = layer as {
          source?: string
          'source-layer'?: string
        }
        if (
          candidate.source &&
          candidate['source-layer'] &&
          candidate['source-layer'].includes('building')
        ) {
          buildingSourceId = candidate.source
          buildingSourceLayer = candidate['source-layer']
          break
        }
      }

      if (!buildingSourceId) {
        for (const [srcId, srcSpec] of Object.entries(style.sources)) {
          if ((srcSpec as { type?: string }).type === 'vector') {
            buildingSourceId = srcId
            break
          }
        }
      }

      if (buildingSourceId) {
        try {
          this.map.addLayer(
            {
              id: 'wms-3d-buildings',
              source: buildingSourceId,
              'source-layer': buildingSourceLayer,
              type: 'fill-extrusion',
              minzoom: 11,
              paint: {
                'fill-extrusion-color': [
                  'interpolate',
                  ['linear'],
                  ['coalesce', ['get', 'render_height'], ['get', 'height'], 16],
                  0,
                  '#171C24',
                  40,
                  '#232B3A',
                  120,
                  '#364359',
                ],
                'fill-extrusion-height': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  11,
                  0,
                  12.2,
                  ['coalesce', ['get', 'render_height'], ['get', 'height'], 18],
                ],
                'fill-extrusion-base': [
                  'coalesce',
                  ['get', 'render_min_height'],
                  ['get', 'min_height'],
                  0,
                ],
                'fill-extrusion-opacity': 0.88,
                'fill-extrusion-vertical-gradient': true,
              },
            },
            firstSymbolId,
          )
        } catch {
          // Graceful skip if style lacks building vector tiles
        }
      }
    }
  }

  private installTransportLayers(): void {
    // Register crisp directional truck arrow sprites
    if (!this.map.hasImage('truck-mint')) {
      this.map.addImage(
        'truck-mint',
        createTruckArrowSprite('#00E599', 'rgba(0, 229, 153, 0.52)'),
      )
    }
    if (!this.map.hasImage('truck-orange')) {
      this.map.addImage(
        'truck-orange',
        createTruckArrowSprite('#FF4D00', 'rgba(255, 77, 0, 0.58)'),
      )
    }
    if (!this.map.hasImage('van-cyan')) {
      this.map.addImage(
        'van-cyan',
        createTruckArrowSprite('#38BDF8', 'rgba(56, 189, 248, 0.45)'),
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

    if (!this.map.getSource('wms-urban-branches')) {
      this.map.addSource('wms-urban-branches', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: branchFeatures },
      })
      this.map.addLayer({
        id: 'wms-urban-branches-line',
        type: 'line',
        source: 'wms-urban-branches',
        paint: {
          'line-color': '#38BDF8',
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.0, 12, 2.6],
          'line-opacity': 0.42,
          'line-dasharray': [2, 2],
        },
      })
    }

    // 2. Real Japanese Expressways Glowing Trunk Source & Layers
    if (!this.map.getSource('wms-highways')) {
      this.map.addSource('wms-highways', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      this.map.addLayer({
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
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 6, 10, 12],
          'line-opacity': 0.24,
          'line-blur': 4,
        },
      })
      this.map.addLayer({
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
          'line-width': ['interpolate', ['linear'], ['zoom'], 4.5, 2.0, 10, 3.6],
          'line-opacity': 0.88,
        },
      })
    }

    // 3. Moving Fleet Wake Trails Source & Layer
    if (!this.map.getSource('wms-fleet-trails')) {
      this.map.addSource('wms-fleet-trails', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      this.map.addLayer({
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
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3.2, 12, 5.2],
          'line-opacity': 0.72,
        },
      })
    }

    // 4. Moving Fleet Directional Truck Markers Source & Layer
    if (!this.map.getSource('wms-fleet-trucks')) {
      this.map.addSource('wms-fleet-trucks', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      this.map.addLayer({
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
          'icon-size': ['interpolate', ['linear'], ['zoom'], 4.5, 0.58, 10, 0.82, 14, 0.96],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      })

      this.map.on('mouseenter', 'wms-fleet-trucks-symbol', () => {
        this.map.getCanvas().style.cursor = 'pointer'
      })
      this.map.on('mouseleave', 'wms-fleet-trucks-symbol', () => {
        this.map.getCanvas().style.cursor = ''
      })
    }
  }

  private mountHubMarkers(): void {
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

      const marker = new maplibregl.Marker({
        element: rootEl,
        anchor: 'top',
        offset: [0, -10],
      })
        .setLngLat([hub.coordinates.lon, hub.coordinates.lat])
        .addTo(this.map)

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
    if (!this.styleReady) {
      return
    }
    const source = this.map.getSource('wms-highways') as maplibregl.GeoJSONSource | undefined
    if (!source) {
      return
    }

    // Highlight highway corridors carrying urgent support or touching high-load hubs in international orange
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
      const defaults: readonly { from: string; to: string; kind: 'transfer' | 'urgent-support'; qty: number }[] = [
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
    if (!this.styleReady) {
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
    if (!this.visible || this.disposed) {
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
    this.map.flyTo({
      center: [hub.coordinates.lon, hub.coordinates.lat],
      zoom: Math.max(this.map.getZoom(), 10.8),
      pitch: 58,
      bearing: -16,
      duration: 950,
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
    // Fallback safety timer in case user interrupts camera or map is already zoomed in
    window.setTimeout(finishDive, 1750)

    this.map.flyTo({
      center: [hub.coordinates.lon, hub.coordinates.lat],
      zoom: 14.8,
      pitch: 62,
      bearing: -24,
      duration: 1550,
      essential: true,
    })
  }

  public resetOverviewCamera(): void {
    this.isFlyingToHub = false
    this.map.flyTo({
      center: JAPAN_OVERVIEW_CAMERA.center,
      zoom: JAPAN_OVERVIEW_CAMERA.zoom,
      pitch: JAPAN_OVERVIEW_CAMERA.pitch,
      bearing: JAPAN_OVERVIEW_CAMERA.bearing,
      duration: 900,
      essential: true,
    })
  }

  public setVisible(isVisible: boolean): void {
    this.visible = isVisible
    if (isVisible && !this.disposed) {
      this.map.resize()
      this.lastFrameTime = performance.now()
      this.emitProjections()
    }
  }

  public capturePngDataUrl(): string {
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
    this.map.remove()
  }
}
