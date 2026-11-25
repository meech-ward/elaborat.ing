import { expect, test } from "bun:test"
import type { LibraryPage } from "../../shared/libraryContract"
import { createLibrarySession } from "./librarySession"

const origin = "https://workspace.example"
const capability = "test-capability"
const home = (): LibraryPage => ({ scope: crypto.randomUUID(), kind: "account", offline: false, loaded: true,
  invitations: 0, deleted: 0, query: "", offset: 0, total: 0, rows: [], error: null })
const report = (page: LibraryPage | null, token = capability) => JSON.stringify({ type: "library-state", capability: token, page })

test("a live library needs an authorized root session and old actions cannot cross account, load or Full library", () => {
  const scripts: string[] = []
  const session = createLibrarySession(origin, capability, js => scripts.push(js), () => crypto.randomUUID())
  const first = home(), second = home()
  expect(session.receive("https://other.example", report(first))).toBe(false)
  expect(session.receive(origin, report(first, "expired"))).toBe(false)
  expect(session.receive(origin, report({ ...first, rows: "broken" } as unknown as LibraryPage))).toBe(false)
  expect(session.snapshot().page).toBeNull()
  session.receive(origin, report(first))
  session.fullLibrary()
  session.receive(origin, report({ ...first, loaded: false }))
  session.action(first.scope, { action: "create", title: "Stale" })
  expect(session.snapshot().hidden).toBe(true)
  session.open()
  session.receive(origin, report(second))
  session.action(first.scope, { action: "create", title: "Stale" })
  expect(scripts).toHaveLength(0)
  session.action(second.scope, { action: "create", title: "Research" })
  session.action(second.scope, { action: "create", title: "Second tap" })
  expect(scripts).toHaveLength(1)
  session.receive(origin, report(null))
  expect(session.snapshot().page).toBeNull()
  expect(session.snapshot().busy).toBe(false)
  session.reset()
})
