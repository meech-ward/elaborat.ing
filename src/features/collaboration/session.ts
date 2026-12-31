import * as Y from "yjs"
import { undoText } from "../../../shared/live-undo"
import {
  applyTextChanges,
  changesFromDelta,
  decodeBytes,
  encodeBytes,
  hydrateLiveRoom,
  LIVE_LOCAL,
  LIVE_REMOTE,
  LIVE_UPDATE_LIMIT,
  seedLiveDocument,
  type LiveOperation,
  type LiveRead,
  type LiveRoom,
  type LiveWriter,
} from "../../../shared/live-note"
import { holdsText, type Batch, type KnownRoom, type LiveJournal, type Stored, type SyncMode } from "./journal"
import { keptPassages, type Kept } from "./kept"
import { mergeText, textChanges, type Merge, type TextChange } from "../../../shared/text-merge"

/** The codes of supabase/functions/_shared/liveNotes.ts. */
export type LiveCode =
  "off" | "changed" | "review" | "writer" | "busy" | "passage" | "access" | "archived" | "limit" | "account-limit" | "too-large" | "invalid" | "failed"
export class LiveRemoteError extends Error {
  constructor(
    readonly code: LiveCode | "network",
    message: string = code,
  ) {
    super(message)
  }
}
export interface LiveRemote {
  /** The note's room; only what is newer than `since` when that is enough. */
  read(since?: { session: string; sequence: number }): Promise<LiveRead>
  /** The same after starting the room and taking in what was saved outside it. */
  open(): Promise<LiveRead>
  push(session: string, mutation: string, update: string): Promise<{ sequence: number }>
}
/** Refusals that say for certain that a batch did not arrive and will not. Any other failure leaves that open. */
const REFUSED = new Set<string>(["changed", "writer", "too-large", "invalid", "limit"])
/** Refusals that last until someone does something about them. */
const STOPS = new Set<string>(["access", "archived", "off", "limit", "too-large", "invalid"])
/** Text this person typed in another tab: not sent, and not what they just typed here, so no step of Undo either. */
const ELSEWHERE = Symbol("elsewhere")
const textOf = (doc: Y.Doc) => doc.getText("source").toString()
const documentOf = (state: Uint8Array) => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  doc.getText("source")
  return doc
}
const cloneOf = (doc: Y.Doc) => documentOf(Y.encodeStateAsUpdate(doc))

/** The text everyone shared when a journal's note was last in touch with the server. */
export const storedShared = ({ room }: Stored): string => textOf(documentOf(room.snapshot))

/** The text a journal holds, as its editor would show it. */
export function storedText({ room, shown, edits }: Stored): string {
  const doc = documentOf(shown ?? room.snapshot)
  for (const edit of edits) Y.applyUpdate(doc, edit.update)
  return textOf(doc)
}

/** What was typed here of the text a journal holds, placed in other text: the saved file, or a copy. */
export function storedIn({ room, edits }: Stored, content: string): Merge {
  const server = documentOf(room.snapshot),
    mine = cloneOf(server)
  for (const edit of edits) Y.applyUpdate(mine, edit.update)
  return mergeText(textOf(server), textOf(mine), content)
}

/** Exact changes, with offsets into `before`. `remote` is anything this person did not just type. */
export type LiveTextEvent = { before: string; text: string; changes: TextChange[]; remote: boolean }

/** One change of the text everyone has, whether or not it is on this screen yet. */
export type SharedEvent = {
  text: string
  changes: TextChange[]
  sequence: number
  /** Typed in this copy of the note. */
  own: boolean
  /** What it came with: one edit, or those that are part of a whole document. */
  operations: readonly LiveOperation[]
  writers: readonly LiveWriter[] | null
  doc: Y.Doc
  /** Another document took the place of the known one. */
  again: boolean
}
/** The shared document at one moment, and which versions and changes are in it. */
export type SharedState = { doc: Y.Doc; room: Omit<KnownRoom, "snapshot">; waiting: LiveRoom | null }

export class LiveSession {
  /**
   * The text on screen with its undo history, and the shared document as this
   * device knows it. All three are replaced when the note was started again:
   * `onReplaced` says so, before the change of text that comes with it.
   */
  doc!: Y.Doc
  undo!: Y.UndoManager
  private server!: Y.Doc
  private known!: Omit<KnownRoom, "snapshot">
  /** Passages of this device that lost their place, until the person settles them. */
  kept: Kept[] = []
  /** In Manual, a document that replaced the known one waits here until the person asks for updates or saves. */
  private ahead: LiveRead | null = null
  /** In Manual, the shared document as the person last took it in. Their screen is this and their own edits. */
  private shown: Uint8Array | null = null
  /** While someone composes text in a source editor, nothing may change under it. */
  private holding = false
  private batch: Batch | null = null
  /** Unsaved drafts of the ordinary editor that are in the note already, by the names their owner gave them. */
  private drafts: readonly string[] = []
  /** The next write to the journal puts everything there at once. */
  private whole = false
  /** The last edit of a private draft that a Save covers. It is sent when it can be, and nothing after it is. */
  private approved: number | null = null
  /** Typed here and not acknowledged: the journal's edits, by order. */
  private unsent: { order: number; update: Uint8Array }[] = []
  private typed: Uint8Array[] = []
  private order = 0
  /** Up to this edit something can have been typed in private. What was deleted again of that stays on this device. */
  private veiled = 0
  private writing: Promise<void> = Promise.resolve()
  /** The journal holds everything typed here. False while this browser's storage fails: keep the page open. */
  stored = true
  /** Something typed a moment ago is still being written to the journal. */
  get unwritten() {
    return this.typed.length > 0 || this.writes > 0
  }
  private writes = 0
  /** Writes to the journal that failed. */
  private failures = 0
  private turn: Promise<unknown> = Promise.resolve()
  private last = ""
  /** Why the server takes nothing from here until something changes. The text typed here is kept. */
  stopped: LiveCode | null = null
  /** From the newest answer: there is no room, and this person cannot start one. The saved file is all there is. */
  ended = false
  /** From the newest answer: this person may change the note. */
  canEdit = true
  /** In Manual: the shared text is not what the person last took in. */
  incoming = false
  /** Where the note is now, from the newest answer. Null before the first. */
  path: string | null = null
  /** Where it was when it was opened, or when this device last knew. */
  private knownAs: string | undefined
  private taken = ""
  private readonly textListeners = new Set<(event: LiveTextEvent) => void>()
  private readonly replacedListeners = new Set<() => void>()
  private readonly sharedListeners = new Set<(event: SharedEvent) => void>()
  /** The newest change of the shared document, until its listeners hear of it. */
  private arrived: TextChange[] = []
  private restored = false
  private group: string | undefined

  private constructor(
    private readonly remote: LiveRemote,
    private readonly journal: LiveJournal,
    public mode: SyncMode,
  ) {}
  /**
   * Opens without the network: from the journal, or from the saved text, which
   * every device turns into the same document. Text the journal still holds
   * keeps the mode it was typed in, so a private draft is never sent because
   * the person has since chosen Live: read `mode` afterwards.
   */
  static async open(
    remote: LiveRemote,
    journal: LiveJournal,
    saved: { version: number; content: string; path?: string },
    mode: SyncMode = "live",
  ): Promise<LiveSession> {
    const session = new LiveSession(remote, journal, mode),
      stored = await journal.load()
    session.knownAs = saved.path ?? stored?.path
    // Without text of its own a journal is only a cache, and the saved copy on this device may be newer.
    if (stored && (holdsText(stored) || stored.room.saved_version >= saved.version)) {
      if (holdsText(stored)) session.mode = stored.mode
      session.kept = stored.kept
      session.drafts = stored.drafts
      session.batch = stored.batch
      session.approved = stored.approved
      session.unsent = stored.edits
      session.order = session.veiled = stored.edits.at(-1)?.order ?? 0
      const { snapshot, ...known } = stored.room
      session.shown = session.mode === "manual" ? (stored.shown ?? snapshot) : null
      const server = documentOf(snapshot),
        doc = documentOf(session.shown ?? snapshot)
      for (const edit of stored.edits) Y.applyUpdate(doc, edit.update)
      session.use(server, doc, known)
      // A private draft that was thrown away: its edits add up to nothing.
      if (stored.edits.length && !session.pending) {
        session.unsent = []
        if (!stored.kept.length) session.mode = mode
        session.shown = session.mode === "manual" ? (session.shown ?? snapshot) : null
        session.use(server, documentOf(session.shown ?? snapshot), known)
        await session.store(() => journal.replace(session.document(), [], null))
      } else if (session.mode !== stored.mode || session.knownAs !== stored.path) await session.store(() => journal.remember(session.document()))
    } else {
      const server = seedLiveDocument(saved.content)
      if (mode === "manual") session.shown = Y.encodeStateAsUpdate(server)
      session.use(server, cloneOf(server), {
        session: null,
        seed_version: saved.version,
        sequence: 0,
        saved_version: saved.version,
        saved_sequence: 0,
      })
      await session.store(() => journal.remember(session.document()))
    }
    return session
  }
  private use(server: Y.Doc, doc: Y.Doc, known: Omit<KnownRoom, "snapshot">) {
    this.server = server
    server.getText("source").observe((event) => {
      this.arrived = changesFromDelta(event.delta)
      this.restored = event.keysChanged.size > 0
    })
    this.doc = doc
    this.known = known
    this.last = textOf(doc)
    this.look()
    const events: LiveTextEvent[] = []
    doc.getText("source").observe((event, transaction) => {
      if (event.keysChanged.size && !event.delta.length) return
      const before = this.last,
        text = textOf(doc)
      this.last = text
      events.push({ before, text, changes: changesFromDelta(event.delta), remote: transaction.origin === LIVE_REMOTE || transaction.origin === ELSEWHERE })
    })
    // Told when the change is whole: `pending` counts it, and a listener can change the text again.
    doc.on("afterAllTransactions", () => {
      for (const event of events.splice(0)) this.tell(event)
    })
    this.undo?.destroy()
    this.undo = new Y.UndoManager(doc.getText("source"), { trackedOrigins: new Set([LIVE_LOCAL]), captureTimeout: Infinity })
    this.group = undefined
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== LIVE_REMOTE) {
        this.typed.push(update)
        void this.persist().catch(() => {})
      }
    })
  }
  private look() {
    this.taken = textOf(this.shown ? documentOf(this.shown) : this.server)
  }
  private state() {
    const { shown, mode, approved, kept, drafts } = this
    return { shown, mode, approved, kept, drafts: [...drafts] }
  }
  private document() {
    const snapshot = Y.encodeStateAsUpdate(this.server)
    this.size = snapshot.length
    return { room: { ...this.known, snapshot }, ...this.state(), path: this.path ?? this.knownAs }
  }
  private tell(event: LiveTextEvent) {
    for (const listener of [...this.textListeners]) listener(event)
  }
  onText(listener: (event: LiveTextEvent) => void) {
    this.textListeners.add(listener)
    return () => {
      this.textListeners.delete(listener)
    }
  }
  /** What others do, also while it waits, and what arrived from here. */
  onShared(listener: (event: SharedEvent) => void) {
    this.sharedListeners.add(listener)
    return () => {
      this.sharedListeners.delete(listener)
    }
  }
  private share(about: Partial<SharedEvent> & { sequence: number }, changes = this.arrived) {
    this.arrived = []
    if (!this.sharedListeners.size) return
    const event = { text: textOf(this.server), changes, own: false, operations: [], writers: null, doc: this.server, again: false, ...about }
    for (const listener of [...this.sharedListeners]) listener(event)
  }
  /** Where an offset of the shared text is in the text on screen: beside the same words. */
  placeOf(offset: number, side: "before" | "after"): number {
    const place = Y.createRelativePositionFromTypeIndex(this.server.getText("source"), offset, side === "before" ? -1 : 0)
    return Y.createAbsolutePositionFromRelativePosition(place, this.doc)?.index ?? Math.min(offset, this.last.length)
  }
  onReplaced(listener: () => void) {
    this.replacedListeners.add(listener)
    return () => {
      this.replacedListeners.delete(listener)
    }
  }
  text() {
    return textOf(this.doc)
  }
  /** What the note holds for everyone, which a person in Manual has not taken in yet. */
  serverText() {
    return this.ahead?.room ? textOf(hydrateLiveRoom(this.ahead.room)) : textOf(this.server)
  }
  /** The newest document that this device has. With `waiting` it is one that has not replaced the known one yet. Only for reading. */
  newest(): SharedState {
    const waiting = this.incoming ? (this.ahead?.room ?? null) : null
    if (!waiting) return { doc: this.server, room: this.known, waiting }
    const { session_id: session, seed_version, sequence, saved_version, saved_sequence } = waiting
    return { doc: hydrateLiveRoom(waiting), room: { session, seed_version, sequence, saved_version, saved_sequence }, waiting }
  }
  sharedText() {
    return textOf(this.server)
  }
  /** The server has said how the note is now. */
  get answered() {
    return this.path !== null
  }
  /** The shared text as the person last took it in: in Manual without the updates that wait. */
  takenText() {
    return this.taken
  }
  /**
   * Never refused: whatever the server says, this text is the person's. The caller checks the size limit first.
   * Edits with the same `group` are one step of Undo; an edit without one is a step of its own.
   */
  change(changes: readonly TextChange[], group?: string) {
    if (group === undefined || group !== this.group) this.undo.stopCapturing()
    this.group = group
    applyTextChanges(this.doc, changes, LIVE_LOCAL)
  }
  /**
   * Throw a private draft away. It is a step of Undo like any other, until the
   * note is closed. What is on its way to everyone stays: it may be there already.
   */
  discard(): Promise<void> {
    const { going } = this,
      base = this.shown ?? Y.encodeStateAsUpdate(this.server)
    const after = (updates: Uint8Array[]) => {
      const doc = documentOf(base)
      for (const update of updates) Y.applyUpdate(doc, update)
      return textOf(doc)
    }
    const all = [...this.unsent.map(({ update }) => update), ...this.typed],
      sent = this.unsent.filter(({ order }) => order <= going).map(({ update }) => update)
    // On screen there can be less than the shared text has: what others wrote while a word was being composed.
    this.change(mergeText(after(all), after(sent), this.text()).changes)
    if (going) {
      // The draft and its removal add up to nothing. They go along, so that nothing here is private any more.
      this.approve()
      void this.inTurn(() => this.written())
    }
    return this.persist()
  }
  hasDraft(name: string) {
    return this.drafts.includes(name)
  }
  /**
   * Text from the ordinary editor: a draft that was not saved, or what was typed
   * while the note was opening. It becomes an edit like any other. Its name goes
   * into the journal in the same write, so it is never added twice.
   */
  addDraft(name: string, base: string, text: string): Promise<void> {
    if (this.hasDraft(name)) return this.persist()
    const merge = mergeText(base, text, this.text())
    this.kept = [...this.kept, ...keptPassages(merge)]
    this.drafts = [...this.drafts, name]
    this.whole = true
    this.change(merge.changes)
    return this.persist()
  }
  /**
   * A private draft that another tab left when it was closed, with its passages
   * that wait for a choice. Nobody else has seen it, so in Live the note goes on
   * in private with it. False when the text here cannot change now.
   */
  takeLeft(name: string, left: Stored): Promise<boolean> {
    return this.inTurn(async () => {
      if (this.holding || this.stopped || !this.canEdit) return false
      if (!this.hasDraft(name)) {
        await this.persist().catch(() => {})
        if (left.edits.length && this.mode === "live") {
          // What was typed here in Live still goes.
          this.approved = this.pending ? this.order : null
          this.mode = "manual-live"
        }
        const merge = storedIn(left, this.text())
        this.kept = [...this.kept, ...left.kept, ...keptPassages(merge)]
        this.drafts = [...this.drafts, name]
        this.whole = true
        applyTextChanges(this.doc, merge.changes, ELSEWHERE)
      }
      await this.persist()
      return true
    })
  }
  /** The ordinary editor no longer has these. */
  forgetDrafts(): Promise<void> {
    if (!this.drafts.length) return this.persist()
    this.drafts = []
    this.whole = true
    return this.persist()
  }
  /** Everything typed here that the server does not have, placed in other text: in the saved file when live editing is off, or in a copy. */
  placedIn(content: string): Merge {
    const mine = cloneOf(this.server)
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(this.doc))
    return mergeText(textOf(this.server), textOf(mine), content)
  }
  history(direction: "undo" | "redo") {
    this.group = undefined
    this.undo.stopCapturing()
    undoText(this.doc, this.undo, direction)
    return this.text()
  }
  /** Text typed here is not on the server. A private draft that says what the note says is none. */
  get pending() {
    const typed = this.unsent.length > 0 || this.typed.length > 0
    return this.batch !== null || (typed && (this.mode === "live" || this.approved !== null || this.last !== this.taken))
  }
  /** Roughly what the document weighs on the server. */
  size = 0
  /** The person decided what to do with a passage both sides changed. */
  settle(passage: Kept) {
    this.kept = this.kept.filter((clash) => clash !== passage)
    void this.inTurn(() => this.store(() => this.journal.remember(this.document())))
  }
  /** Text the person chose to share is on its way: everything in Live, what a Save covered otherwise. */
  get sending() {
    return this.mode === "live" ? this.pending : Boolean(this.batch) || this.approved !== null
  }
  /** The last edit that is on its way although the mode is not Live, or 0. */
  private get going() {
    return Math.max(this.approved ?? 0, this.batch?.upTo ?? 0)
  }
  /** Something typed here is private: it goes only with a Save. */
  get draft() {
    if (this.mode === "live" || !this.pending) return false
    const { going } = this
    return !going || this.typed.length > 0 || this.unsent.some(({ order }) => order > going)
  }
  /** The room as this device knows it. More than `saved_sequence` means text that is not a file version yet. */
  get room(): Readonly<Omit<KnownRoom, "snapshot">> {
    return this.known
  }

  /** Everything typed so far is in the journal when this resolves. Keys pressed during a write share the next one. */
  persist(): Promise<void> {
    const written = this.writing.then(() => this.write())
    this.writing = written.catch(() => {})
    return written
  }
  private async write(): Promise<void> {
    if (this.typed.length) {
      const edit = { order: ++this.order, update: Y.mergeUpdates(this.typed.splice(0)) }
      this.unsent.push(edit)
      this.writes++
      await this.store(() => this.journal.append(edit)).finally(() => this.writes--)
    } else if (!this.stored || this.whole) await this.store(() => Promise.resolve())
    if (!this.stored) throw new Error("This browser could not keep these edits.")
  }
  /**
   * A write to the journal. When one fails, the text stays in memory and still
   * goes out, and the next write puts everything there again. Writes overlap:
   * one that succeeds says nothing about another that failed meanwhile.
   */
  private async store(work: () => Promise<void>): Promise<void> {
    const everything = !this.stored || this.whole,
      { failures } = this
    this.whole = false
    try {
      await (everything ? this.journal.replace(this.document(), this.unsent, this.batch) : work())
      if (everything && failures === this.failures) this.stored = true
    } catch {
      this.failures++
      this.stored = false
    }
  }

  private get unfit() {
    return this.stopped === "limit" || this.stopped === "too-large" || this.stopped === "invalid"
  }
  /** Sending and receiving take turns, so each starts from what the other left. Typing never waits for them. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work).catch((error: unknown) => {
      if (error instanceof LiveRemoteError && STOPS.has(error.code)) this.stopped = error.code as LiveCode
      if (error instanceof LiveRemoteError && (error.code === "access" || error.code === "archived")) this.canEdit = false
      throw error
    })
    this.turn = result.catch(() => {})
    return result
  }
  private get takesIn() {
    return this.mode !== "manual" && !this.holding
  }
  /** Learn what others did. In Manual the text on screen stays as it is, until `accept`: Get updates. */
  pull(accept = this.takesIn) {
    return this.inTurn(() => this.receive(accept))
  }
  /** Others' changes wait while text is being composed, and come in when it ends. Typing and sending go on. */
  holdIncoming(on: boolean): Promise<void> {
    this.holding = on
    return this.inTurn(async () => {
      if (!this.takesIn) return
      if (this.ahead) return this.startAgain(this.ahead)
      this.takeIn()
      await this.store(() => this.journal.remember(this.document()))
    })
  }
  /**
   * Send what was typed here; true when it arrived. A private draft goes only
   * with `save`, as it is at that moment. When that cannot be sent now, a later
   * call sends just that.
   */
  send(save = false): Promise<boolean> {
    // A background send can wait behind Save in the queue. Recheck here:
    // counting an empty send as another delivery schedules a second version.
    if (!save || this.mode === "live") return this.inTurn(() => !save && !this.sending ? Promise.resolve(false) : this.deliver())
    this.approve()
    return this.inTurn(async () => {
      await this.written()
      return this.deliver()
    })
  }
  /** Everything typed up to this moment may go to everyone. `written` then puts that on this device. */
  private approve() {
    const written = this.write()
    this.approved = this.order
    this.writing = Promise.allSettled([this.writing, written]).then(() => {})
  }
  private async written(): Promise<void> {
    await this.writing
    await this.store(() => this.journal.remember(this.document()))
  }
  private async receive(accept = this.takesIn): Promise<void> {
    const { session, sequence } = this.known
    await this.take(await this.remote.read(session ? { session, sequence } : undefined), accept)
  }
  private async take(read: LiveRead, accept = this.takesIn): Promise<void> {
    if (!read.enabled) {
      this.stopped = "off"
      return
    }
    // What was wrong with this device's own edits is not answered by reading.
    if (!this.unfit) this.stopped = null
    const previousPath = this.path
    this.canEdit = read.can_edit
    this.path = read.path
    // Without a room, a version saved elsewhere starts one: that is how it gets here.
    const newer = read.version > (read.room ?? this.known).saved_version
    if (read.room ? newer : read.can_edit && (this.known.session || newer)) read = await this.remote.open()
    const { room } = read
    this.ended = !room && !read.can_edit
    if (!room) return
    const { session, sequence, seed_version } = this.known
    // The same document: the one this device knows, or the one everyone makes from the same saved version.
    if (session ? room.session_id !== session || room.sequence < sequence : room.seed_version !== seed_version) {
      if (accept && !this.holding) return this.startAgain(read)
      this.ahead = read
      this.incoming = this.mode === "manual"
      return
    }
    // A focus refresh can finish in the middle of a private edit. It still
    // updates access above, but an unchanged room needs no new journal entry.
    if (!accept && this.stored && !this.whole && !this.ahead && !this.holding && !this.incoming &&
      previousPath === this.path && session === room.session_id && sequence === room.sequence &&
      this.known.saved_version === room.saved_version && this.known.saved_sequence === room.saved_sequence &&
      !room.snapshot && !room.operations.length) return
    if (room.snapshot) {
      Y.applyUpdate(this.server, decodeBytes(room.snapshot), LIVE_REMOTE)
      const operations = room.operations.filter((operation) => !operation.update && operation.sequence > sequence)
      this.share({ sequence: room.snapshot_sequence, operations, writers: room.writers })
    }
    for (const operation of room.operations) {
      if (!operation.update) continue
      Y.applyUpdate(this.server, decodeBytes(operation.update), LIVE_REMOTE)
      this.share({ sequence: operation.sequence, operations: [operation] })
    }
    this.known = {
      session: room.session_id,
      seed_version: room.seed_version,
      sequence: room.sequence,
      saved_version: room.saved_version,
      saved_sequence: room.saved_sequence,
    }
    if (accept && !this.holding) this.takeIn()
    else if (this.shown) this.incoming = this.taken !== textOf(this.server)
    await this.store(() => this.journal.remember(this.document()))
  }
  private takeIn() {
    this.shown = this.mode === "manual" ? Y.encodeStateAsUpdate(this.server) : null
    this.incoming = false
    this.look()
    // Last, so that whoever hears of the change finds all of this as it is now.
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(this.server, Y.encodeStateVector(this.doc)), LIVE_REMOTE)
  }
  setMode(mode: SyncMode) {
    return this.inTurn(async () => {
      // Choosing a mode ends a composition. What was typed in Live was meant for everyone and still goes.
      this.holding = false
      await this.persist().catch(() => {})
      this.approved = this.mode === "live" && mode !== "live" && this.pending ? this.order : mode === "live" ? null : this.approved
      if (this.mode !== "live") this.veiled = this.order
      this.mode = mode
      if (mode !== "manual" && this.ahead) await this.startAgain(this.ahead)
      this.takeIn()
      await this.store(() => this.journal.remember(this.document()))
    })
  }

  /**
   * The note has another document now: it was unused for two weeks, its history
   * was full, or these edits cannot be added as they are. Their place in it is
   * found by text: what changed here since the text the server is known to have.
   */
  private async startAgain(read: LiveRead): Promise<void> {
    // Whether the batch arrived decides what is new here, so ask before comparing anything.
    if (this.batch) {
      const batch = this.batch
      try {
        await this.remote.push(batch.session, batch.id, batch.update)
        Y.applyUpdate(this.server, decodeBytes(batch.update, LIVE_UPDATE_LIMIT), LIVE_REMOTE)
      } catch (error) {
        if (!(error instanceof LiveRemoteError && REFUSED.has(error.code))) throw error
      }
      // The note may have changed again while asking.
      read = await this.remote.open()
    }
    this.canEdit = read.can_edit
    if (!read.enabled || !read.room) {
      this.stopped = read.enabled ? null : "off"
      return
    }
    if (this.holding) {
      this.ahead = read
      return
    }
    // Nothing waits from here to the journal's transaction, so nothing typed in between can be missed.
    const room = read.room as LiveRoom,
      next = hydrateLiveRoom(room),
      doc = cloneOf(next),
      before = this.text(),
      shared = textOf(this.server)
    const withEdits = (updates: Uint8Array[]) => {
      const mine = cloneOf(this.server)
      for (const update of updates) Y.applyUpdate(mine, update)
      return textOf(mine)
    }
    // What a Save covers and what was typed after it stay two edits, so the second one stays private.
    const drafts = [withEdits([Y.encodeStateAsUpdate(this.doc)])],
      { approved } = this
    if (this.mode !== "live" && approved !== null)
      drafts.unshift(withEdits(this.unsent.filter(({ order }) => order <= approved).map(({ update }) => update)))
    let base = textOf(this.server),
      text = textOf(next)
    this.unsent = []
    this.approved = null
    for (const [index, mine] of drafts.entries()) {
      const merge = mergeText(base, mine, text),
        known = Y.encodeStateVector(doc)
      this.kept = [...this.kept, ...keptPassages(merge)]
      base = mine
      text = merge.text
      if (!merge.changes.length) continue
      applyTextChanges(doc, merge.changes, LIVE_LOCAL)
      this.unsent.push({ order: ++this.order, update: Y.encodeStateAsUpdate(doc, known) })
      if (drafts.length === 2 && index === 0) this.approved = this.order
    }
    this.typed = []
    this.batch = null
    this.ahead = null
    this.incoming = false
    this.shown = this.mode === "manual" ? Y.encodeStateAsUpdate(next) : null
    this.use(next, doc, {
      session: room.session_id,
      seed_version: room.seed_version,
      sequence: room.sequence,
      saved_version: room.saved_version,
      saved_sequence: room.saved_sequence,
    })
    this.share({ sequence: room.sequence, operations: room.operations, writers: room.writers, again: true }, textChanges(shared, textOf(next)))
    for (const listener of [...this.replacedListeners]) listener()
    if (before !== text) this.tell({ before, text, changes: textChanges(before, text), remote: true })
    await this.store(() => this.journal.replace(this.document(), this.unsent, null))
  }

  private async deliver(attempt = 0): Promise<boolean> {
    if (this.holding && this.ahead) return false
    // The newest answer says this person may only read: it would be refused.
    if (!this.canEdit) return false
    // One made before is sent again as it was, and what came after it follows.
    const again = this.batch !== null
    if (!this.batch) {
      if (!this.sending) return true
      if (!this.known.session) await this.take(await this.remote.open())
      if (this.ahead) {
        if (this.holding) return false
        await this.startAgain(this.ahead)
      }
      if (!this.known.session || !this.canEdit || this.stopped === "off") return false
      // Until nothing typed is waiting for the journal; the batch is then made at once, so it ends exactly here.
      do await this.persist().catch(() => {})
      while (this.typed.length)
      const last = this.mode === "live" ? this.order : (this.approved ?? 0),
        edits = this.unsent.filter((edit) => edit.order <= last)
      if (!edits.length) {
        this.approved = null
        await this.store(() => this.journal.remember(this.document()))
        return true
      }
      this.batch = { id: crypto.randomUUID(), session: this.known.session, update: encodeBytes(this.outgoing(edits)), upTo: last }
      const made = this.batch,
        held = this.stored
      await this.store(() => this.journal.setBatch(made))
      // A batch the journal does not know could arrive twice after a crash. Only when storage fails altogether is it sent all the same.
      if (held && !this.stored) {
        this.batch = null
        throw new LiveRemoteError("busy")
      }
    }
    const batch = this.batch
    try {
      const { sequence } = await this.remote.push(batch.session, batch.id, batch.update),
        update = decodeBytes(batch.update, LIVE_UPDATE_LIMIT)
      // The room may have coalesced two concurrent restorations. Read
      // its actual result even if ours was the next operation in order.
      this.restored = false
      Y.applyUpdate(this.server, update, LIVE_REMOTE)
      if (this.shown) this.shown = Y.mergeUpdates([this.shown, update])
      this.look()
      const next = !this.restored && sequence === this.known.sequence + 1
      if (next) this.known = { ...this.known, sequence }
      this.share({ sequence: this.known.sequence, own: true })
      this.batch = null
      if (this.unfit) this.stopped = null
      this.unsent = this.unsent.filter((edit) => edit.order > batch.upTo)
      if (this.approved !== null && this.approved <= batch.upTo) this.approved = null
      await this.store(() => this.journal.replace(this.document(), this.unsent, null))
      if (!next) await this.receive()
      return again ? await this.deliver(attempt) : true
    } catch (error) {
      if (!(error instanceof LiveRemoteError)) throw error
      if ((error.code === "changed" || error.code === "writer" || error.code === "too-large") && attempt < 4) {
        const read = await this.remote.open()
        if (this.holding) {
          this.ahead = read
          return false
        }
        await this.startAgain(read)
        return this.deliver(attempt + 1)
      }
      // Asking again with the same edits gives the same answer; the next ones may make it fit.
      if (error.code === "limit" || error.code === "invalid") this.batch = null
      throw error
    }
  }
  private outgoing(edits: { order: number; update: Uint8Array }[]): Uint8Array {
    // The edits themselves are the smallest; after a long time offline a document holds them in fewer pieces.
    if (this.mode === "live" && edits[0].order > this.veiled)
      return edits.length <= 500
        ? Y.mergeUpdates(edits.map((edit) => edit.update))
        : Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.server))
    // A draft goes without what was typed and deleted again in private: a copy forgets deleted text.
    const draft = new Y.Doc()
    Y.applyUpdate(draft, this.shown ?? Y.encodeStateAsUpdate(this.server))
    for (const edit of edits) Y.applyUpdate(draft, edit.update)
    return Y.encodeStateAsUpdate(cloneOf(draft), Y.encodeStateVector(this.server))
  }
}
