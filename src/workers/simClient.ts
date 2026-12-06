/**
 * Promise-based main-thread client wrapping the ES module simulation Web Worker.
 * Keeps all heavy simulation & OR computations off the UI thread.
 */

import type {
  OutboundOrdersV1,
  ReSlotPlanResult,
  Seconds,
  SimulationPolicy,
  Wave,
  WmsSnapshotV1,
} from '@/engine/types'
import type {
  WorkerBenchmarkRequest,
  WorkerBenchmarkResult,
  WorkerCommand,
  WorkerCommandType,
  WorkerHubViewState,
  WorkerInitPayload,
  WorkerInitResult,
  WorkerPolicyPatch,
  WorkerRequest,
  WorkerResponse,
  WorkerResponsePayloadMap,
  WorkerStepResponse,
} from './protocol'

interface PendingCall {
  readonly resolve: (value: WorkerResponsePayloadMap[WorkerCommandType]) => void
  readonly reject: (reason: Error) => void
}

export class SimClient {
  private readonly worker: Worker
  private readonly pending = new Map<number, PendingCall>()
  private nextRequestId = 1
  private disposed = false

  public constructor() {
    this.worker = new Worker(new URL('./sim.worker.ts', import.meta.url), {
      type: 'module',
    })

    this.worker.onmessage = (event: MessageEvent<WorkerResponse>): void => {
      const response = event.data
      const entry = this.pending.get(response.id)
      if (!entry) {
        return
      }
      this.pending.delete(response.id)
      if (response.ok) {
        entry.resolve(response.payload)
      } else {
        entry.reject(new Error(`[SimWorker:${response.type}] ${response.error}`))
      }
    }

    this.worker.onerror = (event: ErrorEvent): void => {
      const err = new Error(event.message || 'Unhandled Web Worker error')
      for (const [, entry] of this.pending) {
        entry.reject(err)
      }
      this.pending.clear()
    }
  }

  public init(payload: WorkerInitPayload = {}): Promise<WorkerInitResult> {
    return this.dispatch({ type: 'INIT', payload })
  }

  public step(deltaSeconds: Seconds, activeHubId?: string): Promise<WorkerStepResponse> {
    return this.dispatch({
      type: 'STEP',
      payload: activeHubId !== undefined ? { deltaSeconds, activeHubId } : { deltaSeconds },
    })
  }

  public getHubState(hubId: string): Promise<WorkerHubViewState> {
    return this.dispatch({ type: 'GET_HUB_STATE', payload: { hubId } })
  }

  public createWave(hubId: string, maxOrders?: number): Promise<Wave | null> {
    return this.dispatch({
      type: 'CREATE_WAVE',
      payload: maxOrders !== undefined ? { hubId, maxOrders } : { hubId },
    })
  }

  public runBenchmark(request: WorkerBenchmarkRequest): Promise<WorkerBenchmarkResult> {
    return this.dispatch({ type: 'RUN_BENCHMARK', payload: request })
  }

  public triggerReslot(hubId: string): Promise<ReSlotPlanResult> {
    return this.dispatch({ type: 'TRIGGER_RESLOT', payload: { hubId } })
  }

  public setPolicy(patch: WorkerPolicyPatch): Promise<SimulationPolicy> {
    return this.dispatch({ type: 'SET_POLICY', payload: patch })
  }

  public exportSnapshot(exportedAtIso?: string): Promise<WmsSnapshotV1> {
    return this.dispatch({
      type: 'EXPORT_SNAPSHOT',
      payload: exportedAtIso !== undefined ? { exportedAtIso } : undefined,
    })
  }

  public restoreSnapshot(
    snapshot: WmsSnapshotV1,
    activeHubId: string,
  ): Promise<{ readonly policy: SimulationPolicy; readonly hubState: WorkerHubViewState }> {
    return this.dispatch({
      type: 'RESTORE_SNAPSHOT',
      payload: { snapshot, activeHubId },
    })
  }

  public exportOutboundOrders(exportedAtIso?: string): Promise<OutboundOrdersV1> {
    return this.dispatch({
      type: 'EXPORT_OUTBOUND_ORDERS',
      payload: exportedAtIso !== undefined ? { exportedAtIso } : undefined,
    })
  }

  public dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    const err = new Error('SimClient disposed before worker response arrived')
    for (const [, entry] of this.pending) {
      entry.reject(err)
    }
    this.pending.clear()
    this.worker.terminate()
  }

  private dispatch<C extends WorkerCommand>(
    command: C,
  ): Promise<WorkerResponsePayloadMap[C['type']]> {
    if (this.disposed) {
      return Promise.reject(new Error('SimClient has already been disposed'))
    }
    const id = this.nextRequestId
    this.nextRequestId += 1

    const message: WorkerRequest = { ...command, id }
    return new Promise<WorkerResponsePayloadMap[C['type']]>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: WorkerResponsePayloadMap[WorkerCommandType]) => void,
        reject,
      })
      this.worker.postMessage(message)
    })
  }
}

export function createSimClient(): SimClient {
  return new SimClient()
}
