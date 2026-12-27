import { afterEach, beforeEach, expect, test } from "bun:test"
import { IDBFactory } from "fake-indexeddb"
import { addOpenText, forgetLiveText, keepsNoText, mayKeepText, newestTexts, openTextChanged, subscribeOpenText } from "./openText"

const items = new Map<string, string>()
const before = globalThis.localStorage
beforeEach(() => {
  items.clear()
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) }
  // `Object.keys` names what is stored, as a browser's does.
  const value = new Proxy(storage, { ownKeys: () => [...items.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) })
  Object.defineProperty(globalThis, "localStorage", { value, configurable: true, writable: true })
})
afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: before, configurable: true, writable: true })
})

test("a project that never had a live note answers nothing, and remembers nothing", async () => {
  expect(await newestTexts("a")).toBeNull()
  expect(items.size).toBe(0)
})
test("an open note gives its text, for its own project and file only, and is told about", async () => {
  let heard = 0
  const stop = subscribeOpenText("a", () => heard++)
  const other = subscribeOpenText("b", () => {
    throw new Error("another project")
  })
  let unsaved: null | "private" = null
  const gone = addOpenText({ scope: "a", fileId: "1", look: () => ({ text: "Now.", unsaved }) })
  expect(mayKeepText("a")).toBe(true)
  const texts = await newestTexts("a")
  expect(texts?.("1", "Then.")).toEqual({ text: "Now.", unsaved: null })
  expect(texts?.("2", "Then.")).toBeNull()
  expect(await newestTexts("b")).toBeNull()
  unsaved = "private"
  openTextChanged("a")
  expect(heard).toBe(1)
  expect(texts?.("1", "Then.")).toEqual({ text: "Now.", unsaved: "private" })
  // A note that is open keeps the project looked at.
  keepsNoText("a")
  expect(mayKeepText("a")).toBe(true)
  gone()
  expect(heard).toBe(2)
  keepsNoText("a")
  expect(mayKeepText("a")).toBe(false)
  stop()
  other()
})
test("an open note that is where the saved file is says nothing of its own", async () => {
  const gone = addOpenText({ scope: "a", fileId: "1", look: () => null })
  expect((await newestTexts("a"))?.("1", "Then.")).toBeNull()
  gone()
})
test("a project that leaves this device takes its settings along, and leaves other projects' alone", async () => {
  const scope = (project: string, account = "ada") => JSON.stringify([account, project])
  for (const project of ["one", "two"]) {
    items.set(`live-on:${scope(project)}`, "on")
    items.set(`live-mode:${JSON.stringify([scope(project), "file"])}`, "manual")
    items.set(`elaborating:unsent-suggestions:v1:${JSON.stringify([scope(project), "file", "tab"])}`, "{}")
    items.set(`view:${scope(project)}`, "kept")
  }
  // A project that never was live here has nothing to look for.
  await forgetLiveText("ada", "three")
  expect(items.size).toBe(8)
  // No text of it was left the last time someone looked, so `live-kept:` is gone, and the others are not.
  globalThis.indexedDB = new IDBFactory() as unknown as globalThis.IDBFactory
  await forgetLiveText("ada", "one")
  expect([...items.keys()].filter((key) => key.includes("one"))).toEqual([`view:${scope("one")}`])
  expect([...items.keys()].filter((key) => key.includes("two"))).toHaveLength(4)
  items.set(`live-kept:${scope("two")}`, "1")
  items.set(`live-kept:${scope("two", "bob")}`, "1")
  await forgetLiveText("ada")
  expect([...items.keys()].filter((key) => !key.startsWith("view:"))).toEqual([`live-kept:${scope("two", "bob")}`])
})
