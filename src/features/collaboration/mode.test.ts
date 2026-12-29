import { expect, test } from "bun:test"
import { defaultMode, onModes, rememberDefault, rememberedMode, rememberMode } from "./mode"

const storage = () => {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
}
const one = JSON.stringify(["account-a", "project-1"]),
  two = JSON.stringify(["account-a", "project-2"]),
  other = JSON.stringify(["account-b", "project-1"])

test("a mode is for one note of one account, and Live needs no memory", () => {
  const kept = storage()
  rememberMode(one, "note", "manual", kept)
  expect(rememberedMode(one, "note", kept)).toBe("manual")
  expect(rememberedMode(one, "another", kept)).toBe("live")
  expect(rememberedMode(other, "note", kept)).toBe("live")
  rememberMode(one, "note", "live", kept)
  expect(kept.values.size).toBe(0)
})

test("a default is for all of an account's notes without a choice of their own", () => {
  const kept = storage()
  rememberMode(two, "chosen", "manual", kept)
  rememberDefault(one, "note", "manual-live", "manual-live", kept)
  expect(rememberedMode(one, "note", kept)).toBe("manual-live")
  expect(rememberedMode(two, "another", kept)).toBe("manual-live")
  expect(rememberedMode(two, "chosen", kept)).toBe("manual")
  expect(defaultMode(other, kept)).toBe("live")
  // Live is a choice of its own now.
  rememberMode(two, "another", "live", kept)
  expect(rememberedMode(two, "another", kept)).toBe("live")
  // Without the default this note stays as it is.
  rememberDefault(one, "note", null, "manual-live", kept)
  expect(rememberedMode(one, "note", kept)).toBe("manual-live")
  expect(rememberedMode(two, "third", kept)).toBe("live")
})

test("open notes hear of a choice for all notes, and of any choice in another tab", () => {
  const kept = storage(),
    page = new EventTarget(),
    tab = (key: string | null) => page.dispatchEvent(Object.assign(new Event("storage"), { key }))
  Object.defineProperty(globalThis, "window", { value: page, configurable: true })
  try {
    const heard: string[] = []
    const stop = onModes(() => heard.push(rememberedMode(one, "note", kept)))
    rememberDefault(two, "another", "manual", "manual", kept)
    rememberMode(one, "note", "live", kept)
    tab("live-mode:every:account-a")
    tab("something else")
    tab(null)
    stop()
    tab(null)
    rememberDefault(two, "another", null, "manual", kept)
    expect(heard).toEqual(["manual", "live", "live"])
  } finally {
    Reflect.deleteProperty(globalThis, "window")
  }
})

test("a browser that keeps nothing, or has something else there, means Live", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied")
    },
    setItem: () => {
      throw new Error("denied")
    },
    removeItem: () => {},
  }
  rememberMode(one, "note", "manual", broken)
  expect(rememberedMode(one, "note", broken)).toBe("live")
  expect(rememberedMode(one, "note", { getItem: () => "sometimes" })).toBe("live")
})

test("clearing the default in another note keeps this one's private mode", () => {
  const kept = storage()
  rememberMode(one, "first", "manual-live", kept)
  rememberDefault(one, "first", "manual-live", "manual-live", kept)
  rememberDefault(two, "second", null, "manual-live", kept)
  expect(rememberedMode(one, "first", kept)).toBe("manual-live")
  expect(rememberedMode(two, "second", kept)).toBe("manual-live")
  expect(rememberedMode(one, "third", kept)).toBe("live")
})
