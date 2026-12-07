<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  BarChart3,
  BookOpen,
  Building2,
  Camera,
  Command,
  CornerDownLeft,
  Download,
  Globe2,
  Grid2x2,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  Sparkles,
  Upload,
  Zap,
} from 'lucide-vue-next'
import { useWmsStore } from '@/stores/wmsStore'

const emit = defineEmits<{
  capturePng: []
  requestImportJson: []
  returnToL1: []
}>()

interface PaletteItem {
  readonly id: string
  readonly group: string
  readonly label: string
  readonly keywords: string
  readonly icon:
    | 'globe'
    | 'hub'
    | 'grid'
    | 'cutaway'
    | 'perf'
    | 'reslot'
    | 'wave'
    | 'chart'
    | 'book'
    | 'download'
    | 'upload'
    | 'camera'
    | 'reset'
  readonly action: () => void | Promise<void>
}

const store = useWmsStore()
const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLDivElement | null>(null)

const allItems = computed<readonly PaletteItem[]>(() => {
  const hubItems: PaletteItem[] = store.hubs.map((hub) => ({
    id: `hub-${hub.hubId}`,
    group: '枢纽下钻',
    label: `进入 ${hub.name} (${hub.hubId}) 3D 仓内`,
    keywords: `${hub.hubId} ${hub.name} ${hub.nameEn} ${hub.tier} l2 warehouse`,
    icon: 'hub',
    action: () => store.drillDownToHub(hub.hubId),
  }))

  return [
    {
      id: 'view-l1',
      group: '视图导航',
      label: '切换至 L1 日本全境多仓控制塔',
      keywords: 'l1 region map japan control tower overview',
      icon: 'globe',
      action: () => emit('returnToL1'),
    },
    {
      id: 'view-l2',
      group: '视图导航',
      label: `切换至 L2 当前单仓数字孪生 (${store.activeHubId})`,
      keywords: 'l2 warehouse twin interior 3d',
      icon: 'hub',
      action: () => store.drillDownToHub(store.activeHubId),
    },
    ...hubItems,
    {
      id: 'toggle-2d',
      group: '视口控制',
      label: store.cameraMode === 'ortho2d' ? '切换为 3D 透视视角' : '一键切换 2D 正交俯视',
      keywords: '2d 3d ortho perspective camera topdown',
      icon: 'grid',
      action: () => store.toggleCameraMode(),
    },
    {
      id: 'toggle-cutaway',
      group: '视口控制',
      label: store.cutawayEnabled ? '关闭厂房自动剖切（闭合外壳）' : '开启厂房自动剖切',
      keywords: 'cutaway roof shell wall',
      icon: 'cutaway',
      action: () => store.toggleCutaway(),
    },
    {
      id: 'toggle-perf',
      group: '视口控制',
      label: store.performanceMode ? '关闭极简性能模式（显示港区外景）' : '开启极简性能模式（隐藏外景）',
      keywords: 'performance mode yard fps drawcall',
      icon: 'perf',
      action: () => store.togglePerformanceMode(),
    },
    {
      id: 'trigger-reslot',
      group: '运筹优化',
      label: `一键触发 ${store.activeHubId} 3D 货位重排 (Re-Slotting)`,
      keywords: 'reslot slotting golden zone abc optimize',
      icon: 'reslot',
      action: () => store.triggerReSlot(),
    },
    {
      id: 'create-wave',
      group: '运筹优化',
      label: `立即为 ${store.activeHubId} 合单建波次并规划路径`,
      keywords: 'wave picking create dp s-shape',
      icon: 'wave',
      action: () => store.createWaveNow(),
    },
    {
      id: 'open-analytics',
      group: '看板与文档',
      label: '打开 ECharts 深度运筹分析抽屉',
      keywords: 'echarts analytics dashboard chart heatmap benchmark',
      icon: 'chart',
      action: () => store.openAnalyticsDrawer(),
    },
    {
      id: 'open-algo-modal',
      group: '看板与文档',
      label: '打开运筹算法与 5 条硬约束不变量说明',
      keywords: 'algorithm spec docs invariants dp cost',
      icon: 'book',
      action: () => store.setAlgorithmModalOpen(true),
    },
    {
      id: 'export-inv-csv',
      group: '数据导入导出',
      label: `导出当前仓库存盘点表 (inventory-audit-${store.activeHubId}.csv)`,
      keywords: 'export csv inventory audit bom excel',
      icon: 'download',
      action: () => store.triggerExportInventoryCsv(),
    },
    {
      id: 'export-wave-csv',
      group: '数据导入导出',
      label: '导出当前波次拣货清单 (wave-picking.csv)',
      keywords: 'export csv wave picking list',
      icon: 'download',
      action: () => store.triggerExportWaveCsv(),
    },
    {
      id: 'export-bench-csv',
      group: '数据导入导出',
      label: '导出四算法覆盖感知对照表 (algorithm-benchmark.csv)',
      keywords: 'export csv benchmark algorithm comparison',
      icon: 'download',
      action: () => store.triggerExportBenchmarkCsv(),
    },
    {
      id: 'export-snapshot-json',
      group: '数据导入导出',
      label: '导出完整仿真快照 (wms-snapshot-v1.json)',
      keywords: 'export json snapshot backup state',
      icon: 'download',
      action: () => store.triggerExportSnapshotJson(),
    },
    {
      id: 'export-outbound-json',
      group: '数据导入导出',
      label: '导出标准出库单契约 (outbound-orders-v1.json)',
      keywords: 'export json outbound orders tms packing',
      icon: 'download',
      action: () => store.triggerExportOutboundOrdersJson(),
    },
    {
      id: 'import-snapshot-json',
      group: '数据导入导出',
      label: '导入 wms-snapshot-v1.json 快照一键复现现场',
      keywords: 'import json snapshot restore load',
      icon: 'upload',
      action: () => emit('requestImportJson'),
    },
    {
      id: 'export-png',
      group: '数据导入导出',
      label: '导出当前 3D 视口高清 PNG 截图',
      keywords: 'png screenshot capture image canvas',
      icon: 'camera',
      action: () => emit('capturePng'),
    },
    {
      id: 'reset-normal',
      group: '场景重置与存档',
      label: '重置为「常规工作日」并清除本地 IndexedDB 存档',
      keywords: 'reset normal workday clear indexeddb',
      icon: 'reset',
      action: () => store.resetScenario('normal'),
    },
    {
      id: 'reset-promo',
      group: '场景重置与存档',
      label: '重置为「社区大促需求漂移」干净初始态',
      keywords: 'reset promo drift surge clear',
      icon: 'reset',
      action: () => store.resetScenario('promo-drift'),
    },
    {
      id: 'reset-heavy',
      group: '场景重置与存档',
      label: '重置为「工业重货集中出库」干净初始态',
      keywords: 'reset industrial heavy surge clear',
      icon: 'reset',
      action: () => store.resetScenario('industrial-surge'),
    },
  ]
})

const filteredItems = computed<readonly PaletteItem[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) {
    return allItems.value
  }
  return allItems.value.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.group.toLowerCase().includes(q) ||
      item.keywords.toLowerCase().includes(q),
  )
})

function executeItem(item: PaletteItem): void {
  store.setCommandPaletteOpen(false)
  void item.action()
}

function onGlobalKeyDown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    store.setCommandPaletteOpen(!store.commandPaletteOpen)
    return
  }

  if (!store.commandPaletteOpen) {
    return
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    store.setCommandPaletteOpen(false)
    return
  }

  const list = filteredItems.value
  if (list.length === 0) {
    return
  }

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % list.length
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + list.length) % list.length
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const chosen = list[activeIndex.value]
    if (chosen) {
      executeItem(chosen)
    }
  }
}

watch(
  () => store.commandPaletteOpen,
  async (open) => {
    if (open) {
      query.value = ''
      activeIndex.value = 0
      await nextTick()
      inputRef.value?.focus()
    }
  },
)

watch(query, () => {
  activeIndex.value = 0
})

watch(activeIndex, async (idx) => {
  if (!store.commandPaletteOpen) return
  await nextTick()
  const el = listRef.value?.querySelector<HTMLElement>(`[data-palette-idx="${idx}"]`)
  el?.scrollIntoView({ block: 'nearest' })
})

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeyDown)
})
</script>

<template>
  <Transition name="wms-fade">
    <div
      v-if="store.commandPaletteOpen"
      class="fixed inset-0 z-50 flex items-start justify-center bg-[#0E1624]/70 pt-[12vh] backdrop-blur-sm"
      @click.self="store.setCommandPaletteOpen(false)"
    >
      <div
        class="hud-modal-surface w-full max-w-[580px] overflow-hidden rounded-xl"
      >
        <!-- Search Input -->
        <div class="flex items-center gap-2.5 border-b border-slate-400/15 px-4 py-3">
          <Search class="h-4 w-4 text-[#38BDF8]" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            placeholder="输入命令、枢纽代码或操作（如 DP、重排、CSV、JP-OSA）..."
            class="font-numeric w-full bg-transparent text-xs text-[#F1F5F9] placeholder-[#64748B] focus:outline-none"
          />
          <span
            class="font-numeric rounded border border-slate-400/20 px-1.5 py-0.5 text-[10px] text-[#94A3B8]"
          >
            ESC
          </span>
        </div>

        <!-- Filtered Command List -->
        <div ref="listRef" class="hud-scroll max-h-[360px] overflow-y-auto py-1.5">
          <div
            v-if="filteredItems.length === 0"
            class="font-numeric px-4 py-6 text-center text-xs text-[#64748B]"
          >
            无匹配命令
          </div>

          <button
            v-for="(item, idx) in filteredItems"
            :key="item.id"
            :data-palette-idx="idx"
            type="button"
            class="flex w-full cursor-pointer items-center justify-between px-4 py-2 text-left text-xs transition-colors"
            :class="
              idx === activeIndex
                ? 'bg-sky-400/15 text-[#F8FAFC]'
                : 'text-[#CBD5E1] hover:bg-slate-800/50 hover:text-[#F8FAFC]'
            "
            @mouseenter="activeIndex = idx"
            @click="executeItem(item)"
          >
            <div class="flex items-center gap-2.5">
              <Globe2 v-if="item.icon === 'globe'" class="h-3.5 w-3.5 text-[#38BDF8]" />
              <Building2 v-else-if="item.icon === 'hub'" class="h-3.5 w-3.5 text-[#F59E0B]" />
              <Grid2x2 v-else-if="item.icon === 'grid'" class="h-3.5 w-3.5 text-[#38BDF8]" />
              <Scissors v-else-if="item.icon === 'cutaway'" class="h-3.5 w-3.5 text-[#94A3B8]" />
              <Zap v-else-if="item.icon === 'perf'" class="h-3.5 w-3.5 text-[#38BDF8]" />
              <Sparkles v-else-if="item.icon === 'reslot'" class="h-3.5 w-3.5 text-[#F59E0B]" />
              <Plus v-else-if="item.icon === 'wave'" class="h-3.5 w-3.5 text-[#10B981]" />
              <BarChart3 v-else-if="item.icon === 'chart'" class="h-3.5 w-3.5 text-[#38BDF8]" />
              <BookOpen v-else-if="item.icon === 'book'" class="h-3.5 w-3.5 text-[#94A3B8]" />
              <Download v-else-if="item.icon === 'download'" class="h-3.5 w-3.5 text-[#38BDF8]" />
              <Upload v-else-if="item.icon === 'upload'" class="h-3.5 w-3.5 text-[#F59E0B]" />
              <Camera v-else-if="item.icon === 'camera'" class="h-3.5 w-3.5 text-[#94A3B8]" />
              <RotateCcw v-else class="h-3.5 w-3.5 text-[#F59E0B]" />
              <span>{{ item.label }}</span>
            </div>

            <div class="font-numeric flex items-center gap-2 text-[10px]">
              <span class="text-[#64748B]">{{ item.group }}</span>
              <CornerDownLeft v-if="idx === activeIndex" class="h-3 w-3 text-[#38BDF8]" />
            </div>
          </button>
        </div>

        <!-- Footer Shortcut Legend -->
        <div
          class="font-numeric flex items-center justify-between border-t border-slate-400/15 bg-slate-950/60 px-4 py-1.5 text-[10px] text-[#64748B]"
        >
          <span class="flex items-center gap-1">
            <Command class="h-3 w-3" />
            Ctrl+K / Cmd+K 随时呼出
          </span>
          <span>↑↓ 导航 · Enter 执行 · Esc 关闭</span>
        </div>
      </div>
    </div>
  </Transition>
</template>
