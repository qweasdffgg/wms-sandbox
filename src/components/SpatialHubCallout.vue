<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, Box, CheckCircle2, ClipboardList, Truck, X } from 'lucide-vue-next'
import { computeTotalSlotCount } from '@/engine/constants'
import { useWmsStore } from '@/stores/wmsStore'

const props = defineProps<{
  viewportWidth: number
  viewportHeight: number
}>()

const emit = defineEmits<{
  flyAndDrillDown: [hubId: string]
}>()

const store = useWmsStore()

const CARD_WIDTH = 304
const CARD_HEIGHT = 236
const MARGIN = 24

const isVisible = computed<boolean>(() => {
  return Boolean(
    store.viewLevel === 'L1_REGION' &&
      store.selectedHubConfig &&
      store.selectedHubScreenPos &&
      store.selectedHubScreenPos.visible,
  )
})

const totalSlots = computed<number>(() => {
  if (!store.selectedHubConfig) {
    return 0
  }
  return computeTotalSlotCount(store.selectedHubConfig.rackSpec)
})

const utilRatio = computed<number>(() => {
  return store.selectedHubTelemetry?.slotUtilizationRatio ?? 0
})

const loadBadge = computed<{ text: string; cls: string; barColor: string }>(() => {
  const status = store.selectedHubTelemetry?.loadStatus ?? 'normal'
  if (status === 'critical') {
    return {
      text: '满载预警',
      cls: 'border-[#FF4D00]/55 bg-[#FF4D00]/15 text-[#FF4D00]',
      barColor: '#FF4D00',
    }
  }
  if (status === 'busy') {
    return {
      text: '高负载',
      cls: 'border-amber-500/50 bg-amber-500/15 text-amber-400',
      barColor: '#F59E0B',
    }
  }
  return {
    text: '健康运行',
    cls: 'border-[#00E599]/45 bg-[#00E599]/15 text-[#00E599]',
    barColor: '#00E599',
  }
})

const layout = computed(() => {
  const pos = store.selectedHubScreenPos
  if (!pos) {
    return {
      anchorX: 0,
      anchorY: 0,
      elbowX: 0,
      elbowY: 0,
      cardLeft: 0,
      cardTop: 0,
      attachX: 0,
      attachY: 0,
    }
  }

  const placeRight = pos.x < props.viewportWidth * 0.56
  const rawLeft = placeRight ? pos.x + 64 : pos.x - 64 - CARD_WIDTH
  const rawTop = pos.y - CARD_HEIGHT * 0.42

  const cardLeft = Math.max(MARGIN, Math.min(props.viewportWidth - CARD_WIDTH - MARGIN, rawLeft))
  // Strict safe zone below TopHudBar (116px) and above CommandDock (122px)
  const topSafe = 116
  const bottomSafe = Math.max(topSafe, props.viewportHeight - CARD_HEIGHT - 122)
  const cardTop = Math.max(topSafe, Math.min(bottomSafe, rawTop))

  const attachX = placeRight ? cardLeft : cardLeft + CARD_WIDTH
  // Clamp vertical tether anchor cleanly onto the card edge nearest the hub dot
  const attachY = Math.max(cardTop + 22, Math.min(cardTop + CARD_HEIGHT - 22, pos.y))
  const elbowX = placeRight ? cardLeft - 24 : cardLeft + CARD_WIDTH + 24
  const elbowY = attachY

  return {
    anchorX: pos.x,
    anchorY: pos.y,
    elbowX,
    elbowY,
    cardLeft,
    cardTop,
    attachX,
    attachY,
  }
})

const polylinePoints = computed<string>(() => {
  const l = layout.value
  return `${l.anchorX.toFixed(1)},${l.anchorY.toFixed(1)} ${l.elbowX.toFixed(1)},${l.elbowY.toFixed(1)} ${l.attachX.toFixed(1)},${l.attachY.toFixed(1)}`
})
</script>

<template>
  <div
    v-if="isVisible && store.selectedHubConfig"
    class="pointer-events-none fixed inset-0 z-20"
  >
    <!-- 1px SVG Tethered Callout Leader Polyline -->
    <svg class="h-full w-full overflow-visible">
      <polyline
        :points="polylinePoints"
        fill="none"
        :stroke="loadBadge.barColor"
        stroke-width="1"
        stroke-opacity="0.92"
      />
      <circle
        :cx="layout.anchorX"
        :cy="layout.anchorY"
        r="7"
        fill="none"
        :stroke="loadBadge.barColor"
        stroke-width="1"
        stroke-opacity="0.6"
      />
      <circle :cx="layout.anchorX" :cy="layout.anchorY" r="2.8" fill="#FF4D00" />
      <circle :cx="layout.attachX" :cy="layout.attachY" r="2.2" :fill="loadBadge.barColor" />
    </svg>

    <!-- Floating Frosted Hub Telemetry & Drill-Down Card -->
    <aside
      class="hud-surface pointer-events-auto fixed w-[304px] rounded-md p-3.5 shadow-2xl"
      :style="{
        left: `${layout.cardLeft}px`,
        top: `${layout.cardTop}px`,
      }"
    >
      <!-- Header -->
      <div class="flex items-start justify-between gap-2 border-b border-white/10 pb-2">
        <div>
          <div class="flex items-center gap-2">
            <span class="text-sm font-semibold text-[#E5E7EB]">
              {{ store.selectedHubConfig.name }}
            </span>
            <span class="font-numeric text-[11px] font-medium text-white/45">
              / {{ store.selectedHubConfig.hubId }}
            </span>
          </div>
          <div class="font-numeric mt-1 flex items-center gap-2 text-[10px]">
            <span class="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-white/80">
              {{ store.selectedHubConfig.tier }}
            </span>
            <span class="text-white/60">
              {{ store.selectedHubConfig.rackSpec.aisleCount }}×{{
                store.selectedHubConfig.rackSpec.baysPerSide
              }}×{{ store.selectedHubConfig.rackSpec.levelCount }} / {{ totalSlots }} 库位
            </span>
            <span class="rounded border px-1.5 py-0.5 font-semibold" :class="loadBadge.cls">
              {{ loadBadge.text }}
            </span>
          </div>
        </div>

        <button
          type="button"
          class="cursor-pointer rounded border border-white/10 p-1 text-white/50 transition-colors hover:border-white/25 hover:text-white"
          title="关闭浮窗"
          @click="store.selectHub(null)"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>

      <!-- Utilization Progress Bar -->
      <div class="mt-2.5">
        <div class="font-numeric mb-1 flex items-center justify-between text-[11px]">
          <span class="flex items-center gap-1 text-white/55">
            <Box class="h-3 w-3" />
            实时立体库容率
          </span>
          <span class="font-semibold text-[#E5E7EB]">
            {{ (utilRatio * 100).toFixed(1) }}%
          </span>
        </div>
        <div class="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            class="h-full transition-all duration-300"
            :style="{
              width: `${Math.min(100, utilRatio * 100).toFixed(1)}%`,
              backgroundColor: loadBadge.barColor,
            }"
          />
        </div>
      </div>

      <!-- Compact 3-Metric Row -->
      <div class="font-numeric mt-2.5 grid grid-cols-3 gap-1.5">
        <div class="rounded border border-white/[0.08] bg-[#0B0C0E]/75 px-2 py-1.5">
          <div class="flex items-center gap-1 text-[9px] text-white/45">
            <ClipboardList class="h-2.5 w-2.5" />
            待处理订单
          </div>
          <div class="mt-0.5 text-xs font-semibold text-[#E5E7EB]">
            {{ store.selectedHubTelemetry?.pendingOrderCount ?? 0 }}
          </div>
        </div>

        <div class="rounded border border-white/[0.08] bg-[#0B0C0E]/75 px-2 py-1.5">
          <div class="flex items-center gap-1 text-[9px] text-white/45">
            <CheckCircle2 class="h-2.5 w-2.5 text-[#00E599]" />
            SLA 达成率
          </div>
          <div class="mt-0.5 text-xs font-semibold text-[#00E599]">
            {{ ((store.selectedHubTelemetry?.slaComplianceRate ?? 1) * 100).toFixed(1) }}%
          </div>
        </div>

        <div class="rounded border border-white/[0.08] bg-[#0B0C0E]/75 px-2 py-1.5">
          <div class="flex items-center gap-1 text-[9px] text-white/45">
            <Truck class="h-2.5 w-2.5 text-[#FF4D00]" />
            在途调拨
          </div>
          <div class="mt-0.5 text-xs font-semibold text-[#E5E7EB]">
            {{
              (store.selectedHubTelemetry?.inTransitInboundCount ?? 0) +
              (store.selectedHubTelemetry?.inTransitOutboundCount ?? 0)
            }}
          </div>
        </div>
      </div>

      <!-- Primary L1 -> L2 Cinematic FlyTo & Drill-Down Button -->
      <button
        type="button"
        class="font-numeric mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded border border-[#00E599]/65 bg-[#00E599]/15 px-3 py-2 text-xs font-semibold text-[#00E599] transition-colors hover:bg-[#00E599] hover:text-[#0B0C0E]"
        @click="emit('flyAndDrillDown', store.selectedHubConfig.hubId)"
      >
        <span>飞往并下钻 3D 仓内</span>
        <ArrowRight class="h-3.5 w-3.5" />
      </button>
    </aside>
  </div>
</template>
