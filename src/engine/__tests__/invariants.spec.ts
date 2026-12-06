import { describe, expect, it } from 'vitest'
import { JP_REGION_PACK } from '@/data/regionJp'
import {
  LEVEL_SPECS,
  computePickActionSeconds,
  formatSlotId,
  parseSlotId,
} from '@/engine/constants'
import { planPickingRoute } from '@/engine/picking'
import { SeededPrng } from '@/engine/prng'
import { WmsSimulator } from '@/engine/simulator'
import { canSlotAccommodate, reSlotWarehouse } from '@/engine/slotting'
import {
  buildWarehouseTopology,
  generateWarehouseSlots,
  getAisleClearwayXBounds,
  getRackBankZBounds,
  getRackObstacles,
  isSegmentWalkable,
} from '@/engine/topology'
import type {
  PickingAlgorithm,
  RackLevel,
  RouteResult,
  SkuDefinition,
  SlotState,
  WarehouseTopology,
  WaveStop,
} from '@/engine/types'

const ALL_ALGORITHMS: readonly PickingAlgorithm[] = [
  's-shape',
  'return',
  'largest-gap',
  'dp-optimal',
]

function assertSlotCapacityCaps(
  slots: readonly SlotState[],
  skuById: ReadonlyMap<string, SkuDefinition>,
): void {
  for (const slot of slots) {
    const levelSpec = LEVEL_SPECS[slot.address.level]
    expect(slot.onHandQty).toBeGreaterThanOrEqual(0)
    expect(slot.availableQty).toBeGreaterThanOrEqual(0)
    expect(slot.reservedQty).toBeGreaterThanOrEqual(0)
    expect(slot.onHandQty).toBe(slot.availableQty + slot.reservedQty)
    expect(slot.currentWeightKg).toBeLessThanOrEqual(levelSpec.maxWeightKg + 1e-6)
    expect(slot.currentWeightKg).toBeLessThanOrEqual(slot.maxWeightKg + 1e-6)
    expect(slot.currentVolumeMm3).toBeLessThanOrEqual(slot.maxVolumeMm3)

    if (slot.skuId !== null) {
      const sku = skuById.get(slot.skuId)
      expect(sku).toBeDefined()
      if (sku) {
        expect(slot.onHandQty).toBeLessThanOrEqual(sku.unitsPerPallet)
      }
    } else {
      expect(slot.onHandQty).toBe(0)
      expect(slot.currentWeightKg).toBe(0)
      expect(slot.currentVolumeMm3).toBe(0)
    }
  }
}

function assertRouteWalkableAndComplete(
  route: RouteResult,
  expectedStops: readonly WaveStop[],
  topology: WarehouseTopology,
): void {
  // 1. Every consecutive segment must pass strict walkable corridor check
  expect(route.waypoints.length).toBeGreaterThanOrEqual(1)
  let manualManhattanMm = 0
  for (let i = 1; i < route.waypoints.length; i += 1) {
    const prev = route.waypoints[i - 1]!
    const curr = route.waypoints[i]!
    const walkable = isSegmentWalkable(prev, curr, topology)
    expect(
      walkable,
      `Algorithm ${route.algorithm} illegal segment (${prev.xMm},${prev.zMm}) -> (${curr.xMm},${curr.zMm})`,
    ).toBe(true)
    manualManhattanMm += Math.abs(curr.xMm - prev.xMm) + Math.abs(curr.zMm - prev.zMm)
  }

  // 2. Reported horizontalDistanceMm must exactly equal sum of waypoint segment lengths
  expect(route.horizontalDistanceMm).toBe(manualManhattanMm)

  // 3. Route starts and ends at packing depot
  const firstWp = route.waypoints[0]!
  const lastWp = route.waypoints[route.waypoints.length - 1]!
  expect(firstWp.xMm).toBe(topology.packingDepotMm.xMm)
  expect(firstWp.zMm).toBe(topology.frontCrossAisleCenterZMm)
  expect(lastWp.xMm).toBe(topology.packingDepotMm.xMm)
  expect(lastWp.zMm).toBe(topology.frontCrossAisleCenterZMm)

  // 4. Exact 100% bijection over all target stops
  expect(route.orderedStops.length).toBe(expectedStops.length)
  const expectedKeys = expectedStops
    .map((s) => `${s.stopIndex}:${s.orderId}:${s.lineId}:${s.slotId}`)
    .sort()
  const actualKeys = route.orderedStops
    .map((s) => `${s.stopIndex}:${s.orderId}:${s.lineId}:${s.slotId}`)
    .sort()
  expect(actualKeys).toEqual(expectedKeys)
}

function makeDeterministicStops(
  topology: WarehouseTopology,
  count: number,
  seed: number,
): WaveStop[] {
  const prng = new SeededPrng(seed)
  const stops: WaveStop[] = []
  const baysPerAisle = topology.baysPerSide * 2

  for (let i = 0; i < count; i += 1) {
    const aisle = prng.nextInt(1, topology.aisleCount)
    const bay = prng.nextInt(1, baysPerAisle)
    const level = prng.nextInt(1, topology.levelCount) as RackLevel
    const slotId = formatSlotId(aisle, bay, level)
    const address = parseSlotId(slotId)
    const quantity = prng.nextInt(1, 4)

    stops.push({
      stopIndex: i,
      slotId,
      address,
      orderId: `TEST-ORD-${Math.floor(i / 3) + 1}`,
      lineId: `TEST-LINE-${i + 1}`,
      skuId: `SKU-A0${(i % 8) + 1}`,
      quantity,
      weightKg: quantity * 5,
      level,
      verticalSeconds: LEVEL_SPECS[level].verticalAccessSeconds,
      pickActionSeconds: computePickActionSeconds(quantity),
    })
  }
  return stops
}

describe('Milestone 1: Hard-Constraint Invariants', () => {
  const skuById = new Map<string, SkuDefinition>(
    JP_REGION_PACK.skuCatalog.map((s) => [s.skuId, s]),
  )

  it('Invariant 1 & 2: preserves exact network inventory conservation and slot weight/volume caps over 220 steps', () => {
    const sim = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: 'jp-invariants-220-steps',
      stressPreset: 'normal-workday',
      slottingStrategy: 'abc-golden-zone',
      pickingAlgorithm: 'dp-optimal',
      enableSplitSourcing: true,
    })

    // Initial audit
    expect(sim.getSlots().length).toBe(1872)
    assertSlotCapacityCaps(sim.getSlots(), skuById)
    expect(sim.getInventoryConservationReport().isConserved).toBe(true)

    for (let stepIdx = 1; stepIdx <= 220; stepIdx += 1) {
      if (stepIdx === 75) {
        sim.setPolicy({ stressPreset: 'promo-drift' })
      }
      if (stepIdx === 120) {
        const reslotTyo = sim.triggerReslot('JP-TYO')
        const reslotOsa = sim.triggerReslot('JP-OSA')
        expect(reslotTyo.updatedSlots.length).toBe(768)
        expect(reslotOsa.updatedSlots.length).toBe(480)
        assertSlotCapacityCaps(sim.getSlots('JP-TYO'), skuById)
        assertSlotCapacityCaps(sim.getSlots('JP-OSA'), skuById)
      }
      if (stepIdx === 155) {
        sim.setPolicy({ stressPreset: 'industrial-heavy' })
      }

      sim.step(15)

      // Strict inventory conservation checked on EVERY SINGLE STEP
      const report = sim.getInventoryConservationReport()
      expect(report.hasNegativeValues, `Negative inventory at step ${stepIdx}`).toBe(false)
      expect(report.isConserved, `Conservation drift at step ${stepIdx}`).toBe(true)
      for (const entry of report.entries) {
        expect(entry.delta, `SKU ${entry.skuId} delta at step ${stepIdx}`).toBe(0)
        expect(entry.lhsExpectedTotal).toBeGreaterThanOrEqual(0)
        expect(entry.rhsActualTotal).toBeGreaterThanOrEqual(0)
      }

      if (stepIdx % 10 === 0 || stepIdx === 220) {
        assertSlotCapacityCaps(sim.getSlots(), skuById)
      }
    }

    // Ensure simulation performed substantial real multi-hub work (not vacuous)
    const finalKpi = sim.getKpi()
    const transfers = sim.getTransfers()
    const waves = sim.getWaves()

    expect(finalKpi.totalOrdersCreated).toBeGreaterThan(50)
    expect(finalKpi.totalOrdersShipped).toBeGreaterThan(15)
    expect(waves.length).toBeGreaterThan(5)
    expect(transfers.some((t) => t.sourceType === 'INTER_HUB_TRANSFER')).toBe(true)
    expect(transfers.some((t) => t.sourceType === 'SUPPLIER_PO')).toBe(true)

    // Verify all generated live simulator waves are 100% walkable
    for (const wave of waves) {
      if (wave.routeResult !== null) {
        assertRouteWalkableAndComplete(wave.routeResult, wave.stops, sim.getTopology(wave.hubId))
      }
    }

    // Export schema checks
    const snapshot = sim.exportSnapshot()
    expect(snapshot.schemaVersion).toBe('wms-snapshot-v1')
    expect(snapshot.slots.length).toBe(1872)

    const outbound = sim.exportOutboundOrders()
    expect(outbound.schemaVersion).toBe('outbound-orders-v1')
    expect(outbound.orders.length).toBe(finalKpi.totalOrdersCreated)
    const firstOrder = outbound.orders[0]!
    expect(firstOrder.items[0]!.lengthMm).toBeGreaterThan(0)
    expect(firstOrder.items[0]!.unitWeightKg).toBeGreaterThan(0)
  })

  it('Invariant 2 (unit cap check): heavy industrial pallet strictly restricted to L1 floor limit', () => {
    const tyo = buildWarehouseTopology('JP-TYO', {
      aisleCount: 8,
      baysPerSide: 12,
      levelCount: 4,
    })
    const slots = generateWarehouseSlots('JP-TYO', tyo)
    const heavyPump = skuById.get('SKU-H03')! // 620 kg/unit -> 2 units = 1240 kg

    const l1 = slots.find((s) => s.address.level === 1)!
    const l2 = slots.find((s) => s.address.level === 2)!
    const l3 = slots.find((s) => s.address.level === 3)!
    const l4 = slots.find((s) => s.address.level === 4)!

    expect(canSlotAccommodate(l1, heavyPump, 2)).toBe(true) // 1240 <= 1500
    expect(canSlotAccommodate(l2, heavyPump, 2)).toBe(false) // 1240 > 1000
    expect(canSlotAccommodate(l3, heavyPump, 2)).toBe(false) // 1240 > 800
    expect(canSlotAccommodate(l4, heavyPump, 2)).toBe(false) // 1240 > 600
    expect(canSlotAccommodate(l4, heavyPump, 1)).toBe(false) // 620 > 600
    expect(canSlotAccommodate(l3, heavyPump, 1)).toBe(true) // 620 <= 800
  })

  it('Invariant 3: isSegmentWalkable rejects rack penetrations, diagonal moves, and 200mm flue gaps', () => {
    const tyo = buildWarehouseTopology('JP-TYO', {
      aisleCount: 8,
      baysPerSide: 12,
      levelCount: 4,
    })
    const a1 = getAisleClearwayXBounds(tyo, 1)
    const a2 = getAisleClearwayXBounds(tyo, 2)
    const rackBank = getRackBankZBounds(tyo)
    const midRackZ = Math.round((rackBank.minZMm + rackBank.maxZMm) / 2)
    const firstRack = getRackObstacles(tyo)[0]!

    // Valid aisle & cross-aisle segments
    expect(
      isSegmentWalkable(
        { xMm: a1.centerXMm, zMm: tyo.frontCrossAisleCenterZMm },
        { xMm: a1.centerXMm, zMm: tyo.backCrossAisleCenterZMm },
        tyo,
      ),
    ).toBe(true)
    expect(
      isSegmentWalkable(
        { xMm: a1.centerXMm, zMm: tyo.frontCrossAisleCenterZMm },
        { xMm: tyo.packingDepotMm.xMm, zMm: tyo.frontCrossAisleCenterZMm },
        tyo,
      ),
    ).toBe(true)

    // Invalid: horizontal cut straight across racks between Aisle 1 and Aisle 2
    expect(
      isSegmentWalkable(
        { xMm: a1.centerXMm, zMm: midRackZ },
        { xMm: a2.centerXMm, zMm: midRackZ },
        tyo,
      ),
    ).toBe(false)

    // Invalid: diagonal cut
    expect(
      isSegmentWalkable(
        { xMm: a1.centerXMm, zMm: tyo.frontCrossAisleCenterZMm },
        { xMm: a2.centerXMm, zMm: tyo.backCrossAisleCenterZMm },
        tyo,
      ),
    ).toBe(false)

    // Invalid: point/segment inside rack footprint
    expect(
      isSegmentWalkable(
        { xMm: firstRack.minXMm + 200, zMm: midRackZ },
        { xMm: firstRack.minXMm + 200, zMm: midRackZ + 500 },
        tyo,
      ),
    ).toBe(false)

    // Invalid: sneaking through 200mm back-to-back flue gap between Aisle 1 Right rack and Aisle 2 Left rack
    const a1RightRack = getRackObstacles(tyo).find((r) => r.aisle === 1 && r.side === 'R')!
    const flueCenterX = a1RightRack.maxXMm + 100
    expect(
      isSegmentWalkable(
        { xMm: flueCenterX, zMm: tyo.frontCrossAisleCenterZMm },
        { xMm: flueCenterX, zMm: tyo.backCrossAisleCenterZMm },
        tyo,
      ),
    ).toBe(false)
  })

  it('Invariant 3 & 4: all 4 picking algorithms are 100% walkable, 100% stop-covering, and dp-optimal strictly <= all heuristics', () => {
    const topologies: readonly WarehouseTopology[] = [
      buildWarehouseTopology('JP-TYO', { aisleCount: 8, baysPerSide: 12, levelCount: 4 }),
      buildWarehouseTopology('JP-NGO', { aisleCount: 4, baysPerSide: 10, levelCount: 3 }),
    ]

    const stopCounts = [1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24]
    let strictImprovementCount = 0

    for (const topology of topologies) {
      for (let idx = 0; idx < stopCounts.length; idx += 1) {
        const stopCount = stopCounts[idx]!
        const stops = makeDeterministicStops(topology, stopCount, 9001 + idx * 97 + topology.aisleCount)
        const routes = new Map<PickingAlgorithm, RouteResult>()

        for (const algorithm of ALL_ALGORITHMS) {
          const route = planPickingRoute({
            hubId: topology.hubId,
            waveId: `TEST-${topology.hubId}-${stopCount}`,
            topology,
            stops,
            algorithm,
          })
          assertRouteWalkableAndComplete(route, stops, topology)
          routes.set(algorithm, route)
        }

        const sShape = routes.get('s-shape')!
        const ret = routes.get('return')!
        const gap = routes.get('largest-gap')!
        const dp = routes.get('dp-optimal')!

        expect(dp.horizontalDistanceMm).toBeLessThanOrEqual(sShape.horizontalDistanceMm)
        expect(dp.horizontalDistanceMm).toBeLessThanOrEqual(ret.horizontalDistanceMm)
        expect(dp.horizontalDistanceMm).toBeLessThanOrEqual(gap.horizontalDistanceMm)
        expect(dp.totalSeconds).toBeLessThanOrEqual(sShape.totalSeconds + 1e-9)
        expect(dp.totalSeconds).toBeLessThanOrEqual(ret.totalSeconds + 1e-9)
        expect(dp.totalSeconds).toBeLessThanOrEqual(gap.totalSeconds + 1e-9)

        if (
          dp.horizontalDistanceMm < sShape.horizontalDistanceMm ||
          dp.horizontalDistanceMm < ret.horizontalDistanceMm
        ) {
          strictImprovementCount += 1
        }
      }
    }

    expect(strictImprovementCount).toBeGreaterThan(10)
  })

  it('Re-Slotting under promo-drift improves golden-zone hit rate, lowers pick time, and conserves all SKU units', () => {
    const sim = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: 'promo-drift-reslot-check',
      stressPreset: 'normal-workday',
      slottingStrategy: 'abc-golden-zone',
      pickingAlgorithm: 'dp-optimal',
    })

    // Simulate surging demand on former C-class drifted SKUs (SKU-C01..C04 currently sitting in L3/L4 rear)
    const beforeSlots = sim.getSlots('JP-TYO')
    const driftedVelocity: Record<string, number> = {
      'SKU-C01': 120,
      'SKU-C02': 110,
      'SKU-C03': 100,
      'SKU-C04': 95,
      'SKU-A01': 35,
      'SKU-A02': 30,
    }

    const plan = reSlotWarehouse({
      hubId: 'JP-TYO',
      topology: sim.getTopology('JP-TYO'),
      slots: beforeSlots,
      skuCatalog: skuById,
      skuVelocityMap: driftedVelocity,
    })

    expect(plan.moveCount).toBeGreaterThan(0)
    expect(plan.afterGoldenZoneHitRate).toBeGreaterThan(plan.beforeGoldenZoneHitRate)
    expect(plan.afterEstimatedSeconds).toBeLessThan(plan.beforeEstimatedSeconds)
    assertSlotCapacityCaps(plan.updatedSlots, skuById)

    // Verify exact per-SKU unit conservation before vs after Re-Slotting
    const countBySku = (list: readonly SlotState[]): Map<string, number> => {
      const m = new Map<string, number>()
      for (const s of list) {
        if (s.skuId !== null && s.onHandQty > 0) {
          m.set(s.skuId, (m.get(s.skuId) ?? 0) + s.onHandQty)
        }
      }
      return m
    }
    expect(countBySku(plan.updatedSlots)).toEqual(countBySku(beforeSlots))

    // Fair benchmark APIs return coverage-aware KPIs
    const pickBench = sim.runPickingBenchmark('JP-TYO')
    expect(pickBench.results['dp-optimal'].route.horizontalDistanceMm).toBeLessThanOrEqual(
      pickBench.results['s-shape'].route.horizontalDistanceMm,
    )
    expect(pickBench.coverage.fulfillmentRate).toBeGreaterThanOrEqual(0)
    expect(pickBench.coverage.fulfillmentRate).toBeLessThanOrEqual(1)

    const slotBench = sim.runSlottingBenchmark('JP-TYO')
    expect(slotBench.evaluations['abc-golden-zone'].goldenZoneHitRate).toBeGreaterThan(
      slotBench.evaluations['random-empty'].goldenZoneHitRate,
    )
  })

  it('Invariant 5: identical seed produces bit-for-bit deterministic simulation snapshots, KPIs, and benchmarks', () => {
    const runScenario = (seed: string) => {
      const sim = new WmsSimulator({
        regionPack: JP_REGION_PACK,
        seed,
        stressPreset: 'normal-workday',
        slottingStrategy: 'abc-golden-zone',
        pickingAlgorithm: 'dp-optimal',
      })

      for (let i = 1; i <= 200; i += 1) {
        if (i === 100) {
          sim.setPolicy({ stressPreset: 'promo-drift', pickingAlgorithm: 'largest-gap' })
        }
        if (i === 140) {
          sim.triggerReslot('JP-TYO')
        }
        sim.step(15)
      }

      return {
        snapshot: sim.exportSnapshot(),
        outbound: sim.exportOutboundOrders(),
        benchmark: sim.runPickingBenchmark('JP-TYO'),
      }
    }

    const runA = runScenario('jp-deterministic-seed-2026')
    const runB = runScenario('jp-deterministic-seed-2026')

    expect(runA.snapshot).toEqual(runB.snapshot)
    expect(runA.outbound).toEqual(runB.outbound)
    expect(runA.benchmark).toEqual(runB.benchmark)

    // Verify PRNG state export/restore exact match
    const p1 = new SeededPrng('state-check')
    for (let i = 0; i < 15; i += 1) {
      p1.next()
    }
    const savedState = p1.getState()
    const p2 = SeededPrng.fromState(savedState)
    const seq1 = Array.from({ length: 10 }, () => p1.next())
    const seq2 = Array.from({ length: 10 }, () => p2.next())
    expect(seq1).toEqual(seq2)
  })

  it('Snapshot round-trip: exportSnapshot -> restoreSnapshot preserves exact inventory conservation over 60 subsequent steps', () => {
    const simOriginal = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: 'snapshot-roundtrip-2026',
      stressPreset: 'promo-drift',
      slottingStrategy: 'abc-golden-zone',
      pickingAlgorithm: 'dp-optimal',
    })

    for (let i = 0; i < 60; i += 1) {
      simOriginal.step(15)
    }
    const snapshot = simOriginal.exportSnapshot()
    expect(snapshot.schemaVersion).toBe('wms-snapshot-v1')
    expect(snapshot.conservationLedger).toBeDefined()

    const simRestored = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: snapshot.seed,
    })
    simRestored.restoreSnapshot(snapshot)

    expect(simRestored.getSimTimeSeconds()).toBe(simOriginal.getSimTimeSeconds())
    expect(simRestored.getSlots()).toEqual(simOriginal.getSlots())
    expect(simRestored.getInventoryConservationReport().isConserved).toBe(true)

    for (let i = 0; i < 60; i += 1) {
      simRestored.step(15)
      const report = simRestored.getInventoryConservationReport()
      expect(report.isConserved).toBe(true)
      expect(report.hasNegativeValues).toBe(false)
    }
  })

  it('Snapshot archival bound: caps archived completed waves/inbounds/transfers while preserving non-colliding IDs & conservation after restore', () => {
    const sim = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: 'snapshot-archival-bound-2026',
      stressPreset: 'promo-drift',
      slottingStrategy: 'abc-golden-zone',
      pickingAlgorithm: 'dp-optimal',
    })

    for (let i = 0; i < 320; i += 1) {
      sim.step(20)
    }

    const snapshot = sim.exportSnapshot()
    const completedWavesInSnap = snapshot.waves.filter((w) => w.status === 'COMPLETED').length
    const storedInboundsInSnap = snapshot.inboundShipments.filter((ib) => ib.status === 'STORED').length
    const archivedTransfersInSnap = snapshot.transfers.filter(
      (t) => t.status === 'RECEIVED' || t.status === 'ARRIVED',
    ).length

    expect(completedWavesInSnap).toBeLessThanOrEqual(40)
    expect(storedInboundsInSnap).toBeLessThanOrEqual(60)
    expect(archivedTransfersInSnap).toBeLessThanOrEqual(60)
    expect(snapshot.kpiHistory.length).toBeLessThanOrEqual(120)

    const restored = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: snapshot.seed,
    })
    restored.restoreSnapshot(snapshot)

    for (let i = 0; i < 40; i += 1) {
      restored.step(20)
    }
    const waveIds = restored.getWaves().map((w) => w.waveId)
    expect(new Set(waveIds).size).toBe(waveIds.length)
    expect(restored.getInventoryConservationReport().isConserved).toBe(true)
  })
})
