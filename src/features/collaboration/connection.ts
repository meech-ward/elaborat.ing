/**
 * When a live note is sent, read and made a file version, and what its editor
 * says about that. `LiveSession` knows how; this decides when. One request runs
 * at a time, and nothing a person does waits for it.
 */
import type { SyncMode } from "./journal"
import type { Kept } from "./kept"
import { LiveRemoteError, type LiveCode, type LiveSession } from "./session"

export type LiveStatus = {
  mode: SyncMode
  /** `waiting`: the server asked for a pause or failed. Like `offline`, it is tried again without anyone's help. */
  connection: "joining" | "online" | "offline" | "waiting"
  /** Why the server takes nothing typed here until something changes. The text stays here. */
  refusal: LiveCode | null
  /** What the server last said is wrong. Null while `refusal` goes on when the person may still read the note. */
  stopped: LiveCode | null
  /** Nobody has the note open live any more, and this person cannot start that. */
  ended: boolean
  canEdit: boolean
  /** Something typed here is not on the server. */
  pending: boolean
  /** It is on its way: everything in Live, otherwise what a Save covered. */
  sending: boolean
  /** Some of it is private and waits for a Save. */
  draft: boolean
  /** This browser's storage holds all of it. */
  stored: boolean
  /** In Manual: newer shared text waits to be taken in. */
  incoming: boolean
  kept: readonly Kept[]
  /** Where the note is now: someone may have moved it while it is open. Null until the server answered. */
  path: string | null
}
/** What a broadcast says is new: a change of the shared text, or a version saved outside it. Never any text. */
export type LiveSignal = { session_id?: string; sequence?: number; version?: number }
export interface LiveServer {
  /** Makes what everyone typed so far a version, and returns the newest one. `chosen`: someone pressed Save, so it stays as it is. */
  save(chosen?: boolean): Promise<number>
  subscribe(changed: (signal: LiveSignal) => void): () => void
}
export type LiveClock = { after(ms: number, work: () => void): () => void; random(): number }

/** Typing is gathered this long before it is sent: alone in the note, and with others there. */
const SEND_ALONE = 2_000
const SEND_TOGETHER = 400
/** A long note costs the server more to change, so its edits go out less often. */
const SEND_SIZE = 524_288
const SEND_MAX = 10_000
/** A version is made when typing has stopped this long, and at the latest this long after the first unsaved edit. */
const VERSION_QUIET = 10_000
const VERSION_MAX = 60_000
const RETRY_FIRST = 1_000
const RETRY_MAX = 30_000
/** Everyone hears of a save made outside at once. The first to ask takes it in for all. */
const TAKE_IN_WITHIN = 400

const browserClock: LiveClock = {
  after(ms, work) {
    const timer = setTimeout(work, ms)
    return () => clearTimeout(timer)
  },
  random: Math.random,
}

export class LiveConnection {
  /** Someone else, or an agent, has the note open. */
  together = false
  /** Since when something typed here waits, or since something last arrived. */
  waitingSince: number | null = null
  private status: LiveStatus
  private connection: LiveStatus["connection"] = "joining"
  private readonly listeners = new Set<() => void>()
  private readonly stop: () => void
  /** Leaves the note's channel. Null while this person has no access to it. */
  private leave: (() => void) | null = null
  private readonly timers = new Map<string, () => void>()
  private news: LiveSignal[] = [{}]
  private wants = { send: true, version: false }
  /** How often something from here reached the server, and up to which of those it is in a version. */
  private sent = 0
  private versioned = 0
  private failures = 0
  private running: Promise<void> | null = null
  private closed = false
  /** A slow response must not start a second copy of the same write. */
  private watchResponse() {
    return this.clock.after(8_000, () => {
      if (this.closed || this.connection === "offline") return
      this.connection = "waiting"
      this.publish()
    })
  }

  constructor(
    readonly session: LiveSession,
    private readonly server: LiveServer,
    private readonly clock: LiveClock = browserClock,
  ) {
    this.status = this.look()
    this.stop = session.onText(({ remote }) => {
      if (!remote) this.typed()
      this.publish()
    })
    this.listen()
    void this.run()
  }
  /** Someone who was removed from the project leaves its channel, and joins it again when they are back. */
  private listen() {
    if (this.closed || this.session.stopped === "access") {
      this.leave?.()
      this.leave = null
    } else this.leave ??= this.server.subscribe((signal) => this.hear(signal))
  }

  snapshot = () => this.status
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private look(): LiveStatus {
    const { mode, stopped, ended, canEdit, pending, sending, draft, stored, incoming, kept, path } = this.session
    const refusal = stopped ?? (sending && !canEdit ? "access" : null)
    return { mode, connection: this.connection, refusal, stopped, ended, canEdit, pending, sending, draft, stored, incoming, kept, path }
  }
  /** Tells the editor only when something it shows is different, so typing does not render it at every key. */
  private publish() {
    const next = this.look()
    if ((Object.keys(next) as (keyof LiveStatus)[]).every((key) => next[key] === this.status[key])) return
    this.status = next
    for (const listener of [...this.listeners]) listener()
  }
  private at(name: string, ms: number, work: () => void, again = false) {
    if (this.closed || (this.timers.has(name) && !again)) return
    this.timers.get(name)?.()
    this.timers.set(
      name,
      this.clock.after(ms, () => {
        this.timers.delete(name)
        work()
      }),
    )
  }
  private cancel(...names: string[]) {
    for (const name of names) {
      this.timers.get(name)?.()
      this.timers.delete(name)
    }
  }

  private typed() {
    this.waitingSince ??= Date.now()
    void this.session.persist().then(
      () => this.publish(),
      () => {
        this.publish()
        this.at("store", 5_000, () => this.typed())
      },
    )
    if (this.session.mode !== "live") return
    const wait = (this.together ? SEND_TOGETHER : SEND_ALONE) * (1 + Math.floor(this.session.size / SEND_SIZE))
    this.at("send", Math.min(wait, SEND_MAX), () => this.ask({ send: true }))
  }
  private isNew({ session_id, sequence, version }: LiveSignal) {
    const { room } = this.session
    if (version !== undefined) return version > room.saved_version
    // An empty signal says that something may have been missed.
    return session_id === undefined || session_id !== room.session || (sequence !== undefined && sequence > room.sequence)
  }
  private hear(signal: LiveSignal) {
    if (this.closed || !this.isNew(signal)) return
    const read = () => {
      this.news.push(signal)
      void this.run()
    }
    if (signal.version === undefined) read()
    else this.at("take-in", this.clock.random() * TAKE_IN_WITHIN, read)
  }
  private ask(wants: Partial<typeof this.wants>) {
    Object.assign(this.wants, wants)
    void this.run()
  }
  /** Something may have changed while nobody was looking: the window has focus, the network is back. */
  refresh = () => {
    this.cancel("retry")
    this.news.push({})
    this.ask({ send: true })
  }

  private async run(): Promise<void> {
    if (this.running || this.closed || this.timers.has("retry")) return
    this.running = this.rounds().finally(() => {
      this.running = null
      this.listen()
      this.publish()
    })
    return this.running
  }
  private async rounds(): Promise<void> {
    while (!this.closed && (this.news.length || this.wants.send || this.wants.version)) {
      const { news, wants } = this
      this.news = []
      this.wants = { send: false, version: false }
      const answered = this.watchResponse()
      try {
        const refused = this.session.stopped
        // A signal can be the echo of what was sent meanwhile.
        if (news.some((signal) => this.isNew(signal))) await this.session.pull()
        if (wants.send || (refused && !this.session.stopped)) await this.send()
        if (wants.version && this.versioned < this.sent) await this.version()
        this.failures = 0
        this.connection = "online"
        this.publish()
      } catch (error) {
        const code = error instanceof LiveRemoteError ? error.code : "failed"
        if (!(error instanceof LiveRemoteError)) console.error(error)
        // A refusal is an answer: only a new edit, or a look at what changed, can get another one.
        if (this.session.stopped) {
          this.connection = "online"
          this.publish()
          continue
        }
        this.connection = code === "network" ? "offline" : "waiting"
        this.news.push(...news)
        this.wants = { send: this.wants.send || wants.send, version: this.wants.version || wants.version }
        const wait = Math.min(RETRY_FIRST * 2 ** this.failures++, RETRY_MAX)
        this.publish()
        this.at("retry", code === "account-limit" ? RETRY_MAX : wait * (0.75 + this.clock.random() / 2), () => void this.run())
        return
      } finally {
        answered()
      }
    }
  }
  private async send() {
    if (!this.session.sending) return
    if (await this.session.send()) this.arrived()
  }
  private arrived() {
    this.waitingSince = this.session.pending ? Date.now() : null
    this.sent++
    this.at("version", VERSION_QUIET, () => this.ask({ version: true }), true)
    this.at("version-max", VERSION_MAX, () => this.ask({ version: true }))
  }
  /** Asks for a version of everything that has arrived so far. */
  private async version(chosen = false): Promise<number> {
    const { sent } = this,
      version = await this.server.save(chosen)
    this.versioned = Math.max(this.versioned, sent)
    if (this.versioned === this.sent) this.cancel("version", "version-max")
    return version
  }

  /**
   * Save: what is typed so far goes to the server and becomes a version. Rejects
   * when that cannot be done now; the text is kept and goes when it can.
   */
  async save(): Promise<number> {
    const sent = this.session.send(true)
    const answered = this.watchResponse()
    this.publish()
    try {
      if (!(await sent)) throw new LiveRemoteError(this.session.stopped ?? "busy")
      this.arrived()
      // A draft from before Live can now return to Live. A slow file
      // version must not leave the next keystrokes in a private draft.
      this.publish()
      const version = await this.version(true)
      this.connection = "online"
      return version
    } catch (error) {
      if (error instanceof LiveRemoteError && error.code === "network") this.connection = "offline"
      this.ask({ send: true, version: true })
      throw error
    } finally {
      answered()
      this.publish()
    }
  }
  /** Get updates: in Manual, take in what others did. */
  async takeIn() {
    await this.session.pull(true).finally(() => this.publish())
  }
  async setMode(mode: SyncMode) {
    await this.session.setMode(mode)
    this.ask({ send: true })
    this.publish()
  }
  async holdIncoming(on: boolean) {
    await this.session.holdIncoming(on)
    // What could not be sent while the note had another document waiting.
    if (!on) this.ask({ send: true })
    this.publish()
  }
  /** Throws a private draft away. Undo brings it back until the note is closed. */
  async discard() {
    await this.session.discard().finally(() => this.publish())
    this.ask({ send: true })
  }
  /** `work` changes the session beside what goes through here. */
  told<T>(work: () => Promise<T>): Promise<T> {
    return work().finally(() => this.publish())
  }
  /** The person settled a passage that both sides changed. */
  settle(passage: Kept) {
    this.session.settle(passage)
    this.publish()
  }
  /** The page is hidden or the note is being left: nothing waits for a pause in typing any more. */
  flush() {
    this.cancel("send")
    this.ask({ send: true, version: true })
    return this.running ?? Promise.resolve()
  }
  /** Leave: sends what is left, makes the version and stops. Whatever could not go stays in the journal. */
  async close(): Promise<void> {
    await this.session.persist().catch(() => {})
    await this.flush()
    this.closed = true
    this.stop()
    this.listen()
    this.cancel(...this.timers.keys())
    await this.running
    this.listeners.clear()
  }
}
