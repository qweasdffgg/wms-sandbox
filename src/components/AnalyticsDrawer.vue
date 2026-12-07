<script setup lang="ts">
import type { ECharts } from 'echarts/core'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  BarChart3,
  Download,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-vue-next'
import type { PickingAlgorithm, SlottingStrategy } from '@/engine/types'
import { useWmsStore } from '@/stores/wmsStore'
import { getEChartsCore } from './chartRuntime'

const store = useWmsStore()

const drawerBodyRef = ref<HTMLDivElement | null>(null)
const pickingEl = ref<HTMLDivElement | null>(null)
const slottingEl = ref<HTMLDivElement | null>(null)
const heatmapEl = ref<HTMLDivElement | null>(null)
const networkEl = ref<HTMLDivElement | null>(null)

let pickingChart: ECharts | null = null
let slottingChart: ECharts | null = null
let heatmapChart: ECharts | null = null
let networkChart: ECharts | null = null
let resizeObserver: ResizeObserver | null = null

const MONO_FONT = '"JetBrains Mono", "IBM Plex Mono", "Cascadia Mono", Consolas, monospace'

const TOOLTIP_BASE = {
  backgroundColor: 'rgba(13, 19, 31, 0.94)',
  borderColor: 'rgba(148, 163, 184, 0.22)',
  borderWidth: 1,
  confine: true,
  padding: [8, 10],
  textStyle: { color: '#F1F5F9', fontFamily: MONO_FONT, fontSize: 11 },
  extraCssText:
    'backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border-radius: 8px; box-shadow: 0 10px 28px rgba(2, 6, 23, 0.55); font-variant-numeric: tabular-nums;',
} as const

const activeDrawerTab = ref<'L1' | 'L2'>(store.viewLevel === 'L1_REGION' ? 'L1' : 'L2')
const isL1Focus = computed(() => activeDrawerTab.value === 'L1')

watch(
  () => store.viewLevel,
  (lvl) => {
    activeDrawerTab.value = lvl === 'L1_REGION' ? 'L1' : 'L2'
  },
)

function disposeAllCharts(): void {
  resizeObserver?.disconnect()
  resizeObserver = null
  pickingChart?.dispose()
  pickingChart = null
  slottingChart?.dispose()
  slottingChart = null
  heatmapChart?.dispose()
  heatmapChart = null
  networkChart?.dispose()
  networkChart = null
}

function renderPickingChart(): void {
  if (!pickingChart || !store.benchmarkResult) {
    return
  }
  const algos: readonly PickingAlgorithm[] = ['s-shape', 'return', 'largest-gap', 'dp-optimal']
  const labels = ['S-Shape', 'Return', 'Largest Gap', 'DP 最优']
  const distances = algos.map((a) =>
    Number((store.benchmarkResult!.results[a].route.horizontalDistanceMm / 1000).toFixed(1)),
  )
  const totals = algos.map((a) =>
    Number(store.benchmarkResult!.results[a].route.totalSeconds.toFixed(1)),
  )
  const uphs = algos.map((a) =>
    Number(store.benchmarkResult!.results[a].route.estimatedUph.toFixed(0)),
  )

  pickingChart.setOption({
    backgroundColor: 'transparent',
    color: ['#10B981', '#64748B', '#38BDF8'],
    animationDuration: 260,
    animationDurationUpdate: 0,
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(56, 189, 248, 0.06)' } },
    },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 8,
      itemGap: 12,
      textStyle: { color: '#94A3B8', fontFamily: MONO_FONT, fontSize: 10 },
    },
    grid: { top: 52, left: 44, right: 44, bottom: 24 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.16)' } },
      axisTick: { show: false },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: [
      {
        type: 'value',
        name: 'm / s',
        nameGap: 10,
        nameTextStyle: { color: '#64748B', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.08)' } },
        axisLabel: { color: '#94A3B8', fontFamily: MONO_FONT, fontSize: 10 },
      },
      {
        type: 'value',
        name: 'UPH',
        nameGap: 10,
        nameTextStyle: { color: '#38BDF8', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { show: false },
        axisLabel: { color: '#38BDF8', fontFamily: MONO_FONT, fontSize: 10 },
      },
    ],
    series: [
      {
        name: '行走距离(m)',
        type: 'bar',
        barMaxWidth: 20,
        itemStyle: { color: '#10B981', borderRadius: [3, 3, 0, 0] },
        data: distances.map((v, idx) => {
          const isSelected = algos[idx] === store.pickingAlgorithm
          return {
            value: v,
            itemStyle: {
              color: idx === 3 ? '#10B981' : idx === 0 ? '#F59E0B' : '#475569',
              borderColor: isSelected ? '#38BDF8' : 'transparent',
              borderWidth: isSelected ? 1.5 : 0,
              borderRadius: [3, 3, 0, 0],
            },
          }
        }),
      },
      {
        name: '综合耗时(s)',
        type: 'bar',
        barMaxWidth: 20,
        itemStyle: { color: '#64748B', borderRadius: [3, 3, 0, 0] },
        data: totals,
      },
      {
        name: '预估 UPH',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        symbolSize: 6,
        lineStyle: { color: '#38BDF8', width: 2 },
        itemStyle: { color: '#38BDF8' },
        data: uphs,
      },
    ],
  })
}

function renderSlottingChart(): void {
  if (!slottingChart || !store.slottingBenchmarkResult) {
    return
  }
  const strategies: readonly SlottingStrategy[] = [
    'random-empty',
    'nearest-empty',
    'abc-golden-zone',
    'reslotting',
  ]
  const labels = ['随机基准', '就近空位', 'ABC 黄金层', '3D 重排']
  const ev = store.slottingBenchmarkResult.evaluations

  const goldenPct = strategies.map((s) => Number((ev[s].goldenZoneHitRate * 100).toFixed(1)))
  const totalSec = strategies.map((s) => Number(ev[s].totalEstimatedSeconds.toFixed(1)))
  const avgVert = strategies.map((s) => Number(ev[s].avgVerticalSeconds.toFixed(2)))

  slottingChart.setOption({
    backgroundColor: 'transparent',
    color: ['#38BDF8', '#10B981'],
    animationDuration: 260,
    animationDurationUpdate: 0,
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(56, 189, 248, 0.06)' } },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? (params as Array<{ dataIndex?: number; name?: string }>) : []
        const idx = list[0]?.dataIndex ?? 0
        const name = labels[idx] ?? ''
        return [
          `<div style="margin-bottom:4px;font-weight:600;color:#F8FAFC">${name}</div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:#94A3B8">预估总耗时</span><strong style="color:#F1F5F9">${totalSec[idx]}s</strong></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:#94A3B8">L2 黄金层命中</span><strong style="color:#10B981">${goldenPct[idx]}%</strong></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:#94A3B8">均垂直存取</span><strong style="color:#F59E0B">${avgVert[idx]}s</strong></div>`,
        ].join('')
      },
    },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 8,
      itemGap: 14,
      textStyle: { color: '#94A3B8', fontFamily: MONO_FONT, fontSize: 10 },
    },
    grid: { top: 52, left: 46, right: 44, bottom: 24 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.16)' } },
      axisTick: { show: false },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: [
      {
        type: 'value',
        name: '耗时(s)',
        nameGap: 10,
        nameTextStyle: { color: '#64748B', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.08)' } },
        axisLabel: { color: '#94A3B8', fontFamily: MONO_FONT, fontSize: 10 },
      },
      {
        type: 'value',
        name: '黄金层%',
        nameGap: 10,
        max: 100,
        nameTextStyle: { color: '#10B981', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { show: false },
        axisLabel: { color: '#10B981', fontFamily: MONO_FONT, fontSize: 10 },
      },
    ],
    series: [
      {
        name: '预估总耗时(s)',
        type: 'bar',
        barMaxWidth: 24,
        itemStyle: { color: '#38BDF8', borderRadius: [3, 3, 0, 0] },
        data: totalSec.map((v, idx) => ({
          value: v,
          itemStyle: {
            color: idx >= 2 ? '#38BDF8' : '#475569',
            borderRadius: [3, 3, 0, 0],
          },
        })),
      },
      {
        name: 'L2 黄金层命中(%)',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        symbolSize: 6,
        lineStyle: { color: '#10B981', width: 2 },
        itemStyle: { color: '#10B981' },
        data: goldenPct,
      },
    ],
  })
}

function renderAisleHeatmapChart(): void {
  if (!heatmapChart || !store.hubTopology) {
    return
  }
  const aisleCount = store.hubTopology.aisleCount
  const levelCount = store.hubTopology.levelCount
  const aisleLabels = Array.from(
    { length: aisleCount },
    (_, i) => `A${String(i + 1).padStart(2, '0')}`,
  )
  const levelLabels = Array.from({ length: levelCount }, (_, i) => `L${i + 1}`)

  // Accumulate heat per (aisleIdx, levelIdx) from live waves + SKU velocity across occupied slots
  const matrix = Array.from({ length: aisleCount }, () => new Array<number>(levelCount).fill(0))

  for (const wave of store.recentWaves) {
    for (const stop of wave.stops) {
      const ai = stop.address.aisle - 1
      const li = stop.level - 1
      if (ai >= 0 && ai < aisleCount && li >= 0 && li < levelCount) {
        matrix[ai]![li] = (matrix[ai]![li] ?? 0) + stop.quantity * 3
      }
    }
  }

  for (const slot of store.hubSlots) {
    if (slot.skuId !== null && slot.onHandQty > 0) {
      const ai = slot.address.aisle - 1
      const li = slot.address.level - 1
      if (ai >= 0 && ai < aisleCount && li >= 0 && li < levelCount) {
        const vel = store.skuVelocity[slot.skuId] ?? 1
        matrix[ai]![li] = (matrix[ai]![li] ?? 0) + Math.max(1, Math.round(vel * 0.5))
      }
    }
  }

  const points: [number, number, number][] = []
  let maxVal = 1
  for (let a = 0; a < aisleCount; a += 1) {
    for (let l = 0; l < levelCount; l += 1) {
      const val = matrix[a]?.[l] ?? 0
      if (val > maxVal) maxVal = val
      points.push([a, l, val])
    }
  }

  const styledPoints = points.map(([a, l, val]) => {
    const ratio = maxVal > 0 ? val / maxVal : 0
    const labelColor =
      val === 0
        ? 'rgba(148, 163, 184, 0.28)'
        : ratio >= 0.42
          ? '#0D131F'
          : '#F1F5F9'
    return {
      value: [a, l, val],
      label: {
        color: labelColor,
        fontWeight: ratio >= 0.42 ? 700 : 500,
      },
    }
  })

  heatmapChart.setOption({
    backgroundColor: 'transparent',
    animationDuration: 260,
    animationDurationUpdate: 0,
    tooltip: {
      ...TOOLTIP_BASE,
      position: 'top',
      formatter: (params: unknown) => {
        const p = params as { value?: [number, number, number] }
        if (!p.value) return ''
        const [aIdx, lIdx, v] = p.value
        return `<div style="font-weight:600;color:#F8FAFC;margin-bottom:2px">${aisleLabels[aIdx] ?? ''} · ${levelLabels[lIdx] ?? ''}</div><div style="display:flex;justify-content:space-between;gap:12px"><span style="color:#94A3B8">拣选热度指数</span><strong style="color:#38BDF8">${v}</strong></div>`
      },
    },
    grid: { top: 14, left: 36, right: 58, bottom: 24 },
    xAxis: {
      type: 'category',
      data: aisleLabels,
      splitArea: { show: false },
      axisLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.16)' } },
      axisTick: { show: false },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: {
      type: 'category',
      data: levelLabels,
      splitArea: { show: false },
      axisLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.16)' } },
      axisTick: { show: false },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    visualMap: {
      min: 0,
      max: maxVal,
      calculable: false,
      orient: 'vertical',
      right: 6,
      top: 'center',
      itemWidth: 10,
      itemHeight: 96,
      text: [String(maxVal), '0'],
      textGap: 6,
      textStyle: { color: '#94A3B8', fontFamily: MONO_FONT, fontSize: 9 },
      inRange: {
        color: ['#0F172A', '#1E3A5F', '#0EA5E9', '#10B981', '#F59E0B'],
      },
    },
    series: [
      {
        name: '巷道访问热度',
        type: 'heatmap',
        data: styledPoints,
        label: {
          show: true,
          fontFamily: MONO_FONT,
          fontSize: 9,
        },
        itemStyle: {
          borderColor: '#0D131F',
          borderWidth: 2,
          borderRadius: 2,
        },
      },
    ],
  })
}

function renderNetworkChart(): void {
  if (!networkChart) {
    return
  }
  const hubIds = store.hubs.map((h) => h.hubId)
  const labels = store.hubs.map((h) => h.hubId.replace('JP-', ''))
  const utils = hubIds.map((id) =>
    Number(((store.hubTelemetry[id]?.slotUtilizationRatio ?? 0) * 100).toFixed(1)),
  )
  const slas = hubIds.map((id) =>
    Number(((store.hubTelemetry[id]?.slaComplianceRate ?? 1) * 100).toFixed(1)),
  )
  const pending = hubIds.map((id) => store.hubTelemetry[id]?.pendingOrderCount ?? 0)
  const inTransit = hubIds.map(
    (id) =>
      (store.hubTelemetry[id]?.inTransitInboundCount ?? 0) +
      (store.hubTelemetry[id]?.inTransitOutboundCount ?? 0),
  )

  networkChart.setOption({
    backgroundColor: 'transparent',
    animationDuration: 260,
    animationDurationUpdate: 0,
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(56, 189, 248, 0.06)' } },
    },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 9,
      itemHeight: 7,
      itemGap: 8,
      textStyle: { color: '#94A3B8', fontFamily: MONO_FONT, fontSize: 10 },
    },
    grid: { top: 54, left: 42, right: 42, bottom: 24 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.16)' } },
      axisTick: { show: false },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: [
      {
        type: 'value',
        name: '%',
        nameGap: 10,
        max: 100,
        nameTextStyle: { color: '#64748B', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(148, 163, 184, 0.08)' } },
        axisLabel: { color: '#94A3B8', fontFamily: MONO_FONT, fontSize: 10 },
      },
      {
        type: 'value',
        name: '单量',
        nameGap: 10,
        nameTextStyle: { color: '#F59E0B', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { show: false },
        axisLabel: { color: '#F59E0B', fontFamily: MONO_FONT, fontSize: 10 },
      },
    ],
    series: [
      {
        name: '库容率(%)',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: { color: '#475569', borderRadius: [3, 3, 0, 0] },
        data: utils,
      },
      {
        name: 'SLA 达成(%)',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: { color: '#10B981', borderRadius: [3, 3, 0, 0] },
        data: slas,
      },
      {
        name: '待处理订单',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        lineStyle: { color: '#F59E0B', width: 2 },
        itemStyle: { color: '#F59E0B' },
        data: pending,
      },
      {
        name: '在途调拨',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        lineStyle: { color: '#38BDF8', width: 1.5, type: 'dashed' },
        itemStyle: { color: '#38BDF8' },
        data: inTransit,
      },
    ],
  })
}

function resizeAllCharts(): void {
  pickingChart?.resize()
  slottingChart?.resize()
  heatmapChart?.resize()
  networkChart?.resize()
}

function renderAllCharts(): void {
  renderPickingChart()
  renderSlottingChart()
  renderAisleHeatmapChart()
  renderNetworkChart()
}

async function mountCharts(): Promise<void> {
  await nextTick()
  if (!store.analyticsDrawerOpen) {
    return
  }
  disposeAllCharts()
  const echarts = getEChartsCore()

  if (pickingEl.value) pickingChart = echarts.init(pickingEl.value)
  if (slottingEl.value) slottingChart = echarts.init(slottingEl.value)
  if (heatmapEl.value) heatmapChart = echarts.init(heatmapEl.value)
  if (networkEl.value) networkChart = echarts.init(networkEl.value)

  renderAllCharts()

  if (drawerBodyRef.value) {
    resizeObserver = new ResizeObserver(() => {
      resizeAllCharts()
    })
    resizeObserver.observe(drawerBodyRef.value)
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !store.commandPaletteOpen &&
    !store.algorithmModalOpen &&
    store.analyticsDrawerOpen
  ) {
    event.preventDefault()
    event.stopImmediatePropagation()
    store.closeAnalyticsDrawer()
  }
}

watch(
  () => store.analyticsDrawerOpen,
  (open) => {
    if (open) {
      void mountCharts()
    } else {
      disposeAllCharts()
    }
  },
)

watch(
  [
    () => store.benchmarkResult,
    () => store.slottingBenchmarkResult,
    () => store.lastReSlotReport,
    () => store.pickingAlgorithm,
    () => store.activeHubId,
    () => store.stateRevision,
    () => store.viewLevel,
  ],
  () => {
    if (store.analyticsDrawerOpen) {
      renderAllCharts()
    }
  },
)

watch(activeDrawerTab, async () => {
  if (store.analyticsDrawerOpen) {
    await nextTick()
    resizeAllCharts()
    renderAllCharts()
  }
})

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
  disposeAllCharts()
})
</script>

<template>
  <Transition name="wms-fade">
    <div
      v-if="store.analyticsDrawerOpen"
      class="fixed inset-0 z-40 flex items-center justify-end bg-[#0E1624]/60 backdrop-blur-xs"
      @click.self="store.closeAnalyticsDrawer()"
    >
      <aside
        class="hud-modal-surface flex h-full w-[min(92vw,880px)] flex-col border-y-0 border-r-0"
      >
      <!-- Header -->
      <div class="flex items-center justify-between border-b border-slate-400/15 px-5 py-3.5">
        <div class="flex items-center gap-2.5">
          <BarChart3 class="h-4 w-4 text-[#38BDF8]" />
          <h2 class="font-numeric text-sm font-semibold tracking-wider text-[#F1F5F9]">
            ECharts 深度运筹分析看板
          </h2>
          <!-- Interactive L1 / L2 Analytical Perspective Switcher -->
          <div class="flex items-center rounded-md border border-slate-400/15 bg-slate-950/60 p-0.5">
            <button
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[10px] font-medium transition-colors"
              :class="
                isL1Focus
                  ? 'hud-pill-active font-semibold'
                  : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
              "
              @click="activeDrawerTab = 'L1'"
            >
              L1 全网多仓
            </button>
            <button
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[10px] font-medium transition-colors"
              :class="
                !isL1Focus
                  ? 'hud-pill-active font-semibold'
                  : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
              "
              @click="activeDrawerTab = 'L2'"
            >
              L2 {{ store.activeHubConfig.name }}
            </button>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded-md border border-slate-400/20 bg-slate-900/70 px-2.5 py-1 text-[11px] text-[#CBD5E1] transition-colors hover:border-slate-400/40 hover:text-[#F8FAFC]"
            @click="
              () => {
                void store.refreshBenchmark()
                void store.refreshSlottingBenchmark()
              }
            "
          >
            <RefreshCw class="h-3 w-3" />
            <span>刷新评测</span>
          </button>

          <button
            type="button"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded-md border border-sky-400/35 bg-sky-400/12 px-2.5 py-1 text-[11px] font-medium text-[#F1F5F9] transition-colors hover:border-sky-400/55 hover:bg-sky-400/20"
            @click="store.triggerExportBenchmarkCsv()"
          >
            <Download class="h-3 w-3 text-[#38BDF8]" />
            <span>导出对照 CSV</span>
          </button>

          <button
            type="button"
            class="cursor-pointer rounded-md border border-slate-400/20 p-1 text-[#94A3B8] transition-colors hover:border-slate-400/40 hover:text-[#F1F5F9]"
            title="关闭分析抽屉 (Esc)"
            @click="store.closeAnalyticsDrawer()"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
      </div>

      <!-- Coverage-Aware Guardrail Summary Bar -->
      <div
        class="font-numeric flex flex-wrap items-center justify-between gap-3 border-b border-slate-400/15 bg-slate-950/60 px-5 py-2 text-[11px]"
      >
        <div class="flex items-center gap-4">
          <span class="text-[#94A3B8]">
            完整履约率
            <strong class="text-[#10B981]">
              {{ ((store.kpi?.fulfillmentRate ?? 1) * 100).toFixed(1) }}%
            </strong>
          </span>
          <span class="text-[#94A3B8]">
            缺货挂起(Backorder)
            <strong :class="(store.kpi?.backorderCount ?? 0) > 0 ? 'text-[#F59E0B]' : 'text-[#F1F5F9]'">
              {{ store.kpi?.backorderCount ?? 0 }}
            </strong>
          </span>
          <span class="text-[#94A3B8]">
            SLA 违约
            <strong :class="(store.kpi?.slaBreachCount ?? 0) > 0 ? 'text-[#EF4444]' : 'text-[#F1F5F9]'">
              {{ store.kpi?.slaBreachCount ?? 0 }}
            </strong>
          </span>
          <span class="text-[#94A3B8]">
            在途跨仓调拨
            <strong class="text-[#38BDF8]">{{ store.networkInTransitCount }}</strong>
          </span>
        </div>

        <button
          type="button"
          :disabled="store.isBusy"
          class="hud-cta-amber flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-0.5 text-[10px] font-semibold transition-all disabled:opacity-45"
          @click="store.triggerReSlot()"
        >
          <Sparkles class="h-3 w-3" />
          <span>立即重排 {{ store.activeHubId }} 货位</span>
        </button>
      </div>

      <!-- 4 High-Density ECharts Grid (Reordered dynamically for L1 vs L2 priority) -->
      <div
        ref="drawerBodyRef"
        class="hud-scroll grid flex-1 grid-cols-2 auto-rows-[minmax(252px,1fr)] gap-3 overflow-y-auto p-4"
      >
        <!-- Chart 4: Multi-Hub Network Health (Promoted first in L1 tab) -->
        <div
          class="flex min-h-0 flex-col rounded-lg border border-slate-400/15 bg-slate-950/55 p-3"
          :class="isL1Focus ? 'order-1' : 'order-4'"
        >
          <div class="mb-1.5 flex shrink-0 items-center justify-between gap-2">
            <span class="font-numeric truncate text-xs font-semibold text-[#F1F5F9]">
              多仓全网库容与履约健康度对比 (5 Hubs)
            </span>
            <span class="font-numeric shrink-0 text-[10px] text-[#64748B]">L1 GLOBAL</span>
          </div>
          <div ref="networkEl" class="min-h-[205px] w-full flex-1" />
        </div>

        <!-- Chart 1: 4 Picking Algorithms Fair Comparison -->
        <div
          class="flex min-h-0 flex-col rounded-lg border border-slate-400/15 bg-slate-950/55 p-3"
          :class="isL1Focus ? 'order-2' : 'order-1'"
        >
          <div class="mb-1.5 flex shrink-0 items-center justify-between gap-2">
            <span class="font-numeric truncate text-xs font-semibold text-[#F1F5F9]">
              四类拣货路径算法公平对照 ({{ store.activeHubId }})
            </span>
            <span class="font-numeric shrink-0 text-[10px] text-[#38BDF8]">
              {{ store.benchmarkResult?.stopCount ?? 0 }} STOPS
            </span>
          </div>
          <div ref="pickingEl" class="min-h-[205px] w-full flex-1" />
        </div>

        <!-- Chart 2: 3D Slotting & Re-Slotting Gain Comparison -->
        <div
          class="flex min-h-0 flex-col rounded-lg border border-slate-400/15 bg-slate-950/55 p-3"
          :class="isL1Focus ? 'order-3' : 'order-2'"
        >
          <div class="mb-1.5 flex shrink-0 items-center justify-between gap-2">
            <span class="font-numeric truncate text-xs font-semibold text-[#F1F5F9]">
              3D 货位策略与 Re-Slotting 重排收益
            </span>
            <span class="font-numeric shrink-0 text-[10px] text-[#F59E0B]">
              L2 GOLDEN ZONE
            </span>
          </div>
          <div ref="slottingEl" class="min-h-[205px] w-full flex-1" />
        </div>

        <!-- Chart 3: Aisle x Level Congestion & Access Heatmap -->
        <div
          class="flex min-h-0 flex-col rounded-lg border border-slate-400/15 bg-slate-950/55 p-3"
          :class="isL1Focus ? 'order-4' : 'order-3'"
        >
          <div class="mb-1.5 flex shrink-0 items-center justify-between gap-2">
            <span class="font-numeric truncate text-xs font-semibold text-[#F1F5F9]">
              巷道拥堵与 L1–L4 访问热度分布 ({{ store.activeHubId }})
            </span>
            <span class="font-numeric shrink-0 text-[10px] text-[#64748B]">HEATMAP</span>
          </div>
          <div ref="heatmapEl" class="min-h-[205px] w-full flex-1" />
        </div>
      </div>
      </aside>
    </div>
  </Transition>
</template>
