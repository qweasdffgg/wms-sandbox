/**
 * Multi-warehouse discrete-event WMS simulator and fair OR benchmark harness.
 *
 * STRICT DECOUPLING & DETERMINISM RULE:
 * 100% pure TypeScript — zero imports of three, echarts, vue, DOM APIs,
 * Math.random(), Date.now(), or performance.now().
 */

import {
  DEFAULT_HORIZONTAL_SPEED_MPS,
  DEFAULT_SIM_SEED,
  DEFAULT_SPLIT_ORDER_PENALTY_SECONDS,
  GOLDEN_ZONE_LEVEL,
  LEVEL_SPECS,
  OUTBOUND_ORDERS_SCHEMA_VERSION,
  WMS_SNAPSHOT_SCHEMA_VERSION,
  computePickActionSeconds,
} from './constants'
import { planPickingRoute } from './picking'
import { SeededPrng, hashSeed } from './prng'
import {
  computeMaxFitQuantity,
  computePackingManhattanDistanceMm,
  computeSkuUnitVolumeMm3,
  computeSlotStatus,
  normalizeSlottingStrategy,
  reSlotWarehouse,
  roundWeightKg,
  selectPutawaySlot,
} from './slotting'
import { buildWarehouseTopology, generateWarehouseSlots } from './topology'
import type {
  AbcClass,
  CorridorLane,
  DemandNode,
  HubConfig,
  HubKpi,
  InboundShipment,
  InventoryConservationReport,
  InventoryRecord,
  Order,
  OrderLine,
  OutboundOrderItemV1,
  OutboundOrderRecordV1,
  OutboundOrdersV1,
  PickingAlgorithm,
  PickingAlgorithmComparison,
  PickingBenchmarkReport,
  ReSlotPlanResult,
  RegionPack,
  RouteResult,
  Seconds,
  SimulationKpi,
  SimulationPolicy,
  SimulationStepResult,
  SkuConservationEntry,
  SkuDefinition,
  SlotAllocation,
  SlotId,
  SlotState,
  SlottingBenchmarkReport,
  SlottingStrategy,
  SlottingStrategyEvaluation,
  SlottingStrategyInput,
  StressPresetAlias,
  StressPresetDefinition,
  StressPresetId,
  TransferShipment,
  WarehouseTopology,
  Wave,
  WaveStop,
  WmsSnapshotV1,
} from './types'

const DETERMINISTIC_BASE_EPOCH_MS = Date.UTC(2026, 3, 1, 0, 0, 0)
const PACKING_DWELL_SECONDS: Seconds = 45
const SUPPLIER_PO_LEAD_SECONDS: Seconds = 420
const AUTO_WAVE_MIN_ORDERS = 3
const AUTO_WAVE_MAX_WAIT_SECONDS: Seconds = 90
const AUTO_WAVE_MAX_ORDERS = 8
const MAX_KPI_HISTORY_LENGTH = 240

const ALL_PICKING_ALGORITHMS: readonly PickingAlgorithm[] = [
  's-shape',
  'return',
  'largest-gap',
  'dp-optimal',
]

export interface SimulatorInitOptions {
  readonly regionPack: RegionPack
  readonly seed?: number | string
  readonly stressPreset?: StressPresetAlias
  readonly slottingStrategy?: SlottingStrategyInput
  readonly pickingAlgorithm?: PickingAlgorithm
  readonly enableSplitSourcing?: boolean
}

interface InternalInbound extends InboundShipment {
  remainingToStoreQty: number
}

interface InternalOrder extends Order {
  packingReadyAtSimSeconds: Seconds | null
  readonly packedByHubSku: { readonly hubId: string; readonly skuId: string; readonly quantity: number }[]
}

interface MutableHubRuntime {
  readonly config: HubConfig
  readonly topology: WarehouseTopology
  slots: SlotState[]
  readonly slotIndexById: Map<SlotId, number>
  readonly packingQtyBySku: Map<string, number>
  readonly velocityBySku: Map<string, number>
  wavesCompleted: number
  totalPickLinesAllocated: number
  totalPickLinesCompleted: number
  totalHorizontalDistanceMm: number
  totalVerticalTimeSeconds: Seconds
  totalPickActionSeconds: Seconds
  totalWaveTimeSeconds: Seconds
}

function normalizePreset(input: StressPresetAlias | undefined): StressPresetId {
  if (input === undefined || input === 'normal') {
    return 'normal-workday'
  }
  if (input === 'industrial-surge') {
    return 'industrial-heavy'
  }
  return input
}

function defaultPresetDefinition(id: StressPresetId): StressPresetDefinition {
  if (id === 'promo-drift') {
    return {
      id: 'promo-drift',
      alias: 'promo-drift',
      name: 'Promo Drift',
      description: 'Demand drift surge',
      orderRateMultiplier: 1.75,
      profileMultipliers: {
        'cbd-tight-sla': 1.15,
        'residential-fragmented': 2.35,
        'industrial-heavy-pallet': 0.85,
      },
      driftedSkuIds: ['SKU-C01', 'SKU-C02', 'SKU-C03', 'SKU-C04'],
      driftedSkuWeightMultiplier: 8.5,
      heavyQtyMultiplier: 1.0,
    }
  }
  if (id === 'industrial-heavy') {
    return {
      id: 'industrial-heavy',
      alias: 'industrial-surge',
      name: 'Industrial Heavy',
      description: 'Heavy pallet surge',
      orderRateMultiplier: 1.4,
      profileMultipliers: {
        'cbd-tight-sla': 0.9,
        'residential-fragmented': 0.85,
        'industrial-heavy-pallet': 3.2,
      },
      driftedSkuIds: [],
      driftedSkuWeightMultiplier: 1.0,
      heavyQtyMultiplier: 1.5,
    }
  }
  return {
    id: 'normal-workday',
    alias: 'normal',
    name: 'Normal Workday',
    description: 'Balanced baseline',
    orderRateMultiplier: 1.0,
    profileMultipliers: {
      'cbd-tight-sla': 1.0,
      'residential-fragmented': 1.0,
      'industrial-heavy-pallet': 1.0,
    },
    driftedSkuIds: [],
    driftedSkuWeightMultiplier: 1.0,
    heavyQtyMultiplier: 1.0,
  }
}

function formatDeterministicIso(simTimeSeconds: Seconds): string {
  return new Date(DETERMINISTIC_BASE_EPOCH_MS + Math.trunc(simTimeSeconds) * 1000).toISOString()
}

function pctDelta(value: number, baseline: number): number {
  if (baseline <= 0) {
    return 0
  }
  return Math.round(((value - baseline) / baseline) * 10000) / 100
}

export class WmsSimulator {
  private readonly regionPack: RegionPack
  private readonly numericSeed: number
  private readonly prng: SeededPrng
  private readonly skuById = new Map<string, SkuDefinition>()
  private readonly hubOrder: readonly string[]
  private readonly hubs = new Map<string, MutableHubRuntime>()
  private readonly laneMap = new Map<string, CorridorLane>()
  private readonly presetMap = new Map<StressPresetId, StressPresetDefinition>()
  private readonly demandAccumulator = new Map<string, number>()

  // Inventory conservation master ledger per SKU
  private readonly initialStockBySku = new Map<string, number>()
  private readonly cumulativeExternalReceivedBySku = new Map<string, number>()
  private readonly cumulativeOutboundShippedBySku = new Map<string, number>()

  private policy: SimulationPolicy
  private simTimeSeconds: Seconds = 0
  private nextOrderSeq = 1
  private nextWaveSeq = 1
  private nextTransferSeq = 1
  private nextInboundSeq = 1

  private readonly orders: InternalOrder[] = []
  private readonly waves: Wave[] = []
  private readonly transfers: TransferShipment[] = []
  private readonly inbounds: InternalInbound[] = []
  private readonly kpiHistory: SimulationKpi[] = []

  public constructor(options: SimulatorInitOptions) {
    this.regionPack = options.regionPack
    const rawSeed = options.seed ?? options.regionPack.defaultSeed ?? DEFAULT_SIM_SEED
    this.numericSeed = hashSeed(rawSeed)
    this.prng = new SeededPrng(this.numericSeed)

    this.policy = {
      stressPreset: normalizePreset(options.stressPreset),
      slottingStrategy: normalizeSlottingStrategy(options.slottingStrategy ?? 'abc-golden-zone'),
      pickingAlgorithm: options.pickingAlgorithm ?? 'dp-optimal',
      enableSplitSourcing: options.enableSplitSourcing ?? true,
    }

    for (const sku of this.regionPack.skuCatalog) {
      this.skuById.set(sku.skuId, sku)
      this.initialStockBySku.set(sku.skuId, 0)
      this.cumulativeExternalReceivedBySku.set(sku.skuId, 0)
      this.cumulativeOutboundShippedBySku.set(sku.skuId, 0)
    }

    for (const lane of this.regionPack.lanes) {
      this.laneMap.set(`${lane.fromHubId}->${lane.toHubId}`, lane)
    }

    const presets: readonly StressPresetDefinition[] = this.regionPack.stressPresets ?? [
      defaultPresetDefinition('normal-workday'),
      defaultPresetDefinition('promo-drift'),
      defaultPresetDefinition('industrial-heavy'),
    ]
    for (const preset of presets) {
      this.presetMap.set(preset.id, preset)
    }

    for (const node of this.regionPack.demandNodes) {
      this.demandAccumulator.set(node.nodeId, 0)
    }

    this.hubOrder = this.regionPack.hubs.map((h) => h.hubId)
    for (const hubConfig of this.regionPack.hubs) {
      const topology = buildWarehouseTopology(hubConfig.hubId, hubConfig.rackSpec)
      const slots = generateWarehouseSlots(hubConfig.hubId, topology)
      const slotIndexById = new Map<SlotId, number>()
      for (let i = 0; i < slots.length; i += 1) {
        slotIndexById.set((slots[i] as SlotState).slotId, i)
      }

      const packingQtyBySku = new Map<string, number>()
      const velocityBySku = new Map<string, number>()
      for (const sku of this.regionPack.skuCatalog) {
        packingQtyBySku.set(sku.skuId, 0)
        velocityBySku.set(sku.skuId, 0)
      }

      this.hubs.set(hubConfig.hubId, {
        config: hubConfig,
        topology,
        slots,
        slotIndexById,
        packingQtyBySku,
        velocityBySku,
        wavesCompleted: 0,
        totalPickLinesAllocated: 0,
        totalPickLinesCompleted: 0,
        totalHorizontalDistanceMm: 0,
        totalVerticalTimeSeconds: 0,
        totalPickActionSeconds: 0,
        totalWaveTimeSeconds: 0,
      })
    }

    this.populateInitialNetworkStock()
    this.kpiHistory.push(this.getKpi())
  }

  // -------------------------------------------------------------------------
  // Public Control & Inspection API
  // -------------------------------------------------------------------------

  public getRegionPack(): RegionPack {
    return this.regionPack
  }

  public getSimTimeSeconds(): Seconds {
    return this.simTimeSeconds
  }

  public getPolicy(): SimulationPolicy {
    return { ...this.policy }
  }

  public setPolicy(
    patch: Partial<{
      stressPreset: StressPresetAlias
      slottingStrategy: SlottingStrategyInput
      pickingAlgorithm: PickingAlgorithm
      enableSplitSourcing: boolean
    }>,
  ): void {
    this.policy = {
      stressPreset:
        patch.stressPreset !== undefined
          ? normalizePreset(patch.stressPreset)
          : this.policy.stressPreset,
      slottingStrategy:
        patch.slottingStrategy !== undefined
          ? normalizeSlottingStrategy(patch.slottingStrategy)
          : this.policy.slottingStrategy,
      pickingAlgorithm: patch.pickingAlgorithm ?? this.policy.pickingAlgorithm,
      enableSplitSourcing: patch.enableSplitSourcing ?? this.policy.enableSplitSourcing,
    }
  }

  public getTopology(hubId: string): WarehouseTopology {
    return this.requireHub(hubId).topology
  }

  public getSlots(hubId?: string): readonly SlotState[] {
    if (hubId !== undefined) {
      return this.requireHub(hubId).slots.slice()
    }
    const all: SlotState[] = []
    for (const id of this.hubOrder) {
      all.push(...(this.hubs.get(id) as MutableHubRuntime).slots)
    }
    return all
  }

  public getOrders(): readonly Order[] {
    return this.orders.map((o) => this.stripInternalOrder(o))
  }

  public getWaves(hubId?: string): readonly Wave[] {
    if (hubId === undefined) {
      return this.waves.slice()
    }
    return this.waves.filter((w) => w.hubId === hubId)
  }

  public getTransfers(): readonly TransferShipment[] {
    return this.transfers.slice()
  }

  // -------------------------------------------------------------------------
  // Main Discrete-Event Clock Step
  // -------------------------------------------------------------------------

  public step(deltaSeconds: Seconds): SimulationStepResult {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) {
      throw new RangeError(`step(deltaSeconds) requires positive finite seconds, got ${deltaSeconds}`)
    }

    this.simTimeSeconds += deltaSeconds

    // 1. Arrive in-transit transfers & external POs into destination staging buffers
    this.processArrivingTransfers()

    // 2. Put away staged inbound goods into feasible slots (strict cap enforcement)
    this.processStagingPutaway()

    // 3. Progress active pick waves and complete picking -> packing -> shipping
    const wavesCompletedThisStep = this.processActiveWaves()
    const ordersShippedThisStep = this.processPackingToShipped()

    // 4. Generate new outbound demand orders per active stress preset
    const ordersCreatedThisStep = this.generateDemandOrders(deltaSeconds)

    // 5. Intelligent sourcing & atomic reservation (retries backordered + newly created orders)
    this.processOrderSourcingAndAllocation()

    // 6. Auto-wave batching for allocated orders per hub
    this.processAutoWaveCreation()

    // 7. ROP low-watermark replenishment & inter-hub CDC -> RDC/FDC transfers
    const transfersTriggeredThisStep = this.processRopReplenishment()

    const kpi = this.getKpi()
    this.kpiHistory.push(kpi)
    if (this.kpiHistory.length > MAX_KPI_HISTORY_LENGTH) {
      this.kpiHistory.shift()
    }

    return {
      simTimeSeconds: this.simTimeSeconds,
      ordersCreatedThisStep,
      ordersShippedThisStep,
      wavesCompletedThisStep,
      transfersTriggeredThisStep,
      kpi,
    }
  }

  // -------------------------------------------------------------------------
  // Manual Wave Creation, Re-Slotting & Fair Algorithm Benchmarks
  // -------------------------------------------------------------------------

  public createWave(hubId: string, maxOrders: number = AUTO_WAVE_MAX_ORDERS): Wave | null {
    const hub = this.requireHub(hubId)
    const eligibleOrders: InternalOrder[] = []

    for (const order of this.orders) {
      if (order.status !== 'ALLOCATED') {
        continue
      }
      const hasHubAlloc = order.lines.some((line) =>
        line.allocations.some((alloc) => alloc.hubId === hubId && alloc.quantity > 0),
      )
      if (!hasHubAlloc) {
        continue
      }
      // Skip if this hub already has a wave covering this order
      const alreadyWavedInHub = this.waves.some(
        (w) => w.hubId === hubId && w.orderIds.includes(order.orderId),
      )
      if (alreadyWavedInHub) {
        continue
      }
      eligibleOrders.push(order)
      if (eligibleOrders.length >= maxOrders) {
        break
      }
    }

    if (eligibleOrders.length === 0) {
      return null
    }

    const stops: WaveStop[] = []
    let totalWeightKg = 0
    let totalUnits = 0
    const orderIds: string[] = []

    for (const order of eligibleOrders) {
      orderIds.push(order.orderId)
      for (const line of order.lines) {
        const sku = this.skuById.get(line.skuId)
        if (!sku) {
          continue
        }
        for (const alloc of line.allocations) {
          if (alloc.hubId !== hubId || alloc.quantity <= 0) {
            continue
          }
          const slot = this.getSlotById(hub, alloc.slotId)
          const level = slot.address.level
          const stopWeightKg = roundWeightKg(alloc.quantity * sku.unitWeightKg)
          stops.push({
            stopIndex: stops.length,
            slotId: slot.slotId,
            address: slot.address,
            orderId: order.orderId,
            lineId: line.lineId,
            skuId: line.skuId,
            quantity: alloc.quantity,
            weightKg: stopWeightKg,
            level,
            verticalSeconds: LEVEL_SPECS[level].verticalAccessSeconds,
            pickActionSeconds: computePickActionSeconds(alloc.quantity),
          })
          totalWeightKg = roundWeightKg(totalWeightKg + stopWeightKg)
          totalUnits += alloc.quantity
        }
      }
    }

    if (stops.length === 0) {
      return null
    }

    const waveId = `W-${hubId}-${String(this.nextWaveSeq).padStart(5, '0')}`
    this.nextWaveSeq += 1

    const routeResult = planPickingRoute({
      hubId,
      waveId,
      topology: hub.topology,
      stops,
      algorithm: this.policy.pickingAlgorithm,
      horizontalSpeedMps: DEFAULT_HORIZONTAL_SPEED_MPS,
    })

    const wave: Wave = {
      waveId,
      hubId,
      status: 'IN_PROGRESS',
      createdAtSimSeconds: this.simTimeSeconds,
      startedAtSimSeconds: this.simTimeSeconds,
      completedAtSimSeconds: null,
      orderIds,
      stops,
      pickingAlgorithm: this.policy.pickingAlgorithm,
      routeResult,
      totalWeightKg,
      totalUnits,
    }
    this.waves.push(wave)

    // Update order statuses to PICKING once all fulfilling hubs have created their waves
    for (const order of eligibleOrders) {
      const idx = this.orders.indexOf(order)
      if (idx >= 0) {
        const allHubsWaved = order.fulfillingHubIds.every((fHub) =>
          this.waves.some((w) => w.hubId === fHub && w.orderIds.includes(order.orderId)),
        )
        const nextStatus = allHubsWaved ? 'PICKING' : 'WAVED'
        this.orders[idx] = { ...order, status: nextStatus }
      }
    }

    return wave
  }

  public triggerReslot(hubId: string): ReSlotPlanResult {
    const hub = this.requireHub(hubId)
    const velocityObj: Record<string, number> = {}
    for (const [skuId, vel] of hub.velocityBySku) {
      velocityObj[skuId] = vel
    }

    const plan = reSlotWarehouse({
      hubId,
      topology: hub.topology,
      slots: hub.slots,
      skuCatalog: this.skuById,
      skuVelocityMap: velocityObj,
      horizontalSpeedMps: DEFAULT_HORIZONTAL_SPEED_MPS,
    })

    hub.slots = plan.updatedSlots.slice()
    hub.slotIndexById.clear()
    for (let i = 0; i < hub.slots.length; i += 1) {
      hub.slotIndexById.set((hub.slots[i] as SlotState).slotId, i)
    }

    return plan
  }

  public runPickingBenchmark(hubId: string, waveId?: string): PickingBenchmarkReport {
    const hub = this.requireHub(hubId)
    let targetWave: Wave | undefined

    if (waveId !== undefined) {
      targetWave = this.waves.find((w) => w.hubId === hubId && w.waveId === waveId)
    } else {
      // Pick the richest recent wave in this hub (preferring >= 6 stops for meaningful comparison)
      const hubWaves = this.waves.filter((w) => w.hubId === hubId && w.stops.length > 0)
      for (let i = hubWaves.length - 1; i >= 0; i -= 1) {
        const candidate = hubWaves[i] as Wave
        if (candidate.stops.length >= 6) {
          targetWave = candidate
          break
        }
      }
      if (!targetWave && hubWaves.length > 0) {
        targetWave = hubWaves[hubWaves.length - 1]
      }
    }

    const benchmarkWaveId = targetWave ? targetWave.waveId : `BENCH-${hubId}`
    const stops: readonly WaveStop[] = targetWave
      ? targetWave.stops
      : this.buildSyntheticBenchmarkStops(hub, 16)

    const routesByAlgo = new Map<PickingAlgorithm, RouteResult>()
    for (const algo of ALL_PICKING_ALGORITHMS) {
      const route = planPickingRoute({
        hubId,
        waveId: benchmarkWaveId,
        topology: hub.topology,
        stops,
        algorithm: algo,
        horizontalSpeedMps: DEFAULT_HORIZONTAL_SPEED_MPS,
      })
      routesByAlgo.set(algo, route)
    }

    const sShape = routesByAlgo.get('s-shape') as RouteResult
    const ret = routesByAlgo.get('return') as RouteResult

    const makeComparison = (algo: PickingAlgorithm): PickingAlgorithmComparison => {
      const route = routesByAlgo.get(algo) as RouteResult
      return {
        algorithm: algo,
        route,
        distanceDeltaVsSShapePct: pctDelta(route.horizontalDistanceMm, sShape.horizontalDistanceMm),
        timeDeltaVsSShapePct: pctDelta(route.totalSeconds, sShape.totalSeconds),
        distanceDeltaVsReturnPct: pctDelta(route.horizontalDistanceMm, ret.horizontalDistanceMm),
        timeDeltaVsReturnPct: pctDelta(route.totalSeconds, ret.totalSeconds),
      }
    }

    const kpi = this.getKpi()
    const totalUnits = stops.reduce((acc, s) => acc + s.quantity, 0)

    return {
      hubId,
      waveId: benchmarkWaveId,
      stopCount: stops.length,
      totalUnits,
      results: {
        's-shape': makeComparison('s-shape'),
        return: makeComparison('return'),
        'largest-gap': makeComparison('largest-gap'),
        'dp-optimal': makeComparison('dp-optimal'),
      },
      coverage: {
        fulfillmentRate: kpi.fulfillmentRate,
        backorderCount: kpi.backorderCount,
        slaBreachCount: kpi.slaBreachCount,
      },
    }
  }

  public runSlottingBenchmark(hubId: string): SlottingBenchmarkReport {
    const hub = this.requireHub(hubId)
    const kpi = this.getKpi()
    const coverage = {
      fulfillmentRate: kpi.fulfillmentRate,
      backorderCount: kpi.backorderCount,
      slaBreachCount: kpi.slaBreachCount,
    }

    // Collect occupied pallets & velocity profile from the current hub
    const inventoryPayloads: { sku: SkuDefinition; qty: number }[] = []
    for (const slot of hub.slots) {
      if (slot.skuId !== null && slot.onHandQty > 0) {
        const sku = this.skuById.get(slot.skuId)
        if (sku) {
          inventoryPayloads.push({ sku, qty: slot.onHandQty })
        }
      }
    }

    const velocityObj: Record<string, number> = {}
    for (const [skuId, vel] of hub.velocityBySku) {
      velocityObj[skuId] = vel
    }

    // Deterministic sample pick lines (24 lines weighted by velocity or ABC class)
    const benchPrng = new SeededPrng(this.numericSeed ^ 0x51a7f00d)
    const weightedSkus = this.regionPack.skuCatalog.map((sku) => {
      const vel = hub.velocityBySku.get(sku.skuId) ?? 0
      const base = sku.abcClass === 'A' ? 8 : sku.abcClass === 'B' ? 3 : 1
      return { item: sku, weight: vel > 0 ? vel + base * 0.5 : base }
    })

    const sampleLines: { sku: SkuDefinition; qty: number }[] = []
    for (let i = 0; i < 24; i += 1) {
      const sku = benchPrng.weightedPick(weightedSkus)
      const qty = sku.isHeavyPallet ? 1 : benchPrng.nextInt(1, 3)
      sampleLines.push({ sku, qty })
    }

    const evaluateLayout = (
      strategy: SlottingStrategy,
      layoutSlots: readonly SlotState[],
      moveCount: number,
    ): SlottingStrategyEvaluation => {
      const slotsBySku = new Map<string, SlotState[]>()
      for (const slot of layoutSlots) {
        if (slot.skuId !== null && slot.onHandQty > 0) {
          const list = slotsBySku.get(slot.skuId)
          if (list) {
            list.push(slot)
          } else {
            slotsBySku.set(slot.skuId, [slot])
          }
        }
      }

      const stops: WaveStop[] = []
      let goldenHits = 0
      let nonHeavyLines = 0

      for (let i = 0; i < sampleLines.length; i += 1) {
        const line = sampleLines[i] as { sku: SkuDefinition; qty: number }
        const candidates = slotsBySku.get(line.sku.skuId)
        if (!candidates || candidates.length === 0) {
          continue
        }
        const chosen = candidates[i % candidates.length] as SlotState
        const level = chosen.address.level
        if (!line.sku.isHeavyPallet) {
          nonHeavyLines += 1
          if (level === GOLDEN_ZONE_LEVEL) {
            goldenHits += 1
          }
        }
        stops.push({
          stopIndex: stops.length,
          slotId: chosen.slotId,
          address: chosen.address,
          orderId: `SB-ORD-${Math.floor(i / 3) + 1}`,
          lineId: `SB-LINE-${i + 1}`,
          skuId: line.sku.skuId,
          quantity: line.qty,
          weightKg: roundWeightKg(line.qty * line.sku.unitWeightKg),
          level,
          verticalSeconds: LEVEL_SPECS[level].verticalAccessSeconds,
          pickActionSeconds: computePickActionSeconds(line.qty),
        })
      }

      const route = planPickingRoute({
        hubId,
        waveId: `SLOT-BENCH-${strategy}`,
        topology: hub.topology,
        stops,
        algorithm: this.policy.pickingAlgorithm,
        horizontalSpeedMps: DEFAULT_HORIZONTAL_SPEED_MPS,
      })

      const avgHoriz =
        stops.length > 0 ? Math.round(route.horizontalDistanceMm / stops.length) : 0
      const avgVert = stops.length > 0 ? route.verticalTimeSeconds / stops.length : 0

      return {
        strategy,
        goldenZoneHitRate: nonHeavyLines > 0 ? goldenHits / nonHeavyLines : 0,
        avgHorizontalDistanceMm: avgHoriz,
        avgVerticalSeconds: avgVert,
        totalEstimatedSeconds: route.totalSeconds,
        estimatedUph: route.estimatedUph,
        moveCount,
        coverage,
      }
    }

    const buildLayoutForStrategy = (strategy: SlottingStrategy): SlotState[] => {
      const freshSlots = generateWarehouseSlots(hubId, hub.topology)
      const layoutPrng = new SeededPrng(this.numericSeed ^ 0x1234abcd)
      for (const payload of inventoryPayloads) {
        const target = selectPutawaySlot({
          slots: freshSlots,
          sku: payload.sku,
          quantity: payload.qty,
          topology: hub.topology,
          strategy,
          prng: layoutPrng,
          skuVelocityMap: velocityObj,
          preferEmpty: true,
        })
        if (target) {
          const idx = freshSlots.findIndex((s) => s.slotId === target.slotId)
          if (idx >= 0) {
            freshSlots[idx] = this.addStockToSlot(freshSlots[idx] as SlotState, payload.sku, payload.qty)
          }
        }
      }
      return freshSlots
    }

    const randomSlots = buildLayoutForStrategy('random-empty')
    const nearestSlots = buildLayoutForStrategy('nearest-empty')
    const abcSlots = buildLayoutForStrategy('abc-golden-zone')
    const reslotPlan = reSlotWarehouse({
      hubId,
      topology: hub.topology,
      slots: hub.slots,
      skuCatalog: this.skuById,
      skuVelocityMap: velocityObj,
      horizontalSpeedMps: DEFAULT_HORIZONTAL_SPEED_MPS,
    })

    return {
      hubId,
      evaluatedOrderCount: Math.ceil(sampleLines.length / 3),
      evaluatedLineCount: sampleLines.length,
      evaluations: {
        'random-empty': evaluateLayout('random-empty', randomSlots, 0),
        'nearest-empty': evaluateLayout('nearest-empty', nearestSlots, 0),
        'abc-golden-zone': evaluateLayout('abc-golden-zone', abcSlots, 0),
        reslotting: evaluateLayout('reslotting', reslotPlan.updatedSlots, reslotPlan.moveCount),
      },
    }
  }

  // -------------------------------------------------------------------------
  // KPI, Conservation Audit & Zero-Coupling Exports
  // -------------------------------------------------------------------------

  public getKpi(): SimulationKpi {
    const perHub: Record<string, HubKpi> = {}
    let networkTotalSlots = 0
    let networkOccupiedSlots = 0
    let networkGoldenHits = 0
    let networkGoldenEligible = 0
    let totalPickLinesAllocated = 0
    let totalPickLinesCompleted = 0
    let totalHorizontalDistanceMm = 0
    let totalVerticalTimeSeconds = 0
    let totalPickActionSeconds = 0
    let totalWaveTimeSeconds = 0

    for (const hubId of this.hubOrder) {
      const hub = this.hubs.get(hubId) as MutableHubRuntime
      let occupiedSlots = 0
      let totalOnHandUnits = 0
      let totalReservedUnits = 0
      let hubGoldenHits = 0
      let hubGoldenEligible = 0

      for (const slot of hub.slots) {
        if (slot.onHandQty > 0 && slot.skuId !== null) {
          occupiedSlots += 1
          totalOnHandUnits += slot.onHandQty
          totalReservedUnits += slot.reservedQty
          const sku = this.skuById.get(slot.skuId)
          if (sku && !sku.isHeavyPallet && sku.abcClass === 'A') {
            hubGoldenEligible += 1
            if (slot.address.level === GOLDEN_ZONE_LEVEL) {
              hubGoldenHits += 1
            }
          }
        }
      }

      networkTotalSlots += hub.slots.length
      networkOccupiedSlots += occupiedSlots
      networkGoldenHits += hubGoldenHits
      networkGoldenEligible += hubGoldenEligible
      totalPickLinesAllocated += hub.totalPickLinesAllocated
      totalPickLinesCompleted += hub.totalPickLinesCompleted
      totalHorizontalDistanceMm += hub.totalHorizontalDistanceMm
      totalVerticalTimeSeconds += hub.totalVerticalTimeSeconds
      totalPickActionSeconds += hub.totalPickActionSeconds
      totalWaveTimeSeconds += hub.totalWaveTimeSeconds

      perHub[hubId] = {
        hubId,
        totalSlots: hub.slots.length,
        occupiedSlots,
        slotUtilizationRatio: hub.slots.length > 0 ? occupiedSlots / hub.slots.length : 0,
        totalOnHandUnits,
        totalReservedUnits,
        goldenZoneHitRate: hubGoldenEligible > 0 ? hubGoldenHits / hubGoldenEligible : 0,
        wavesCompleted: hub.wavesCompleted,
        totalPickLinesAllocated: hub.totalPickLinesAllocated,
        totalPickLinesCompleted: hub.totalPickLinesCompleted,
        totalHorizontalDistanceMm: hub.totalHorizontalDistanceMm,
        totalVerticalTimeSeconds: hub.totalVerticalTimeSeconds,
        totalPickActionSeconds: hub.totalPickActionSeconds,
        totalWaveTimeSeconds: hub.totalWaveTimeSeconds,
      }
    }

    let totalOrdersShipped = 0
    let backorderCount = 0
    let slaBreachCount = 0
    let splitOrderCount = 0
    let activeBackorderUnits = 0

    for (const order of this.orders) {
      if (order.isSplitOrder) {
        splitOrderCount += 1
      }
      if (order.status === 'SHIPPED') {
        totalOrdersShipped += 1
        if (
          order.completedAtSimSeconds !== null &&
          order.completedAtSimSeconds > order.slaDeadlineSimSeconds
        ) {
          slaBreachCount += 1
        }
      } else if (order.status !== 'CANCELLED') {
        if (order.status === 'BACKORDERED') {
          backorderCount += 1
          for (const line of order.lines) {
            activeBackorderUnits += Math.max(0, line.requestedQty - line.allocatedQty)
          }
        }
        if (this.simTimeSeconds > order.slaDeadlineSimSeconds) {
          slaBreachCount += 1
        }
      }
    }

    const totalOrdersCreated = this.orders.length
    const fulfillmentRate =
      totalOrdersCreated > 0 ? (totalOrdersCreated - backorderCount) / totalOrdersCreated : 1

    const inTransitTransferCount = this.transfers.filter(
      (t) => t.status === 'IN_TRANSIT',
    ).length

    const avgSecondsPerPickLine =
      totalPickLinesCompleted > 0 ? totalWaveTimeSeconds / totalPickLinesCompleted : 0
    const avgMetersPerOrder =
      totalOrdersShipped > 0 ? totalHorizontalDistanceMm / 1000 / totalOrdersShipped : 0

    return {
      simTimeSeconds: this.simTimeSeconds,
      totalOrdersCreated,
      totalOrdersShipped,
      backorderCount,
      slaBreachCount,
      splitOrderCount,
      fulfillmentRate,
      totalPickLinesAllocated,
      totalPickLinesCompleted,
      totalHorizontalDistanceMm,
      totalVerticalTimeSeconds,
      totalPickActionSeconds,
      totalWaveTimeSeconds,
      avgSecondsPerPickLine,
      avgMetersPerOrder,
      networkSlotUtilizationRatio:
        networkTotalSlots > 0 ? networkOccupiedSlots / networkTotalSlots : 0,
      goldenZoneHitRate:
        networkGoldenEligible > 0 ? networkGoldenHits / networkGoldenEligible : 0,
      inTransitTransferCount,
      activeBackorderUnits,
      perHub,
    }
  }

  public getInventoryConservationReport(): InventoryConservationReport {
    const entries: SkuConservationEntry[] = []
    let isConserved = true
    let hasNegativeValues = false

    for (const sku of this.regionPack.skuCatalog) {
      const skuId = sku.skuId
      const initialStock = this.initialStockBySku.get(skuId) ?? 0
      const cumulativeExternalReceived = this.cumulativeExternalReceivedBySku.get(skuId) ?? 0
      const cumulativeOutboundShipped = this.cumulativeOutboundShippedBySku.get(skuId) ?? 0
      const lhsExpectedTotal =
        initialStock + cumulativeExternalReceived - cumulativeOutboundShipped

      let totalAvailable = 0
      let totalReserved = 0
      let totalPacking = 0

      for (const hubId of this.hubOrder) {
        const hub = this.hubs.get(hubId) as MutableHubRuntime
        for (const slot of hub.slots) {
          if (slot.skuId === skuId) {
            if (slot.onHandQty < 0 || slot.availableQty < 0 || slot.reservedQty < 0) {
              hasNegativeValues = true
            }
            if (slot.onHandQty !== slot.availableQty + slot.reservedQty) {
              isConserved = false
            }
            totalAvailable += slot.availableQty
            totalReserved += slot.reservedQty
          }
        }
        const packingQty = hub.packingQtyBySku.get(skuId) ?? 0
        if (packingQty < 0) {
          hasNegativeValues = true
        }
        totalPacking += packingQty
      }

      let totalStaging = 0
      for (const inbound of this.inbounds) {
        if (inbound.skuId === skuId && inbound.status !== 'STORED') {
          if (inbound.remainingToStoreQty < 0) {
            hasNegativeValues = true
          }
          totalStaging += inbound.remainingToStoreQty
        }
      }

      let totalInterHubInTransit = 0
      for (const transfer of this.transfers) {
        if (
          transfer.skuId === skuId &&
          transfer.sourceType === 'INTER_HUB_TRANSFER' &&
          transfer.status === 'IN_TRANSIT'
        ) {
          if (transfer.quantity < 0) {
            hasNegativeValues = true
          }
          totalInterHubInTransit += transfer.quantity
        }
      }

      const rhsActualTotal =
        totalAvailable + totalReserved + totalStaging + totalPacking + totalInterHubInTransit
      const delta = rhsActualTotal - lhsExpectedTotal

      if (delta !== 0 || lhsExpectedTotal < 0 || rhsActualTotal < 0) {
        isConserved = false
      }

      entries.push({
        skuId,
        initialStock,
        cumulativeExternalReceived,
        cumulativeOutboundShipped,
        lhsExpectedTotal,
        totalAvailable,
        totalReserved,
        totalStaging,
        totalPacking,
        totalInterHubInTransit,
        rhsActualTotal,
        delta,
      })
    }

    if (hasNegativeValues) {
      isConserved = false
    }

    return {
      simTimeSeconds: this.simTimeSeconds,
      isConserved,
      hasNegativeValues,
      entries,
    }
  }

  public getInventoryRecords(): readonly InventoryRecord[] {
    const records: InventoryRecord[] = []

    for (const hubId of this.hubOrder) {
      const hub = this.hubs.get(hubId) as MutableHubRuntime
      const scale = this.getHubStockScale(hub.config)

      for (const sku of this.regionPack.skuCatalog) {
        let onHandQty = 0
        let availableQty = 0
        let reservedQty = 0
        for (const slot of hub.slots) {
          if (slot.skuId === sku.skuId) {
            onHandQty += slot.onHandQty
            availableQty += slot.availableQty
            reservedQty += slot.reservedQty
          }
        }

        let stagingQty = 0
        for (const inbound of this.inbounds) {
          if (
            inbound.hubId === hubId &&
            inbound.skuId === sku.skuId &&
            inbound.status !== 'STORED'
          ) {
            stagingQty += inbound.remainingToStoreQty
          }
        }

        const packingQty = hub.packingQtyBySku.get(sku.skuId) ?? 0

        let inTransitInboundQty = 0
        let inTransitOutboundQty = 0
        for (const t of this.transfers) {
          if (t.skuId !== sku.skuId || t.status !== 'IN_TRANSIT') {
            continue
          }
          if (t.toHubId === hubId) {
            inTransitInboundQty += t.quantity
          }
          if (t.fromHubId === hubId) {
            inTransitOutboundQty += t.quantity
          }
        }

        const velocity = hub.velocityBySku.get(sku.skuId) ?? 0
        const dynamicAbcClass: AbcClass =
          velocity >= 12 ? 'A' : velocity >= 4 ? 'B' : sku.abcClass

        records.push({
          hubId,
          skuId: sku.skuId,
          onHandQty,
          availableQty,
          reservedQty,
          stagingQty,
          packingQty,
          inTransitInboundQty,
          inTransitOutboundQty,
          ropQty: Math.max(2, Math.round(sku.ropQtyDefault * scale)),
          targetStockQty: Math.max(4, Math.round(sku.targetStockQtyDefault * scale)),
          rollingVelocity: velocity,
          dynamicAbcClass,
        })
      }
    }

    return records
  }

  public exportSnapshot(exportedAtIso?: string): WmsSnapshotV1 {
    const kpi = this.getKpi()
    const initialStockBySku: Record<string, number> = {}
    const cumulativeExternalReceivedBySku: Record<string, number> = {}
    const cumulativeOutboundShippedBySku: Record<string, number> = {}
    for (const sku of this.regionPack.skuCatalog) {
      initialStockBySku[sku.skuId] = this.initialStockBySku.get(sku.skuId) ?? 0
      cumulativeExternalReceivedBySku[sku.skuId] =
        this.cumulativeExternalReceivedBySku.get(sku.skuId) ?? 0
      cumulativeOutboundShippedBySku[sku.skuId] =
        this.cumulativeOutboundShippedBySku.get(sku.skuId) ?? 0
    }

    // Keep all active in-flight waves/inbounds/transfers plus a bounded rolling archive
    // so long-running snapshots & IndexedDB saves stay compact (~1MB instead of 20MB+)
    const activeWaves = this.waves.filter((w) => w.status !== 'COMPLETED')
    const recentCompletedWaves = this.waves
      .filter((w) => w.status === 'COMPLETED')
      .slice(-40)
    const snapshotWaves = [...recentCompletedWaves, ...activeWaves]

    const activeInbounds = this.inbounds.filter((ib) => ib.status !== 'STORED')
    const recentStoredInbounds = this.inbounds
      .filter((ib) => ib.status === 'STORED')
      .slice(-60)
    const snapshotInbounds = [...recentStoredInbounds, ...activeInbounds]

    const isArchivedTransfer = (status: string): boolean =>
      status === 'RECEIVED' || status === 'ARRIVED'
    const activeTransfers = this.transfers.filter((t) => !isArchivedTransfer(t.status))
    const recentArchivedTransfers = this.transfers
      .filter((t) => isArchivedTransfer(t.status))
      .slice(-60)
    const snapshotTransfers = [...recentArchivedTransfers, ...activeTransfers]

    return {
      schemaVersion: WMS_SNAPSHOT_SCHEMA_VERSION,
      exportedAtIso: exportedAtIso ?? formatDeterministicIso(this.simTimeSeconds),
      regionId: this.regionPack.regionId,
      seed: this.numericSeed,
      prngState: this.prng.getState(),
      simTimeSeconds: this.simTimeSeconds,
      stressPreset: this.policy.stressPreset,
      slottingStrategy: this.policy.slottingStrategy,
      pickingAlgorithm: this.policy.pickingAlgorithm,
      enableSplitSourcing: this.policy.enableSplitSourcing,
      slots: this.getSlots(),
      inventory: this.getInventoryRecords(),
      inboundShipments: snapshotInbounds.map((ib) => ({
        inboundId: ib.inboundId,
        hubId: ib.hubId,
        sourceType: ib.sourceType,
        transferId: ib.transferId,
        skuId: ib.skuId,
        quantity: ib.quantity,
        totalWeightKg: ib.totalWeightKg,
        status: ib.status,
        assignedSlotId: ib.assignedSlotId,
        arrivedAtSimSeconds: ib.arrivedAtSimSeconds,
        storedAtSimSeconds: ib.storedAtSimSeconds,
      })),
      orders: this.getOrders(),
      waves: snapshotWaves,
      transfers: snapshotTransfers,
      kpi,
      kpiHistory: this.kpiHistory.slice(-120),
      conservationLedger: {
        initialStockBySku,
        cumulativeExternalReceivedBySku,
        cumulativeOutboundShippedBySku,
      },
    }
  }

  /**
   * Restores full simulator state from a validated WmsSnapshotV1 payload
   * (used by IndexedDB auto-recovery and JSON snapshot import).
   */
  public restoreSnapshot(snapshot: WmsSnapshotV1): void {
    if (snapshot.schemaVersion !== WMS_SNAPSHOT_SCHEMA_VERSION) {
      throw new Error(`Unsupported snapshot schemaVersion "${String(snapshot.schemaVersion)}"`)
    }
    if (snapshot.regionId !== this.regionPack.regionId) {
      throw new Error(
        `Snapshot regionId "${snapshot.regionId}" does not match active region "${this.regionPack.regionId}"`,
      )
    }

    this.prng.setState(snapshot.prngState)
    this.simTimeSeconds = snapshot.simTimeSeconds
    this.policy = {
      stressPreset: snapshot.stressPreset,
      slottingStrategy: snapshot.slottingStrategy,
      pickingAlgorithm: snapshot.pickingAlgorithm,
      enableSplitSourcing: snapshot.enableSplitSourcing,
    }

    // Group and restore per-hub slots & runtime KPI counters
    const slotsByHub = new Map<string, SlotState[]>()
    for (const slot of snapshot.slots) {
      const bucket = slotsByHub.get(slot.hubId)
      if (bucket) {
        bucket.push({ ...slot })
      } else {
        slotsByHub.set(slot.hubId, [{ ...slot }])
      }
    }

    for (const hubId of this.hubOrder) {
      const hub = this.hubs.get(hubId) as MutableHubRuntime
      const restoredSlots = slotsByHub.get(hubId)
      if (restoredSlots && restoredSlots.length === hub.slots.length) {
        hub.slots = restoredSlots
        hub.slotIndexById.clear()
        for (let i = 0; i < hub.slots.length; i += 1) {
          hub.slotIndexById.set((hub.slots[i] as SlotState).slotId, i)
        }
      }

      hub.packingQtyBySku.clear()
      hub.velocityBySku.clear()
      for (const sku of this.regionPack.skuCatalog) {
        hub.packingQtyBySku.set(sku.skuId, 0)
        hub.velocityBySku.set(sku.skuId, 0)
      }

      const hKpi = snapshot.kpi.perHub[hubId]
      hub.wavesCompleted = hKpi?.wavesCompleted ?? 0
      hub.totalPickLinesAllocated = hKpi?.totalPickLinesAllocated ?? 0
      hub.totalPickLinesCompleted = hKpi?.totalPickLinesCompleted ?? 0
      hub.totalHorizontalDistanceMm = hKpi?.totalHorizontalDistanceMm ?? 0
      hub.totalVerticalTimeSeconds = hKpi?.totalVerticalTimeSeconds ?? 0
      hub.totalPickActionSeconds = hKpi?.totalPickActionSeconds ?? 0
      hub.totalWaveTimeSeconds = hKpi?.totalWaveTimeSeconds ?? 0
    }

    // Restore velocity & packing buffer counts from inventory records
    for (const rec of snapshot.inventory) {
      const hub = this.hubs.get(rec.hubId)
      if (hub) {
        hub.velocityBySku.set(rec.skuId, rec.rollingVelocity)
        hub.packingQtyBySku.set(rec.skuId, rec.packingQty)
      }
    }

    // Restore orders (rebuilding packedByHubSku for any in-flight PACKING orders)
    this.orders.length = 0
    for (const order of snapshot.orders) {
      const packedByHubSku: { hubId: string; skuId: string; quantity: number }[] = []
      if (order.status === 'PACKING') {
        for (const line of order.lines) {
          for (const alloc of line.allocations) {
            packedByHubSku.push({
              hubId: alloc.hubId,
              skuId: line.skuId,
              quantity: alloc.quantity,
            })
          }
        }
      } else if (order.status === 'PICKING' || order.status === 'WAVED') {
        for (const line of order.lines) {
          if (line.pickedQty > 0) {
            let rem = line.pickedQty
            for (const alloc of line.allocations) {
              const take = Math.min(rem, alloc.quantity)
              if (take > 0) {
                packedByHubSku.push({
                  hubId: alloc.hubId,
                  skuId: line.skuId,
                  quantity: take,
                })
                rem -= take
              }
            }
          }
        }
      }
      this.orders.push({
        ...order,
        packingReadyAtSimSeconds:
          order.status === 'PACKING' ? this.simTimeSeconds + PACKING_DWELL_SECONDS : null,
        packedByHubSku,
      })
    }

    this.waves.length = 0
    this.waves.push(...snapshot.waves)

    this.transfers.length = 0
    this.transfers.push(...snapshot.transfers)

    this.inbounds.length = 0
    for (const ib of snapshot.inboundShipments) {
      this.inbounds.push({
        ...ib,
        remainingToStoreQty: ib.status === 'STORED' ? 0 : ib.quantity,
      })
    }

    this.kpiHistory.length = 0
    this.kpiHistory.push(...snapshot.kpiHistory)

    const extractMaxSeq = (ids: readonly string[], fallbackCount: number): number => {
      let maxVal = fallbackCount
      for (const id of ids) {
        const match = /(\d+)$/.exec(id)
        if (match && match[1]) {
          const n = Number.parseInt(match[1], 10)
          if (Number.isFinite(n) && n > maxVal) {
            maxVal = n
          }
        }
      }
      return maxVal + 1
    }

    this.nextOrderSeq = extractMaxSeq(
      this.orders.map((o) => o.orderId),
      this.orders.length,
    )
    this.nextWaveSeq = extractMaxSeq(
      this.waves.map((w) => w.waveId),
      this.waves.length,
    )
    this.nextTransferSeq = extractMaxSeq(
      this.transfers.map((t) => t.transferId),
      this.transfers.length,
    )
    this.nextInboundSeq = extractMaxSeq(
      this.inbounds.map((ib) => ib.inboundId),
      this.inbounds.length,
    )

    for (const node of this.regionPack.demandNodes) {
      this.demandAccumulator.set(node.nodeId, 0)
    }

    // Restore conservation master ledger (or reconstruct cleanly for legacy snapshots)
    if (snapshot.conservationLedger) {
      for (const sku of this.regionPack.skuCatalog) {
        this.initialStockBySku.set(
          sku.skuId,
          snapshot.conservationLedger.initialStockBySku[sku.skuId] ?? 0,
        )
        this.cumulativeExternalReceivedBySku.set(
          sku.skuId,
          snapshot.conservationLedger.cumulativeExternalReceivedBySku[sku.skuId] ?? 0,
        )
        this.cumulativeOutboundShippedBySku.set(
          sku.skuId,
          snapshot.conservationLedger.cumulativeOutboundShippedBySku[sku.skuId] ?? 0,
        )
      }
    } else {
      const report = this.getInventoryConservationReport()
      for (const entry of report.entries) {
        this.initialStockBySku.set(entry.skuId, entry.rhsActualTotal)
        this.cumulativeExternalReceivedBySku.set(entry.skuId, 0)
        this.cumulativeOutboundShippedBySku.set(entry.skuId, 0)
      }
    }
  }

  public exportOutboundOrders(exportedAtIso?: string): OutboundOrdersV1 {
    const records: OutboundOrderRecordV1[] = this.orders.map((order) => {
      const items: OutboundOrderItemV1[] = order.lines.map((line) => {
        const sku = this.skuById.get(line.skuId) as SkuDefinition
        return {
          lineId: line.lineId,
          skuId: line.skuId,
          skuName: sku.name,
          quantity: line.requestedQty,
          lengthMm: sku.dimensionsMm.lengthMm,
          widthMm: sku.dimensionsMm.widthMm,
          heightMm: sku.dimensionsMm.heightMm,
          unitWeightKg: sku.unitWeightKg,
          totalWeightKg: roundWeightKg(line.requestedQty * sku.unitWeightKg),
        }
      })

      return {
        orderId: order.orderId,
        originHubId: order.fulfillingHubIds[0] ?? order.primaryHubId,
        status: order.status,
        profile: order.profile,
        createdAtSimSeconds: order.createdAtSimSeconds,
        slaDeadlineSimSeconds: order.slaDeadlineSimSeconds,
        destination: {
          nodeId: order.demandNodeId,
          name: order.destinationName,
          coordinates: order.destinationCoords,
        },
        items,
      }
    })

    return {
      schemaVersion: OUTBOUND_ORDERS_SCHEMA_VERSION,
      exportedAtIso: exportedAtIso ?? formatDeterministicIso(this.simTimeSeconds),
      regionId: this.regionPack.regionId,
      simTimeSeconds: this.simTimeSeconds,
      orders: records,
    }
  }

  // -------------------------------------------------------------------------
  // Private Helpers
  // -------------------------------------------------------------------------

  private requireHub(hubId: string): MutableHubRuntime {
    const hub = this.hubs.get(hubId)
    if (!hub) {
      throw new Error(`Unknown hubId "${hubId}" in region "${this.regionPack.regionId}"`)
    }
    return hub
  }

  private getSlotById(hub: MutableHubRuntime, slotId: SlotId): SlotState {
    const idx = hub.slotIndexById.get(slotId)
    if (idx === undefined) {
      throw new Error(`Slot "${slotId}" not found in hub "${hub.config.hubId}"`)
    }
    return hub.slots[idx] as SlotState
  }

  private setSlot(hub: MutableHubRuntime, updated: SlotState): void {
    const idx = hub.slotIndexById.get(updated.slotId)
    if (idx === undefined) {
      throw new Error(`Slot "${updated.slotId}" not found in hub "${hub.config.hubId}"`)
    }
    hub.slots[idx] = updated
  }

  private getHubStockScale(config: HubConfig): number {
    if (config.tier === 'CDC') {
      return config.rackSpec.aisleCount >= 8 ? 1.4 : 1.1
    }
    if (config.tier === 'RDC') {
      return 0.6
    }
    return 0.45
  }

  private addStockToSlot(slot: SlotState, sku: SkuDefinition, addedQty: number): SlotState {
    const nextOnHand = slot.onHandQty + addedQty
    const nextAvailable = slot.availableQty + addedQty
    const nextWeightKg = roundWeightKg(slot.currentWeightKg + addedQty * sku.unitWeightKg)
    const nextVolumeMm3 = slot.currentVolumeMm3 + addedQty * computeSkuUnitVolumeMm3(sku)
    const status = computeSlotStatus(
      nextOnHand,
      slot.reservedQty,
      sku,
      nextWeightKg,
      slot.maxWeightKg,
      nextVolumeMm3,
      slot.maxVolumeMm3,
    )
    return {
      ...slot,
      skuId: sku.skuId,
      onHandQty: nextOnHand,
      availableQty: nextAvailable,
      currentWeightKg: nextWeightKg,
      currentVolumeMm3: nextVolumeMm3,
      status,
      lastAccessSimSeconds: this.simTimeSeconds,
    }
  }

  private removeAvailableStockFromSlot(
    slot: SlotState,
    sku: SkuDefinition,
    removedQty: number,
  ): SlotState {
    const nextOnHand = slot.onHandQty - removedQty
    const nextAvailable = slot.availableQty - removedQty
    if (nextOnHand < 0 || nextAvailable < 0) {
      throw new Error(
        `Negative stock violation removing ${removedQty} from slot ${slot.slotId}`,
      )
    }
    if (nextOnHand === 0) {
      return {
        ...slot,
        skuId: null,
        onHandQty: 0,
        availableQty: 0,
        reservedQty: 0,
        currentWeightKg: 0,
        currentVolumeMm3: 0,
        status: 'empty',
        lastAccessSimSeconds: this.simTimeSeconds,
      }
    }
    const nextWeightKg = roundWeightKg(nextOnHand * sku.unitWeightKg)
    const nextVolumeMm3 = nextOnHand * computeSkuUnitVolumeMm3(sku)
    const status = computeSlotStatus(
      nextOnHand,
      slot.reservedQty,
      sku,
      nextWeightKg,
      slot.maxWeightKg,
      nextVolumeMm3,
      slot.maxVolumeMm3,
    )
    return {
      ...slot,
      onHandQty: nextOnHand,
      availableQty: nextAvailable,
      currentWeightKg: nextWeightKg,
      currentVolumeMm3: nextVolumeMm3,
      status,
      lastAccessSimSeconds: this.simTimeSeconds,
    }
  }

  private reserveStockInSlot(slot: SlotState, sku: SkuDefinition, qty: number): SlotState {
    const nextAvailable = slot.availableQty - qty
    const nextReserved = slot.reservedQty + qty
    if (nextAvailable < 0) {
      throw new Error(`Insufficient available stock in slot ${slot.slotId} to reserve ${qty}`)
    }
    const status = computeSlotStatus(
      slot.onHandQty,
      nextReserved,
      sku,
      slot.currentWeightKg,
      slot.maxWeightKg,
      slot.currentVolumeMm3,
      slot.maxVolumeMm3,
    )
    return {
      ...slot,
      availableQty: nextAvailable,
      reservedQty: nextReserved,
      status,
      lastAccessSimSeconds: this.simTimeSeconds,
    }
  }

  private completeReservedPickInSlot(slot: SlotState, sku: SkuDefinition, qty: number): SlotState {
    const nextReserved = slot.reservedQty - qty
    const nextOnHand = slot.onHandQty - qty
    if (nextReserved < 0 || nextOnHand < 0) {
      throw new Error(`Reserved underflow picking ${qty} from slot ${slot.slotId}`)
    }
    if (nextOnHand === 0) {
      return {
        ...slot,
        skuId: null,
        onHandQty: 0,
        availableQty: 0,
        reservedQty: 0,
        currentWeightKg: 0,
        currentVolumeMm3: 0,
        status: 'empty',
        lastAccessSimSeconds: this.simTimeSeconds,
      }
    }
    const nextWeightKg = roundWeightKg(nextOnHand * sku.unitWeightKg)
    const nextVolumeMm3 = nextOnHand * computeSkuUnitVolumeMm3(sku)
    const status = computeSlotStatus(
      nextOnHand,
      nextReserved,
      sku,
      nextWeightKg,
      slot.maxWeightKg,
      nextVolumeMm3,
      slot.maxVolumeMm3,
    )
    return {
      ...slot,
      onHandQty: nextOnHand,
      reservedQty: nextReserved,
      currentWeightKg: nextWeightKg,
      currentVolumeMm3: nextVolumeMm3,
      status,
      lastAccessSimSeconds: this.simTimeSeconds,
    }
  }

  private populateInitialNetworkStock(): void {
    for (const hubId of this.hubOrder) {
      const hub = this.hubs.get(hubId) as MutableHubRuntime
      const scale = this.getHubStockScale(hub.config)

      for (const sku of this.regionPack.skuCatalog) {
        // RDC/FDC start intentionally near ROP + small buffer so real inter-hub transfers occur
        const tierFactor = hub.config.tier === 'CDC' ? 1.15 : 0.65
        const targetUnits = Math.max(
          sku.isHeavyPallet ? 2 : 6,
          Math.round(sku.targetStockQtyDefault * scale * tierFactor),
        )
        let remaining = targetUnits

        while (remaining > 0) {
          const lotSize = Math.min(remaining, sku.unitsPerPallet)
          const chosen = selectPutawaySlot({
            slots: hub.slots,
            sku,
            quantity: lotSize,
            topology: hub.topology,
            strategy: this.policy.slottingStrategy,
            prng: this.prng,
            preferEmpty: true,
          })

          if (chosen !== null) {
            this.setSlot(hub, this.addStockToSlot(chosen, sku, lotSize))
            this.initialStockBySku.set(
              sku.skuId,
              (this.initialStockBySku.get(sku.skuId) ?? 0) + lotSize,
            )
            remaining -= lotSize
            continue
          }

          // Fallback: try maximum quantity that fits any feasible slot
          let maxFit = 0
          for (const slot of hub.slots) {
            const fit = computeMaxFitQuantity(slot, sku)
            if (fit > maxFit) {
              maxFit = fit
            }
          }
          const subLot = Math.min(remaining, maxFit)
          if (subLot <= 0) {
            break
          }
          const subTarget = selectPutawaySlot({
            slots: hub.slots,
            sku,
            quantity: subLot,
            topology: hub.topology,
            strategy: this.policy.slottingStrategy,
            prng: this.prng,
            preferEmpty: false,
          })
          if (subTarget === null) {
            break
          }
          this.setSlot(hub, this.addStockToSlot(subTarget, sku, subLot))
          this.initialStockBySku.set(
            sku.skuId,
            (this.initialStockBySku.get(sku.skuId) ?? 0) + subLot,
          )
          remaining -= subLot
        }
      }
    }
  }

  private processArrivingTransfers(): void {
    for (let i = 0; i < this.transfers.length; i += 1) {
      const transfer = this.transfers[i] as TransferShipment
      if (transfer.status !== 'IN_TRANSIT' || this.simTimeSeconds < transfer.etaSimSeconds) {
        continue
      }

      const receivedTransfer: TransferShipment = {
        ...transfer,
        status: 'RECEIVED',
        receivedAtSimSeconds: this.simTimeSeconds,
      }
      this.transfers[i] = receivedTransfer

      if (transfer.sourceType === 'SUPPLIER_PO') {
        this.cumulativeExternalReceivedBySku.set(
          transfer.skuId,
          (this.cumulativeExternalReceivedBySku.get(transfer.skuId) ?? 0) + transfer.quantity,
        )
      }

      const inboundId = `IB-${transfer.toHubId}-${String(this.nextInboundSeq).padStart(5, '0')}`
      this.nextInboundSeq += 1

      this.inbounds.push({
        inboundId,
        hubId: transfer.toHubId,
        sourceType: transfer.sourceType,
        transferId: transfer.transferId,
        skuId: transfer.skuId,
        quantity: transfer.quantity,
        totalWeightKg: transfer.totalWeightKg,
        status: 'QC_STAGING',
        assignedSlotId: null,
        arrivedAtSimSeconds: this.simTimeSeconds,
        storedAtSimSeconds: null,
        remainingToStoreQty: transfer.quantity,
      })
    }
  }

  private processStagingPutaway(): void {
    for (let i = 0; i < this.inbounds.length; i += 1) {
      const inbound = this.inbounds[i] as InternalInbound
      if (inbound.status === 'STORED' || inbound.remainingToStoreQty <= 0) {
        continue
      }
      const hub = this.requireHub(inbound.hubId)
      const sku = this.skuById.get(inbound.skuId)
      if (!sku) {
        continue
      }

      const velocityObj: Record<string, number> = {}
      for (const [k, v] of hub.velocityBySku) {
        velocityObj[k] = v
      }

      let lastAssignedSlotId: SlotId | null = inbound.assignedSlotId

      while (inbound.remainingToStoreQty > 0) {
        const desiredChunk = Math.min(inbound.remainingToStoreQty, sku.unitsPerPallet)
        let target = selectPutawaySlot({
          slots: hub.slots,
          sku,
          quantity: desiredChunk,
          topology: hub.topology,
          strategy: this.policy.slottingStrategy,
          prng: this.prng,
          skuVelocityMap: velocityObj,
          preferEmpty: false,
        })
        let placeQty = desiredChunk

        if (target === null) {
          let maxFit = 0
          for (const slot of hub.slots) {
            const fit = computeMaxFitQuantity(slot, sku)
            if (fit > maxFit) {
              maxFit = fit
            }
          }
          placeQty = Math.min(inbound.remainingToStoreQty, maxFit)
          if (placeQty <= 0) {
            break
          }
          target = selectPutawaySlot({
            slots: hub.slots,
            sku,
            quantity: placeQty,
            topology: hub.topology,
            strategy: this.policy.slottingStrategy,
            prng: this.prng,
            skuVelocityMap: velocityObj,
            preferEmpty: false,
          })
          if (target === null) {
            break
          }
        }

        this.setSlot(hub, this.addStockToSlot(target, sku, placeQty))
        inbound.remainingToStoreQty -= placeQty
        lastAssignedSlotId = target.slotId
      }

      if (inbound.remainingToStoreQty === 0) {
        this.inbounds[i] = {
          ...inbound,
          status: 'STORED',
          assignedSlotId: lastAssignedSlotId,
          storedAtSimSeconds: this.simTimeSeconds,
          remainingToStoreQty: 0,
        }
      } else {
        this.inbounds[i] = {
          ...inbound,
          assignedSlotId: lastAssignedSlotId,
        }
      }
    }
  }

  private processActiveWaves(): number {
    let completedCount = 0

    for (let i = 0; i < this.waves.length; i += 1) {
      const wave = this.waves[i] as Wave
      if (wave.status !== 'IN_PROGRESS' || wave.routeResult === null) {
        continue
      }
      const startTime = wave.startedAtSimSeconds ?? wave.createdAtSimSeconds
      const finishTime = startTime + wave.routeResult.totalSeconds
      if (this.simTimeSeconds < finishTime) {
        continue
      }

      const hub = this.requireHub(wave.hubId)

      for (const stop of wave.stops) {
        const sku = this.skuById.get(stop.skuId)
        if (!sku) {
          continue
        }
        const slot = this.getSlotById(hub, stop.slotId)
        this.setSlot(hub, this.completeReservedPickInSlot(slot, sku, stop.quantity))

        hub.packingQtyBySku.set(
          stop.skuId,
          (hub.packingQtyBySku.get(stop.skuId) ?? 0) + stop.quantity,
        )
        hub.velocityBySku.set(
          stop.skuId,
          (hub.velocityBySku.get(stop.skuId) ?? 0) + stop.quantity,
        )
        hub.totalPickLinesCompleted += 1

        // Record picked qty on the owning order line
        const orderIdx = this.orders.findIndex((o) => o.orderId === stop.orderId)
        if (orderIdx >= 0) {
          const order = this.orders[orderIdx] as InternalOrder
          const updatedLines = order.lines.map((line) =>
            line.lineId === stop.lineId
              ? { ...line, pickedQty: line.pickedQty + stop.quantity }
              : line,
          )
          const nextPacked = [
            ...order.packedByHubSku,
            { hubId: wave.hubId, skuId: stop.skuId, quantity: stop.quantity },
          ]
          const allPicked = updatedLines.every((l) => l.pickedQty >= l.requestedQty)
          this.orders[orderIdx] = {
            ...order,
            lines: updatedLines,
            status: allPicked ? 'PACKING' : order.status,
            packingReadyAtSimSeconds: allPicked
              ? this.simTimeSeconds + PACKING_DWELL_SECONDS
              : order.packingReadyAtSimSeconds,
            packedByHubSku: nextPacked,
          }
        }
      }

      hub.wavesCompleted += 1
      hub.totalHorizontalDistanceMm += wave.routeResult.horizontalDistanceMm
      hub.totalVerticalTimeSeconds += wave.routeResult.verticalTimeSeconds
      hub.totalPickActionSeconds += wave.routeResult.pickActionTimeSeconds
      hub.totalWaveTimeSeconds += wave.routeResult.totalSeconds

      this.waves[i] = {
        ...wave,
        status: 'COMPLETED',
        completedAtSimSeconds: this.simTimeSeconds,
      }
      completedCount += 1
    }

    return completedCount
  }

  private processPackingToShipped(): number {
    let shippedCount = 0

    for (let i = 0; i < this.orders.length; i += 1) {
      const order = this.orders[i] as InternalOrder
      if (
        order.status !== 'PACKING' ||
        order.packingReadyAtSimSeconds === null ||
        this.simTimeSeconds < order.packingReadyAtSimSeconds
      ) {
        continue
      }

      for (const packed of order.packedByHubSku) {
        const hub = this.requireHub(packed.hubId)
        const curPack = hub.packingQtyBySku.get(packed.skuId) ?? 0
        if (curPack < packed.quantity) {
          throw new Error(
            `Packing underflow shipping order ${order.orderId}: ${curPack} < ${packed.quantity}`,
          )
        }
        hub.packingQtyBySku.set(packed.skuId, curPack - packed.quantity)
        this.cumulativeOutboundShippedBySku.set(
          packed.skuId,
          (this.cumulativeOutboundShippedBySku.get(packed.skuId) ?? 0) + packed.quantity,
        )
      }

      this.orders[i] = {
        ...order,
        status: 'SHIPPED',
        completedAtSimSeconds: this.simTimeSeconds,
        packingReadyAtSimSeconds: null,
        packedByHubSku: [],
      }
      shippedCount += 1
    }

    return shippedCount
  }

  private getActivePreset(): StressPresetDefinition {
    return (
      this.presetMap.get(this.policy.stressPreset) ??
      defaultPresetDefinition(this.policy.stressPreset)
    )
  }

  private generateDemandOrders(deltaSeconds: Seconds): number {
    const preset = this.getActivePreset()
    const driftedSet = new Set(preset.driftedSkuIds)
    let created = 0

    for (const node of this.regionPack.demandNodes) {
      const profileMult = preset.profileMultipliers[node.profile]
      const expectedPerStep =
        (node.baseOrderRatePerHour / 3600) *
        deltaSeconds *
        preset.orderRateMultiplier *
        profileMult

      const prevAcc = this.demandAccumulator.get(node.nodeId) ?? 0
      const jitter = 0.8 + this.prng.next() * 0.4
      let nextAcc = prevAcc + expectedPerStep * jitter

      while (nextAcc >= 1) {
        nextAcc -= 1
        this.spawnOrderForDemandNode(node, preset, driftedSet)
        created += 1
      }
      this.demandAccumulator.set(node.nodeId, nextAcc)
    }

    return created
  }

  private spawnOrderForDemandNode(
    node: DemandNode,
    preset: StressPresetDefinition,
    driftedSet: ReadonlySet<string>,
  ): void {
    const lineCount =
      node.profile === 'residential-fragmented'
        ? this.prng.nextInt(3, 6)
        : node.profile === 'cbd-tight-sla'
          ? this.prng.nextInt(1, 3)
          : this.prng.nextInt(1, 2)

    const weightedPool = this.regionPack.skuCatalog.map((sku) => {
      let weight = sku.abcClass === 'A' ? 6 : sku.abcClass === 'B' ? 3 : 1
      if (sku.demandProfile === node.profile) {
        weight *= 4
      } else if (sku.isHeavyPallet && node.profile !== 'industrial-heavy-pallet') {
        weight = 0.05
      }
      if (driftedSet.has(sku.skuId)) {
        weight *= preset.driftedSkuWeightMultiplier
      }
      return { item: sku, weight }
    })

    const pickedSkus = new Set<string>()
    const lines: OrderLine[] = []
    const orderId = `ORD-${String(this.nextOrderSeq).padStart(6, '0')}`
    this.nextOrderSeq += 1

    for (let i = 0; i < lineCount; i += 1) {
      let chosen = this.prng.weightedPick(weightedPool)
      let guard = 0
      while (pickedSkus.has(chosen.skuId) && guard < 8) {
        chosen = this.prng.weightedPick(weightedPool)
        guard += 1
      }
      if (pickedSkus.has(chosen.skuId)) {
        continue
      }
      pickedSkus.add(chosen.skuId)

      let qty: number
      if (chosen.isHeavyPallet) {
        const baseHeavy = this.prng.nextInt(1, 2)
        qty = Math.min(2, Math.max(1, Math.round(baseHeavy * preset.heavyQtyMultiplier)))
      } else if (node.profile === 'cbd-tight-sla') {
        qty = this.prng.nextInt(2, 6)
      } else {
        qty = this.prng.nextInt(1, 4)
      }

      lines.push({
        lineId: `${orderId}-L${lines.length + 1}`,
        skuId: chosen.skuId,
        requestedQty: qty,
        allocatedQty: 0,
        pickedQty: 0,
        allocations: [],
      })
    }

    if (lines.length === 0) {
      return
    }

    this.orders.push({
      orderId,
      demandNodeId: node.nodeId,
      destinationName: node.name,
      destinationCoords: node.coordinates,
      profile: node.profile,
      createdAtSimSeconds: this.simTimeSeconds,
      slaDeadlineSimSeconds: this.simTimeSeconds + node.slaWindowSeconds,
      status: 'CREATED',
      primaryHubId: node.primaryHubId,
      fulfillingHubIds: [],
      isSplitOrder: false,
      splitPenaltyCost: 0,
      lines,
      completedAtSimSeconds: null,
      packingReadyAtSimSeconds: null,
      packedByHubSku: [],
    })
  }

  private getHubAvailableQty(hub: MutableHubRuntime, skuId: string): number {
    let sum = 0
    for (const slot of hub.slots) {
      if (slot.skuId === skuId) {
        sum += slot.availableQty
      }
    }
    return sum
  }

  private planHubAllocationsForSku(
    hub: MutableHubRuntime,
    skuId: string,
    neededQty: number,
  ): SlotAllocation[] {
    const candidates = hub.slots
      .filter((s) => s.skuId === skuId && s.availableQty > 0)
      .sort((a, b) => {
        // Prefer L2 golden zone & closest to packing depot
        const levelDiff =
          LEVEL_SPECS[a.address.level].verticalAccessSeconds -
          LEVEL_SPECS[b.address.level].verticalAccessSeconds
        if (levelDiff !== 0) {
          return levelDiff
        }
        const distDiff =
          computePackingManhattanDistanceMm(a, hub.topology) -
          computePackingManhattanDistanceMm(b, hub.topology)
        if (distDiff !== 0) {
          return distDiff
        }
        return a.slotId.localeCompare(b.slotId)
      })

    const allocs: SlotAllocation[] = []
    let remaining = neededQty
    for (const slot of candidates) {
      if (remaining <= 0) {
        break
      }
      const take = Math.min(remaining, slot.availableQty)
      allocs.push({ hubId: hub.config.hubId, slotId: slot.slotId, quantity: take })
      remaining -= take
    }
    return allocs
  }

  private processOrderSourcingAndAllocation(): void {
    const nodeById = new Map<string, DemandNode>()
    for (const n of this.regionPack.demandNodes) {
      nodeById.set(n.nodeId, n)
    }

    for (let i = 0; i < this.orders.length; i += 1) {
      const order = this.orders[i] as InternalOrder
      if (order.status !== 'CREATED' && order.status !== 'BACKORDERED') {
        continue
      }

      const node = nodeById.get(order.demandNodeId)
      const candidateHubIds: string[] = [order.primaryHubId]
      if (this.policy.enableSplitSourcing && node) {
        for (const fb of node.fallbackHubIds) {
          if (!candidateHubIds.includes(fb)) {
            candidateHubIds.push(fb)
          }
        }
        for (const hubId of this.hubOrder) {
          if (!candidateHubIds.includes(hubId)) {
            candidateHubIds.push(hubId)
          }
        }
      }

      // Atomic planning: attempt full single-hub fulfillment first, then split sourcing
      let chosenPlan: Map<string, SlotAllocation[]> | null = null
      let splitPenaltyCost = 0

      // Strategy A: Single-hub full fulfillment (primary first, then fallback)
      for (const hubId of candidateHubIds) {
        const hub = this.requireHub(hubId)
        const canFulfillAll = order.lines.every(
          (line) => this.getHubAvailableQty(hub, line.skuId) >= line.requestedQty,
        )
        if (canFulfillAll) {
          const plan = new Map<string, SlotAllocation[]>()
          for (const line of order.lines) {
            plan.set(line.lineId, this.planHubAllocationsForSku(hub, line.skuId, line.requestedQty))
          }
          chosenPlan = plan
          if (hubId !== order.primaryHubId) {
            const lane = this.laneMap.get(`${hubId}->${order.primaryHubId}`)
            splitPenaltyCost = lane ? lane.distanceKm * 0.5 : DEFAULT_SPLIT_ORDER_PENALTY_SECONDS
          }
          break
        }
      }

      // Strategy B: Multi-hub split sourcing (only if enabled and single-hub failed)
      if (chosenPlan === null && this.policy.enableSplitSourcing) {
        const splitPlan = new Map<string, SlotAllocation[]>()
        const simulatedTaken = new Map<string, number>() // key: hubId:slotId -> qty
        let allLinesSatisfied = true

        for (const line of order.lines) {
          let remaining = line.requestedQty
          const lineAllocs: SlotAllocation[] = []

          for (const hubId of candidateHubIds) {
            if (remaining <= 0) {
              break
            }
            const hub = this.requireHub(hubId)
            const rawAllocs = this.planHubAllocationsForSku(hub, line.skuId, remaining)
            for (const alloc of rawAllocs) {
              if (remaining <= 0) {
                break
              }
              const key = `${alloc.hubId}:${alloc.slotId}`
              const alreadyTaken = simulatedTaken.get(key) ?? 0
              const slot = this.getSlotById(hub, alloc.slotId)
              const freeAvail = Math.max(0, slot.availableQty - alreadyTaken)
              const take = Math.min(remaining, freeAvail)
              if (take > 0) {
                simulatedTaken.set(key, alreadyTaken + take)
                lineAllocs.push({ hubId: alloc.hubId, slotId: alloc.slotId, quantity: take })
                remaining -= take
              }
            }
          }

          if (remaining > 0) {
            allLinesSatisfied = false
            break
          }
          splitPlan.set(line.lineId, lineAllocs)
        }

        if (allLinesSatisfied) {
          chosenPlan = splitPlan
          splitPenaltyCost = DEFAULT_SPLIT_ORDER_PENALTY_SECONDS
        }
      }

      if (chosenPlan === null) {
        this.orders[i] = { ...order, status: 'BACKORDERED' }
        continue
      }

      // Commit reservations atomically
      const fulfillingSet = new Set<string>()
      const updatedLines: OrderLine[] = order.lines.map((line) => {
        const sku = this.skuById.get(line.skuId) as SkuDefinition
        const allocs = chosenPlan.get(line.lineId) ?? []
        for (const alloc of allocs) {
          const hub = this.requireHub(alloc.hubId)
          const slot = this.getSlotById(hub, alloc.slotId)
          this.setSlot(hub, this.reserveStockInSlot(slot, sku, alloc.quantity))
          hub.totalPickLinesAllocated += 1
          fulfillingSet.add(alloc.hubId)
        }
        return {
          ...line,
          allocatedQty: line.requestedQty,
          allocations: allocs,
        }
      })

      const fulfillingHubIds = Array.from(fulfillingSet)
      const isSplitOrder =
        fulfillingHubIds.length > 1 ||
        (fulfillingHubIds.length === 1 && fulfillingHubIds[0] !== order.primaryHubId)

      this.orders[i] = {
        ...order,
        status: 'ALLOCATED',
        fulfillingHubIds,
        isSplitOrder,
        splitPenaltyCost,
        lines: updatedLines,
      }
    }
  }

  private processAutoWaveCreation(): void {
    for (const hubId of this.hubOrder) {
      let waitingCount = 0
      let oldestAge = 0

      for (const order of this.orders) {
        if (order.status !== 'ALLOCATED') {
          continue
        }
        const belongsToHub = order.lines.some((line) =>
          line.allocations.some((alloc) => alloc.hubId === hubId && alloc.quantity > 0),
        )
        if (!belongsToHub) {
          continue
        }
        const alreadyWaved = this.waves.some(
          (w) => w.hubId === hubId && w.orderIds.includes(order.orderId),
        )
        if (alreadyWaved) {
          continue
        }
        waitingCount += 1
        const age = this.simTimeSeconds - order.createdAtSimSeconds
        if (age > oldestAge) {
          oldestAge = age
        }
      }

      if (
        waitingCount >= AUTO_WAVE_MIN_ORDERS ||
        (waitingCount > 0 && oldestAge >= AUTO_WAVE_MAX_WAIT_SECONDS)
      ) {
        this.createWave(hubId, AUTO_WAVE_MAX_ORDERS)
      }
    }
  }

  private processRopReplenishment(): number {
    let triggered = 0

    for (const hubId of this.hubOrder) {
      const hub = this.hubs.get(hubId) as MutableHubRuntime
      const scale = this.getHubStockScale(hub.config)

      for (const sku of this.regionPack.skuCatalog) {
        const ropQty = Math.max(2, Math.round(sku.ropQtyDefault * scale))
        const targetQty = Math.max(4, Math.round(sku.targetStockQtyDefault * scale))

        // Avoid duplicate concurrent in-flight replenishment for the same (hub, sku)
        const hasActiveInbound = this.transfers.some(
          (t) => t.toHubId === hubId && t.skuId === sku.skuId && t.status === 'IN_TRANSIT',
        )
        if (hasActiveInbound) {
          continue
        }

        const available = this.getHubAvailableQty(hub, sku.skuId)
        let staging = 0
        for (const ib of this.inbounds) {
          if (ib.hubId === hubId && ib.skuId === sku.skuId && ib.status !== 'STORED') {
            staging += ib.remainingToStoreQty
          }
        }

        const effectiveStock = available + staging
        if (effectiveStock > ropQty) {
          continue
        }

        const desiredQty = Math.max(1, targetQty - effectiveStock)

        // Try upstream CDC inter-hub transfer first if hub has upstream hubs
        let dispatchedTransfer = false
        for (const upstreamId of hub.config.upstreamHubIds) {
          const upstreamHub = this.hubs.get(upstreamId)
          if (!upstreamHub) {
            continue
          }
          const upstreamScale = this.getHubStockScale(upstreamHub.config)
          const upstreamSafety = Math.max(
            2,
            Math.round(sku.ropQtyDefault * upstreamScale * 0.75),
          )
          const upstreamAvailable = this.getHubAvailableQty(upstreamHub, sku.skuId)
          const surplus = upstreamAvailable - upstreamSafety
          const transferQty = Math.min(desiredQty, surplus, sku.unitsPerPallet * 2)

          if (transferQty <= 0) {
            continue
          }

          // Deduct transferQty atomically from upstream hub's available slots
          let remainingToDeduct = transferQty
          const sourceSlots = upstreamHub.slots
            .filter((s) => s.skuId === sku.skuId && s.availableQty > 0)
            .sort((a, b) => a.slotId.localeCompare(b.slotId))

          for (const slot of sourceSlots) {
            if (remainingToDeduct <= 0) {
              break
            }
            const take = Math.min(remainingToDeduct, slot.availableQty)
            this.setSlot(upstreamHub, this.removeAvailableStockFromSlot(slot, sku, take))
            remainingToDeduct -= take
          }

          const lane = this.laneMap.get(`${upstreamId}->${hubId}`)
          const transitSeconds = lane ? lane.transitSeconds : 600
          const transferId = `TRF-${String(this.nextTransferSeq).padStart(5, '0')}`
          this.nextTransferSeq += 1

          this.transfers.push({
            transferId,
            sourceType: 'INTER_HUB_TRANSFER',
            fromHubId: upstreamId,
            toHubId: hubId,
            skuId: sku.skuId,
            quantity: transferQty,
            totalWeightKg: roundWeightKg(transferQty * sku.unitWeightKg),
            status: 'IN_TRANSIT',
            createdAtSimSeconds: this.simTimeSeconds,
            departedAtSimSeconds: this.simTimeSeconds,
            etaSimSeconds: this.simTimeSeconds + transitSeconds,
            receivedAtSimSeconds: null,
          })

          dispatchedTransfer = true
          triggered += 1
          break
        }

        // Fallback to external supplier PO (primary path for top-level CDCs)
        if (!dispatchedTransfer) {
          const poQty = Math.min(desiredQty, sku.unitsPerPallet * 3)
          const transferId = `PO-${String(this.nextTransferSeq).padStart(5, '0')}`
          this.nextTransferSeq += 1

          this.transfers.push({
            transferId,
            sourceType: 'SUPPLIER_PO',
            fromHubId: null,
            toHubId: hubId,
            skuId: sku.skuId,
            quantity: poQty,
            totalWeightKg: roundWeightKg(poQty * sku.unitWeightKg),
            status: 'IN_TRANSIT',
            createdAtSimSeconds: this.simTimeSeconds,
            departedAtSimSeconds: this.simTimeSeconds,
            etaSimSeconds: this.simTimeSeconds + SUPPLIER_PO_LEAD_SECONDS,
            receivedAtSimSeconds: null,
          })
          triggered += 1
        }
      }
    }

    return triggered
  }

  private buildSyntheticBenchmarkStops(hub: MutableHubRuntime, count: number): WaveStop[] {
    const occupied = hub.slots.filter((s) => s.skuId !== null && s.onHandQty > 0)
    if (occupied.length === 0) {
      return []
    }
    const localPrng = new SeededPrng(this.numericSeed ^ 0xbeefcafe)
    const shuffled = localPrng.shuffle(occupied)
    const picked = shuffled.slice(0, Math.min(count, shuffled.length))

    return picked.map((slot, idx) => {
      const sku = this.skuById.get(slot.skuId as string) as SkuDefinition
      const qty = Math.min(slot.onHandQty, sku.isHeavyPallet ? 1 : 2)
      const level = slot.address.level
      return {
        stopIndex: idx,
        slotId: slot.slotId,
        address: slot.address,
        orderId: `BENCH-ORD-${Math.floor(idx / 3) + 1}`,
        lineId: `BENCH-LINE-${idx + 1}`,
        skuId: sku.skuId,
        quantity: qty,
        weightKg: roundWeightKg(qty * sku.unitWeightKg),
        level,
        verticalSeconds: LEVEL_SPECS[level].verticalAccessSeconds,
        pickActionSeconds: computePickActionSeconds(qty),
      }
    })
  }

  private stripInternalOrder(order: InternalOrder): Order {
    return {
      orderId: order.orderId,
      demandNodeId: order.demandNodeId,
      destinationName: order.destinationName,
      destinationCoords: order.destinationCoords,
      profile: order.profile,
      createdAtSimSeconds: order.createdAtSimSeconds,
      slaDeadlineSimSeconds: order.slaDeadlineSimSeconds,
      status: order.status,
      primaryHubId: order.primaryHubId,
      fulfillingHubIds: order.fulfillingHubIds,
      isSplitOrder: order.isSplitOrder,
      splitPenaltyCost: order.splitPenaltyCost,
      lines: order.lines,
      completedAtSimSeconds: order.completedAtSimSeconds,
    }
  }
}
