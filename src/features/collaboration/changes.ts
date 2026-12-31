/**
 * What others changed in this note since the person last looked at it, on this
 * device. The person has looked when the note was on the screen for a few
 * seconds and they then leave it: another file, or the page out of sight for a
 * while. It is kept with the account, so a reload changes nothing.
 */
import * as Y from "yjs"
import type { LiveOperation, LiveWriter } from "../../../shared/live-note"
import type { TextChange } from "../../../shared/text-merge"
import type { LiveChanges, LiveLooking } from "./binding"
import type { Beside } from "./journal"
import { personKey, personLabel } from "./people"
import type { LiveSession, SharedEvent, SharedState } from "./session"
import { Unseen, wholeLabel, type Arrived, type Hunk } from "./sinceLooked"
import { distinct, move, stepsBetween, whoChanged, type Known, type Moved, type Run, type Step, type Versions } from "./whoChanged"

const LOOKED_AFTER = 3_000
const AWAY_AFTER = 30_000
const SHOW_AFTER = 250
const KEEP_AFTER = 2_000

type Kept = { text: string; hunks: Hunk[] }
/** Which text of the note a list is about: it has this version in it, and the changes of this live document up to `sequence`. */
type Place = { version: number; session: string | null; sequence: number }
/** `away`: what the list is when the person does not come back soon after `leftAt`. Lists of an earlier build have no `place`. */
type Remembered = Kept & { lookedAt: number; place?: Place; away?: Kept & { leftAt: number } }
/** Who wrote in one live document, as far as this device was told. */
type Told = { writers: Map<number, Known>; log: { sequence: number; by: Known; at: number; label?: string }[] }
/** `accompany`: whenever the copy of the note is stored, the list is stored with it. */
export type ChangesMemory = { recall(): Promise<unknown>; keep(beside: Beside): Promise<void>; accompany(beside: Beside): void }
export type Writer = Pick<LiveWriter, "actor_id" | "actor_name" | "via_agent" | "agent_name">
export type ChangesClock = { now(): number; after(ms: number, work: () => void): () => void }
const browserClock: ChangesClock = {
  now: () => Date.now(),
  after(ms, work) {
    const timer = setTimeout(work, ms)
    return () => clearTimeout(timer)
  },
}
const NONE: LiveChanges = { passages: [], waiting: false, lookedAt: 0 }

export class Changes {
  /** Null until this device's memory has answered. */
  private unseen: Unseen | null = null
  /** The list as it is once the person has been away for long enough. */
  private away: { unseen: Unseen; at: number } | null = null
  private lookedAt = 0
  /** There was no memory of this note: what the server's first answer brings was never missed. */
  private first = false
  /** The list from before, while this copy of the note may be older than it: only the server's answer brings them together. */
  private held: { list: Kept; away: Remembered["away"] } | null = null
  /** What the list was last brought in line with. */
  private state = ""
  private readonly early: SharedEvent[] = []
  private place: LiveLooking = "left"
  private since = 0
  private value = NONE
  private readonly listeners = new Set<() => void>()
  private readonly timers = new Map<string, () => void>()
  private readonly stops: (() => void)[]
  private told: Told = { writers: new Map(), log: [] }
  /** The text that the list is about, or that the one in `held` is. */
  private where: Place | null = null
  /** The versions from there up to another place. Null when they could not be loaded. */
  private between: { upTo: Place; steps: Step[] | null } | null = null
  private asking = false
  private closed = false
  private memorised = Promise.resolve()

  constructor(
    private readonly session: LiveSession,
    private readonly me: string,
    private readonly memory: ChangesMemory,
    private readonly versions: Versions<Writer>,
    private readonly clock: ChangesClock = browserClock,
  ) {
    this.stops = [session.onShared((event) => (this.unseen ? this.arrived(event) : void this.early.push(event)))]
    memory.accompany(this.beside)
    const text = session.sharedText()
    void this.recall().then((kept) => {
      if (this.closed) return
      const now = this.clock.now(),
        list = kept && (kept.away && now - kept.away.leftAt >= AWAY_AFTER ? kept.away : kept)
      this.first = !kept && !session.answered
      this.lookedAt = kept ? (list === kept.away ? kept.away.leftAt : kept.lookedAt) : now
      this.where = kept?.place ?? null
      const away = list === kept ? kept?.away : undefined,
        // Then what arrived meanwhile is known change by change.
        same = list?.text === text
      this.unseen = new Unseen(text, same ? list?.hunks : [])
      if (same && away) this.leftBefore(new Unseen(away.text, away.hunks), away.leftAt)
      for (const event of this.early.splice(0)) this.arrived(event)
      if (list && !same) {
        this.held = { list, away }
        this.away = null
        if (list.text === session.sharedText()) this.bringBack()
      } else if (!list && !this.first) this.unseen = new Unseen(session.sharedText())
      this.settled()
      this.touched()
      void this.remember()
    })
  }

  /** The list from before, brought to the newest text. False while the versions between them are being loaded. */
  private bringBack(): boolean {
    if (!this.held) return true
    const { list, away } = this.held,
      moved = this.moved(list.text, this.session.newest())
    if (!moved) return false
    const back = ({ text, hunks }: Kept) => {
      const unseen = new Unseen(text, hunks)
      move(unseen, moved, this.session.mode === "manual")
      return unseen
    }
    this.held = null
    this.unseen = back(list)
    if (!away) return true
    this.leftBefore(back(away), away.leftAt)
    return true
  }
  /** The page was loaded again a moment after it went away. They may not come back to it. */
  private leftBefore(unseen: Unseen, at: number) {
    // They are here again already.
    if (this.place === "here" && this.since - at < AWAY_AFTER) return
    this.away = { unseen, at }
    this.at("away", at + AWAY_AFTER - this.clock.now(), () => this.leave())
  }
  /** The list waits as it is, until it can be told who changed what since. */
  private hold(text: string) {
    const { unseen, away } = this
    if (!unseen || this.held) return
    this.held = { list: { text: unseen.text, hunks: unseen.hunks }, away: away ? { text: away.unseen.text, hunks: away.unseen.hunks, leftAt: away.at } : undefined }
    this.unseen = new Unseen(text)
    this.away = null
  }

  snapshot = () => this.value
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private at(name: string, ms: number, work: () => void) {
    if (this.closed || this.timers.has(name)) return
    this.timers.set(
      name,
      this.clock.after(ms, () => {
        this.timers.delete(name)
        work()
      }),
    )
  }
  private stop(name: string) {
    this.timers.get(name)?.()
    this.timers.delete(name)
  }

  private get unsure() {
    return this.first || this.held !== null
  }
  /** The server has answered, or what waited was taken in, or the mode is another. */
  settled() {
    const { answered, incoming, mode } = this.session
    if (!this.unseen || !answered || this.asking) return
    const newest = this.session.newest(),
      { session, sequence, saved_version: version } = newest.room,
      state = `${incoming} ${mode} ${newest.waiting ? `${session} ${sequence}` : ""}`
    if (this.held || state !== this.state) {
      // What waits can be another document.
      if (newest.waiting && !this.first && this.unseen.text !== this.session.serverText()) this.hold(this.unseen.text)
      if (!this.bringBack()) return
      this.state = state
      const firstAnswer = this.first
      if (firstAnswer) {
        this.first = false
        this.unseen = new Unseen(this.session.sharedText())
        this.lookedAt = this.clock.now()
      }
      for (const list of [this.unseen, this.away?.unseen]) {
        if (!list) continue
        if (!incoming) list.takenIn()
        // This device has no record of what waits.
        else if (!list.hunks.some(({ waiting }) => waiting)) {
          const known = new Unseen(this.session.takenText())
          move(known, whoChanged(known.text, [{ text: list.text, who: distinct(this.told.log.map(({ by }) => by)), at: this.clock.now(), label: "" }], this.runs(newest)), true)
          list.hunks = known.hunks
        }
      }
      this.touched()
      // There was no list to store until this answer. Keep it now, even
      // if another note is already open, without leaving a timer there.
      if (firstAnswer) void this.remember()
    }
    this.where = { version, session, sequence }
    this.between = null
  }
  /** Mark as seen. */
  seen() {
    if (!this.unseen) return
    this.unseen.look()
    this.away = null
    this.lookedAt = this.clock.now()
    this.show()
    void this.remember()
  }
  looking(place: LiveLooking) {
    if (place === this.place) return
    const before = this.place,
      now = this.clock.now()
    this.place = place
    if (place === "here") {
      this.stop("away")
      if (this.away && now - this.away.at < AWAY_AFTER) this.away = null
      else this.leave()
      this.since = now
      void this.adopt()
      return
    }
    if (before === "here" && this.unseen && now - this.since >= LOOKED_AFTER) {
      this.away = { unseen: this.unseen.copy(), at: now }
      this.away.unseen.look()
    }
    if (place === "left") this.leave()
    else if (this.away) this.at("away", AWAY_AFTER, () => this.leave())
    void this.remember()
  }
  /** They have been away for long enough: what was on the screen then has been seen. */
  private leave() {
    this.stop("away")
    if (this.held) this.away = null
    if (!this.away) return
    this.unseen = this.away.unseen
    this.lookedAt = this.away.at
    this.away = null
    this.show()
    void this.remember()
  }
  /** The place of a passage in the text on screen, or null when it is not there. */
  placeOf(id: number): { from: number; to: number } | null {
    const passage = this.unseen?.passages().find((one) => one.id === id)
    if (!passage || passage.waiting) return null
    const from = this.session.placeOf(passage.from, "after"),
      to = passage.to > passage.from ? this.session.placeOf(passage.to, "before") : from
    return { from, to: Math.max(from, to) }
  }
  async close() {
    this.looking("left")
    await this.remember()
    this.closed = true
    for (const stop of [...this.stops, ...this.timers.values()]) stop()
    this.listeners.clear()
  }

  private arrived(event: SharedEvent) {
    const { unseen } = this
    if (!unseen) return
    const { text, changes, sequence, own, operations, writers, again } = event
    if (again) this.told = { writers: new Map(), log: [] }
    this.learn(this.told, operations, writers)
    if (own) this.told.log.push({ sequence, by: "me", at: this.clock.now() })
    if (!changes.length) return
    const before = unseen.text,
      [operation] = operations
    // One edit is one person's. A whole document has the edits of many.
    if (own || (!writers && operation)) {
      const by = own ? "me" : this.authorOf(operation),
        at = operation ? Math.max(...operations.map(({ created_at }) => Date.parse(created_at) || 0)) || this.clock.now() : this.clock.now()
      for (const list of [unseen, this.away?.unseen]) list?.apply(changes, text, { by, at, ...this.kind(before, changes, operation) })
      this.touched()
    } else {
      this.hold(text)
      // The rest of the same answer comes first.
      queueMicrotask(() => this.settled())
    }
  }
  private learn({ writers, log }: Told, operations: readonly LiveOperation[], all: readonly LiveWriter[] | null) {
    for (const writer of all ?? []) for (const client of writer.client_ids) writers.set(client, this.authorOf(writer))
    for (const operation of operations) {
      const by = this.authorOf(operation)
      if (operation.update) for (const client of Y.parseUpdateMeta(bytes(operation.update)).to.keys()) writers.set(client, by)
      if (!log.some((entry) => entry.sequence === operation.sequence)) log.push({ sequence: operation.sequence, by, at: Date.parse(operation.created_at) || this.clock.now(), label: operation.label })
    }
  }
  private kind(before: string, changes: readonly TextChange[], operation: LiveOperation | undefined): Pick<Arrived, "whole" | "waiting"> {
    const whole = operation && wholeLabel(before, changes, operation.label)
    return { ...(whole ? { whole } : {}), ...(this.session.mode === "manual" ? { waiting: true } : {}) }
  }
  /** Whose the changes from `before` to the newest text are, or null while the versions between them are being loaded. */
  private moved(before: string, newest: SharedState): Moved | null {
    const { where } = this,
      { room } = newest,
      told = newest.waiting ? { writers: new Map(), log: [] } : this.told
    if (newest.waiting) this.learn(told, newest.waiting.operations, newest.waiting.writers)
    const text = textOf(newest.doc),
      runs = this.runs(newest, told)
    const typed = (from: number | null): Step => {
      const last = from === null ? [] : told.log.filter(({ sequence }) => sequence > from),
        all = from !== null && last.length >= room.sequence - from,
        // Whoever only took words out is no writer in the document, and that can be this person on another device.
        who = from === null ? [] : distinct([...last.map(({ by }) => by), ...(all ? [] : (["me", ...told.writers.values()] as const))])
      return { text, who, partly: !all, at: Math.max(0, ...last.map(({ at }) => at)) || this.clock.now(), label: last.length === 1 ? (last[0].label ?? "") : "" }
    }
    // An earlier build did not store which text its list was about.
    const known = !where ? 0 : where.session === room.session ? where.sequence : where.version === room.seed_version ? 0 : where.version >= room.saved_version ? room.saved_sequence : null
    const moved = whoChanged(before, [typed(known)], runs)
    if (moved.sure || !where || where.version >= room.saved_version) return moved
    const { between } = this
    if (between) return between.steps ? whoChanged(before, [...between.steps, typed(between.upTo.session === room.session ? between.upTo.sequence : null)], runs) : moved
    this.asking = true
    const upTo = { version: room.saved_version, session: room.session, sequence: room.saved_sequence }
    void stepsBetween(this.versions, (writer) => this.authorOf(writer), where.version, upTo.version)
      // Then it is said as far as it is known without them.
      .catch(() => null)
      .then((steps) => {
        this.asking = false
        if (this.closed) return
        this.between = { upTo, steps }
        this.settled()
      })
    return null
  }
  /** The text of a document in pieces with one writer each. */
  private runs({ doc }: SharedState, { writers }: Told = this.told): Run[] {
    const runs: Run[] = []
    let at = 0
    for (let item = doc.getText("source")._start; item; item = item.right) {
      if (item.deleted) continue
      const by = writers.get(item.id.client),
        last = runs.at(-1)
      if (last && last.by === by) last.to += item.length
      else runs.push({ from: at, to: at + item.length, by })
      at += item.length
    }
    return runs
  }
  private authorOf({ actor_id, actor_name, via_agent, agent_name }: Writer): Known {
    if (actor_id === this.me && !via_agent) return "me"
    const own = actor_id === this.me,
      name = actor_name || "Someone"
    return {
      key: personKey({ actor_id: actor_id ?? name, via_agent, agent_name }),
      name: personLabel({ name, own, agent: via_agent ? (agent_name ?? "") : null }),
      short: via_agent ? agent_name || "An agent" : name,
    }
  }

  private touched() {
    this.at("show", SHOW_AFTER, () => this.show())
    this.at("keep", KEEP_AFTER, () => void this.remember())
  }
  private show() {
    this.stop("show")
    if (!this.unseen || this.unsure) return
    const passages = this.unseen.passages(),
      waiting = this.session.mode === "manual" && passages.some((passage) => passage.waiting)
    if (!passages.length && !this.value.passages.length && this.value !== NONE) return
    this.value = { passages, waiting, lookedAt: this.lookedAt }
    for (const listener of [...this.listeners]) listener()
  }

  private async recall(): Promise<Remembered | null> {
    try {
      const kept = (await this.memory.recall()) as Remembered | null
      return kept && typeof kept.text === "string" && Array.isArray(kept.hunks) && typeof kept.lookedAt === "number" ? kept : null
    } catch {
      return null
    }
  }
  /** Another tab of this device may have shown the note since. */
  private async adopt() {
    const kept = await this.recall()
    if (this.closed || !this.unseen || this.first || !kept || kept.lookedAt <= this.lookedAt) return
    this.lookedAt = kept.lookedAt
    if (this.asking) return
    this.held = { list: kept, away: undefined }
    this.where = kept.place ?? null
    this.settled()
    if (this.held && kept.text === this.session.sharedText()) this.bringBack()
    this.show()
  }
  private remember(): Promise<void> {
    this.stop("keep")
    if (this.closed || this.first) return this.memorised
    // Without the browser's storage it is known until the note closes.
    return (this.memorised = this.memorised.then(() => this.memory.keep(this.beside).catch(() => {})))
  }
  private readonly beside: Beside = () => {
    // The document that is being stored may be the server's first answer.
    this.settled()
    if (!this.unseen || this.unsure) return null
    const { unseen, away, lookedAt } = this,
      value: Remembered = {
        text: unseen.text,
        hunks: unseen.hunks,
        lookedAt,
        ...(this.where ? { place: this.where } : {}),
        ...(away ? { away: { text: away.unseen.text, hunks: away.unseen.hunks, leftAt: away.at } } : {}),
      }
    return { value, over: (kept) => ((kept as Remembered | null)?.lookedAt ?? 0) <= lookedAt }
  }
}

const textOf = (doc: Y.Doc) => doc.getText("source").toString()
const bytes = (encoded: string) => Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
