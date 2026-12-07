<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  Camera,
  ChevronDown,
  ClipboardList,
  Command,
  Download,
  Eye,
  Flame,
  Gauge,
  Globe2,
  Layers,
  MoreHorizontal,
  RotateCcw,
  Route,
  Scissors,
  Trash2,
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
  returnToL1: []
  presetOverview: []
  presetTokyoCity: []
}>()

const store = useWmsStore()
const regionMenuOpen = ref(false)
const hubMenuOpen = ref(false)
const overlayMenuOpen = ref(false)
const moreMenuOpen = ref(false)
const regionMenuRef = ref<HTMLDivElement | null>(null)
const hubMenuRef = ref<HTMLDivElement | null>(null)
const overlayMenuRef = ref<HTMLDivElement | null>(null)
const moreMenuRef = ref<HTMLDivElement | null>(null)

const hasOpenMenu = computed<boolean>(
  () => regionMenuOpen.value || hubMenuOpen.value || overlayMenuOpen.value || moreMenuOpen.value,
)

function closeAllMenus(): void {
  regionMenuOpen.value = false
  hubMenuOpen.value = false
  overlayMenuOpen.value = false
  moreMenuOpen.value = false
}

function toggleMenu(menu: 'region' | 'hub' | 'overlay' | 'more'): void {
  const next =
    menu === 'region'
      ? !regionMenuOpen.value
      : menu === 'hub'
        ? !hubMenuOpen.value
        : menu === 'overlay'
          ? !overlayMenuOpen.value
          : !moreMenuOpen.value
  closeAllMenus()
  if (menu === 'region') regionMenuOpen.value = next
  else if (menu === 'hub') hubMenuOpen.value = next
  else if (menu === 'overlay') overlayMenuOpen.value = next
  else moreMenuOpen.value = next
}

function onDocClick(event: MouseEvent): void {
  const target = event.target as Node
  if (regionMenuOpen.value && regionMenuRef.value && !regionMenuRef.value.contains(target)) {
    regionMenuOpen.value = false
  }
  if (hubMenuOpen.value && hubMenuRef.value && !hubMenuRef.value.contains(target)) {
    hubMenuOpen.value = false
  }
  if (overlayMenuOpen.value && overlayMenuRef.value && !overlayMenuRef.value.contains(target)) {
    overlayMenuOpen.value = false
  }
  if (moreMenuOpen.value && moreMenuRef.value && !moreMenuRef.value.contains(target)) {
    moreMenuOpen.value = false
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !store.commandPaletteOpen &&
    !store.algorithmModalOpen &&
    !store.analyticsDrawerOpen &&
    hasOpenMenu.value
  ) {
    event.preventDefault()
    event.stopImmediatePropagation()
    closeAllMenus()
  }
}

watch([() => store.viewLevel, () => store.commandPaletteOpen], () => {
  closeAllMenus()
})

onMounted(() => {
  window.addEventListener('click', onDocClick)
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('click', onDocClick)
  window.removeEventListener('keydown', onKeyDown)
})

function closeMenusAndRun(fn: () => void | Promise<void>): void {
  closeAllMenus()
  void fn()
}

const levels: readonly RackLevel[] = [1, 2, 3, 4]
const maxHubLevel = computed<number>(() => store.activeHubConfig.rackSpec.levelCount)

const utilizationPct = computed<string>(() => {
  const ratio =
    store.viewLevel === 'L1_REGION'
      ? store.networkAvgUtilization
      : (store.activeHubKpi?.slotUtilizationRatio ?? 0)
  return `${(ratio * 100).toFixed(1)}%`
})

const slaPct = computed<string>(() => `${(store.networkSlaComplianceRate * 100).toFixed(1)}%`)

const drawCallBudget = computed<number>(() => (store.viewLevel === 'L2_WAREHOUSE' ? 30 : 30))
const drawCallHealthy = computed<boolean>(() => store.drawCalls <= drawCallBudget.value)

const overlayOptions: readonly { id: SlotOverlayMode; label: string; desc: string }[] = [
  { id: 'occupancy', label: '占用实景', desc: '真实货物原色与托盘细节' },
  { id: 'abc-heatmap', label: 'ABC 热力', desc: '按滚动周转频次分级着色' },
  { id: 'weight-load', label: '承重负荷', desc: '按单货位承重占比高亮预警' },
]

const activeOverlayLabel = computed<string>(() => {
  return overlayOptions.find((o) => o.id === store.overlayMode)?.label ?? '占用实景'
})

const regionOptions: readonly { id: ActiveRegionId; label: string; desc: string }[] = [
  { id: 'jp-default', label: 'JP 日本全境', desc: '5 大枢纽 · 东京/大阪/名古屋/福冈/札幌' },
  { id: 'us-default', label: 'US 美国全境 (预留)', desc: 'RegionPack 接口扩展位' },
]

const activeRegionLabel = computed<string>(() => {
  return regionOptions.find((r) => r.id === store.activeRegionId)?.label ?? 'JP 日本全境'
})

const activeHubShortLabel = computed<string>(() => {
  const hub = store.activeHubConfig
  return `${hub.name} · ${hub.hubId.replace('JP-', '')}`
})
</script>

<template>
  <!-- Strict Single-Row Minimalist Architectural Header (height: 44px on both 1280px & 1440px) -->
  <header
    class="pointer-events-none fixed inset-x-5 top-4 z-30 flex flex-nowrap items-center justify-between gap-3"
  >
    <!-- LEFT SINGLE-ROW GLASS CAPSULE (44px) -->
    <div
      class="hud-surface pointer-events-auto flex h-[44px] shrink-0 flex-nowrap items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 xl:gap-2"
    >
      <!-- Breathing 6px Status Dot + Brand / Return -->
      <button
        v-if="store.viewLevel === 'L2_WAREHOUSE'"
        type="button"
        class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-slate-400/20 bg-slate-800/45 px-2 py-1 text-[11px] font-medium text-[#F1F5F9] transition-colors hover:border-sky-400/40 hover:bg-sky-400/10"
        title="返回 L1 日本全境多仓控制塔"
        @click="emit('returnToL1')"
      >
        <ArrowLeft class="h-3.5 w-3.5 text-[#94A3B8]" />
        <span>全境</span>
      </button>

      <div v-else class="flex shrink-0 items-center gap-2">
        <span
          class="h-1.5 w-1.5 rounded-full"
          :class="
            store.isPlaying
              ? 'bg-[#10B981] shadow-[0_0_8px_rgba(16,185,129,0.75)]'
              : 'bg-[#F59E0B] shadow-[0_0_8px_rgba(245,158,11,0.75)]'
          "
        />
        <span class="font-numeric text-xs font-semibold tracking-[0.08em] text-[#F1F5F9]">
          wms-sandbox
        </span>
      </div>

      <span class="h-4 w-px shrink-0 bg-slate-400/20" />

      <!-- Active Region / Hub Frosted Popover Selector (Zero native select arrows!) -->
      <div v-if="store.viewLevel === 'L1_REGION'" ref="regionMenuRef" class="relative shrink-0">
        <button
          type="button"
          aria-label="切换 RegionPack 区域包"
          class="font-numeric flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors"
          :class="
            regionMenuOpen
              ? 'hud-pill-active'
              : 'border-transparent text-[#F1F5F9] hover:border-slate-400/20 hover:bg-slate-800/45'
          "
          @click.stop="toggleMenu('region')"
        >
          <Globe2 class="h-3.5 w-3.5 text-[#94A3B8]" />
          <span>{{ activeRegionLabel }}</span>
          <ChevronDown class="h-3.5 w-3.5 text-[#64748B]" />
        </button>

        <div
          v-if="regionMenuOpen"
          class="hud-surface absolute left-0 top-10 z-40 w-[236px] rounded-lg p-1.5 text-[11px]"
        >
          <button
            v-for="reg in regionOptions"
            :key="reg.id"
            type="button"
            class="flex w-full cursor-pointer flex-col rounded-md px-2.5 py-2 text-left transition-colors"
            :class="
              store.activeRegionId === reg.id
                ? 'bg-sky-400/15 text-[#F8FAFC]'
                : 'text-[#94A3B8] hover:bg-slate-800/60 hover:text-[#F1F5F9]'
            "
            @click="closeMenusAndRun(() => store.selectRegionPack(reg.id))"
          >
            <span class="font-numeric font-medium text-[#F1F5F9]">{{ reg.label }}</span>
            <span class="text-[10px] text-[#64748B]">{{ reg.desc }}</span>
          </button>
        </div>
      </div>

      <div v-else ref="hubMenuRef" class="relative shrink-0">
        <button
          type="button"
          aria-label="切换枢纽仓库"
          class="font-numeric flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors"
          :class="
            hubMenuOpen
              ? 'hud-pill-active'
              : 'border-transparent text-[#F1F5F9] hover:border-slate-400/20 hover:bg-slate-800/45'
          "
          @click.stop="toggleMenu('hub')"
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full"
            :class="
              store.isPlaying
                ? 'bg-[#10B981] shadow-[0_0_8px_rgba(16,185,129,0.75)]'
                : 'bg-[#F59E0B] shadow-[0_0_8px_rgba(245,158,11,0.75)]'
            "
          />
          <span>{{ activeHubShortLabel }}</span>
          <ChevronDown class="h-3.5 w-3.5 text-[#64748B]" />
        </button>

        <div
          v-if="hubMenuOpen"
          class="hud-surface absolute left-0 top-10 z-40 w-[228px] rounded-lg p-1.5 text-[11px]"
        >
          <button
            v-for="hub in store.hubs"
            :key="hub.hubId"
            type="button"
            class="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-left transition-colors"
            :class="
              store.activeHubId === hub.hubId
                ? 'bg-sky-400/15 text-[#F8FAFC]'
                : 'text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]'
            "
            @click="closeMenusAndRun(() => store.setActiveHub(hub.hubId))"
          >
            <span class="font-medium">{{ hub.name }}</span>
            <span class="font-numeric text-[10px] text-[#64748B]">{{ hub.hubId }}</span>
          </button>
        </div>
      </div>

      <span class="h-4 w-px shrink-0 bg-slate-400/20" />

      <!-- Exactly 2 Core Monospace Telemetry Figures -->
      <div class="font-numeric flex shrink-0 items-center gap-3 text-[11px]">
        <span class="flex items-center gap-1.5">
          <span class="text-[#64748B]">库容</span>
          <span class="font-semibold text-[#F1F5F9]">{{ utilizationPct }}</span>
        </span>
        <span class="flex items-center gap-1.5">
          <span class="text-[#64748B]">SLA</span>
          <span class="font-semibold text-[#10B981]">{{ slaPct }}</span>
        </span>
      </div>
    </div>

    <!-- RIGHT SINGLE-ROW GLASS CAPSULE (44px) -->
    <div
      class="hud-surface pointer-events-auto flex h-[44px] shrink-0 flex-nowrap items-center gap-1 whitespace-nowrap rounded-lg px-2 xl:gap-1.5"
    >
      <!-- Unified L1 / L2 Segmented Switcher (Soft Ice-Blue Active State) -->
      <div class="flex shrink-0 items-center rounded-md border border-slate-400/15 bg-slate-950/50 p-0.5">
        <button
          type="button"
          class="font-numeric cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition-colors"
          :class="
            store.viewLevel === 'L1_REGION'
              ? 'hud-pill-active font-semibold'
              : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
          "
          @click="emit('returnToL1')"
        >
          L1 全境
        </button>
        <button
          type="button"
          class="font-numeric cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition-colors"
          :class="
            store.viewLevel === 'L2_WAREHOUSE'
              ? 'hud-pill-active font-semibold'
              : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
          "
          @click="emit('flyAndDrillDown', store.selectedHubId ?? store.activeHubId)"
        >
          L2 单仓
        </button>
      </div>

      <span class="h-4 w-px shrink-0 bg-slate-400/20" />

      <!-- L1 High-Frequency Camera Presets -->
      <template v-if="store.viewLevel === 'L1_REGION'">
        <div class="flex shrink-0 items-center rounded-md border border-slate-400/15 bg-slate-950/50 p-0.5">
          <button
            type="button"
            class="font-numeric cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition-colors"
            :class="
              props.l1CameraPreset === 'overview'
                ? 'hud-pill-active font-semibold'
                : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
            "
            title="垂直俯视日本全境战术海图"
            @click="emit('presetOverview')"
          >
            日本全境
          </button>
          <button
            type="button"
            class="font-numeric cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition-colors"
            :class="
              props.l1CameraPreset === 'tokyo-city'
                ? 'hud-pill-active font-semibold'
                : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
            "
            title="倾斜俯冲东京湾 3D 城市建筑群"
            @click="emit('presetTokyoCity')"
          >
            东京湾 3D
          </button>
        </div>
      </template>

      <!-- L2 High-Frequency Precision Controls ONLY -->
      <template v-else>
        <!-- 3D / 2D Segmented Switcher -->
        <div class="flex shrink-0 items-center rounded-md border border-slate-400/15 bg-slate-950/50 p-0.5">
          <button
            type="button"
            class="font-numeric cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition-colors"
            :class="
              store.cameraMode === 'perspective'
                ? 'hud-pill-active font-semibold'
                : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
            "
            @click="store.cameraMode !== 'perspective' && store.toggleCameraMode()"
          >
            3D
          </button>
          <button
            type="button"
            class="font-numeric cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition-colors"
            :class="
              store.cameraMode === 'ortho2d'
                ? 'hud-pill-active font-semibold'
                : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
            "
            @click="store.cameraMode !== 'ortho2d' && store.toggleCameraMode()"
          >
            2D
          </button>
        </div>

        <!-- Cutaway Toggle -->
        <button
          type="button"
          class="font-numeric flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors"
          :class="
            store.cutawayEnabled
              ? 'hud-pill-active'
              : 'border border-slate-400/15 bg-slate-950/40 text-[#94A3B8] hover:text-[#F1F5F9]'
          "
          title="厂房建筑剖切开关"
          @click="store.toggleCutaway()"
        >
          <Scissors class="h-3 w-3" />
          <span>剖切</span>
        </button>

        <!-- L1-L4 Compact Level Stripping Strip (Single Pill) -->
        <div
          class="flex shrink-0 items-center gap-0.5 rounded-md border border-slate-400/15 bg-slate-950/50 p-0.5"
          title="L1–L4 货架分层剥离"
        >
          <button
            v-for="lv in levels"
            :key="lv"
            type="button"
            :disabled="lv > maxHubLevel"
            class="font-numeric rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors"
            :class="
              lv > maxHubLevel
                ? 'cursor-not-allowed text-slate-600'
                : store.visibleLevels.includes(lv)
                  ? 'hud-pill-active cursor-pointer font-semibold'
                  : 'cursor-pointer border border-transparent text-[#64748B] hover:text-[#F1F5F9]'
            "
            @click="store.toggleLevel(lv)"
          >
            L{{ lv }}
          </button>
        </div>

        <!-- Overlay Dropdown (Occupancy / ABC Heatmap / Weight Load) -->
        <div ref="overlayMenuRef" class="relative shrink-0">
          <button
            type="button"
            class="font-numeric flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors"
            :class="
              overlayMenuOpen || store.overlayMode !== 'occupancy'
                ? 'hud-pill-active'
                : 'border-slate-400/15 bg-slate-950/40 text-[#94A3B8] hover:text-[#F1F5F9]'
            "
            title="切换货位数据图层"
            @click.stop="toggleMenu('overlay')"
          >
            <Layers class="h-3 w-3" />
            <span>{{ activeOverlayLabel }}</span>
            <ChevronDown class="h-3 w-3 text-[#64748B]" />
          </button>

          <div
            v-if="overlayMenuOpen"
            class="hud-surface absolute right-0 top-10 z-40 w-[212px] rounded-lg p-1.5 text-[11px]"
          >
            <button
              v-for="opt in overlayOptions"
              :key="opt.id"
              type="button"
              class="flex w-full cursor-pointer items-start gap-2 rounded-md px-2.5 py-2 text-left transition-colors"
              :class="
                store.overlayMode === opt.id
                  ? 'bg-sky-400/15 text-[#F8FAFC]'
                  : 'text-[#94A3B8] hover:bg-slate-800/60 hover:text-[#F1F5F9]'
              "
              @click="closeMenusAndRun(() => store.setOverlayMode(opt.id))"
            >
              <Eye v-if="opt.id === 'occupancy'" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
              <Flame v-else-if="opt.id === 'abc-heatmap'" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
              <Weight v-else class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
              <div>
                <div class="font-medium text-[#F1F5F9]">{{ opt.label }}</div>
                <div class="text-[10px] text-[#64748B]">{{ opt.desc }}</div>
              </div>
            </button>
          </div>
        </div>
      </template>

      <span class="h-4 w-px shrink-0 bg-slate-400/20" />

      <!-- 2 Clean Utility Icon Buttons + 1 "More" Overflow Menu -->
      <button
        type="button"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors"
        :class="
          store.analyticsDrawerOpen
            ? 'hud-pill-active'
            : 'border border-transparent text-[#94A3B8] hover:bg-slate-800/60 hover:text-[#F1F5F9]'
        "
        title="ECharts 深度运筹分析看板"
        aria-label="打开 ECharts 分析看板"
        @click="store.toggleAnalyticsDrawer()"
      >
        <BarChart3 class="h-3.5 w-3.5" />
      </button>

      <button
        v-if="store.viewLevel === 'L2_WAREHOUSE'"
        type="button"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors"
        :class="
          store.orderPoolOpen
            ? 'hud-pill-active'
            : 'border border-transparent text-[#94A3B8] hover:bg-slate-800/60 hover:text-[#F1F5F9]'
        "
        :title="`实时订单池 (${store.pendingOrders.length})`"
        aria-label="打开实时订单池"
        @click="store.toggleOrderPool()"
      >
        <ClipboardList class="h-3.5 w-3.5" />
      </button>

      <button
        v-else
        type="button"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent text-[#94A3B8] transition-colors hover:bg-slate-800/60 hover:text-[#F1F5F9]"
        title="快捷命令面板 (Ctrl+K)"
        aria-label="打开快捷命令面板"
        @click="store.setCommandPaletteOpen(true)"
      >
        <Command class="h-3.5 w-3.5" />
      </button>

      <!-- Overflow "More" Popover Menu (Telemetry, Toggles, Docs, Data Export/Import, Reset) -->
      <div ref="moreMenuRef" class="relative shrink-0">
        <button
          type="button"
          class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
          :class="
            moreMenuOpen
              ? 'hud-pill-active'
              : 'border border-transparent text-[#94A3B8] hover:bg-slate-800/60 hover:text-[#F1F5F9]'
          "
          title="更多工具、性能遥测与数据导入导出"
          aria-label="更多菜单"
          @click.stop="toggleMenu('more')"
        >
          <MoreHorizontal class="h-4 w-4" />
        </button>

        <div
          v-if="moreMenuOpen"
          class="hud-surface hud-scroll font-numeric absolute right-0 top-10 z-40 max-h-[calc(100vh-92px)] w-[268px] overflow-y-auto rounded-lg p-1.5 text-[11px]"
        >
          <!-- Live WebGL Telemetry Header -->
          <div
            class="flex items-center justify-between rounded-md bg-slate-950/60 px-2.5 py-1.5 text-[10px]"
          >
            <span class="flex items-center gap-1.5 text-[#94A3B8]">
              <Gauge class="h-3 w-3 text-[#38BDF8]" />
              {{ store.fps }} FPS
            </span>
            <span
              class="flex items-center gap-1.5 font-medium"
              :class="drawCallHealthy ? 'text-[#10B981]' : 'text-[#F59E0B]'"
            >
              <span
                class="h-1.5 w-1.5 rounded-full"
                :class="drawCallHealthy ? 'bg-[#10B981]' : 'bg-[#F59E0B]'"
              />
              DC {{ store.drawCalls }}/{{ drawCallBudget }}
            </span>
          </div>

          <!-- L2 View Helpers -->
          <template v-if="store.viewLevel === 'L2_WAREHOUSE'">
            <div class="mt-1.5 px-2 py-1 text-[9px] uppercase tracking-wider text-[#64748B]">
              视图选项
            </div>
            <button
              type="button"
              class="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
              @click="closeMenusAndRun(() => store.toggleBaselineRoute())"
            >
              <span class="flex items-center gap-2">
                <Route class="h-3.5 w-3.5 text-[#94A3B8]" />
                <span>叠加 S-Shape 基准虚线轨</span>
              </span>
              <span
                class="text-[10px]"
                :class="store.showBaselineRoute ? 'text-[#38BDF8]' : 'text-[#64748B]'"
              >
                {{ store.showBaselineRoute ? '开启' : '关闭' }}
              </span>
            </button>
            <button
              type="button"
              class="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
              @click="closeMenusAndRun(() => store.togglePerformanceMode())"
            >
              <span class="flex items-center gap-2">
                <Zap class="h-3.5 w-3.5 text-[#94A3B8]" />
                <span>极简性能模式（隐藏园区）</span>
              </span>
              <span
                class="text-[10px]"
                :class="store.performanceMode ? 'text-[#38BDF8]' : 'text-[#64748B]'"
              >
                {{ store.performanceMode ? '开启' : '关闭' }}
              </span>
            </button>
          </template>

          <div class="my-1.5 h-px bg-slate-400/15" />

          <!-- Tools & Documentation -->
          <button
            type="button"
            class="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.setAlgorithmModalOpen(true))"
          >
            <span class="flex items-center gap-2">
              <BookOpen class="h-3.5 w-3.5 text-[#94A3B8]" />
              <span>运筹算法与硬约束说明</span>
            </span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.setCommandPaletteOpen(true))"
          >
            <span class="flex items-center gap-2">
              <Command class="h-3.5 w-3.5 text-[#94A3B8]" />
              <span>快捷命令面板</span>
            </span>
            <span class="text-[10px] text-[#64748B]">Ctrl+K</span>
          </button>

          <div class="my-1.5 h-px bg-slate-400/15" />
          <div class="px-2 py-1 text-[9px] uppercase tracking-wider text-[#64748B]">
            数据导出与快照
          </div>

          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.triggerExportInventoryCsv())"
          >
            <Download class="h-3.5 w-3.5 text-[#10B981]" />
            <span>库存盘点表 ({{ store.activeHubId }}.csv)</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.triggerExportWaveCsv())"
          >
            <Download class="h-3.5 w-3.5 text-[#10B981]" />
            <span>当前波次拣货清单 (.csv)</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.triggerExportBenchmarkCsv())"
          >
            <Download class="h-3.5 w-3.5 text-[#10B981]" />
            <span>四算法覆盖对照表 (.csv)</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.triggerExportSnapshotJson())"
          >
            <Download class="h-3.5 w-3.5 text-[#38BDF8]" />
            <span>导出完整快照 wms-snapshot-v1</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.triggerExportOutboundOrdersJson())"
          >
            <Download class="h-3.5 w-3.5 text-[#38BDF8]" />
            <span>导出出库单 outbound-orders-v1</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => emit('requestImportJson'))"
          >
            <Upload class="h-3.5 w-3.5 text-[#F59E0B]" />
            <span>导入快照 JSON 复现现场</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => emit('capturePng'))"
          >
            <Camera class="h-3.5 w-3.5 text-[#94A3B8]" />
            <span>导出高清画布 PNG 截图</span>
          </button>

          <div class="my-1.5 h-px bg-slate-400/15" />
          <div class="flex items-center justify-between px-2 py-1 text-[9px] uppercase tracking-wider text-[#64748B]">
            <span>IndexedDB 场景重置</span>
            <span v-if="store.lastSavedAtIso" class="text-[#10B981]">已存档</span>
          </div>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.resetScenario('normal'))"
          >
            <RotateCcw class="h-3.5 w-3.5 text-[#94A3B8]" />
            <span>重置：常规工作日</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.resetScenario('promo-drift'))"
          >
            <RotateCcw class="h-3.5 w-3.5 text-[#F59E0B]" />
            <span>重置：社区大促漂移</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]"
            @click="closeMenusAndRun(() => store.resetScenario('industrial-surge'))"
          >
            <RotateCcw class="h-3.5 w-3.5 text-[#38BDF8]" />
            <span>重置：工业重货出库</span>
          </button>
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[#EF4444] hover:bg-red-500/10"
            @click="closeMenusAndRun(() => store.clearLocalArchiveOnly())"
          >
            <Trash2 class="h-3.5 w-3.5" />
            <span>仅清除本地存档</span>
          </button>
        </div>
      </div>
    </div>
  </header>
</template>
