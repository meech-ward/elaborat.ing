import { expect, test } from "bun:test"
import { projectPage } from "./projectBrowser"

test("a project opens folders before files and includes explicit empty folders", () => {
  const page = projectPage(["Research/Notes/one.md", "Research/two.md", "a.md", "sketch.excalidraw"], ["Empty"], "", "", 0)
  expect(page.rows).toEqual([{ path: "Empty", kind: "folder" }, { path: "Research", kind: "folder" }, { path: "a.md", kind: "note" }, { path: "sketch.excalidraw", kind: "drawing" }])
  expect(projectPage(["Research/Notes/one.md", "Research/two.md", "Researchish/secret.md"], [], "Research", "", 0).rows).toEqual([{ path: "Research/Notes", kind: "folder" }, { path: "Research/two.md", kind: "note" }])
})
test("folder search and pagination do not lose or duplicate paths", () => {
  const files = Array.from({ length: 130 }, (_, i) => `notes/entry-${i}.md`)
  const pages = [0, 64, 128].flatMap(offset => projectPage(files, [], "notes", "ENTRY", offset).rows)
  expect(pages).toHaveLength(130)
  expect(new Set(pages.map(row => row.path)).size).toBe(130)
  expect(projectPage(files, [], "notes", "ENTRY", 128).total).toBe(130)
})
