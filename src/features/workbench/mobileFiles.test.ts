import { expect, mock, test } from "bun:test"
import { answerMobileFiles } from "./mobileFiles"

const projectId = crypto.randomUUID()
const scope = { key: crypto.randomUUID(), projectId, route: "/projects/" + projectId }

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
