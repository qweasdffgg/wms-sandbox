/**
 * Zero-coupling browser export & import utilities:
 * - UTF-8 BOM CSV reports (Windows Excel Chinese-safe)
 * - wms-snapshot-v1.json full simulation snapshot export & validated import
 * - outbound-orders-v1.json downstream bin-packing/TMS contract export
 * - High-DPI PNG canvas viewport screenshot export
 */

import { LEVEL_SPECS, UTF8_BOM } from '@/engine/constants'
import type {
  OutboundOrdersV1,
  PickingAlgorithm,
  PickingBenchmarkReport,
  SkuDefinition,
  SlotState,
  SlottingBenchmarkReport,
  SlottingStrategy,
  Wave,
  WmsSnapshotV1,
} from '@/engine/types'
import { isValidSnapshotV1 } from '@/storage/persistence'

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return ''
  }
  const str = String(value)
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export function serializeUtf8BomCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | boolean | null | undefined)[])[],
): string {
  const lines: string[] = [headers.map(escapeCsvCell).join(',')]
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','))
  }
  return `${UTF8_BOM}${lines.join('\r\n')}\r\n`
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 1000)
}

export function buildInventoryAuditCsv(
  slots: readonly SlotState[],
  getSkuById: (skuId: string) => SkuDefinition | undefined,
): string {
  const headers = [
    '仓编码',
    '货位编码',
    '巷道',
    '排位列',
    '左右侧',
    '层高',
    '状态',
    'SKU编码',
    'SKU名称',
    'ABC分级',
    '在库件数',
    '可用件数',
    '锁定件数',
    '当前载重(kg)',
    '层限重(kg)',
    '载重占比(%)',
  ]

  const rows = slots.map((slot) => {
    const sku = slot.skuId ? getSkuById(slot.skuId) : undefined
    const weightPct =
      slot.maxWeightKg > 0 ? ((slot.currentWeightKg / slot.maxWeightKg) * 100).toFixed(1) : '0.0'
    return [
      slot.hubId,
      slot.slotId,
      `A${String(slot.address.aisle).padStart(2, '0')}`,
      slot.address.bayColumn,
      slot.address.side,
      `L${slot.address.level}`,
      slot.status,
      slot.skuId ?? '',
      sku?.name ?? '',
      sku?.abcClass ?? '',
      slot.onHandQty,
      slot.availableQty,
      slot.reservedQty,
      slot.currentWeightKg.toFixed(2),
      slot.maxWeightKg,
      weightPct,
    ]
  })

  return serializeUtf8BomCsv(headers, rows)
}

export function exportInventoryAuditCsv(
  hubId: string,
  slots: readonly SlotState[],
  getSkuById: (skuId: string) => SkuDefinition | undefined,
): void {
  const csv = buildInventoryAuditCsv(slots, getSkuById)
  triggerBlobDownload(
    new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
    `inventory-audit-${hubId}.csv`,
  )
}

export function buildWavePickingCsv(
  wave: Wave,
  getSkuById: (skuId: string) => SkuDefinition | undefined,
): string {
  const headers = [
    '拣选顺序',
    '波次号',
    '仓编码',
    '货位编码',
    '层高',
    '订单号',
    'SKU编码',
    'SKU名称',
    '拣选件数',
    '重量(kg)',
    '垂直惩罚耗时(s)',
    '拣选动作耗时(s)',
    '波次总水平距离(m)',
    '波次预估总耗时(s)',
  ]

  const orderedStops = wave.routeResult ? wave.routeResult.orderedStops : wave.stops
  const totalDistM = wave.routeResult ? (wave.routeResult.horizontalDistanceMm / 1000).toFixed(2) : '0.00'
  const totalSec = wave.routeResult ? wave.routeResult.totalSeconds.toFixed(2) : '0.00'

  const rows = orderedStops.map((stop, idx) => {
    const sku = getSkuById(stop.skuId)
    return [
      idx + 1,
      wave.waveId,
      wave.hubId,
      stop.slotId,
      `L${stop.level} (${LEVEL_SPECS[stop.level].label})`,
      stop.orderId,
      stop.skuId,
      sku?.name ?? '',
      stop.quantity,
      stop.weightKg.toFixed(2),
      stop.verticalSeconds,
      stop.pickActionSeconds.toFixed(1),
      totalDistM,
      totalSec,
    ]
  })

  return serializeUtf8BomCsv(headers, rows)
}

export function exportWavePickingCsv(
  wave: Wave,
  getSkuById: (skuId: string) => SkuDefinition | undefined,
): void {
  const csv = buildWavePickingCsv(wave, getSkuById)
  triggerBlobDownload(
    new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
    `wave-picking-${wave.waveId}.csv`,
  )
}

export function buildAlgorithmBenchmarkCsv(
  pickingReport: PickingBenchmarkReport | null,
  slottingReport: SlottingBenchmarkReport | null,
): string {
  const headers = [
    '评测维度',
    '策略/算法',
    '水平行走距离(m)',
    '垂直存取耗时(s)',
    '综合总耗时(s)',
    '预估UPH',
    '较S-Shape距离降幅(%)',
    '较S-Shape耗时降幅(%)',
    '黄金层命中率(%)',
    '完整履约率(%)',
    '缺货挂起数(Backorder)',
    'SLA违约数',
  ]

  const rows: (string | number)[][] = []

  if (pickingReport) {
    const algos: readonly PickingAlgorithm[] = ['s-shape', 'return', 'largest-gap', 'dp-optimal']
    for (const algo of algos) {
      const comp = pickingReport.results[algo]
      rows.push([
        `拣货路径 (${pickingReport.hubId}/${pickingReport.waveId})`,
        algo,
        (comp.route.horizontalDistanceMm / 1000).toFixed(2),
        comp.route.verticalTimeSeconds.toFixed(2),
        comp.route.totalSeconds.toFixed(2),
        comp.route.estimatedUph.toFixed(1),
        comp.distanceDeltaVsSShapePct.toFixed(2),
        comp.timeDeltaVsSShapePct.toFixed(2),
        '-',
        (pickingReport.coverage.fulfillmentRate * 100).toFixed(1),
        pickingReport.coverage.backorderCount,
        pickingReport.coverage.slaBreachCount,
      ])
    }
  }

  if (slottingReport) {
    const strategies: readonly SlottingStrategy[] = [
      'random-empty',
      'nearest-empty',
      'abc-golden-zone',
      'reslotting',
    ]
    for (const strat of strategies) {
      const ev = slottingReport.evaluations[strat]
      rows.push([
        `3D货位优化 (${slottingReport.hubId})`,
        strat,
        (ev.avgHorizontalDistanceMm / 1000).toFixed(2),
        ev.avgVerticalSeconds.toFixed(2),
        ev.totalEstimatedSeconds.toFixed(2),
        ev.estimatedUph.toFixed(1),
        '-',
        '-',
        (ev.goldenZoneHitRate * 100).toFixed(1),
        (ev.coverage.fulfillmentRate * 100).toFixed(1),
        ev.coverage.backorderCount,
        ev.coverage.slaBreachCount,
      ])
    }
  }

  return serializeUtf8BomCsv(headers, rows)
}

export function exportAlgorithmBenchmarkCsv(
  pickingReport: PickingBenchmarkReport | null,
  slottingReport: SlottingBenchmarkReport | null,
): void {
  const csv = buildAlgorithmBenchmarkCsv(pickingReport, slottingReport)
  triggerBlobDownload(
    new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
    'algorithm-benchmark.csv',
  )
}

export function exportSnapshotJson(snapshot: WmsSnapshotV1): void {
  const json = JSON.stringify(snapshot, null, 2)
  triggerBlobDownload(
    new Blob([json], { type: 'application/json;charset=utf-8;' }),
    'wms-snapshot-v1.json',
  )
}

export function exportOutboundOrdersJson(outbound: OutboundOrdersV1): void {
  const json = JSON.stringify(outbound, null, 2)
  triggerBlobDownload(
    new Blob([json], { type: 'application/json;charset=utf-8;' }),
    'outbound-orders-v1.json',
  )
}

export function parseAndValidateSnapshotJson(rawText: string): WmsSnapshotV1 {
  const parsed: unknown = JSON.parse(rawText)
  if (!isValidSnapshotV1(parsed)) {
    throw new Error('无效的快照文件格式：需要有效的 wms-snapshot-v1 JSON 契约。')
  }
  return parsed
}

export function exportCanvasPng(dataUrl: string, filename: string): void {
  const link = document.createElement('a')
  link.href = dataUrl
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}
