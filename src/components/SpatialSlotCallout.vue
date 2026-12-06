<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpDown, Package, Sparkles, Weight, X } from 'lucide-vue-next'
import { LEVEL_SPECS } from '@/engine/constants'
import { useWmsStore } from '@/stores/wmsStore'

const props = defineProps<{
  viewportWidth: number
  viewportHeight: number
}>()

const store = useWmsStore()

const CARD_WIDTH = 286
const CARD_HEIGHT = 232
const MARGIN = 24

const isVisible = computed<boolean>(() => {
  return Boolean(
    store.selectedSlot &&
      store.selectedSlotScreenPos &&
      store.selectedSlotScreenPos.visible,
  )
})

const levelSpec = computed(() => {
  const slot = store.selectedSlot
  if (!slot) {
    return null
  }
  return LEVEL_SPECS[slot.address.level]
})

const levelTagZh = computed<string>(() => {
  const lv = store.selectedSlot?.address.level
  if (lv === 1) return 'L1 底层重货'
  if (lv === 2) return 'L2 黄金层'
  if (lv === 3) return 'L3 中高层'
  if (lv === 4) return 'L4 高位储备'
  return ''
})

const weightRatio = computed<number>(() => {
  const slot = store.selectedSlot
  if (!slot || slot.maxWeightKg <= 0) {
    return 0
  }
  return Math.min(1, slot.currentWeightKg / slot.maxWeightKg)
})

const weightBarColor = computed<string>(() => {
  const r = weightRatio.value
  if (r >= 0.85) return '#EF4444'
  if (r >= 0.65) return '#D97706'
  if (r >= 0.35) return '#F59E0B'
  return '#10B981'
})

const layout = computed(() => {
  const pos = store.selectedSlotScreenPos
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

  const placeRight = pos.x < props.viewportWidth * 0.6
  const rawLeft = placeRight ? pos.x + 56 : pos.x - 56 - CARD_WIDTH
  const rawTop = pos.y - CARD_HEIGHT * 0.42

  const cardLeft = Math.max(MARGIN, Math.min(props.viewportWidth - CARD_WIDTH - MARGIN, rawLeft))
  const topSafe = 72
  const bottomSafe = Math.max(topSafe, props.viewportHeight - CARD_HEIGHT - 84)
  const cardTop = Math.max(topSafe, Math.min(bottomSafe, rawTop))

  const attachX = placeRight ? cardLeft : cardLeft + CARD_WIDTH
  const attachY = Math.max(cardTop + 22, Math.min(cardTop + CARD_HEIGHT - 22, pos.y))
  const elbowX = placeRight ? cardLeft - 22 : cardLeft + CARD_WIDTH + 22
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
  <div v-if="isVisible && store.selectedSlot && levelSpec" class="pointer-events-none fixed inset-0 z-20">
    <!-- 1px SVG Tethered Callout Leader Polyline -->
    <svg class="h-full w-full overflow-visible">
      <polyline
        :points="polylinePoints"
        fill="none"
        stroke="#38BDF8"
        stroke-width="1"
        stroke-opacity="0.82"
      />
      <circle
        :cx="layout.anchorX"
        :cy="layout.anchorY"
        r="6"
        fill="none"
        stroke="#38BDF8"
        stroke-width="1"
        stroke-opacity="0.55"
      />
      <circle :cx="layout.anchorX" :cy="layout.anchorY" r="2.5" fill="#F59E0B" />
      <circle :cx="layout.attachX" :cy="layout.attachY" r="2" fill="#38BDF8" />
    </svg>

    <!-- Floating Frosted Slot Inspector Card -->
    <aside
      class="hud-surface pointer-events-auto fixed w-[286px] rounded-xl p-3.5"
      :style="{
        left: `${layout.cardLeft}px`,
        top: `${layout.cardTop}px`,
      }"
    >
      <!-- Header -->
      <div class="flex items-start justify-between gap-2 border-b border-slate-400/15 pb-2">
        <div>
          <div class="flex items-center gap-2">
            <span class="font-numeric text-sm font-semibold tracking-wider text-[#F1F5F9]">
              {{ store.selectedSlot.slotId }}
            </span>
            <span
              class="font-numeric rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase"
              :class="
                store.selectedSlot.onHandQty > 0
                  ? store.selectedSlot.reservedQty > 0
                    ? 'border-amber-500/45 bg-amber-500/12 text-[#F59E0B]'
                    : 'border-emerald-500/40 bg-emerald-500/12 text-[#10B981]'
                  : 'border-slate-400/20 bg-slate-800/50 text-[#94A3B8]'
              "
            >
              {{ store.selectedSlot.status }}
            </span>
          </div>
          <div class="font-numeric mt-1 flex items-center gap-1.5 text-[11px]">
            <ArrowUpDown class="h-3 w-3 text-[#38BDF8]" />
            <span
              :class="
                store.selectedSlot.address.level === 2 ? 'text-[#10B981] font-medium' : 'text-[#CBD5E1]'
              "
            >
              {{ levelTagZh }}
            </span>
            <span class="text-slate-600">/</span>
            <span
              :class="
                levelSpec.verticalAccessSeconds === 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'
              "
            >
              {{ levelSpec.verticalAccessSeconds }}s 垂直惩罚
            </span>
          </div>
        </div>

        <button
          type="button"
          class="cursor-pointer rounded-md border border-slate-400/15 p-1 text-[#94A3B8] transition-colors hover:border-slate-400/35 hover:text-[#F1F5F9]"
          title="关闭浮窗"
          @click="store.selectSlot(null)"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>

      <!-- SKU & Quantity Block -->
      <div class="mt-2.5 space-y-2 text-xs">
        <div v-if="store.selectedSlotSku" class="rounded-md border border-slate-400/15 bg-slate-950/55 p-2">
          <div class="flex items-center justify-between gap-2">
            <span class="font-numeric flex items-center gap-1 text-[11px] font-semibold text-[#F1F5F9]">
              <Package class="h-3.5 w-3.5 text-[#38BDF8]" />
              {{ store.selectedSlotSku.skuId }}
            </span>
            <span
              class="font-numeric rounded px-1.5 py-0.5 text-[10px] font-semibold"
              :class="
                store.selectedSlotSku.abcClass === 'A'
                  ? 'bg-amber-500/20 text-[#F59E0B]'
                  : store.selectedSlotSku.abcClass === 'B'
                    ? 'bg-sky-400/18 text-[#38BDF8]'
                    : 'bg-slate-600/30 text-slate-300'
              "
            >
              ABC-{{ store.selectedSlotSku.abcClass }}
            </span>
          </div>
          <p class="mt-1 truncate text-[11px] text-[#CBD5E1]" :title="store.selectedSlotSku.name">
            {{ store.selectedSlotSku.name }}
          </p>
          <div class="font-numeric mt-1.5 flex items-center justify-between text-[11px] text-[#94A3B8]">
            <span>
              在库 <strong class="text-[#F1F5F9]">{{ store.selectedSlot.onHandQty }}</strong> 件
            </span>
            <span>
              可用 <strong class="text-[#10B981]">{{ store.selectedSlot.availableQty }}</strong>
            </span>
            <span>
              锁定 <strong class="text-[#F59E0B]">{{ store.selectedSlot.reservedQty }}</strong>
            </span>
          </div>
        </div>

        <div
          v-else
          class="font-numeric rounded-md border border-dashed border-slate-400/20 bg-slate-950/40 px-2.5 py-2 text-[11px] text-[#64748B]"
        >
          空货位 · 坐标 ({{ store.selectedSlot.centerMm.xMm }}mm, {{ store.selectedSlot.centerMm.zMm }}mm)
        </div>

        <!-- Weight Capacity Bar -->
        <div>
          <div class="font-numeric mb-1 flex items-center justify-between text-[11px]">
            <span class="flex items-center gap-1 text-[#94A3B8]">
              <Weight class="h-3 w-3" />
              承重负载
            </span>
            <span class="text-[#F1F5F9]">
              {{ store.selectedSlot.currentWeightKg.toFixed(1) }} / {{ store.selectedSlot.maxWeightKg }} kg
            </span>
          </div>
          <div class="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/80">
            <div
              class="h-full transition-all duration-300"
              :style="{
                width: `${(weightRatio * 100).toFixed(1)}%`,
                backgroundColor: weightBarColor,
              }"
            />
          </div>
        </div>

        <!-- Quick Action Button -->
        <button
          type="button"
          :disabled="store.isBusy"
          class="hud-cta-amber font-numeric mt-1 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold transition-all disabled:opacity-45"
          @click="store.triggerReSlot()"
        >
          <Sparkles class="h-3.5 w-3.5" />
          <span>触发本仓 3D 货位重排</span>
        </button>
      </div>
    </aside>
  </div>
</template>
