import { expect, test } from "bun:test"
import { installPreferences } from "./mobilePreferences"
import { DEFAULT_READING } from "./reading"
import { DEFAULT_SETTING, themes } from "./tokens"

test("the system settings sheet shares the app's allowed palettes and reading options", () => {
  const host = new EventTarget()
  const states: unknown[] = []
  const updates: unknown[] = []
  host.addEventListener("elaborating:display-state:v1", event => states.push((event as CustomEvent).detail))
  const remove = installPreferences(host, DEFAULT_SETTING, DEFAULT_READING, (next, reading) => updates.push({ ...next, reading }))
  const change = (detail: unknown) => !host.dispatchEvent(new CustomEvent("elaborating:display-command:v1", { detail, cancelable: true }))
  expect(states).toEqual([{ ...DEFAULT_SETTING, reading: DEFAULT_READING, themes }])
  const next = { theme: themes[1].id, mode: "dark", reading: { ...DEFAULT_READING, textSize: "large" } }
  expect(change({ ...next, mode: "invalid" })).toBeFalse()
  expect(change({ ...next, theme: "unknown" })).toBeFalse()
  expect(change({ ...next, reading: { ...next.reading, width: "200px" } })).toBeFalse()
  expect(change(next)).toBeTrue()
  remove()
  expect(change(next)).toBeFalse()
  expect(updates).toEqual([next])
})
