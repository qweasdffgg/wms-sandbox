/**
 * Millimeter-precision physical constants, rack level specifications,
 * operational timing parameters, and pure slot-addressing utilities.
 *
 * STRICT DECOUPLING RULE:
 * 100% pure TypeScript — zero imports of three, echarts, vue, or DOM APIs.
 */

import type {
  HubRackSpec,
  LevelPhysicalSpec,
  Millimeters,
  ParsedSlotAddress,
  RackLevel,
  RackSide,
  Seconds,
  SimSpeedMultiplier,
  SlotId,
  ZoneType,
} from './types'

// ---------------------------------------------------------------------------
// Schema & System Guardrails
// ---------------------------------------------------------------------------

export const WMS_SNAPSHOT_SCHEMA_VERSION = 'wms-snapshot-v1' as const
export const OUTBOUND_ORDERS_SCHEMA_VERSION = 'outbound-orders-v1' as const
export const UTF8_BOM = '\uFEFF' as const

export const MAX_SCENE_DRAW_CALLS = 15 as const
export const MIN_DESKTOP_VIEWPORT_PX = 1024 as const
export const TARGET_DESKTOP_VIEWPORT_PX = 1280 as const

// ---------------------------------------------------------------------------
// Warehouse Integer Millimeter Geometry Constants
// ---------------------------------------------------------------------------

export const RACK_SIDES_PER_AISLE = 2 as const
export const MAX_RACK_LEVEL: RackLevel = 4

export const RACK_DEPTH_MM: Millimeters = 1200
export const AISLE_WIDTH_MM: Millimeters = 2800
export const BACK_TO_BACK_GAP_MM: Millimeters = 200
export const AISLE_MODULE_WIDTH_MM: Millimeters =
  RACK_DEPTH_MM * RACK_SIDES_PER_AISLE + AISLE_WIDTH_MM // 5200 mm
export const AISLE_PITCH_MM: Millimeters =
  AISLE_MODULE_WIDTH_MM + BACK_TO_BACK_GAP_MM // 5400 mm

export const BAY_PITCH_MM: Millimeters = 1400
export const UPRIGHT_WIDTH_MM: Millimeters = 100
export const BEAM_HEIGHT_MM: Millimeters = 150
export const SLOT_INNER_WIDTH_MM: Millimeters = BAY_PITCH_MM - UPRIGHT_WIDTH_MM // 1300 mm
export const SLOT_INNER_DEPTH_MM: Millimeters = RACK_DEPTH_MM // 1200 mm

export const CROSS_AISLE_WIDTH_MM: Millimeters = 4000
export const PERIMETER_CLEARANCE_MM: Millimeters = 1000
export const ROOF_TRUSS_CLEARANCE_MM: Millimeters = 2400

// ---------------------------------------------------------------------------
// Five Functional Zones Ordered Along +X Flow Axis
// ---------------------------------------------------------------------------

export const ZONE_ORDER: readonly ZoneType[] = [
  'receiving',
  'staging',
  'storage',
  'packing',
  'shipping',
] as const

export const ZONE_DEFAULT_DEPTH_X_MM: Readonly<Record<Exclude<ZoneType, 'storage'>, Millimeters>> = {
  receiving: 10000,
  staging: 8000,
  packing: 9000,
  shipping: 10000,
} as const

// ---------------------------------------------------------------------------
// L1-L4 Vertical Rack Level Specifications (Strictly Locked to SPEC.md)
// ---------------------------------------------------------------------------

export const LEVEL_SPECS: Readonly<Record<RackLevel, LevelPhysicalSpec>> = {
  1: {
    level: 1,
    label: 'L1 Floor Heavy',
    role: 'heavy-floor',
    minYMm: 0,
    maxYMm: 1800,
    clearHeightMm: 1800 - BEAM_HEIGHT_MM, // 1650 mm
    maxWeightKg: 1500,
    verticalAccessSeconds: 2,
  },
  2: {
    level: 2,
    label: 'L2 Golden Zone',
    role: 'golden-zone',
    minYMm: 1800,
    maxYMm: 3400,
    clearHeightMm: 1600 - BEAM_HEIGHT_MM, // 1450 mm
    maxWeightKg: 1000,
    verticalAccessSeconds: 0,
  },
  3: {
    level: 3,
    label: 'L3 Mid-High',
    role: 'mid-high',
    minYMm: 3400,
    maxYMm: 5000,
    clearHeightMm: 1600 - BEAM_HEIGHT_MM, // 1450 mm
    maxWeightKg: 800,
    verticalAccessSeconds: 6,
  },
  4: {
    level: 4,
    label: 'L4 High Reserve',
    role: 'high-reserve',
    minYMm: 5000,
    maxYMm: 6600,
    clearHeightMm: 1600 - BEAM_HEIGHT_MM, // 1450 mm
    maxWeightKg: 600,
    verticalAccessSeconds: 11,
  },
} as const

export const ORDERED_LEVEL_SPECS: readonly LevelPhysicalSpec[] = [
  LEVEL_SPECS[1],
  LEVEL_SPECS[2],
  LEVEL_SPECS[3],
  LEVEL_SPECS[4],
] as const

export const GOLDEN_ZONE_LEVEL: RackLevel = 2

// ---------------------------------------------------------------------------
// Operational Speed, Pick Timing & Simulation Clock Constants
// ---------------------------------------------------------------------------

export const DEFAULT_HORIZONTAL_SPEED_MPS = 1.4
export const PICK_BASE_SECONDS: Seconds = 6
export const PICK_PER_UNIT_SECONDS: Seconds = 1.5
export const DEFAULT_SPLIT_ORDER_PENALTY_SECONDS: Seconds = 180

export const DEFAULT_SIM_TICK_SECONDS: Seconds = 1
export const SIM_SPEED_OPTIONS: readonly SimSpeedMultiplier[] = [0, 1, 5, 20] as const
export const DEFAULT_SIM_SEED = 20260401 as const

// ---------------------------------------------------------------------------
// Pure Slot Addressing & Capacity Utilities
// ---------------------------------------------------------------------------

export const SLOT_ID_PATTERN = /^A(\d{2})-B(\d{2})-L([1-4])$/

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatSlotId(aisle: number, bay: number, level: RackLevel): SlotId {
  if (!Number.isInteger(aisle) || aisle < 1 || aisle > 99) {
    throw new RangeError(`Aisle must be an integer in [1, 99], got ${aisle}`)
  }
  if (!Number.isInteger(bay) || bay < 1 || bay > 99) {
    throw new RangeError(`Bay must be an integer in [1, 99], got ${bay}`)
  }
  if (level !== 1 && level !== 2 && level !== 3 && level !== 4) {
    throw new RangeError(`Level must be 1, 2, 3, or 4, got ${String(level)}`)
  }
  return `A${pad2(aisle)}-B${pad2(bay)}-L${level}`
}

export function parseSlotId(raw: string): ParsedSlotAddress {
  const match = SLOT_ID_PATTERN.exec(raw)
  if (!match) {
    throw new Error(`Invalid SlotId "${raw}". Expected format A{02d}-B{02d}-L{1-4}.`)
  }
  const aisle = Number(match[1])
  const bay = Number(match[2])
  const levelNum = Number(match[3]) as RackLevel

  if (aisle < 1 || bay < 1) {
    throw new RangeError(`SlotId "${raw}" must use 1-based positive aisle and bay numbers.`)
  }

  const side: RackSide = bay % 2 === 1 ? 'L' : 'R'
  const bayColumn = Math.ceil(bay / RACK_SIDES_PER_AISLE)

  return {
    slotId: raw as SlotId,
    aisle,
    bay,
    side,
    bayColumn,
    level: levelNum,
  }
}

export function computeTotalSlotCount(spec: HubRackSpec): number {
  return spec.aisleCount * (spec.baysPerSide * RACK_SIDES_PER_AISLE) * spec.levelCount
}

export function computeSlotMaxVolumeMm3(level: RackLevel): number {
  return SLOT_INNER_WIDTH_MM * SLOT_INNER_DEPTH_MM * LEVEL_SPECS[level].clearHeightMm
}

export function computePickActionSeconds(quantity: number): Seconds {
  if (quantity <= 0) {
    return 0
  }
  return PICK_BASE_SECONDS + PICK_PER_UNIT_SECONDS * quantity
}

export function computeRouteTotalSeconds(
  horizontalDistanceMm: Millimeters,
  levelVerticalSeconds: readonly Seconds[],
  pickActionSeconds: readonly Seconds[],
  horizontalSpeedMps: number = DEFAULT_HORIZONTAL_SPEED_MPS,
): Seconds {
  const travelSeconds = horizontalDistanceMm / 1000 / horizontalSpeedMps
  const verticalSum = levelVerticalSeconds.reduce((acc, s) => acc + s, 0)
  const pickSum = pickActionSeconds.reduce((acc, s) => acc + s, 0)
  return travelSeconds + verticalSum + pickSum
}
