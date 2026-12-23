import { z } from 'zod/mini'
import { LiveStateSchema } from './remote'
import type { LiveState } from '../../../shared/live-note'
import type { SyncMode } from './mode'

export type JournalRecord = { id: string; room: string; update: Uint8Array; pending: boolean; publish?: boolean; generation?: number; order?: number }
export type JournalSettings = { mode: SyncMode; applied: number; reviewed: string; unseen: number; activity: string | null }
const Settings = z.object({ mode: z.enum(['live', 'manual-live', 'manual']), applied: z.number(), reviewed: z.string(), unseen: z.number(), activity: z.nullable(z.string()) })
export type PendingBatch = { id: string; update: string; records: string[] }
export class LiveStorageError extends Error {
  constructor(cause: unknown) {
    super('Live recovery storage is unavailable. Export the current note before closing it.', { cause })
  }
}
const Batch = z.object({ id: z.uuid(), update: z.string(), records: z.array(z.uuid()) })
const openings = new WeakMap<IDBFactory, Promise<IDBDatabase>>()

function database(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  let opening = openings.get(factory)
  if (opening) return opening
  opening = new Promise((resolve, reject) => {
    const request = factory.open('elaborating-live-notes', 2)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('updates')) {
        const updates = request.result.createObjectStore('updates', { keyPath: 'id' })
        updates.createIndex('room', 'room')
        request.result.createObjectStore('batches')
      }
      request.result.createObjectStore('rooms')
    }
    request.onerror = () => { openings.delete(factory); reject(new LiveStorageError(request.error)) }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); openings.delete(factory) }
      resolve(db)
    }
  })
  openings.set(factory, opening)
  return opening
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(new LiveStorageError(transaction.error))
    transaction.onerror = () => reject(new LiveStorageError(transaction.error))
  })
}

/** Incremental recovery records are partitioned by account, file and room epoch. */
export class LiveJournal {
  constructor(readonly room: string, private factory?: IDBFactory) {}
  async remember(state: LiveState, settings?: JournalSettings): Promise<void> {
    const db = await database(this.factory)
    const tx = db.transaction('rooms', 'readwrite')
    tx.objectStore('rooms').put({ state, settings, seen: Date.now() }, this.room)
    await committed(tx)
  }
  async remembered(): Promise<{ state: LiveState; settings?: JournalSettings } | null> {
    const db = await database(this.factory)
    const tx = db.transaction('rooms', 'readonly')
    const request = tx.objectStore('rooms').get(this.room)
    await committed(tx)
    if (!request.result) return null
    return z.object({ state: LiveStateSchema, settings: z.optional(Settings) }).parse(request.result)
  }
  static async entries(scope: string, fileId: string, factory?: IDBFactory): Promise<{ key: string; state: LiveState; seen: number }[]> {
    const db = await database(factory)
    const tx = db.transaction('rooms', 'readonly')
    const keys = tx.objectStore('rooms').getAllKeys(), values = tx.objectStore('rooms').getAll()
    await committed(tx)
    return keys.result.flatMap((key, index) => {
      if (typeof key !== 'string') return []
      let identity: unknown
      try { identity = JSON.parse(key) } catch { return [] }
      if (!Array.isArray(identity) || identity[0] !== scope || identity[1] !== fileId) return []
      const parsed = z.object({ state: LiveStateSchema, seen: z.number() }).safeParse(values.result[index])
      return parsed.success ? [{ key, state: parsed.data.state, seen: parsed.data.seen }] : []
    }).sort((a, b) => b.seen - a.seen)
  }
  static async rooms(scope: string, fileId: string, factory?: IDBFactory): Promise<LiveState[]> {
    const db = await database(factory)
    const tx = db.transaction('rooms', 'readonly')
    const store = tx.objectStore('rooms')
    const keys = store.getAllKeys(), values = store.getAll()
    await committed(tx)
    return keys.result.flatMap((key, index) => {
      if (typeof key !== 'string') return []
      let identity: unknown
      try { identity = JSON.parse(key) } catch { return [] }
      if (!Array.isArray(identity) || identity[0] !== scope || identity[1] !== fileId) return []
      const record = z.object({ state: LiveStateSchema, seen: z.number() }).safeParse(values.result[index])
      return record.success ? [record.data] : []
    }).sort((a, b) => b.seen - a.seen).map(record => record.state)
  }
  async append(update: Uint8Array, pending: boolean, publish = pending, generation = 0): Promise<void> {
    const db = await database(this.factory)
    const tx = db.transaction(['updates', 'batches'], 'readwrite', { durability: 'strict' })
    // Allocate order in the same transaction as the update. UUID key order
    // cannot preserve causal dependencies when a long offline queue is split.
    const metadata = tx.objectStore('batches')
    const counterKey = `order:${this.room}`
    const counter = metadata.get(counterKey)
    counter.onsuccess = () => {
      try {
        const order = typeof counter.result === 'number' ? counter.result + 1 : 1
        metadata.put(order, counterKey)
        tx.objectStore('updates').add({ id: crypto.randomUUID(), room: this.room, update, pending, publish, generation, order } satisfies JournalRecord)
      } catch { tx.abort() }
    }
    await committed(tx)
  }
  /** Replace captured private operations with one garbage-collected current-state update.
   * Later input retains its private records. An uncertain earlier batch is untouched. */
  async publishSnapshot(update: Uint8Array, generation: number): Promise<void> {
    const db = await database(this.factory)
    const tx = db.transaction(['updates', 'batches'], 'readwrite', { durability: 'strict' })
    const updates = tx.objectStore('updates'), batches = tx.objectStore('batches')
    const captured = updates.index('room').getAll(this.room)
    captured.onsuccess = () => {
      for (const record of captured.result as JournalRecord[]) {
        if (record.pending && (record.generation ?? 0) <= generation) updates.put({ ...record, pending: false, publish: false })
      }
    }
    const key = `order:${this.room}`, counter = batches.get(key)
    counter.onsuccess = () => {
      const order = typeof counter.result === 'number' ? counter.result + 1 : 1
      batches.put(order, key)
      updates.add({ id: crypto.randomUUID(), room: this.room, update, pending: true, publish: true, generation, order } satisfies JournalRecord)
    }
    await committed(tx)
  }
  async read(): Promise<{ records: JournalRecord[]; batch: PendingBatch | null }> {
    const db = await database(this.factory)
    const tx = db.transaction(['updates', 'batches'], 'readonly')
    const updates = tx.objectStore('updates').index('room').getAll(this.room)
    const batch = tx.objectStore('batches').get(this.room)
    await committed(tx)
    const records = updates.result as JournalRecord[]
    if (records.some(record => record.room !== this.room || !(record.update instanceof Uint8Array) || typeof record.pending !== 'boolean'))
      throw new Error('The live recovery journal is invalid. Export the current note before continuing.')
    const parsed = batch.result == null ? null : Batch.parse(batch.result)
    return { records: records.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)), batch: parsed }
  }
  async setBatch(batch: PendingBatch): Promise<void> {
    const db = await database(this.factory)
    const tx = db.transaction('batches', 'readwrite', { durability: 'strict' })
    tx.objectStore('batches').put(batch, this.room)
    await committed(tx)
  }
  async acknowledge(batch: PendingBatch): Promise<void> {
    const db = await database(this.factory)
    const tx = db.transaction(['updates', 'batches'], 'readwrite', { durability: 'strict' })
    const updates = tx.objectStore('updates')
    for (const id of batch.records) {
      const request = updates.get(id)
      request.onsuccess = () => {
        const record = request.result as JournalRecord | undefined
        if (record?.room === this.room) updates.put({ ...record, pending: false })
      }
    }
    tx.objectStore('batches').delete(this.room)
    await committed(tx)
  }
  /** Delete only acknowledged records included in this exact encoded snapshot. */
  async compact(records: JournalRecord[], snapshot: Uint8Array): Promise<void> {
    const acknowledged = records.filter(record => !record.pending)
    if (acknowledged.length < 128) return
    const db = await database(this.factory)
    const tx = db.transaction('updates', 'readwrite', { durability: 'strict' })
    const updates = tx.objectStore('updates')
    for (const record of acknowledged) updates.delete(record.id)
    updates.add({ id: crypto.randomUUID(), room: this.room, update: snapshot, pending: false } satisfies JournalRecord)
    await committed(tx)
  }
}
