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

test("the category filter names each one with the ones it is inside, and shows everything in it", async () => {
  const [videos, shorts, supabase, talks, hidden] = Array.from({ length: 5 }, () => crypto.randomUUID())
  const categories = [
    { id: shorts, name: "Shorts", parent_id: videos, archived_at: null, project_ids: [entries[1].id] },
    { id: supabase, name: "Supabase", parent_id: shorts, archived_at: null, project_ids: [entries[2].id, entries[1].id] },
    { id: talks, name: "Talks", parent_id: null, archived_at: null, project_ids: [entries[3].id] },
    { id: videos, name: "Videos", parent_id: null, archived_at: null, project_ids: [entries[0].id] },
    { id: hidden, name: "Hidden", parent_id: talks, archived_at: "2026-12-01T00:00:00Z", project_ids: [entries[4].id] },
  ]
  const home = harness({ kind: "account", online: true, state: initialState(), error: null, categories, open: async () => {}, create: async () => {} })
  const scope = home.state()!.scope
  expect(home.state()!.categories).toEqual([
    { id: talks, name: "Talks" }, { id: videos, name: "Videos" }, { id: shorts, name: "Videos › Shorts" }, { id: supabase, name: "Videos › Shorts › Supabase" },
  ])
  const shown = async (category: string | null) => {
    expect(await home.send({ id: crypto.randomUUID(), scope, action: "search", query: "", offset: 0, category })).toEqual({ ok: true })
    return { selected: home.state()!.category, rows: home.state()!.rows.map(row => row.id) }
  }
  expect(await shown(videos)).toEqual({ selected: videos, rows: [entries[0].id, entries[1].id, entries[2].id] })
  expect(await shown(supabase)).toEqual({ selected: supabase, rows: [entries[1].id, entries[2].id] })
  // One that is not offered selects nothing, as before.
  expect((await shown(hidden)).selected).toBeNull()
  home.bridge.dispose()

  // A path too long to read in a filter falls back to the category's own name.
  const long = "n".repeat(120)
  const deep = harness({ kind: "account", online: true, state: initialState(), error: null, open: async () => {}, create: async () => {},
    categories: [{ id: videos, name: long, parent_id: null, project_ids: [] }, { id: shorts, name: long, parent_id: videos, project_ids: [] }] })
  expect(deep.state()!.categories!.map(category => category.name)).toEqual([long, long])
  deep.bridge.dispose()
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
