<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Pause,
  Play,
  Plus,
  Sparkles,
  TrendingDown,
  X,
} from 'lucide-vue-next'
import type { PickingAlgorithm } from '@/engine/types'
import {
  useWmsStore,
  type ScenarioPresetUi,
  type SimPlaybackSpeed,
} from '@/stores/wmsStore'

const store = useWmsStore()
const orderDrawerOpen = ref(false)
const dismissReslotBanner = ref(false)

const speeds: readonly SimPlaybackSpeed[] = [1, 5, 20]

const presets: readonly { id: ScenarioPresetUi; label: string }[] = [
  { id: 'normal', label: '常规' },
  { id: 'promo-drift', label: '大促漂移' },
  { id: 'industrial-surge', label: '工业重货' },
]

const algorithms: readonly { id: PickingAlgorithm; label: string }[] = [
  { id: 's-shape', label: 'S-Shape' },
  { id: 'return', label: 'Return' },
  { id: 'largest-gap', label: 'Largest Gap' },
  { id: 'dp-optimal', label: 'DP' },
]

const sShapeComp = computed(() => store.benchmarkResult?.results['s-shape'] ?? null)
const dpComp = computed(() => store.benchmarkResult?.results['dp-optimal'] ?? null)
const activeComp = computed(
  () => store.benchmarkResult?.results[store.pickingAlgorithm] ?? dpComp.value,
)

const activeAlgoLabel = computed<string>(() => {
  const map: Record<PickingAlgorithm, string> = {
    's-shape': 'S-Shape',
    return: 'Return',
    'largest-gap': 'Largest Gap',
    'dp-optimal': 'DP 最优',
  }
  return map[store.pickingAlgorithm]
})

const comparedComp = computed(() => {
  // When S-Shape itself is selected, show DP 最优 on the right for reference; otherwise show the active algorithm
  return store.pickingAlgorithm === 's-shape' ? dpComp.value : activeComp.value
})

const comparedAlgoLabel = computed<string>(() =>
  store.pickingAlgorithm === 's-shape' ? 'DP 最优' : activeAlgoLabel.value,
)

const sortedOrders = computed(() => {
  const priority: Record<string, number> = {
    BACKORDERED: 0,
    ALLOCATED: 1,
    WAVED: 2,
    PICKING: 3,
    PACKING: 4,
    NEW: 5,
    SHIPPED: 6,
    CANCELLED: 7,
  }
  return [...store.pendingOrders].sort((a, b) => {
    const pa = priority[a.status] ?? 9
    const pb = priority[b.status] ?? 9
    if (pa !== pb) return pa - pb
    return a.slaDeadlineSimSeconds - b.slaDeadlineSimSeconds
  })
})

const activeOrderCount = computed<number>(
  () => store.pendingOrders.filter((o) => o.status !== 'SHIPPED' && o.status !== 'CANCELLED').length,
)

function formatProfileZh(profile: string): string {
  if (profile === 'cbd-tight-sla') return 'CBD 紧时效'
  if (profile === 'residential-fragmented') return '社区拆零'
  if (profile === 'industrial-heavy-pallet') return '工业重货'
  if (profile === 'upstream-replenishment') return '干线补货'
  return profile
}

function formatStatusZh(status: string): string {
  if (status === 'BACKORDERED') return '缺货挂起'
  if (status === 'ALLOCATED') return '待建波次'
  if (status === 'WAVED') return '已建波次'
  if (status === 'PICKING') return '拣货中'
  if (status === 'PACKING') return '复核打包'
  if (status === 'SHIPPED') return '已发运'
  if (status === 'NEW') return '新到达'
  return status
}

const reSlotTimeDelta = computed<{ text: string; isGain: boolean }>(() => {
  const r = store.lastReSlotReport?.estimatedTimeReductionRatio ?? 0
  const pct = r * 100
  if (Math.abs(pct) < 0.05) {
    return { text: '预估耗时 持平', isGain: true }
  }
  if (pct > 0) {
    return { text: `预估耗时 -${pct.toFixed(1)}%`, isGain: true }
  }
  return { text: `预估耗时 +${Math.abs(pct).toFixed(1)}%`, isGain: false }
})

const fulfillmentPct = computed<string>(() => {
  const rate = store.benchmarkResult?.coverage.fulfillmentRate ?? store.kpi?.fulfillmentRate ?? 1
  return `${(rate * 100).toFixed(1)}%`
})

const backorderCount = computed<number>(
  () => store.benchmarkResult?.coverage.backorderCount ?? store.kpi?.backorderCount ?? 0,
)

const slaBreachCount = computed<number>(
  () => store.benchmarkResult?.coverage.slaBreachCount ?? store.kpi?.slaBreachCount ?? 0,
)

// L1 Black-Box 60-Step Order Pulse Waveform Geometry
const WAVE_W = 360
const WAVE_H = 32

const waveformBars = computed(() => {
  const hist = store.orderPulseHistory
  const maxVal = Math.max(4, ...hist.map((p) => p.ordersCreated))
  const slotCount = 60
  const stepX = WAVE_W / slotCount
  const offset = slotCount - hist.length

  return hist.map((pt, idx) => {
    const x = (offset + idx) * stepX
    const barH = Math.max(2, (pt.ordersCreated / maxVal) * (WAVE_H - 4))
    const isSurge = pt.preset !== 'normal'
    return {
      key: `${pt.simTimeSeconds}-${idx}`,
      x: x + 1,
      y: WAVE_H - barH,
      w: Math.max(2, stepX - 2),
      h: barH,
      color: isSurge ? '#FF4D00' : '#00E599',
      cx: x + stepX / 2,
      cy: WAVE_H - barH,
    }
  })
})

const waveformLinePoints = computed<string>(() => {
  return waveformBars.value.map((b) => `${b.cx.toFixed(1)},${b.cy.toFixed(1)}`).join(' ')
})

const latestOrderPulse = computed<number>(() => {
  const hist = store.orderPulseHistory
  return hist.length > 0 ? (hist[hist.length - 1]?.ordersCreated ?? 0) : 0
})

async function handleReslotClick(): Promise<void> {
  dismissReslotBanner.value = false
  await store.triggerReSlot()
}

function formatDeltaPct(val: number): string {
  const sign = val > 0 ? '+' : ''
  return `${sign}${val.toFixed(1)}%`
}
</script>

<template>
  <section
    class="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2 px-6"
  >
    <!-- L2 Collapsible Lightweight Order Pool Drawer -->
    <div
      v-if="store.viewLevel === 'L2_WAREHOUSE' && orderDrawerOpen"
      class="hud-surface pointer-events-auto w-full max-w-[880px] rounded-md p-3 shadow-2xl"
    >
      <div class="mb-2 flex items-center justify-between border-b border-white/10 pb-1.5">
        <div class="font-numeric flex items-center gap-2 text-xs font-semibold text-[#E5E7EB]">
          <ClipboardList class="h-3.5 w-3.5 text-[#00E599]" />
          <span>{{ store.activeHubConfig.name }} · 实时订单池</span>
          <span class="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/75">
            活跃 {{ activeOrderCount }} / 共 {{ store.pendingOrders.length }} 条
          </span>
        </div>
        <button
          type="button"
          class="cursor-pointer rounded border border-white/10 p-1 text-white/55 hover:border-white/25 hover:text-white"
          @click="orderDrawerOpen = false"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>

      <div class="max-h-48 overflow-y-auto pr-1">
        <table class="font-numeric w-full border-collapse text-left text-[11px]">
          <thead class="sticky top-0 bg-[#14161A] text-[10px] uppercase text-white/45">
            <tr class="border-b border-white/10">
              <th class="py-1 pr-3">订单号</th>
              <th class="py-1 pr-3">目的地</th>
              <th class="py-1 pr-3">画像</th>
              <th class="py-1 pr-3 text-right">行 / 件</th>
              <th class="py-1 pr-3 text-right">剩余 SLA</th>
              <th class="py-1 text-right">状态</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="order in sortedOrders.slice(0, 24)"
              :key="order.orderId"
              class="border-b border-white/[0.05] text-white/80 hover:bg-white/[0.03]"
            >
              <td class="py-1 pr-3 font-medium text-[#E5E7EB]">
                {{ order.orderId }}
                <span
                  v-if="order.isSplitOrder"
                  class="ml-1 rounded bg-[#FF4D00]/20 px-1 text-[9px] text-[#FF4D00]"
                >
                  拆单
                </span>
              </td>
              <td class="max-w-[180px] truncate py-1 pr-3 font-sans text-white/70">
                {{ order.destinationName }}
              </td>
              <td class="py-1 pr-3 font-sans text-[10px] text-white/60">
                {{ formatProfileZh(order.profile) }}
              </td>
              <td class="py-1 pr-3 text-right">
                {{ order.lines.length }} /
                {{ order.lines.reduce((acc, l) => acc + l.requestedQty, 0) }}
              </td>
              <td
                class="py-1 pr-3 text-right"
                :class="
                  order.slaDeadlineSimSeconds - store.simTimeSeconds < 300 &&
                  order.status !== 'SHIPPED'
                    ? 'text-[#FF4D00]'
                    : 'text-white/65'
                "
              >
                {{
                  order.status === 'SHIPPED'
                    ? '已完成'
                    : `${Math.max(0, Math.round(order.slaDeadlineSimSeconds - store.simTimeSeconds))}s`
                }}
              </td>
              <td class="py-1 text-right">
                <span
                  class="rounded border px-1.5 py-0.5 font-sans text-[10px] font-semibold"
                  :class="
                    order.status === 'SHIPPED'
                      ? 'border-[#00E599]/35 bg-[#00E599]/10 text-[#00E599]/80'
                      : order.status === 'BACKORDERED'
                        ? 'border-[#FF4D00]/50 bg-[#FF4D00]/15 text-[#FF4D00]'
                        : 'border-[#38BDF8]/40 bg-[#38BDF8]/10 text-[#38BDF8]'
                  "
                >
                  {{ formatStatusZh(order.status) }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- L2 Latest 3D Re-Slotting Gain Pill -->
    <div
      v-if="store.viewLevel === 'L2_WAREHOUSE' && store.lastReSlotReport && !dismissReslotBanner"
      class="hud-surface font-numeric pointer-events-auto flex items-center gap-3 rounded-full border-[#00E599]/40 px-3.5 py-1 text-[11px] shadow-xl"
    >
      <Sparkles class="h-3.5 w-3.5 text-[#00E599]" />
      <span class="text-[#E5E7EB]">
        3D 重排完成：搬移 <strong class="text-[#00E599]">{{ store.lastReSlotReport.moveCount }}</strong> 托
      </span>
      <span class="text-white/25">|</span>
      <span class="text-white/75">
        黄金层命中
        <strong class="text-white/90">
          {{ (store.lastReSlotReport.beforeGoldenZoneHitRate * 100).toFixed(1) }}%
        </strong>
        →
        <strong class="text-[#00E599]">
          {{ (store.lastReSlotReport.afterGoldenZoneHitRate * 100).toFixed(1) }}%
        </strong>
      </span>
      <span class="text-white/25">|</span>
      <span :class="reSlotTimeDelta.isGain ? 'text-[#00E599]' : 'text-amber-400'">
        {{ reSlotTimeDelta.text }}
      </span>
      <button
        type="button"
        class="ml-1 cursor-pointer text-white/45 hover:text-white"
        @click="dismissReslotBanner = true"
      >
        <X class="h-3 w-3" />
      </button>
    </div>

    <!-- PRIMARY FLOATING COMMAND DOCK -->
    <div
      class="hud-surface pointer-events-auto flex flex-col gap-1.5 rounded-md px-3.5 py-2 shadow-2xl"
    >
      <!-- L1 REGION MODE: Black-Box Order Pulse Waveform Timeline + Playback & Stress Presets -->
      <template v-if="store.viewLevel === 'L1_REGION'">
        <div class="flex flex-wrap items-center justify-center gap-3">
          <!-- Play / Pause & Speed -->
          <div class="flex items-center gap-1 rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
            <button
              type="button"
              class="flex cursor-pointer items-center justify-center rounded px-2 py-1 transition-colors"
              :class="
                store.isPlaying
                  ? 'bg-[#00E599] text-[#0B0C0E]'
                  : 'bg-[#FF4D00] text-[#0B0C0E]'
              "
              :title="store.isPlaying ? '暂停仿真' : '继续仿真'"
              @click="store.togglePlay()"
            >
              <Pause v-if="store.isPlaying" class="h-3.5 w-3.5" />
              <Play v-else class="h-3.5 w-3.5" />
            </button>
            <button
              v-for="sp in speeds"
              :key="sp"
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[11px] font-semibold transition-colors"
              :class="
                store.speed === sp
                  ? 'bg-white/15 text-[#E5E7EB]'
                  : 'text-white/45 hover:text-white/80'
              "
              @click="store.setSpeed(sp)"
            >
              {{ sp }}x
            </button>
          </div>

          <span class="h-6 w-px bg-white/10" />

          <!-- Black-Box 60-Step Order Peak Waveform Timeline -->
          <div class="flex items-center gap-2.5">
            <div class="font-numeric flex flex-col text-[10px]">
              <span class="flex items-center gap-1 font-semibold text-white/75">
                <Activity class="h-3 w-3 text-[#00E599]" />
                黑匣子波峰
              </span>
              <span class="text-[9px] text-white/45">
                +{{ latestOrderPulse }} 单/步 · 60T
              </span>
            </div>

            <div class="rounded border border-white/10 bg-[#0B0C0E]/90 px-2 py-1">
              <svg :width="WAVE_W" :height="WAVE_H" class="block overflow-visible">
                <!-- Baseline hairline -->
                <line
                  x1="0"
                  :y1="WAVE_H - 0.5"
                  :x2="WAVE_W"
                  :y2="WAVE_H - 0.5"
                  stroke="rgba(255,255,255,0.12)"
                  stroke-width="1"
                />
                <!-- Pulse histogram bars -->
                <rect
                  v-for="bar in waveformBars"
                  :key="bar.key"
                  :x="bar.x"
                  :y="bar.y"
                  :width="bar.w"
                  :height="bar.h"
                  :fill="bar.color"
                  fill-opacity="0.38"
                />
                <!-- Crisp envelope sparkline -->
                <polyline
                  v-if="waveformBars.length >= 2"
                  :points="waveformLinePoints"
                  fill="none"
                  :stroke="store.scenarioPreset === 'normal' ? '#00E599' : '#FF4D00'"
                  stroke-width="1.25"
                />
              </svg>
            </div>
          </div>

          <span class="h-6 w-px bg-white/10" />

          <!-- 3 Stress Scenario Presets -->
          <div class="flex items-center gap-1 rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
            <button
              v-for="preset in presets"
              :key="preset.id"
              type="button"
              class="font-numeric cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors"
              :class="
                store.scenarioPreset === preset.id
                  ? preset.id === 'normal'
                    ? 'bg-white/15 text-[#E5E7EB]'
                    : 'bg-[#FF4D00] text-[#0B0C0E] font-semibold'
                  : 'text-white/55 hover:text-white'
              "
              @click="store.setScenarioPreset(preset.id)"
            >
              {{ preset.label }}
            </button>
          </div>

          <button
            type="button"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded border border-[#00E599]/45 bg-[#00E599]/10 px-2.5 py-1 text-[11px] font-semibold text-[#00E599] transition-colors hover:bg-[#00E599] hover:text-[#0B0C0E]"
            @click="store.openAnalyticsDrawer()"
          >
            <BarChart3 class="h-3.5 w-3.5" />
            <span>深度分析</span>
          </button>
        </div>

        <!-- Compact L1 Network Legend & Hint Strip -->
        <div
          class="font-numeric flex flex-wrap items-center justify-center gap-4 border-t border-white/[0.08] pt-1 text-[10px] text-white/55"
        >
          <span class="flex items-center gap-1.5">
            <span class="h-1.5 w-3 rounded-full bg-[#00E599]" />
            CDC→RDC/FDC 跨仓调拨补货
          </span>
          <span class="flex items-center gap-1.5">
            <span class="h-1.5 w-3 rounded-full bg-[#FF4D00]" />
            跨区急单支援 / 负载预警
          </span>
          <span class="text-white/25">|</span>
          <span>
            全网订单 <strong class="text-[#E5E7EB]">{{ store.kpi?.totalOrdersCreated ?? 0 }}</strong> ·
            已发运 <strong class="text-[#00E599]">{{ store.kpi?.totalOrdersShipped ?? 0 }}</strong> ·
            拆单 <strong class="text-amber-400">{{ store.kpi?.splitOrderCount ?? 0 }}</strong>
          </span>
          <span class="text-white/25">|</span>
          <span class="text-[#00E599]/80">单击枢纽查看遥测 · 双击直入 3D 单仓</span>
        </div>
      </template>

      <!-- L2 WAREHOUSE MODE: Full Single-Warehouse Command Dock + Algorithm Benchmark Strip -->
      <template v-else>
        <div class="flex flex-wrap items-center justify-center gap-2">
          <!-- Play / Pause & Speed -->
          <div class="flex items-center gap-1 rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
            <button
              type="button"
              class="flex cursor-pointer items-center justify-center rounded px-2 py-1 transition-colors"
              :class="
                store.isPlaying
                  ? 'bg-[#00E599] text-[#0B0C0E]'
                  : 'bg-[#FF4D00] text-[#0B0C0E]'
              "
              :title="store.isPlaying ? '暂停仿真' : '继续仿真'"
              @click="store.togglePlay()"
            >
              <Pause v-if="store.isPlaying" class="h-3.5 w-3.5" />
              <Play v-else class="h-3.5 w-3.5" />
            </button>
            <button
              v-for="sp in speeds"
              :key="sp"
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[11px] font-semibold transition-colors"
              :class="
                store.speed === sp
                  ? 'bg-white/15 text-[#E5E7EB]'
                  : 'text-white/45 hover:text-white/80'
              "
              @click="store.setSpeed(sp)"
            >
              {{ sp }}x
            </button>
          </div>

          <span class="h-4 w-px bg-white/10" />

          <!-- 3 Stress Presets -->
          <div class="flex items-center gap-1 rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
            <button
              v-for="preset in presets"
              :key="preset.id"
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition-colors"
              :class="
                store.scenarioPreset === preset.id
                  ? preset.id === 'normal'
                    ? 'bg-white/15 text-[#E5E7EB]'
                    : 'bg-[#FF4D00] text-[#0B0C0E] font-semibold'
                  : 'text-white/55 hover:text-white'
              "
              @click="store.setScenarioPreset(preset.id)"
            >
              {{ preset.label }}
            </button>
          </div>

          <span class="h-4 w-px bg-white/10" />

          <!-- 4 Picking Algorithms -->
          <div class="flex items-center gap-1 rounded border border-white/10 bg-[#0B0C0E]/80 p-0.5">
            <button
              v-for="algo in algorithms"
              :key="algo.id"
              type="button"
              class="font-numeric cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition-colors"
              :class="
                store.pickingAlgorithm === algo.id
                  ? 'bg-[#00E599] text-[#0B0C0E] font-semibold'
                  : 'text-white/55 hover:text-white'
              "
              @click="store.setPickingAlgorithm(algo.id)"
            >
              {{ algo.label }}
            </button>
          </div>

          <span class="h-4 w-px bg-white/10" />

          <button
            type="button"
            :disabled="store.isBusy"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded border border-[#00E599]/45 bg-[#00E599]/10 px-2.5 py-1 text-[11px] font-semibold text-[#00E599] transition-colors hover:bg-[#00E599] hover:text-[#0B0C0E] disabled:opacity-45"
            @click="store.createWaveNow()"
          >
            <Plus class="h-3.5 w-3.5" />
            <span>建波次</span>
          </button>

          <button
            type="button"
            :disabled="store.isBusy"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded border border-[#FF4D00]/55 bg-[#FF4D00]/15 px-2.5 py-1 text-[11px] font-semibold text-[#FF4D00] transition-colors hover:bg-[#FF4D00] hover:text-[#0B0C0E] disabled:opacity-45"
            @click="handleReslotClick()"
          >
            <Sparkles class="h-3.5 w-3.5" />
            <span>3D 重排</span>
          </button>

          <button
            type="button"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded border border-white/15 bg-[#0B0C0E]/75 px-2.5 py-1 text-[11px] text-white/75 transition-colors hover:border-white/30 hover:text-white"
            @click="orderDrawerOpen = !orderDrawerOpen"
          >
            <ClipboardList class="h-3.5 w-3.5" />
            <span>订单池 ({{ store.pendingOrders.length }})</span>
            <ChevronDown v-if="orderDrawerOpen" class="h-3 w-3" />
            <ChevronUp v-else class="h-3 w-3" />
          </button>

          <button
            type="button"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded border border-[#00E599]/45 bg-[#00E599]/10 px-2.5 py-1 text-[11px] font-semibold text-[#00E599] transition-colors hover:bg-[#00E599] hover:text-[#0B0C0E]"
            @click="store.openAnalyticsDrawer()"
          >
            <BarChart3 class="h-3.5 w-3.5" />
            <span>ECharts 看板</span>
          </button>
        </div>

        <div
          v-if="sShapeComp && comparedComp && activeComp"
          class="font-numeric flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-white/[0.08] pt-1.5 text-[11px]"
        >
          <div class="flex items-center gap-1.5 text-white/60">
            <span class="inline-block h-0.5 w-3 border-t border-dashed border-[#FF4D00]" />
            <span>基准 S-Shape</span>
            <span class="text-[#E5E7EB]">
              {{ (sShapeComp.route.horizontalDistanceMm / 1000).toFixed(1) }}m
            </span>
            <span class="text-white/40">/</span>
            <span class="text-white/75">{{ sShapeComp.route.totalSeconds.toFixed(1) }}s</span>
          </div>

          <div class="flex items-center gap-1.5 text-white/60">
            <span class="inline-block h-1 w-3 rounded-full bg-[#00E599]" />
            <span>{{ comparedAlgoLabel }}</span>
            <span class="font-semibold text-[#00E599]">
              {{ (comparedComp.route.horizontalDistanceMm / 1000).toFixed(1) }}m
            </span>
            <span class="text-white/40">/</span>
            <span class="font-semibold text-[#00E599]">
              {{ comparedComp.route.totalSeconds.toFixed(1) }}s
            </span>
          </div>

          <div class="flex items-center gap-1.5">
            <TrendingDown class="h-3.5 w-3.5 text-[#00E599]" />
            <span class="rounded bg-[#00E599]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#00E599]">
              距离 {{ formatDeltaPct(comparedComp.distanceDeltaVsSShapePct) }}
            </span>
            <span class="rounded bg-[#00E599]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#00E599]">
              耗时 {{ formatDeltaPct(comparedComp.timeDeltaVsSShapePct) }}
            </span>
            <span class="text-white/55">
              当前 UPH <strong class="text-[#E5E7EB]">{{ activeComp.route.estimatedUph.toFixed(0) }}</strong>
            </span>
          </div>

          <span class="h-3.5 w-px bg-white/10" />

          <div class="flex items-center gap-3 text-[11px]">
            <span class="flex items-center gap-1 text-[#00E599]">
              <CheckCircle2 class="h-3.5 w-3.5" />
              履约 {{ fulfillmentPct }}
            </span>
            <span
              class="flex items-center gap-1"
              :class="backorderCount > 0 ? 'text-[#FF4D00]' : 'text-white/60'"
            >
              <AlertTriangle v-if="backorderCount > 0" class="h-3 w-3" />
              缺货 {{ backorderCount }}
            </span>
            <span :class="slaBreachCount > 0 ? 'text-[#FF4D00]' : 'text-white/60'">
              SLA违约 {{ slaBreachCount }}
            </span>
          </div>
        </div>
      </template>
    </div>
  </section>
</template>
