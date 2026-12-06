<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { Navigation, Truck, X } from 'lucide-vue-next'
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
import {
  RegionMapController,
  type FleetVehicleTelemetry,
} from '@/scene/region/RegionMapController'
import {
  WarehouseSceneController,
  type SceneSyncPayload,
} from '@/scene/warehouse/WarehouseSceneController'
import { useWmsStore, type ScreenAnchorProjection } from '@/stores/wmsStore'
import { exportCanvasPng } from '@/utils/exporter'

const store = useWmsStore()
const l1MapRef = ref<HTMLDivElement | null>(null)
const l2ViewportRef = ref<HTMLDivElement | null>(null)
const snapshotFileInputRef = ref<HTMLInputElement | null>(null)
const isDraggingJson = ref(false)
const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1280)
const viewportHeight = ref(typeof window !== 'undefined' ? window.innerHeight : 720)

const selectedVehicle = ref<FleetVehicleTelemetry | null>(null)
const selectedVehiclePos = ref<ScreenAnchorProjection | null>(null)
const l1CameraPreset = ref<'overview' | 'tokyo-city' | null>('overview')

let regionMapController: RegionMapController | null = null
let warehouseController: WarehouseSceneController | null = null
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
  if (!warehouseController) return
  const bench = store.benchmarkResult
  const activeRoute =
    bench?.results[store.pickingAlgorithm].route ?? store.activeWave?.routeResult ?? null
  const baselineRoute = bench?.results['s-shape'].route ?? null
  const showBaseline = store.showBaselineRoute && store.pickingAlgorithm !== 's-shape'
  warehouseController.updateRoutes(activeRoute, baselineRoute, showBaseline)
}

function syncRegionState(): void {
  regionMapController?.syncState(
    store.hubTelemetry,
    store.activeArcs,
    store.selectedHubId,
    store.isPlaying,
    store.speed,
  )
}

function applyViewLevelActivation(): void {
  const isRegion = store.viewLevel === 'L1_REGION'
  regionMapController?.setVisible(isRegion)
  warehouseController?.setActive(!isRegion)

  if (isRegion) {
    l1CameraPreset.value = 'overview'
    syncRegionState()
    regionMapController?.resetOverviewCamera()
  } else {
    selectedVehicle.value = null
    selectedVehiclePos.value = null
    if (store.hubTopology && warehouseController) {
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
}

function handleFocusHub(hubId: string): void {
  l1CameraPreset.value = null
  store.selectHub(hubId)
  if (store.viewLevel === 'L1_REGION') {
    regionMapController?.focusHub(hubId)
  }
}

function handlePresetOverview(): void {
  l1CameraPreset.value = 'overview'
  regionMapController?.flyToJapanOverview()
}

function handlePresetTokyoCity(): void {
  l1CameraPreset.value = 'tokyo-city'
  regionMapController?.flyToTokyoBayCity()
}

function handleFlyAndDrillDown(hubId: string): void {
  if (store.viewLevel === 'L1_REGION' && regionMapController) {
    regionMapController.flyToHubAndDrillDown(hubId)
  } else {
    void store.drillDownToHub(hubId)
  }
}

function captureViewportPng(): void {
  let dataUrl = ''
  if (store.viewLevel === 'L1_REGION' && regionMapController) {
    dataUrl = regionMapController.capturePngDataUrl()
  } else if (warehouseController) {
    dataUrl = warehouseController.capturePngDataUrl()
  }
  if (!dataUrl) return

  const tag = store.viewLevel === 'L1_REGION' ? 'L1-JP-MAP' : `L2-${store.activeHubId}`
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
  if (store.viewLevel === 'L1_REGION') {
    regionMapController?.setVisible(true)
  } else {
    warehouseController?.handleResize()
  }
}

onMounted(async () => {
  window.addEventListener('resize', handleResize, { passive: true })

  if (l1MapRef.value) {
    regionMapController = new RegionMapController(l1MapRef.value, JP_REGION_PACK.hubs, {
      onHubSelected: (hubId) => {
        store.selectHub(hubId)
      },
      onHubDrillDown: (hubId) => {
        void store.drillDownToHub(hubId)
      },
      onHubProjectionUpdated: (projection) => {
        store.updateHubProjection(projection)
      },
      onVehicleSelected: (vehicle, projection) => {
        selectedVehicle.value = vehicle
        selectedVehiclePos.value = projection
      },
      onTelemetryUpdated: (nextFps, nextDrawCalls) => {
        if (store.viewLevel === 'L1_REGION') {
          store.updateRenderTelemetry(nextFps, nextDrawCalls)
        }
      },
    })
  }

  if (l2ViewportRef.value) {
    warehouseController = new WarehouseSceneController(l2ViewportRef.value, {
      onSlotSelected: (slotId) => {
        store.selectSlot(slotId)
      },
      onProjectionUpdated: (projection) => {
        store.updateSlotProjection(projection)
      },
      onTelemetryUpdated: (nextFps, nextDrawCalls) => {
        if (store.viewLevel === 'L2_WAREHOUSE') {
          store.updateRenderTelemetry(nextFps, nextDrawCalls)
        }
      },
    })
  }

  applyViewLevelActivation()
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
    if (!topology || !warehouseController) return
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
  regionMapController?.dispose()
  regionMapController = null
  warehouseController?.dispose()
  warehouseController = null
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

    <!-- L1 Real Japan MapLibre GL JS 3D Terrain, Buildings, Highways & Fleet Viewport -->
    <div
      ref="l1MapRef"
      v-show="store.viewLevel === 'L1_REGION'"
      class="absolute inset-0 h-full w-full"
    />

    <!-- L2 Realistic Three.js 3D Warehouse Digital Twin Viewport -->
    <div
      ref="l2ViewportRef"
      v-show="store.viewLevel === 'L2_WAREHOUSE'"
      class="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing"
    />

    <!-- Precision CAD Ruler Frame (pointer-events: none) -->
    <CadRulerOverlay />

    <!-- Top Floating Capsules (Clean single-line HUD) -->
    <TopHudBar
      :l1-camera-preset="l1CameraPreset"
      @capture-png="captureViewportPng"
      @request-import-json="triggerJsonImportDialog"
      @focus-hub="handleFocusHub"
      @fly-and-drill-down="handleFlyAndDrillDown"
      @preset-overview="handlePresetOverview"
      @preset-tokyo-city="handlePresetTokyoCity"
    />

    <!-- L1 3D Spatial Hub Callout (Tethered SVG + Cinematic FlyTo Drill-Down) -->
    <SpatialHubCallout
      v-if="store.viewLevel === 'L1_REGION'"
      :viewport-width="viewportWidth"
      :viewport-height="viewportHeight"
      @fly-and-drill-down="handleFlyAndDrillDown"
    />

    <!-- L1 Moving Fleet Vehicle Telemetry Popover (On Truck Click) -->
    <aside
      v-if="store.viewLevel === 'L1_REGION' && selectedVehicle && selectedVehiclePos"
      class="hud-surface font-numeric fixed z-30 w-[260px] rounded-md border-[#00E599]/45 p-3 text-[11px] shadow-2xl"
      :style="{
        left: `${Math.max(24, Math.min(viewportWidth - 284, selectedVehiclePos.x + 18))}px`,
        top: `${Math.max(82, Math.min(viewportHeight - 190, selectedVehiclePos.y - 24))}px`,
      }"
    >
      <div class="flex items-center justify-between border-b border-white/10 pb-1.5">
        <span class="flex items-center gap-1.5 font-semibold text-[#E5E7EB]">
          <Truck
            class="h-3.5 w-3.5"
            :class="
              selectedVehicle.kind === 'urgent-support'
                ? 'text-[#FF4D00]'
                : selectedVehicle.kind === 'urban-delivery'
                  ? 'text-[#38BDF8]'
                  : 'text-[#00E599]'
            "
          />
          {{ selectedVehicle.vehicleId }}
        </span>
        <button
          type="button"
          class="cursor-pointer text-white/45 hover:text-white"
          @click="selectedVehicle = null"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
      <div class="mt-2 space-y-1 text-white/75">
        <div class="font-sans text-xs font-medium text-[#E5E7EB]">
          {{ selectedVehicle.routeName }}
        </div>
        <div class="flex items-center justify-between">
          <span class="text-white/45">起运枢纽</span>
          <span>{{ selectedVehicle.fromHubId }}</span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-white/45">目的地</span>
          <span class="max-w-[155px] truncate font-sans text-[#00E599]">
            {{ selectedVehicle.destination }}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-white/45">在途货量</span>
          <span class="font-semibold text-[#E5E7EB]">{{ selectedVehicle.quantity }} 件/托</span>
        </div>
        <div class="flex items-center justify-between">
          <span class="flex items-center gap-1 text-white/45">
            <Navigation class="h-3 w-3" />
            巡航时速
          </span>
          <span>{{ selectedVehicle.speedKmh }} km/h</span>
        </div>
      </div>
    </aside>

    <!-- L2 3D Spatial Slot Callout (Tethered SVG + Slot Inspector) -->
    <SpatialSlotCallout
      v-if="store.viewLevel === 'L2_WAREHOUSE'"
      :viewport-width="viewportWidth"
      :viewport-height="viewportHeight"
    />

    <!-- Bottom Floating Command Dock -->
    <CommandDock />

    <!-- On-Demand ECharts Deep Analytical Overlay Drawer -->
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
