/**
 * What others changed in this note since the person last looked at it, on this
 * device. The person has looked when the note was on the screen for a few
 * seconds and they then leave it: another file, or the page out of sight for a
 * while. It is kept with the account, so a reload changes nothing.
 */
import * as Y from "yjs"
import type { LiveOperation, LiveWriter } from "../../../shared/live-note"
import { textChanges, type TextChange } from "../../../shared/text-merge"
import type { LiveChanges, LiveLooking } from "./binding"
import type { Beside } from "./journal"
import { personKey, personLabel } from "./people"
import type { LiveSession, SharedEvent } from "./session"
import { Unseen, wholeLabel, type Arrived, type Author, type By, type Hunk } from "./sinceLooked"

const LOOKED_AFTER = 3_000
const AWAY_AFTER = 30_000
const SHOW_AFTER = 250
const KEEP_AFTER = 2_000

type Kept = { text: string; hunks: Hunk[] }
/** `away`: what the list is when the person does not come back soon after `leftAt`. */
type Remembered = Kept & { lookedAt: number; away?: Kept & { leftAt: number } }
/** `accompany`: whenever the copy of the note is stored, the list is stored with it. */
export type ChangesMemory = { recall(): Promise<unknown>; keep(beside: Beside): Promise<void>; accompany(beside: Beside): void }
type Writer = Pick<LiveWriter, "actor_id" | "actor_name" | "via_agent" | "agent_name">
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
  /** Whose text each writer of the shared document is, and who changed it when. */
  private readonly writers = new Map<number, By>()
  private readonly log: { sequence: number; by: By }[] = []
  private closed = false
  private memorised = Promise.resolve()

  constructor(
    private readonly session: LiveSession,
    private readonly me: string,
    private readonly memory: ChangesMemory,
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
      this.unseen = new Unseen(text)
      for (const event of this.early.splice(0)) this.arrived(event)
      const held = list && { list, away: list === kept ? kept.away : undefined }
      if (held && list.text !== session.sharedText() && !session.answered) this.held = held
      else if (held) this.bringBack(held)
      else if (!this.first) this.unseen = new Unseen(session.sharedText())
      this.settled()
      this.touched()
      void this.remember()
    })
  }

  private bringBack({ list, away }: NonNullable<Changes["held"]>) {
    this.held = null
    this.unseen = this.brought(list)
    if (!away) return
    // The page was loaded again a moment after it went away. They may not come back to it.
    this.away = { unseen: this.brought(away), at: away.leftAt }
    this.at("away", away.leftAt + AWAY_AFTER - this.clock.now(), () => this.leave())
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
    const { answered, incoming, mode } = this.session,
      state = `${answered} ${incoming} ${mode}`
    if (!this.unseen || !answered || state === this.state) return
    this.state = state
    if (this.held) this.bringBack(this.held)
    if (this.first) {
      this.first = false
      this.unseen = new Unseen(this.session.sharedText())
      this.lookedAt = this.clock.now()
    }
    for (const list of [this.unseen, this.away?.unseen]) {
      if (!list) continue
      if (!this.session.incoming) list.takenIn()
      // What waits is another document, or this device has no record of it.
      else if (list.text !== this.session.serverText()) this.put(list, this.session.serverText(), true)
      else if (!list.hunks.some(({ waiting }) => waiting)) {
        const known = new Unseen(this.session.takenText())
        this.put(known, list.text, true)
        list.hunks = known.hunks
      }
    }
    this.touched()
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
    const { text, changes, sequence, own, operations, writers } = event
    for (const writer of writers ?? []) for (const client of writer.client_ids) this.writers.set(client, this.authorOf(writer))
    for (const operation of operations) {
      const by = this.authorOf(operation)
      if (operation.update) for (const client of Y.parseUpdateMeta(bytes(operation.update)).to.keys()) this.writers.set(client, by)
      if (!this.log.some((entry) => entry.sequence === operation.sequence)) this.log.push({ sequence: operation.sequence, by })
    }
    if (own) this.log.push({ sequence, by: "me" })
    if (!changes.length) return
    const before = unseen.text,
      [operation] = operations,
      at = operation ? Math.max(...operations.map(({ created_at }) => Date.parse(created_at) || 0)) || this.clock.now() : this.clock.now()
    for (const list of [unseen, this.away?.unseen]) {
      if (!list) continue
      // One edit is one person's. A whole document has the edits of many.
      if (own || (!writers && operation)) {
        const by = own ? "me" : this.authorOf(operation)
        list.apply(changes, text, { by, at, ...this.kind(before, changes, operation) })
      } else this.put(list, text, this.session.mode === "manual", at, operations)
    }
    this.touched()
  }
  private kind(before: string, changes: readonly TextChange[], operation: LiveOperation | undefined): Pick<Arrived, "whole" | "waiting"> {
    const whole = operation && wholeLabel(before, changes, operation.label)
    return { ...(whole ? { whole } : {}), ...(this.session.mode === "manual" ? { waiting: true } : {}) }
  }
  /** A list from another time, brought to the shared text as it is now. */
  private brought({ text, hunks }: Kept): Unseen {
    const list = new Unseen(text, hunks),
      now = this.session.sharedText()
    if (text !== now) this.put(list, now, this.session.mode === "manual")
    if (!this.session.incoming && this.session.answered) list.takenIn()
    return list
  }
  /** Changes that did not come one by one. The shared document knows who wrote the words in it. */
  private put(list: Unseen, after: string, waiting: boolean, at = this.clock.now(), operations: readonly LiveOperation[] = []) {
    const before = list.text,
      changes = textChanges(before, after),
      whole = wholeLabel(before, changes, operations.length === 1 ? operations[0].label : ""),
      authors = operations.length ? operations.map((operation) => this.authorOf(operation)) : this.log.map(({ by }) => by),
      key = (by: By | undefined) => (by && by !== "me" ? by.key : by),
      // Nobody can say who took words out, unless one person did everything.
      only: By = authors.length && authors.every((by) => key(by) === key(authors[0])) ? authors[0] : null,
      runs = after === this.session.sharedText() ? this.runs() : [{ from: 0, to: after.length, by: only }]
    const theirs: { change: TextChange; by: Author | null }[] = [],
      // In the text with the others' changes.
      mine: TextChange[] = []
    let shift = 0,
      moved = 0
    for (const { from, to, insert } of changes) {
      const start = from + shift,
        own: { after: number; words: string }[] = []
      let words = "",
        by: Author | null | undefined
      for (const run of runs) {
        const piece = after.slice(Math.max(run.from, start), Math.max(start, Math.min(run.to, start + insert.length))),
          writer = run.by ?? only
        if (!piece || run.to <= start) continue
        if (writer === "me") own.push({ after: words.length, words: piece })
        else {
          words += piece
          by ??= writer
        }
      }
      if (!words && (own.length || only === "me")) mine.push({ from: from + moved, to: to + moved, insert: own.map((one) => one.words).join("") })
      else {
        theirs.push({ change: { from, to, insert: words }, by: by ?? (only === "me" ? null : only) })
        for (const one of own) mine.push({ from: from + moved + one.after, to: from + moved + one.after, insert: one.words })
        moved += words.length - (to - from)
      }
      shift += insert.length - (to - from)
    }
    // Last first, so that every place is still right, and each with the name of its writer.
    let text = before
    for (const { change, by } of theirs.reverse()) {
      text = text.slice(0, change.from) + change.insert + text.slice(change.to)
      list.apply([change], text, { by, at, ...(whole ? { whole } : {}), ...(waiting ? { waiting } : {}) })
    }
    list.apply(mine, after, { by: "me", at })
  }
  /** The shared text in pieces with one writer each. */
  private runs(): { from: number; to: number; by: By | undefined }[] {
    const runs: { from: number; to: number; by: By | undefined }[] = []
    let at = 0
    for (let item = this.session.shared.getText("source")._start; item; item = item.right) {
      if (item.deleted) continue
      const by = this.writers.get(item.id.client),
        last = runs.at(-1)
      if (last && last.by === by) last.to += item.length
      else runs.push({ from: at, to: at + item.length, by })
      at += item.length
    }
    return runs
  }
  private authorOf({ actor_id, actor_name, via_agent, agent_name }: Writer): By {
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
    if (this.held) return void (this.held = { list: kept, away: undefined })
    this.unseen = this.brought(kept)
    this.show()
  }
  private remember(): Promise<void> {
    this.stop("keep")
    if (this.closed) return this.memorised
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
        ...(away ? { away: { text: away.unseen.text, hunks: away.unseen.hunks, leftAt: away.at } } : {}),
      }
    return { value, over: (kept) => ((kept as Remembered | null)?.lookedAt ?? 0) <= lookedAt }
  }
}

const bytes = (encoded: string) => Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
