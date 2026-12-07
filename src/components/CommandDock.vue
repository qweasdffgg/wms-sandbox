<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ChevronDown,
  ClipboardList,
  Pause,
  Play,
  Plus,
  Sparkles,
  X,
} from 'lucide-vue-next'
import type { PickingAlgorithm } from '@/engine/types'
import {
  useWmsStore,
  type ScenarioPresetUi,
  type SimPlaybackSpeed,
} from '@/stores/wmsStore'

const store = useWmsStore()
const dismissReslotBanner = ref(false)
const presetMenuOpen = ref(false)
const presetMenuRef = ref<HTMLDivElement | null>(null)

function onDocClick(event: MouseEvent): void {
  const target = event.target as Node
  if (presetMenuOpen.value && presetMenuRef.value && !presetMenuRef.value.contains(target)) {
    presetMenuOpen.value = false
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !store.commandPaletteOpen &&
    !store.algorithmModalOpen &&
    !store.analyticsDrawerOpen &&
    presetMenuOpen.value
  ) {
    event.preventDefault()
    event.stopImmediatePropagation()
    presetMenuOpen.value = false
  }
}

watch([() => store.viewLevel, () => store.commandPaletteOpen], () => {
  presetMenuOpen.value = false
})

watch(
  () => store.lastReSlotReport,
  (report) => {
    if (report) {
      dismissReslotBanner.value = false
    }
  },
)

onMounted(() => {
  window.addEventListener('click', onDocClick)
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('click', onDocClick)
  window.removeEventListener('keydown', onKeyDown)
})

const speeds: readonly SimPlaybackSpeed[] = [1, 5, 20]

const presets: readonly { id: ScenarioPresetUi; label: string }[] = [
  { id: 'normal', label: '常规' },
  { id: 'promo-drift', label: '大促漂移' },
  { id: 'industrial-surge', label: '工业重货' },
]

const algorithms: readonly { id: PickingAlgorithm; label: string }[] = [
  { id: 's-shape', label: 'S-Shape' },
  { id: 'return', label: 'Return' },
  { id: 'largest-gap', label: 'L-Gap' },
  { id: 'dp-optimal', label: 'DP' },
]

const dpComp = computed(() => store.benchmarkResult?.results['dp-optimal'] ?? null)
const activeComp = computed(
  () => store.benchmarkResult?.results[store.pickingAlgorithm] ?? dpComp.value,
)
const comparedComp = computed(() =>
  store.pickingAlgorithm === 's-shape' ? dpComp.value : activeComp.value,
)

const formattedSimClock = computed<string>(() => {
  const total = Math.floor(store.simTimeSeconds)
  const hrs = String(Math.floor(total / 3600)).padStart(2, '0')
  const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const secs = String(total % 60).padStart(2, '0')
  return `${hrs}:${mins}:${secs}`
})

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
    return { text: '耗时持平', isGain: true }
  }
  if (pct > 0) {
    return { text: `耗时 -${pct.toFixed(1)}%`, isGain: true }
  }
  return { text: `耗时 +${Math.abs(pct).toFixed(1)}%`, isGain: false }
})

// Compact L1 60-Step Black-Box Order Pulse Sparkline
const WAVE_W = 216
const WAVE_H = 24

const waveformBars = computed(() => {
  const hist = store.orderPulseHistory
  const maxVal = Math.max(4, ...hist.map((p) => p.ordersCreated))
  const slotCount = 60
  const stepX = WAVE_W / slotCount
  const offset = slotCount - hist.length

  return hist.map((pt, idx) => {
    const x = (offset + idx) * stepX
    const barH = Math.max(2, (pt.ordersCreated / maxVal) * (WAVE_H - 3))
    const isSurge = pt.preset !== 'normal'
    return {
      key: `${pt.simTimeSeconds}-${idx}`,
      x: x + 0.5,
      y: WAVE_H - barH,
      w: Math.max(1.5, stepX - 1.5),
      h: barH,
      color: isSurge ? '#F59E0B' : '#38BDF8',
      cx: x + stepX / 2,
      cy: WAVE_H - barH,
    }
  })
})

const waveformLinePoints = computed<string>(() => {
  return waveformBars.value.map((b) => `${b.cx.toFixed(1)},${b.cy.toFixed(1)}`).join(' ')
})

const activePresetLabel = computed<string>(() => {
  return presets.find((p) => p.id === store.scenarioPreset)?.label ?? '常规'
})

async function handleReslotClick(): Promise<void> {
  dismissReslotBanner.value = false
  await store.triggerReSlot()
}

function selectPreset(id: ScenarioPresetUi): void {
  presetMenuOpen.value = false
  void store.setScenarioPreset(id)
}

function formatDeltaPct(val: number): string {
  const sign = val > 0 ? '+' : ''
  return `${sign}${val.toFixed(1)}%`
}
</script>

<template>
  <section
    class="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2 px-5"
  >
    <!-- Collapsible L2 Real-Time Order Pool Overlay (Toggled from TopHudBar Icon) -->
    <div
      v-if="store.viewLevel === 'L2_WAREHOUSE' && store.orderPoolOpen"
      class="hud-surface pointer-events-auto w-full max-w-[840px] rounded-lg p-3.5"
    >
      <div class="mb-2 flex items-center justify-between border-b border-slate-400/15 pb-2">
        <div class="font-numeric flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
          <ClipboardList class="h-3.5 w-3.5 text-[#38BDF8]" />
          <span>{{ store.activeHubConfig.name }} · 实时订单池</span>
          <span class="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-[#94A3B8]">
            活跃 {{ activeOrderCount }} / 共 {{ store.pendingOrders.length }} 条
          </span>
        </div>
        <button
          type="button"
          class="cursor-pointer rounded border border-slate-400/15 p-1 text-[#94A3B8] hover:border-slate-400/35 hover:text-[#F1F5F9]"
          @click="store.setOrderPoolOpen(false)"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>

      <div class="hud-scroll max-h-48 overflow-y-auto pr-1">
        <table class="font-numeric w-full border-collapse text-left text-[11px]">
          <thead class="sticky top-0 bg-[#0D131F] text-[10px] uppercase text-[#64748B]">
            <tr class="border-b border-slate-400/15">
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
              class="border-b border-slate-400/10 text-[#CBD5E1] hover:bg-slate-800/35"
            >
              <td class="py-1 pr-3 font-medium text-[#F1F5F9]">
                {{ order.orderId }}
                <span
                  v-if="order.isSplitOrder"
                  class="ml-1 rounded bg-amber-500/15 px-1 text-[9px] text-[#F59E0B]"
                >
                  拆单
                </span>
              </td>
              <td class="max-w-[180px] truncate py-1 pr-3 font-sans text-[#94A3B8]">
                {{ order.destinationName }}
              </td>
              <td class="py-1 pr-3 font-sans text-[10px] text-[#94A3B8]">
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
                    ? 'text-[#F59E0B]'
                    : 'text-[#94A3B8]'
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
                  class="rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium"
                  :class="
                    order.status === 'SHIPPED'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-[#10B981]'
                      : order.status === 'BACKORDERED'
                        ? 'border-amber-500/40 bg-amber-500/10 text-[#F59E0B]'
                        : 'border-sky-400/35 bg-sky-400/10 text-[#38BDF8]'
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

    <!-- Restrained L2 Re-Slotting Gain Micro-Pill -->
    <div
      v-if="store.viewLevel === 'L2_WAREHOUSE' && store.lastReSlotReport && !dismissReslotBanner"
      class="hud-surface font-numeric pointer-events-auto flex items-center gap-2.5 rounded-full px-3.5 py-1 text-[11px]"
    >
      <span
        class="h-1.5 w-1.5 rounded-full"
        :class="reSlotTimeDelta.isGain ? 'bg-[#10B981]' : 'bg-[#F59E0B]'"
      />
      <span class="text-[#F1F5F9]">
        3D 重排完成：搬移 <strong>{{ store.lastReSlotReport.moveCount }}</strong> 托
      </span>
      <span class="text-slate-600">·</span>
      <span class="text-[#94A3B8]">
        黄金层 {{ (store.lastReSlotReport.beforeGoldenZoneHitRate * 100).toFixed(1) }}% →
        <strong
          :class="
            store.lastReSlotReport.afterGoldenZoneHitRate >=
            store.lastReSlotReport.beforeGoldenZoneHitRate
              ? 'text-[#10B981]'
              : 'text-[#F59E0B]'
          "
        >
          {{ (store.lastReSlotReport.afterGoldenZoneHitRate * 100).toFixed(1) }}%
        </strong>
      </span>
      <span class="text-slate-600">·</span>
      <span :class="reSlotTimeDelta.isGain ? 'text-[#10B981]' : 'text-[#F59E0B]'">
        {{ reSlotTimeDelta.text }}
      </span>
      <button
        type="button"
        class="ml-0.5 cursor-pointer text-[#64748B] hover:text-[#F1F5F9]"
        @click="dismissReslotBanner = true"
      >
        <X class="h-3 w-3" />
      </button>
    </div>

    <!-- STRICT SINGLE-ROW MINIMALIST COMMAND DOCK (height: 48px) -->
    <div
      class="hud-surface pointer-events-auto flex h-[48px] max-w-full shrink-0 flex-nowrap items-center gap-2 whitespace-nowrap rounded-xl px-2.5 xl:gap-2.5 xl:px-3"
    >
      <!-- Simulation Clock: Play/Pause + Speed Pill + Scenario Dropdown -->
      <div class="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
          :class="
            store.isPlaying
              ? 'hud-pill-active'
              : 'border border-amber-400/45 bg-amber-500/15 text-[#F59E0B]'
          "
          :title="store.isPlaying ? '暂停仿真 (Space)' : '继续仿真 (Space)'"
          @click="store.togglePlay()"
        >
          <Pause v-if="store.isPlaying" class="h-3.5 w-3.5" />
          <Play v-else class="h-3.5 w-3.5" />
        </button>

        <div class="flex items-center rounded-md border border-slate-400/15 bg-slate-950/50 p-0.5">
          <button
            v-for="sp in speeds"
            :key="sp"
            type="button"
            class="font-numeric cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors"
            :class="
              store.speed === sp
                ? 'hud-pill-active font-semibold'
                : 'border border-transparent text-[#64748B] hover:text-[#F1F5F9]'
            "
            @click="store.setSpeed(sp)"
          >
            {{ sp }}x
          </button>
        </div>

        <div ref="presetMenuRef" class="relative flex items-center">
          <button
            type="button"
            aria-label="切换压力场景预设"
            class="font-numeric flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors"
            :class="
              presetMenuOpen
                ? 'hud-pill-active'
                : 'border-slate-400/15 bg-slate-950/50 text-[#F1F5F9] hover:border-slate-400/35'
            "
            @click.stop="presetMenuOpen = !presetMenuOpen"
          >
            <span>{{ activePresetLabel }}</span>
            <ChevronDown class="h-3 w-3 text-[#64748B]" />
          </button>

          <div
            v-if="presetMenuOpen"
            class="hud-surface absolute bottom-10 left-0 z-40 w-[132px] rounded-lg p-1 text-[11px]"
          >
            <button
              v-for="preset in presets"
              :key="preset.id"
              type="button"
              class="font-numeric flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left transition-colors"
              :class="
                store.scenarioPreset === preset.id
                  ? 'bg-sky-400/15 font-semibold text-[#F8FAFC]'
                  : 'text-[#CBD5E1] hover:bg-slate-800/60 hover:text-[#F8FAFC]'
              "
              @click="selectPreset(preset.id)"
            >
              <span>{{ preset.label }}</span>
            </button>
          </div>
        </div>
      </div>

      <span class="h-5 w-px shrink-0 bg-slate-400/20" />

      <!-- L1 MODE: Compact Order Pulse Sparkline + Core Network Figures -->
      <template v-if="store.viewLevel === 'L1_REGION'">
        <div class="flex shrink-0 items-center gap-2.5">
          <div class="rounded-md border border-slate-400/15 bg-slate-950/55 px-2 py-1">
            <svg :width="WAVE_W" :height="WAVE_H" class="block overflow-visible">
              <line
                x1="0"
                :y1="WAVE_H - 0.5"
                :x2="WAVE_W"
                :y2="WAVE_H - 0.5"
                stroke="rgba(148,163,184,0.16)"
                stroke-width="1"
              />
              <rect
                v-for="bar in waveformBars"
                :key="bar.key"
                :x="bar.x"
                :y="bar.y"
                :width="bar.w"
                :height="bar.h"
                :fill="bar.color"
                fill-opacity="0.32"
              />
              <polyline
                v-if="waveformBars.length >= 2"
                :points="waveformLinePoints"
                fill="none"
                :stroke="store.scenarioPreset === 'normal' ? '#38BDF8' : '#F59E0B'"
                stroke-width="1.25"
              />
            </svg>
          </div>
        </div>

        <span class="h-5 w-px shrink-0 bg-slate-400/20" />

        <div class="font-numeric flex shrink-0 items-center gap-3 text-[11px]">
          <span class="text-[#94A3B8]">
            订单 <strong class="text-[#F1F5F9]">{{ store.kpi?.totalOrdersCreated ?? 0 }}</strong>
          </span>
          <span class="text-[#94A3B8]">
            在途 <strong class="text-[#F59E0B]">{{ store.networkInTransitCount }}</strong>
          </span>
          <span class="text-[#64748B]">T+ {{ formattedSimClock }}</span>
        </div>
      </template>

      <!-- L2 MODE: Picking Algorithm Strip + 2 Clean Action Buttons + Minimalist Gain Micro-Readout -->
      <template v-else>
        <!-- 4 Picking Algorithms Compact Segmented Pill -->
        <div class="flex shrink-0 items-center rounded-md border border-slate-400/15 bg-slate-950/50 p-0.5">
          <button
            v-for="algo in algorithms"
            :key="algo.id"
            type="button"
            class="font-numeric cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition-colors"
            :class="
              store.pickingAlgorithm === algo.id
                ? 'hud-pill-active font-semibold'
                : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9]'
            "
            @click="store.setPickingAlgorithm(algo.id)"
          >
            {{ algo.label }}
          </button>
        </div>

        <span class="h-5 w-px shrink-0 bg-slate-400/20" />

        <!-- Two Crisp Action Buttons: Create Wave + Primary Warm-Bronze Re-Slot CTA -->
        <div class="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            :disabled="store.isBusy"
            class="font-numeric flex cursor-pointer items-center gap-1 rounded-md border border-slate-400/25 bg-slate-800/50 px-2.5 py-1 text-[11px] font-medium text-[#F1F5F9] transition-colors hover:border-sky-400/45 hover:bg-sky-400/10 disabled:opacity-45"
            @click="store.createWaveNow()"
          >
            <Plus class="h-3.5 w-3.5 text-[#94A3B8]" />
            <span>建波次</span>
          </button>

          <button
            type="button"
            :disabled="store.isBusy"
            class="hud-cta-amber font-numeric flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all disabled:opacity-45"
            @click="handleReslotClick()"
          >
            <Sparkles class="h-3.5 w-3.5" />
            <span>3D 重排</span>
          </button>
        </div>

        <span class="h-5 w-px shrink-0 bg-slate-400/20" />

        <!-- Minimalist Inline Gain Micro-Badge -->
        <div
          v-if="comparedComp && activeComp"
          class="font-numeric flex shrink-0 items-center gap-2 text-[11px]"
        >
          <span
            class="font-semibold"
            :class="comparedComp.timeDeltaVsSShapePct <= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'"
          >
            {{ formatDeltaPct(comparedComp.timeDeltaVsSShapePct) }} 耗时
          </span>
          <span class="text-slate-600">·</span>
          <span class="text-[#94A3B8]">
            UPH <strong class="text-[#F1F5F9]">{{ activeComp.route.estimatedUph.toFixed(0) }}</strong>
          </span>
        </div>
      </template>
    </div>
  </section>
</template>
