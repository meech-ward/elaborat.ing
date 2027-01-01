import { expect, test } from "bun:test"
import type { LibraryPage } from "../../shared/libraryContract"
import { appendLibraryPage } from "./libraryPages"

const first: LibraryPage = { scope: crypto.randomUUID(), kind: "account", offline: false, loaded: true,
  invitations: 0, deleted: 0, query: "", offset: 0, total: 3, error: null,
  rows: [{ id: "one", title: "One", role: "owner", status: "Saved", archived: false, available: true }] }
test("continuous pages retain earlier results, deduplicate, and reset across accounts and categories", () => {
  const a = appendLibraryPage(null, first)
  const b = appendLibraryPage(a, { ...first, offset: 1, rows: [first.rows[0], { ...first.rows[0], id: "two" }] })
  expect(b.rows.map(row => row.id)).toEqual(["one", "two"])
  const changed = { ...first, category: crypto.randomUUID(), rows: [{ ...first.rows[0], id: "three" }] }
  expect(appendLibraryPage(b, changed).rows.map(row => row.id)).toEqual(["three"])
  expect(appendLibraryPage(b, { ...changed, scope: crypto.randomUUID(), offset: 1 }).rows.map(row => row.id)).toEqual(["three"])
  expect(appendLibraryPage(b, { ...first, query: "missing", rows: [] }).rows).toEqual([])
})

test("a new command scope can restore the same presentation without dropping earlier pages", () => {
  const identity = crypto.randomUUID()
  const a = appendLibraryPage(null, { ...first, identity })
  const b = appendLibraryPage(a, { ...first, identity, scope: crypto.randomUUID(), offset: 1, rows: [{ ...first.rows[0], id: "two" }] })
  expect(b.rows.map(row => row.id)).toEqual(["one", "two"])
  expect(appendLibraryPage(b, { ...first, identity: crypto.randomUUID(), offset: 1, rows: [] }).rows).toEqual([])
})
