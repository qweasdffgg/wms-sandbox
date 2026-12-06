/**
 * Deterministic PRNG (FNV-1a 32-bit seed hash + Mulberry32) for wms-sandbox.
 *
 * STRICT DECOUPLING & DETERMINISM RULE:
 * Zero Math.random(), zero DOM/browser APIs, full state export/restore.
 */

export interface WeightedOption<T> {
  readonly item: T
  readonly weight: number
}

const FNV_OFFSET_BASIS = 0x811c9dc5
const FNV_PRIME = 0x01000193

export function hashSeed(seed: number | string): number {
  if (typeof seed === 'number') {
    if (!Number.isFinite(seed)) {
      throw new RangeError(`PRNG numeric seed must be finite, got ${String(seed)}`)
    }
    return Math.trunc(seed) >>> 0
  }

  let hash = FNV_OFFSET_BASIS
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, FNV_PRIME)
  }
  return hash >>> 0
}

export class SeededPrng {
  private state: number

  public constructor(seed: number | string) {
    this.state = hashSeed(seed)
  }

  public static fromState(state: number): SeededPrng {
    const prng = new SeededPrng(0)
    prng.setState(state)
    return prng
  }

  public getState(): number {
    return this.state >>> 0
  }

  public setState(state: number): void {
    this.state = Math.trunc(state) >>> 0
  }

  /**
   * Returns a deterministic pseudo-random float uniformly distributed in [0, 1).
   */
  public next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /**
   * Returns a deterministic integer in the inclusive range [min, max].
   */
  public nextInt(min: number, max: number): number {
    const lo = Math.trunc(min)
    const hi = Math.trunc(max)
    if (lo > hi) {
      throw new RangeError(`nextInt requires min <= max, got [${lo}, ${hi}]`)
    }
    if (lo === hi) {
      return lo
    }
    return lo + Math.floor(this.next() * (hi - lo + 1))
  }

  /**
   * Deterministically picks one element uniformly from a non-empty array.
   */
  public pick<T>(arr: readonly T[]): T {
    if (arr.length === 0) {
      throw new RangeError('SeededPrng.pick requires a non-empty array')
    }
    const index = this.nextInt(0, arr.length - 1)
    return arr[index] as T
  }

  /**
   * Deterministically picks one element according to positive weights.
   */
  public weightedPick<T>(items: readonly WeightedOption<T>[]): T {
    if (items.length === 0) {
      throw new RangeError('SeededPrng.weightedPick requires a non-empty list')
    }
    let totalWeight = 0
    for (const entry of items) {
      if (entry.weight > 0) {
        totalWeight += entry.weight
      }
    }
    if (totalWeight <= 0) {
      throw new RangeError('SeededPrng.weightedPick requires total weight > 0')
    }

    let threshold = this.next() * totalWeight
    let lastPositive: T | undefined
    for (const entry of items) {
      if (entry.weight <= 0) {
        continue
      }
      lastPositive = entry.item
      threshold -= entry.weight
      if (threshold < 0) {
        return entry.item
      }
    }
    return lastPositive as T
  }

  /**
   * Returns a deterministically shuffled shallow copy using Fisher-Yates.
   */
  public shuffle<T>(arr: readonly T[]): T[] {
    const copy = arr.slice()
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = this.nextInt(0, i)
      const tmp = copy[i] as T
      copy[i] = copy[j] as T
      copy[j] = tmp
    }
    return copy
  }
}
