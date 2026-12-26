import { ChangeSet } from "@codemirror/state"
import { applySourcePatches, type DocumentSnapshot, type SourcePatch } from "@/features/document"
import type { IncomingDocument } from "@/features/rendered/incoming"
import type { RenderedPatchOptions, SourceSelection } from "@/features/source/renderedHistory"
import { insertionRank, textChanges, type TextChange } from "../../../shared/text-merge"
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

/**
 * The text one rendered view shows, and what changed in the live text since.
 * What others change is offered as `incoming`. An edit made in the view is
 * moved through it (operational transformation), and it through the edit.
 */
export class LiveView implements LiveTextView {
  private shown: DocumentSnapshot
  /** What changed since `shown`, oldest first. */
  private log: ChangeSet[] = []
  /** Where Undo puts the caret, in the text after so many changes of the log. */
  private selection: { after: number; value: SourceSelection } | null = null
  /** How many changes of the log each offer for `shown` holds, by its id. */
  private readonly offers = new Map<number, number>()
  private id = 0
  private value: LiveViewState
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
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
  private catchUp(text: string) {
    if (text === this.known) return
    this.log.push(changeSet(textChanges(this.known, text), this.known.length))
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
    this.log.push(changeSet(changes, before.length))
    if (selection) this.selection = { after: this.log.length, value: selection }
    if (origin !== "remote") this.publish()
    else this.timer ??= setTimeout(() => this.publish(), Math.max(0, this.published + REMOTE_SHOWN_MS - performance.now()))
  }

  private publish() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.published = performance.now()
    const all = composed(this.log)
    // What changed was changed back. An offer made before that may be taken
    // still, and is then of a text that needs one more.
    if (all?.empty && !this.selection && !this.offers.size) this.log = []
    let incoming: IncomingDocument | null = null
    if (all && this.log.length) {
      const id = ++this.id
      this.offers.set(id, this.log.length)
      incoming = {
        id,
        document: { ...this.shown, text: this.store.snapshot().text, revision: this.shown.revision + 1 },
        changes: listed(all),
        ...(this.selection && { selection: this.selected(this.selection) }),
      }
    }
    this.value = { document: this.shown, incoming }
    for (const listener of [...this.listeners]) listener()
  }

  private selected({ after, value: { anchor, head } }: { after: number; value: SourceSelection }): SourceSelection {
    const later = composed(this.log.slice(after))
    return later ? { anchor: later.mapPos(anchor, -1), head: later.mapPos(head, -1) } : { anchor, head }
  }

  taken(incoming: IncomingDocument) {
    // An offer from before an edit of the view's own is of no text it can show.
    const count = this.offers.get(incoming.id)
    if (count === undefined) return
    this.log = this.log.slice(count)
    if (this.selection) this.selection = this.selection.after > count ? { ...this.selection, after: this.selection.after - count } : null
    this.offers.clear()
    this.shown = incoming.document
    this.publish()
  }

  patch(revision: number, patches: readonly SourcePatch[], options?: RenderedPatchOptions) {
    const { shown, log, selection } = this
    const next = applySourcePatches(shown, revision, [...patches])
    if (next === shown) return
    const changed = composed(log)
    let theirs = log
    let length = shown.text.length
    let live: ChangeSet | null = null
    let selected = selection?.value
    // Each on its own, the last one first, so the places of the others stay.
    for (const patch of patches.flatMap(narrowed).sort((a, b) => b.from - a.from || b.to - a.to)) {
      let own = changeSet([patch], length)
      const first = !changed || goesFirst(shown.text, patch, changed)
      const moved: ChangeSet[] = []
      theirs.forEach((change, index) => {
        moved.push(change.map(own, !first))
        own = own.map(change, first)
        if (selected && selection?.after === index + 1) selected = { anchor: own.mapPos(selected.anchor, -1), head: own.mapPos(selected.head, -1) }
      })
      theirs = moved
      length += patch.insert.length - (patch.to - patch.from)
      live = live ? live.compose(own) : own
    }
    const left = composed(theirs)
    // Before the store tells anyone, so a change made in answer is one of the new text.
    this.shown = next
    this.log = theirs
    if (selection && selected) this.selection = { ...selection, value: selected }
    try {
      this.store.edit(live ? listed(live) : [], {
        origin: "rendered",
        view: this,
        group: options?.group,
        before: options?.before && (changed ? movedSelection(options.before, shown.text, changed) : options.before),
        after: options?.after && (left ? movedSelection(options.after, next.text, left) : options.after),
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

  toShown(offset: number): number {
    return this.log.reduceRight((at, change) => change.invertedDesc.mapPos(at, -1), offset)
  }

  dispose() {
    clearTimeout(this.timer)
    this.stop?.()
    this.listeners.clear()
  }
}
