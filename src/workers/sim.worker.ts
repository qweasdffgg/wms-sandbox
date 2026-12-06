/**
 * Web Worker host running WmsSimulator off the UI main thread.
 * Uses a minimal WorkerGlobalScopeLike interface to remain 100% compatible with
 * tsconfig DOM libs without any `any` or `@ts-ignore`.
 */

import { JP_REGION_PACK } from '@/data/regionJp'
import { WmsSimulator } from '@/engine/simulator'
import type {
  HubNetworkTelemetry,
  NetworkCrossHubArc,
  WorkerCommandType,
  WorkerHubViewState,
  WorkerInitResult,
  WorkerRequest,
  WorkerResponse,
  WorkerResponsePayloadMap,
  WorkerStepResponse,
} from './protocol'

interface WorkerGlobalScopeLike {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage(message: WorkerResponse): void
}

const workerScope = self as unknown as WorkerGlobalScopeLike

let simulator: WmsSimulator | null = null

function requireSimulator(): WmsSimulator {
  if (simulator === null) {
    throw new Error('WmsSimulator not initialized. Send INIT before invoking simulation commands.')
  }
  return simulator
}

function replySuccess<T extends WorkerCommandType>(
  id: number,
  type: T,
  payload: WorkerResponsePayloadMap[T],
): void {
  const response: WorkerResponse = {
    id,
    ok: true,
    type,
    payload,
  } as WorkerResponse
  workerScope.postMessage(response)
}

function replyError(id: number, type: WorkerCommandType, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err)
  workerScope.postMessage({
    id,
    ok: false,
    type,
    error: message,
  })
}

function buildHubViewState(sim: WmsSimulator, hubId: string): WorkerHubViewState {
  const topology = sim.getTopology(hubId)
  const slots = sim.getSlots(hubId)
  const hubWaves = sim.getWaves(hubId)
  const inProgressWaves = hubWaves.filter((w) => w.status === 'IN_PROGRESS')
  const activeWave =
    inProgressWaves.length > 0
      ? (inProgressWaves[inProgressWaves.length - 1] ?? null)
      : hubWaves.length > 0
        ? (hubWaves[hubWaves.length - 1] ?? null)
        : null

  const recentWaves = hubWaves.slice(-12).reverse()

  const allOrders = sim.getOrders()
  const hubOrders = allOrders.filter(
    (o) => o.primaryHubId === hubId || o.fulfillingHubIds.includes(hubId),
  )
  const activeOrders = hubOrders.filter((o) => o.status !== 'SHIPPED' && o.status !== 'CANCELLED')
  const recentShipped = hubOrders.filter((o) => o.status === 'SHIPPED').slice(-15)
  const pendingOrders = [...activeOrders.slice(-45), ...recentShipped].reverse()

  const skuVelocity: Record<string, number> = {}
  for (const rec of sim.getInventoryRecords()) {
    if (rec.hubId === hubId) {
      skuVelocity[rec.skuId] = rec.rollingVelocity
    }
  }

  const allTransfers = sim.getTransfers()
  const kpi = sim.getKpi()
  const simTime = sim.getSimTimeSeconds()

  // Aggregate per-hub L1 control tower telemetry across all 5 hubs
  const hubTelemetry: Record<string, HubNetworkTelemetry> = {}
  for (const hubCfg of JP_REGION_PACK.hubs) {
    const hId = hubCfg.hubId
    const hKpi = kpi.perHub[hId]
    const util = hKpi?.slotUtilizationRatio ?? 0
    const relatedOrders = allOrders.filter(
      (o) => o.primaryHubId === hId || o.fulfillingHubIds.includes(hId),
    )
    const pendingCount = relatedOrders.filter(
      (o) => o.status !== 'SHIPPED' && o.status !== 'CANCELLED',
    ).length
    let breached = 0
    for (const o of relatedOrders) {
      if (o.status === 'SHIPPED') {
        if (o.completedAtSimSeconds !== null && o.completedAtSimSeconds > o.slaDeadlineSimSeconds) {
          breached += 1
        }
      } else if (o.status !== 'CANCELLED' && simTime > o.slaDeadlineSimSeconds) {
        breached += 1
      }
    }
    const slaComplianceRate =
      relatedOrders.length > 0 ? Math.max(0, 1 - breached / relatedOrders.length) : 1

    let inBound = 0
    let outBound = 0
    for (const t of allTransfers) {
      if (t.status !== 'IN_TRANSIT') {
        continue
      }
      if (t.toHubId === hId) inBound += 1
      if (t.fromHubId === hId) outBound += 1
    }

    const loadStatus: 'normal' | 'busy' | 'critical' =
      util >= 0.8 || pendingCount >= 18 || slaComplianceRate < 0.85
        ? 'critical'
        : util >= 0.62 || pendingCount >= 9
          ? 'busy'
          : 'normal'

    hubTelemetry[hId] = {
      hubId: hId,
      slotUtilizationRatio: util,
      pendingOrderCount: pendingCount,
      slaComplianceRate,
      inTransitInboundCount: inBound,
      inTransitOutboundCount: outBound,
      loadStatus,
    }
  }

  // Build active L1 inter-hub Bezier arcs (in-transit transfers + recent split-order support)
  const activeArcs: NetworkCrossHubArc[] = []
  const arcDedup = new Set<string>()

  for (const t of allTransfers) {
    if (
      t.sourceType === 'INTER_HUB_TRANSFER' &&
      t.fromHubId !== null &&
      t.status === 'IN_TRANSIT'
    ) {
      const key = `transfer:${t.fromHubId}->${t.toHubId}`
      if (!arcDedup.has(key)) {
        arcDedup.add(key)
        activeArcs.push({
          arcId: t.transferId,
          fromHubId: t.fromHubId,
          toHubId: t.toHubId,
          kind: 'transfer',
          quantity: t.quantity,
          label: `${t.fromHubId} → ${t.toHubId} · 调拨补货`,
        })
      }
    }
  }

  // Recent cross-hub split / fallback orders rendered as urgent orange support arcs
  const recentOrders = allOrders.slice(-60)
  for (const o of recentOrders) {
    if (!o.isSplitOrder) {
      continue
    }
    for (const fHub of o.fulfillingHubIds) {
      if (fHub === o.primaryHubId) {
        continue
      }
      const key = `urgent:${fHub}->${o.primaryHubId}`
      if (!arcDedup.has(key)) {
        arcDedup.add(key)
        activeArcs.push({
          arcId: `URG-${o.orderId}-${fHub}`,
          fromHubId: fHub,
          toHubId: o.primaryHubId,
          kind: 'urgent-support',
          quantity: o.lines.reduce((acc, l) => acc + l.requestedQty, 0),
          label: `${fHub} → ${o.primaryHubId} · 跨区支援`,
        })
      }
    }
  }

  return {
    hubId,
    topology,
    slots,
    activeWave,
    recentWaves,
    pendingOrders,
    transfers: allTransfers.slice(-40),
    skuVelocity,
    kpi,
    simTimeSeconds: simTime,
    hubTelemetry,
    activeArcs,
  }
}

workerScope.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const request = event.data

  try {
    switch (request.type) {
      case 'INIT': {
        const { seed, stressPreset, slottingStrategy, pickingAlgorithm, enableSplitSourcing } =
          request.payload
        simulator = new WmsSimulator({
          regionPack: JP_REGION_PACK,
          seed,
          stressPreset,
          slottingStrategy,
          pickingAlgorithm,
          enableSplitSourcing,
        })
        const kpi = simulator.getKpi()
        const result: WorkerInitResult = {
          regionId: JP_REGION_PACK.regionId,
          hubCount: JP_REGION_PACK.hubs.length,
          totalSlots: simulator.getSlots().length,
          policy: simulator.getPolicy(),
          kpi,
        }
        replySuccess(request.id, 'INIT', result)
        return
      }

      case 'STEP': {
        const sim = requireSimulator()
        const stepResult = sim.step(request.payload.deltaSeconds)
        const response: WorkerStepResponse =
          request.payload.activeHubId !== undefined
            ? {
                ...stepResult,
                hubState: buildHubViewState(sim, request.payload.activeHubId),
              }
            : stepResult
        replySuccess(request.id, 'STEP', response)
        return
      }

      case 'GET_HUB_STATE': {
        const sim = requireSimulator()
        const hubState = buildHubViewState(sim, request.payload.hubId)
        replySuccess(request.id, 'GET_HUB_STATE', hubState)
        return
      }

      case 'CREATE_WAVE': {
        const sim = requireSimulator()
        const wave = sim.createWave(request.payload.hubId, request.payload.maxOrders)
        replySuccess(request.id, 'CREATE_WAVE', wave)
        return
      }

      case 'RUN_BENCHMARK': {
        const sim = requireSimulator()
        if (request.payload.kind === 'picking') {
          const report = sim.runPickingBenchmark(request.payload.hubId, request.payload.waveId)
          replySuccess(request.id, 'RUN_BENCHMARK', { kind: 'picking', report })
        } else {
          const report = sim.runSlottingBenchmark(request.payload.hubId)
          replySuccess(request.id, 'RUN_BENCHMARK', { kind: 'slotting', report })
        }
        return
      }

      case 'TRIGGER_RESLOT': {
        const sim = requireSimulator()
        const plan = sim.triggerReslot(request.payload.hubId)
        replySuccess(request.id, 'TRIGGER_RESLOT', plan)
        return
      }

      case 'SET_POLICY': {
        const sim = requireSimulator()
        sim.setPolicy(request.payload)
        replySuccess(request.id, 'SET_POLICY', sim.getPolicy())
        return
      }

      case 'EXPORT_SNAPSHOT': {
        const sim = requireSimulator()
        const snapshot = sim.exportSnapshot(request.payload?.exportedAtIso)
        replySuccess(request.id, 'EXPORT_SNAPSHOT', snapshot)
        return
      }

      case 'RESTORE_SNAPSHOT': {
        if (simulator === null) {
          simulator = new WmsSimulator({
            regionPack: JP_REGION_PACK,
            seed: request.payload.snapshot.seed,
            stressPreset: request.payload.snapshot.stressPreset,
            slottingStrategy: request.payload.snapshot.slottingStrategy,
            pickingAlgorithm: request.payload.snapshot.pickingAlgorithm,
            enableSplitSourcing: request.payload.snapshot.enableSplitSourcing,
          })
        }
        simulator.restoreSnapshot(request.payload.snapshot)
        replySuccess(request.id, 'RESTORE_SNAPSHOT', {
          policy: simulator.getPolicy(),
          hubState: buildHubViewState(simulator, request.payload.activeHubId),
        })
        return
      }

      case 'EXPORT_OUTBOUND_ORDERS': {
        const sim = requireSimulator()
        const outbound = sim.exportOutboundOrders(request.payload?.exportedAtIso)
        replySuccess(request.id, 'EXPORT_OUTBOUND_ORDERS', outbound)
        return
      }
    }
  } catch (err: unknown) {
    replyError(request.id, request.type, err)
  }
}
