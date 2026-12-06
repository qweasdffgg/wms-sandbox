/**
 * Warehouse picking routing algorithms:
 * - s-shape (traversal baseline)
 * - return (front-return baseline)
 * - largest-gap (Hall 1993 heuristic)
 * - dp-optimal (exact Ratliff & Rosenthal 1983 multi-aisle DP + Hierholzer circuit)
 *
 * STRICT DECOUPLING RULE:
 * 100% pure TypeScript — zero imports of three, echarts, vue, or DOM APIs.
 */

import { DEFAULT_HORIZONTAL_SPEED_MPS, computeRouteTotalSeconds } from './constants'
import { getAisleCenterXMm, getBayCenterZMm } from './topology'
import type {
  Millimeters,
  PickingAlgorithm,
  RouteResult,
  RouteWaypoint,
  RouteWaypointKind,
  WarehouseTopology,
  WaveStop,
} from './types'

export interface PlanPickingRouteParams {
  readonly hubId: string
  readonly waveId: string
  readonly topology: WarehouseTopology
  readonly stops: readonly WaveStop[]
  readonly algorithm: PickingAlgorithm
  readonly horizontalSpeedMps?: number
}

interface PositionedStop {
  readonly stop: WaveStop
  readonly zMm: Millimeters
}

interface AisleGroup {
  readonly aisle: number
  readonly xMm: Millimeters
  readonly stops: readonly PositionedStop[]
  readonly distinctZ: readonly Millimeters[]
  readonly zMin: Millimeters
  readonly zMax: Millimeters
}

function groupStopsByAisle(
  stops: readonly WaveStop[],
  topology: WarehouseTopology,
): readonly AisleGroup[] {
  const byAisle = new Map<number, PositionedStop[]>()
  for (const stop of stops) {
    const zMm = getBayCenterZMm(topology, stop.address.bayColumn)
    const entry: PositionedStop = { stop, zMm }
    const bucket = byAisle.get(stop.address.aisle)
    if (bucket) {
      bucket.push(entry)
    } else {
      byAisle.set(stop.address.aisle, [entry])
    }
  }

  const sortedAisles = Array.from(byAisle.keys()).sort((a, b) => a - b)
  const groups: AisleGroup[] = []

  for (const aisle of sortedAisles) {
    const bucket = byAisle.get(aisle) as PositionedStop[]
    bucket.sort((a, b) => {
      if (a.zMm !== b.zMm) {
        return a.zMm - b.zMm
      }
      if (a.stop.slotId !== b.stop.slotId) {
        return a.stop.slotId.localeCompare(b.stop.slotId)
      }
      return a.stop.stopIndex - b.stop.stopIndex
    })

    const distinctZ: Millimeters[] = []
    for (const item of bucket) {
      if (distinctZ.length === 0 || distinctZ[distinctZ.length - 1] !== item.zMm) {
        distinctZ.push(item.zMm)
      }
    }

    groups.push({
      aisle,
      xMm: getAisleCenterXMm(topology, aisle),
      stops: bucket,
      distinctZ,
      zMin: distinctZ[0] as Millimeters,
      zMax: distinctZ[distinctZ.length - 1] as Millimeters,
    })
  }

  return groups
}

class WaypointBuilder {
  private readonly waypoints: RouteWaypoint[] = []

  public push(
    xMm: Millimeters,
    zMm: Millimeters,
    kind: RouteWaypointKind,
    slotId?: WaveStop['slotId'],
  ): void {
    const prev = this.waypoints[this.waypoints.length - 1]
    if (
      prev !== undefined &&
      prev.xMm === xMm &&
      prev.zMm === zMm &&
      kind !== 'pick-stop'
    ) {
      return
    }
    if (slotId !== undefined) {
      this.waypoints.push({ xMm, yMm: 0, zMm, kind, slotId })
    } else {
      this.waypoints.push({ xMm, yMm: 0, zMm, kind })
    }
  }

  public getResult(): readonly RouteWaypoint[] {
    return this.waypoints
  }
}

function computeWaypointsManhattanMm(waypoints: readonly RouteWaypoint[]): Millimeters {
  let total = 0
  for (let i = 1; i < waypoints.length; i += 1) {
    const prev = waypoints[i - 1] as RouteWaypoint
    const curr = waypoints[i] as RouteWaypoint
    total += Math.abs(curr.xMm - prev.xMm) + Math.abs(curr.zMm - prev.zMm)
  }
  return total
}

function emitStopsInOrder(
  builder: WaypointBuilder,
  orderedStops: WaveStop[],
  aisleX: Millimeters,
  stops: readonly PositionedStop[],
  descending: boolean,
): void {
  const list = descending ? stops.slice().reverse() : stops
  for (const item of list) {
    builder.push(aisleX, item.zMm, 'pick-stop', item.stop.slotId)
    orderedStops.push(item.stop)
  }
}

// ---------------------------------------------------------------------------
// Algorithm 1: S-Shape (Traversal Baseline)
// ---------------------------------------------------------------------------

function routeSShape(
  groups: readonly AisleGroup[],
  topology: WarehouseTopology,
): { waypoints: readonly RouteWaypoint[]; orderedStops: readonly WaveStop[] } {
  const builder = new WaypointBuilder()
  const orderedStops: WaveStop[] = []
  const depotX = topology.packingDepotMm.xMm
  const frontZ = topology.frontCrossAisleCenterZMm
  const backZ = topology.backCrossAisleCenterZMm

  builder.push(depotX, frontZ, 'depot')

  let atFront = true
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i] as AisleGroup
    const isLast = i === groups.length - 1
    const entryZ = atFront ? frontZ : backZ
    builder.push(group.xMm, entryZ, 'aisle-entry')

    if (!isLast) {
      // Traverse entire aisle to opposite cross-aisle
      emitStopsInOrder(builder, orderedStops, group.xMm, group.stops, !atFront)
      const exitZ = atFront ? backZ : frontZ
      builder.push(group.xMm, exitZ, 'cross-aisle')
      atFront = !atFront
    } else if (atFront) {
      // Last aisle entered from front: dip to farthest stop and return to front
      emitStopsInOrder(builder, orderedStops, group.xMm, group.stops, false)
      builder.push(group.xMm, frontZ, 'cross-aisle')
      atFront = true
    } else {
      // Last aisle entered from back: traverse completely down to front
      emitStopsInOrder(builder, orderedStops, group.xMm, group.stops, true)
      builder.push(group.xMm, frontZ, 'cross-aisle')
      atFront = true
    }
  }

  builder.push(depotX, frontZ, 'depot')
  return { waypoints: builder.getResult(), orderedStops }
}

// ---------------------------------------------------------------------------
// Algorithm 2: Return (Front-Return Baseline)
// ---------------------------------------------------------------------------

function routeReturn(
  groups: readonly AisleGroup[],
  topology: WarehouseTopology,
): { waypoints: readonly RouteWaypoint[]; orderedStops: readonly WaveStop[] } {
  const builder = new WaypointBuilder()
  const orderedStops: WaveStop[] = []
  const depotX = topology.packingDepotMm.xMm
  const frontZ = topology.frontCrossAisleCenterZMm

  builder.push(depotX, frontZ, 'depot')

  // Sweep from closest aisle to depot (rightmost) to farthest (leftmost)
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const group = groups[i] as AisleGroup
    builder.push(group.xMm, frontZ, 'aisle-entry')
    emitStopsInOrder(builder, orderedStops, group.xMm, group.stops, false)
    builder.push(group.xMm, frontZ, 'cross-aisle')
  }

  builder.push(depotX, frontZ, 'depot')
  return { waypoints: builder.getResult(), orderedStops }
}

// ---------------------------------------------------------------------------
// Algorithm 3: Largest Gap (Hall 1993 Heuristic)
// ---------------------------------------------------------------------------

interface LargestGapSplit {
  readonly bottomStops: readonly PositionedStop[]
  readonly topStops: readonly PositionedStop[]
}

function splitByLargestGap(
  group: AisleGroup,
  frontZ: Millimeters,
  backZ: Millimeters,
): LargestGapSplit {
  const dz = group.distinctZ
  const frontGap = (dz[0] as Millimeters) - frontZ
  const backGap = backZ - (dz[dz.length - 1] as Millimeters)

  let bestGap = frontGap
  let bestKind: 'front' | 'back' | 'interior' = 'front'
  let bestSplitZ: Millimeters = frontZ

  if (backGap > bestGap) {
    bestGap = backGap
    bestKind = 'back'
  }

  for (let i = 0; i < dz.length - 1; i += 1) {
    const zLow = dz[i] as Millimeters
    const zHigh = dz[i + 1] as Millimeters
    const gap = zHigh - zLow
    if (gap > bestGap) {
      bestGap = gap
      bestKind = 'interior'
      bestSplitZ = zLow
    }
  }

  if (bestKind === 'front') {
    return { bottomStops: [], topStops: group.stops }
  }
  if (bestKind === 'back') {
    return { bottomStops: group.stops, topStops: [] }
  }
  return {
    bottomStops: group.stops.filter((s) => s.zMm <= bestSplitZ),
    topStops: group.stops.filter((s) => s.zMm > bestSplitZ),
  }
}

function routeLargestGap(
  groups: readonly AisleGroup[],
  topology: WarehouseTopology,
): { waypoints: readonly RouteWaypoint[]; orderedStops: readonly WaveStop[] } {
  if (groups.length <= 1) {
    return routeReturn(groups, topology)
  }

  const builder = new WaypointBuilder()
  const orderedStops: WaveStop[] = []
  const depotX = topology.packingDepotMm.xMm
  const frontZ = topology.frontCrossAisleCenterZMm
  const backZ = topology.backCrossAisleCenterZMm

  const splits = new Map<number, LargestGapSplit>()
  for (let i = 1; i < groups.length - 1; i += 1) {
    const group = groups[i] as AisleGroup
    splits.set(group.aisle, splitByLargestGap(group, frontZ, backZ))
  }

  builder.push(depotX, frontZ, 'depot')

  // 1. Traverse rightmost active aisle (closest to depot) front -> back
  const rightmost = groups[groups.length - 1] as AisleGroup
  builder.push(rightmost.xMm, frontZ, 'aisle-entry')
  emitStopsInOrder(builder, orderedStops, rightmost.xMm, rightmost.stops, false)
  builder.push(rightmost.xMm, backZ, 'cross-aisle')

  // 2. Sweep back cross-aisle right-to-left, dipping into interior aisles for topStops
  for (let i = groups.length - 2; i >= 1; i -= 1) {
    const group = groups[i] as AisleGroup
    const split = splits.get(group.aisle) as LargestGapSplit
    if (split.topStops.length > 0) {
      builder.push(group.xMm, backZ, 'aisle-entry')
      emitStopsInOrder(builder, orderedStops, group.xMm, split.topStops, true)
      builder.push(group.xMm, backZ, 'cross-aisle')
    }
  }

  // 3. Traverse leftmost active aisle back -> front
  const leftmost = groups[0] as AisleGroup
  builder.push(leftmost.xMm, backZ, 'aisle-entry')
  emitStopsInOrder(builder, orderedStops, leftmost.xMm, leftmost.stops, true)
  builder.push(leftmost.xMm, frontZ, 'cross-aisle')

  // 4. Sweep front cross-aisle left-to-right back toward depot, dipping for bottomStops
  for (let i = 1; i < groups.length - 1; i += 1) {
    const group = groups[i] as AisleGroup
    const split = splits.get(group.aisle) as LargestGapSplit
    if (split.bottomStops.length > 0) {
      builder.push(group.xMm, frontZ, 'aisle-entry')
      emitStopsInOrder(builder, orderedStops, group.xMm, split.bottomStops, false)
      builder.push(group.xMm, frontZ, 'cross-aisle')
    }
  }

  builder.push(depotX, frontZ, 'depot')
  return { waypoints: builder.getResult(), orderedStops }
}

// ---------------------------------------------------------------------------
// Algorithm 4: Exact Ratliff & Rosenthal (1983) Multi-Aisle DP + Hierholzer
// ---------------------------------------------------------------------------

type EqClass = 'U1' | 'E0' | '0E' | 'EE1' | 'EE2'
type VerticalKind = 'T1' | 'T2' | 'TB' | 'TT' | 'TG'

interface VerticalOption {
  readonly kind: VerticalKind
  readonly cost: Millimeters
  readonly gapLowZ?: Millimeters
  readonly gapHighZ?: Millimeters
}

interface HorizontalOption {
  readonly hTop: 0 | 1 | 2
  readonly hBot: 0 | 1 | 2
  readonly nextState: EqClass
  readonly edgeCount: 2 | 4
}

const VERTICAL_FROM_START: Readonly<Record<VerticalKind, EqClass>> = {
  T1: 'U1',
  T2: 'EE1',
  TB: '0E',
  TT: 'E0',
  TG: 'EE2',
}

const VERTICAL_TRANSITIONS: Readonly<Record<EqClass, Readonly<Record<VerticalKind, EqClass>>>> = {
  U1: { T1: 'EE1', T2: 'U1', TB: 'U1', TT: 'U1', TG: 'U1' },
  E0: { T1: 'U1', T2: 'EE1', TB: 'EE2', TT: 'E0', TG: 'EE2' },
  '0E': { T1: 'U1', T2: 'EE1', TB: '0E', TT: 'EE2', TG: 'EE2' },
  EE1: { T1: 'U1', T2: 'EE1', TB: 'EE1', TT: 'EE1', TG: 'EE1' },
  EE2: { T1: 'U1', T2: 'EE1', TB: 'EE2', TT: 'EE2', TG: 'EE2' },
}

const HORIZONTAL_TRANSITIONS: Readonly<Record<EqClass, readonly HorizontalOption[]>> = {
  U1: [{ hTop: 1, hBot: 1, nextState: 'U1', edgeCount: 2 }],
  E0: [{ hTop: 2, hBot: 0, nextState: 'E0', edgeCount: 2 }],
  '0E': [{ hTop: 0, hBot: 2, nextState: '0E', edgeCount: 2 }],
  EE1: [
    { hTop: 2, hBot: 0, nextState: 'E0', edgeCount: 2 },
    { hTop: 0, hBot: 2, nextState: '0E', edgeCount: 2 },
    { hTop: 2, hBot: 2, nextState: 'EE1', edgeCount: 4 },
  ],
  EE2: [{ hTop: 2, hBot: 2, nextState: 'EE2', edgeCount: 4 }],
}

function getVerticalOptionsForAisle(
  group: AisleGroup,
  frontZ: Millimeters,
  backZ: Millimeters,
): readonly VerticalOption[] {
  const aisleLength = backZ - frontZ
  const options: VerticalOption[] = [
    { kind: 'T1', cost: aisleLength },
    { kind: 'T2', cost: 2 * aisleLength },
    { kind: 'TB', cost: 2 * (group.zMax - frontZ) },
    { kind: 'TT', cost: 2 * (backZ - group.zMin) },
  ]

  if (group.distinctZ.length >= 2) {
    let bestGap = -1
    let bestLow: Millimeters = group.zMin
    let bestHigh: Millimeters = group.zMax
    for (let i = 0; i < group.distinctZ.length - 1; i += 1) {
      const zLow = group.distinctZ[i] as Millimeters
      const zHigh = group.distinctZ[i + 1] as Millimeters
      const gap = zHigh - zLow
      if (gap > bestGap) {
        bestGap = gap
        bestLow = zLow
        bestHigh = zHigh
      }
    }
    const tgCost = 2 * (bestLow - frontZ) + 2 * (backZ - bestHigh)
    options.push({
      kind: 'TG',
      cost: tgCost,
      gapLowZ: bestLow,
      gapHighZ: bestHigh,
    })
  }

  return options
}

interface VerticalBackptr {
  readonly prevState: EqClass | null
  readonly option: VerticalOption
}

interface HorizontalBackptr {
  readonly prevState: EqClass
  readonly option: HorizontalOption
}

interface GraphVertex {
  readonly id: number
  readonly xMm: Millimeters
  readonly zMm: Millimeters
  readonly aisleIndex: number | null
  readonly kind: RouteWaypointKind
}

interface GraphEdge {
  readonly id: number
  readonly u: number
  readonly v: number
}

function routeDpOptimal(
  groups: readonly AisleGroup[],
  topology: WarehouseTopology,
): { waypoints: readonly RouteWaypoint[]; orderedStops: readonly WaveStop[] } {
  const k = groups.length
  const depotX = topology.packingDepotMm.xMm
  const frontZ = topology.frontCrossAisleCenterZMm
  const backZ = topology.backCrossAisleCenterZMm

  // DP tables:
  // afterVert[j]: best cost & backpointer after applying aisle j's vertical transition
  // afterHoriz[j]: best cost & backpointer after crossing from aisle j to aisle j+1
  const afterVertCost: Map<EqClass, Millimeters>[] = []
  const afterVertPtr: Map<EqClass, VerticalBackptr>[] = []
  const afterHorizCost: Map<EqClass, Millimeters>[] = []
  const afterHorizPtr: Map<EqClass, HorizontalBackptr>[] = []

  // Column 0 (leftmost active aisle a_1)
  const firstGroup = groups[0] as AisleGroup
  const vCost0 = new Map<EqClass, Millimeters>()
  const vPtr0 = new Map<EqClass, VerticalBackptr>()
  for (const opt of getVerticalOptionsForAisle(firstGroup, frontZ, backZ)) {
    const nextState = VERTICAL_FROM_START[opt.kind]
    const existing = vCost0.get(nextState)
    if (existing === undefined || opt.cost < existing) {
      vCost0.set(nextState, opt.cost)
      vPtr0.set(nextState, { prevState: null, option: opt })
    }
  }
  afterVertCost.push(vCost0)
  afterVertPtr.push(vPtr0)

  // Columns 1 .. k-1
  for (let j = 0; j < k - 1; j += 1) {
    const currGroup = groups[j] as AisleGroup
    const nextGroup = groups[j + 1] as AisleGroup
    const distX = nextGroup.xMm - currGroup.xMm

    // Horizontal step j -> j+1
    const hCost = new Map<EqClass, Millimeters>()
    const hPtr = new Map<EqClass, HorizontalBackptr>()
    const prevVCost = afterVertCost[j] as Map<EqClass, Millimeters>

    for (const [state, costSoFar] of prevVCost) {
      for (const hOpt of HORIZONTAL_TRANSITIONS[state]) {
        const candidateCost = costSoFar + hOpt.edgeCount * distX
        const existing = hCost.get(hOpt.nextState)
        if (existing === undefined || candidateCost < existing) {
          hCost.set(hOpt.nextState, candidateCost)
          hPtr.set(hOpt.nextState, { prevState: state, option: hOpt })
        }
      }
    }
    afterHorizCost.push(hCost)
    afterHorizPtr.push(hPtr)

    // Vertical step at aisle j+1
    const vCost = new Map<EqClass, Millimeters>()
    const vPtr = new Map<EqClass, VerticalBackptr>()
    const vOptions = getVerticalOptionsForAisle(nextGroup, frontZ, backZ)

    for (const [inState, costSoFar] of hCost) {
      for (const vOpt of vOptions) {
        const outState = VERTICAL_TRANSITIONS[inState][vOpt.kind]
        const candidateCost = costSoFar + vOpt.cost
        const existing = vCost.get(outState)
        if (existing === undefined || candidateCost < existing) {
          vCost.set(outState, candidateCost)
          vPtr.set(outState, { prevState: inState, option: vOpt })
        }
      }
    }
    afterVertCost.push(vCost)
    afterVertPtr.push(vPtr)
  }

  // Terminal states at rightmost active aisle (k-1) that are Eulerian, 1-component, and include b_{k-1}
  const finalVCost = afterVertCost[k - 1] as Map<EqClass, Millimeters>
  const terminalStates: readonly EqClass[] = ['0E', 'EE1']
  let bestFinalState: EqClass | null = null
  let bestSubgraphCost = Number.POSITIVE_INFINITY

  for (const candidate of terminalStates) {
    const c = finalVCost.get(candidate)
    if (c !== undefined && c < bestSubgraphCost) {
      bestSubgraphCost = c
      bestFinalState = candidate
    }
  }

  if (bestFinalState === null) {
    throw new Error('Ratliff-Rosenthal DP failed to find a valid terminal Eulerian state.')
  }

  // Backtrack chosen vertical & horizontal decisions
  const chosenVert: VerticalOption[] = new Array<VerticalOption>(k)
  const chosenHoriz: HorizontalOption[] = new Array<HorizontalOption>(Math.max(0, k - 1))

  let curState: EqClass = bestFinalState
  for (let j = k - 1; j >= 0; j -= 1) {
    const vBack = (afterVertPtr[j] as Map<EqClass, VerticalBackptr>).get(curState)
    if (!vBack) {
      throw new Error(`DP backtrack missing vertical state ${curState} at aisle index ${j}`)
    }
    chosenVert[j] = vBack.option
    if (j > 0) {
      const preVertState = vBack.prevState
      if (preVertState === null) {
        throw new Error(`DP backtrack missing incoming state at aisle index ${j}`)
      }
      const hBack = (afterHorizPtr[j - 1] as Map<EqClass, HorizontalBackptr>).get(preVertState)
      if (!hBack) {
        throw new Error(
          `DP backtrack missing horizontal state ${preVertState} at aisle index ${j - 1}`,
        )
      }
      chosenHoriz[j - 1] = hBack.option
      curState = hBack.prevState
    }
  }

  // Build explicit undirected multigraph for exact Hierholzer Eulerian circuit reconstruction
  const vertices: GraphVertex[] = []
  const adjacency: GraphEdge[][] = []

  const addVertex = (
    xMm: Millimeters,
    zMm: Millimeters,
    aisleIndex: number | null,
    kind: RouteWaypointKind,
  ): number => {
    const id = vertices.length
    vertices.push({ id, xMm, zMm, aisleIndex, kind })
    adjacency.push([])
    return id
  }

  let nextEdgeId = 0
  const addEdges = (u: number, v: number, multiplicity: number): void => {
    for (let c = 0; c < multiplicity; c += 1) {
      const edge: GraphEdge = { id: nextEdgeId, u, v }
      nextEdgeId += 1
      ;(adjacency[u] as GraphEdge[]).push(edge)
      ;(adjacency[v] as GraphEdge[]).push(edge)
    }
  }

  const depotVertexId = addVertex(depotX, frontZ, null, 'depot')
  const bottomVertexIds: number[] = []
  const topVertexIds: number[] = []

  for (let j = 0; j < k; j += 1) {
    const group = groups[j] as AisleGroup
    const bId = addVertex(group.xMm, frontZ, j, 'cross-aisle')
    const tId = addVertex(group.xMm, backZ, j, 'cross-aisle')
    bottomVertexIds.push(bId)
    topVertexIds.push(tId)

    const vOpt = chosenVert[j] as VerticalOption
    if (vOpt.kind === 'T1') {
      addEdges(bId, tId, 1)
    } else if (vOpt.kind === 'T2') {
      addEdges(bId, tId, 2)
    } else if (vOpt.kind === 'TB') {
      const turnId = addVertex(group.xMm, group.zMax, j, 'aisle-entry')
      addEdges(bId, turnId, 2)
    } else if (vOpt.kind === 'TT') {
      const turnId = addVertex(group.xMm, group.zMin, j, 'aisle-entry')
      addEdges(tId, turnId, 2)
    } else {
      // TG: split around largest interior gap
      const lowTurnId = addVertex(group.xMm, vOpt.gapLowZ as Millimeters, j, 'aisle-entry')
      const highTurnId = addVertex(group.xMm, vOpt.gapHighZ as Millimeters, j, 'aisle-entry')
      addEdges(bId, lowTurnId, 2)
      addEdges(tId, highTurnId, 2)
    }
  }

  for (let j = 0; j < k - 1; j += 1) {
    const hOpt = chosenHoriz[j] as HorizontalOption
    if (hOpt.hTop > 0) {
      addEdges(topVertexIds[j] as number, topVertexIds[j + 1] as number, hOpt.hTop)
    }
    if (hOpt.hBot > 0) {
      addEdges(bottomVertexIds[j] as number, bottomVertexIds[j + 1] as number, hOpt.hBot)
    }
  }

  // Mandatory 2 edges connecting rightmost active aisle bottom node to packing depot
  addEdges(bottomVertexIds[k - 1] as number, depotVertexId, 2)

  // Deterministic Hierholzer's algorithm starting at depotVertexId
  const usedEdge = new Uint8Array(nextEdgeId)
  const adjCursor = new Int32Array(vertices.length)
  const stack: number[] = [depotVertexId]
  const circuit: number[] = []

  while (stack.length > 0) {
    const u = stack[stack.length - 1] as number
    const edges = adjacency[u] as GraphEdge[]
    let cursor = adjCursor[u] as number

    while (cursor < edges.length && usedEdge[(edges[cursor] as GraphEdge).id] === 1) {
      cursor += 1
    }
    adjCursor[u] = cursor

    if (cursor < edges.length) {
      const edge = edges[cursor] as GraphEdge
      adjCursor[u] = cursor + 1
      usedEdge[edge.id] = 1
      const nextV = edge.u === u ? edge.v : edge.u
      stack.push(nextV)
    } else {
      circuit.push(stack.pop() as number)
    }
  }

  circuit.reverse()

  // Walk Eulerian circuit, emitting intermediate pick stops on vertical aisle traversals
  const builder = new WaypointBuilder()
  const orderedStops: WaveStop[] = []
  const visitedStopKeys = new Set<string>()

  const stopKey = (s: WaveStop): string => `${s.stopIndex}:${s.orderId}:${s.lineId}:${s.slotId}`

  const startVertex = vertices[circuit[0] as number] as GraphVertex
  builder.push(startVertex.xMm, startVertex.zMm, 'depot')

  for (let i = 1; i < circuit.length; i += 1) {
    const prevV = vertices[circuit[i - 1] as number] as GraphVertex
    const currV = vertices[circuit[i] as number] as GraphVertex

    if (prevV.xMm === currV.xMm && prevV.zMm !== currV.zMm && currV.aisleIndex !== null) {
      const group = groups[currV.aisleIndex] as AisleGroup
      const zLo = Math.min(prevV.zMm, currV.zMm)
      const zHi = Math.max(prevV.zMm, currV.zMm)
      const descending = currV.zMm < prevV.zMm

      const covered = group.stops.filter(
        (item) => item.zMm >= zLo && item.zMm <= zHi && !visitedStopKeys.has(stopKey(item.stop)),
      )
      const ordered = descending ? covered.slice().reverse() : covered
      for (const item of ordered) {
        visitedStopKeys.add(stopKey(item.stop))
        builder.push(group.xMm, item.zMm, 'pick-stop', item.stop.slotId)
        orderedStops.push(item.stop)
      }
    }

    const isEndDepot = i === circuit.length - 1 && currV.id === depotVertexId
    builder.push(currV.xMm, currV.zMm, isEndDepot ? 'depot' : currV.kind)
  }

  const waypoints = builder.getResult()
  const expectedTotalMm = bestSubgraphCost + 2 * (depotX - (groups[k - 1] as AisleGroup).xMm)
  const actualMm = computeWaypointsManhattanMm(waypoints)
  if (actualMm !== expectedTotalMm) {
    throw new Error(
      `DP Eulerian tour distance mismatch: expected ${expectedTotalMm}mm, got ${actualMm}mm`,
    )
  }

  return { waypoints, orderedStops }
}

// ---------------------------------------------------------------------------
// Public Entry Point
// ---------------------------------------------------------------------------

export function planPickingRoute(params: PlanPickingRouteParams): RouteResult {
  const {
    hubId,
    waveId,
    topology,
    stops,
    algorithm,
    horizontalSpeedMps = DEFAULT_HORIZONTAL_SPEED_MPS,
  } = params

  const depot = topology.packingDepotMm

  if (stops.length === 0) {
    return {
      hubId,
      waveId,
      algorithm,
      orderedStops: [],
      waypoints: [{ xMm: depot.xMm, yMm: 0, zMm: topology.frontCrossAisleCenterZMm, kind: 'depot' }],
      horizontalDistanceMm: 0,
      horizontalSpeedMps,
      horizontalTimeSeconds: 0,
      verticalTimeSeconds: 0,
      pickActionTimeSeconds: 0,
      totalSeconds: 0,
      emptyTravelDistanceMm: 0,
      emptyTravelRatio: 0,
      estimatedUph: 0,
      aislesVisited: [],
      computeTimeMs: 0,
    }
  }

  const groups = groupStopsByAisle(stops, topology)
  let routed: { waypoints: readonly RouteWaypoint[]; orderedStops: readonly WaveStop[] }

  switch (algorithm) {
    case 's-shape':
      routed = routeSShape(groups, topology)
      break
    case 'return':
      routed = routeReturn(groups, topology)
      break
    case 'largest-gap':
      routed = routeLargestGap(groups, topology)
      break
    case 'dp-optimal':
      routed = routeDpOptimal(groups, topology)
      break
  }

  if (routed.orderedStops.length !== stops.length) {
    throw new Error(
      `Algorithm "${algorithm}" stop coverage mismatch: visited ${routed.orderedStops.length}/${stops.length}`,
    )
  }

  const horizontalDistanceMm = computeWaypointsManhattanMm(routed.waypoints)
  const horizontalTimeSeconds = horizontalDistanceMm / 1000 / horizontalSpeedMps
  const verticalList = routed.orderedStops.map((s) => s.verticalSeconds)
  const pickList = routed.orderedStops.map((s) => s.pickActionSeconds)
  const verticalTimeSeconds = verticalList.reduce((acc, v) => acc + v, 0)
  const pickActionTimeSeconds = pickList.reduce((acc, v) => acc + v, 0)
  const totalSeconds = computeRouteTotalSeconds(
    horizontalDistanceMm,
    verticalList,
    pickList,
    horizontalSpeedMps,
  )

  let productiveSpanMm = 0
  for (const group of groups) {
    productiveSpanMm += group.zMax - group.zMin
  }
  const emptyTravelDistanceMm = Math.max(0, horizontalDistanceMm - productiveSpanMm)
  const emptyTravelRatio =
    horizontalDistanceMm > 0 ? emptyTravelDistanceMm / horizontalDistanceMm : 0

  const totalUnits = routed.orderedStops.reduce((acc, s) => acc + s.quantity, 0)
  const estimatedUph = totalSeconds > 0 ? (totalUnits * 3600) / totalSeconds : 0

  return {
    hubId,
    waveId,
    algorithm,
    orderedStops: routed.orderedStops,
    waypoints: routed.waypoints,
    horizontalDistanceMm,
    horizontalSpeedMps,
    horizontalTimeSeconds,
    verticalTimeSeconds,
    pickActionTimeSeconds,
    totalSeconds,
    emptyTravelDistanceMm,
    emptyTravelRatio,
    estimatedUph,
    aislesVisited: groups.map((g) => g.aisle),
    computeTimeMs: 0,
  }
}
