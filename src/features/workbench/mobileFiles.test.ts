import { expect, mock, test } from "bun:test"
import { answerMobileFiles } from "./mobileFiles"

const projectId = crypto.randomUUID()
const scope = { key: crypto.randomUUID(), projectId, route: "/projects/" + projectId }

test("inline file search counts Unicode scalars through the same 200-character boundary", () => {
  const inventory = { visible: ["one.md"], drafts: [], open: mock((path: string) => path) }
  const browse = (query: string) => answerMobileFiles({ action: "browse", key: scope.key, folder: "", query, offset: 0 }, scope, inventory)
  const full = "🌍".repeat(200)
  expect(browse(full)).toMatchObject({ rows: [], total: 0 })
  expect(browse(full + "!")).toBeNull()
  expect(browse("")).toMatchObject({ total: 1 })
})

test("the native project switcher pages the visible file names and includes open drafts", () => {
  const visible = Array.from({ length: 80 }, (_, i) => `Research/Entry ${i}.md`)
  const inventory = { visible, drafts: ["today.d2"], open: mock((path: string) => path) }
  expect(answerMobileFiles({ action: "probe" }, scope, inventory)).toEqual(scope)
  const search = { action: "search", key: scope.key, query: "RESEARCH/entry", offset: 32 }
  expect(answerMobileFiles(search, scope, inventory)).toEqual({
    rows: visible.slice(32, 64).map(path => ({ path, kind: "note" })), total: 80,
  })
  expect(answerMobileFiles({ ...search, query: "", offset: 80 }, scope, inventory)).toEqual({
    rows: [{ path: "today.d2", kind: "diagram" }], total: 81,
  })
  expect(inventory.open).not.toHaveBeenCalled()
  expect(answerMobileFiles({ action: "open", key: scope.key, path: "today.d2" }, scope, inventory)).toBe(true)
  expect(inventory.open).toHaveBeenCalledWith("today.d2")
})

test("a retired scope or file cannot open a path and malformed requests disclose no files", () => {
  const inventory = { visible: ["open.md"], drafts: [], open: mock((path: string) => path) }
  const search = { action: "search", key: scope.key, query: "", offset: 0 }
  for (const request of [
    { ...search, key: crypto.randomUUID() }, { ...search, offset: -1 }, { ...search, query: "a".repeat(201) },
    { action: "open", path: "open.md", key: crypto.randomUUID() }, { action: "open", path: "removed.md", key: scope.key },
  ]) expect(answerMobileFiles(request, scope, inventory)).toBeNull()
  expect(inventory.open).not.toHaveBeenCalled()
})

test("native creation uses the existing editor operation only for a current writable folder", async () => {
  const create = mock(async () => {})
  const inventory = { visible: [], drafts: [], directories: ["Notes"], open: () => {}, create }
  const request = { action: "create", key: scope.key, kind: "mdx", folder: "Notes", name: "First" }
  const writable = { ...scope, canCreate: true }
  expect(answerMobileFiles(request, scope, inventory)).toBeNull()
  expect(answerMobileFiles({ ...request, key: crypto.randomUUID() }, writable, inventory)).toBeNull()
  expect(answerMobileFiles({ ...request, folder: "Removed" }, writable, inventory)).toBeNull()
  expect(answerMobileFiles({ ...request, kind: "unknown" }, writable, inventory)).toBeNull()
  expect(create).not.toHaveBeenCalled()
  expect(await answerMobileFiles(request, writable, inventory)).toEqual({ error: null })
  expect(create).toHaveBeenCalledWith({ kind: "mdx", dir: "Notes" }, "First")
  const duplicate = async () => { throw new Error("That name is taken.") }
  expect(await answerMobileFiles(request, writable, { ...inventory, create: duplicate })).toEqual({ error: "That name is taken." })
})

test("leaving with a draft requires a current scope and a completed local write", async () => {
  const request = { action: "keep-draft", key: scope.key, path: "note.md" }
  const writable = { ...scope, canKeepDraft: true }
  const pending = Promise.withResolvers<void>()
  const keepDraft = mock(() => pending.promise)
  const inventory = { visible: ["note.md"], drafts: [], open: mock(() => {}), keepDraft }
  expect(answerMobileFiles(request, scope, inventory)).toBeNull()
  expect(answerMobileFiles({ ...request, key: crypto.randomUUID() }, writable, inventory)).toBeNull()
  expect(keepDraft).not.toHaveBeenCalled()
  const reply = answerMobileFiles(request, writable, inventory)
  expect(keepDraft).toHaveBeenCalledWith("note.md")
  pending.resolve()
  expect(await reply).toEqual({ ok: true })
  const fail = async () => { throw new Error("Storage full") }
  expect(await answerMobileFiles(request, writable, { ...inventory, keepDraft: fail }))
    .toEqual({ ok: false, error: "Storage full" })
  expect(inventory.open).not.toHaveBeenCalled()
})

test("a scoped file open reports a delayed read failure and cancellation addresses only that request", async () => {
  const path = "offline.md"
  const read = Promise.withResolvers<boolean>()
  const start = mock(() => read.promise)
  const cancel = mock(() => {})
  const inventory = { visible: [path], drafts: [], open: mock(() => {}), trackedOpen: { start, cancel } }
  const request = crypto.randomUUID()
  const reply = answerMobileFiles({ action: "open", key: scope.key, path, request }, scope, inventory)
  expect(start).toHaveBeenCalledWith(path, request)
  read.reject(new Error("This file is not stored on the device."))
  expect(await reply).toEqual({ ok: false, error: "This file is not stored on the device." })
  const stop = { action: "cancel-open", key: scope.key, request }
  expect(answerMobileFiles({ ...stop, key: crypto.randomUUID() }, scope, inventory)).toBeNull()
  expect(cancel).not.toHaveBeenCalled()
  expect(answerMobileFiles(stop, scope, inventory)).toBe(true)
  expect(cancel).toHaveBeenCalledWith(request)
  expect(inventory.open).not.toHaveBeenCalled()
})
