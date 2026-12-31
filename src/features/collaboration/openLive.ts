/** Opens a live note. Loads with Yjs, the first time a project where live editing is on shows a note. */
import type { DocumentSnapshot } from "@/features/document"
import { accountOf } from "@/features/project-storage/model"
import { openTextChanged } from "@/features/project-storage/openText"
import type { StoreState } from "@/lib/documentStore"
import { accountClient } from "@/lib/supabase/client"
import type { LiveBinding, LiveLooking, LiveShown, LiveState, LiveTextStore, LiveTextView } from "./binding"
import { Changes } from "./changes"
import { LiveConnection, type LiveStatus } from "./connection"
import { decideLive } from "./decisions"
import { holdsText, liveDatabase, type LiveJournal, type SyncMode } from "./journal"
import { LiveStore } from "./liveStore"
import { LiveView } from "./liveView"
import { People } from "./people"
import { acquireJournal, lockName, takeDraft, takeLeft } from "./recovery"
import { SupabaseLiveRemote } from "./remote"
import { LiveRemoteError, LiveSession } from "./session"

export { carryUnsent } from "@/features/suggestions/carryUnsent"
export { createLocalTextStore } from "./localTextStore"

/** "Saved" is said when nothing has been typed or sent this long, so typing changes the status twice and not at every key. */
const SAVED_AFTER = 1_000
/** Text is sent within two seconds. What has waited two more is late, and the tab shows it. */
const LATE_AFTER = 4_000
/** An open copy of a note counts for 45 seconds on the server. */
const HERE_EVERY = 30_000
/** How often the note is asked for while no signal can arrive, such as in a network that lets no web sockets through. */
const ASK_EVERY = 5_000
/** It shows someone as writing for 8 seconds after it was told so. */
const WRITING_EVERY = 5_000
/** A tab that reloads has its journal back by then. The one that was closed does not come back. */
const LEFT_AFTER = 2_000

/** Brings a version back or undoes an agent's, in a note that is open here or not (`bringBack.ts`). */
export const decide = (scope: string, projectId: string, fileId: string, action: "restore" | "revert", version: number, id: string) =>
  decideLive(new SupabaseLiveRemote(accountClient(accountOf(scope)), projectId, fileId), action, version, undefined, id)

/** For one rendered view, starting from the document it has on screen. It listens while it has subscribers. */
export const viewOf = (text: LiveTextStore, document: DocumentSnapshot): LiveTextView => new LiveView(text, document)

export type LiveOpening = {
  /** `WorkspaceStore.persistenceKey`: account and project. */
  scope: string
  projectId: string
  fileId: string
  path: string
  /** The newest saved version on this device, with exactly the server's text. */
  saved: { version: number; content: string }
  /** How this person works on this note. */
  mode: SyncMode
  /** There is an unsaved draft from before this visit. It stays private until the person saves. */
  fromBefore: boolean
  /** The project can only be read here, as far as this device knows. The server's first answer decides. */
  reads: boolean
  /** The ordinary editor's draft, or null. `name` is the same for the same draft. */
  draft: () => Promise<{ name: string; base: string; text: string } | null>
  /** Removes that draft: the live note has it. */
  discard: () => Promise<void>
}

/** The sentence for a save that did not reach the server. */
export function notSaved(error: unknown): string {
  const code = error instanceof LiveRemoteError ? error.code : "failed"
  if (code === "network") return "You are offline. Your changes are kept on this device and sent when you reconnect."
  if (code === "access") return "You cannot change this note any more. Your text is kept on this device."
  if (code === "archived") return "This project is archived. Your text is kept on this device."
  if (code === "limit") return "This project is full. Your text is kept on this device."
  if (code === "too-large" || code === "invalid") return "This note is too large to save. Your text is kept on this device."
  return "The server did not answer. Your changes are kept on this device and sent again soon."
}

function stateOf({ connection, refusal, stopped, ended, canEdit, pending, sending, stored, mode }: LiveStatus): LiveState {
  if (stopped === "off") return "off"
  // Someone who left the project in another tab took its text from this device.
  if (!stored && !(stopped === "access" && !pending)) return "not-kept"
  if (stopped === "archived") return "archived"
  if (stopped === "access") return "no-access"
  if (ended && !pending) return "ended"
  if (!canEdit) return "view-only"
  if (refusal) return "refused"
  if (connection === "offline") return "offline"
  if (!pending) return "saved"
  if (mode !== "live" && !sending) return "private"
  return connection === "waiting" ? "retrying" : "saving"
}

export async function openLive({ scope, projectId, fileId, path, saved, mode, fromBefore, reads, draft, discard }: LiveOpening): Promise<LiveBinding> {
  const db = liveDatabase(),
    userId = accountOf(scope),
    remote = new SupabaseLiveRemote(accountClient(userId), projectId, fileId),
    { journal, release, otherWriters } = await acquireJournal(db, { scope, fileId })
  try {
    const first = fromBefore && mode === "live" ? "manual-live" : mode,
      session = await LiveSession.open(remote, journal, { ...saved, path }, first)
    if (reads) session.canEdit = false
    // Text typed in Live that has not arrived still goes. Only a private draft that a live note kept holds the note in its own mode: Live would share it.
    if (session.mode !== first && !(first === "live" && session.draft)) await session.setMode(first)
    await takeDraft(db, { scope, fileId }, session, draft, discard)
    const changes = new Changes(session, userId, {
      recall: () => db.recall(scope, fileId),
      keep: (beside) => journal.keep(scope, fileId, beside),
      accompany: (beside) => journal.accompany(scope, fileId, beside),
    }, remote)
    // It stays in that mode when the draft is saved too, as its menu says.
    return new Binding(scope, remote, session, journal, changes, userId, release, fromBefore ? mode : session.mode, fromBefore, otherWriters)
  } catch (error) {
    // The project may have left this device meanwhile. Text that was here before stays for the next try.
    const stored = await journal.load().catch(() => null)
    if (stored && !holdsText(stored)) await journal.remove().catch(() => {})
    release()
    throw error
  }
}

class Binding implements LiveBinding {
  readonly fileId: string
  readonly journal: string
  readonly parts: LiveBinding["parts"]
  private readonly connection: LiveConnection
  private current: LiveStore | null = null
  private value: LiveShown
  private readonly listeners = new Set<() => void>()
  private readonly stops: (() => void)[]
  private quiet: ReturnType<typeof setTimeout> | undefined
  private looks: ReturnType<typeof setTimeout> | undefined
  private readonly peer = crypto.randomUUID()
  readonly people: People
  /** When something was last typed here, and when the server was last told. */
  private typedAt = 0
  private toldAt = 0
  private closing: Promise<void> | null = null

  constructor(
    private readonly scope: string,
    private readonly remote: SupabaseLiveRemote,
    private readonly session: LiveSession,
    private readonly disk: LiveJournal,
    readonly changes: Changes,
    userId: string,
    private readonly release: () => void,
    /** The mode the person chose. A draft of the ordinary editor from before keeps the note in another until it is saved. */
    private chosen: SyncMode,
    private fromBefore: boolean,
    otherWriters: boolean,
  ) {
    this.fileId = remote.fileId
    this.journal = disk.key
    this.parts = { session, remote }
    this.connection = new LiveConnection(session, remote)
    this.value = this.look()
    this.people = new People(userId, () => this.who(remote.presence(this.peer)))
    const here = setInterval(() => {
      this.here()
      // A connection that is gone can look open for most of a minute.
      if (navigator.onLine) this.connection.refresh()
    }, HERE_EVERY)
    const ask = setInterval(() => {
      if (navigator.onLine && !remote.joined) this.connection.refresh()
    }, ASK_EVERY)
    this.stops = [
      this.connection.subscribe(() => this.changed()),
      remote.subscribePresence(() => this.who(remote.presence(this.peer))),
      session.onText(({ remote }) => {
        if (!remote) this.typing()
      }),
      session.onShared(({ operations, own }) => {
        const last = operations.at(-1)
        if (last?.actor_id && !own)
          this.people.wrote({ actor_id: last.actor_id, name: last.actor_name, via_agent: last.via_agent, agent_name: last.agent_name }, Date.parse(last.created_at))
      }),
      () => this.people.dispose(),
      () => clearInterval(here),
      () => clearInterval(ask),
      () => clearTimeout(this.quiet),
      () => clearTimeout(this.looks),
    ]
    this.here()
    if (otherWriters) this.lookForDrafts()
  }

  /** Edits go out more often while somebody else has the note open. */
  private who(asked: ReturnType<SupabaseLiveRemote["presence"]>) {
    asked.then(
      (peers) => {
        this.connection.together = peers.some(({ peer_id }) => peer_id !== this.peer)
        this.people.read(peers)
      },
      () => this.people.read(null),
    )
  }
  private here() {
    // Others see who is typing. What is typed in private is nobody's business.
    const writing = Date.now() - this.typedAt < WRITING_EVERY && this.session.mode === "live" && this.session.canEdit
    if (writing) this.toldAt = Date.now()
    this.who(this.remote.presence(this.peer, writing ? "editing" : "viewing"))
  }
  private typing() {
    this.typedAt = Date.now()
    if (this.typedAt - this.toldAt >= WRITING_EVERY) this.here()
  }

  private look(): LiveShown {
    const status = this.connection.snapshot(),
      { mode, pending, draft, incoming, kept } = status,
      state = stateOf(status),
      { waitingSince } = this.connection
    const late = waitingSince !== null && Date.now() - waitingSince >= LATE_AFTER
    return {
      mode,
      state,
      offline: status.connection === "offline",
      projectFull: state === "refused" && status.refusal === "limit",
      dirty: pending && (mode !== "live" || state !== "saving" || late),
      draft,
      fromBefore: this.fromBefore && pending,
      thenLive: this.fromBefore && draft && this.chosen === "live",
      waiting: incoming,
      kept,
    }
  }
  private changed = () => {
    this.changes.settled()
    clearTimeout(this.quiet)
    const status = this.connection.snapshot()
    // The draft from before is saved: the note goes on in the person's own mode.
    if (!status.pending && !this.closing) {
      this.fromBefore = false
      if (status.mode !== this.chosen) void this.connection.setMode(this.chosen)
    }
    const next = this.look()
    // A refused edit does not say whether the person may still read the note.
    if (next.state === "no-access" && this.value.state !== "no-access") this.connection.refresh()
    if (next.state === "saved" && this.value.state === "saving" && next.kept === this.value.kept) {
      this.quiet = setTimeout(() => this.show(this.look()), SAVED_AFTER)
      return
    }
    const { waitingSince } = this.connection
    if (next.state === "saving" && !next.dirty && waitingSince !== null) this.quiet = setTimeout(this.changed, Math.max(50, waitingSince + LATE_AFTER - Date.now()))
    this.show(next)
  }
  private show(next: LiveShown) {
    if ((Object.keys(next) as (keyof LiveShown)[]).every((key) => next[key] === this.value[key])) return
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
  shown = {
    snapshot: () => this.value,
    subscribe: (listener: () => void) => {
      this.listeners.add(listener)
      return () => {
        this.listeners.delete(listener)
      }
    },
  }

  store(from: StoreState) {
    // Two stores over one session would each keep the places of Undo.
    this.current?.dispose()
    return (this.current = new LiveStore(this.session, from))
  }
  add(name: string, base: string, text: string) {
    // When this browser cannot keep it, `LiveShown` says so, and it is sent all the same.
    this.session.addDraft(name, base, text).catch(() => {})
  }
  async save() {
    try {
      await this.connection.save()
    } catch (error) {
      throw new Error(notSaved(error), { cause: error })
    }
  }
  async version() {
    if (this.session.mode === "live" && this.session.pending && !this.session.stopped) return this.save()
    try {
      await this.remote.save()
    } catch (error) {
      throw new Error(notSaved(error), { cause: error })
    }
  }
  keep() {
    return this.session.persist()
  }
  unsaved() {
    return this.session.pending
  }
  atRisk() {
    const { connection, refusal } = this.connection.snapshot(),
      { session } = this
    if (session.stopped === "access" && !session.pending) return false
    return !session.stored || session.unwritten || (session.sending && (connection === "offline" || connection === "waiting" || refusal !== null))
  }
  text() {
    return this.session.text()
  }
  takenText() {
    return this.session.takenText()
  }
  async setMode(mode: SyncMode) {
    this.chosen = mode
    // They chose to share it.
    if (mode === "live") this.fromBefore = false
    await this.connection.setMode(mode)
  }
  follow(mode: SyncMode) {
    if (mode === this.chosen || (mode === "live" && this.session.draft)) return
    this.setMode(mode).catch(() => {})
  }
  holdIncoming(on: boolean) {
    this.connection.holdIncoming(on).catch(() => {})
  }
  looking(place: LiveLooking) {
    this.changes.looking(place)
  }
  seen() {
    this.changes.seen()
  }
  placeOf(passage: number) {
    return this.changes.placeOf(passage)
  }
  async takeIn() {
    try {
      await this.connection.takeIn()
    } catch (error) {
      throw new Error("The changes could not be loaded. Try again when you are online.", { cause: error })
    }
  }
  discard() {
    return this.connection.discard()
  }
  settle(passage: LiveShown["kept"][number]) {
    this.connection.settle(passage)
  }
  placedIn(content: string) {
    return this.session.placedIn(content)
  }
  abandon() {
    return this.end(() => this.disk.remove())
  }
  refresh(checkTabs = true) {
    this.connection.refresh()
    this.here()
    if (checkTabs) this.lookForDrafts()
  }
  private lookForDrafts() {
    this.looks ??= setTimeout(() => {
      this.looks = undefined
      this.takeLeft().catch(() => {})
    }, LEFT_AFTER)
  }
  /** What a closed tab left of this note has to be where the person looks for it. */
  private async takeLeft() {
    const { scope, fileId, session, journal } = this
    if (this.closing || !(await this.connection.told(() => takeLeft(liveDatabase(), { scope, fileId }, session, journal)))) return
    this.fromBefore = true
    this.changed()
  }
  flush() {
    void this.connection.flush()
  }
  close() {
    return this.end(async () => {})
  }
  private end(last: () => Promise<void>): Promise<void> {
    return (this.closing ??= (async () => {
      this.remote.presence(this.peer, "left").catch(() => {})
      try {
        this.changes.looking("left")
        // What is typed last still arrives, and is the person's own.
        await this.connection.close()
        await last()
      } finally {
        await this.changes.close()
        for (const stop of this.stops) stop()
        this.current?.dispose()
        this.release()
        // A note that was deleted leaves what was typed in it to a file of its own, as soon as the files are listed again.
        if (this.session.stopped === "access") void navigator.locks.request(lockName(this.journal), () => openTextChanged(this.scope))
      }
    })())
  }
}
