/**
 * 3D Slotting & Re-Slotting optimization engine.
 * Enforces L1-L4 hard weight limits, volume caps, and pallet unit limits.
 *
 * STRICT DECOUPLING RULE:
 * 100% pure TypeScript — zero imports of three, echarts, vue, or DOM APIs.
 */

import {
  DEFAULT_HORIZONTAL_SPEED_MPS,
  GOLDEN_ZONE_LEVEL,
  LEVEL_SPECS,
  computePickActionSeconds,
} from './constants'
import type { SeededPrng } from './prng'
import { getSlotPickPointMm } from './topology'
import type {
  AbcClass,
  Kilograms,
  Millimeters,
  ReSlotMove,
  ReSlotPlanResult,
  Seconds,
  SkuDefinition,
  SlotId,
  SlotOccupancyStatus,
  SlotState,
  SlottingStrategy,
  SlottingStrategyInput,
  WarehouseTopology,
} from './types'

const WEIGHT_EPSILON = 1e-6
const HEAVY_PALLET_WEIGHT_THRESHOLD_KG = 300

export function normalizeSlottingStrategy(input: SlottingStrategyInput): SlottingStrategy {
  if (input === 'random') {
    return 'random-empty'
  }
  if (input === 'nearest') {
    return 'nearest-empty'
  }
  if (input === 'abc-golden') {
    return 'abc-golden-zone'
  }
  return input
}

export function computeSkuUnitVolumeMm3(sku: SkuDefinition): number {
  return sku.dimensionsMm.lengthMm * sku.dimensionsMm.widthMm * sku.dimensionsMm.heightMm
}

export function roundWeightKg(weightKg: Kilograms): Kilograms {
  return Math.round(weightKg * 1000) / 1000
}

export function canSlotAccommodate(
  slot: SlotState,
  sku: SkuDefinition,
  addedQty: number,
): boolean {
  if (addedQty <= 0 || !Number.isInteger(addedQty)) {
    return false
  }
  if (slot.status === 'blocked') {
    return false
  }
  if (slot.skuId !== null && slot.skuId !== sku.skuId) {
    return false
  }

  const nextQty = slot.onHandQty + addedQty
  if (nextQty > sku.unitsPerPallet) {
    return false
  }

  const nextWeightKg = roundWeightKg(slot.currentWeightKg + addedQty * sku.unitWeightKg)
  if (nextWeightKg > slot.maxWeightKg + WEIGHT_EPSILON) {
    return false
  }

  const nextVolumeMm3 = slot.currentVolumeMm3 + addedQty * computeSkuUnitVolumeMm3(sku)
  if (nextVolumeMm3 > slot.maxVolumeMm3) {
    return false
  }

  return true
}

export function computeMaxFitQuantity(slot: SlotState, sku: SkuDefinition): number {
  if (slot.status === 'blocked') {
    return 0
  }
  if (slot.skuId !== null && slot.skuId !== sku.skuId) {
    return 0
  }
  const unitVol = computeSkuUnitVolumeMm3(sku)
  const remByPallet = Math.max(0, sku.unitsPerPallet - slot.onHandQty)
  const remByWeight =
    sku.unitWeightKg > 0
      ? Math.floor((slot.maxWeightKg - slot.currentWeightKg + WEIGHT_EPSILON) / sku.unitWeightKg)
      : remByPallet
  const remByVolume =
    unitVol > 0 ? Math.floor((slot.maxVolumeMm3 - slot.currentVolumeMm3) / unitVol) : remByPallet

  return Math.max(0, Math.min(remByPallet, remByWeight, remByVolume))
}

export function computeSlotStatus(
  onHandQty: number,
  reservedQty: number,
  sku: SkuDefinition | null,
  currentWeightKg: Kilograms,
  maxWeightKg: Kilograms,
  currentVolumeMm3: number,
  maxVolumeMm3: number,
): SlotOccupancyStatus {
  if (onHandQty <= 0) {
    return 'empty'
  }
  if (reservedQty >= onHandQty) {
    return 'reserved'
  }
  if (sku !== null) {
    const unitVol = computeSkuUnitVolumeMm3(sku)
    const canAddOneMore =
      onHandQty + 1 <= sku.unitsPerPallet &&
      roundWeightKg(currentWeightKg + sku.unitWeightKg) <= maxWeightKg + WEIGHT_EPSILON &&
      currentVolumeMm3 + unitVol <= maxVolumeMm3
    if (!canAddOneMore) {
      return 'full'
    }
  }
  return 'partial'
}

export function computePackingManhattanDistanceMm(
  slot: SlotState,
  topology: WarehouseTopology,
): Millimeters {
  const pickPoint = getSlotPickPointMm(topology, slot.address)
  const depot = topology.packingDepotMm
  return Math.abs(pickPoint.xMm - depot.xMm) + Math.abs(pickPoint.zMm - depot.zMm)
}

function resolveEffectiveAbcClass(
  sku: SkuDefinition,
  velocity: number | undefined,
  velocityThresholdA: number,
  velocityThresholdB: number,
): AbcClass {
  if (velocity === undefined || velocity <= 0) {
    return sku.abcClass
  }
  if (velocity >= velocityThresholdA) {
    return 'A'
  }
  if (velocity >= velocityThresholdB) {
    return 'B'
  }
  return 'C'
}

function scoreAbcGoldenSlot(
  slot: SlotState,
  sku: SkuDefinition,
  loadWeightKg: Kilograms,
  effectiveAbc: AbcClass,
  topology: WarehouseTopology,
): number {
  const distMm = computePackingManhattanDistanceMm(slot, topology)
  const maxPossibleDistMm = topology.totalLengthXMm + topology.totalDepthZMm
  const level = slot.address.level
  const isHeavy = sku.isHeavyPallet || loadWeightKg > HEAVY_PALLET_WEIGHT_THRESHOLD_KG

  if (isHeavy) {
    const levelPenalty = level === 1 ? 0 : level === 2 ? 120000 : level === 3 ? 240000 : 360000
    return levelPenalty + distMm
  }

  if (effectiveAbc === 'A') {
    const levelPenalty = level === 2 ? 0 : level === 1 ? 18000 : level === 3 ? 55000 : 110000
    return levelPenalty + distMm
  }

  if (effectiveAbc === 'B') {
    const levelPenalty = level === 2 ? 8000 : level === 3 ? 14000 : level === 1 ? 24000 : 65000
    return levelPenalty + distMm
  }

  // Class C / reserve stock: push toward upper back racks to protect L2 front golden zone
  const levelPenalty = level === 4 ? 0 : level === 3 ? 12000 : level === 1 ? 35000 : 85000
  const reverseDist = Math.max(0, maxPossibleDistMm - distMm)
  return levelPenalty + reverseDist
}

export interface SelectPutawaySlotParams {
  readonly slots: readonly SlotState[]
  readonly sku: SkuDefinition
  readonly quantity: number
  readonly topology: WarehouseTopology
  readonly strategy: SlottingStrategyInput
  readonly prng: SeededPrng
  readonly skuVelocityMap?: Readonly<Record<string, number>>
  readonly preferEmpty?: boolean
}

export function selectPutawaySlot(params: SelectPutawaySlotParams): SlotState | null {
  const {
    slots,
    sku,
    quantity,
    topology,
    prng,
    skuVelocityMap,
    preferEmpty = false,
  } = params
  const strategy = normalizeSlottingStrategy(params.strategy)

  const allFeasible = slots.filter((slot) => canSlotAccommodate(slot, sku, quantity))
  if (allFeasible.length === 0) {
    return null
  }

  const emptyFeasible = allFeasible.filter((slot) => slot.skuId === null)
  const sameSkuFeasible = allFeasible.filter((slot) => slot.skuId === sku.skuId)

  let candidates: readonly SlotState[]
  if (preferEmpty && emptyFeasible.length > 0) {
    candidates = emptyFeasible
  } else if (!preferEmpty && sameSkuFeasible.length > 0) {
    candidates = sameSkuFeasible
  } else {
    candidates = allFeasible
  }

  if (strategy === 'random-empty') {
    return prng.pick(candidates)
  }

  if (strategy === 'nearest-empty') {
    let best = candidates[0] as SlotState
    let bestDist = computePackingManhattanDistanceMm(best, topology)
    for (let i = 1; i < candidates.length; i += 1) {
      const candidate = candidates[i] as SlotState
      const dist = computePackingManhattanDistanceMm(candidate, topology)
      if (dist < bestDist || (dist === bestDist && candidate.slotId < best.slotId)) {
        best = candidate
        bestDist = dist
      }
    }
    return best
  }

  // 'abc-golden-zone' or 'reslotting'
  const velocities = skuVelocityMap ? Object.values(skuVelocityMap).filter((v) => v > 0) : []
  velocities.sort((a, b) => b - a)
  const thresholdA = velocities.length > 0 ? (velocities[Math.floor(velocities.length * 0.3)] ?? 1) : 1
  const thresholdB = velocities.length > 0 ? (velocities[Math.floor(velocities.length * 0.7)] ?? 0.5) : 0.5
  const effectiveAbc = resolveEffectiveAbcClass(
    sku,
    skuVelocityMap?.[sku.skuId],
    thresholdA,
    thresholdB,
  )
  const loadWeightKg = roundWeightKg(quantity * sku.unitWeightKg)

  let best = candidates[0] as SlotState
  let bestScore = scoreAbcGoldenSlot(best, sku, loadWeightKg, effectiveAbc, topology)
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i] as SlotState
    const score = scoreAbcGoldenSlot(candidate, sku, loadWeightKg, effectiveAbc, topology)
    if (score < bestScore || (score === bestScore && candidate.slotId < best.slotId)) {
      best = candidate
      bestScore = score
    }
  }
  return best
}

export interface HistoricalPickSample {
  readonly skuId: string
  readonly pickCount: number
  readonly avgUnitsPerPick: number
}

export interface ReSlotParams {
  readonly hubId: string
  readonly topology: WarehouseTopology
  readonly slots: readonly SlotState[]
  readonly skuCatalog: ReadonlyMap<string, SkuDefinition>
  readonly skuVelocityMap: Readonly<Record<string, number>>
  readonly historicalPicks?: readonly HistoricalPickSample[]
  readonly horizontalSpeedMps?: number
}

function computeWeightedGoldenZoneHitRate(
  slots: readonly SlotState[],
  skuCatalog: ReadonlyMap<string, SkuDefinition>,
  skuVelocityMap: Readonly<Record<string, number>>,
): number {
  let weightedHits = 0
  let totalWeight = 0

  for (const slot of slots) {
    if (slot.skuId === null || slot.onHandQty <= 0) {
      continue
    }
    const sku = skuCatalog.get(slot.skuId)
    if (!sku || sku.isHeavyPallet || slot.currentWeightKg > HEAVY_PALLET_WEIGHT_THRESHOLD_KG) {
      continue
    }
    const baseWeight = sku.abcClass === 'A' ? 6 : sku.abcClass === 'B' ? 2 : 1
    const w = (skuVelocityMap[slot.skuId] ?? 0) + baseWeight * 0.1
    totalWeight += w
    if (slot.address.level === GOLDEN_ZONE_LEVEL) {
      weightedHits += w
    }
  }

  return totalWeight > 0 ? weightedHits / totalWeight : 0
}

function estimateWorkloadSeconds(
  slots: readonly SlotState[],
  topology: WarehouseTopology,
  skuCatalog: ReadonlyMap<string, SkuDefinition>,
  skuVelocityMap: Readonly<Record<string, number>>,
  historicalPicks: readonly HistoricalPickSample[] | undefined,
  horizontalSpeedMps: number,
): Seconds {
  const slotsBySku = new Map<string, SlotState[]>()
  for (const slot of slots) {
    if (slot.skuId !== null && slot.onHandQty > 0) {
      const list = slotsBySku.get(slot.skuId)
      if (list) {
        list.push(slot)
      } else {
        slotsBySku.set(slot.skuId, [slot])
      }
    }
  }

  const samples: HistoricalPickSample[] = []
  if (historicalPicks && historicalPicks.length > 0) {
    samples.push(...historicalPicks)
  } else {
    for (const [skuId] of slotsBySku) {
      const sku = skuCatalog.get(skuId)
      const fallbackFreq = sku?.abcClass === 'A' ? 8 : sku?.abcClass === 'B' ? 3 : 1
      const vel = skuVelocityMap[skuId] ?? 0
      samples.push({
        skuId,
        pickCount: vel > 0 ? vel : fallbackFreq,
        avgUnitsPerPick: sku?.isHeavyPallet ? 1 : 2,
      })
    }
  }

  let totalSeconds = 0
  for (const sample of samples) {
    const skuSlots = slotsBySku.get(sample.skuId)
    if (!skuSlots || skuSlots.length === 0 || sample.pickCount <= 0) {
      continue
    }
    let avgStopSeconds = 0
    for (const slot of skuSlots) {
      // Round-trip proxy weighted for multi-stop wave amortization (0.65 factor)
      const horizMm = computePackingManhattanDistanceMm(slot, topology) * 1.3
      const travelSec = horizMm / 1000 / horizontalSpeedMps
      const vertSec = LEVEL_SPECS[slot.address.level].verticalAccessSeconds
      const pickSec = computePickActionSeconds(sample.avgUnitsPerPick)
      avgStopSeconds += travelSec + vertSec + pickSec
    }
    avgStopSeconds /= skuSlots.length
    totalSeconds += avgStopSeconds * sample.pickCount
  }

  return totalSeconds
}

/**
 * Generates a conflict-free 3D re-slotting plan that pins slots with active
 * reservations (reservedQty > 0) and relocates movable stock to optimize
 * L1 heavy placement and L2 front golden-zone alignment with current velocity.
 */
export function reSlotWarehouse(params: ReSlotParams): ReSlotPlanResult {
  const {
    hubId,
    topology,
    slots,
    skuCatalog,
    skuVelocityMap,
    historicalPicks,
    horizontalSpeedMps = DEFAULT_HORIZONTAL_SPEED_MPS,
  } = params

  const beforeGoldenZoneHitRate = computeWeightedGoldenZoneHitRate(
    slots,
    skuCatalog,
    skuVelocityMap,
  )
  const beforeEstimatedSeconds = estimateWorkloadSeconds(
    slots,
    topology,
    skuCatalog,
    skuVelocityMap,
    historicalPicks,
    horizontalSpeedMps,
  )

  interface MovablePayload {
    readonly fromSlot: SlotState
    readonly sku: SkuDefinition
    readonly isHeavy: boolean
    readonly velocity: number
    readonly abcRank: number
  }

  const pinnedIds = new Set<SlotId>()
  const movablePayloads: MovablePayload[] = []
  const freeSlotPool: SlotState[] = []

  for (const slot of slots) {
    if (slot.status === 'blocked' || slot.reservedQty > 0) {
      pinnedIds.add(slot.slotId)
      continue
    }
    freeSlotPool.push(slot)
    if (slot.skuId !== null && slot.onHandQty > 0) {
      const sku = skuCatalog.get(slot.skuId)
      if (!sku) {
        pinnedIds.add(slot.slotId)
        freeSlotPool.pop()
        continue
      }
      const isHeavy = sku.isHeavyPallet || slot.currentWeightKg > HEAVY_PALLET_WEIGHT_THRESHOLD_KG
      const abcRank = sku.abcClass === 'A' ? 3 : sku.abcClass === 'B' ? 2 : 1
      movablePayloads.push({
        fromSlot: slot,
        sku,
        isHeavy,
        velocity: skuVelocityMap[sku.skuId] ?? 0,
        abcRank,
      })
    }
  }

  // Sort payloads: heavy pallets first (to claim L1), then highest velocity, then ABC rank
  movablePayloads.sort((a, b) => {
    if (a.isHeavy !== b.isHeavy) {
      return a.isHeavy ? -1 : 1
    }
    if (b.velocity !== a.velocity) {
      return b.velocity - a.velocity
    }
    if (b.abcRank !== a.abcRank) {
      return b.abcRank - a.abcRank
    }
    return a.fromSlot.slotId.localeCompare(b.fromSlot.slotId)
  })

  // Compute dynamic velocity thresholds across non-heavy movable payloads
  const nonHeavyVelocities = movablePayloads
    .filter((p) => !p.isHeavy && p.velocity > 0)
    .map((p) => p.velocity)
    .sort((a, b) => b - a)

  const thresholdA =
    nonHeavyVelocities.length > 0
      ? (nonHeavyVelocities[Math.floor(nonHeavyVelocities.length * 0.35)] ?? 1)
      : Number.POSITIVE_INFINITY
  const thresholdB =
    nonHeavyVelocities.length > 0
      ? (nonHeavyVelocities[Math.floor(nonHeavyVelocities.length * 0.7)] ?? 0.5)
      : Number.POSITIVE_INFINITY

  const assignedTargetMap = new Map<SlotId, MovablePayload>()
  const usedTargets = new Set<SlotId>()
  const moves: ReSlotMove[] = []

  for (const payload of movablePayloads) {
    const effectiveAbc = resolveEffectiveAbcClass(
      payload.sku,
      payload.velocity > 0 ? payload.velocity : undefined,
      thresholdA,
      thresholdB,
    )

    let bestTarget: SlotState | null = null
    let bestScore = Number.POSITIVE_INFINITY

    for (const candidate of freeSlotPool) {
      if (usedTargets.has(candidate.slotId)) {
        continue
      }
      if (
        payload.fromSlot.currentWeightKg > candidate.maxWeightKg + WEIGHT_EPSILON ||
        payload.fromSlot.currentVolumeMm3 > candidate.maxVolumeMm3
      ) {
        continue
      }

      const rawScore = scoreAbcGoldenSlot(
        candidate,
        payload.sku,
        payload.fromSlot.currentWeightKg,
        effectiveAbc,
        topology,
      )
      // Slight hysteresis favoring staying in-place if score is tied
      const score = candidate.slotId === payload.fromSlot.slotId ? rawScore - 1 : rawScore

      if (
        bestTarget === null ||
        score < bestScore ||
        (score === bestScore && candidate.slotId < bestTarget.slotId)
      ) {
        bestTarget = candidate
        bestScore = score
      }
    }

    if (bestTarget === null) {
      // Fallback: stay in original slot if somehow no target was free (impossible for 1-to-1 pool)
      bestTarget = payload.fromSlot
    }

    usedTargets.add(bestTarget.slotId)
    assignedTargetMap.set(bestTarget.slotId, payload)

    if (bestTarget.slotId !== payload.fromSlot.slotId) {
      moves.push({
        fromSlotId: payload.fromSlot.slotId,
        toSlotId: bestTarget.slotId,
        skuId: payload.sku.skuId,
        quantity: payload.fromSlot.onHandQty,
        weightKg: payload.fromSlot.currentWeightKg,
        fromLevel: payload.fromSlot.address.level,
        toLevel: bestTarget.address.level,
      })
    }
  }

  const updatedSlots: SlotState[] = slots.map((slot) => {
    if (pinnedIds.has(slot.slotId)) {
      return slot
    }
    const assigned = assignedTargetMap.get(slot.slotId)
    if (!assigned) {
      return {
        ...slot,
        skuId: null,
        onHandQty: 0,
        availableQty: 0,
        reservedQty: 0,
        currentWeightKg: 0,
        currentVolumeMm3: 0,
        status: 'empty',
      }
    }
    const status = computeSlotStatus(
      assigned.fromSlot.onHandQty,
      0,
      assigned.sku,
      assigned.fromSlot.currentWeightKg,
      slot.maxWeightKg,
      assigned.fromSlot.currentVolumeMm3,
      slot.maxVolumeMm3,
    )
    return {
      ...slot,
      skuId: assigned.sku.skuId,
      onHandQty: assigned.fromSlot.onHandQty,
      availableQty: assigned.fromSlot.onHandQty,
      reservedQty: 0,
      currentWeightKg: assigned.fromSlot.currentWeightKg,
      currentVolumeMm3: assigned.fromSlot.currentVolumeMm3,
      status,
      lastAccessSimSeconds: assigned.fromSlot.lastAccessSimSeconds,
    }
  })

  const afterGoldenZoneHitRate = computeWeightedGoldenZoneHitRate(
    updatedSlots,
    skuCatalog,
    skuVelocityMap,
  )
  const afterEstimatedSeconds = estimateWorkloadSeconds(
    updatedSlots,
    topology,
    skuCatalog,
    skuVelocityMap,
    historicalPicks,
    horizontalSpeedMps,
  )

  const estimatedTimeReductionSeconds = beforeEstimatedSeconds - afterEstimatedSeconds
  const estimatedTimeReductionRatio =
    beforeEstimatedSeconds > 0 ? estimatedTimeReductionSeconds / beforeEstimatedSeconds : 0

  return {
    hubId,
    moves,
    moveCount: moves.length,
    pinnedSlotCount: pinnedIds.size,
    beforeGoldenZoneHitRate,
    afterGoldenZoneHitRate,
    beforeEstimatedSeconds,
    afterEstimatedSeconds,
    estimatedTimeReductionSeconds,
    estimatedTimeReductionRatio,
    updatedSlots,
  }
}
