/**
 * Core domain types, state machines, algorithm contracts, and export schemas
 * for wms-sandbox.
 *
 * STRICT DECOUPLING RULE:
 * This module MUST remain 100% pure TypeScript with zero imports of
 * three, echarts, vue, or any DOM/browser-specific APIs.
 */

export type Millimeters = number
export type Kilograms = number
export type Seconds = number

export type RackLevel = 1 | 2 | 3 | 4
export type RackSide = 'L' | 'R'

/**
 * Canonical slot code format: A{02d}-B{02d}-L{d}, e.g. "A02-B05-L2".
 * Odd bay numbers denote left rack face ('L'); even bay numbers denote right rack face ('R').
 */
export type SlotId = `A${string}-B${string}-L${RackLevel}`

export interface ParsedSlotAddress {
  readonly slotId: SlotId
  readonly aisle: number
  readonly bay: number
  readonly side: RackSide
  readonly bayColumn: number
  readonly level: RackLevel
}

export interface Position3DMm {
  readonly xMm: Millimeters
  readonly yMm: Millimeters
  readonly zMm: Millimeters
}

export interface PlanPointMm {
  readonly xMm: Millimeters
  readonly zMm: Millimeters
}

export interface RackObstacleBounds {
  readonly aisle: number
  readonly side: RackSide
  readonly minXMm: Millimeters
  readonly maxXMm: Millimeters
  readonly minZMm: Millimeters
  readonly maxZMm: Millimeters
}

export interface Dimensions3DMm {
  readonly lengthMm: Millimeters
  readonly widthMm: Millimeters
  readonly heightMm: Millimeters
}

export interface BoundingBox3DMm {
  readonly minXMm: Millimeters
  readonly maxXMm: Millimeters
  readonly minYMm: Millimeters
  readonly maxYMm: Millimeters
  readonly minZMm: Millimeters
  readonly maxZMm: Millimeters
}

export interface GeoCoordinate {
  readonly lon: number
  readonly lat: number
}

export type ZoneType = 'receiving' | 'staging' | 'storage' | 'packing' | 'shipping'
export type HubTier = 'CDC' | 'RDC' | 'FDC'
export type AbcClass = 'A' | 'B' | 'C'

export type DemandProfileType =
  | 'cbd-tight-sla'
  | 'residential-fragmented'
  | 'industrial-heavy-pallet'
  | 'upstream-replenishment'

export type OutboundDemandProfile = Exclude<DemandProfileType, 'upstream-replenishment'>

export type StressPresetId = 'normal-workday' | 'promo-drift' | 'industrial-heavy'
export type StressPresetAlias = StressPresetId | 'normal' | 'industrial-surge'
export type SimSpeedMultiplier = 0 | 1 | 5 | 20

export interface StressPresetDefinition {
  readonly id: StressPresetId
  readonly alias: 'normal' | 'promo-drift' | 'industrial-surge'
  readonly name: string
  readonly description: string
  readonly orderRateMultiplier: number
  readonly profileMultipliers: Readonly<Record<OutboundDemandProfile, number>>
  readonly driftedSkuIds: readonly string[]
  readonly driftedSkuWeightMultiplier: number
  readonly heavyQtyMultiplier: number
}

export type LevelRole = 'heavy-floor' | 'golden-zone' | 'mid-high' | 'high-reserve'

export interface LevelPhysicalSpec {
  readonly level: RackLevel
  readonly label: string
  readonly role: LevelRole
  readonly minYMm: Millimeters
  readonly maxYMm: Millimeters
  readonly clearHeightMm: Millimeters
  readonly maxWeightKg: Kilograms
  readonly verticalAccessSeconds: Seconds
}

export interface ZoneBounds {
  readonly zone: ZoneType
  readonly label: string
  readonly minXMm: Millimeters
  readonly maxXMm: Millimeters
  readonly minZMm: Millimeters
  readonly maxZMm: Millimeters
}

export interface HubRackSpec {
  readonly aisleCount: number
  readonly baysPerSide: number
  readonly levelCount: RackLevel
}

export interface WarehouseTopology {
  readonly hubId: string
  readonly aisleCount: number
  readonly baysPerSide: number
  readonly levelCount: RackLevel
  readonly totalSlots: number
  readonly totalLengthXMm: Millimeters
  readonly totalDepthZMm: Millimeters
  readonly clearHeightYMm: Millimeters
  readonly zones: readonly ZoneBounds[]
  readonly stagingDepotMm: Position3DMm
  readonly packingDepotMm: Position3DMm
  readonly frontCrossAisleCenterZMm: Millimeters
  readonly backCrossAisleCenterZMm: Millimeters
}

export interface HubConfig {
  readonly hubId: string
  readonly name: string
  readonly nameEn: string
  readonly tier: HubTier
  readonly coordinates: GeoCoordinate
  readonly elevationM: number
  readonly rackSpec: HubRackSpec
  readonly upstreamHubIds: readonly string[]
  readonly dockCountInbound: number
  readonly dockCountOutbound: number
  readonly pickerCount: number
  readonly initialFillRatio: number
}

export interface CorridorLane {
  readonly fromHubId: string
  readonly toHubId: string
  readonly distanceKm: number
  readonly transitSeconds: Seconds
  readonly transportCostPerKg: number
}

export interface DemandNode {
  readonly nodeId: string
  readonly name: string
  readonly coordinates: GeoCoordinate
  readonly primaryHubId: string
  readonly fallbackHubIds: readonly string[]
  readonly profile: OutboundDemandProfile
  readonly baseOrderRatePerHour: number
  readonly slaWindowSeconds: Seconds
}

export interface RegionTerrainSpec {
  readonly bounds: {
    readonly minLon: number
    readonly maxLon: number
    readonly minLat: number
    readonly maxLat: number
  }
  readonly demGridWidth: number
  readonly demGridHeight: number
  readonly maxElevationM: number
  readonly demValues: readonly number[]
  readonly coastlines: readonly (readonly GeoCoordinate[])[]
}

export interface SkuDefinition {
  readonly skuId: string
  readonly name: string
  readonly category: string
  readonly abcClass: AbcClass
  readonly demandProfile: OutboundDemandProfile
  readonly dimensionsMm: Dimensions3DMm
  readonly unitWeightKg: Kilograms
  readonly unitsPerPallet: number
  readonly isHeavyPallet: boolean
  readonly ropQtyDefault: number
  readonly targetStockQtyDefault: number
  readonly unitValue: number
}

export interface RegionMapConfig {
  readonly center: readonly [number, number]
  readonly zoom: number
  readonly minZoom: number
  readonly maxZoom: number
  readonly maxBounds: readonly [readonly [number, number], readonly [number, number]]
  readonly cityFocusCenter: readonly [number, number]
  readonly cityFocusZoom: number
  /**
   * Clockwise polygon rings (GeoJSON `[lng, lat][]`) punched out of a global
   * ocean mask so only the active RegionPack country and its coastal waters show.
   */
  readonly maskHoles: readonly (readonly (readonly [number, number])[])[]
}

export interface RegionPack {
  readonly regionId: string
  readonly name: string
  readonly nameEn: string
  readonly currency: string
  readonly defaultSeed: number
  readonly mapConfig: RegionMapConfig
  readonly terrain: RegionTerrainSpec
  readonly hubs: readonly HubConfig[]
  readonly lanes: readonly CorridorLane[]
  readonly demandNodes: readonly DemandNode[]
  readonly skuCatalog: readonly SkuDefinition[]
  readonly stressPresets?: readonly StressPresetDefinition[]
}

export type SlotOccupancyStatus = 'empty' | 'partial' | 'full' | 'reserved' | 'blocked'

export interface SlotState {
  readonly hubId: string
  readonly slotId: SlotId
  readonly address: ParsedSlotAddress
  readonly centerMm: Position3DMm
  readonly boundsMm: BoundingBox3DMm
  readonly maxWeightKg: Kilograms
  readonly maxVolumeMm3: number
  readonly skuId: string | null
  /** Invariant: onHandQty === availableQty + reservedQty */
  readonly onHandQty: number
  readonly availableQty: number
  readonly reservedQty: number
  readonly currentWeightKg: Kilograms
  readonly currentVolumeMm3: number
  readonly status: SlotOccupancyStatus
  readonly lastAccessSimSeconds: Seconds
}

export interface InventoryRecord {
  readonly hubId: string
  readonly skuId: string
  readonly onHandQty: number
  readonly availableQty: number
  readonly reservedQty: number
  readonly stagingQty: number
  readonly packingQty: number
  readonly inTransitInboundQty: number
  readonly inTransitOutboundQty: number
  readonly ropQty: number
  readonly targetStockQty: number
  readonly rollingVelocity: number
  readonly dynamicAbcClass: AbcClass
}

export type InboundStatus =
  | 'ASN_CREATED'
  | 'DOCKED'
  | 'RECEIVING'
  | 'QC_STAGING'
  | 'PUTAWAY_ASSIGNED'
  | 'STORED'

export type OrderStatus =
  | 'CREATED'
  | 'SOURCED'
  | 'ALLOCATED'
  | 'WAVED'
  | 'PICKING'
  | 'PACKING'
  | 'STAGED_SHIPPING'
  | 'SHIPPED'
  | 'BACKORDERED'
  | 'CANCELLED'

export type WaveStatus = 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED'

export type TransferStatus =
  | 'PLANNED'
  | 'PICKING_SOURCE'
  | 'IN_TRANSIT'
  | 'ARRIVED'
  | 'RECEIVED'

export type ReplenishmentSourceType = 'INTER_HUB_TRANSFER' | 'SUPPLIER_PO'

export interface SlotAllocation {
  readonly hubId: string
  readonly slotId: SlotId
  readonly quantity: number
}

export interface OrderLine {
  readonly lineId: string
  readonly skuId: string
  readonly requestedQty: number
  readonly allocatedQty: number
  readonly pickedQty: number
  readonly allocations: readonly SlotAllocation[]
}

export interface Order {
  readonly orderId: string
  readonly demandNodeId: string
  readonly destinationName: string
  readonly destinationCoords: GeoCoordinate
  readonly profile: OutboundDemandProfile
  readonly createdAtSimSeconds: Seconds
  readonly slaDeadlineSimSeconds: Seconds
  readonly status: OrderStatus
  readonly primaryHubId: string
  readonly fulfillingHubIds: readonly string[]
  readonly isSplitOrder: boolean
  readonly splitPenaltyCost: number
  readonly lines: readonly OrderLine[]
  readonly completedAtSimSeconds: Seconds | null
}

export interface InboundShipment {
  readonly inboundId: string
  readonly hubId: string
  readonly sourceType: ReplenishmentSourceType
  readonly transferId: string | null
  readonly skuId: string
  readonly quantity: number
  readonly totalWeightKg: Kilograms
  readonly status: InboundStatus
  readonly assignedSlotId: SlotId | null
  readonly arrivedAtSimSeconds: Seconds
  readonly storedAtSimSeconds: Seconds | null
}

export interface TransferShipment {
  readonly transferId: string
  readonly sourceType: ReplenishmentSourceType
  readonly fromHubId: string | null
  readonly toHubId: string
  readonly skuId: string
  readonly quantity: number
  readonly totalWeightKg: Kilograms
  readonly status: TransferStatus
  readonly createdAtSimSeconds: Seconds
  readonly departedAtSimSeconds: Seconds | null
  readonly etaSimSeconds: Seconds
  readonly receivedAtSimSeconds: Seconds | null
}

export type SlottingStrategy =
  | 'random-empty'
  | 'nearest-empty'
  | 'abc-golden-zone'
  | 'reslotting'

export type SlottingStrategyInput = SlottingStrategy | 'random' | 'nearest' | 'abc-golden'

export type PickingAlgorithm = 's-shape' | 'return' | 'largest-gap' | 'dp-optimal'

export interface WaveStop {
  readonly stopIndex: number
  readonly slotId: SlotId
  readonly address: ParsedSlotAddress
  readonly orderId: string
  readonly lineId: string
  readonly skuId: string
  readonly quantity: number
  readonly weightKg: Kilograms
  readonly level: RackLevel
  readonly verticalSeconds: Seconds
  readonly pickActionSeconds: Seconds
}

export type RouteWaypointKind = 'depot' | 'cross-aisle' | 'aisle-entry' | 'pick-stop'

export interface RouteWaypoint {
  readonly xMm: Millimeters
  readonly yMm: Millimeters
  readonly zMm: Millimeters
  readonly kind: RouteWaypointKind
  readonly slotId?: SlotId
}

export interface RouteResult {
  readonly hubId: string
  readonly waveId: string
  readonly algorithm: PickingAlgorithm
  readonly orderedStops: readonly WaveStop[]
  readonly waypoints: readonly RouteWaypoint[]
  readonly horizontalDistanceMm: Millimeters
  readonly horizontalSpeedMps: number
  readonly horizontalTimeSeconds: Seconds
  readonly verticalTimeSeconds: Seconds
  readonly pickActionTimeSeconds: Seconds
  readonly totalSeconds: Seconds
  readonly emptyTravelDistanceMm: Millimeters
  readonly emptyTravelRatio: number
  readonly estimatedUph: number
  readonly aislesVisited: readonly number[]
  readonly computeTimeMs: number
}

export interface ReSlotMove {
  readonly fromSlotId: SlotId
  readonly toSlotId: SlotId
  readonly skuId: string
  readonly quantity: number
  readonly weightKg: Kilograms
  readonly fromLevel: RackLevel
  readonly toLevel: RackLevel
}

export interface ReSlotPlanResult {
  readonly hubId: string
  readonly moves: readonly ReSlotMove[]
  readonly moveCount: number
  readonly pinnedSlotCount: number
  readonly beforeGoldenZoneHitRate: number
  readonly afterGoldenZoneHitRate: number
  readonly beforeEstimatedSeconds: Seconds
  readonly afterEstimatedSeconds: Seconds
  readonly estimatedTimeReductionSeconds: Seconds
  readonly estimatedTimeReductionRatio: number
  readonly updatedSlots: readonly SlotState[]
}

export interface SimulationPolicy {
  readonly stressPreset: StressPresetId
  readonly slottingStrategy: SlottingStrategy
  readonly pickingAlgorithm: PickingAlgorithm
  readonly enableSplitSourcing: boolean
}

export interface SimulationStepResult {
  readonly simTimeSeconds: Seconds
  readonly ordersCreatedThisStep: number
  readonly ordersShippedThisStep: number
  readonly wavesCompletedThisStep: number
  readonly transfersTriggeredThisStep: number
  readonly kpi: SimulationKpi
}

export interface PickingAlgorithmComparison {
  readonly algorithm: PickingAlgorithm
  readonly route: RouteResult
  readonly distanceDeltaVsSShapePct: number
  readonly timeDeltaVsSShapePct: number
  readonly distanceDeltaVsReturnPct: number
  readonly timeDeltaVsReturnPct: number
}

export interface PickingBenchmarkReport {
  readonly hubId: string
  readonly waveId: string
  readonly stopCount: number
  readonly totalUnits: number
  readonly results: Readonly<Record<PickingAlgorithm, PickingAlgorithmComparison>>
  readonly coverage: {
    readonly fulfillmentRate: number
    readonly backorderCount: number
    readonly slaBreachCount: number
  }
}

export interface SlottingStrategyEvaluation {
  readonly strategy: SlottingStrategy
  readonly goldenZoneHitRate: number
  readonly avgHorizontalDistanceMm: Millimeters
  readonly avgVerticalSeconds: Seconds
  readonly totalEstimatedSeconds: Seconds
  readonly estimatedUph: number
  readonly moveCount: number
  readonly coverage: {
    readonly fulfillmentRate: number
    readonly backorderCount: number
    readonly slaBreachCount: number
  }
}

export interface SlottingBenchmarkReport {
  readonly hubId: string
  readonly evaluatedOrderCount: number
  readonly evaluatedLineCount: number
  readonly evaluations: Readonly<Record<SlottingStrategy, SlottingStrategyEvaluation>>
}

export interface SkuConservationEntry {
  readonly skuId: string
  readonly initialStock: number
  readonly cumulativeExternalReceived: number
  readonly cumulativeOutboundShipped: number
  readonly lhsExpectedTotal: number
  readonly totalAvailable: number
  readonly totalReserved: number
  readonly totalStaging: number
  readonly totalPacking: number
  readonly totalInterHubInTransit: number
  readonly rhsActualTotal: number
  readonly delta: number
}

export interface InventoryConservationReport {
  readonly simTimeSeconds: Seconds
  readonly isConserved: boolean
  readonly hasNegativeValues: boolean
  readonly entries: readonly SkuConservationEntry[]
}

export interface Wave {
  readonly waveId: string
  readonly hubId: string
  readonly status: WaveStatus
  readonly createdAtSimSeconds: Seconds
  readonly startedAtSimSeconds: Seconds | null
  readonly completedAtSimSeconds: Seconds | null
  readonly orderIds: readonly string[]
  readonly stops: readonly WaveStop[]
  readonly pickingAlgorithm: PickingAlgorithm
  readonly routeResult: RouteResult | null
  readonly totalWeightKg: Kilograms
  readonly totalUnits: number
}

export interface HubKpi {
  readonly hubId: string
  readonly totalSlots: number
  readonly occupiedSlots: number
  readonly slotUtilizationRatio: number
  readonly totalOnHandUnits: number
  readonly totalReservedUnits: number
  readonly goldenZoneHitRate: number
  readonly wavesCompleted: number
  readonly totalPickLinesAllocated: number
  readonly totalPickLinesCompleted: number
  readonly totalHorizontalDistanceMm: Millimeters
  readonly totalVerticalTimeSeconds: Seconds
  readonly totalPickActionSeconds: Seconds
  readonly totalWaveTimeSeconds: Seconds
}

export interface SimulationKpi {
  readonly simTimeSeconds: Seconds
  readonly totalOrdersCreated: number
  readonly totalOrdersShipped: number
  readonly backorderCount: number
  readonly slaBreachCount: number
  readonly splitOrderCount: number
  /** Complete fulfillment coverage ratio in [0, 1] */
  readonly fulfillmentRate: number
  readonly totalPickLinesAllocated: number
  readonly totalPickLinesCompleted: number
  readonly totalHorizontalDistanceMm: Millimeters
  readonly totalVerticalTimeSeconds: Seconds
  readonly totalPickActionSeconds: Seconds
  readonly totalWaveTimeSeconds: Seconds
  readonly avgSecondsPerPickLine: Seconds
  readonly avgMetersPerOrder: number
  readonly networkSlotUtilizationRatio: number
  readonly goldenZoneHitRate: number
  readonly inTransitTransferCount: number
  readonly activeBackorderUnits: number
  readonly perHub: Readonly<Record<string, HubKpi>>
}

export interface WmsConservationLedgerV1 {
  readonly initialStockBySku: Readonly<Record<string, number>>
  readonly cumulativeExternalReceivedBySku: Readonly<Record<string, number>>
  readonly cumulativeOutboundShippedBySku: Readonly<Record<string, number>>
}

export interface WmsSnapshotV1 {
  readonly schemaVersion: 'wms-snapshot-v1'
  readonly exportedAtIso: string
  readonly regionId: string
  readonly seed: number
  readonly prngState: number
  readonly simTimeSeconds: Seconds
  readonly stressPreset: StressPresetId
  readonly slottingStrategy: SlottingStrategy
  readonly pickingAlgorithm: PickingAlgorithm
  readonly enableSplitSourcing: boolean
  readonly slots: readonly SlotState[]
  readonly inventory: readonly InventoryRecord[]
  readonly inboundShipments: readonly InboundShipment[]
  readonly orders: readonly Order[]
  readonly waves: readonly Wave[]
  readonly transfers: readonly TransferShipment[]
  readonly kpi: SimulationKpi
  readonly kpiHistory: readonly SimulationKpi[]
  readonly conservationLedger?: WmsConservationLedgerV1
}

export interface OutboundOrderItemV1 {
  readonly lineId: string
  readonly skuId: string
  readonly skuName: string
  readonly quantity: number
  readonly lengthMm: Millimeters
  readonly widthMm: Millimeters
  readonly heightMm: Millimeters
  readonly unitWeightKg: Kilograms
  readonly totalWeightKg: Kilograms
}

export interface OutboundOrderRecordV1 {
  readonly orderId: string
  readonly originHubId: string
  readonly status: OrderStatus
  readonly profile: OutboundDemandProfile
  readonly createdAtSimSeconds: Seconds
  readonly slaDeadlineSimSeconds: Seconds
  readonly destination: {
    readonly nodeId: string
    readonly name: string
    readonly coordinates: GeoCoordinate
  }
  readonly items: readonly OutboundOrderItemV1[]
}

export interface OutboundOrdersV1 {
  readonly schemaVersion: 'outbound-orders-v1'
  readonly exportedAtIso: string
  readonly regionId: string
  readonly simTimeSeconds: Seconds
  readonly orders: readonly OutboundOrderRecordV1[]
}
