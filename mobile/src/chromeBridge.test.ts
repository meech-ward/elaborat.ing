import { expect, test } from "bun:test"
import { readChromeReport } from "./chromeBridge"
const origin = "https://example.test"
const state = { scope: crypto.randomUUID(), path: "note.md", title: "Note", dirty: false, saveEnabled: false, actions: [{ id: "comments", label: "Comments" }] }
test("native chrome accepts only bounded reports from the current origin and capability", () => {
  const report = JSON.stringify({ type: "chrome-state", capability: "secret", state })
  expect(readChromeReport(origin, "secret", origin + "/projects/a", report)?.type).toBe("chrome-state")
  expect(readChromeReport(origin, "secret", "https://evil.test", report)).toBeNull()
  expect(readChromeReport(origin, "new-secret", origin, report)).toBeNull()
  expect(readChromeReport(origin, "secret", origin, JSON.stringify({ type: "chrome-state", capability: "secret", state: { ...state, scope: "old" } }))).toBeNull()
  expect(readChromeReport(origin, "secret", origin, JSON.stringify({ type: "chrome-state", capability: "secret", state: { ...state, actions: Array(201).fill(state.actions[0]) } }))).toBeNull()
})
