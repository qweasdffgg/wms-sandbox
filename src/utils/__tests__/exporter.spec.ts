import { describe, expect, it } from 'vitest'
import { JP_REGION_PACK } from '@/data/regionJp'
import { UTF8_BOM } from '@/engine/constants'
import { WmsSimulator } from '@/engine/simulator'
import {
  buildAlgorithmBenchmarkCsv,
  buildInventoryAuditCsv,
  buildWavePickingCsv,
  parseAndValidateSnapshotJson,
} from '@/utils/exporter'

describe('Milestone 4: Exporter UTF-8 BOM CSV & Snapshot Contract Validation', () => {
  const skuMap = new Map(JP_REGION_PACK.skuCatalog.map((s) => [s.skuId, s]))

  it('prepends UTF-8 BOM and produces structured inventory, wave, and benchmark CSVs', () => {
    const sim = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: 'exporter-check-2026',
    })
    for (let i = 0; i < 20; i += 1) {
      sim.step(15)
    }
    sim.createWave('JP-TYO')

    const invCsv = buildInventoryAuditCsv(sim.getSlots('JP-TYO'), (id) => skuMap.get(id))
    expect(invCsv.startsWith(UTF8_BOM)).toBe(true)
    expect(invCsv).toContain('货位编码')
    expect(invCsv).toContain('A01-B01-L1')

    const wave = sim.getWaves('JP-TYO')[0]!
    expect(wave).toBeDefined()
    const waveCsv = buildWavePickingCsv(wave, (id) => skuMap.get(id))
    expect(waveCsv.startsWith(UTF8_BOM)).toBe(true)
    expect(waveCsv).toContain('拣选顺序')
    expect(waveCsv).toContain(wave.waveId)

    const pickBench = sim.runPickingBenchmark('JP-TYO')
    const slotBench = sim.runSlottingBenchmark('JP-TYO')
    const benchCsv = buildAlgorithmBenchmarkCsv(pickBench, slotBench)
    expect(benchCsv.startsWith(UTF8_BOM)).toBe(true)
    expect(benchCsv).toContain('dp-optimal')
    expect(benchCsv).toContain('abc-golden-zone')
    expect(benchCsv).toContain('完整履约率(%)')
  })

  it('validates wms-snapshot-v1 JSON payloads and rejects malformed imports', () => {
    const sim = new WmsSimulator({
      regionPack: JP_REGION_PACK,
      seed: 'json-validate-2026',
    })
    sim.step(15)
    const raw = JSON.stringify(sim.exportSnapshot())
    const parsed = parseAndValidateSnapshotJson(raw)
    expect(parsed.schemaVersion).toBe('wms-snapshot-v1')
    expect(parsed.slots.length).toBe(1872)

    expect(() => parseAndValidateSnapshotJson('{"schemaVersion":"invalid"}')).toThrow()
  })
})
