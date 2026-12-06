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

function handleGlobalKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  const tag = target?.tagName ?? ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
    return
  }

  if (
    event.code === 'Space' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !store.commandPaletteOpen &&
    !store.algorithmModalOpen
  ) {
    event.preventDefault()
    store.togglePlay()
    store.notifyToast(store.isPlaying ? '仿真已继续运行' : '仿真已暂停（按 Space 继续）')
    return
  }

  if (
    event.key === 'Escape' &&
    !store.commandPaletteOpen &&
    !store.algorithmModalOpen &&
    !store.analyticsDrawerOpen
  ) {
    if (store.orderPoolOpen) {
      store.setOrderPoolOpen(false)
    } else if (selectedVehicle.value) {
      selectedVehicle.value = null
      selectedVehiclePos.value = null
    } else if (store.selectedSlotId) {
      store.selectSlot(null)
    } else if (store.selectedHubId && store.viewLevel === 'L1_REGION') {
      store.selectHub(null)
    }
  }
}

onMounted(async () => {
  window.addEventListener('resize', handleResize, { passive: true })
  window.addEventListener('keydown', handleGlobalKeydown)

  if (l1MapRef.value) {
    regionMapController = new RegionMapController(l1MapRef.value, JP_REGION_PACK, {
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
  window.removeEventListener('keydown', handleGlobalKeydown)
  regionMapController?.dispose()
  regionMapController = null
  warehouseController?.dispose()
  warehouseController = null
  store.dispose()
})
</script>

<template>
  <main
    class="relative h-screen w-screen overflow-hidden bg-[#0E1624] text-[#F1F5F9]"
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
      class="hud-surface font-numeric fixed z-30 w-[260px] rounded-xl p-3 text-[11px]"
      :style="{
        left: `${Math.max(24, Math.min(viewportWidth - 284, selectedVehiclePos.x + 18))}px`,
        top: `${Math.max(72, Math.min(viewportHeight - 190, selectedVehiclePos.y - 24))}px`,
      }"
    >
      <div class="flex items-center justify-between border-b border-slate-400/15 pb-1.5">
        <span class="flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
          <Truck
            class="h-3.5 w-3.5"
            :class="
              selectedVehicle.kind === 'urgent-support'
                ? 'text-[#F59E0B]'
                : selectedVehicle.kind === 'urban-delivery'
                  ? 'text-[#38BDF8]'
                  : 'text-[#10B981]'
            "
          />
          {{ selectedVehicle.vehicleId }}
        </span>
        <button
          type="button"
          class="cursor-pointer text-[#64748B] hover:text-[#F1F5F9]"
          @click="selectedVehicle = null"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
      <div class="mt-2 space-y-1 text-[#CBD5E1]">
        <div class="font-sans text-xs font-medium text-[#F1F5F9]">
          {{ selectedVehicle.routeName }}
        </div>
        <div class="flex items-center justify-between">
          <span class="text-[#64748B]">起运枢纽</span>
          <span>{{ selectedVehicle.fromHubId }}</span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-[#64748B]">目的地</span>
          <span class="max-w-[155px] truncate font-sans text-[#38BDF8]">
            {{ selectedVehicle.destination }}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-[#64748B]">在途货量</span>
          <span class="font-semibold text-[#F1F5F9]">{{ selectedVehicle.quantity }} 件/托</span>
        </div>
        <div class="flex items-center justify-between">
          <span class="flex items-center gap-1 text-[#64748B]">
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
      class="pointer-events-none fixed inset-6 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-[#38BDF8] bg-[#0D131F]/85 backdrop-blur-sm"
    >
      <div class="font-numeric text-center">
        <p class="text-sm font-semibold tracking-wider text-[#38BDF8]">
          松手即可导入 wms-snapshot-v1.json 快照
        </p>
        <p class="mt-1 text-xs text-[#94A3B8]">
          将完整恢复全网 5 仓库存、PRNG 状态、活跃波次与 KPI 现场
        </p>
      </div>
    </div>

    <!-- L2 Semantic Overlay Legend Pill (Top-left below Left Capsule: zero collision with CommandDock or Re-Slotting Pill) -->
    <div
      v-if="store.viewLevel === 'L2_WAREHOUSE' && store.overlayMode !== 'occupancy'"
      class="hud-surface font-numeric pointer-events-none fixed left-5 top-[68px] z-30 flex items-center gap-3 rounded-lg px-3 py-1.5 text-[10px] text-[#CBD5E1]"
    >
      <template v-if="store.overlayMode === 'abc-heatmap'">
        <span class="font-semibold text-[#94A3B8]">ABC 周转热度</span>
        <span class="flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-xs bg-[#D97706]" />
          A 类高频爆品
        </span>
        <span class="flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-xs bg-[#F59E0B]" />
          B 类中频周转
        </span>
        <span class="flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-xs bg-[#38BDF8]" />
          C 类长尾低频
        </span>
      </template>
      <template v-else>
        <span class="font-semibold text-[#94A3B8]">货位承重负荷</span>
        <span class="flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-xs bg-[#EF4444]" />
          &ge;80% 重载预警
        </span>
        <span class="flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-xs bg-[#D97706]" />
          55–80%
        </span>
        <span class="flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-xs bg-[#F59E0B]" />
          30–55%
        </span>
        <span class="flex items-center gap-1.5">
          <span class="h-2.5 w-2.5 rounded-xs bg-[#10B981]" />
          &lt;30% 轻载
        </span>
      </template>
    </div>

    <!-- Transient Precision Telemetry Toast (Top-right below Right Capsule: never collides with CommandDock or Re-Slotting Pill) -->
    <div
      v-if="store.statusToast"
      class="hud-surface font-numeric pointer-events-none fixed right-5 top-[68px] z-40 flex items-center gap-2 rounded-lg px-3 py-1.5 text-[11px] text-[#F1F5F9]"
    >
      <span class="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
      <span>{{ store.statusToast }}</span>
    </div>

    <!-- Desktop Widescreen Viewport Guard (< 1024px) -->
    <div
      v-if="viewportWidth < MIN_DESKTOP_VIEWPORT_PX"
      class="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0E1624]/95 p-8 text-center backdrop-blur-md"
    >
      <div class="hud-surface max-w-md rounded-xl px-6 py-5">
        <p class="font-numeric text-xs uppercase tracking-[0.2em] text-[#38BDF8]">
          DESKTOP VIEWPORT REQUIRED // &lt; {{ MIN_DESKTOP_VIEWPORT_PX }}PX
        </p>
        <p class="mt-2 text-sm text-[#F1F5F9]">
          wms-sandbox 面向桌面端宽屏（推荐 &ge; 1280px）全画布数字孪生工作台，请调宽浏览器窗口以获得完整 3D 交互体验。
        </p>
      </div>
    </div>
  </main>
</template>
