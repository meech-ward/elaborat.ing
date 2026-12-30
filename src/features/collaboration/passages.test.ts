import { afterEach, beforeEach, expect, test } from "bun:test"
import type { Kept } from "./kept"
import { everyText } from "./leftText"
import { leavePassages, notesWithPassages, onPassages, passagesLeft } from "./passages"
import { testDatabase } from "./testing"

const items = new Map<string, string>()
const before = { localStorage: globalThis.localStorage, window: globalThis.window }
let full = false
beforeEach(() => {
  items.clear()
  full = false
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
      items.set(key, value)
    },
    removeItem: (key: string) => void items.delete(key),
  }
  // `Object.keys` names what is stored, as a browser's does.
  const localStorage = new Proxy(storage, { ownKeys: () => [...items.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) })
  Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true, writable: true })
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true })
})
afterEach(() => {
  for (const [name, value] of Object.entries(before))
    if (value === undefined) Reflect.deleteProperty(globalThis, name)
    else Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
})

const scope = () => JSON.stringify(["account", crypto.randomUUID()])
const passage = (mine: string, theirs: string, before = "One.\n\n", after = "\n"): Kept => ({ from: 0, to: 0, base: "Two.", mine, theirs, before, after })
const saved = "One.\n\nTheirs.\n"

test("a passage waits in this browser until it is settled, for its note alone, and everyone who shows it hears", () => {
  const project = scope(),
    mine = [passage("Mine.", "Theirs.")]
  let heard = 0
  const stop = onPassages(() => heard++)
  expect(passagesLeft(project, "note")).toEqual([])
  leavePassages(project, "note", mine)
  expect(heard).toBe(1)
  expect(passagesLeft(project, "note")).toBe(passagesLeft(project, "note"))
  expect(passagesLeft(project, "note")).toEqual(mine)
  expect(passagesLeft(project, "another")).toEqual([])
  expect([...notesWithPassages(project)]).toEqual([["note", mine]])
  expect(notesWithPassages(scope()).size).toBe(0)
  // Another tab of this browser settled it.
  items.clear()
  window.dispatchEvent(Object.assign(new Event("storage"), { key: null }))
  expect(heard).toBe(2)
  expect(passagesLeft(project, "note")).toEqual([])
  leavePassages(project, "note", mine)
  leavePassages(project, "note", [])
  expect(items.size).toBe(0)
  stop()
  leavePassages(project, "note", mine)
  expect(heard).toBe(4)
})
test("what this browser cannot keep waits for as long as the page is open", () => {
  const project = scope(),
    mine = [passage("Mine.", "Theirs.")]
  full = true
  leavePassages(project, "note", mine)
  expect(items.size).toBe(0)
  expect(passagesLeft(project, "note")).toEqual(mine)
})
test("a passage that waits is text that is only on this device, beside the words that took its place", async () => {
  const project = scope(),
    disk = testDatabase()
  leavePassages(project, "note", [passage("Mine.", "Theirs."), passage("", "Their own.")])
  const text = (await everyText(project, undefined, disk)).get("note")!
  expect(text(saved, 3, null, undefined)).toEqual({ text: "One.\n\nTheirs.\n\nMine.\n", unsaved: "private" })
  // An ordinary draft of the same note has it as well.
  expect(text("One.\n\nTheirs. And more.\n", 3, null, undefined)?.text).toContain("Mine.")
  expect((await everyText(project, "another", disk)).size).toBe(0)
  // Only words that were taken out: nothing to lose.
  leavePassages(project, "note", [passage("", "Theirs.")])
  expect((await everyText(project, undefined, disk)).get("note")!(saved, 3, null, undefined)).toBeNull()
})

test("replaying a switch keeps each exact passage once, even if an earlier visit already stored duplicates", () => {
  const project = scope()
  const first = passage("Mine.", "Theirs.")
  const next = { ...first, from: 55, to: 58 }
  const revised = { ...first, theirs: "Another edit." }
  const list = [first, next, revised]
  leavePassages(project, "note", [...list, { ...first }, { ...next }])
  expect(passagesLeft(project, "note")).toEqual(list)
  const [key] = items.keys()
  expect(JSON.parse(items.get(key)!)).toEqual(list)

  // A reload of a list that was written twice before the fix.
  items.set(key, JSON.stringify([...list, ...list]))
  expect(passagesLeft(project, "note")).toEqual(list)
  leavePassages(project, "note", passagesLeft(project, "note").slice(1))
  expect(passagesLeft(project, "note")).toEqual([next, revised])
})
