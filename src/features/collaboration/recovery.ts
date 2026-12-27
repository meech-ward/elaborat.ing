import { holdsText, journalKey, journalName, LiveJournal, type JournalName, type LiveDatabase, type Stored, type SyncMode } from "./journal"
import { applyChanges, type Merge } from "../../../shared/text-merge"
import { LiveRemoteError, LiveSession, storedIn, storedText, type LiveRemote } from "./session"

export { journalKey, journalName, type JournalName } from "./journal"

export const lockName = (key: string) => `live-journal:${key}`
/** Held beside a journal's lock by `sendWaiting`, which has it for a moment. An open tab keeps it. */
const sendingName = (key: string) => `live-sending:${key}`

/** Every journal on this device that belongs to this account, or to one note. */
async function journals(db: LiveDatabase, wanted: { account: string } | { scope: string; fileId?: string }) {
  const request = (await db.get()).transaction("rooms", "readonly").objectStore("rooms").getAllKeys()
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return keys.flatMap((key) => {
    const name = journalName(String(key))
    const mine =
      name && ("account" in wanted ? name.account === wanted.account : name.scope === wanted.scope && name.fileId === (wanted.fileId ?? name.fileId))
    return mine ? [name] : []
  })
}
const loadAll = async (db: LiveDatabase, note: Omit<JournalName, "writer">) =>
  Promise.all(
    (await journals(db, note)).map(async ({ writer }) => ({ writer, stored: await new LiveJournal(db, journalKey({ ...note, writer })).load() })),
  )
/** The caller gets a failure from the lock. Firefox, leaving the page meanwhile, can also report this promise as uncaught. */
const quiet = <T>(running: Promise<T>) => {
  running.catch(() => {})
  return running
}
/** Runs `work` while no other tab has the journal; with null when one has it. */
function withJournal<T>(locks: LockManager, key: string, wait: number, work: (free: boolean) => Promise<T>): Promise<T> {
  const options = wait ? { signal: AbortSignal.timeout(wait) } : { ifAvailable: true }
  let asked = false
  return locks
    .request(lockName(key), options, (lock) => {
      asked = true
      return quiet(work(Boolean(lock)))
    })
    .catch((error: unknown) => {
      if (asked) throw error
      return work(false)
    }) as Promise<T>
}

/**
 * The journal for a note being opened, and the lock that keeps other tabs out
 * of it. Reloading a tab finds its own again; a new tab continues one that a
 * closed or crashed tab left, text first; else it gets a new one.
 */
export async function acquireJournal(
  db: LiveDatabase,
  note: Omit<JournalName, "writer">,
  tab: Pick<Storage, "getItem" | "setItem"> = sessionStorage,
  locks: LockManager = navigator.locks,
): Promise<{ journal: LiveJournal; release: () => void }> {
  const remembered = `live-journal:${JSON.stringify([note.scope, note.fileId])}`,
    own = tab.getItem(remembered)
  const rank = ({ writer, stored }: { writer: string; stored: Stored | null }) => (writer === own ? 0 : stored && holdsText(stored) ? 1 : 2)
  const writers = (await loadAll(db, note)).sort((a, b) => rank(a) - rank(b)).map(({ writer }) => writer)
  for (;;) {
    const writer = writers.shift() ?? crypto.randomUUID(),
      key = journalKey({ ...note, writer })
    const take = (wait: number) =>
      new Promise<(() => void) | null>((resolve, reject) => {
        withJournal(locks, key, wait, (free) => (free ? new Promise<void>((done) => resolve(done)) : Promise.resolve(resolve(null)))).catch(reject)
      })
    const isSending = async () => Boolean((await locks.query()).held?.some(({ name }) => name === sendingName(key)))
    // After a reload the page before may still hold its own. A copied tab gives up and gets a new one.
    const release = writer === own ? await take(1000) : ((await take(0)) ?? (await take((await isSending()) ? 1000 : 0)))
    if (!release) continue
    tab.setItem(remembered, writer)
    return { journal: new LiveJournal(db, key), release }
  }
}

/**
 * Moves what the ordinary editor has not saved into the live note, once: also
 * with the note open in two tabs, and when the page closes halfway. `draft`
 * reads it, or null; `name` is the same for the same draft. `discard` removes
 * it when the journal has the text. Rejects, with nothing discarded, when the
 * journal cannot be written.
 */
export function takeDraft(
  db: LiveDatabase,
  note: Omit<JournalName, "writer">,
  session: LiveSession,
  draft: () => Promise<{ name: string; base: string; text: string } | null>,
  discard: () => Promise<void>,
  locks: LockManager = navigator.locks,
): Promise<void> {
  const take = async () => {
    const found = await draft()
    if (found) {
      // A tab that closed before it could discard the draft left its name in its own journal.
      const elsewhere = !session.hasDraft(found.name) && (await loadAll(db, note)).some(({ stored }) => stored?.drafts.includes(found.name))
      if (!elsewhere) await session.addDraft(found.name, found.base, found.text)
      await discard()
    }
    await session.forgetDrafts()
  }
  return locks.request(`live-draft:${JSON.stringify([note.scope, note.fileId])}`, () => quiet(take()))
}

/**
 * A project's notes with text that is only on this device, also in other tabs,
 * for what works with files that are not open: a download, a move, the list of
 * unsaved files. `placedIn` puts what was typed in the saved file as it is now.
 */
export async function textLeft(db: LiveDatabase, scope: string): Promise<(JournalName & { mode: SyncMode; text: string; private: boolean; placedIn: (content: string) => Merge })[]> {
  const found = await Promise.all(
    (await journals(db, { scope })).map(async (name) => ({ name, stored: await new LiveJournal(db, journalKey(name)).load() })),
  )
  return found.flatMap(({ name: { fileId, writer }, stored }) => {
    if (!stored || !(stored.edits.length || stored.batch)) return []
    const { mode } = stored
    return [{ scope, fileId, writer, mode, text: storedText(stored), private: mode !== "live" && stored.approved === null, placedIn: (content: string) => storedIn(stored, content) }]
  })
}

/** The project's files as the ordinary editor keeps them (`ProjectFileStore`, `WorkspaceStore`). */
export type OrdinaryFiles = {
  listEntries(): Promise<{ files: { path: string; server: { id: string } | null; draft: boolean; unsynced: boolean; conflict: boolean }[] }>
  read(path: string): Promise<{ savedContent: string | null; revision: string | null }>
  persistDrafts(entries: { path: string; content: string; baseRevision: string | null }[]): Promise<void>
}
/**
 * Live editing was switched off for a project: what was typed in its closed
 * live notes and is only on this device goes on as unsaved text of the
 * ordinary editor. Where someone else changed the same words, both stay. A
 * file that has a draft or something to settle first is left for the next time.
 */
export async function handOver(db: LiveDatabase, scope: string, files: OrdinaryFiles, locks: LockManager = navigator.locks): Promise<void> {
  for (const name of await journals(db, { scope }))
    await withJournal(locks, journalKey(name), 0, async (free) => {
      if (!free) return
      const journal = new LiveJournal(db, journalKey(name)),
        stored = await journal.load()
      if (!stored) return
      if (stored.edits.length || stored.batch) {
        const file = (await files.listEntries()).files.find(({ server }) => server?.id === name.fileId)
        if (!file || file.draft || file.unsynced || file.conflict) return
        const { savedContent, revision } = await files.read(file.path)
        if (savedContent === null) return
        const { changes, clashes } = storedIn(stored, savedContent)
        const both = [...changes, ...clashes.filter(({ mine }) => mine).map(({ to, mine, theirs }) => ({ from: to, to, insert: `${/\n/.test(mine + theirs) ? "\n" : " "}${mine}` }))]
        const content = applyChanges(savedContent, both.sort((a, b) => a.from - b.from || a.to - b.to))
        if (content !== savedContent) await files.persistDrafts([{ path: file.path, content, baseRevision: revision }])
      }
      await journal.remove()
    })
}

/** `waiting` is sent at the next chance, `off` says that live editing is off now; the others need the person. */
export type LeftText = JournalName & { mode: SyncMode; reason: "waiting" | "private" | "refused" | "passage" | "off" }
/**
 * Sends what was typed in Live in notes that are not open now: offline, or in a
 * tab that closed before it arrived. A private draft goes only as far as a Save
 * covered it. Returns the journals that still hold text, for the person to
 * open, copy or discard.
 */
export async function sendWaiting(
  db: LiveDatabase,
  account: string,
  remoteOf: (note: { projectId: string; fileId: string }) => LiveRemote,
  locks: LockManager = navigator.locks,
  /** Projects where live editing is known to be off are not asked about. */
  on: (scope: string) => boolean = () => true,
): Promise<LeftText[]> {
  const left: LeftText[] = []
  for (const { scope, projectId, fileId, writer } of await journals(db, { account })) {
    if (!on(scope)) continue
    const name = { scope, fileId, writer },
      key = journalKey(name)
    // An open tab holds its journal and sends it itself.
    const send = async (free: boolean) => {
      if (!free) return
      const journal = new LiveJournal(db, key),
        stored = await journal.load()
      if (!stored) return
      if (!holdsText(stored)) return stored.drafts.length ? undefined : journal.remove()
      const { mode } = stored
      const session = await LiveSession.open(remoteOf({ projectId, fileId }), journal, { version: stored.room.saved_version, content: "" })
      try {
        if (session.sending) await session.send()
      } catch (error) {
        if (!(error instanceof LiveRemoteError)) throw error
      }
      const refused = !session.canEdit || (session.stopped !== null && session.stopped !== "off")
      if (session.pending) left.push({ ...name, mode, reason: session.stopped === "off" ? "off" : !session.sending ? "private" : refused ? "refused" : "waiting" })
      else if (session.kept.length) left.push({ ...name, mode, reason: "passage" })
      else if (!stored.drafts.length) await journal.remove()
    }
    await locks.request(sendingName(key), { ifAvailable: true }, (first) => quiet(first ? withJournal(locks, key, 0, send) : Promise.resolve()))
  }
  return left
}
