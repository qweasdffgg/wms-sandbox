import { describe, expect, it } from 'vitest'
import {
  computePickActionSeconds,
  computeRouteTotalSeconds,
  computeSlotMaxVolumeMm3,
  computeTotalSlotCount,
  DEFAULT_HORIZONTAL_SPEED_MPS,
  formatSlotId,
  GOLDEN_ZONE_LEVEL,
  LEVEL_SPECS,
  ORDERED_LEVEL_SPECS,
  parseSlotId,
  ZONE_ORDER,
} from '@/engine/constants'
import type { HubRackSpec, RackLevel } from '@/engine/types'

describe('Milestone 0: Engine physical constants and addressing smoke suite', () => {
  it('enforces strictly monotonically decreasing max weight across L1-L4', () => {
    expect(ORDERED_LEVEL_SPECS.map((spec) => spec.level)).toEqual([1, 2, 3, 4])
    expect(ORDERED_LEVEL_SPECS.map((spec) => spec.maxWeightKg)).toEqual([1500, 1000, 800, 600])

    for (let i = 1; i < ORDERED_LEVEL_SPECS.length; i += 1) {
      const prev = ORDERED_LEVEL_SPECS[i - 1]!
      const curr = ORDERED_LEVEL_SPECS[i]!
      expect(curr.maxWeightKg).toBeLessThan(prev.maxWeightKg)
      expect(curr.minYMm).toBe(prev.maxYMm)
      expect(curr.maxYMm).toBeGreaterThan(curr.minYMm)
    }
  })

  it('locks L2 golden zone vertical access penalty to 0s and validates all level penalties', () => {
    expect(GOLDEN_ZONE_LEVEL).toBe(2)
    expect(LEVEL_SPECS[2].verticalAccessSeconds).toBe(0)
    expect(LEVEL_SPECS[1].verticalAccessSeconds).toBe(2)
    expect(LEVEL_SPECS[3].verticalAccessSeconds).toBe(6)
    expect(LEVEL_SPECS[4].verticalAccessSeconds).toBe(11)
  })

  it('round-trips SlotId formatting and parsing cleanly across left/right sides', () => {
    const cases: readonly {
      aisle: number
      bay: number
      level: RackLevel
      expectedId: string
      expectedSide: 'L' | 'R'
      expectedColumn: number
    }[] = [
      { aisle: 1, bay: 1, level: 1, expectedId: 'A01-B01-L1', expectedSide: 'L', expectedColumn: 1 },
      { aisle: 2, bay: 5, level: 2, expectedId: 'A02-B05-L2', expectedSide: 'L', expectedColumn: 3 },
      { aisle: 8, bay: 24, level: 4, expectedId: 'A08-B24-L4', expectedSide: 'R', expectedColumn: 12 },
      { aisle: 4, bay: 10, level: 3, expectedId: 'A04-B10-L3', expectedSide: 'R', expectedColumn: 5 },
    ]

    for (const sample of cases) {
      const encoded = formatSlotId(sample.aisle, sample.bay, sample.level)
      expect(encoded).toBe(sample.expectedId)

      const decoded = parseSlotId(encoded)
      expect(decoded.slotId).toBe(encoded)
      expect(decoded.aisle).toBe(sample.aisle)
      expect(decoded.bay).toBe(sample.bay)
      expect(decoded.side).toBe(sample.expectedSide)
      expect(decoded.bayColumn).toBe(sample.expectedColumn)
      expect(decoded.level).toBe(sample.level)

      const reEncoded = formatSlotId(decoded.aisle, decoded.bay, decoded.level)
      expect(reEncoded).toBe(encoded)
    }

    expect(() => parseSlotId('A00-B01-L1')).toThrow()
    expect(() => parseSlotId('A01-B01-L5')).toThrow()
    expect(() => parseSlotId('INVALID')).toThrow()
  })

  it('matches Japan default 5-hub total slot counts and 5-zone flow ordering', () => {
    const jpHubs: readonly { hubId: string; spec: HubRackSpec; expectedSlots: number }[] = [
      { hubId: 'JP-TYO', spec: { aisleCount: 8, baysPerSide: 12, levelCount: 4 }, expectedSlots: 768 },
      { hubId: 'JP-OSA', spec: { aisleCount: 6, baysPerSide: 10, levelCount: 4 }, expectedSlots: 480 },
      { hubId: 'JP-NGO', spec: { aisleCount: 4, baysPerSide: 10, levelCount: 3 }, expectedSlots: 240 },
      { hubId: 'JP-FUK', spec: { aisleCount: 4, baysPerSide: 8, levelCount: 3 }, expectedSlots: 192 },
      { hubId: 'JP-SPK', spec: { aisleCount: 4, baysPerSide: 8, levelCount: 3 }, expectedSlots: 192 },
    ]

    let networkTotal = 0
    for (const hub of jpHubs) {
      const slots = computeTotalSlotCount(hub.spec)
      expect(slots).toBe(hub.expectedSlots)
      networkTotal += slots
    }
    expect(networkTotal).toBe(1872)

    expect(ZONE_ORDER).toEqual(['receiving', 'staging', 'storage', 'packing', 'shipping'])
  })

  it('computes positive slot volume capacities and composite picking route seconds', () => {
    expect(computeSlotMaxVolumeMm3(1)).toBeGreaterThan(computeSlotMaxVolumeMm3(2))
    expect(computeSlotMaxVolumeMm3(2)).toBe(computeSlotMaxVolumeMm3(3))
    expect(computeSlotMaxVolumeMm3(3)).toBe(computeSlotMaxVolumeMm3(4))

    const horizontalDistanceMm = 28000 // 28 m -> 20 s at 1.4 m/s
    const verticalSeconds = [LEVEL_SPECS[2].verticalAccessSeconds, LEVEL_SPECS[4].verticalAccessSeconds] // 0 + 11
    const pickSeconds = [computePickActionSeconds(2), computePickActionSeconds(1)] // 9 + 7.5 = 16.5

    const total = computeRouteTotalSeconds(
      horizontalDistanceMm,
      verticalSeconds,
      pickSeconds,
      DEFAULT_HORIZONTAL_SPEED_MPS,
    )
    expect(total).toBeCloseTo(20 + 11 + 16.5, 6)
  })
})
