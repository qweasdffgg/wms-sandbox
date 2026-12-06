/**
 * Integer-millimeter warehouse 3D topology, rack geometry, slot generation,
 * and walkable corridor graph validation.
 *
 * STRICT DECOUPLING RULE:
 * 100% pure TypeScript — zero imports of three, echarts, vue, or DOM APIs.
 */

import {
  AISLE_MODULE_WIDTH_MM,
  AISLE_PITCH_MM,
  AISLE_WIDTH_MM,
  BACK_TO_BACK_GAP_MM,
  BAY_PITCH_MM,
  CROSS_AISLE_WIDTH_MM,
  LEVEL_SPECS,
  PERIMETER_CLEARANCE_MM,
  RACK_DEPTH_MM,
  RACK_SIDES_PER_AISLE,
  ROOF_TRUSS_CLEARANCE_MM,
  ZONE_DEFAULT_DEPTH_X_MM,
  computeSlotMaxVolumeMm3,
  computeTotalSlotCount,
  formatSlotId,
  parseSlotId,
} from './constants'
import type {
  BoundingBox3DMm,
  HubRackSpec,
  Millimeters,
  ParsedSlotAddress,
  PlanPointMm,
  Position3DMm,
  RackLevel,
  RackObstacleBounds,
  SlotState,
  WarehouseTopology,
  ZoneBounds,
} from './types'

export interface AisleClearwayBounds {
  readonly aisle: number
  readonly minXMm: Millimeters
  readonly maxXMm: Millimeters
  readonly centerXMm: Millimeters
}

export interface RackBankZBounds {
  readonly minZMm: Millimeters
  readonly maxZMm: Millimeters
}

export function buildWarehouseTopology(
  hubId: string,
  rackSpec: HubRackSpec,
): WarehouseTopology {
  const { aisleCount, baysPerSide, levelCount } = rackSpec
  if (!Number.isInteger(aisleCount) || aisleCount < 1) {
    throw new RangeError(`aisleCount must be a positive integer, got ${aisleCount}`)
  }
  if (!Number.isInteger(baysPerSide) || baysPerSide < 1) {
    throw new RangeError(`baysPerSide must be a positive integer, got ${baysPerSide}`)
  }

  const receivingMinX = 0
  const receivingMaxX = receivingMinX + ZONE_DEFAULT_DEPTH_X_MM.receiving // 10,000
  const stagingMinX = receivingMaxX
  const stagingMaxX = stagingMinX + ZONE_DEFAULT_DEPTH_X_MM.staging // 18,000

  const rackBlockWidthX =
    aisleCount * AISLE_MODULE_WIDTH_MM + Math.max(0, aisleCount - 1) * BACK_TO_BACK_GAP_MM
  const storageMinX = stagingMaxX
  const storageMaxX = storageMinX + PERIMETER_CLEARANCE_MM + rackBlockWidthX + PERIMETER_CLEARANCE_MM

  const packingMinX = storageMaxX
  const packingMaxX = packingMinX + ZONE_DEFAULT_DEPTH_X_MM.packing
  const shippingMinX = packingMaxX
  const shippingMaxX = shippingMinX + ZONE_DEFAULT_DEPTH_X_MM.shipping

  const frontCrossMinZ = PERIMETER_CLEARANCE_MM // 1,000
  const frontCrossMaxZ = frontCrossMinZ + CROSS_AISLE_WIDTH_MM // 5,000
  const frontCrossAisleCenterZMm = frontCrossMinZ + CROSS_AISLE_WIDTH_MM / 2 // 3,000

  const rackBankMinZ = frontCrossMaxZ // 5,000
  const rackBankMaxZ = rackBankMinZ + baysPerSide * BAY_PITCH_MM

  const backCrossMinZ = rackBankMaxZ
  const backCrossMaxZ = backCrossMinZ + CROSS_AISLE_WIDTH_MM
  const backCrossAisleCenterZMm = backCrossMinZ + CROSS_AISLE_WIDTH_MM / 2

  const totalDepthZMm = backCrossMaxZ + PERIMETER_CLEARANCE_MM
  const totalLengthXMm = shippingMaxX
  const clearHeightYMm = LEVEL_SPECS[levelCount].maxYMm + ROOF_TRUSS_CLEARANCE_MM

  const zones: readonly ZoneBounds[] = [
    {
      zone: 'receiving',
      label: 'Receiving',
      minXMm: receivingMinX,
      maxXMm: receivingMaxX,
      minZMm: 0,
      maxZMm: totalDepthZMm,
    },
    {
      zone: 'staging',
      label: 'Staging',
      minXMm: stagingMinX,
      maxXMm: stagingMaxX,
      minZMm: 0,
      maxZMm: totalDepthZMm,
    },
    {
      zone: 'storage',
      label: 'Storage',
      minXMm: storageMinX,
      maxXMm: storageMaxX,
      minZMm: 0,
      maxZMm: totalDepthZMm,
    },
    {
      zone: 'packing',
      label: 'Packing',
      minXMm: packingMinX,
      maxXMm: packingMaxX,
      minZMm: 0,
      maxZMm: totalDepthZMm,
    },
    {
      zone: 'shipping',
      label: 'Shipping',
      minXMm: shippingMinX,
      maxXMm: shippingMaxX,
      minZMm: 0,
      maxZMm: totalDepthZMm,
    },
  ]

  const stagingDepotMm: Position3DMm = {
    xMm: storageMinX - PERIMETER_CLEARANCE_MM,
    yMm: 0,
    zMm: frontCrossAisleCenterZMm,
  }

  const packingDepotMm: Position3DMm = {
    xMm: storageMaxX + PERIMETER_CLEARANCE_MM,
    yMm: 0,
    zMm: frontCrossAisleCenterZMm,
  }

  return {
    hubId,
    aisleCount,
    baysPerSide,
    levelCount,
    totalSlots: computeTotalSlotCount(rackSpec),
    totalLengthXMm,
    totalDepthZMm,
    clearHeightYMm,
    zones,
    stagingDepotMm,
    packingDepotMm,
    frontCrossAisleCenterZMm,
    backCrossAisleCenterZMm,
  }
}

export function getStorageZoneBounds(topology: WarehouseTopology): ZoneBounds {
  const storage = topology.zones.find((z) => z.zone === 'storage')
  if (!storage) {
    throw new Error(`WarehouseTopology "${topology.hubId}" is missing a storage zone.`)
  }
  return storage
}

export function getRackBankZBounds(topology: WarehouseTopology): RackBankZBounds {
  const minZMm = PERIMETER_CLEARANCE_MM + CROSS_AISLE_WIDTH_MM
  const maxZMm = minZMm + topology.baysPerSide * BAY_PITCH_MM
  return { minZMm, maxZMm }
}

export function getAisleClearwayXBounds(
  topology: WarehouseTopology,
  aisle: number,
): AisleClearwayBounds {
  if (!Number.isInteger(aisle) || aisle < 1 || aisle > topology.aisleCount) {
    throw new RangeError(
      `Aisle ${aisle} out of bounds [1, ${topology.aisleCount}] for hub ${topology.hubId}`,
    )
  }
  const storage = getStorageZoneBounds(topology)
  const blockStartX = storage.minXMm + PERIMETER_CLEARANCE_MM + (aisle - 1) * AISLE_PITCH_MM
  const minXMm = blockStartX + RACK_DEPTH_MM
  const maxXMm = minXMm + AISLE_WIDTH_MM
  const centerXMm = minXMm + AISLE_WIDTH_MM / 2
  return { aisle, minXMm, maxXMm, centerXMm }
}

export function getAisleCenterXMm(topology: WarehouseTopology, aisle: number): Millimeters {
  return getAisleClearwayXBounds(topology, aisle).centerXMm
}

export function getBayCenterZMm(topology: WarehouseTopology, bayColumn: number): Millimeters {
  if (!Number.isInteger(bayColumn) || bayColumn < 1 || bayColumn > topology.baysPerSide) {
    throw new RangeError(
      `Bay column ${bayColumn} out of bounds [1, ${topology.baysPerSide}] for hub ${topology.hubId}`,
    )
  }
  const rackBank = getRackBankZBounds(topology)
  return rackBank.minZMm + (bayColumn - 1) * BAY_PITCH_MM + BAY_PITCH_MM / 2
}

export function getSlotPickPointMm(
  topology: WarehouseTopology,
  address: ParsedSlotAddress,
): Position3DMm {
  return {
    xMm: getAisleCenterXMm(topology, address.aisle),
    yMm: 0,
    zMm: getBayCenterZMm(topology, address.bayColumn),
  }
}

export function getRackObstacles(topology: WarehouseTopology): readonly RackObstacleBounds[] {
  const storage = getStorageZoneBounds(topology)
  const rackBank = getRackBankZBounds(topology)
  const obstacles: RackObstacleBounds[] = []

  for (let aisle = 1; aisle <= topology.aisleCount; aisle += 1) {
    const blockStartX = storage.minXMm + PERIMETER_CLEARANCE_MM + (aisle - 1) * AISLE_PITCH_MM
    const leftMinX = blockStartX
    const leftMaxX = leftMinX + RACK_DEPTH_MM
    const rightMinX = leftMaxX + AISLE_WIDTH_MM
    const rightMaxX = rightMinX + RACK_DEPTH_MM

    obstacles.push({
      aisle,
      side: 'L',
      minXMm: leftMinX,
      maxXMm: leftMaxX,
      minZMm: rackBank.minZMm,
      maxZMm: rackBank.maxZMm,
    })
    obstacles.push({
      aisle,
      side: 'R',
      minXMm: rightMinX,
      maxXMm: rightMaxX,
      minZMm: rackBank.minZMm,
      maxZMm: rackBank.maxZMm,
    })
  }
  return obstacles
}

export function generateWarehouseSlots(hubId: string, topology: WarehouseTopology): SlotState[] {
  const storage = getStorageZoneBounds(topology)
  const rackBank = getRackBankZBounds(topology)
  const slots: SlotState[] = []
  const baysPerAisle = topology.baysPerSide * RACK_SIDES_PER_AISLE

  for (let aisle = 1; aisle <= topology.aisleCount; aisle += 1) {
    const blockStartX = storage.minXMm + PERIMETER_CLEARANCE_MM + (aisle - 1) * AISLE_PITCH_MM
    const leftMinX = blockStartX
    const leftMaxX = leftMinX + RACK_DEPTH_MM
    const rightMinX = leftMaxX + AISLE_WIDTH_MM
    const rightMaxX = rightMinX + RACK_DEPTH_MM

    for (let bay = 1; bay <= baysPerAisle; bay += 1) {
      const bayColumn = Math.ceil(bay / RACK_SIDES_PER_AISLE)
      const isLeft = bay % 2 === 1
      const minXMm = isLeft ? leftMinX : rightMinX
      const maxXMm = isLeft ? leftMaxX : rightMaxX
      const minZMm = rackBank.minZMm + (bayColumn - 1) * BAY_PITCH_MM
      const maxZMm = minZMm + BAY_PITCH_MM

      for (let levelNum = 1; levelNum <= topology.levelCount; levelNum += 1) {
        const level = levelNum as RackLevel
        const levelSpec = LEVEL_SPECS[level]
        const slotId = formatSlotId(aisle, bay, level)
        const address = parseSlotId(slotId)

        const boundsMm: BoundingBox3DMm = {
          minXMm,
          maxXMm,
          minYMm: levelSpec.minYMm,
          maxYMm: levelSpec.maxYMm,
          minZMm,
          maxZMm,
        }

        const centerMm: Position3DMm = {
          xMm: (minXMm + maxXMm) / 2,
          yMm: (levelSpec.minYMm + levelSpec.maxYMm) / 2,
          zMm: (minZMm + maxZMm) / 2,
        }

        slots.push({
          hubId,
          slotId,
          address,
          centerMm,
          boundsMm,
          maxWeightKg: levelSpec.maxWeightKg,
          maxVolumeMm3: computeSlotMaxVolumeMm3(level),
          skuId: null,
          onHandQty: 0,
          availableQty: 0,
          reservedQty: 0,
          currentWeightKg: 0,
          currentVolumeMm3: 0,
          status: 'empty',
          lastAccessSimSeconds: 0,
        })
      }
    }
  }

  return slots
}

function isXInAnyAisleClearway(xMm: Millimeters, topology: WarehouseTopology): boolean {
  for (let aisle = 1; aisle <= topology.aisleCount; aisle += 1) {
    const clearway = getAisleClearwayXBounds(topology, aisle)
    if (xMm > clearway.minXMm && xMm < clearway.maxXMm) {
      return true
    }
  }
  return false
}

function isRangeInsideSingleAisleClearway(
  minX: Millimeters,
  maxX: Millimeters,
  topology: WarehouseTopology,
): boolean {
  for (let aisle = 1; aisle <= topology.aisleCount; aisle += 1) {
    const clearway = getAisleClearwayXBounds(topology, aisle)
    if (minX > clearway.minXMm && maxX < clearway.maxXMm) {
      return true
    }
  }
  return false
}

export function isPointWalkable(p: PlanPointMm, topology: WarehouseTopology): boolean {
  if (
    p.xMm < 0 ||
    p.xMm > topology.totalLengthXMm ||
    p.zMm < 0 ||
    p.zMm > topology.totalDepthZMm
  ) {
    return false
  }

  const obstacles = getRackObstacles(topology)
  for (const rack of obstacles) {
    if (
      p.xMm >= rack.minXMm &&
      p.xMm <= rack.maxXMm &&
      p.zMm >= rack.minZMm &&
      p.zMm <= rack.maxZMm
    ) {
      return false
    }
  }

  // Reject points inside 200mm back-to-back flue gaps within the rack bank Z span
  const storage = getStorageZoneBounds(topology)
  const rackBank = getRackBankZBounds(topology)
  if (
    p.zMm >= rackBank.minZMm &&
    p.zMm <= rackBank.maxZMm &&
    p.xMm >= storage.minXMm + PERIMETER_CLEARANCE_MM &&
    p.xMm <= storage.maxXMm - PERIMETER_CLEARANCE_MM
  ) {
    return isXInAnyAisleClearway(p.xMm, topology)
  }

  return true
}

/**
 * Verifies that a movement segment from p1 to p2:
 * 1. Remains inside the warehouse floor bounds;
 * 2. Is strictly orthogonal (axis-aligned along X or Z, no diagonal cuts);
 * 3. Never intersects or grazes any rack AABB;
 * 4. Travels strictly along navigable picking aisles, front/back cross-aisles, or open zones.
 */
export function isSegmentWalkable(
  p1: PlanPointMm,
  p2: PlanPointMm,
  topology: WarehouseTopology,
): boolean {
  if (!isPointWalkable(p1, topology) || !isPointWalkable(p2, topology)) {
    return false
  }

  const dx = p2.xMm - p1.xMm
  const dz = p2.zMm - p1.zMm

  // Zero-length segment on a walkable point is valid
  if (dx === 0 && dz === 0) {
    return true
  }

  // Strictly forbid diagonal travel
  if (dx !== 0 && dz !== 0) {
    return false
  }

  const minX = Math.min(p1.xMm, p2.xMm)
  const maxX = Math.max(p1.xMm, p2.xMm)
  const minZ = Math.min(p1.zMm, p2.zMm)
  const maxZ = Math.max(p1.zMm, p2.zMm)

  // Strict AABB non-intersection against all rack faces
  const obstacles = getRackObstacles(topology)
  for (const rack of obstacles) {
    if (
      maxX >= rack.minXMm &&
      minX <= rack.maxXMm &&
      maxZ >= rack.minZMm &&
      minZ <= rack.maxZMm
    ) {
      return false
    }
  }

  const storage = getStorageZoneBounds(topology)
  const rackBank = getRackBankZBounds(topology)
  const frontCrossMinZ = PERIMETER_CLEARANCE_MM
  const frontCrossMaxZ = rackBank.minZMm
  const backCrossMinZ = rackBank.maxZMm
  const backCrossMaxZ = rackBank.maxZMm + CROSS_AISLE_WIDTH_MM

  if (dz === 0) {
    // Horizontal segment along X at fixed Z
    const z = p1.zMm
    const overlapsRackBlockX =
      maxX > storage.minXMm + PERIMETER_CLEARANCE_MM &&
      minX < storage.maxXMm - PERIMETER_CLEARANCE_MM

    if (overlapsRackBlockX) {
      const inFrontCross = z > frontCrossMinZ && z < frontCrossMaxZ
      const inBackCross = z > backCrossMinZ && z < backCrossMaxZ
      if (inFrontCross || inBackCross) {
        return true
      }
      // Inside rack bank Z span, horizontal shift is only legal within a single aisle clearway
      return isRangeInsideSingleAisleClearway(minX, maxX, topology)
    }
    return true
  }

  // Vertical segment along Z at fixed X
  const x = p1.xMm
  const overlapsRackBankZ = maxZ > rackBank.minZMm && minZ < rackBank.maxZMm
  const insideRackBlockX =
    x >= storage.minXMm + PERIMETER_CLEARANCE_MM && x <= storage.maxXMm - PERIMETER_CLEARANCE_MM

  if (overlapsRackBankZ && insideRackBlockX) {
    return isXInAnyAisleClearway(x, topology)
  }

  return true
}
