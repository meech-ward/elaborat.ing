import type { LiveChange, LiveTextStore } from "@/features/collaboration/binding"
import type { DocumentStore } from "@/lib/documentStore"
import { textChanges } from "../../../shared/text-merge"

/**
 * The one store object of an open note. It passes every call to the store that
 * holds the text: the ordinary one, or live text once that is attached. Its own
 * identity never changes, so nothing that holds it has to be made again.
 */
export interface NoteStore extends DocumentStore {
  /** The live text, once it is attached. */
  live(): LiveTextStore | null
  /**
   * From now on the text is in `live`, which was made from this store's
   * snapshot (same `docId`). Once in the note's life. When its text is not the
   * text here, listeners hear that as one change by someone else, so mounted
   * editors take it in place.
   */
  attach(live: LiveTextStore): void
  /** Every change of live text. An ordinary note's text changes only where it is told to, and says nothing here. */
  subscribe(listener: (change: LiveChange) => void): () => void
}

export function createNoteStore(local: DocumentStore): NoteStore {
  let store = local
  let live: LiveTextStore | null = null
  const listeners = new Set<(change: LiveChange) => void>()
  const tell = (change: LiveChange) => {
    for (const listener of [...listeners]) listener(change)
  }
  return {
    snapshot: () => store.snapshot(),
    setText: (text, patches, typed) => store.setText(text, patches, typed),
    replaceDocument: (text, format) => store.replaceDocument(text, format),
    restoreUnsaved: (text, format, savedText) => store.restoreUnsaved(text, format, savedText),
    applyPatches: (revision, patches) => store.applyPatches(revision, patches),
    markSaved: (text) => store.markSaved(text),
    live: () => live,
    attach(next) {
      if (live) throw new Error("This note is on live text already.")
      const before = store.snapshot(),
        state = next.snapshot()
      if (state.docId !== before.docId || (state.text === before.text ? state.revision < before.revision : state.revision <= before.revision))
        throw new Error("Live text has to go on from the text of this note.")
      live = store = next
      next.subscribe(tell)
      if (state.text !== before.text) tell({ state, before: before.text, changes: textChanges(before.text, state.text), origin: "remote" })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
