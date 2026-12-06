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

const MONO_FONT = '"JetBrains Mono", "IBM Plex Mono", Consolas, monospace'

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
    animationDuration: 320,
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#14161A',
      borderColor: 'rgba(255,255,255,0.16)',
      textStyle: { color: '#E5E7EB', fontFamily: MONO_FONT, fontSize: 11 },
    },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 8,
      itemGap: 12,
      textStyle: { color: '#9CA3AF', fontFamily: MONO_FONT, fontSize: 10 },
    },
    grid: { top: 48, left: 42, right: 44, bottom: 26 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.14)' } },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: [
      {
        type: 'value',
        name: 'm / s',
        nameGap: 10,
        nameTextStyle: { color: '#6B7280', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
        axisLabel: { color: '#9CA3AF', fontFamily: MONO_FONT, fontSize: 10 },
      },
      {
        type: 'value',
        name: 'UPH',
        nameGap: 10,
        nameTextStyle: { color: '#00E599', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { show: false },
        axisLabel: { color: '#00E599', fontFamily: MONO_FONT, fontSize: 10 },
      },
    ],
    series: [
      {
        name: '行走距离(m)',
        type: 'bar',
        barMaxWidth: 20,
        data: distances.map((v, idx) => ({
          value: v,
          itemStyle: { color: idx === 3 ? '#00E599' : idx === 0 ? '#FF4D00' : '#475569' },
        })),
      },
      {
        name: '综合耗时(s)',
        type: 'bar',
        barMaxWidth: 20,
        itemStyle: { color: '#64748B' },
        data: totals,
      },
      {
        name: '预估 UPH',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        symbolSize: 6,
        lineStyle: { color: '#00E599', width: 2 },
        itemStyle: { color: '#00E599' },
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
    animationDuration: 320,
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#14161A',
      borderColor: 'rgba(255,255,255,0.16)',
      textStyle: { color: '#E5E7EB', fontFamily: MONO_FONT, fontSize: 11 },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? (params as Array<{ dataIndex?: number; name?: string }>) : []
        const idx = list[0]?.dataIndex ?? 0
        const name = labels[idx] ?? ''
        return [
          `<strong>${name}</strong>`,
          `预估总耗时: <strong>${totalSec[idx]}s</strong>`,
          `L2 黄金层命中: <strong style="color:#00E599">${goldenPct[idx]}%</strong>`,
          `均垂直存取耗时: <strong style="color:#FF4D00">${avgVert[idx]}s</strong>`,
        ].join('<br/>')
      },
    },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 8,
      itemGap: 14,
      textStyle: { color: '#9CA3AF', fontFamily: MONO_FONT, fontSize: 10 },
    },
    grid: { top: 48, left: 42, right: 44, bottom: 26 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.14)' } },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: [
      {
        type: 'value',
        name: '耗时(s)',
        nameGap: 10,
        nameTextStyle: { color: '#6B7280', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
        axisLabel: { color: '#9CA3AF', fontFamily: MONO_FONT, fontSize: 10 },
      },
      {
        type: 'value',
        name: '黄金层%',
        nameGap: 10,
        max: 100,
        nameTextStyle: { color: '#00E599', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { show: false },
        axisLabel: { color: '#00E599', fontFamily: MONO_FONT, fontSize: 10 },
      },
    ],
    series: [
      {
        name: '预估总耗时(s)',
        type: 'bar',
        barMaxWidth: 24,
        data: totalSec.map((v, idx) => ({
          value: v,
          itemStyle: { color: idx >= 2 ? '#00E599' : '#475569' },
        })),
      },
      {
        name: 'L2 黄金层命中(%)',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        symbolSize: 6,
        lineStyle: { color: '#00E599', width: 2 },
        itemStyle: { color: '#00E599' },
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
        ? 'rgba(229, 231, 235, 0.24)'
        : ratio >= 0.42
          ? '#0B0C0E'
          : '#E5E7EB'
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
    animationDuration: 280,
    tooltip: {
      position: 'top',
      backgroundColor: '#14161A',
      borderColor: 'rgba(255,255,255,0.16)',
      textStyle: { color: '#E5E7EB', fontFamily: MONO_FONT, fontSize: 11 },
      formatter: (params: unknown) => {
        const p = params as { value?: [number, number, number] }
        if (!p.value) return ''
        const [aIdx, lIdx, v] = p.value
        return `${aisleLabels[aIdx] ?? ''} · ${levelLabels[lIdx] ?? ''}<br/>拣选热度指数: <strong>${v}</strong>`
      },
    },
    grid: { top: 14, left: 36, right: 54, bottom: 26 },
    xAxis: {
      type: 'category',
      data: aisleLabels,
      splitArea: { show: false },
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.14)' } },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: {
      type: 'category',
      data: levelLabels,
      splitArea: { show: false },
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.14)' } },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    visualMap: {
      min: 0,
      max: maxVal,
      calculable: false,
      orient: 'vertical',
      right: 4,
      top: 'center',
      itemWidth: 10,
      itemHeight: 110,
      textStyle: { color: '#9CA3AF', fontFamily: MONO_FONT, fontSize: 9 },
      inRange: {
        color: ['#11141B', '#1E3A5F', '#00E599', '#F59E0B', '#FF4D00'],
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
          borderColor: '#0B0C0E',
          borderWidth: 2,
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
    animationDuration: 320,
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#14161A',
      borderColor: 'rgba(255,255,255,0.16)',
      textStyle: { color: '#E5E7EB', fontFamily: MONO_FONT, fontSize: 11 },
    },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 8,
      itemGap: 10,
      textStyle: { color: '#9CA3AF', fontFamily: MONO_FONT, fontSize: 10 },
    },
    grid: { top: 48, left: 40, right: 40, bottom: 26 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.14)' } },
      axisLabel: { color: '#CBD5E1', fontFamily: MONO_FONT, fontSize: 10, interval: 0 },
    },
    yAxis: [
      {
        type: 'value',
        name: '%',
        nameGap: 10,
        max: 100,
        nameTextStyle: { color: '#6B7280', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
        axisLabel: { color: '#9CA3AF', fontFamily: MONO_FONT, fontSize: 10 },
      },
      {
        type: 'value',
        name: '单量',
        nameGap: 10,
        nameTextStyle: { color: '#FF4D00', fontFamily: MONO_FONT, fontSize: 9 },
        splitLine: { show: false },
        axisLabel: { color: '#FF4D00', fontFamily: MONO_FONT, fontSize: 10 },
      },
    ],
    series: [
      {
        name: '库容率(%)',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: { color: '#475569' },
        data: utils,
      },
      {
        name: 'SLA 达成(%)',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: { color: '#00E599' },
        data: slas,
      },
      {
        name: '待处理订单',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        lineStyle: { color: '#FF4D00', width: 2 },
        itemStyle: { color: '#FF4D00' },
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
      pickingChart?.resize()
      slottingChart?.resize()
      heatmapChart?.resize()
      networkChart?.resize()
    })
    resizeObserver.observe(drawerBodyRef.value)
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && store.analyticsDrawerOpen) {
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
    () => store.stateRevision,
    () => store.viewLevel,
  ],
  () => {
    if (store.analyticsDrawerOpen) {
      renderAllCharts()
    }
  },
)

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
  disposeAllCharts()
})
</script>

<template>
  <div
    v-if="store.analyticsDrawerOpen"
    class="fixed inset-0 z-40 flex items-center justify-end bg-[#0B0C0E]/55 backdrop-blur-xs"
    @click.self="store.closeAnalyticsDrawer()"
  >
    <aside
      class="flex h-full w-[min(92vw,880px)] flex-col border-l border-white/15 bg-[#14161A]/95 shadow-2xl backdrop-blur-xl"
    >
      <!-- Header -->
      <div class="flex items-center justify-between border-b border-white/10 px-5 py-3.5">
        <div class="flex items-center gap-2.5">
          <BarChart3 class="h-4 w-4 text-[#00E599]" />
          <h2 class="font-numeric text-sm font-semibold tracking-wider text-[#E5E7EB]">
            ECharts 深度运筹分析看板
          </h2>
          <!-- Interactive L1 / L2 Analytical Perspective Switcher -->
          <div class="flex items-center rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
            <button
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[10px] font-semibold transition-colors"
              :class="
                isL1Focus
                  ? 'bg-[#00E599]/20 text-[#00E599]'
                  : 'text-white/55 hover:text-white'
              "
              @click="activeDrawerTab = 'L1'"
            >
              L1 全网多仓
            </button>
            <button
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[10px] font-semibold transition-colors"
              :class="
                !isL1Focus
                  ? 'bg-[#FF4D00]/20 text-[#FF4D00]'
                  : 'text-white/55 hover:text-white'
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
            class="font-numeric flex cursor-pointer items-center gap-1 rounded border border-white/15 bg-[#0B0C0E]/80 px-2.5 py-1 text-[11px] text-white/75 transition-colors hover:border-white/30 hover:text-white"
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
            class="font-numeric flex cursor-pointer items-center gap-1 rounded border border-[#00E599]/45 bg-[#00E599]/10 px-2.5 py-1 text-[11px] font-semibold text-[#00E599] transition-colors hover:bg-[#00E599] hover:text-[#0B0C0E]"
            @click="store.triggerExportBenchmarkCsv()"
          >
            <Download class="h-3 w-3" />
            <span>导出对照 CSV</span>
          </button>

          <button
            type="button"
            class="cursor-pointer rounded border border-white/15 p-1 text-white/60 transition-colors hover:border-white/30 hover:text-white"
            title="关闭分析抽屉 (Esc)"
            @click="store.closeAnalyticsDrawer()"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
      </div>

      <!-- Coverage-Aware Guardrail Summary Bar -->
      <div
        class="font-numeric flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0B0C0E]/70 px-5 py-2 text-[11px]"
      >
        <div class="flex items-center gap-4">
          <span class="text-white/50">
            完整履约率
            <strong class="text-[#00E599]">
              {{ ((store.kpi?.fulfillmentRate ?? 1) * 100).toFixed(1) }}%
            </strong>
          </span>
          <span class="text-white/50">
            缺货挂起(Backorder)
            <strong :class="(store.kpi?.backorderCount ?? 0) > 0 ? 'text-[#FF4D00]' : 'text-[#E5E7EB]'">
              {{ store.kpi?.backorderCount ?? 0 }}
            </strong>
          </span>
          <span class="text-white/50">
            SLA 违约
            <strong :class="(store.kpi?.slaBreachCount ?? 0) > 0 ? 'text-[#FF4D00]' : 'text-[#E5E7EB]'">
              {{ store.kpi?.slaBreachCount ?? 0 }}
            </strong>
          </span>
          <span class="text-white/50">
            在途跨仓调拨
            <strong class="text-[#38BDF8]">{{ store.networkInTransitCount }}</strong>
          </span>
        </div>

        <button
          type="button"
          :disabled="store.isBusy"
          class="flex cursor-pointer items-center gap-1 rounded border border-[#FF4D00]/50 bg-[#FF4D00]/15 px-2.5 py-0.5 text-[10px] font-semibold text-[#FF4D00] transition-colors hover:bg-[#FF4D00] hover:text-[#0B0C0E]"
          @click="store.triggerReSlot()"
        >
          <Sparkles class="h-3 w-3" />
          <span>立即重排 {{ store.activeHubId }} 货位</span>
        </button>
      </div>

      <!-- 4 High-Density ECharts Grid (Reordered dynamically for L1 vs L2 priority) -->
      <div ref="drawerBodyRef" class="grid flex-1 grid-cols-2 gap-3 overflow-y-auto p-4">
        <!-- Chart 4: Multi-Hub Network Health (Promoted first in L1 tab) -->
        <div
          class="flex flex-col rounded border border-white/10 bg-[#0B0C0E]/80 p-3"
          :class="isL1Focus ? 'order-1' : 'order-4'"
        >
          <div class="mb-1 flex items-center justify-between">
            <span class="font-numeric text-xs font-semibold text-[#E5E7EB]">
              多仓全网库容与履约健康度对比 (5 Hubs)
            </span>
            <span class="font-numeric text-[10px] text-white/40">L1 GLOBAL</span>
          </div>
          <div ref="networkEl" class="h-[230px] w-full" />
        </div>

        <!-- Chart 1: 4 Picking Algorithms Fair Comparison -->
        <div
          class="flex flex-col rounded border border-white/10 bg-[#0B0C0E]/80 p-3"
          :class="isL1Focus ? 'order-2' : 'order-1'"
        >
          <div class="mb-1 flex items-center justify-between">
            <span class="font-numeric text-xs font-semibold text-[#E5E7EB]">
              四类拣货路径算法公平对照 ({{ store.activeHubId }})
            </span>
            <span class="font-numeric text-[10px] text-[#00E599]">
              {{ store.benchmarkResult?.stopCount ?? 0 }} STOPS
            </span>
          </div>
          <div ref="pickingEl" class="h-[230px] w-full" />
        </div>

        <!-- Chart 2: 3D Slotting & Re-Slotting Gain Comparison -->
        <div
          class="flex flex-col rounded border border-white/10 bg-[#0B0C0E]/80 p-3"
          :class="isL1Focus ? 'order-3' : 'order-2'"
        >
          <div class="mb-1 flex items-center justify-between">
            <span class="font-numeric text-xs font-semibold text-[#E5E7EB]">
              3D 货位策略与 Re-Slotting 重排收益
            </span>
            <span class="font-numeric text-[10px] text-[#FF4D00]">
              L2 GOLDEN ZONE
            </span>
          </div>
          <div ref="slottingEl" class="h-[230px] w-full" />
        </div>

        <!-- Chart 3: Aisle x Level Congestion & Access Heatmap -->
        <div
          class="flex flex-col rounded border border-white/10 bg-[#0B0C0E]/80 p-3"
          :class="isL1Focus ? 'order-4' : 'order-3'"
        >
          <div class="mb-1 flex items-center justify-between">
            <span class="font-numeric text-xs font-semibold text-[#E5E7EB]">
              巷道拥堵与 L1–L4 访问热度分布 ({{ store.activeHubId }})
            </span>
            <span class="font-numeric text-[10px] text-white/40">HEATMAP</span>
          </div>
          <div ref="heatmapEl" class="h-[230px] w-full" />
        </div>
      </div>
    </aside>
  </div>
</template>
