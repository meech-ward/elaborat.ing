import { ChangeSet } from "@codemirror/state"
import { applySourcePatches, type DocumentSnapshot, type SourcePatch } from "@/features/document"
import type { IncomingDocument } from "@/features/rendered/incoming"
import type { RenderedPatchOptions, SourceSelection } from "@/features/source/renderedHistory"
import { applyChanges, insertionRank, textChanges, type TextChange } from "../../../shared/text-merge"
import type { LiveChange, LiveTextStore, LiveTextView, LiveViewState } from "./binding"

/** How often what others change moves on the note on screen. */
export const REMOTE_SHOWN_MS = 250

/** Offsets are UTF-16 offsets into the source, and a carriage return is an ordinary character: a file with CRLF line ends keeps its own offsets. */
const changeSet = (changes: readonly TextChange[], length: number) =>
  ChangeSet.of(
    changes.map(({ from, to, insert }) => ({ from, to, insert })),
    length,
    "\n",
  )
function listed(set: ChangeSet): TextChange[] {
  const changes: TextChange[] = []
  set.iterChanges((from, to, _from, _to, insert) => changes.push({ from, to, insert: insert.toString() }))
  return changes
}
const composed = (sets: readonly ChangeSet[]) => sets.reduce<ChangeSet | null>((all, next) => (all ? all.compose(next) : next), null)

/** What a line of a list starts with. */
const ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/
const lineAt = (text: string, at: number) => {
  const from = text.lastIndexOf("\n", at - 1) + 1
  const end = text.indexOf("\n", at)
  const to = end < 0 ? text.length : end
  return { from, to: to > from && text[to - 1] === "\r" ? Math.max(at, to - 1) : to }
}

/**
 * Where `at` is in what someone moved: `removed` holds its line, and that line
 * (or all that was removed) is in one of `changes` once, on lines of its own.
 * `change` is its index and `offset` the place in its text.
 */
function movedTo(text: string, changes: readonly TextChange[], removed: TextChange, at: number): { change: number; offset: number } | null {
  const line = lineAt(text, at)
  const all = text.slice(removed.from, removed.to)
  const lead = all.length - all.trimStart().length
  const whole = { from: removed.from + lead, to: removed.from + lead + all.trim().length }
  for (const { from, to } of [whole, line]) {
    const piece = text.slice(from, to)
    if (from < removed.from || to > removed.to || at < from || at > to || !/[\p{L}\p{N}]/u.test(piece)) continue
    const found: { change: number; offset: number }[] = []
    changes.forEach(({ insert }, change) => {
      for (let start = insert.indexOf(piece); start >= 0; start = insert.indexOf(piece, start + 1))
        if ((start === 0 || insert[start - 1] === "\n") && /^(?:\r?\n|$)/.test(insert.slice(start + piece.length))) found.push({ change, offset: start + at - from })
    })
    if (found.length === 1) return found[0]
  }
  return null
}

/** What goes before and after text typed in a block that is gone, so it stays a block of its own at `at` in `live`. */
function asBlock(line: string, live: string, at: number): { before: string; after: string } {
  const eol = live.includes("\r\n") ? "\r\n" : "\n"
  const marker = ITEM.exec(line)?.[0] ?? ""
  const above = live.slice(0, at)
  const below = live.slice(at)
  const gap = (ends: number, next: string) => eol.repeat(Math.max(0, (marker && ITEM.test(next) ? 1 : 2) - ends))
  const ends = (text: string | undefined) => (text?.match(/\n/g) ?? []).length
  const last = above.trimEnd()
  return {
    before: (last ? gap(ends(/\s*$/.exec(above)?.[0]), last.slice(last.lastIndexOf("\n") + 1)) : "") + marker,
    after: below.trim() ? gap(ends(/^\s*/.exec(below)?.[0]), below.trimStart()) : "",
  }
}

/** Whether whole lines were added at `at`, a line's start: what stands there is below them then. */
function linesAbove(text: string, at: number, change: ChangeSet): boolean {
  let above = false
  if (at === 0 || text[at - 1] === "\n")
    change.iterChanges((from, to, _from, _to, insert) => {
      if (from === at && to === at && insertionRank(insert.toString(), true) === 0) above = true
    }, true)
  return above
}

/** A caret stays at the words before it, or below whole lines added above its line. A range never grows. */
function movedSelection({ anchor, head }: SourceSelection, text: string, change: ChangeSet): SourceSelection {
  const caret = anchor === head
  const place = (at: number, other: number) => change.mapPos(at, (caret ? linesAbove(text, at, change) : at < other) ? 1 : -1)
  return { anchor: place(anchor, head), head: place(head, anchor) }
}

/**
 * Whether a patch goes before what others added at the same place. It does,
 * since it goes on with the words before it, except that whole lines go above
 * the line it is in, and a new line goes below what others added to the line.
 */
function goesFirst(text: string, patch: TextChange, change: ChangeSet): boolean {
  if (patch.from !== patch.to) return true
  const lineStart = patch.from === 0 || text[patch.from - 1] === "\n"
  let first = true
  change.iterChanges((from, to, _from, _to, insert) => {
    if (from === patch.from && to === from) first = insertionRank(patch.insert, lineStart) <= insertionRank(insert.toString(), lineStart)
  }, true)
  return first
}

/** Whether `at` is between two halves of one character, or of a line's end. */
const inside = (text: string, at: number) => /^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|\r\n)$/.test(text.slice(at - 1, at + 1))

/**
 * Only what a patch changes. A field sends all of its text (a cell, code, a
 * title in its quotes), and what others wrote in it stays where they wrote it.
 */
function narrowed({ from, expected, insert }: SourcePatch): TextChange[] {
  let head = 0
  let tail = 0
  while (head < expected.length && head < insert.length && expected[head] === insert[head]) head++
  while (head && (inside(expected, head) || inside(insert, head))) head--
  const most = Math.min(expected.length, insert.length) - head
  while (tail < most && expected.at(-1 - tail) === insert.at(-1 - tail)) tail++
  while (tail && (inside(expected, expected.length - tail) || inside(insert, insert.length - tail))) tail--
  const was = expected.slice(head, expected.length - tail)
  const now = insert.slice(head, insert.length - tail)
  const changes = was && now ? textChanges(was, now) : [{ from: 0, to: was.length, insert: now }]
  return changes.map((change) => ({ from: from + head + change.from, to: from + head + change.to, insert: change.insert }))
}

/** The lines of the paragraph or list item `at` is in. */
function blockAt(text: string, at: number): { from: number; to: number } {
  let { from, to } = lineAt(text, at)
  const blank = (line: { from: number; to: number }) => !text.slice(line.from, line.to).trim()
  while (from > 0 && !ITEM.test(text.slice(from, to))) {
    const above = lineAt(text, from - 1)
    if (blank(above)) break
    from = above.from
  }
  for (let end = text.indexOf("\n", to); end >= 0; end = text.indexOf("\n", to)) {
    const below = lineAt(text, end + 1)
    if (blank(below) || ITEM.test(text.slice(below.from, below.to))) break
    to = below.to
  }
  return { from, to }
}

/**
 * An edit in a paragraph, list item or table's row that others moved goes
 * with it. In one they took out it is a block of its own where that was,
 * never in the words that are there now. Null for any other edit. `changes`
 * turn `text`, which `patch` is of, into `live`; the ones returned do that
 * after both have the edit, which is `own` in `live`.
 */
function inBlockGone(text: string, live: string, changes: readonly TextChange[], patch: TextChange): { own: TextChange; changes: TextChange[] } | null {
  const index = changes.findIndex(({ from, to }) => from <= patch.from && patch.to <= to && from < to)
  const removed = changes[index]
  if (!removed) return null
  const line = lineAt(text, patch.from)
  if (line.from < removed.from || line.to > removed.to || patch.to > line.to || !text.slice(line.from, line.to).trim()) return null
  const grown = patch.insert.length - (patch.to - patch.from)
  /** Where a change is in `live`. */
  const inLive = (index: number) => changes.slice(0, index).reduce((at, { from, to, insert }) => at + insert.length - (to - from), changes[index].from)
  const after = changes.map((change, other) => (other < index ? change : { ...change, from: other > index ? change.from + grown : change.from, to: change.to + grown }))
  const moved = movedTo(text, changes, removed, patch.from)
  if (moved) {
    const { change, offset } = moved
    const from = inLive(change) + offset
    const { insert } = changes[change]
    after[change] = { ...after[change], insert: insert.slice(0, offset) + patch.insert + insert.slice(offset + patch.to - patch.from) }
    return { own: { from, to: from + patch.to - patch.from, insert: patch.insert }, changes: after }
  }
  const block = blockAt(text, patch.from)
  if (block.from < removed.from || block.to > removed.to || removed.insert.trim() || !patch.insert.trim()) return null
  const at = inLive(index)
  const around = asBlock(text.slice(block.from, block.to), live, at)
  const end = patch.from + patch.insert.length
  after.splice(index, 1, { from: removed.from, to: patch.from, insert: around.before }, { from: end, to: removed.to + grown, insert: around.after + removed.insert })
  return { own: { from: at, to: at, insert: around.before + patch.insert + around.after }, changes: after }
}

/** Whether others took out all of a field, with what is around it, and it is nowhere else. */
function fieldGone(text: string, changes: readonly TextChange[], { from, to }: SourcePatch): boolean {
  const removed = changes.find((change) => change.from <= from && change.to >= to && (text.slice(change.from, from) + text.slice(to, change.to)).trim())
  return removed !== undefined && !movedTo(text, changes, removed, from)
}

/** A change of the live text: by others, or by Undo, Redo or another view of this person's (`own`). */
type Entry = { set: ChangeSet; own: boolean }

/**
 * The text one rendered view shows, and what changed in the live text since.
 * What others change is offered as `incoming`. An edit made in the view is
 * moved through it (operational transformation), and it through the edit.
 */
export class LiveView implements LiveTextView {
  private shown: DocumentSnapshot
  /** What changed since `shown`, oldest first. */
  private log: Entry[] = []
  /** Where Undo puts the caret, in the text after so many changes of the log. */
  private selection: { after: number; value: SourceSelection } | null = null
  /** How many changes of the log each offer for `shown` holds, by its id. One that holds only what Undo did leaves `left` of them. */
  private readonly offers = new Map<number, { count: number; left?: ChangeSet }>()
  private id = 0
  private value: LiveViewState
  private readonly listeners = new Set<() => void>()
  /** What others changed waits for it. */
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The listeners hear of what was typed beside this view when it goes. */
  private telling: ReturnType<typeof setTimeout> | undefined
  private published = -Infinity
  private stop: (() => void) | null = null
  /** The live text that `shown` and the log add up to. */
  private known: string
  /** Made while React renders: it listens only while something is subscribed to it. */
  private readonly quiet: boolean

  /** `shown` is the document a view has on screen already, which goes on live text from there. */
  constructor(
    private readonly store: LiveTextStore,
    shown?: DocumentSnapshot,
  ) {
    const { text, format } = store.snapshot()
    this.shown = shown ? { text: shown.text, format: shown.format, revision: shown.revision } : { text, format, revision: 1 }
    this.known = this.shown.text
    this.value = { document: this.shown, incoming: null }
    this.quiet = shown !== undefined
    this.catchUp(text)
    if (!this.quiet) this.listen()
  }
  private listen() {
    this.stop ??= this.store.subscribe((change) => this.changed(change))
  }
  /** What was missed can be anyone's, so Undo leaves it. */
  private catchUp(text: string) {
    if (text === this.known) return
    this.log.push({ set: changeSet(textChanges(this.known, text), this.known.length), own: false })
    this.known = text
    this.publish()
  }

  snapshot = (): LiveViewState => this.value

  subscribe = (listener: () => void) => {
    if (!this.stop) {
      this.listen()
      this.catchUp(this.store.snapshot().text)
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (!this.quiet || this.listeners.size) return
      this.stop?.()
      this.stop = null
    }
  }

  private changed({ state, before, changes, origin, view, selection }: LiveChange) {
    this.known = state.text
    if (view === this) return
    this.log.push({ set: changeSet(changes, before.length), own: origin !== "remote" })
    if (selection) this.selection = { after: this.log.length, value: selection }
    if (origin === "remote") this.timer ??= setTimeout(() => this.publish(), Math.max(0, this.published + REMOTE_SHOWN_MS - performance.now()))
    else if (origin === "history" || origin === "replace") this.publish()
    else {
      // Typed beside this view: there to read at once, and told in the next free moment. Who
      // hears of it renders right away, and that for every key of fast typing holds the typing up.
      this.offer()
      this.telling ??= setTimeout(this.tell)
    }
  }

  private publish() {
    this.offer()
    this.tell()
  }

  private tell = () => {
    clearTimeout(this.telling)
    this.telling = undefined
    for (const listener of [...this.listeners]) listener()
  }

  private offer() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.published = performance.now()
    const all = composed(this.log.map(({ set }) => set))
    // What changed was changed back. An offer made before that may be taken
    // still, and is then of a text that needs one more.
    if (all?.empty && !this.selection && !this.offers.size) this.log = []
    let incoming: IncomingDocument | null = null
    if (all && this.log.length) {
      const undone = this.selection ? this.undone(this.selection) : undefined
      const id = ++this.id
      this.offers.set(id, { count: this.log.length })
      incoming = {
        id,
        document: { ...this.shown, text: this.store.snapshot().text, revision: this.shown.revision + 1 },
        changes: listed(all),
        theirs: this.theirs(),
        ...(this.selection && { selection: this.selected(this.selection) }),
        ...(undone && { undone }),
      }
    }
    this.value = { document: this.shown, incoming }
  }

  /** The words others wrote in the log, in the text after it. */
  private theirs(): { from: number; to: number }[] {
    let words: { from: number; to: number }[] = []
    for (const { set, own } of this.log) {
      words = words.map(({ from, to }) => ({ from: set.mapPos(from, 1), to: set.mapPos(to, -1) }))
      if (!own) set.iterChanges((_from, _to, from, to) => void words.push({ from, to }), true)
    }
    return words.filter(({ from, to }) => to > from).slice(0, 200)
  }

  private selected({ after, value: { anchor, head } }: { after: number; value: SourceSelection }): SourceSelection {
    const later = composed(this.log.slice(after).map(({ set }) => set))
    return later ? { anchor: later.mapPos(anchor, -1), head: later.mapPos(head, -1) } : { anchor, head }
  }

  /** What Undo did, in the text shown: this person's changes of the log, moved to before the ones others made first. */
  private undone({ after, value }: { after: number; value: SourceSelection }): IncomingDocument | undefined {
    if (!this.log.some(({ own }) => !own)) return undefined
    let mine: ChangeSet | null = null
    let theirs: ChangeSet | null = null
    let selection = value
    this.log.forEach(({ set, own }, index) => {
      if (own) {
        const moved: ChangeSet = theirs ? set.map(theirs.invertedDesc) : set
        theirs = theirs && theirs.map(moved)
        mine = mine ? mine.compose(moved) : moved
      } else theirs = theirs ? theirs.compose(set) : set
      const back = theirs?.invertedDesc
      if (index === after - 1 && back) selection = { anchor: back.mapPos(value.anchor, -1), head: back.mapPos(value.head, -1) }
    })
    const changes = mine ? listed(mine) : []
    const text = applyChanges(this.shown.text, changes)
    const live = this.store.snapshot().text
    // Text both wrote at one place can come out in another order: then it is compared anew.
    const left = theirs && applyChanges(text, listed(theirs)) === live ? theirs : changeSet(textChanges(text, live), text.length)
    const id = ++this.id
    this.offers.set(id, { count: this.log.length, left })
    const within = (at: number) => Math.min(at, text.length)
    return { id, document: { ...this.shown, text, revision: this.shown.revision + 1 }, changes, selection: { anchor: within(selection.anchor), head: within(selection.head) } }
  }

  taken(incoming: IncomingDocument) {
    // An offer from before an edit of the view's own is of no text it can show.
    const offer = this.offers.get(incoming.id)
    if (!offer) return
    const { count, left } = offer
    const kept = left ? 1 : 0
    this.log = [...(left ? [{ set: left, own: false }] : []), ...this.log.slice(count)]
    if (this.selection) this.selection = this.selection.after > count ? { ...this.selection, after: this.selection.after - count + kept } : null
    this.offers.clear()
    this.shown = incoming.document
    this.publish()
  }

  /** The edit is a step of the note's history that is undone already. One with no place in the note is left out: there is nothing to redo then. */
  private takenBack(revision: number, patches: readonly SourcePatch[]) {
    const { shown, store } = this
    const changed = composed(this.log.map(({ set }) => set))
    try {
      if (applySourcePatches(shown, revision, [...patches]) === shown) return
      if (changed && patches.some((patch) => fieldGone(shown.text, listed(changed), patch))) return
      const own = changeSet(patches.flatMap(narrowed), shown.text.length)
      const before = store.snapshot().revision
      if (store.edit(listed(changed ? own.map(changed, true) : own), { origin: "rendered" }).revision === before) return
    } catch {
      return
    }
    store.history("undo")
  }

  /** Throws for the text of a field (`options.field`) that others took out: there is no place for it. */
  patch(revision: number, patches: readonly SourcePatch[], options?: RenderedPatchOptions) {
    if (options?.taken) return this.takenBack(revision, patches)
    const { shown, log, selection } = this
    const next = applySourcePatches(shown, revision, [...patches])
    if (next === shown) return
    const changed = composed(log.map(({ set }) => set))
    if (changed && options?.field) {
      const changes = listed(changed)
      if (patches.some((patch) => fieldGone(shown.text, changes, patch))) throw new Error("Someone has taken this text out of the note.")
    }
    let theirs = log
    let { text } = shown
    let current = this.store.snapshot().text
    let live: ChangeSet | null = null
    let selected = selection
    let strays = false
    // Each on its own, the last one first, so the places of the others stay.
    const parts = patches.flatMap(narrowed).sort((a, b) => b.from - a.from || b.to - a.to)
    for (const patch of parts) {
      const all = composed(theirs.map(({ set }) => set))
      const stray = all && inBlockGone(text, current, listed(all), patch)
      let own: ChangeSet
      if (stray) {
        strays = true
        own = changeSet([stray.own], current.length)
        if (selected) selected = { after: 1, value: this.selectedIn(theirs, selected, own) }
        theirs = [{ set: changeSet(stray.changes, text.length + patch.insert.length - (patch.to - patch.from)), own: false }]
      } else {
        own = changeSet([patch], text.length)
        const first = !all || goesFirst(text, patch, all)
        const moved: Entry[] = []
        for (const { set, own: mine } of theirs) {
          moved.push({ set: set.map(own, !first), own: mine })
          own = own.map(set, first)
          if (selected?.after === moved.length) selected = { ...selected, value: { anchor: own.mapPos(selected.value.anchor, -1), head: own.mapPos(selected.value.head, -1) } }
        }
        theirs = moved
      }
      if (changed || parts.length > 1) text = applyChanges(text, [patch])
      if (changed) current = applyChanges(current, listed(own))
      live = live ? live.compose(own) : own
    }
    const left = composed(theirs.map(({ set }) => set))
    // An edit that went with a block others moved leaves the caret beside it there.
    const edited = strays && live ? listed(live)[0] : null
    // Before the store tells anyone, so a change made in answer is one of the new text.
    this.shown = next
    this.log = theirs
    this.selection = selected
    try {
      this.store.edit(live ? listed(live) : [], {
        origin: "rendered",
        view: this,
        group: options?.group,
        before: edited ? { anchor: edited.from, head: edited.from } : options?.before && (changed ? movedSelection(options.before, shown.text, changed) : options.before),
        after: edited ? { anchor: edited.from + edited.insert.trimEnd().length, head: edited.from + edited.insert.trimEnd().length }
          : options?.after && (left ? movedSelection(options.after, next.text, left) : options.after),
      })
    } catch (error) {
      this.shown = shown
      this.log = log
      this.selection = selection
      throw error
    }
    this.offers.clear()
    this.publish()
  }

  /** Undo's selection in the live text, after all of `log` and then `change`. */
  private selectedIn(log: readonly Entry[], { after, value }: { after: number; value: SourceSelection }, change: ChangeSet): SourceSelection {
    const later = composed([...log.slice(after).map(({ set }) => set), change])!
    return { anchor: later.mapPos(value.anchor, -1), head: later.mapPos(value.head, -1) }
  }

  toShown(offset: number): number {
    return this.log.reduceRight((at, { set }) => set.invertedDesc.mapPos(at, -1), offset)
  }

  dispose() {
    clearTimeout(this.timer)
    clearTimeout(this.telling)
    this.stop?.()
    this.listeners.clear()
  }
}
