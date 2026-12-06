<script setup lang="ts">
import * as THREE from 'three'
import { onMounted, onUnmounted, ref, watch } from 'vue'
import AlgorithmModal from '@/components/AlgorithmModal.vue'
import AnalyticsDrawer from '@/components/AnalyticsDrawer.vue'
import CadRulerOverlay from '@/components/CadRulerOverlay.vue'
import CommandDock from '@/components/CommandDock.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import SpatialHubCallout from '@/components/SpatialHubCallout.vue'
import SpatialSlotCallout from '@/components/SpatialSlotCallout.vue'
import TopHudBar from '@/components/TopHudBar.vue'
import { JP_REGION_PACK } from '@/data/regionJp'
import { MIN_DESKTOP_VIEWPORT_PX } from '@/engine/constants'
import { RegionSceneController } from '@/scene/region/RegionSceneController'
import {
  WarehouseSceneController,
  type SceneSyncPayload,
} from '@/scene/warehouse/WarehouseSceneController'
import { useWmsStore } from '@/stores/wmsStore'
import { exportCanvasPng } from '@/utils/exporter'

const store = useWmsStore()
const viewportRef = ref<HTMLDivElement | null>(null)
const snapshotFileInputRef = ref<HTMLInputElement | null>(null)
const isDraggingJson = ref(false)
const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1280)
const viewportHeight = ref(typeof window !== 'undefined' ? window.innerHeight : 720)

// Single shared WebGLRenderer & unified rAF loop -> 0 WebGL Context leaks on L1 <-> L2 switch
let sharedRenderer: THREE.WebGLRenderer | null = null
let regionController: RegionSceneController | null = null
let warehouseController: WarehouseSceneController | null = null
let resizeObserver: ResizeObserver | null = null
let rafId: number | null = null
let loadedHubId: string | null = null

function buildWarehouseSyncPayload(): SceneSyncPayload {
  return {
    slots: store.hubSlots,
    overlayMode: store.overlayMode,
    skuVelocity: store.skuVelocity,
    getSkuById: store.getSkuById,
    selectedSlotId: store.selectedSlotId,
    visibleLevels: store.visibleLevels,
  }
}

function syncWarehouseRoutes(): void {
  if (!warehouseController) {
    return
  }
  const bench = store.benchmarkResult
  const activeRoute =
    bench?.results[store.pickingAlgorithm].route ?? store.activeWave?.routeResult ?? null
  const baselineRoute = bench?.results['s-shape'].route ?? null
  const showBaseline = store.showBaselineRoute && store.pickingAlgorithm !== 's-shape'
  warehouseController.updateRoutes(activeRoute, baselineRoute, showBaseline)
}

function syncRegionState(): void {
  regionController?.syncState(
    store.hubTelemetry,
    store.activeArcs,
    store.selectedHubId,
    store.isPlaying,
    store.speed,
  )
}

function applyViewLevelActivation(): void {
  const isRegion = store.viewLevel === 'L1_REGION'
  regionController?.setActive(isRegion)
  warehouseController?.setActive(!isRegion)

  if (isRegion) {
    syncRegionState()
  } else if (store.hubTopology && warehouseController) {
    if (loadedHubId !== store.hubTopology.hubId) {
      loadedHubId = store.hubTopology.hubId
      warehouseController.loadHub(store.hubTopology, buildWarehouseSyncPayload())
    }
    warehouseController.setCameraMode(store.cameraMode)
    warehouseController.setCutawayEnabled(store.cutawayEnabled)
    warehouseController.setPerformanceMode(store.performanceMode)
    warehouseController.setPlaybackState(store.isPlaying, store.speed)
    syncWarehouseRoutes()
  }
}

function captureViewportPng(): void {
  if (!sharedRenderer) {
    return
  }
  // Render synchronously right before readback so preserveDrawingBuffer=false never yields a blank PNG
  if (store.viewLevel === 'L1_REGION') {
    regionController?.renderFrame(0)
  } else {
    warehouseController?.renderFrame(0)
  }
  const dataUrl = sharedRenderer.domElement.toDataURL('image/png')
  const tag = store.viewLevel === 'L1_REGION' ? 'L1-JP-REGION' : `L2-${store.activeHubId}`
  exportCanvasPng(dataUrl, `wms-sandbox-${tag}.png`)
  store.notifyToast(`已导出高清视口截图 wms-sandbox-${tag}.png`)
}

function triggerJsonImportDialog(): void {
  snapshotFileInputRef.value?.click()
}

async function handleSnapshotFile(file: File): Promise<void> {
  try {
    const text = await file.text()
    await store.importSnapshotFromText(text)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    store.notifyToast(`快照导入失败：${msg}`)
  }
}

function onSnapshotInputChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) {
    void handleSnapshotFile(file)
  }
  input.value = ''
}

function onDropSnapshot(event: DragEvent): void {
  isDraggingJson.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file && file.name.toLowerCase().endsWith('.json')) {
    void handleSnapshotFile(file)
  }
}

function handleResize(): void {
  viewportWidth.value = window.innerWidth
  viewportHeight.value = window.innerHeight
  if (!viewportRef.value || !sharedRenderer) {
    return
  }
  const w = Math.max(1, viewportRef.value.clientWidth)
  const h = Math.max(1, viewportRef.value.clientHeight)
  sharedRenderer.setSize(w, h)
  regionController?.handleResize()
  warehouseController?.handleResize()
}

onMounted(async () => {
  window.addEventListener('resize', handleResize, { passive: true })

  const container = viewportRef.value
  if (container) {
    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)

    sharedRenderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    })
    sharedRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    sharedRenderer.setSize(width, height)
    sharedRenderer.shadowMap.enabled = false
    sharedRenderer.toneMapping = THREE.ACESFilmicToneMapping
    sharedRenderer.toneMappingExposure = 1.18
    sharedRenderer.outputColorSpace = THREE.SRGBColorSpace
    sharedRenderer.domElement.style.display = 'block'
    sharedRenderer.domElement.style.width = '100%'
    sharedRenderer.domElement.style.height = '100%'
    container.appendChild(sharedRenderer.domElement)

    regionController = new RegionSceneController(
      sharedRenderer,
      container,
      JP_REGION_PACK.hubs,
      JP_REGION_PACK.lanes,
      {
        onHubSelected: (hubId) => {
          store.selectHub(hubId)
        },
        onHubDrillDown: (hubId) => {
          void store.drillDownToHub(hubId)
        },
        onProjectionUpdated: (projection) => {
          store.updateHubProjection(projection)
        },
      },
    )

    warehouseController = new WarehouseSceneController(
      container,
      {
        onSlotSelected: (slotId) => {
          store.selectSlot(slotId)
        },
        onProjectionUpdated: (projection) => {
          store.updateSlotProjection(projection)
        },
        onTelemetryUpdated: (nextFps, nextDrawCalls) => {
          store.updateRenderTelemetry(nextFps, nextDrawCalls)
        },
      },
      sharedRenderer,
    )

    applyViewLevelActivation()

    resizeObserver = new ResizeObserver(() => {
      handleResize()
    })
    resizeObserver.observe(container)

    // Unified single rAF loop for active scene (L1 or L2)
    let lastTime = performance.now()
    let fpsAccum = 0
    let frameCount = 0

    const loop = (now: number): void => {
      rafId = requestAnimationFrame(loop)
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000))
      lastTime = now

      const drawCalls =
        store.viewLevel === 'L1_REGION'
          ? (regionController?.renderFrame(dt) ?? 0)
          : (warehouseController?.renderFrame(dt) ?? 0)

      fpsAccum += dt
      frameCount += 1
      if (fpsAccum >= 0.25) {
        const avgFps = Math.round(frameCount / fpsAccum)
        store.updateRenderTelemetry(avgFps, drawCalls)
        fpsAccum = 0
        frameCount = 0
      }
    }
    rafId = requestAnimationFrame(loop)
  }

  await store.initSimulation()
})

watch(
  () => store.viewLevel,
  () => {
    applyViewLevelActivation()
  },
)

watch(
  () => store.hubTopology,
  (topology) => {
    if (!topology || !warehouseController) {
      return
    }
    if (loadedHubId !== topology.hubId) {
      loadedHubId = topology.hubId
      warehouseController.loadHub(topology, buildWarehouseSyncPayload())
      warehouseController.setCameraMode(store.cameraMode)
      warehouseController.setCutawayEnabled(store.cutawayEnabled)
      warehouseController.setPerformanceMode(store.performanceMode)
      warehouseController.setPlaybackState(store.isPlaying, store.speed)
      syncWarehouseRoutes()
    }
  },
  { immediate: true },
)

watch(
  [
    () => store.stateRevision,
    () => store.overlayMode,
    () => store.visibleLevels,
    () => store.selectedSlotId,
    () => store.selectedHubId,
    () => store.isPlaying,
    () => store.speed,
  ],
  () => {
    syncRegionState()
    if (warehouseController && loadedHubId) {
      warehouseController.syncInterior(buildWarehouseSyncPayload())
      warehouseController.setPlaybackState(store.isPlaying, store.speed)
    }
  },
)

watch(
  [() => store.benchmarkResult, () => store.pickingAlgorithm, () => store.showBaselineRoute],
  () => {
    syncWarehouseRoutes()
  },
)

watch(
  () => store.cameraMode,
  (mode) => {
    warehouseController?.setCameraMode(mode)
  },
)

watch(
  () => store.cutawayEnabled,
  (enabled) => {
    warehouseController?.setCutawayEnabled(enabled)
  },
)

watch(
  () => store.performanceMode,
  (enabled) => {
    warehouseController?.setPerformanceMode(enabled)
  },
)

onUnmounted(() => {
  window.removeEventListener('resize', handleResize)
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null

  regionController?.dispose()
  regionController = null
  warehouseController?.dispose()
  warehouseController = null

  if (sharedRenderer) {
    const canvas = sharedRenderer.domElement
    sharedRenderer.dispose()
    if (canvas.parentElement) {
      canvas.parentElement.removeChild(canvas)
    }
    sharedRenderer = null
  }

  store.dispose()
})
</script>

<template>
  <main
    class="relative h-screen w-screen overflow-hidden bg-[#0B0C0E] text-[#E5E7EB]"
    @dragover.prevent="isDraggingJson = true"
    @dragleave.self="isDraggingJson = false"
    @drop.prevent="onDropSnapshot"
  >
    <!-- Hidden File Input for wms-snapshot-v1.json Import -->
    <input
      ref="snapshotFileInputRef"
      type="file"
      accept=".json,application/json"
      class="hidden"
      @change="onSnapshotInputChange"
    />

    <!-- 100% Full-Canvas Shared WebGL Viewport (L1 Region Control Tower <-> L2 Digital Twin) -->
    <div ref="viewportRef" class="h-full w-full cursor-grab active:cursor-grabbing" />

    <!-- Precision CAD Ruler Frame (pointer-events: none) -->
    <CadRulerOverlay />

    <!-- Top Floating Capsules (L1 National Control Tower / L2 Single-Warehouse Controls) -->
    <TopHudBar
      @capture-png="captureViewportPng"
      @request-import-json="triggerJsonImportDialog"
    />

    <!-- L1 3D Spatial Hub Callout (Tethered SVG + Drill-Down CTA) -->
    <SpatialHubCallout
      v-if="store.viewLevel === 'L1_REGION'"
      :viewport-width="viewportWidth"
      :viewport-height="viewportHeight"
    />

    <!-- L2 3D Spatial Slot Callout (Tethered SVG + Slot Inspector) -->
    <SpatialSlotCallout
      v-if="store.viewLevel === 'L2_WAREHOUSE'"
      :viewport-width="viewportWidth"
      :viewport-height="viewportHeight"
    />

    <!-- Bottom Floating Command Dock (L1 Black-Box Waveform Timeline / L2 OR Benchmark Dock) -->
    <CommandDock />

    <!-- On-Demand ECharts Deep Analytical Overlay Drawer (Zero permanent sidebar occlusion) -->
    <AnalyticsDrawer />

    <!-- On-Demand Algorithm & Hard-Invariant Specification Modal -->
    <AlgorithmModal />

    <!-- Ctrl+K / Cmd+K Precision Command Palette -->
    <CommandPalette
      @capture-png="captureViewportPng"
      @request-import-json="triggerJsonImportDialog"
    />

    <!-- Drag-and-Drop Snapshot Overlay Feedback -->
    <div
      v-if="isDraggingJson"
      class="pointer-events-none fixed inset-6 z-50 flex items-center justify-center rounded-md border-2 border-dashed border-[#00E599] bg-[#0B0C0E]/80 backdrop-blur-sm"
    >
      <div class="font-numeric text-center">
        <p class="text-sm font-semibold tracking-wider text-[#00E599]">
          松手即可导入 wms-snapshot-v1.json 快照
        </p>
        <p class="mt-1 text-xs text-white/55">
          将完整恢复全网 5 仓库存、PRNG 状态、活跃波次与 KPI 现场
        </p>
      </div>
    </div>

    <!-- Transient Precision Telemetry Toast -->
    <div
      v-if="store.statusToast"
      class="hud-surface font-numeric pointer-events-none fixed bottom-24 left-8 z-40 flex items-center gap-2 rounded border-[#00E599]/45 px-3 py-1.5 text-[11px] text-[#E5E7EB] shadow-2xl"
    >
      <span class="h-1.5 w-1.5 rounded-full bg-[#00E599]" />
      <span>{{ store.statusToast }}</span>
    </div>

    <!-- Desktop Widescreen Viewport Guard (< 1024px) -->
    <div
      v-if="viewportWidth < MIN_DESKTOP_VIEWPORT_PX"
      class="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0B0C0E]/95 p-8 text-center backdrop-blur-md"
    >
      <div class="hud-surface max-w-md border-[#FF4D00]/45 px-6 py-5">
        <p class="font-numeric text-xs uppercase tracking-[0.2em] text-[#FF4D00]">
          DESKTOP VIEWPORT REQUIRED // &lt; {{ MIN_DESKTOP_VIEWPORT_PX }}PX
        </p>
        <p class="mt-2 text-sm text-[#E5E7EB]">
          wms-sandbox 面向桌面端宽屏（推荐 &ge; 1280px）全画布数字孪生工作台，请调宽浏览器窗口以获得完整 3D 交互体验。
        </p>
      </div>
    </div>
  </main>
</template>
