/**
 * Local IndexedDB snapshot persistence layer using `idb`.
 * Database: `wms-sandbox-db`, Object Store: `snapshots`.
 * Zero backend dependencies; gracefully degrades if IndexedDB is unavailable.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { WMS_SNAPSHOT_SCHEMA_VERSION } from '@/engine/constants'
import type { WmsSnapshotV1 } from '@/engine/types'

const DB_NAME = 'wms-sandbox-db'
const DB_VERSION = 1
const SNAPSHOTS_STORE = 'snapshots'
const LATEST_KEY = 'latest'

export interface StoredSnapshotRecord {
  readonly id: string
  readonly savedAtIso: string
  readonly schemaVersion: 'wms-snapshot-v1'
  readonly regionId: string
  readonly simTimeSeconds: number
  readonly snapshot: WmsSnapshotV1
}

interface WmsSandboxDbSchema extends DBSchema {
  snapshots: {
    key: string
    value: StoredSnapshotRecord
  }
}

let dbPromise: Promise<IDBPDatabase<WmsSandboxDbSchema>> | null = null

function getDb(): Promise<IDBPDatabase<WmsSandboxDbSchema>> | null {
  if (typeof indexedDB === 'undefined') {
    return null
  }
  if (!dbPromise) {
    dbPromise = openDB<WmsSandboxDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(SNAPSHOTS_STORE)) {
          db.createObjectStore(SNAPSHOTS_STORE, { keyPath: 'id' })
        }
      },
    })
  }
  return dbPromise
}

export function isValidSnapshotV1(value: unknown): value is WmsSnapshotV1 {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const obj = value as Record<string, unknown>
  return (
    obj.schemaVersion === WMS_SNAPSHOT_SCHEMA_VERSION &&
    typeof obj.regionId === 'string' &&
    typeof obj.seed === 'number' &&
    typeof obj.prngState === 'number' &&
    typeof obj.simTimeSeconds === 'number' &&
    Array.isArray(obj.slots) &&
    Array.isArray(obj.inventory) &&
    Array.isArray(obj.orders) &&
    Array.isArray(obj.waves) &&
    Array.isArray(obj.transfers) &&
    typeof obj.kpi === 'object' &&
    obj.kpi !== null
  )
}

export async function saveLatestSnapshot(snapshot: WmsSnapshotV1): Promise<string | null> {
  const promise = getDb()
  if (!promise) {
    return null
  }
  try {
    const db = await promise
    const savedAtIso = new Date().toISOString()
    const record: StoredSnapshotRecord = {
      id: LATEST_KEY,
      savedAtIso,
      schemaVersion: WMS_SNAPSHOT_SCHEMA_VERSION,
      regionId: snapshot.regionId,
      simTimeSeconds: snapshot.simTimeSeconds,
      snapshot,
    }
    await db.put(SNAPSHOTS_STORE, record)
    return savedAtIso
  } catch {
    return null
  }
}

export async function loadLatestSnapshot(
  expectedRegionId: string = 'jp-default',
): Promise<StoredSnapshotRecord | null> {
  const promise = getDb()
  if (!promise) {
    return null
  }
  try {
    const db = await promise
    const record = await db.get(SNAPSHOTS_STORE, LATEST_KEY)
    if (!record) {
      return null
    }
    if (
      record.schemaVersion !== WMS_SNAPSHOT_SCHEMA_VERSION ||
      record.regionId !== expectedRegionId ||
      !isValidSnapshotV1(record.snapshot)
    ) {
      return null
    }
    return record
  } catch {
    return null
  }
}

export async function clearStoredSnapshots(): Promise<void> {
  const promise = getDb()
  if (!promise) {
    return
  }
  try {
    const db = await promise
    await db.clear(SNAPSHOTS_STORE)
  } catch {
    // Ignore storage clear errors in restricted browsing contexts
  }
}
