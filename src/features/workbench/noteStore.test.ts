import { expect, it } from "bun:test"
import type { LiveChange, LiveTextStore } from "@/features/collaboration/binding"
import { createDocumentStore, type StoreState } from "@/lib/documentStore"
import { applyChanges } from "../../../shared/text-merge"
import { createNoteStore } from "./noteStore"

/** Live text as far as the note's store knows it: a text that says what changed. */
function liveFrom(state: StoreState, text: string) {
  const local = createDocumentStore(state.text, state.format)
  let now: StoreState = { ...state, text, revision: state.revision + Number(text !== state.text) }
  const listeners = new Set<(change: LiveChange) => void>()
  const store: LiveTextStore = {
    ...local,
    snapshot: () => now,
    setText: (next) => (now = { ...now, text: next, revision: now.revision + 1 }),
    edit: () => now,
    history: () => ({ text: now.text, selection: { anchor: 0, head: 0 } }),
    anchor: (offset) => ({ offset: () => offset }),
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
  }
  return { store, tell: (change: LiveChange) => listeners.forEach((listener) => listener(change)) }
}

it("goes on in live text under the same identity, and says what that changed as one change", () => {
  const local = createDocumentStore("One.\n", "md"),
    note = createNoteStore(local),
    heard: LiveChange[] = []
  const stop = note.subscribe((change) => heard.push(change))
  note.setText("One, typed.\n")
  expect(note.live()).toBeNull()
  expect(heard).toEqual([])
  const live = liveFrom(note.snapshot(), "Above.\nOne, typed.\n")
  note.attach(live.store)
  expect(note.live()).toBe(live.store)
  expect(heard).toHaveLength(1)
  expect(heard[0]).toMatchObject({ before: "One, typed.\n", origin: "remote", state: { docId: 1, revision: 3 } })
  expect(applyChanges(heard[0].before, heard[0].changes)).toBe("Above.\nOne, typed.\n")
  // Every call goes there now, and what it says is heard here.
  note.setText("Live.\n")
  expect(note.snapshot().text).toBe("Live.\n")
  expect(local.snapshot().text).toBe("One, typed.\n")
  live.tell({ state: note.snapshot(), before: "", changes: [], origin: "source" })
  expect(heard.map(({ origin }) => origin)).toEqual(["remote", "source"])
  stop()
  live.tell({ state: note.snapshot(), before: "", changes: [], origin: "source" })
  expect(heard).toHaveLength(2)
  expect(() => note.attach(live.store)).toThrow()
})

it("says nothing when live text is the text on screen, and refuses text of another document", () => {
  const note = createNoteStore(createDocumentStore("One.\n", "md")),
    heard: LiveChange[] = []
  note.subscribe((change) => heard.push(change))
  expect(() => note.attach(liveFrom({ ...note.snapshot(), docId: 2 }, "One.\n").store)).toThrow()
  expect(note.live()).toBeNull()
  note.attach(liveFrom(note.snapshot(), "One.\n").store)
  expect(note.live()).not.toBeNull()
  expect(heard).toEqual([])
})
