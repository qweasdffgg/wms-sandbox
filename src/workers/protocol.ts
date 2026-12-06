/**
 * Strongly-typed request/response RPC protocol between main thread (SimClient)
 * and Web Worker host (sim.worker.ts). Zero `any`.
 */

import type {
  Order,
  OutboundOrdersV1,
  PickingAlgorithm,
  PickingBenchmarkReport,
  ReSlotPlanResult,
  Seconds,
  SimulationKpi,
  SimulationPolicy,
  SimulationStepResult,
  SlotState,
  SlottingBenchmarkReport,
  SlottingStrategyInput,
  StressPresetAlias,
  TransferShipment,
  WarehouseTopology,
  Wave,
  WmsSnapshotV1,
} from '@/engine/types'

export interface WorkerInitPayload {
  readonly regionId?: 'jp-default'
  readonly seed?: number | string
  readonly stressPreset?: StressPresetAlias
  readonly slottingStrategy?: SlottingStrategyInput
  readonly pickingAlgorithm?: PickingAlgorithm
  readonly enableSplitSourcing?: boolean
}

export interface WorkerInitResult {
  readonly regionId: string
  readonly hubCount: number
  readonly totalSlots: number
  readonly policy: SimulationPolicy
  readonly kpi: SimulationKpi
}

export interface WorkerPolicyPatch {
  readonly stressPreset?: StressPresetAlias
  readonly slottingStrategy?: SlottingStrategyInput
  readonly pickingAlgorithm?: PickingAlgorithm
  readonly enableSplitSourcing?: boolean
}

export type WorkerBenchmarkRequest =
  | { readonly kind: 'picking'; readonly hubId: string; readonly waveId?: string }
  | { readonly kind: 'slotting'; readonly hubId: string }

export type WorkerBenchmarkResult =
  | { readonly kind: 'picking'; readonly report: PickingBenchmarkReport }
  | { readonly kind: 'slotting'; readonly report: SlottingBenchmarkReport }

export interface HubNetworkTelemetry {
  readonly hubId: string
  readonly slotUtilizationRatio: number
  readonly pendingOrderCount: number
  readonly slaComplianceRate: number
  readonly inTransitInboundCount: number
  readonly inTransitOutboundCount: number
  readonly loadStatus: 'normal' | 'busy' | 'critical'
}

export interface NetworkCrossHubArc {
  readonly arcId: string
  readonly fromHubId: string
  readonly toHubId: string
  readonly kind: 'transfer' | 'urgent-support'
  readonly quantity: number
  readonly label: string
}

export interface WorkerHubViewState {
  readonly hubId: string
  readonly topology: WarehouseTopology
  readonly slots: readonly SlotState[]
  readonly activeWave: Wave | null
  readonly recentWaves: readonly Wave[]
  readonly pendingOrders: readonly Order[]
  readonly transfers: readonly TransferShipment[]
  readonly skuVelocity: Readonly<Record<string, number>>
  readonly kpi: SimulationKpi
  readonly simTimeSeconds: Seconds
  readonly hubTelemetry: Readonly<Record<string, HubNetworkTelemetry>>
  readonly activeArcs: readonly NetworkCrossHubArc[]
}

export interface WorkerStepResponse extends SimulationStepResult {
  readonly hubState?: WorkerHubViewState
}

export type WorkerCommand =
  | { readonly type: 'INIT'; readonly payload: WorkerInitPayload }
  | {
      readonly type: 'STEP'
      readonly payload: { readonly deltaSeconds: Seconds; readonly activeHubId?: string }
    }
  | { readonly type: 'GET_HUB_STATE'; readonly payload: { readonly hubId: string } }
  | {
      readonly type: 'CREATE_WAVE'
      readonly payload: { readonly hubId: string; readonly maxOrders?: number }
    }
  | { readonly type: 'RUN_BENCHMARK'; readonly payload: WorkerBenchmarkRequest }
  | { readonly type: 'TRIGGER_RESLOT'; readonly payload: { readonly hubId: string } }
  | { readonly type: 'SET_POLICY'; readonly payload: WorkerPolicyPatch }
  | { readonly type: 'EXPORT_SNAPSHOT'; readonly payload?: { readonly exportedAtIso?: string } }
  | {
      readonly type: 'RESTORE_SNAPSHOT'
      readonly payload: { readonly snapshot: WmsSnapshotV1; readonly activeHubId: string }
    }
  | {
      readonly type: 'EXPORT_OUTBOUND_ORDERS'
      readonly payload?: { readonly exportedAtIso?: string }
    }

export type WorkerRequest = WorkerCommand & { readonly id: number }

export type WorkerResponsePayloadMap = {
  INIT: WorkerInitResult
  STEP: WorkerStepResponse
  GET_HUB_STATE: WorkerHubViewState
  CREATE_WAVE: Wave | null
  RUN_BENCHMARK: WorkerBenchmarkResult
  TRIGGER_RESLOT: ReSlotPlanResult
  SET_POLICY: SimulationPolicy
  EXPORT_SNAPSHOT: WmsSnapshotV1
  RESTORE_SNAPSHOT: {
    readonly policy: SimulationPolicy
    readonly hubState: WorkerHubViewState
  }
  EXPORT_OUTBOUND_ORDERS: OutboundOrdersV1
}

export type WorkerCommandType = WorkerCommand['type']

export type WorkerSuccessResponse<T extends WorkerCommandType = WorkerCommandType> = {
  readonly id: number
  readonly ok: true
  readonly type: T
  readonly payload: WorkerResponsePayloadMap[T]
}

export interface WorkerErrorResponse {
  readonly id: number
  readonly ok: false
  readonly type: WorkerCommandType
  readonly error: string
}

export type WorkerResponse = WorkerSuccessResponse | WorkerErrorResponse
