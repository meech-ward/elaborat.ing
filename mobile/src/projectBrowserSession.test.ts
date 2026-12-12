import { expect, test } from "bun:test"
import { createProjectBrowser } from "./projectBrowserSession"

test("project browsing retains its folder across document routes and ignores expired replies", () => {
  const origin = "https://elaborat.ing", capability = "test"
  const projectId = crypto.randomUUID(), first = crypto.randomUUID(), second = crypto.randomUUID()
  const sent: string[] = [], ids: string[] = []
  const browser = createProjectBrowser(origin, capability, script => sent.push(script), () => { const id = crypto.randomUUID(); ids.push(id); return id })
  const status = (key: string | null, route = `/projects/${projectId}`) => browser.receive(origin + route, JSON.stringify({ type: "file-status", capability, scope: key ? { key, projectId, route } : null }))
  const reply = (key: string, id: string, path: string) => browser.receive(origin + `/projects/${projectId}`, JSON.stringify({ type: "project-page", capability, key, id, page: { rows: [{ path, kind: "note" }], total: 1 } }))
  status(first)
  browser.search("notes", "")
  const stale = ids.at(-1)!
  status(null)
  status(second, `/projects/${projectId}/notes/one.md`)
  expect(browser.snapshot().folder).toBe("notes")
  reply(first, stale, "wrong.md")
  expect(browser.snapshot().page.rows).toEqual([])
  reply(second, ids.at(-1)!, "notes/one.md")
  expect(browser.snapshot().page.rows[0].path).toBe("notes/one.md")
  browser.choose("not-listed.md")
  const before = sent.length
  browser.choose("notes/one.md")
  expect(sent.length).toBe(before + 1)
  browser.reset()
})
