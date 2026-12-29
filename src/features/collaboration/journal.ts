/**
 * One journal is one writer's copy of one note: the shared document as this
 * device last knew it, what was typed here since, and the batch whose answer
 * is still missing. Every change of it is one strict transaction.
 */
import type { Kept } from "./kept"
export type SyncMode = "live" | "manual-live" | "manual"
/** `session` is null until the note's room exists. `seed_version` is the saved version its first text came from. */
export type KnownRoom = {
  session: string | null
  seed_version: number
  sequence: number
  saved_version: number
  saved_sequence: number
  snapshot: Uint8Array
}
/** Sent again exactly like this until it is answered: the server recognises it by its id. `upTo` is the last edit in it. */
export type Batch = { id: string; session: string; update: string; upTo: number }
type Edit = { id: string; room: string; order: number; update: Uint8Array }
/**
 * `shown`: in Manual, the shared document as the person last took it in.
 * `approved`: the last edit of a private draft that a Save covered and that has not arrived.
 * `kept`: passages changed here and elsewhere at once, until the person settles them.
 * `drafts`: unsaved drafts of the ordinary editor that are in the note already.
 * `path`: where the note was last known to be. It names the text once the project has no such file any more.
 */
export type Stored = {
  room: KnownRoom
  shown: Uint8Array | null
  mode: SyncMode
  approved: number | null
  kept: Kept[]
  drafts: string[]
  path?: string
  edits: Edit[]
  batch: Batch | null
}
type Document = Omit<Stored, "edits" | "batch">
/** Whether a journal holds something the server may not have. */
export const holdsText = ({ edits, batch, kept }: Stored) => edits.length > 0 || batch !== null || kept.length > 0

/** One tab's journal of one note. `scope` is the project's key in this browser (`WorkspaceStore.persistenceKey`): account and project. */
export type JournalName = { scope: string; fileId: string; writer: string }
export const journalKey = ({ scope, fileId, writer }: JournalName) => JSON.stringify([scope, fileId, writer])
/** Null for the keys of an earlier test version, which had four parts: those records stay as they are. */
export function journalName(key: string): (JournalName & { account: string; projectId: string }) | null {
  try {
    const [scope, fileId, writer, ...rest] = JSON.parse(key) as unknown[]
    if (typeof scope !== "string" || typeof fileId !== "string" || typeof writer !== "string" || rest.length) return null
    const [account, projectId] = JSON.parse(scope) as unknown[]
    return typeof account === "string" && typeof projectId === "string" ? { scope, account, projectId, fileId, writer } : null
  } catch {
    return null
  }
}

/** The project's key that a record of any of the stores is under, or "". An edit's id is its journal's key, `#` and its order. */
function scopeIn(key: string): string {
  try {
    const [scope] = JSON.parse(key.replace(/#\d+$/, "")) as unknown[]
    return typeof scope === "string" ? scope : ""
  } catch {
    return ""
  }
}

/**
 * What is remembered about a note beside its text, asked for just before it is
 * written, so that an older one never follows a newer one. Null: nothing yet.
 * `over` says whether it may take the place of what is there.
 */
export type Beside = () => { value: unknown; over(kept: unknown): boolean } | null
const noteKey = (scope: string, fileId: string) => JSON.stringify([scope, fileId])
function putBeside(notes: IDBObjectStore, key: string, beside: Beside) {
  const kept: IDBRequest<unknown> = notes.get(key)
  kept.onsuccess = () => {
    // Whatever is wrong with it, the note's text beside it is still stored.
    try {
      const now = beside()
      if (now?.over(kept.result ?? null)) notes.put(now.value, key).onerror = (event) => event.preventDefault()
    } catch {
      // It is written again with the next change.
    }
  }
}

const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
const finished = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("The browser did not store this."))
  })
/**
 * The page's connection to its journals. A phone may close it while the app is
 * in the background, so after a failure the next use opens it again.
 */
export class LiveDatabase {
  private opening: Promise<IDBDatabase> | null = null
  constructor(private readonly factory: IDBFactory = indexedDB) {}
  get(): Promise<IDBDatabase> {
    if (this.opening) return this.opening
    const request = this.factory.open("elaborating-live-notes", 3)
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 2) {
        request.result.createObjectStore("updates", { keyPath: "id" }).createIndex("room", "room")
        request.result.createObjectStore("batches")
        request.result.createObjectStore("rooms")
      }
      request.result.createObjectStore("notes")
    }
    const opening = answer(request)
    this.opening = opening
    opening.then(
      (db) => {
        db.onversionchange = db.onclose = () => this.reset()
      },
      () => this.reset(),
    )
    return opening
  }
  reset() {
    void this.opening?.then((db) => db.close()).catch(() => {})
    this.opening = null
  }
  /** The journals on this device, and which of them hold text that was typed here and may not have arrived. */
  async journals(): Promise<{ all: string[]; typed: string[]; edits: string[] }> {
    const tx = (await this.get()).transaction(["updates", "batches", "rooms"], "readonly")
    const [all, batches, edits] = (await Promise.all([
      answer(tx.objectStore("rooms").getAllKeys()),
      answer(tx.objectStore("batches").getAllKeys()),
      answer(tx.objectStore("updates").getAllKeys()),
    ])) as string[][]
    return { all, typed: [...new Set([...batches, ...edits.map((id) => id.replace(/#\d+$/, ""))])], edits: [...batches, ...edits] }
  }
  /** Takes everything of a project's or an account's live notes from this device, text that was not sent too. */
  async forget(mine: (scope: string) => boolean): Promise<void> {
    const tx = (await this.get()).transaction(["updates", "batches", "rooms", "notes"], "readwrite", { durability: "strict" })
    for (const name of ["updates", "batches", "rooms", "notes"]) {
      const store = tx.objectStore(name),
        keys = store.getAllKeys()
      keys.onsuccess = () => {
        for (const key of keys.result) if (mine(scopeIn(String(key)))) store.delete(key)
      }
    }
    await finished(tx)
  }
  /** What this device remembers about a note for an account, whichever tab it is open in: what the person last looked at. */
  async recall<T>(scope: string, fileId: string): Promise<T | null> {
    const notes = (await this.get()).transaction("notes", "readonly").objectStore("notes")
    return (await answer<T | undefined>(notes.get(noteKey(scope, fileId)))) ?? null
  }
}

let device: LiveDatabase | null = null
/** This page's connection to the device's live notes. The database is made with the first one. */
export const liveDatabase = () => (device ??= new LiveDatabase())

/**
 * It writes only while its record is there. A project that was left, or an
 * account that was deleted, in another tab took it from this device, and
 * nothing that is typed or answered here after that brings any of it back.
 */
export class LiveJournal {
  /** The record is, or was, on this device. Before that the first write makes it. */
  private made = false
  constructor(
    private readonly db: LiveDatabase,
    readonly key: string,
  ) {}
  private notes: { key: string; beside: Beside } | null = null
  /**
   * From now on this goes to the device with every new document, in the same
   * transaction. A document that is ahead of it holds changes that the server
   * does not send again, and then nobody can say whose they were.
   */
  accompany(scope: string, fileId: string, beside: Beside) {
    this.notes = { key: noteKey(scope, fileId), beside }
  }
  /** Stores it now, beside the document that is here already. It holds the note's text too, so it is on the device only while that is. */
  async keep(scope: string, fileId: string, beside: Beside): Promise<void> {
    const tx = (await this.db.get()).transaction(["rooms", "notes"], "readwrite")
    const there = tx.objectStore("rooms").getKey(this.key)
    there.onsuccess = () => {
      if (there.result !== undefined) putBeside(tx.objectStore("notes"), noteKey(scope, fileId), beside)
    }
    await finished(tx)
  }
  private async write(work: (updates: IDBObjectStore, batches: IDBObjectStore, rooms: IDBObjectStore, notes: IDBObjectStore) => void): Promise<void> {
    try {
      const tx = (await this.db.get()).transaction(["updates", "batches", "rooms", "notes"], "readwrite", { durability: "strict" })
      const go = () => work(tx.objectStore("updates"), tx.objectStore("batches"), tx.objectStore("rooms"), tx.objectStore("notes"))
      await new Promise<void>((resolve, reject) => {
        finished(tx).then(resolve, reject)
        if (!this.made) return go()
        const there = tx.objectStore("rooms").getKey(this.key)
        there.onsuccess = () => {
          try {
            if (there.result !== undefined) return go()
          } catch (error) {
            reject(error)
          }
          tx.abort()
        }
      })
      this.made = true
    } catch (error) {
      this.db.reset()
      throw error
    }
  }
  async load(): Promise<Stored | null> {
    const tx = (await this.db.get()).transaction(["updates", "batches", "rooms"], "readonly")
    const [document, edits, batch] = await Promise.all([
      answer<Document | undefined>(tx.objectStore("rooms").get(this.key)),
      answer<Edit[]>(tx.objectStore("updates").index("room").getAll(this.key)),
      answer<Batch | undefined>(tx.objectStore("batches").get(this.key)),
    ])
    if (document) this.made = true
    return document ? { ...document, edits: edits.sort((a, b) => a.order - b.order), batch: batch ?? null } : null
  }
  private record({ order, update }: { order: number; update: Uint8Array }): Edit {
    return { id: `${this.key}#${order}`, room: this.key, order, update }
  }
  append(edit: { order: number; update: Uint8Array }) {
    return this.write((updates) => {
      updates.put(this.record(edit))
    })
  }
  setBatch(batch: Batch) {
    return this.write((_, batches) => {
      batches.put(batch, this.key)
    })
  }
  private put(document: Document, rooms: IDBObjectStore, notes: IDBObjectStore) {
    rooms.put(document, this.key)
    if (this.notes) putBeside(notes, this.notes.key, this.notes.beside)
  }
  remember(document: Document) {
    return this.write((_updates, _batches, rooms, notes) => this.put(document, rooms, notes))
  }
  /** Exactly this and nothing else, all or nothing: after an answer, for another document, and when storage works again. */
  replace(document: Document, edits: readonly { order: number; update: Uint8Array }[], batch: Batch | null) {
    return this.write((updates, batches, rooms, notes) => {
      const records = edits.map((edit) => this.record(edit)),
        ids = new Set<IDBValidKey>(records.map(({ id }) => id))
      const known = updates.index("room").getAllKeys(this.key)
      known.onsuccess = () => {
        for (const id of known.result) if (!ids.has(id)) updates.delete(id)
      }
      for (const record of records) updates.put(record)
      if (batch) batches.put(batch, this.key)
      else batches.delete(this.key)
      this.put(document, rooms, notes)
    })
  }
  remove() {
    return this.write((updates, batches, rooms) => {
      const known = updates.index("room").getAllKeys(this.key)
      known.onsuccess = () => {
        for (const id of known.result) updates.delete(id)
      }
      batches.delete(this.key)
      rooms.delete(this.key)
    })
  }
}
