<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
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
const FALLBACK_CARD_HEIGHT = 248
const SIDE_MARGIN = 20
const TOP_SAFE = 68
const BOTTOM_SAFE = 86
const HORIZONTAL_GAP = 64

const cardRef = ref<HTMLElement | null>(null)
const measuredHeight = ref<number>(FALLBACK_CARD_HEIGHT)
let cardResizeObserver: ResizeObserver | null = null

function updateMeasuredHeight(el: HTMLElement | null): void {
  if (!el) return
  const layoutHeight = el.offsetHeight
  if (layoutHeight > 0) {
    measuredHeight.value = layoutHeight
  }
}

watch(cardRef, (el, _, onCleanup) => {
  cardResizeObserver?.disconnect()
  cardResizeObserver = null
  if (!el) {
    measuredHeight.value = FALLBACK_CARD_HEIGHT
    return
  }
  updateMeasuredHeight(el)
  if (typeof ResizeObserver !== 'undefined') {
    cardResizeObserver = new ResizeObserver(() => {
      updateMeasuredHeight(el)
    })
    cardResizeObserver.observe(el)
  }
  onCleanup(() => {
    cardResizeObserver?.disconnect()
    cardResizeObserver = null
  })
})

onUnmounted(() => {
  cardResizeObserver?.disconnect()
  cardResizeObserver = null
})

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
      cls: 'border-red-500/45 bg-red-500/12 text-[#EF4444]',
      barColor: '#EF4444',
    }
  }
  if (status === 'busy') {
    return {
      text: '高负载',
      cls: 'border-amber-500/45 bg-amber-500/12 text-[#F59E0B]',
      barColor: '#F59E0B',
    }
  }
  return {
    text: '健康运行',
    cls: 'border-emerald-500/40 bg-emerald-500/12 text-[#10B981]',
    barColor: '#10B981',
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
      showLeader: false,
    }
  }

  const cardH = measuredHeight.value
  const anchorX = pos.x
  const anchorY = pos.y

  const rightCandidate = anchorX + HORIZONTAL_GAP
  const leftCandidate = anchorX - HORIZONTAL_GAP - CARD_WIDTH
  const canPlaceRight = rightCandidate + CARD_WIDTH <= props.viewportWidth - SIDE_MARGIN
  const canPlaceLeft = leftCandidate >= SIDE_MARGIN

  let rawLeft: number
  if (anchorX < props.viewportWidth * 0.36 && canPlaceLeft) {
    // Place southwest hubs (e.g., JP-FUK) over open East China Sea so Honshu stays unobstructed
    rawLeft = leftCandidate
  } else if (anchorX < props.viewportWidth * 0.56) {
    rawLeft = canPlaceRight
      ? rightCandidate
      : canPlaceLeft
        ? leftCandidate
        : rightCandidate
  } else {
    rawLeft = canPlaceLeft
      ? leftCandidate
      : canPlaceRight
        ? rightCandidate
        : leftCandidate
  }

  const maxLeft = Math.max(SIDE_MARGIN, props.viewportWidth - CARD_WIDTH - SIDE_MARGIN)
  const cardLeft = Math.max(SIDE_MARGIN, Math.min(maxLeft, rawLeft))
  const cardRight = cardLeft + CARD_WIDTH

  // Strict safe zone below TopHudBar (top >= 68px) and above CommandDock (bottom >= 82px)
  const maxTop = Math.max(TOP_SAFE, props.viewportHeight - cardH - BOTTOM_SAFE)
  let rawTop = anchorY - cardH * 0.42

  if (anchorX >= cardLeft - 12 && anchorX <= cardRight + 12) {
    const belowTop = anchorY + 42
    const aboveTop = anchorY - 42 - cardH
    if (belowTop <= maxTop) {
      rawTop = belowTop
    } else if (aboveTop >= TOP_SAFE) {
      rawTop = aboveTop
    }
  }

  const cardTop = Math.max(TOP_SAFE, Math.min(maxTop, rawTop))
  const cardBottom = cardTop + cardH

  // Dynamically choose which exterior side of the clamped card faces (anchorX, anchorY)
  const padX = Math.min(24, CARD_WIDTH * 0.25)
  const padY = Math.min(22, cardH * 0.25)
  const clearance = 4

  const isLeftOfCard = anchorX < cardLeft - clearance
  const isRightOfCard = anchorX > cardRight + clearance
  const isAboveCard = anchorY < cardTop - clearance
  const isBelowCard = anchorY > cardBottom + clearance

  if (!isLeftOfCard && !isRightOfCard && !isAboveCard && !isBelowCard) {
    return {
      anchorX,
      anchorY,
      elbowX: anchorX,
      elbowY: anchorY,
      cardLeft,
      cardTop,
      attachX: anchorX,
      attachY: anchorY,
      showLeader: false,
    }
  }

  const dx = isLeftOfCard ? cardLeft - anchorX : isRightOfCard ? anchorX - cardRight : 0
  const dy = isAboveCard ? cardTop - anchorY : isBelowCard ? anchorY - cardBottom : 0

  let attachX: number
  let attachY: number
  let elbowX: number
  let elbowY: number

  const attachHorizontal = (isLeftOfCard || isRightOfCard) && (dy === 0 || dx >= dy * 0.45)

  if (attachHorizontal) {
    attachY = Math.max(cardTop + padY, Math.min(cardBottom - padY, anchorY))
    if (isLeftOfCard) {
      attachX = cardLeft
      elbowX = cardLeft - Math.min(24, dx * 0.5)
    } else {
      attachX = cardRight
      elbowX = cardRight + Math.min(24, dx * 0.5)
    }
    elbowY = attachY
  } else {
    attachX = Math.max(cardLeft + padX, Math.min(cardRight - padX, anchorX))
    if (isAboveCard) {
      attachY = cardTop
      elbowY = cardTop - Math.min(20, dy * 0.5)
    } else {
      attachY = cardBottom
      elbowY = cardBottom + Math.min(20, dy * 0.5)
    }
    elbowX = attachX
  }

  return {
    anchorX,
    anchorY,
    elbowX,
    elbowY,
    cardLeft,
    cardTop,
    attachX,
    attachY,
    showLeader: true,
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
    <svg
      v-if="layout.showLeader"
      :key="`hub-svg-${store.selectedHubConfig.hubId}`"
      class="wms-callout-fade h-full w-full overflow-visible"
    >
      <polyline
        :points="polylinePoints"
        fill="none"
        stroke="#38BDF8"
        stroke-width="1"
        stroke-opacity="0.78"
      />
      <circle
        :cx="layout.anchorX"
        :cy="layout.anchorY"
        r="7"
        fill="none"
        stroke="#38BDF8"
        stroke-width="1"
        stroke-opacity="0.55"
      />
      <circle :cx="layout.anchorX" :cy="layout.anchorY" r="2.8" :fill="loadBadge.barColor" />
      <circle :cx="layout.attachX" :cy="layout.attachY" r="2.2" fill="#38BDF8" />
    </svg>

    <!-- Floating Frosted Hub Telemetry & Drill-Down Card -->
    <aside
      :key="store.selectedHubConfig.hubId"
      ref="cardRef"
      class="hud-surface wms-callout-enter pointer-events-auto fixed w-[304px] rounded-xl p-3.5"
      :style="{
        left: `${layout.cardLeft}px`,
        top: `${layout.cardTop}px`,
      }"
    >
      <!-- Header -->
      <div class="flex items-start justify-between gap-2 border-b border-slate-400/15 pb-2">
        <div>
          <div class="flex items-center gap-2">
            <span class="text-sm font-semibold text-[#F1F5F9]">
              {{ store.selectedHubConfig.name }}
            </span>
            <span class="font-numeric text-[11px] font-medium text-[#64748B]">
              / {{ store.selectedHubConfig.hubId }}
            </span>
          </div>
          <div class="font-numeric mt-1 flex items-center gap-2 text-[10px]">
            <span class="rounded border border-slate-400/20 bg-slate-800/50 px-1.5 py-0.5 text-[#CBD5E1]">
              {{ store.selectedHubConfig.tier }}
            </span>
            <span class="text-[#94A3B8]">
              {{ store.selectedHubConfig.rackSpec.aisleCount }}×{{
                store.selectedHubConfig.rackSpec.baysPerSide
              }}×{{ store.selectedHubConfig.rackSpec.levelCount }} / {{ totalSlots }} 库位
            </span>
            <span class="rounded border px-1.5 py-0.5 font-medium" :class="loadBadge.cls">
              {{ loadBadge.text }}
            </span>
          </div>
        </div>

        <button
          type="button"
          class="cursor-pointer rounded-md border border-slate-400/15 p-1 text-[#94A3B8] transition-colors hover:border-slate-400/35 hover:text-[#F1F5F9]"
          title="关闭浮窗"
          @click="store.selectHub(null)"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>

      <!-- Utilization Progress Bar -->
      <div class="mt-2.5">
        <div class="font-numeric mb-1 flex items-center justify-between text-[11px]">
          <span class="flex items-center gap-1 text-[#94A3B8]">
            <Box class="h-3 w-3" />
            实时立体库容率
          </span>
          <span class="font-semibold text-[#F1F5F9]">
            {{ (utilRatio * 100).toFixed(1) }}%
          </span>
        </div>
        <div class="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/80">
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
        <div class="rounded-md border border-slate-400/15 bg-slate-950/55 px-2 py-1.5">
          <div class="flex items-center gap-1 text-[9px] text-[#64748B]">
            <ClipboardList class="h-2.5 w-2.5" />
            待处理订单
          </div>
          <div class="mt-0.5 text-xs font-semibold text-[#F1F5F9]">
            {{ store.selectedHubTelemetry?.pendingOrderCount ?? 0 }}
          </div>
        </div>

        <div class="rounded-md border border-slate-400/15 bg-slate-950/55 px-2 py-1.5">
          <div class="flex items-center gap-1 text-[9px] text-[#64748B]">
            <CheckCircle2 class="h-2.5 w-2.5 text-[#10B981]" />
            SLA 达成率
          </div>
          <div class="mt-0.5 text-xs font-semibold text-[#10B981]">
            {{ ((store.selectedHubTelemetry?.slaComplianceRate ?? 1) * 100).toFixed(1) }}%
          </div>
        </div>

        <div class="rounded-md border border-slate-400/15 bg-slate-950/55 px-2 py-1.5">
          <div class="flex items-center gap-1 text-[9px] text-[#64748B]">
            <Truck class="h-2.5 w-2.5 text-[#F59E0B]" />
            在途调拨
          </div>
          <div class="mt-0.5 text-xs font-semibold text-[#F1F5F9]">
            {{
              (store.selectedHubTelemetry?.inTransitInboundCount ?? 0) +
              (store.selectedHubTelemetry?.inTransitOutboundCount ?? 0)
            }}
          </div>
        </div>
      </div>

      <!-- Primary L1 -> L2 Cinematic FlyTo & Drill-Down Button (Glazed Deep Blue CTA) -->
      <button
        type="button"
        class="hud-cta-blue font-numeric mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-all"
        @click="emit('flyAndDrillDown', store.selectedHubConfig.hubId)"
      >
        <span>飞往并下钻 3D 仓内</span>
        <ArrowRight class="h-3.5 w-3.5" />
      </button>
    </aside>
  </div>
</template>
