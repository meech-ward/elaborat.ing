import { expect, test } from "bun:test"
import { escapeSearchPattern, uniqueSearchHits } from "./search"
test("file name search treats wildcard characters literally", () => {
  expect(escapeSearchPattern("100%_done\\notes")).toBe("100\\%\\_done\\\\notes")
})
test("search separates projects and rejects invalid paths without losing stable result order", () => {
  expect(uniqueSearchHits([
    { projectId: "a", path: "notes/a.md", text: "" },
    { projectId: "a", path: "notes/a.md", text: "duplicate" },
    { projectId: "b", path: "notes/a.md", text: "another project" },
    { projectId: "a", path: "../secret", text: "invalid" },
  ]).map(hit => [hit.projectId,hit.path])).toEqual([["a","notes/a.md"],["b","notes/a.md"]])
})

test("a content result adds its excerpt without moving an earlier file-name result", () => {
  expect(uniqueSearchHits([
    { projectId: "a", path: "note.md", text: "" },
    { projectId: "a", path: "other.md", text: "" },
    { projectId: "a", path: "note.md", text: "A useful passage" },
  ])).toEqual([
    { projectId: "a", path: "note.md", text: "A useful passage" },
    { projectId: "a", path: "other.md", text: "" },
  ])
})
