import { holdsText, journalKey, journalName, LiveJournal, type JournalName, type LiveDatabase, type Stored, type SyncMode } from "./journal"
import { applyChanges } from "../../../shared/text-merge"
import type { NewestText } from "@/features/project-storage/openText"
import { keptPassages, placeKept, type Kept } from "./kept"
import { passageKey, passagesLeft } from "./passages"
import { LiveRemoteError, LiveSession, storedIn, storedShared, storedText, type LiveRemote } from "./session"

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

/** The journals this tab wrote last, newest first, by their random names alone: nothing here says whose or of what. */
const OWN = "live-writers"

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
): Promise<{ journal: LiveJournal; release: () => void; otherWriters: boolean }> {
  const own = new Set((tab.getItem(OWN) ?? "").split(" "))
  const rank = ({ writer, stored }: { writer: string; stored: Stored | null }) => (own.has(writer) ? 0 : stored && holdsText(stored) ? 1 : 2)
  const writers = (await loadAll(db, note)).sort((a, b) => rank(a) - rank(b)).map(({ writer }) => writer)
  const existing = new Set(writers)
  for (;;) {
    const writer = writers.shift() ?? crypto.randomUUID(),
      key = journalKey({ ...note, writer })
    const take = (wait: number) =>
      new Promise<(() => void) | null>((resolve, reject) => {
        withJournal(locks, key, wait, (free) => (free ? new Promise<void>((done) => resolve(done)) : Promise.resolve(resolve(null)))).catch(reject)
      })
    const isSending = async () => Boolean((await locks.query()).held?.some(({ name }) => name === sendingName(key)))
    // After a reload the page before may still hold its own. A copied tab gives up and gets a new one.
    const release = own.has(writer) ? await take(1000) : ((await take(0)) ?? (await take((await isSending()) ? 1000 : 0)))
    own.delete(writer)
    if (!release) continue
    tab.setItem(OWN, [writer, ...own].slice(0, 200).join(" ").trim())
    existing.delete(writer)
    return { journal: new LiveJournal(db, key), release, otherWriters: existing.size > 0 }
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
 * What a tab left in its journal when it was closed and nothing sends by itself,
 * a private draft and passages that wait for a choice, goes on in the note that
 * is open here, once. True when there was some.
 */
export async function takeLeft(db: LiveDatabase, note: Omit<JournalName, "writer">, session: LiveSession, own: string, locks: LockManager = navigator.locks): Promise<boolean> {
  let taken = false
  for (const { writer } of await journals(db, note)) {
    const key = journalKey({ ...note, writer })
    if (key === own) continue
    await withJournal(locks, key, 0, async (free) => {
      const journal = new LiveJournal(db, key),
        stored = free ? await journal.load() : null
      if (!stored || !holdsText(stored) || (typedIn(stored) && !isPrivate(stored)) || !(await session.takeLeft(writer, stored))) return
      await journal.remove()
      taken = true
    })
  }
  return taken
}

/**
 * A project's notes with text that is only on this device, also in other tabs,
 * for what works with files that are not open: a move, the list of unsaved
 * files. `textIn` puts what was typed in the saved file as it is now.
 */
export async function textLeft(db: LiveDatabase, scope: string, keys?: readonly string[]): Promise<(JournalName & { mode: SyncMode; text: string; private: boolean; textIn: (content: string) => string })[]> {
  // A file listing already has the journal keys. Use that same snapshot
  // when deciding which drafts belong beside the saved files.
  const names = keys ? keys.flatMap(key => {
    const name = journalName(key)
    return name?.scope === scope ? [name] : []
  }) : await journals(db, { scope })
  const found = await Promise.all(
    names.map(async (name) => ({ name, stored: await new LiveJournal(db, journalKey(name)).load() })),
  )
  return found.flatMap(({ name: { fileId, writer }, stored }) => {
    if (!stored || !typedIn(stored)) return []
    const { mode } = stored
    return [{ scope, fileId, writer, mode, text: storedText(stored), private: isPrivate(stored), textIn: (content: string) => allIn({ ...stored, kept: [] }, content) }]
  })
}

const typedIn = ({ edits, batch }: Stored) => edits.length > 0 || batch !== null
/** What was typed waits for the person's Save. */
const isPrivate = ({ mode, approved }: Stored) => mode !== "live" && approved === null
/** A passage of this person's that the note does not have. Words they took out are nothing to lose. */
const keptIn = ({ kept }: { kept: readonly Kept[] }) => kept.filter(({ mine }) => mine.trim())
/** The text with these passages in it, each beside the words that took its place. */
const withKept = (content: string, kept: readonly Kept[]) =>
  kept.reduce((text, passage) => {
    const changes = placeKept(text, passage, "both")
    return changes ? applyChanges(text, changes) : `${text.trimEnd()}\n\n${passage.mine.trim()}\n`
  }, content)
/**
 * Everything of this person's that a journal holds, put in other text. Where
 * someone else changed the same words both are there, and a passage whose
 * place cannot be told any more stands at the end: no word is left out.
 */
function allIn(stored: Stored, content: string, waiting?: readonly Kept[]): string {
  const merge = typedIn(stored) ? storedIn(stored, content) : null
  const changes = merge?.changes ?? []
  // A switch interrupted after keeping passages can leave the same words
  // in this journal. The ordinary editor still offers them separately.
  // Including them here would turn them into an edit on the next open.
  const kept = waiting?.length ? new Set(waiting.map(passageKey)) : null
  const include = (passage: Kept) => !kept?.has(passageKey(passage))
  const clashes = kept && merge ? keptPassages(merge).filter(include) : merge?.clashes ?? []
  const both = [...changes, ...clashes.filter(({ mine }) => mine).map(({ to, mine, theirs }) => ({ from: to, to, insert: `${/\n/.test(mine + theirs) ? "\n" : " "}${mine}` }))]
  return withKept(applyChanges(content, both.sort((a, b) => a.from - b.from || a.to - b.to)), keptIn(stored).filter(include))
}

/** `shown`: what this page's open note says of itself, and `own` the journal it writes. */
export type WholeText = (saved: string, version: number | undefined, shown: NewestText | null, own: string | undefined) => NewestText | null
/**
 * The newest text of each of a project's notes that this device knows, whichever
 * tab has it open: what others wrote and no version has yet, and everything
 * typed here that did not reach the server, for whoever copies the project or
 * takes it from this device. It reads every journal, so not for lists.
 * `passages` are those of notes that are not live any more (`passages.ts`).
 */
export async function wholeTexts(db: LiveDatabase, scope: string, only?: string, passages: ReadonlyMap<string, readonly Kept[]> = new Map()): Promise<Map<string, WholeText>> {
  const found = await Promise.all((await journals(db, { scope, fileId: only })).map(async (name) => ({ key: journalKey(name), fileId: name.fileId, stored: await new LiveJournal(db, journalKey(name)).load() })))
  const notes = new Map<string, { key: string; stored: Stored }[]>()
  for (const { key, fileId, stored } of found) if (stored) notes.set(fileId, [...(notes.get(fileId) ?? []), { key, stored }])
  const whole = new Map([...notes].map(([fileId, tabs]): [string, WholeText] => {
    const newest = tabs.map(({ stored }) => stored).sort((a, b) => b.room.saved_version - a.room.saved_version || b.room.sequence - a.room.sequence)[0]
    return [fileId, (saved, version, shown, own) => {
      const { room } = newest,
        ahead = version !== undefined && room.session !== null && (room.saved_version > version || (room.saved_version === version && room.sequence > room.saved_sequence))
      const from = shown?.text ?? (ahead ? storedShared(newest) : saved)
      let text = from,
        unsaved = shown?.unsaved ?? null
      for (const { key, stored } of tabs) {
        const typed = typedIn(stored),
          mine = key === own ? { ...stored, edits: [], batch: null } : stored,
          next = allIn(mine, text, passages.get(fileId))
        const waits = keptIn(stored).length > 0 || (typed && isPrivate(stored))
        if (next !== text || (typed && key === own && stored.mode === "live")) unsaved = waits || unsaved === "private" ? "private" : "waiting"
        text = next
      }
      return unsaved || text !== saved ? { text, unsaved, ...(!shown && from !== saved ? { shared: from } : {}) } : null
    }]
  }))
  for (const [fileId, kept] of passages) {
    if (only !== undefined && fileId !== only) continue
    const others = whole.get(fileId)
    whole.set(fileId, (saved, version, shown, own) => {
      const under = others ? others(saved, version, shown, own) : shown,
        text = withKept(under?.text ?? saved, keptIn({ kept }))
      return text === (under?.text ?? saved) ? under : { ...under, text, unsaved: "private" }
    })
  }
  return whole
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
      if (typedIn(stored) || keptIn(stored).length) {
        const file = (await files.listEntries()).files.find(({ server }) => server?.id === name.fileId)
        if (!file || file.draft || file.unsynced || file.conflict) return
        const { savedContent, revision } = await files.read(file.path)
        if (savedContent === null) return
        const content = allIn(stored, savedContent, passagesLeft(scope, name.fileId))
        if (content !== savedContent) await files.persistDrafts([{ path: file.path, content, baseRevision: revision }])
      }
      await journal.remove()
    })
}

/** A note that the project does not have any more, with everything typed in it here. Null when that says nothing new. */
function deletedNote(stored: Stored): { path: string; content: string } | null {
  const shared = storedShared(stored),
    content = allIn(stored, shared)
  return content === shared ? null : { path: stored.path ?? "Deleted note.md", content }
}
/** For whoever counts what is only on this device, open in a tab or not. */
export async function deletedNotes(db: LiveDatabase, gone: readonly string[]) {
  const found = await Promise.all(gone.map((key) => new LiveJournal(db, key).load()))
  return found.flatMap((stored) => (stored && deletedNote(stored)) ?? [])
}
/**
 * Someone deleted these notes elsewhere: the project has no file any more that
 * shows what was typed in them here. `keep` gives it one, and is asked again
 * with the same text when the page closes halfway. False when nothing changed:
 * an open tab still shows its own.
 */
export async function keepDeleted(db: LiveDatabase, gone: readonly string[], keep: (note: { path: string; content: string }) => Promise<void>, locks: LockManager = navigator.locks): Promise<boolean> {
  const held = new Set((await locks.query()).held?.map(({ name }) => name))
  let changed = false
  for (const key of gone)
    await withJournal(locks, key, held.has(sendingName(key)) ? 1_000 : 0, async (free) => {
      if (!free) return
      const journal = new LiveJournal(db, key),
        stored = await journal.load()
      changed = true
      const note = stored && deletedNote(stored)
      if (note) await keep(note)
      if (stored) await journal.remove()
    })
  return changed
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
