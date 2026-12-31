import * as Y from "yjs"
import { followRestored } from "../../../shared/live-undo"
import { applySourcePatches, type SourcePatch } from "@/features/document"
import { movedOffset } from "@/features/source/movedOffset"
import type { SourceHistoryResult, SourceSelection } from "@/features/source/renderedHistory"
import type { StoreState, TypedEdit } from "@/lib/documentStore"
import { LIVE_SOURCE_LIMIT } from "../../../shared/live-note"
import { sourceReplacement, splitsPair } from "../../../shared/sourceText"
import { applyChanges, textChanges, type TextChange } from "../../../shared/text-merge"
import type { LiveChange, LiveEditOptions, LiveOrigin, LiveTextStore, LiveTextView } from "./binding"
import type { LiveSession, LiveTextEvent } from "./session"

/** A place in the shared text, held by the character before it: text added exactly there comes after it. */
type Place = { doc: Y.Doc; at: Y.RelativePosition }
type Places = { anchor: Y.RelativePosition; head: Y.RelativePosition }
type Step = { stackItem: { meta: Map<unknown, unknown> }; type: "undo" | "redo" }

const placeIn = (doc: Y.Doc, offset: number) => {
  const source = doc.getText("source")
  return Y.createRelativePositionFromTypeIndex(source, Math.max(0, Math.min(offset, source.length)), -1)
}
const offsetIn = (doc: Y.Doc, at: Y.RelativePosition) => Y.createAbsolutePositionFromRelativePosition(followRestored(doc, at), doc)?.index
const inOrder = (changes: readonly TextChange[]) => [...changes].sort((a, b) => a.from - b.from || a.to - b.to)

/**
 * The store of a note whose text is live (`LiveTextStore`), over one tab's
 * session. Each change of the shared text, whoever made it, is one revision.
 */
export class LiveStore implements LiveTextStore {
  private state: Omit<StoreState, "dirty">
  private readonly listeners = new Set<(change: LiveChange) => void>()
  /** Changes are told in order, also when hearing one makes the next. */
  private untold: LiveChange[] = []
  private telling = false
  /** What is changing the text at this moment. Without it, the session did: a draft that is put in or thrown away. */
  private doing: { origin: LiveOrigin; view?: LiveTextView } | null = null
  /** Where the person was before the edit under way, and is after it: Undo and Redo go there. */
  private editing: { before?: Places; after?: SourceSelection } | null = null
  /** Undo's change waits for its caret, which is known when the step is off the stack. */
  private undone: LiveTextEvent | null = null
  private place: Places | undefined
  private readonly anchors = new Set<WeakRef<Place>>()
  private readonly stops: (() => void)[]

  /** `from` is what the ordinary store has at this moment: the editors stay, so revisions go on from it. */
  constructor(
    private readonly session: LiveSession,
    from: StoreState,
  ) {
    const { docId, format, revision } = from,
      text = session.text()
    this.state = { text, docId, format, revision: text === from.text ? revision : revision + 1 }
    this.watchHistory()
    this.stops = [session.onText((event) => this.changed(event)), session.onReplaced(() => this.replaced())]
  }
  /** The session goes on, or is closed by whoever opened it. */
  dispose() {
    for (const stop of this.stops) stop()
    this.listeners.clear()
  }

  snapshot = (): StoreState => ({ ...this.state, dirty: this.session.pending })
  subscribe = (listener: (change: LiveChange) => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private changed(event: LiveTextEvent) {
    if (event.before === event.text) return
    if (this.doing?.origin === "history") {
      this.undone = event
      this.state = { ...this.state, text: event.text, revision: this.state.revision + 1 }
      return
    }
    this.state = { ...this.state, text: event.text, revision: this.state.revision + 1 }
    this.tell(event, event.remote ? { origin: "remote" } : (this.doing ?? { origin: "replace" }))
  }
  private tell({ before, changes }: LiveTextEvent, about: Pick<LiveChange, "origin" | "view" | "selection">) {
    this.untold.push({ state: this.snapshot(), before, changes, ...about })
    if (this.telling) return
    this.telling = true
    try {
      for (let change = this.untold.shift(); change; change = this.untold.shift()) for (const listener of [...this.listeners]) listener(change)
    } finally {
      this.telling = false
    }
  }

  /** Throws, and changes nothing, when the note would no longer fit or could not be stored. Nothing else is ever refused. */
  edit(changes: readonly TextChange[], { origin, view, group, before, after }: LiveEditOptions): StoreState {
    const exact = this.checked(changes)
    if (!exact.length) return this.snapshot()
    const outer = this.doing
    this.doing = { origin, view }
    this.editing = { before: before && this.places(before), after }
    try {
      this.session.change(exact, group)
    } finally {
      this.doing = outer
      this.editing = null
    }
    return this.snapshot()
  }
  /**
   * The same edit as its smallest changes, so what others type in a passage
   * that is written anew stays beside the words it was typed next to.
   */
  private checked(changes: readonly TextChange[]): TextChange[] {
    const { text } = this.state,
      exact: TextChange[] = []
    let known = inOrder(changes),
      end = 0
    for (const { from, to } of known) {
      if (!(from >= end && to >= from && to <= text.length)) throw new Error("This edit is not of the note's text.")
      end = to
    }
    // Half of a character has no place in shared text.
    if (known.some(({ from, to }) => splitsPair(text, from) || splitsPair(text, to))) known = textChanges(text, applyChanges(text, known))
    let length = text.length
    for (const { from, to, insert } of known) {
      if (/[\0\p{Surrogate}]/u.test(insert)) throw new Error("This text has a character that a note cannot hold, so it was not added.")
      length += insert.length - (to - from)
      const passage = text.slice(from, to)
      if (!passage || !insert) {
        if (passage || insert) exact.push({ from, to, insert })
      } else for (const change of textChanges(passage, insert)) exact.push({ from: from + change.from, to: from + change.to, insert: change.insert })
    }
    // UTF-8 takes at most three bytes for each of these units.
    if (length > text.length && length * 3 > LIVE_SOURCE_LIMIT && new TextEncoder().encode(applyChanges(text, exact)).length > LIVE_SOURCE_LIMIT)
      throw new Error("This note is at its 2 MB limit, so this was not added.")
    return exact
  }

  setText(text: string, patches?: readonly SourcePatch[], typed?: TypedEdit): StoreState {
    if (text === this.state.text) return this.snapshot()
    const told = patches && inOrder(patches),
      changes = told && applyChanges(this.state.text, told) === text ? told : [sourceReplacement(this.state.text, text)]
    return this.edit(changes, { origin: "source", ...typed })
  }
  /** A rendered view edits through its own `LiveTextView`. This is for text that is exactly the live text. */
  applyPatches(revision: number, patches: SourcePatch[]): StoreState {
    applySourcePatches(this.state, revision, patches)
    return this.edit(patches, { origin: "rendered" })
  }
  replaceDocument(text: string, format: StoreState["format"]): StoreState {
    this.state = { ...this.state, format }
    return this.edit(textChanges(this.state.text, text), { origin: "replace" })
  }
  restoreUnsaved(text: string, format: StoreState["format"]): StoreState {
    return this.replaceDocument(text, format)
  }
  /** Whether live text is saved is the session's to say. */
  markSaved(): StoreState {
    return this.snapshot()
  }

  /** When the text stays as it is, there was nothing left to go back, and the selection says nothing. */
  history = (direction: "undo" | "redo"): SourceHistoryResult => {
    const { session } = this
    this.doing = { origin: "history" }
    try {
      // A step that shows nothing, because others took its text away, is passed over.
      do session.history(direction)
      while (!this.undone && (direction === "undo" ? session.undo.canUndo() : session.undo.canRedo()))
    } finally {
      this.doing = null
    }
    const event = this.undone,
      place = this.place
    this.undone = null
    this.place = undefined
    const { text } = this.state
    if (!event) return { text, selection: { anchor: 0, head: 0 } }
    const anchor = place && offsetIn(session.doc, place.anchor),
      head = place && offsetIn(session.doc, place.head)
    // Without a place the person was at, after the first changed text, as in the editors.
    const [first] = event.changes,
      edge = first.from + first.insert.length
    const selection = anchor === undefined || head === undefined ? { anchor: edge, head: edge } : { anchor, head }
    this.tell(event, { origin: "history", selection })
    return { text, selection }
  }
  private places({ anchor, head }: SourceSelection): Places {
    return { anchor: placeIn(this.session.doc, anchor), head: placeIn(this.session.doc, head) }
  }
  private watchHistory() {
    const { undo } = this.session
    const edited = ({ stackItem }: Step) => {
      if (this.editing?.after) stackItem.meta.set("after", this.places(this.editing.after))
      else stackItem.meta.delete("after")
    }
    undo.on("stack-item-added", (step: Step) => {
      // Undo leaves a step to redo, and the other way round, between the same two places.
      if (undo.currStackItem) for (const [name, places] of undo.currStackItem.meta) step.stackItem.meta.set(name, places)
      else {
        if (this.editing?.before) step.stackItem.meta.set("before", this.editing.before)
        edited(step)
      }
    })
    undo.on("stack-item-updated", edited)
    undo.on("stack-item-popped", ({ stackItem, type }: Step) => {
      this.place = stackItem.meta.get(type === "undo" ? "before" : "after") as Places | undefined
    })
  }

  anchor(offset: number): { offset(): number } {
    const place: Place = { doc: this.session.doc, at: placeIn(this.session.doc, offset) }
    for (const known of this.anchors) if (!known.deref()) this.anchors.delete(known)
    this.anchors.add(new WeakRef(place))
    return { offset: () => offsetIn(place.doc, place.at) ?? 0 }
  }
  /** The note was started again: another document, with the text this person saw put into it. The change of text is told next. */
  private replaced() {
    this.watchHistory()
    const { doc } = this.session,
      before = this.state.text,
      changes = textChanges(before, this.session.text())
    for (const known of this.anchors) {
      const place = known.deref()
      if (!place) continue
      const offset = offsetIn(place.doc, place.at) ?? 0
      place.at = placeIn(doc, movedOffset(before, changes, offset, "end"))
      place.doc = doc
    }
  }
}
