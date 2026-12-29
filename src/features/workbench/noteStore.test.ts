import { expect, it } from "bun:test"
import type { LiveChange, LiveTextStore } from "@/features/collaboration/binding"
import { createDocumentStore, type StoreState } from "@/lib/documentStore"
import { applyChanges } from "../../../shared/text-merge"
import { createLocalTextStore } from "@/features/collaboration/localTextStore"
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
  expect(note.tells()).toBe(false)
  expect(heard).toEqual([])
  const live = liveFrom(note.snapshot(), "Above.\nOne, typed.\n")
  note.attach(live.store)
  expect(note.tells()).toBe(true)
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
})

it("goes on with text of this device when live editing is switched off, and live again after that", () => {
  const note = createNoteStore(createDocumentStore("One.\n", "md")),
    heard: LiveChange[] = []
  note.subscribe((change) => heard.push(change))
  const live = liveFrom(note.snapshot(), "One.\n")
  note.attach(live.store)
  // What a rendered view holds stays the same object.
  const text = note.text(),
    { revision } = note.snapshot()
  note.attach(createLocalTextStore({ ...note.snapshot(), text: "One, mine.\n", revision: revision + 1 }, "One.\n"))
  expect(note.text()).toBe(text)
  expect(heard).toHaveLength(1)
  expect(note.snapshot()).toMatchObject({ text: "One, mine.\n", dirty: true, docId: 1 })
  // The live text is not heard any more, and Undo is of what is typed from here.
  live.tell({ state: note.snapshot(), before: "", changes: [], origin: "remote" })
  expect(heard).toHaveLength(1)
  note.setText("One, mine. And more.\n", undefined, { group: "typing" })
  expect(heard.at(-1)).toMatchObject({ origin: "source", changes: [{ from: 10, to: 10, insert: " And more." }] })
  expect(note.history("undo")?.text).toBe("One, mine.\n")
  // A saved version replaces the text in place, and is what later edits are compared with.
  expect(note.replaceDocument("Saved.\n", "md")).toMatchObject({ dirty: false, docId: 1 })
  note.attach(liveFrom(note.snapshot(), "Saved.\nTheirs.\n").store)
  expect(note.snapshot().text).toBe("Saved.\nTheirs.\n")
  expect(heard.at(-1)?.origin).toBe("remote")
})

it("says nothing when live text is the text on screen, and refuses text of another document", () => {
  const note = createNoteStore(createDocumentStore("One.\n", "md")),
    heard: LiveChange[] = []
  note.subscribe((change) => heard.push(change))
  expect(() => note.attach(liveFrom({ ...note.snapshot(), docId: 2 }, "One.\n").store)).toThrow()
  expect(note.tells()).toBe(false)
  note.attach(liveFrom(note.snapshot(), "One.\n").store)
  expect(note.tells()).toBe(true)
  expect(heard).toEqual([])
})
