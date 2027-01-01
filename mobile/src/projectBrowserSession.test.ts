import { expect, test } from "bun:test"
import { createProjectBrowser } from "./projectBrowserSession"

test("project browsing retains its folder across document routes and ignores expired replies", () => {
  const origin = "https://elaborat.ing", capability = "test"
  const projectId = crypto.randomUUID(), first = crypto.randomUUID(), second = crypto.randomUUID()
  const sent: string[] = [], ids: string[] = []
  const browser = createProjectBrowser(origin, capability, script => sent.push(script), () => { const id = crypto.randomUUID(); ids.push(id); return id })
  const status = (key: string | null, route = `/projects/${projectId}`) => browser.receive(origin + route, JSON.stringify({ type: "file-status", capability, scope: key ? { key, projectId, route } : null }))
  const reply = (key: string, id: string, path: string) => browser.receive(origin + `/projects/${projectId}`, JSON.stringify({ type: "project-page", capability, key, id, page: { rows: [{ path, kind: "note" }], total: 1 } }))
  browser.visit(`/projects/${projectId}`)
  status(first)
  browser.search("notes", "")
  const stale = ids.at(-1)!
  status(null)
  browser.visit(`/projects/${projectId}/notes/one.md`)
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

test("a new destination never inherits names, pending replies, commands or errors from another project", () => {
  const origin = "https://elaborat.ing", capability = "test"
  const first = crypto.randomUUID(), second = crypto.randomUUID(), key = crypto.randomUUID()
  const route = "/projects/" + first
  const scripts: string[] = []
  const id = crypto.randomUUID()
  const browser = createProjectBrowser(origin, capability, script => scripts.push(script), () => id)
  const receive = (message: object) => browser.receive(origin + route, JSON.stringify({ ...message, capability }))
  const scope = { key, projectId: first, route, title: "Private", canCreate: true }
  browser.visit(route)
  receive({ type: "file-status", scope })
  browser.search("old", "draft")
  const page = { rows: [{ path: "old/draft.md", kind: "note" as const }], total: 1 }
  receive({ type: "project-page", key, id, page })
  expect(browser.snapshot().page).toEqual(page)
  browser.visit("/projects/" + second)
  const before = scripts.length
  receive({ type: "file-status", scope })
  receive({ type: "project-page", key, id, page })
  receive({ type: "project-status", status: { projectId: first, title: "Private", loading: false, error: "stale" } })
  browser.choose("old/draft.md")
  browser.create(key, "old", "mdx", "first")
  expect(scripts).toHaveLength(before)
  expect(browser.snapshot()).toMatchObject({ title: "Project", scope: null, folder: "", query: "", page: { rows: [] }, error: null })
  receive({ type: "project-status", status: { projectId: second, title: "New", loading: false, error: "Unavailable" } })
  expect(browser.snapshot()).toMatchObject({ title: "New", loading: false, error: "Unavailable", page: { rows: [] } })
  browser.reset()
})

test("creation belongs to the visible writable folder and duplicate submissions are ignored", () => {
  const origin = "https://elaborat.ing", projectId = crypto.randomUUID(), key = crypto.randomUUID()
  const route = "/projects/" + projectId, id = crypto.randomUUID()
  const scripts: string[] = []
  const browser = createProjectBrowser(origin, "test", script => scripts.push(script), () => id)
  const receive = (message: object) => browser.receive(origin + route, JSON.stringify({ ...message, capability: "test" }))
  browser.visit(route)
  receive({ type: "file-status", scope: { key, projectId, route, canCreate: true } })
  receive({ type: "project-page", key, id, page: { rows: [], total: 0 } })
  browser.create(key, "stale", "mdx", "note")
  browser.create(crypto.randomUUID(), "", "mdx", "note")
  expect(scripts).toHaveLength(1)
  browser.create(key, "", "mdx", "A note")
  browser.create(key, "", "mdx", "A note")
  expect(scripts).toHaveLength(2)
  expect(scripts[1]).toContain('"name":"A note"')
  receive({ type: "project-created", key, id, error: "Choose a different name." })
  expect(browser.snapshot()).toMatchObject({ busy: false, error: "Choose a different name." })
  browser.reset()
})

test("Back restores the current folder and filter without another request during the pop", () => {
  const origin = "https://elaborat.ing", projectId = crypto.randomUUID()
  const route = "/projects/" + projectId
  const sent: string[] = []
  const browser = createProjectBrowser(origin, "test", script => sent.push(script), () => crypto.randomUUID())
  const status = (folder: string, query: string, path: string) => browser.receive(origin + route, JSON.stringify({
    type: "file-status", capability: "test",
    scope: { projectId, route, key: crypto.randomUUID(), version: crypto.randomUUID() },
    listing: { folder, query, page: { total: 1, rows: [{ path, kind: "note" }] } },
  }))
  browser.visit(route)
  status("", "", "First.md")
  expect(sent).toHaveLength(0)
  browser.search("Notes", "idea")
  browser.visit(route + "/Notes/Ideas.md")
  expect(browser.snapshot().page.rows).toEqual([])
  browser.visit(route)
  status("Notes", "idea", "Notes/Ideas.md")
  expect(sent).toHaveLength(1)
  expect(browser.snapshot()).toMatchObject({ busy: false, loading: false, page: { rows: [{ path: "Notes/Ideas.md" }] } })
  browser.visit(route + "/Notes/Ideas.md")
  browser.visit(route)
  status("", "", "Wrong.md")
  expect(browser.snapshot().page.rows).toEqual([])
  expect(sent).toHaveLength(2)
  browser.reset()
})
