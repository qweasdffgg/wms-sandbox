<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  Activity,
  ArrowLeft,
  BarChart3,
  BookOpen,
  Box,
  Building2,
  Camera,
  CheckCircle2,
  ChevronDown,
  Command,
  Database,
  Download,
  Eye,
  Flame,
  Gauge,
  Globe2,
  Grid2x2,
  Layers,
  RotateCcw,
  Route,
  Scissors,
  Trash2,
  Truck,
  Upload,
  Weight,
  Zap,
} from 'lucide-vue-next'
import type { RackLevel } from '@/engine/types'
import {
  useWmsStore,
  type ActiveRegionId,
  type SlotOverlayMode,
} from '@/stores/wmsStore'

const props = defineProps<{
  l1CameraPreset?: 'overview' | 'tokyo-city' | null
}>()

const emit = defineEmits<{
  capturePng: []
  requestImportJson: []
  focusHub: [hubId: string]
  flyAndDrillDown: [hubId: string]
  presetOverview: []
  presetTokyoCity: []
}>()

const store = useWmsStore()
const dataMenuOpen = ref(false)
const dataMenuRef = ref<HTMLDivElement | null>(null)

function onDocClick(event: MouseEvent): void {
  if (
    dataMenuOpen.value &&
    dataMenuRef.value &&
    !dataMenuRef.value.contains(event.target as Node)
  ) {
    dataMenuOpen.value = false
  }
}

onMounted(() => {
  window.addEventListener('click', onDocClick)
})

onUnmounted(() => {
  window.removeEventListener('click', onDocClick)
})

function closeMenuAndRun(fn: () => void | Promise<void>): void {
  dataMenuOpen.value = false
  void fn()
}

const levels: readonly RackLevel[] = [1, 2, 3, 4]
const maxHubLevel = computed<number>(() => store.activeHubConfig.rackSpec.levelCount)

const l2UtilizationPct = computed<string>(() => {
  const ratio = store.activeHubKpi?.slotUtilizationRatio ?? 0
  return `${(ratio * 100).toFixed(1)}%`
})

const networkUtilPct = computed<string>(() => `${(store.networkAvgUtilization * 100).toFixed(1)}%`)
const networkSlaPct = computed<string>(() => `${(store.networkSlaComplianceRate * 100).toFixed(1)}%`)

const formattedSimClock = computed<string>(() => {
  const total = Math.floor(store.simTimeSeconds)
  const hrs = String(Math.floor(total / 3600)).padStart(2, '0')
  const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const secs = String(total % 60).padStart(2, '0')
  return `${hrs}:${mins}:${secs}`
})

const drawCallBudget = computed<number>(() => (store.viewLevel === 'L2_WAREHOUSE' ? 120 : 60))
const drawCallHealthy = computed<boolean>(() => store.drawCalls <= drawCallBudget.value)

const overlayOptions: readonly { id: SlotOverlayMode; label: string }[] = [
  { id: 'occupancy', label: '占用' },
  { id: 'abc-heatmap', label: 'ABC热力' },
  { id: 'weight-load', label: '承重' },
]

function onHubChange(event: Event): void {
  const target = event.target as HTMLSelectElement
  void store.setActiveHub(target.value)
}

function onRegionChange(event: Event): void {
  const target = event.target as HTMLSelectElement
  store.selectRegionPack(target.value as ActiveRegionId)
}
</script>

<template>
  <header
    class="pointer-events-none fixed inset-x-5 top-4 z-30 flex flex-col gap-2"
  >
    <div class="flex items-start justify-between gap-3">
      <!-- TOP-LEFT FLOATING CAPSULE (Compact single-row on >=1440px, tidy on 1280px) -->
      <div
        class="hud-surface pointer-events-auto flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-3 py-1.5 shadow-2xl"
      >
        <!-- Return to L1 Control Tower Quick Button (L2 Mode) -->
        <button
          v-if="store.viewLevel === 'L2_WAREHOUSE'"
          type="button"
          class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border border-[#00E599]/45 bg-[#00E599]/10 px-2 py-0.5 text-[11px] font-semibold text-[#00E599] transition-colors hover:bg-[#00E599] hover:text-[#0B0C0E]"
          title="返回 L1 日本全境多仓控制塔"
          @click="store.returnToRegionControlTower()"
        >
          <ArrowLeft class="h-3 w-3 shrink-0" />
          <span>返回全境</span>
        </button>

        <div class="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <span
            class="h-2 w-2 shrink-0 rounded-full"
            :class="
              store.isPlaying
                ? 'bg-[#00E599] shadow-[0_0_8px_#00E599]'
                : 'bg-[#FF4D00] shadow-[0_0_8px_#FF4D00]'
            "
          />
          <span class="font-numeric text-xs font-semibold tracking-[0.1em] text-[#E5E7EB]">
            wms-sandbox
          </span>
          <span class="text-white/20">|</span>
          <span
            class="font-numeric rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider"
            :class="
              store.viewLevel === 'L1_REGION'
                ? 'border-[#00E599]/50 bg-[#00E599]/15 text-[#00E599]'
                : 'border-[#FF4D00]/45 bg-[#FF4D00]/15 text-[#FF4D00]'
            "
          >
            {{ store.viewLevel === 'L1_REGION' ? 'L1 控制塔' : 'L2 单仓' }}
          </span>
        </div>

        <!-- L1 Mode: RegionPack Selector + National Network KPIs -->
        <template v-if="store.viewLevel === 'L1_REGION'">
          <div class="relative flex shrink-0 items-center">
            <Globe2 class="pointer-events-none absolute left-2 h-3 w-3 text-[#00E599]" />
            <select
              :value="store.activeRegionId"
              aria-label="切换 RegionPack 区域包"
              class="font-numeric cursor-pointer appearance-none rounded border border-white/10 bg-[#0B0C0E]/90 py-0.5 pl-6 pr-6 text-[11px] font-medium text-[#E5E7EB] transition-colors hover:border-white/25 focus:border-[#00E599] focus:outline-none"
              @change="onRegionChange"
            >
              <option value="jp-default" class="bg-[#14161A] text-[#E5E7EB]">
                JP 日本全境
              </option>
              <option value="us-default" class="bg-[#14161A] text-white/60">
                US 美国全境 (架构预留)
              </option>
            </select>
            <ChevronDown class="pointer-events-none absolute right-1.5 h-3 w-3 text-white/45" />
          </div>

          <span class="h-3.5 w-px shrink-0 bg-white/10" />

          <div class="font-numeric flex shrink-0 items-center gap-2.5 whitespace-nowrap text-[11px]">
            <div class="flex items-center gap-1">
              <Building2 class="h-3 w-3 text-[#00E599]" />
              <span class="text-white/45">枢纽</span>
              <span class="font-semibold text-[#E5E7EB]">
                {{ store.hubs.length }}/{{ store.hubs.length }}
              </span>
            </div>

            <div class="flex items-center gap-1">
              <Box class="h-3 w-3 text-white/45" />
              <span class="text-white/45">库容</span>
              <span class="font-semibold text-[#E5E7EB]">{{ networkUtilPct }}</span>
            </div>

            <div class="flex items-center gap-1">
              <Truck class="h-3 w-3 text-[#FF4D00]" />
              <span class="text-white/45">在途</span>
              <span class="font-semibold text-[#FF4D00]">{{ store.networkInTransitCount }}</span>
            </div>

            <div class="flex items-center gap-1">
              <CheckCircle2 class="h-3 w-3 text-[#00E599]" />
              <span class="text-white/45">SLA</span>
              <span class="font-semibold text-[#00E599]">{{ networkSlaPct }}</span>
            </div>

            <div class="flex items-center gap-0.5 text-white/60">
              <span>T+</span>
              <span class="text-[#E5E7EB]">{{ formattedSimClock }}</span>
            </div>
          </div>
        </template>

        <!-- L2 Mode: 5-Hub Quick Switcher + Single-Warehouse KPIs -->
        <template v-else>
          <div class="relative flex shrink-0 items-center">
            <select
              :value="store.activeHubId"
              aria-label="切换枢纽仓库"
              class="font-numeric cursor-pointer appearance-none rounded border border-white/10 bg-[#0B0C0E]/90 py-0.5 pl-2 pr-6 text-[11px] font-medium text-[#E5E7EB] transition-colors hover:border-white/25 focus:border-[#FF4D00] focus:outline-none"
              @change="onHubChange"
            >
              <option
                v-for="hub in store.hubs"
                :key="hub.hubId"
                :value="hub.hubId"
                class="bg-[#14161A] text-[#E5E7EB]"
              >
                {{ hub.name }} ({{ hub.hubId }})
              </option>
            </select>
            <ChevronDown class="pointer-events-none absolute right-1.5 h-3 w-3 text-white/45" />
          </div>

          <span class="h-3.5 w-px shrink-0 bg-white/10" />

          <div class="font-numeric flex shrink-0 items-center gap-2.5 whitespace-nowrap text-[11px]">
            <div class="flex items-center gap-1">
              <Box class="h-3 w-3 text-white/45" />
              <span class="text-white/45">库容</span>
              <span class="font-semibold text-[#E5E7EB]">{{ l2UtilizationPct }}</span>
            </div>

            <div class="flex items-center gap-1">
              <Activity class="h-3 w-3 text-[#00E599]" />
              <span class="text-white/45">波次</span>
              <span class="font-semibold text-[#00E599]">{{ store.activeWaveCount }}</span>
            </div>

            <div class="flex items-center gap-0.5 text-white/60">
              <span>T+</span>
              <span class="text-[#E5E7EB]">{{ formattedSimClock }}</span>
            </div>
          </div>
        </template>

        <span class="h-3.5 w-px shrink-0 bg-white/10" />

        <!-- Shared Real-Time WebGL FPS & DrawCall Telemetry Badge -->
        <div class="font-numeric flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[10px]">
          <span class="flex items-center gap-1 text-white/65">
            <Gauge class="h-3 w-3 text-[#00E599]" />
            {{ store.fps }} FPS
          </span>
          <span
            class="rounded border px-1.5 py-0.5 font-semibold"
            :class="
              drawCallHealthy
                ? 'border-[#00E599]/35 bg-[#00E599]/10 text-[#00E599]'
                : 'border-[#FF4D00]/50 bg-[#FF4D00]/15 text-[#FF4D00]'
            "
          >
            DC {{ store.drawCalls }}/{{ drawCallBudget }}
          </span>
        </div>
      </div>

      <!-- TOP-RIGHT FLOATING CAPSULE STACK -->
      <div class="flex shrink-0 flex-col items-end gap-1.5">
        <!-- Row 1: Primary View Switcher & Tools (Always single-row, zero wrapping) -->
        <div
          class="hud-surface pointer-events-auto flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-1.5 shadow-2xl"
        >
          <!-- Unified L1 <-> L2 View Level Switcher -->
          <div class="flex shrink-0 items-center rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
            <button
              type="button"
              class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded px-2.5 py-1 text-[11px] font-semibold transition-colors"
              :class="
                store.viewLevel === 'L1_REGION'
                  ? 'bg-[#00E599] text-[#0B0C0E]'
                  : 'text-white/65 hover:text-white'
              "
              @click="store.returnToRegionControlTower()"
            >
              <Globe2 class="h-3 w-3 shrink-0" />
              <span>L1 全境控制塔</span>
            </button>
            <button
              type="button"
              class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded px-2.5 py-1 text-[11px] font-semibold transition-colors"
              :class="
                store.viewLevel === 'L2_WAREHOUSE'
                  ? 'bg-[#FF4D00] text-[#0B0C0E]'
                  : 'text-white/65 hover:text-white'
              "
              @click="emit('flyAndDrillDown', store.selectedHubId ?? store.activeHubId)"
            >
              <Building2 class="h-3 w-3 shrink-0" />
              <span>L2 单仓孪生</span>
            </button>
          </div>

          <span class="h-4 w-px shrink-0 bg-white/10" />

          <!-- Analytics Drawer Toggle -->
          <button
            type="button"
            class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[10px] font-semibold transition-colors"
            :class="
              store.analyticsDrawerOpen
                ? 'border-[#00E599]/60 bg-[#00E599]/20 text-[#00E599]'
                : 'border-white/15 bg-[#0B0C0E]/75 text-white/75 hover:border-[#00E599]/45 hover:text-[#00E599]'
            "
            title="打开 ECharts 深度对照分析抽屉"
            @click="store.toggleAnalyticsDrawer()"
          >
            <BarChart3 class="h-3 w-3 shrink-0" />
            <span>分析</span>
          </button>

          <!-- Data Export / Import / IndexedDB Reset Dropdown -->
          <div ref="dataMenuRef" class="relative shrink-0">
            <button
              type="button"
              class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[10px] font-medium transition-colors"
              :class="
                dataMenuOpen
                  ? 'border-[#FF4D00]/60 bg-[#FF4D00]/15 text-[#FF4D00]'
                  : 'border-white/15 bg-[#0B0C0E]/75 text-white/75 hover:border-white/30 hover:text-white'
              "
              title="数据导入导出、PNG 截图与本地存档重置"
              @click.stop="dataMenuOpen = !dataMenuOpen"
            >
              <Database class="h-3 w-3 shrink-0" />
              <span>数据</span>
              <ChevronDown class="h-3 w-3 shrink-0" />
            </button>

            <div
              v-if="dataMenuOpen"
              class="hud-surface font-numeric absolute right-0 top-9 z-40 w-[264px] rounded-md border-white/15 p-1.5 text-[11px] shadow-2xl"
            >
              <div class="px-2 py-1 text-[9px] uppercase tracking-wider text-white/40">
                UTF-8 BOM CSV 报表（Excel 零乱码）
              </div>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.triggerExportInventoryCsv())"
              >
                <Download class="h-3.5 w-3.5 text-[#00E599]" />
                <span>库存盘点表 ({{ store.activeHubId }}.csv)</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.triggerExportWaveCsv())"
              >
                <Download class="h-3.5 w-3.5 text-[#00E599]" />
                <span>当前波次拣货清单 (.csv)</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.triggerExportBenchmarkCsv())"
              >
                <Download class="h-3.5 w-3.5 text-[#00E599]" />
                <span>四算法覆盖对照表 (.csv)</span>
              </button>

              <div class="my-1 h-px bg-white/10" />
              <div class="px-2 py-1 text-[9px] uppercase tracking-wider text-white/40">
                零耦合 JSON 契约与视口截图
              </div>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.triggerExportSnapshotJson())"
              >
                <Download class="h-3.5 w-3.5 text-[#38BDF8]" />
                <span>导出完整快照 wms-snapshot-v1</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.triggerExportOutboundOrdersJson())"
              >
                <Download class="h-3.5 w-3.5 text-[#38BDF8]" />
                <span>导出出库单 outbound-orders-v1</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => emit('requestImportJson'))"
              >
                <Upload class="h-3.5 w-3.5 text-[#FF4D00]" />
                <span>导入快照 JSON 复现现场</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => emit('capturePng'))"
              >
                <Camera class="h-3.5 w-3.5 text-[#00E599]" />
                <span>导出 3D 画布高清 PNG 截图</span>
              </button>

              <div class="my-1 h-px bg-white/10" />
              <div class="flex items-center justify-between px-2 py-1 text-[9px] uppercase tracking-wider text-white/40">
                <span>IndexedDB 场景重置</span>
                <span v-if="store.lastSavedAtIso" class="text-[#00E599]">已自动存档</span>
              </div>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.resetScenario('normal'))"
              >
                <RotateCcw class="h-3.5 w-3.5 text-white/60" />
                <span>重置：常规工作日</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.resetScenario('promo-drift'))"
              >
                <RotateCcw class="h-3.5 w-3.5 text-[#FF4D00]" />
                <span>重置：社区大促需求漂移</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-white/80 hover:bg-white/10 hover:text-white"
                @click="closeMenuAndRun(() => store.resetScenario('industrial-surge'))"
              >
                <RotateCcw class="h-3.5 w-3.5 text-amber-400" />
                <span>重置：工业重货集中出库</span>
              </button>
              <button
                type="button"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[#FF4D00]/90 hover:bg-[#FF4D00]/15 hover:text-[#FF4D00]"
                @click="closeMenuAndRun(() => store.clearLocalArchiveOnly())"
              >
                <Trash2 class="h-3.5 w-3.5" />
                <span>仅清除本地 IndexedDB 存档</span>
              </button>
            </div>
          </div>

          <!-- Algorithm Documentation Modal Button -->
          <button
            type="button"
            class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border border-white/15 bg-[#0B0C0E]/75 px-2 py-1 text-[10px] text-white/70 transition-colors hover:border-white/30 hover:text-white"
            title="运筹算法与硬约束不变量说明"
            @click="store.setAlgorithmModalOpen(true)"
          >
            <BookOpen class="h-3 w-3 shrink-0" />
            <span>说明</span>
          </button>

          <!-- Command Palette Shortcut Trigger -->
          <button
            type="button"
            class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border border-white/15 bg-[#0B0C0E]/75 px-2 py-1 text-[10px] text-white/70 transition-colors hover:border-[#00E599]/45 hover:text-[#00E599]"
            title="打开快捷键命令面板 (Ctrl+K / Cmd+K)"
            @click="store.setCommandPaletteOpen(true)"
          >
            <Command class="h-3 w-3 shrink-0" />
            <span>K</span>
          </button>
        </div>

        <!-- Row 2: L1 Camera Presets & Hub Quick Focus OR L2 Warehouse Controls -->
        <div
          class="hud-surface pointer-events-auto flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 shadow-2xl"
        >
          <template v-if="store.viewLevel === 'L1_REGION'">
            <!-- L1 View Preset Shortcut Capsule: Japan Overview <-> Tokyo Bay 3D City -->
            <div class="flex shrink-0 items-center rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
              <button
                type="button"
                class="font-numeric shrink-0 cursor-pointer whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-semibold transition-colors"
                :class="
                  props.l1CameraPreset === 'overview'
                    ? 'bg-[#00E599]/20 text-[#00E599]'
                    : 'text-white/65 hover:text-white'
                "
                title="正北朝上俯瞰日本全境地形、高速干线与 5 仓车队"
                @click="emit('presetOverview')"
              >
                日本全境
              </button>
              <button
                type="button"
                class="font-numeric shrink-0 cursor-pointer whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-semibold transition-colors"
                :class="
                  props.l1CameraPreset === 'tokyo-city'
                    ? 'bg-[#FF4D00]/25 text-[#FF4D00]'
                    : 'text-white/65 hover:text-white'
                "
                title="一键俯冲至东京湾，查看真实 3D 城市建筑群、高架路网与城配车流"
                @click="emit('presetTokyoCity')"
              >
                东京湾 3D 城市
              </button>
            </div>

            <span class="h-3.5 w-px shrink-0 bg-white/10" />

            <!-- 5-Hub Quick Focus Chips -->
            <div class="flex shrink-0 items-center gap-1">
              <button
                v-for="hub in store.hubs"
                :key="hub.hubId"
                type="button"
                class="font-numeric shrink-0 cursor-pointer whitespace-nowrap rounded border px-2 py-0.5 text-[10px] font-semibold transition-colors"
                :class="
                  store.selectedHubId === hub.hubId
                    ? 'border-[#00E599]/60 bg-[#00E599]/15 text-[#00E599]'
                    : 'border-white/10 bg-[#0B0C0E]/70 text-white/60 hover:border-white/25 hover:text-white'
                "
                :title="`单击飞往 ${hub.name} 查看 3D 港区，双击直入 3D 仓内`"
                @click="emit('focusHub', hub.hubId)"
                @dblclick="emit('flyAndDrillDown', hub.hubId)"
              >
                {{ hub.hubId.replace('JP-', '') }}
              </button>
            </div>
          </template>

          <!-- L2 Mode Camera, Cutaway, L1-L4 Stripping & Overlay Controls -->
          <template v-else>
            <!-- Clear 3D / 2D Segmented Camera Mode Switcher -->
            <div
              class="flex shrink-0 items-center rounded border border-white/10 bg-[#0B0C0E]/75 p-0.5"
              title="切换 3D 透视 / 2D 正交俯视"
            >
              <button
                type="button"
                class="font-numeric shrink-0 cursor-pointer whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors"
                :class="
                  store.cameraMode === 'perspective'
                    ? 'bg-white/15 text-[#E5E7EB]'
                    : 'text-white/55 hover:text-white'
                "
                @click="store.cameraMode !== 'perspective' && store.toggleCameraMode()"
              >
                3D
              </button>
              <button
                type="button"
                class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors"
                :class="
                  store.cameraMode === 'ortho2d'
                    ? 'bg-[#00E599] text-[#0B0C0E]'
                    : 'text-white/55 hover:text-white'
                "
                @click="store.cameraMode !== 'ortho2d' && store.toggleCameraMode()"
              >
                <Grid2x2 class="h-3 w-3 shrink-0" />
                <span>2D 正交</span>
              </button>
            </div>

            <button
              type="button"
              class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-[10px] font-medium transition-colors"
              :class="
                store.cutawayEnabled
                  ? 'border-[#FF4D00]/55 bg-[#FF4D00]/15 text-[#FF4D00]'
                  : 'border-white/10 bg-[#0B0C0E]/70 text-white/75 hover:border-white/25 hover:text-white'
              "
              title="厂房自动剖切开关"
              @click="store.toggleCutaway()"
            >
              <Scissors class="h-3 w-3 shrink-0" />
              <span>剖切</span>
            </button>

            <div class="flex shrink-0 items-center gap-1" title="L1-L4 货架分层剥离">
              <Layers class="h-3 w-3 shrink-0 text-white/45" />
              <button
                v-for="lv in levels"
                :key="lv"
                type="button"
                :disabled="lv > maxHubLevel"
                class="font-numeric shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-semibold transition-colors"
                :class="
                  lv > maxHubLevel
                    ? 'cursor-not-allowed border-white/5 bg-white/[0.02] text-white/20'
                    : store.visibleLevels.includes(lv)
                      ? lv === 2
                        ? 'cursor-pointer border-[#FF4D00]/60 bg-[#FF4D00]/20 text-[#FF4D00]'
                        : 'cursor-pointer border-[#00E599]/45 bg-[#00E599]/15 text-[#00E599]'
                      : 'cursor-pointer border-white/10 bg-[#0B0C0E]/60 text-white/40 hover:border-white/25 hover:text-white/75'
                "
                @click="store.toggleLevel(lv)"
              >
                L{{ lv }}
              </button>
            </div>

            <div class="flex shrink-0 items-center rounded border border-white/10 bg-[#0B0C0E]/75 p-0.5">
              <button
                v-for="opt in overlayOptions"
                :key="opt.id"
                type="button"
                class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors"
                :class="
                  store.overlayMode === opt.id
                    ? opt.id === 'abc-heatmap'
                      ? 'bg-[#FF4D00] text-[#0B0C0E] font-semibold'
                      : 'bg-[#00E599] text-[#0B0C0E] font-semibold'
                    : 'text-white/65 hover:text-white'
                "
                @click="store.setOverlayMode(opt.id)"
              >
                <Eye v-if="opt.id === 'occupancy'" class="h-3 w-3 shrink-0" />
                <Flame v-else-if="opt.id === 'abc-heatmap'" class="h-3 w-3 shrink-0" />
                <Weight v-else class="h-3 w-3 shrink-0" />
                <span>{{ opt.label }}</span>
              </button>
            </div>

            <button
              type="button"
              class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-[10px] font-medium transition-colors"
              :class="
                store.showBaselineRoute
                  ? 'border-[#FF4D00]/50 bg-[#FF4D00]/15 text-[#FF4D00]'
                  : 'border-white/10 bg-[#0B0C0E]/70 text-white/55 hover:border-white/25 hover:text-white'
              "
              title="叠加 S-Shape 基准虚线路径对照"
              @click="store.toggleBaselineRoute()"
            >
              <Route class="h-3 w-3 shrink-0" />
              <span>对照轨</span>
            </button>

            <button
              type="button"
              class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-[10px] font-medium transition-colors"
              :class="
                store.performanceMode
                  ? 'border-[#00E599]/55 bg-[#00E599]/15 text-[#00E599]'
                  : 'border-white/10 bg-[#0B0C0E]/70 text-white/55 hover:border-white/25 hover:text-white'
              "
              title="极简性能模式：一键隐藏港区外景"
              @click="store.togglePerformanceMode()"
            >
              <Zap class="h-3 w-3 shrink-0" />
              <span>性能</span>
            </button>
          </template>
        </div>
      </div>
    </div>
  </header>
</template>
