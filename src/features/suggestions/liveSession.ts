// One person's view of the suggestions on a note that others are changing.
import { createDocumentStore } from "@/lib/documentStore"
import { applyReviewPatches, proposedSource } from "./review"
import {
  acceptedForm,
  authorOf,
  difference,
  inOthers,
  items,
  same,
  shownReview,
  startedFrom,
  settle,
  storedReview,
  type Decided,
  type InOthers,
  type Item,
  type Local,
  type ReviewRow,
  type Words,
} from "./liveReview"
import type { Choice, UnsentSuggestions } from "./unsent"
import { placeSuggestions, withoutPlace } from "../../../shared/suggestion-placement"
import { textChanges, type TextChange } from "../../../shared/text-merge"

export type LiveReviewSource = {
  /** The note's text on this person's screen, without suggestions. */
  text(): string
  /** Resolves once the text on screen holds what the server has now, unless this person takes updates in themselves. */
  caughtUp(): Promise<void>
  /** Saves what is typed so far when this person can edit, and answers with the newest saved version. */
  saved(): Promise<{ version: number; content: string }>
}
export class LiveReviewError extends Error {
  constructor(
    readonly code: "changed" | "passage" | "busy" | "network" | "access" | "off" | "invalid",
    message: string,
  ) {
    super(message)
  }
}
export interface LiveReviewRemote {
  /** The note's newest review, and what was decided about any of these suggestions. */
  load(ids: string[]): Promise<{ review: ReviewRow | null; decided: Decided[] }>
  save(review: { id: string; expected: number | null; baseVersion: number; payload: ReviewRow["payload"] }): Promise<ReviewRow>
  rebase(review: ReviewRow): Promise<ReviewRow>
  reject(review: ReviewRow, id: string | null): Promise<ReviewRow>
  accept(review: ReviewRow, ids: string[], mutationId: string): Promise<ReviewRow>
  finish(review: ReviewRow): Promise<ReviewRow>
}
export type LiveReviewSnapshot = Local & {
  suggesting: boolean
  record: ReviewRow | null
  waiting: ReadonlySet<string>
  /** This person's own words in suggestions of others, which they may not change. */
  inOthers: readonly InOthers[]
  /** Accepted or declined here, and the server has not said yet what came of it. It is asked again when it can be, also after a reload. */
  deciding: ReadonlyMap<string, Choice["action"]>
  busy: boolean
  /** The server has all of it. */ kept: boolean
  /** What the server lacks is in this browser, so leaving loses nothing. */ safe: boolean
  error: string | null
  revision: number
  proposed: string
}

const changed = () => new LiveReviewError("changed", "These suggestions changed. Look at them again.")

const ATTEMPTS = 12
/** How long a suggestion being typed keeps its place after its text was changed: this long without a key, five times this at most. */
const HOLD = 2_000
/** While someone types on, what they suggest is stored at most once in so many pauses: everyone with the project open hears of each time. */
const STORED_EVERY = 12
export class LiveReviewSession {
  private local: Local
  /** The stored review as this copy last took it in. What differs from it is this person's and not stored yet. */
  private seen = new Map<string, Words>()
  /** What was sent of each without an answer: any of it may be stored by now. */
  private sent = new Map<string, Words[]>()
  /** Stored suggestions of others, or an earlier form of this one, whose words a suggestion here has in it too. */
  private holds = new Map<string, string[]>()
  private record: ReviewRow | null = null
  /** Mine, and not stored: their text is not saved yet, or someone else suggests a change to it. */
  private waiting = new Set<string>()
  private suggesting = false
  private error: string | null = null
  private busy = false
  private choices: Choice[] = []
  /** What was decided about suggestions this copy asked about last. */
  private outcome = new Map<string, Decided>()
  /** A choice that could not be carried out any more, until this person does something else. */
  private refused: string | null = null
  private turn: Promise<unknown> = Promise.resolve()
  private readonly buffer = createDocumentStore("", "mdx")
  private readonly listeners = new Set<(outside: TextChange[]) => void>()
  private current!: LiveReviewSnapshot
  constructor(
    private readonly remote: LiveReviewRemote,
    private readonly source: LiveReviewSource,
    readonly userId: string,
    public canDecide: boolean,
    private readonly unsent: Pick<UnsentSuggestions, "put" | "take">,
    private readonly delay = 250,
  ) {
    this.local = { base: source.text(), suggestions: [], displaced: [] }
    this.buffer.replaceDocument(this.local.base, "mdx")
    this.publish()
    this.turn = unsent.take().then(
      (left) => this.bring(left),
      () => {},
    )
  }
  /** What a closed tab left. The server may have it by now, or have its suggestions in other words. */
  private bring(left: Awaited<ReturnType<UnsentSuggestions["take"]>>) {
    const known = items(this.local),
      mine = left.suggestions.filter(({ item }) => !known.has(item.id))
    if (this.disposed || (!mine.length && !left.choices.length)) return
    this.choices = [...left.choices, ...this.choices]
    for (const { item, stored, sent, holds } of mine) {
      if (holds) this.holds.set(item.id, holds)
      if (stored) this.seen.set(item.id, stored)
      if (sent) this.sent.set(item.id, sent)
    }
    const { base, suggestions, displaced } = this.local
    // A pending local insertion still has a known position. Restore it
    // only at that offset, with the original length and context on both sides.
    const placed = [...suggestions]
    const lost = [...displaced]
    for (const { item, gap } of mine) {
      const { before, after, ...words } = item
      if (gap && !words.expected && base.length === gap.length && gap.at <= base.length &&
        base.slice(Math.max(0, gap.at - before.length), gap.at) === before &&
        base.slice(gap.at, gap.at + after.length) === after) {
        this.waitingAt.set(item.id, gap.at)
        placed.push({ ...words, from: gap.at, to: gap.at })
      } else lost.push(item)
    }
    this.show({ base, ...placeSuggestions(base, placed.sort((a, b) => a.from - b.from), lost, base) })
    this.remember()
    this.later()
  }
  snapshot = () => this.current
  /** `outside` is what changed in the proposed text by someone else's hand, for the editors to apply in place. */
  subscribe = (listener: (outside: TextChange[]) => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private publish(outside: TextChange[] = []) {
    const { text, revision } = this.buffer.snapshot(),
      { written, removed } = difference(this.seen, items(this.local))
    this.current = {
      ...this.local,
      suggesting: this.suggesting,
      record: this.record,
      waiting: new Set(this.waiting),
      inOthers: this.canDecide ? [] : inOthers(this.record, this.seen, this.local, this.userId),
      deciding: new Map(this.choices.flatMap(({ action, items }) => items.map(({ id }) => [id, action] as const))),
      busy: this.busy,
      error: this.error ?? this.refused,
      revision,
      proposed: text,
      kept: !written.length && !removed.length && !this.choices.length,
      safe: this.safe || (!written.length && !this.choices.length),
    }
    for (const listener of this.listeners) listener(outside)
  }
  // Two neighbouring proposals cannot be stored together. If only the
  // neighbour changed, a local insertion still has its original position.
  private readonly waitingAt = new Map<string, number>()
  private show(next: Local) {
    if (next.base !== this.local.base) this.waitingAt.clear()
    else {
      const previous = new Map(this.local.suggestions.map(item => [item.id, item]))
      const waiting = new Set(next.displaced.map(item => item.id))
      for (const id of this.waitingAt.keys()) if (!waiting.has(id)) this.waitingAt.delete(id)
      for (const item of next.displaced) {
        if (item.expected || this.seen.has(item.id)) continue
        const earlier = previous.get(item.id)
        const at = this.waitingAt.get(item.id) ?? (earlier && !earlier.expected ? earlier.from : undefined)
        if (at === undefined) continue
        if (next.suggestions.some(other => other.from <= at && at <= other.to)) {
          this.waitingAt.set(item.id, at)
          continue
        }
        this.waitingAt.delete(item.id)
        const { before, after, ...words } = item
        if (!next.base.slice(0, at).endsWith(before) || !next.base.startsWith(after, at)) continue
        next = {
          ...next,
          displaced: next.displaced.filter(other => other !== item),
          suggestions: [...next.suggestions, { ...words, from: at, to: at }].sort((a, b) => a.from - b.from),
        }
      }
    }
    const before = this.buffer.snapshot(),
      changes = textChanges(before.text, proposedSource(next))
    this.local = next
    if (changes.length)
      this.buffer.applyPatches(
        before.revision,
        changes.map((change) => ({ ...change, expected: before.text.slice(change.from, change.to) })),
      )
    this.publish(changes)
  }
  /**
   * The note moved on: every suggestion goes to its place in the new text. When
   * someone changed the very text under the suggestion being typed, it stays on
   * screen until this person pauses, so words never vanish under the caret.
   */
  follow() {
    if (this.timers.follow) {
      clearTimeout(this.timers.follow)
      this.timers.follow = null
    }
    const next = this.source.text(),
      { base, suggestions, displaced } = this.local
    if (next === base || this.disposed) return
    const placed = placeSuggestions(base, suggestions, displaced, next),
      typing = this.typing,
      now = Date.now()
    if (typing && now - typing.last < HOLD && now - typing.since < 5 * HOLD && placed.displaced.some((item) => item.id === typing.id)) {
      this.holding = true
      this.timers.follow = setTimeout(() => this.follow(), Math.min(HOLD - (now - typing.last), 5 * HOLD - (now - typing.since)) + 1)
      return
    }
    this.holding = false
    this.show({ base: next, ...placed })
  }
  private typing: { id: string; last: number; since: number } | null = null
  private holding = false
  private disposed = false
  private failures = 0
  private storedAt = 0
  private readonly timers: Record<"follow" | "keep", ReturnType<typeof setTimeout> | null> = { follow: null, keep: null }
  start() {
    this.suggesting = true
    this.follow()
    this.publish()
  }
  applyPatches(revision: number, patches: { from: number; to: number; expected: string; insert: string }[]) {
    const next = applyReviewPatches({ base: this.local.base, suggestions: this.local.suggestions }, patches)
    this.buffer.applyPatches(revision, patches)
    const known = items(this.local),
      changed = next.suggestions.find((item) => {
        const old = known.get(item.id)
        return !old || old.insert !== item.insert || old.expected !== item.expected
      })
    const now = Date.now(),
      going = this.typing && changed?.id === this.typing.id && now - this.typing.last < HOLD
    this.typing = changed ? { id: changed.id, last: now, since: going ? this.typing!.since : now } : null
    const left = new Set(next.suggestions.map(({ id }) => id)),
      taken = this.local.suggestions.filter(({ id }) => !left.has(id) && (this.seen.has(id) || this.sent.has(id) || this.holds.has(id)))
    // Gone from the list, and around what was typed: its words are in that one now.
    if (changed && taken.length)
      this.holds.set(changed.id, [
        ...new Set([changed.id, ...taken.map(({ id }) => id)].flatMap((id) => [...(id === changed.id ? [] : [id]), ...(this.holds.get(id) ?? [])])),
      ])
    this.local = { ...this.local, suggestions: next.suggestions }
    this.error = this.refused = null
    this.remember()
    this.publish()
    this.later(Math.max(this.delay, this.storedAt + STORED_EVERY * this.delay - now))
  }
  private later(wait = this.delay) {
    if (this.timers.keep) clearTimeout(this.timers.keep)
    if (this.disposed) return
    this.timers.keep = setTimeout(() => {
      this.timers.keep = null
      this.keep().then(
        () => {
          this.failures = 0
        },
        () => {
          this.later(Math.min(30_000, 1_000 * 2 ** Math.min(5, this.failures++)))
        },
      )
    }, wait)
  }
  private safe = true
  /** Until the server has them, suggestions and choices are in this browser too, so a closed tab does not lose them. */
  private remember() {
    // Another tab may have taken them over since.
    if (this.disposed) return
    const words = (of: Words) => ({ expected: of.expected, insert: of.insert })
    this.safe = this.unsent.put({
      choices: this.choices,
      suggestions: difference(this.seen, items(this.local)).written.map((item) => {
        const stored = this.seen.get(item.id)
        const at = "from" in item && item.from === item.to ? item.from : this.waitingAt.get(item.id)
        return {
          item: "before" in item ? item : withoutPlace(this.local.base, item),
          gap: at === undefined ? undefined : { at, length: this.local.base.length },
          stored: stored && words(stored),
          sent: this.sent.get(item.id)?.map(words),
          holds: this.holds.get(item.id),
        }
      }),
    })
  }
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(async () => {
      try {
        const value = await work()
        this.error = null
        return value
      } catch (error) {
        this.error = (error as Error).message
        throw error
      } finally {
        this.publish()
      }
    })
    this.turn = result.catch(() => {})
    return result
  }
  /** Store what this person changed and decided, and take in what others did. Called after typing. */
  keep(): Promise<void> {
    return this.settleAll(false)
  }
  /**
   * The same when the review or the note's saved version changed, and when the
   * connection returns, but for what is being typed: that waits for the next
   * pause. Storing it changes the project, which makes everyone look again, so
   * it would go on like that for as long as someone types.
   */
  look(): Promise<void> {
    return this.settleAll(true)
  }
  private settleAll(looking: boolean): Promise<void> {
    return this.inTurn(async () => {
      // Declined before anything is stored: a suggestion that never arrived must not arrive now.
      for (const choice of this.choices.filter(({ action }) => action === "reject")) await this.finishChoice(choice)
      await this.sync(looking)
      for (const choice of this.choices.filter(({ action }) => action === "accept")) await this.finishChoice(choice)
    })
  }
  private choose(action: Choice["action"], chosen: Item[]): Choice {
    const ids = new Set(chosen.map(({ id }) => id)),
      forms = (item: Item) =>
        [item, this.seen.get(item.id), ...(this.sent.get(item.id) ?? [])].flatMap((words) => (words ? [{ expected: words.expected, insert: words.insert }] : []))
    const choice = { action, items: chosen.map((item) => ({ id: item.id, forms: forms(item) })) }
    // The newest choice about a suggestion counts.
    this.choices = [...this.choices.filter(({ items }) => !items.some(({ id }) => ids.has(id))), choice]
    this.error = this.refused = null
    this.remember()
    this.publish()
    return choice
  }
  /** Carries a choice out, or finds out that it was. Without an answer it stays for later; any refusal ends it. */
  private async carryOut(choice: Choice): Promise<void> {
    if (!this.choices.includes(choice)) return
    try {
      await (choice.action === "accept" ? this.acceptNow(choice) : this.rejectNow(choice))
      this.choices = this.choices.filter((one) => one !== choice)
    } catch (error) {
      if (error instanceof LiveReviewError && ["network", "busy"].includes(error.code)) this.later(1_000)
      else this.choices = this.choices.filter((one) => one !== choice)
      throw error
    } finally {
      this.remember()
    }
  }
  private async finishChoice(choice: Choice) {
    try {
      await this.carryOut(choice)
    } catch (error) {
      if (this.choices.includes(choice)) throw error
      this.refused = (error as Error).message
    }
  }
  private async sync(looking = false): Promise<void> {
    this.remember()
    let moved = false
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const asked = new Set([...this.unstored(), ...this.taken()]),
        { review: row, decided } = await this.load([...asked]),
        open = row?.status === "open" ? row : null,
        stored = open ? items({ suggestions: open.payload.suggestions, displaced: open.displaced }) : new Map<string, Item>()
      this.follow()
      if (this.goesOn(decided).length) await this.source.caughtUp()
      // Gone from the review, and typed in only since the question left: ask what became of it.
      if ([...this.unstored().filter((id) => this.seen.has(id)), ...this.taken()].some((id) => !stored.has(id) && !asked.has(id))) continue
      // From here on everything is worked out from one state of `local`, without waiting in between.
      const text = this.source.text(),
        went = this.goesOn(decided).length > 0
      const { seen, local, holds, continuedIds } = settle(
        this.seen,
        this.local,
        stored,
        this.sent,
        new Map(decided.map((one) => [one.id, one])),
        this.holds,
        text,
        (item, accepted) => acceptedForm(item, this.local.base, accepted, text),
      )
      this.seen = seen
      this.holds = holds
      this.show(went ? { base: text, ...placeSuggestions(local.base, local.suggestions, local.displaced, text, continuedIds) } : local)
      if (!open && !this.unstored().length) return this.install(null, items(this.local), [])
      // They are typing, and nothing sent before is without an answer: theirs stays on top of what is stored.
      if (looking && this.timers.keep !== null && !this.failures && !this.sent.size) return this.install(open, this.seen, this.stillWaiting())
      // Someone who may not store theirs any more still sees what others suggest.
      const refused = (error: unknown): never => {
        const { code } = error as LiveReviewError
        if (["access", "off", "invalid"].includes(code)) this.install(open, items(this.local), difference(this.seen, items(this.local)).written)
        throw error
      }
      // Someone can type during this wait, so what is sent is read after it.
      const file = open ? null : await this.source.saved().catch(refused),
        sent = items(this.local)
      const target = open ?? {
        payload: { base: file!.content, suggestions: [] } as ReviewRow["payload"],
        displaced: [],
        base_version: file!.version,
      }
      const next = storedReview(
        this.seen,
        this.local,
        target,
        (id) => this.canDecide || !open || !stored.has(id) || authorOf(open, id) === this.userId,
      )
      if (next.waiting.length && open && !moved) {
        moved = true
        try {
          await this.remote.rebase(open)
        } catch (error) {
          if ((error as LiveReviewError).code !== "changed") refused(error)
          moved = false
        }
        continue
      }
      if (!next.changed) return this.install(open, sent, next.waiting)
      for (const item of difference(this.seen, sent).written)
        if (next.suggestions.some(({ id }) => id === item.id)) {
          const before = this.sent.get(item.id) ?? []
          if (!before.some((words) => same(words, item))) this.sent.set(item.id, [...before, item])
        }
      this.remember()
      this.storedAt = Date.now()
      try {
        const review = await this.remote.save({
          id: open?.id ?? crypto.randomUUID(),
          expected: open?.version ?? null,
          baseVersion: target.base_version,
          payload: { ...target.payload, suggestions: next.suggestions },
        })
        return this.install(review, sent, next.waiting)
      } catch (error) {
        if ((error as LiveReviewError).code !== "changed") refused(error)
      }
    }
    throw new LiveReviewError("busy", "These suggestions are changing quickly. Trying again.")
  }
  /** The stored review, and what was decided about these suggestions and the chosen ones. */
  private async load(ids: string[]) {
    const chosen = this.choices.flatMap(({ items }) => items.map(({ id }) => id)),
      answer = await this.remote.load([...new Set([...ids, ...chosen])])
    this.outcome = new Map(answer.decided.map((one) => [one.id, one]))
    return answer
  }
  /** What this person wrote or changed and the server does not have yet, as far as this copy knows. */
  private unstored() {
    return difference(this.seen, items(this.local)).written.map((item) => item.id)
  }
  private stillWaiting() {
    return [...items(this.local).values()].filter((item) => this.waiting.has(item.id))
  }
  /** Suggestions whose words are in one of these too. */
  private taken() {
    const here = items(this.local)
    return [...this.holds].flatMap(([id, others]) => (here.has(id) ? others : []))
  }
  /** Suggestions this person went on typing in, or around, when someone accepted them. */
  private goesOn(decided: Decided[]) {
    const mine = items(this.local),
      taken = new Set(this.taken())
    return decided.filter((one) => {
      if (one.action === "accept" && taken.has(one.id)) return true
      const item = mine.get(one.id),
        was = startedFrom(this.seen.get(one.id), this.sent.get(one.id))
      return one.action === "accept" && item && !(was && same(item, was)) && !same(item, one)
    })
  }
  /** `sent` is what the request was made from: what was typed since stays on top of the stored review. */
  private install(record: ReviewRow | null, sent: ReadonlyMap<string, Words>, waiting: Item[]) {
    this.sent.clear()
    const settled = new Map(sent)
    for (const item of waiting) settled.delete(item.id)
    this.waiting = new Set(waiting.map((item) => item.id))
    const next = shownReview(record, this.holding ? this.local.base : this.source.text(), settled, this.local)
    this.record = record
    this.seen = record ? items({ suggestions: record.payload.suggestions, displaced: record.displaced }) : new Map()
    // What was typed in one meanwhile is a change of the words it had here then. Someone's newer words in this answer are told apart by that.
    const now = items(this.local)
    for (const [id, words] of settled) {
      const stored = this.seen.get(id),
        mine = now.get(id)
      if (stored && !same(stored, words) && !(mine && same(mine, words))) this.seen.set(id, words)
    }
    this.show(next)
    this.remember()
  }
  /** Take suggestions away. Never touches the note. Null takes all of them. */
  reject(id: string | null): Promise<void> {
    const chosen = [...items(this.local).values()].filter((item) => id === null || item.id === id)
    if (!chosen.length) return Promise.resolve()
    const choice = this.choose("reject", chosen)
    return this.inTurn(() => this.carryOut(choice)).then(() => this.later())
  }
  /** Take this person's own words out of someone else's suggestion, which is then here as it is stored. */
  restore(id: string) {
    const own = this.current.inOthers.find((one) => one.id === id)
    if (!own) return
    this.waiting.delete(id)
    this.typing = null
    this.error = this.refused = null
    this.asStored([id, ...own.of.map((item) => item.id)])
    this.later()
  }
  /** Shows these suggestions as they are stored again, whatever was typed in them or over them here. */
  private asStored(ids: readonly string[]) {
    const { record, local } = this
    if (record?.status !== "open") return
    const here = items(local),
      stored = items({ suggestions: record.payload.suggestions, displaced: record.displaced }),
      sent = new Map(this.seen)
    for (const id of ids) {
      const item = here.get(id),
        was = stored.get(id)
      this.holds.delete(id)
      if (!was) continue
      this.seen.set(id, was)
      if (item) sent.set(id, item)
      else sent.delete(id)
    }
    this.show(shownReview(record, local.base, sent, local))
    this.remember()
  }
  private async rejectNow({ items: chosen }: Choice): Promise<void> {
    const forms = new Map(chosen.map((item) => [item.id, item.forms])),
      look = async () => (await this.load([])).review
    let stored = await look()
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const pending = stored?.status === "open" ? items({ suggestions: stored.payload.suggestions, displaced: stored.displaced }) : new Map<string, Item>(),
        there = [...pending.values()].filter(({ id }) => forms.has(id))
      if (there.some((item) => !forms.get(item.id)!.some((words) => same(words, item)))) throw changed()
      if (!there.length) {
        // Words typed in one since are new: the next look makes a suggestion of its own of them.
        const stays = (item: Item) => !forms.get(item.id)?.some((words) => same(words, item))
        const { suggestions, displaced } = this.local
        this.show({ ...this.local, suggestions: suggestions.filter(stays), displaced: displaced.filter(stays) })
        for (const id of forms.keys()) if (!items(this.local).has(id)) this.seen.delete(id)
        if (chosen.some(({ id }) => this.outcome.get(id)?.action === "accept"))
          throw new LiveReviewError("changed", "Someone accepted this suggestion before you declined it.")
        return
      }
      try {
        stored = await this.takeBack(stored!, there.length === pending.size && this.canDecide ? null : there[0]!.id)
      } catch (error) {
        // Looking again also tells whether a request without an answer arrived.
        if (!["changed", "network"].includes((error as LiveReviewError).code)) throw error
        stored = await look()
      }
    }
    throw new LiveReviewError("busy", "These suggestions are changing quickly. Try again.")
  }
  private async takeBack(review: ReviewRow, id: string | null): Promise<ReviewRow> {
    try {
      return await this.remote.reject(review, id)
    } catch (error) {
      if ((error as LiveReviewError).code !== "access" || this.canDecide || id === null || authorOf(review, id) !== this.userId) throw error
      // Until someone types in the note, a commenter takes back their own as in any other note: by storing the review without it.
      const { payload } = review,
        suggestions = payload.suggestions.filter((item) => item.id !== id)
      if (suggestions.length === payload.suggestions.length) throw error
      return this.remote.save({ id: review.id, expected: review.version, baseVersion: review.base_version, payload: { ...payload, suggestions } })
    }
  }
  /** Put suggestions into the note, all or none, exactly as they are shown now. */
  accept(id: string | null): Promise<void> {
    const chosen = this.local.suggestions.filter((item) => (id === null ? !this.waiting.has(item.id) : item.id === id))
    if (!chosen.length) return Promise.resolve()
    const choice = this.choose("accept", chosen)
    return this.inTurn(async () => {
      this.busy = true
      this.publish()
      try {
        await this.sync()
        await this.carryOut(choice)
      } catch (error) {
        this.later(1_000)
        throw error
      } finally {
        this.busy = false
      }
    })
  }
  /** After `sync`. A request is for one version of the review, so of two for the same suggestion only one can do anything. */
  private async acceptNow({ items: chosen }: Choice): Promise<void> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const open = this.record,
        there = open ? items({ suggestions: open.payload.suggestions, displaced: open.displaced }) : new Map<string, Item>()
      const left = chosen.filter(({ id, forms }) => {
        const done = this.outcome.get(id)
        return done?.action !== "accept" || !same(done, forms[0]!)
      })
      if (!left.length) return this.source.caughtUp()
      if (
        left.some(({ id, forms }) => {
          const now = there.get(id)
          return !now || !same(now, forms[0]!)
        })
      )
        throw changed()
      const ids = left.map((item) => item.id),
        mutation = crypto.randomUUID()
      try {
        const review = await this.send(open!, ids, mutation)
        await this.source.caughtUp().catch(() => {})
        // One of theirs with these words in it too is a change of the note as it is now.
        if (this.taken().some((id) => ids.includes(id))) this.later()
        // What this person typed meanwhile, or could not store yet, stays on top.
        return this.install(review, this.seen, this.stillWaiting())
      } catch (error) {
        if ((error as LiveReviewError).code !== "changed") throw error
        await this.sync()
      }
    }
    throw new LiveReviewError("busy", "This note is changing quickly. Try again.")
  }
  /** The same request until it is answered: the server recognises it. */
  private async send(review: ReviewRow, ids: string[], mutation: string) {
    for (let attempt = 0; ; attempt++)
      try {
        return await this.remote.accept(review, ids, mutation)
      } catch (error) {
        if (attempt >= 4 || !["busy", "network"].includes((error as LiveReviewError).code)) throw error
        await new Promise((resolve) => setTimeout(resolve, this.delay * attempt))
      }
  }
  /** Back to editing. An empty review is finished by someone who can edit; it matters to nobody else. */
  async stop() {
    this.suggesting = false
    this.publish()
    await this.keep()
    const open = this.record
    if (open && this.canDecide && !items(this.local).size) {
      try {
        this.record = null
        await this.remote.finish(open)
      } catch {
        /* it stays open and empty */
      }
      this.publish()
    }
  }
  dispose() {
    this.disposed = true
    for (const timer of Object.values(this.timers)) if (timer) clearTimeout(timer)
    this.listeners.clear()
  }
}
