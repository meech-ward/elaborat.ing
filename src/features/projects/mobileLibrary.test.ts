import { expect, test } from "bun:test"
import type { LibraryCommand, LibraryPage, LibraryResult } from "../../../shared/libraryContract"
import type { LibraryState } from "../project-storage/library"
import { createLibraryHomeState, installLibraryHome, type LibraryHome } from "./mobileLibrary"

function harness(initial: LibraryHome) {
  const host = new EventTarget()
  let current = true
  let state: LibraryPage | null = null
  host.addEventListener("elaborating:library-state:v1", event => { state = (event as CustomEvent).detail })
  const bridge = installLibraryHome(host, () => initial, () => current)
  function send(command: LibraryCommand) {
    return new Promise<LibraryResult>(reply => host.dispatchEvent(new CustomEvent("elaborating:library-command:v1", { detail: { command, reply } })))
  }
  return { state: () => state, send, bridge, leave: () => { current = false } }
}
const entries = Array.from({ length: 59 }, (_, i) => ({
  title: `Title ${i}`, id: crypto.randomUUID(), archived: false,
  role: "viewer" as const, status: "synced" as const, stopped: null,
}))
const initialState = (): LibraryState => ({
  entries: [...entries], offline: false, loaded: true, invitations: [], deleted: [], syncing: [],
})

test("inline project search accepts 200 Unicode scalars and retains the last valid query on rejection", async () => {
  const home = harness({ kind: "account", online: true, state: initialState(), error: null, open: async () => {}, create: async () => {} })
  const scope = home.state()!.scope
  const search = (query: string) => home.send({ id: crypto.randomUUID(), scope, action: "search", query, offset: 0 })
  const full = "🌍".repeat(200)
  expect((await search(full)).ok).toBe(true)
  expect((await search(full + "!")).ok).toBe(false)
  expect(home.state()?.query).toBe(full)
  expect((await search("")).ok).toBe(true)
  expect(home.state()?.total).toBe(entries.length)
})

test("the active account's projection keeps roles, pages, cached-only access and route ownership", async () => {
  const state = initialState()
  const opened: string[] = []
  const home = harness({ kind: "account", online: true, state, error: null, open: async id => { opened.push(id) }, create: async () => {} })
  const scope = home.state()!.scope
  expect(home.state()?.rows).toHaveLength(24)
  await home.send({ id: crypto.randomUUID(), scope, action: "search", query: "TITLE", offset: 48 })
  expect(home.state()).toMatchObject({ total: 59, rows: entries.slice(48).map(entry => ({ id: entry.id, role: "viewer" })) })
  state.entries = [{ ...entries[0], status: "not-downloaded", archived: true }]
  state.offline = true
  home.bridge.publish()
  expect(home.state()?.rows[0]).toMatchObject({ archived: true, available: false })
  expect((await home.send({ id: crypto.randomUUID(), scope, action: "open", projectId: entries[0].id })).ok).toBe(false)
  state.offline = false
  expect((await home.send({ id: crypto.randomUUID(), scope, action: "open", projectId: entries[0].id })).ok).toBe(true)
  home.leave()
  expect((await home.send({ id: crypto.randomUUID(), scope, action: "open", projectId: entries[0].id })).ok).toBe(false)
  expect(opened).toEqual([entries[0].id])
  home.bridge.dispose()
  expect(home.state()).toBeNull()
})

test("duplicate creates coalesce and a stale account cannot open the asynchronous result", async () => {
  const gate = Promise.withResolvers<void>()
  let creates = 0
  let opened = false
  const home = harness({ kind: "account", online: false, state: initialState(), error: null, open: async () => {},
    create: async (_title, current) => { creates++; await gate.promise; opened = current() },
  })
  const command = { action: "create", title: "Offline", scope: home.state()!.scope, id: crypto.randomUUID() } as const
  const first = home.send(command)
  const second = home.send(command)
  expect((await home.send({ ...command, title: "Changed" })).ok).toBe(false)
  expect((await home.send({ ...command, id: crypto.randomUUID() })).ok).toBe(false)
  home.bridge.dispose()
  gate.resolve()
  expect(await first).toEqual({ ok: true })
  expect(await second).toEqual({ ok: true })
  expect(creates).toBe(1)
  expect(opened).toBe(false)
})

test("guest scopes can open the local project and never read or mutate the account list", async () => {
  const actions: string[] = []
  const home = harness({ kind: "guest", open: async action => { actions.push(action) } })
  const scope = home.state()!.scope
  expect(home.state()?.rows).toHaveLength(0)
  expect((await home.send({ scope, id: crypto.randomUUID(), action: "create", title: "Invalid" })).ok).toBe(false)
  expect((await home.send({ scope, id: crypto.randomUUID(), action: "local" })).ok).toBe(true)
  expect(actions).toEqual(["local"])
  home.bridge.dispose()
})

test("returning Home restores its filter and page under a fresh command scope", async () => {
  const host = new EventTarget(), retained = createLibraryHomeState()
  const value: { page: LibraryPage | null } = { page: null }
  host.addEventListener("elaborating:library-state:v1", event => { value.page = (event as CustomEvent).detail })
  const home: LibraryHome = { kind: "account", online: true, state: initialState(), error: null, open: async () => {}, create: async () => {} }
  const send = (command: LibraryCommand) => new Promise<LibraryResult>(reply => host.dispatchEvent(new CustomEvent("elaborating:library-command:v1", { detail: { command, reply } })))
  const first = installLibraryHome(host, () => home, () => true, retained)
  const oldScope = value.page!.scope
  await send({ id: crypto.randomUUID(), scope: oldScope, action: "search", query: "Title", offset: 24 })
  const rows = value.page!.rows
  first.dispose()
  expect(value.page).toBeNull()
  const second = installLibraryHome(host, () => home, () => true, retained)
  expect(value.page).toMatchObject({ identity: retained.identity, query: "Title", offset: 24, rows })
  expect(value.page!.scope).not.toBe(oldScope)
  expect((await send({ id: crypto.randomUUID(), scope: oldScope, action: "create", title: "Stale" })).ok).toBe(false)
  second.dispose()
})
