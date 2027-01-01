import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const origin = "https://mobile-preview.elaborat.ing"
const source = readFileSync(new URL("../../apple/App/Workspace.js", import.meta.url), "utf8")
  .replace("__WORKSPACE_ORIGIN__", origin)

function page(topLevel = true, host = origin, version: string | null = "1", blockPicker?: { postMessage(value: unknown): Promise<unknown> }, timer = setTimeout) {
  const reports: { event: string; data: unknown; path: string; from?: string | null }[] = []
  const events = new EventTarget()
  const window: { workspaceHost?: { run(operation: string, input: unknown): Promise<unknown> } } = {}
  const location = new URL("/sign-in?code=private-code#private-fragment", host)
  const dataset: Record<string, string> = {}
  const history = {
    state: { __TSR_index: 0 },
    steps: [] as number[],
    go(delta: number) { this.steps.push(delta) },
    pushState(_: unknown, _title: string, path: string) {
      this.state.__TSR_index++
      location.href = new URL(path, location).href
    },
    replaceState() {},
  }
  runInNewContext(source, {
    window, top: topLevel ? window : {}, location, history, document: { documentElement: { dataset }, querySelector: () => version ? { content: version } : null },
    addEventListener: events.addEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
    CustomEvent, URLSearchParams, setTimeout: timer, clearTimeout, localStorage: { length: 0 },
    MutationObserver: class { observe() {} },
    webkit: { messageHandlers: { blockPicker, workspace: { postMessage: (message: typeof reports[number]) => reports.push(message) } } },
  })
  return { bridge: window.workspaceHost, dataset, history, reports, events }
}

test("a timeout reports an uncertain result without unlocking an outstanding comment", async () => {
  const immediate = ((callback: () => void) => setTimeout(callback, 0)) as typeof setTimeout
  const { bridge } = page(true, origin, "1", undefined, immediate)
  expect(await bridge!.run("comment", { action: "send", scope: "note" })).toEqual({
    ok: false, error: "No response from the workspace. Check the result before trying again.",
  })
})

test("the Swift bridge is absent in preview frames and other origins", () => {
  expect(page(false).bridge).toBeUndefined()
  expect(page(true, "https://example.org").bridge).toBeUndefined()
  const { dataset, history, reports } = page()
  expect(dataset.nativeEditorLayout).toBe("1")
  history.pushState(null, "", "/projects/p/note.mdx?name=private-search")
  expect(reports.slice(-2)).toEqual([
    { event: "route", path: "/projects/p/note.mdx", data: false, from: null },
    { event: "catalog", path: "/projects/p/note.mdx", data: null },
  ])
  expect(JSON.stringify(reports)).not.toContain("private-")
})

test("only a scoped native Insert command offers a block picker to the top document", async () => {
  const choices: unknown[] = []
  const blockPicker = { async postMessage(value: unknown) {
    choices.push(value)
    return { item: 1, position: 2 }
  } }
  for (const handler of [undefined, blockPicker]) {
    const { bridge, events } = page(true, origin, "1", handler)
    const commands: { pickBlock?: (options: unknown) => Promise<unknown> }[] = []
    events.addEventListener("elaborating:chrome-command:v1", event => commands.push((event as CustomEvent).detail))
    const request = { scope: "note", request: "tap" }
    await bridge!.run("editor", { scope: "note", id: "insert" })
    await bridge!.run("editor", { ...request, id: "save" })
    await bridge!.run("editor", { ...request, id: "insert" })
    expect(commands[0].pickBlock).toBeUndefined()
    expect(commands[1].pickBlock).toBeUndefined()
    if (handler) {
      expect(await commands[2].pickBlock!({ count: 3 })).toEqual({ item: 1, position: 2 })
      expect(choices).toEqual([{ ...request, count: 3 }])
    } else expect(commands[2].pickBlock).toBeUndefined()
  }
})

test("returning from a search result restores the exact history entry without exposing the query", async () => {
  const { bridge, history, reports, events } = page()
  history.pushState(null, "", "/search?q=private-query")
  history.pushState(null, "", "/projects/p/note.mdx")
  history.pushState(null, "", "/projects/p/next.mdx")
  expect(await bridge!.run("return-to-search", {})).toBe(true)
  expect(history.steps).toEqual([-2])
  expect(JSON.stringify(reports)).not.toContain("private-")
  events.dispatchEvent(new CustomEvent("elaborating:forget-account:v1", { detail: "old" }))
  const destinations: string[] = []
  events.addEventListener("elaborating:navigate:v1", event => destinations.push((event as CustomEvent).detail.url))
  await bridge!.run("return-to-search", {})
  expect(history.steps).toEqual([-2])
  expect(destinations).toEqual([origin + "/search"])
})

test("a prior workbench keeps its own navigation and controls through a cached upgrade", () => {
  const { reports, dataset, history, events } = page(true, origin, null)
  history.pushState(null, "", "/projects/p/note.mdx")
  events.dispatchEvent(new CustomEvent("elaborating:chrome-state:v1", { detail: { title: "older" } }))
  expect(dataset).toEqual({})
  expect(reports.map(value => value.event)).toEqual(["web-only", "appearance"])
})

test("commands for stale project inventories never reach a new file controller", async () => {
  const { bridge, events } = page()
  const opens: string[] = []
  events.addEventListener("elaborating:file-request:v1", event => {
    const detail = (event as CustomEvent).detail
    if (detail.action === "probe") detail.reply({ key: "current" })
    else { opens.push(detail.path); detail.reply(true) }
  })
  expect(await bridge!.run("files", { key: "old", action: "open", path: "first.mdx" })).toBeNull()
  expect(await bridge!.run("files", { key: "current", action: "open", path: "second.mdx" })).toBe(true)
  expect(await bridge!.run("files", { key: "current", action: "open", path: "third.mdx", request: "r" })).toEqual({ ok: true })
  expect(opens).toEqual(["second.mdx", "third.mdx"])
})

test("typing does not send a stream of source revisions, recovery sees the latest one", async () => {
  const { bridge, events, reports } = page()
  const publish = (revision: number) => events.dispatchEvent(new CustomEvent("elaborating:source-state:v1",
    { detail: { revision, scope: "current", editable: true } }))
  publish(1)
  publish(2)
  publish(3)
  expect(reports.filter(e => e.event === "source")).toHaveLength(1)
  events.addEventListener("elaborating:source-command:v1", event => {
    const { command, reply } = (event as CustomEvent).detail
    reply({ revision: command.revision })
  })
  expect(await bridge!.run("source", { scope: "old", action: "open" })).toBeNull()
  expect(await bridge!.run("source", { scope: "current", action: "open" })).toEqual({ revision: 3 })
  expect(await bridge!.run("source", { scope: "current", action: "patch", revision: 2 })).toEqual({ revision: 2 })
})
