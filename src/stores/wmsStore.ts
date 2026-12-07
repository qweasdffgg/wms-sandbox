import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { JP_REGION_PACK } from '@/data/regionJp'
import { DEFAULT_SIM_SEED } from '@/engine/constants'
import type {
  HubConfig,
  Order,
  PickingAlgorithm,
  PickingBenchmarkReport,
  RackLevel,
  ReSlotPlanResult,
  SimulationKpi,
  SkuDefinition,
  SlotId,
  SlotState,
  SlottingBenchmarkReport,
  SlottingStrategy,
  StressPresetId,
  WarehouseTopology,
  Wave,
  WmsSnapshotV1,
} from '@/engine/types'
import {
  clearStoredSnapshots,
  loadLatestSnapshot,
  saveLatestSnapshot,
} from '@/storage/persistence'
import {
  exportAlgorithmBenchmarkCsv,
  exportInventoryAuditCsv,
  exportOutboundOrdersJson,
  exportSnapshotJson,
  exportWavePickingCsv,
  parseAndValidateSnapshotJson,
} from '@/utils/exporter'
import type {
  HubNetworkTelemetry,
  NetworkCrossHubArc,
  WorkerHubViewState,
} from '@/workers/protocol'
import { createSimClient, type SimClient } from '@/workers/simClient'

export type ViewLevel = 'L1_REGION' | 'L2_WAREHOUSE'
export type ActiveRegionId = 'jp-default' | 'us-default'
export type ScenarioPresetUi = 'normal' | 'promo-drift' | 'industrial-surge'
export type CameraMode = 'perspective' | 'ortho2d'
export type SlotOverlayMode = 'occupancy' | 'abc-heatmap' | 'weight-load'
export type SimPlaybackSpeed = 1 | 5 | 20

export interface ScreenAnchorProjection {
  readonly x: number
  readonly y: number
  readonly visible: boolean
}

export type SlotScreenProjection = ScreenAnchorProjection

export interface OrderPulsePoint {
  readonly simTimeSeconds: number
  readonly ordersCreated: number
  readonly activePending: number
  readonly preset: ScenarioPresetUi
}

const SKU_MAP: ReadonlyMap<string, SkuDefinition> = new Map(
  JP_REGION_PACK.skuCatalog.map((sku) => [sku.skuId, sku]),
)

const HUB_MAP: ReadonlyMap<string, HubConfig> = new Map(
  JP_REGION_PACK.hubs.map((hub) => [hub.hubId, hub]),
)

function presetIdToUi(id: StressPresetId): ScenarioPresetUi {
  if (id === 'promo-drift') return 'promo-drift'
  if (id === 'industrial-heavy') return 'industrial-surge'
  return 'normal'
}

export const useWmsStore = defineStore('wms', () => {
  // -------------------------------------------------------------------------
  // Simulation Clock & Policy State
  // -------------------------------------------------------------------------
  const seed = ref<number | string>(DEFAULT_SIM_SEED)
  const scenarioPreset = ref<ScenarioPresetUi>('normal')
  const slottingStrategy = ref<SlottingStrategy>('abc-golden-zone')
  const pickingAlgorithm = ref<PickingAlgorithm>('dp-optimal')
  const isPlaying = ref<boolean>(true)
  const speed = ref<SimPlaybackSpeed>(5)
  const simTimeSeconds = ref<number>(0)
  const isInitialized = ref<boolean>(false)
  const isBusy = ref<boolean>(false)

  // -------------------------------------------------------------------------
  // L1 / L2 View Hierarchy & Layer Controls
  // -------------------------------------------------------------------------
  const viewLevel = ref<ViewLevel>('L1_REGION')
  const activeRegionId = ref<ActiveRegionId>('jp-default')
  const activeHubId = ref<string>('JP-TYO')
  const selectedHubId = ref<string | null>('JP-TYO')
  const cameraMode = ref<CameraMode>('perspective')
  const cutawayEnabled = ref<boolean>(true)
  const visibleLevels = ref<RackLevel[]>([1, 2, 3, 4])
  const overlayMode = ref<SlotOverlayMode>('occupancy')
  const performanceMode = ref<boolean>(false)
  const showBaselineRoute = ref<boolean>(true)

  // -------------------------------------------------------------------------
  // Selection & Spatial Anchor Projection State
  // -------------------------------------------------------------------------
  const selectedSlotId = ref<SlotId | null>(null)
  const selectedSlotScreenPos = ref<ScreenAnchorProjection | null>(null)
  const selectedHubScreenPos = ref<ScreenAnchorProjection | null>(null)

  // -------------------------------------------------------------------------
  // Render Telemetry
  // -------------------------------------------------------------------------
  const fps = ref<number>(60)
  const drawCalls = ref<number>(0)

  // -------------------------------------------------------------------------
  // Overlay Modals / Drawers & Persistence Status
  // -------------------------------------------------------------------------
  const analyticsDrawerOpen = ref<boolean>(false)
  const algorithmModalOpen = ref<boolean>(false)
  const commandPaletteOpen = ref<boolean>(false)
  const orderPoolOpen = ref<boolean>(false)
  const lastSavedAtIso = ref<string | null>(null)
  const restoredFromArchive = ref<boolean>(false)
  const statusToast = ref<string | null>(null)

  // -------------------------------------------------------------------------
  // Live Business, Network Telemetry & OR Algorithm State
  // -------------------------------------------------------------------------
  const hubTopology = shallowRef<WarehouseTopology | null>(null)
  const hubSlots = shallowRef<readonly SlotState[]>([])
  const skuVelocity = shallowRef<Readonly<Record<string, number>>>({})
  const pendingOrders = shallowRef<readonly Order[]>([])
  const activeWave = shallowRef<Wave | null>(null)
  const recentWaves = shallowRef<readonly Wave[]>([])
  const kpi = shallowRef<SimulationKpi | null>(null)
  const hubTelemetry = shallowRef<Readonly<Record<string, HubNetworkTelemetry>>>({})
  const activeArcs = shallowRef<readonly NetworkCrossHubArc[]>([])
  const orderPulseHistory = ref<OrderPulsePoint[]>([])
  const benchmarkResult = shallowRef<PickingBenchmarkReport | null>(null)
  const slottingBenchmarkResult = shallowRef<SlottingBenchmarkReport | null>(null)
  const lastReSlotReport = shallowRef<ReSlotPlanResult | null>(null)
  const stateRevision = ref<number>(0)

  // Internal Worker client & throttled loop handles
  let client: SimClient | null = null
  let loopTimer: ReturnType<typeof setInterval> | null = null
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  let stepInFlight = false
  let ticksSinceBenchmark = 0
  let stepsSinceAutoSave = 0

  function notifyToast(message: string): void {
    statusToast.value = message
    if (toastTimer !== null) {
      clearTimeout(toastTimer)
    }
    toastTimer = setTimeout(() => {
      statusToast.value = null
      toastTimer = null
    }, 3400)
  }

  async function persistSnapshotNow(): Promise<void> {
    if (!client || !isInitialized.value) {
      return
    }
    try {
      const snapshot = await client.exportSnapshot()
      const savedAt = await saveLatestSnapshot(snapshot)
      if (savedAt) {
        lastSavedAtIso.value = savedAt
      }
    } catch {
      // Ignore transient save errors during teardown
    }
  }

  // -------------------------------------------------------------------------
  // Computed Getters
  // -------------------------------------------------------------------------
  const hubs = computed<readonly HubConfig[]>(() => JP_REGION_PACK.hubs)

  const activeHubConfig = computed<HubConfig>(
    () => HUB_MAP.get(activeHubId.value) ?? (JP_REGION_PACK.hubs[0] as HubConfig),
  )

  const activeHubKpi = computed(() => {
    if (!kpi.value) {
      return null
    }
    return kpi.value.perHub[activeHubId.value] ?? null
  })

  const selectedSlot = computed<SlotState | null>(() => {
    if (!selectedSlotId.value) {
      return null
    }
    return hubSlots.value.find((s) => s.slotId === selectedSlotId.value) ?? null
  })

  const selectedSlotSku = computed<SkuDefinition | null>(() => {
    const slot = selectedSlot.value
    if (!slot || !slot.skuId) {
      return null
    }
    return SKU_MAP.get(slot.skuId) ?? null
  })

  const activeWaveCount = computed<number>(() => {
    const inProg = recentWaves.value.filter((w) => w.status === 'IN_PROGRESS').length
    return inProg > 0 ? inProg : activeWave.value ? 1 : 0
  })

  const selectedHubConfig = computed<HubConfig | null>(() => {
    if (!selectedHubId.value) {
      return null
    }
    return HUB_MAP.get(selectedHubId.value) ?? null
  })

  const selectedHubTelemetry = computed<HubNetworkTelemetry | null>(() => {
    if (!selectedHubId.value) {
      return null
    }
    return hubTelemetry.value[selectedHubId.value] ?? null
  })

  const networkAvgUtilization = computed<number>(() => {
    return kpi.value?.networkSlotUtilizationRatio ?? 0
  })

  const networkInTransitCount = computed<number>(() => {
    return kpi.value?.inTransitTransferCount ?? 0
  })

  const networkSlaComplianceRate = computed<number>(() => {
    const k = kpi.value
    if (!k || k.totalOrdersCreated <= 0) {
      return 1
    }
    return Math.max(0, 1 - k.slaBreachCount / k.totalOrdersCreated)
  })

  function getSkuById(skuId: string): SkuDefinition | undefined {
    return SKU_MAP.get(skuId)
  }

  function pushOrderPulse(simSec: number, createdThisStep: number, activePending: number): void {
    const next = [
      ...orderPulseHistory.value,
      {
        simTimeSeconds: simSec,
        ordersCreated: createdThisStep,
        activePending,
        preset: scenarioPreset.value,
      },
    ]
    if (next.length > 60) {
      next.splice(0, next.length - 60)
    }
    orderPulseHistory.value = next
  }

  // -------------------------------------------------------------------------
  // Internal Synchronization Helpers
  // -------------------------------------------------------------------------
  function applyHubViewState(state: WorkerHubViewState): void {
    hubTopology.value = state.topology
    hubSlots.value = state.slots
    skuVelocity.value = state.skuVelocity
    pendingOrders.value = state.pendingOrders
    activeWave.value = state.activeWave
    recentWaves.value = state.recentWaves
    kpi.value = state.kpi
    hubTelemetry.value = state.hubTelemetry
    activeArcs.value = state.activeArcs
    simTimeSeconds.value = state.simTimeSeconds
    stateRevision.value += 1
  }

  function ensureClient(): SimClient {
    if (!client) {
      client = createSimClient()
    }
    return client
  }

  function stopLoop(): void {
    if (loopTimer !== null) {
      clearInterval(loopTimer)
      loopTimer = null
    }
  }

  function startLoop(): void {
    stopLoop()
    loopTimer = setInterval(() => {
      if (!isPlaying.value || !isInitialized.value || stepInFlight) {
        return
      }
      void runStepTick()
    }, 500)
  }

  async function runStepTick(): Promise<void> {
    if (stepInFlight || !client) {
      return
    }
    stepInFlight = true
    try {
      const deltaSeconds = speed.value * 2
      const res = await client.step(deltaSeconds, activeHubId.value)
      if (res.hubState) {
        applyHubViewState(res.hubState)
        const totalPending = Object.values(res.hubState.hubTelemetry).reduce(
          (acc, h) => acc + h.pendingOrderCount,
          0,
        )
        pushOrderPulse(res.simTimeSeconds, res.ordersCreatedThisStep, totalPending)
      }
      ticksSinceBenchmark += 1
      stepsSinceAutoSave += 1
      if (ticksSinceBenchmark >= 4) {
        ticksSinceBenchmark = 0
        await refreshBenchmark()
      }
      if (stepsSinceAutoSave >= 10) {
        stepsSinceAutoSave = 0
        await persistSnapshotNow()
      }
    } finally {
      stepInFlight = false
    }
  }

  // -------------------------------------------------------------------------
  // Public Actions
  // -------------------------------------------------------------------------
  async function initSimulation(
    customSeed?: number | string,
    options?: { skipArchiveRestore?: boolean },
  ): Promise<void> {
    if (customSeed !== undefined) {
      seed.value = customSeed
    }
    isBusy.value = true
    try {
      const sim = ensureClient()

      // Attempt automatic IndexedDB archive recovery on startup
      if (!options?.skipArchiveRestore && customSeed === undefined) {
        const stored = await loadLatestSnapshot('jp-default')
        if (stored) {
          const restored = await sim.restoreSnapshot(stored.snapshot, activeHubId.value)
          seed.value = stored.snapshot.seed
          scenarioPreset.value = presetIdToUi(restored.policy.stressPreset)
          slottingStrategy.value = restored.policy.slottingStrategy
          pickingAlgorithm.value = restored.policy.pickingAlgorithm
          lastSavedAtIso.value = stored.savedAtIso
          restoredFromArchive.value = true
          orderPulseHistory.value = stored.snapshot.kpiHistory.slice(-60).map((k, idx, arr) => {
            const prev = idx > 0 ? arr[idx - 1] : undefined
            const deltaCreated = prev
              ? Math.max(0, k.totalOrdersCreated - prev.totalOrdersCreated)
              : Math.min(8, k.totalOrdersCreated)
            return {
              simTimeSeconds: k.simTimeSeconds,
              ordersCreated: deltaCreated,
              activePending: Math.max(0, k.totalOrdersCreated - k.totalOrdersShipped),
              preset: scenarioPreset.value,
            }
          })
          applyHubViewState(restored.hubState)
          await refreshBenchmark()
          await refreshSlottingBenchmark()
          isInitialized.value = true
          startLoop()
          notifyToast(`已从 IndexedDB 自动恢复上次存档（T+${Math.floor(stored.simTimeSeconds)}s）`)
          return
        }
      }

      restoredFromArchive.value = false
      await sim.init({
        regionId: 'jp-default',
        seed: seed.value,
        stressPreset: scenarioPreset.value,
        slottingStrategy: slottingStrategy.value,
        pickingAlgorithm: pickingAlgorithm.value,
        enableSplitSourcing: true,
      })

      orderPulseHistory.value = []
      // Warm up 18 deterministic steps so L1 opens with live transfer arcs & waveform history
      for (let i = 0; i < 18; i += 1) {
        const stepRes = await sim.step(15)
        const pendingEst = Math.max(
          0,
          stepRes.kpi.totalOrdersCreated - stepRes.kpi.totalOrdersShipped,
        )
        pushOrderPulse(stepRes.simTimeSeconds, stepRes.ordersCreatedThisStep, pendingEst)
      }
      await sim.createWave(activeHubId.value)

      const hubState = await sim.getHubState(activeHubId.value)
      applyHubViewState(hubState)
      await refreshBenchmark()
      await refreshSlottingBenchmark()
      isInitialized.value = true
      stepsSinceAutoSave = 0
      await persistSnapshotNow()
      startLoop()
    } finally {
      isBusy.value = false
    }
  }

  async function resetScenario(preset?: ScenarioPresetUi): Promise<void> {
    if (preset !== undefined) {
      scenarioPreset.value = preset
    }
    stopLoop()
    await clearStoredSnapshots()
    lastSavedAtIso.value = null
    lastReSlotReport.value = null
    selectedSlotId.value = null
    selectedSlotScreenPos.value = null
    await initSimulation(DEFAULT_SIM_SEED, { skipArchiveRestore: true })
    const label =
      scenarioPreset.value === 'promo-drift'
        ? '社区大促漂移'
        : scenarioPreset.value === 'industrial-surge'
          ? '工业重货集中出库'
          : '常规工作日'
    notifyToast(`已清除本地存档并重置为「${label}」干净初始态`)
  }

  async function clearLocalArchiveOnly(): Promise<void> {
    await clearStoredSnapshots()
    lastSavedAtIso.value = null
    restoredFromArchive.value = false
    notifyToast('已清除 IndexedDB 本地存档')
  }

  async function refreshSlottingBenchmark(): Promise<void> {
    if (!client) {
      return
    }
    const res = await client.runBenchmark({
      kind: 'slotting',
      hubId: activeHubId.value,
    })
    if (res.kind === 'slotting') {
      slottingBenchmarkResult.value = res.report
    }
  }

  async function importSnapshotFromText(rawJsonText: string): Promise<void> {
    const parsed: WmsSnapshotV1 = parseAndValidateSnapshotJson(rawJsonText)
    isBusy.value = true
    try {
      const sim = ensureClient()
      const restored = await sim.restoreSnapshot(parsed, activeHubId.value)
      seed.value = parsed.seed
      scenarioPreset.value = presetIdToUi(restored.policy.stressPreset)
      slottingStrategy.value = restored.policy.slottingStrategy
      pickingAlgorithm.value = restored.policy.pickingAlgorithm
      applyHubViewState(restored.hubState)
      await refreshBenchmark()
      await refreshSlottingBenchmark()
      await persistSnapshotNow()
      notifyToast(`已成功导入快照 wms-snapshot-v1（T+${Math.floor(parsed.simTimeSeconds)}s）`)
    } finally {
      isBusy.value = false
    }
  }

  async function triggerExportSnapshotJson(): Promise<void> {
    if (!client || !isInitialized.value) {
      return
    }
    const snapshot = await client.exportSnapshot()
    exportSnapshotJson(snapshot)
    notifyToast('已导出完整仿真快照 wms-snapshot-v1.json')
  }

  async function triggerExportOutboundOrdersJson(): Promise<void> {
    if (!client || !isInitialized.value) {
      return
    }
    const outbound = await client.exportOutboundOrders()
    exportOutboundOrdersJson(outbound)
    notifyToast(`已导出标准出库单 outbound-orders-v1.json（${outbound.orders.length} 单）`)
  }

  function triggerExportInventoryCsv(): void {
    if (hubSlots.value.length === 0) {
      return
    }
    exportInventoryAuditCsv(activeHubId.value, hubSlots.value, getSkuById)
    notifyToast(`已导出库存盘点表 inventory-audit-${activeHubId.value}.csv`)
  }

  function triggerExportWaveCsv(): void {
    const wave = activeWave.value
    if (!wave) {
      notifyToast('当前仓暂无可导出的波次清单')
      return
    }
    exportWavePickingCsv(wave, getSkuById)
    notifyToast(`已导出波次拣货清单 wave-picking-${wave.waveId}.csv`)
  }

  async function triggerExportBenchmarkCsv(): Promise<void> {
    await refreshBenchmark()
    await refreshSlottingBenchmark()
    exportAlgorithmBenchmarkCsv(benchmarkResult.value, slottingBenchmarkResult.value)
    notifyToast('已导出覆盖感知算法对照表 algorithm-benchmark.csv')
  }

  function openAnalyticsDrawer(): void {
    analyticsDrawerOpen.value = true
    void refreshBenchmark()
    void refreshSlottingBenchmark()
  }

  function closeAnalyticsDrawer(): void {
    analyticsDrawerOpen.value = false
  }

  function toggleAnalyticsDrawer(): void {
    if (analyticsDrawerOpen.value) {
      closeAnalyticsDrawer()
    } else {
      openAnalyticsDrawer()
    }
  }

  function setAlgorithmModalOpen(open: boolean): void {
    algorithmModalOpen.value = open
  }

  function setCommandPaletteOpen(open: boolean): void {
    commandPaletteOpen.value = open
  }

  function setOrderPoolOpen(open: boolean): void {
    orderPoolOpen.value = open
  }

  function toggleOrderPool(): void {
    orderPoolOpen.value = !orderPoolOpen.value
  }

  async function drillDownToHub(hubId: string): Promise<void> {
    if (!HUB_MAP.has(hubId)) {
      return
    }
    selectedHubId.value = hubId
    selectedHubScreenPos.value = null
    viewLevel.value = 'L2_WAREHOUSE'
    await setActiveHub(hubId)
  }

  function returnToRegionControlTower(): void {
    selectedSlotId.value = null
    selectedSlotScreenPos.value = null
    orderPoolOpen.value = false
    selectedHubId.value = activeHubId.value
    viewLevel.value = 'L1_REGION'
  }

  function selectRegionPack(regionId: ActiveRegionId): void {
    if (regionId === 'us-default') {
      activeRegionId.value = 'jp-default'
      notifyToast('RegionPack 接口已预留北美扩展位，当前保持日本全境运行')
      return
    }
    activeRegionId.value = 'jp-default'
  }

  function selectHub(hubId: string | null): void {
    selectedHubId.value = hubId
    if (hubId === null) {
      selectedHubScreenPos.value = null
    }
  }

  function updateHubProjection(projection: ScreenAnchorProjection | null): void {
    selectedHubScreenPos.value = projection
  }

  async function refreshBenchmark(): Promise<void> {
    if (!client) {
      return
    }
    const res = await client.runBenchmark({
      kind: 'picking',
      hubId: activeHubId.value,
      waveId: activeWave.value?.waveId,
    })
    if (res.kind === 'picking') {
      benchmarkResult.value = res.report
    }
  }

  async function setActiveHub(hubId: string): Promise<void> {
    if (!HUB_MAP.has(hubId)) {
      return
    }
    activeHubId.value = hubId
    selectedHubId.value = hubId
    selectedSlotId.value = null
    selectedSlotScreenPos.value = null
    lastReSlotReport.value = null

    if (!client || !isInitialized.value) {
      return
    }
    const state = await client.getHubState(hubId)
    applyHubViewState(state)
    await refreshBenchmark()
    if (analyticsDrawerOpen.value) {
      await refreshSlottingBenchmark()
    }
  }

  async function setScenarioPreset(preset: ScenarioPresetUi): Promise<void> {
    scenarioPreset.value = preset
    if (!client || !isInitialized.value) {
      return
    }
    await client.setPolicy({ stressPreset: preset })
    // Advance 3 immediate steps so demand drift / heavy surge shows rapidly
    for (let i = 0; i < 3; i += 1) {
      await client.step(15)
    }
    const state = await client.getHubState(activeHubId.value)
    applyHubViewState(state)
    await refreshBenchmark()
    if (analyticsDrawerOpen.value) {
      await refreshSlottingBenchmark()
    }
    await persistSnapshotNow()

    const presetDesc =
      preset === 'promo-drift'
        ? '社区大促需求漂移（冷门 C 类突发 8.5× 爆单）'
        : preset === 'industrial-surge'
          ? '工业重货集中出库（L1 底层重货高压测试）'
          : '常规工作日稳态基线'
    notifyToast(`已切换压力场景：${presetDesc}`)
  }

  async function setPickingAlgorithm(algo: PickingAlgorithm): Promise<void> {
    pickingAlgorithm.value = algo
    if (!client || !isInitialized.value) {
      return
    }
    await client.setPolicy({ pickingAlgorithm: algo })
    await refreshBenchmark()
    await persistSnapshotNow()

    const algoNames: Record<PickingAlgorithm, string> = {
      's-shape': 'S-Shape 基准',
      return: 'Return 折返',
      'largest-gap': 'Largest Gap 最大间隙',
      'dp-optimal': 'DP 全局精确最优',
    }
    const comp = benchmarkResult.value?.results[algo]
    if (comp) {
      const distM = (comp.route.horizontalDistanceMm / 1000).toFixed(1)
      const uph = comp.route.estimatedUph.toFixed(0)
      const deltaPct = comp.distanceDeltaVsSShapePct
      const deltaTag =
        algo === 's-shape'
          ? '基准轨迹'
          : `较 S-Shape ${deltaPct > 0 ? '+' : ''}${deltaPct.toFixed(1)}%`
      notifyToast(`切换拣货算法：${algoNames[algo]}（${distM}m · ${deltaTag} · UPH ${uph}）`)
    } else {
      notifyToast(`切换拣货算法：${algoNames[algo]}`)
    }
  }

  async function setSlottingStrategy(strategy: SlottingStrategy): Promise<void> {
    slottingStrategy.value = strategy
    if (!client || !isInitialized.value) {
      return
    }
    await client.setPolicy({ slottingStrategy: strategy })
    await persistSnapshotNow()
  }

  async function createWaveNow(): Promise<void> {
    if (!client || !isInitialized.value) {
      return
    }
    isBusy.value = true
    try {
      let wave = await client.createWave(activeHubId.value)
      if (wave === null) {
        // Advance brief burst to generate fresh orders if pool is momentarily empty
        for (let i = 0; i < 5; i += 1) {
          await client.step(15)
        }
        wave = await client.createWave(activeHubId.value)
      }
      const state = await client.getHubState(activeHubId.value)
      applyHubViewState(state)
      await refreshBenchmark()
      await persistSnapshotNow()
      if (wave) {
        const uph = benchmarkResult.value?.results[pickingAlgorithm.value].route.estimatedUph
        const uphSuffix = uph ? ` · 预计 UPH ${uph.toFixed(0)}` : ''
        notifyToast(`已新建波次 ${wave.waveId}（${wave.stops.length} 个拣货点${uphSuffix}）`)
      } else {
        notifyToast(`${activeHubId.value} 暂无待分配订单，已尝试推进需求流`)
      }
    } finally {
      isBusy.value = false
    }
  }

  async function triggerReSlot(): Promise<void> {
    if (!client || !isInitialized.value) {
      return
    }
    isBusy.value = true
    try {
      const report = await client.triggerReslot(activeHubId.value)
      const state = await client.getHubState(activeHubId.value)
      applyHubViewState(state)
      lastReSlotReport.value = report
      await refreshBenchmark()
      await refreshSlottingBenchmark()
      await persistSnapshotNow()
      const beforePct = (report.beforeGoldenZoneHitRate * 100).toFixed(1)
      const afterPct = (report.afterGoldenZoneHitRate * 100).toFixed(1)
      notifyToast(
        `${activeHubId.value} 3D 重排完成：搬移 ${report.moveCount} 托 · 黄金层命中 ${beforePct}% → ${afterPct}%`,
      )
    } finally {
      isBusy.value = false
    }
  }

  function togglePlay(): void {
    isPlaying.value = !isPlaying.value
    notifyToast(isPlaying.value ? '仿真已继续运行' : '仿真已暂停（按 Space 继续）')
  }

  function setSpeed(nextSpeed: SimPlaybackSpeed): void {
    if (speed.value === nextSpeed) {
      return
    }
    speed.value = nextSpeed
    notifyToast(`仿真倍速已切换为 ${nextSpeed}x`)
  }

  function toggleCameraMode(): void {
    cameraMode.value = cameraMode.value === 'perspective' ? 'ortho2d' : 'perspective'
    notifyToast(
      cameraMode.value === 'ortho2d'
        ? '视角已切换：2D 正交平面俯视'
        : '视角已切换：3D 建筑透视',
    )
  }

  function toggleCutaway(): void {
    cutawayEnabled.value = !cutawayEnabled.value
    notifyToast(cutawayEnabled.value ? '厂房建筑剖切：已开启' : '厂房建筑剖切：已闭合外壳')
  }

  function toggleLevel(level: RackLevel): void {
    const exists = visibleLevels.value.includes(level)
    if (exists) {
      // Keep at least one level visible
      if (visibleLevels.value.length <= 1) {
        notifyToast('至少保留 1 个可见货架层')
        return
      }
      visibleLevels.value = visibleLevels.value.filter((l) => l !== level)
    } else {
      visibleLevels.value = [...visibleLevels.value, level].sort((a, b) => a - b)
    }
    const activeStr = visibleLevels.value.map((l) => `L${l}`).join('/')
    notifyToast(`${exists ? '已隐藏' : '已显示'} L${level} 层 · 当前可见：${activeStr}`)
  }

  function setOverlayMode(mode: SlotOverlayMode): void {
    overlayMode.value = mode
    const label =
      mode === 'abc-heatmap'
        ? 'ABC 热力'
        : mode === 'weight-load'
          ? '承重负荷'
          : '占用实景'
    notifyToast(`货位图层已切换：${label}`)
  }

  function togglePerformanceMode(): void {
    performanceMode.value = !performanceMode.value
    notifyToast(
      performanceMode.value
        ? '极简性能模式：已开启（隐藏园区外景）'
        : '极简性能模式：已关闭（恢复园区外景）',
    )
  }

  function toggleBaselineRoute(): void {
    showBaselineRoute.value = !showBaselineRoute.value
    notifyToast(
      showBaselineRoute.value ? '已叠加 S-Shape 基准虚线轨' : '已隐藏 S-Shape 基准虚线轨',
    )
  }

  function selectSlot(slotId: SlotId | null): void {
    selectedSlotId.value = slotId
    if (slotId === null) {
      selectedSlotScreenPos.value = null
    }
  }

  function updateSlotProjection(projection: SlotScreenProjection | null): void {
    selectedSlotScreenPos.value = projection
  }

  function updateRenderTelemetry(nextFps: number, nextDrawCalls: number): void {
    fps.value = nextFps
    drawCalls.value = nextDrawCalls
  }

  function dispose(): void {
    stopLoop()
    if (toastTimer !== null) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    client?.dispose()
    client = null
    isInitialized.value = false
  }

  return {
    // State
    seed,
    scenarioPreset,
    slottingStrategy,
    pickingAlgorithm,
    isPlaying,
    speed,
    simTimeSeconds,
    isInitialized,
    isBusy,
    activeHubId,
    selectedHubId,
    viewLevel,
    activeRegionId,
    cameraMode,
    cutawayEnabled,
    visibleLevels,
    overlayMode,
    performanceMode,
    showBaselineRoute,
    selectedSlotId,
    selectedSlotScreenPos,
    selectedHubScreenPos,
    fps,
    drawCalls,
    analyticsDrawerOpen,
    algorithmModalOpen,
    commandPaletteOpen,
    orderPoolOpen,
    lastSavedAtIso,
    restoredFromArchive,
    statusToast,
    hubTopology,
    hubSlots,
    skuVelocity,
    pendingOrders,
    activeWave,
    recentWaves,
    kpi,
    hubTelemetry,
    activeArcs,
    orderPulseHistory,
    benchmarkResult,
    slottingBenchmarkResult,
    lastReSlotReport,
    stateRevision,

    // Getters
    hubs,
    activeHubConfig,
    activeHubKpi,
    selectedSlot,
    selectedSlotSku,
    activeWaveCount,
    selectedHubConfig,
    selectedHubTelemetry,
    networkAvgUtilization,
    networkInTransitCount,
    networkSlaComplianceRate,
    getSkuById,

    // Actions
    initSimulation,
    resetScenario,
    clearLocalArchiveOnly,
    drillDownToHub,
    returnToRegionControlTower,
    selectRegionPack,
    selectHub,
    updateHubProjection,
    refreshBenchmark,
    refreshSlottingBenchmark,
    importSnapshotFromText,
    triggerExportSnapshotJson,
    triggerExportOutboundOrdersJson,
    triggerExportInventoryCsv,
    triggerExportWaveCsv,
    triggerExportBenchmarkCsv,
    openAnalyticsDrawer,
    closeAnalyticsDrawer,
    toggleAnalyticsDrawer,
    setAlgorithmModalOpen,
    setCommandPaletteOpen,
    setOrderPoolOpen,
    toggleOrderPool,
    notifyToast,
    setActiveHub,
    setScenarioPreset,
    setPickingAlgorithm,
    setSlottingStrategy,
    createWaveNow,
    triggerReSlot,
    togglePlay,
    setSpeed,
    toggleCameraMode,
    toggleCutaway,
    toggleLevel,
    setOverlayMode,
    togglePerformanceMode,
    toggleBaselineRoute,
    selectSlot,
    updateSlotProjection,
    updateRenderTelemetry,
    dispose,
  }
})
