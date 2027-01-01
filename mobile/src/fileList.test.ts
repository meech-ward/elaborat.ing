import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"
import { chooseFileScript, fileEnvelope, fileQueryScript, fileStatusScript, readFileReport } from "./fileList"

const origin = "https://example.test"
const capability = crypto.randomUUID()
const projectId = crypto.randomUUID()
const scope = { key: crypto.randomUUID(), projectId, route: "/projects/" + projectId + "/home.md" }

test("an old workbench reports unavailable; only an open project's explicit query returns names", () => {
  const port = new EventTarget()
  const reports: string[] = []
  const window = Object.assign(port, { ReactNativeWebView: { postMessage: (message: string) => reports.push(message) } })
  const context = { window, top: window, location: new URL(origin + scope.route), CustomEvent, Event }
  const parsed = () => readFileReport(origin, capability, origin + scope.route, reports.at(-1)!)
  runInNewContext(fileStatusScript(origin, capability), context)
  expect(parsed()).toMatchObject({ type: "file-status", scope: null })
  const status = { projectId, title: "Field notes", loading: false, error: "The project is unavailable." }
  port.dispatchEvent(new CustomEvent("elaborating:project-status:v1", { detail: status }))
  expect(parsed()).toMatchObject({ type: "project-status", status })
  const selected: string[] = []
  port.addEventListener("elaborating:file-request:v1", event => {
    const detail = (event as CustomEvent).detail
    if (detail.action === "probe") detail.reply(scope)
    if (detail.action === "search" && detail.key === scope.key && detail.query === "field" && detail.offset === 0) {
      detail.reply({ rows: [{ path: "Field.md", kind: "note" }], total: 1 })
    }
    if (detail.action === "open" && detail.key === scope.key) { selected.push(detail.path); detail.reply(true) }
  })
  port.dispatchEvent(new Event("elaborating:file-availability:v1"))
  expect(parsed()).toMatchObject({ type: "file-status", scope })
  expect(reports.join("")).not.toContain("Field.md")
  runInNewContext(fileQueryScript(origin, capability, scope.key, crypto.randomUUID(), "field", 0), context)
  expect(parsed()).toMatchObject({ type: "file-page", key: scope.key, page: { rows: [{ path: "Field.md", kind: "note" }], total: 1 } })
  runInNewContext(chooseFileScript(origin, capability, scope.key, "Field.md"), context)
  expect(selected).toEqual(["Field.md"])
  expect(readFileReport(origin, "wrong secret", origin, reports[0])).toBeNull()
  expect(readFileReport(origin, capability, origin + ".other.test", reports[0])).toBeNull()
})

test("invalid project routes, oversized pages and untrusted frames cannot enable the switcher", () => {
  const raw = JSON.stringify({ type: "file-status", capability, scope: { ...scope, route: "/sign-in" } })
  expect(readFileReport(origin, capability, origin, raw)).toBeNull()
  const page = { total: 33, rows: Array.from({ length: 33 }, () => ({ path: "sample.md", kind: "note" })) }
  expect(readFileReport(origin, capability, origin, JSON.stringify({ type: "file-page", capability, key: scope.key, id: crypto.randomUUID(), page }))).toBeNull()
  runInNewContext(fileStatusScript(origin, capability), { window: {}, top: {} })
})

test("the iOS project destination gets the current root page in the same exchange as its scope", () => {
  const port = new EventTarget()
  const messages: string[] = []
  const window = Object.assign(port, { ReactNativeWebView: { postMessage: (message: string) => messages.push(message) } })
  const route = "/projects/" + projectId
  const current = { ...scope, route, version: crypto.randomUUID(), canCreate: true }
  const root = { total: 1, rows: [{ path: "First.mdx", kind: "note" }] }
  port.addEventListener("elaborating:file-request:v1", event => {
    const detail = (event as CustomEvent).detail
    if (detail.action === "probe") detail.reply(current)
    if (detail.action === "browse" && detail.key === scope.key && detail.folder === "" && detail.offset === 0) detail.reply(root)
  })
  const context = { window, top: window, location: new URL(origin + route), Event, CustomEvent }
  runInNewContext(fileStatusScript(origin, capability, true), context)
  expect(messages).toHaveLength(1)
  const latest = () => readFileReport(origin, capability, origin + route, messages.at(-1)!)
  expect(latest()).toMatchObject({ type: "file-status", scope: current, listing: { folder: "", query: "", page: root } })
  const nested = { total: 1, rows: [{ path: "Notes/Ideas.mdx", kind: "note" }] }
  port.addEventListener("elaborating:file-request:v1", event => {
    const detail = (event as CustomEvent).detail
    if (detail.action === "browse" && detail.key === current.key && detail.folder === "Notes" && detail.query === "idea") detail.reply(nested)
  })
  runInNewContext(fileEnvelope(origin, capability, `request({action:"browse", key:"${scope.key}", folder:"Notes", query:"idea", offset:0})`), context)
  current.key = crypto.randomUUID()
  port.dispatchEvent(new Event("elaborating:file-availability:v1"))
  expect(latest()).toMatchObject({ scope: current, listing: { folder: "Notes", query: "idea", page: nested } })
})
