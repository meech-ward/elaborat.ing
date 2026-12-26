import type { LiveChange, LiveTextStore } from "@/features/collaboration/binding"
import type { SourceHistoryResult } from "@/features/source/renderedHistory"
import type { DocumentStore } from "@/lib/documentStore"
import { textChanges } from "../../../shared/text-merge"

/**
 * The one store object of an open note. It passes every call to the store that
 * holds the text: the ordinary one, or one that tells every change of its text
 * (live text) once that is attached. Its own identity never changes, so nothing
 * that holds it has to be made again.
 */
export interface NoteStore extends DocumentStore {
  /** Whether the text tells its changes: then the editors follow `subscribe`, and Undo is `history`. */
  tells(): boolean
  /**
   * From now on the text is in `next`, which goes on from this store's snapshot
   * (same `docId`): live text, or text of this device alone when live editing
   * was switched off. When its text is not the text here, listeners hear that
   * as one change by someone else, so mounted editors take it in place.
   */
  attach(next: LiveTextStore): void
  /** The text itself, for a rendered view of it. Only once something is attached. */
  text(): LiveTextStore
  /** Undo or Redo where the text is, or null when the editor's own steps are the ones to go back. */
  history(direction: "undo" | "redo"): SourceHistoryResult | null
  /** Every change of attached text. An ordinary note's text changes only where it is told to, and says nothing here. */
  subscribe(listener: (change: LiveChange) => void): () => void
}

export function createNoteStore(local: DocumentStore): NoteStore {
  let store = local
  let told: LiveTextStore | null = null
  let stop = () => {}
  const listeners = new Set<(change: LiveChange) => void>()
  const tell = (change: LiveChange) => {
    for (const listener of [...listeners]) listener(change)
  }
  const attached = () => {
    if (!told) throw new Error("This note's text is not attached.")
    return told
  }
  const subscribe = (listener: (change: LiveChange) => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  const calls: DocumentStore = {
    snapshot: () => store.snapshot(),
    setText: (text, patches, typed) => store.setText(text, patches, typed),
    replaceDocument: (text, format) => store.replaceDocument(text, format),
    restoreUnsaved: (text, format, savedText) => store.restoreUnsaved(text, format, savedText),
    applyPatches: (revision, patches) => store.applyPatches(revision, patches),
    markSaved: (text) => store.markSaved(text),
  }
  // The same object for every rendered view, whatever is attached: a view goes on when that changes.
  const text: LiveTextStore = {
    ...calls,
    subscribe,
    edit: (changes, options) => attached().edit(changes, options),
    history: (direction) => attached().history(direction),
    anchor: (offset) => attached().anchor(offset),
  }
  return {
    ...calls,
    subscribe,
    tells: () => told !== null,
    text() {
      attached()
      return text
    },
    history: (direction) => told?.history(direction) ?? null,
    attach(next) {
      const before = store.snapshot(),
        state = next.snapshot()
      if (state.docId !== before.docId || (state.text === before.text ? state.revision < before.revision : state.revision <= before.revision))
        throw new Error("Live text has to go on from the text of this note.")
      stop()
      told = store = next
      stop = next.subscribe(tell)
      if (state.text !== before.text) tell({ state, before: before.text, changes: textChanges(before.text, state.text), origin: "remote" })
    },
  }
}
