import { expect, test } from "bun:test"
import { documentFiles, fileStatus, leastSynced } from "./fileStatus"
const file = { draft: false, conflict: false, unsynced: false, server: { id: "file", version: 1 } }
test("saving a local draft never implies successful synchronization", () => {
  expect(fileStatus({ ...file, draft: true }, null, false)).toBe("Unsaved")
  expect(fileStatus({ ...file, unsynced: true }, { status: "synced", text: "Synced", label: "Synced" }, false)).toBe("Waiting to sync")
  expect(fileStatus({ ...file, unsynced: true }, { status: "failed", text: "Not synced", label: "Refused" }, false)).toBe("Not synced")
  const removed = { status: "failed" as const, text: "Not synced", label: "Stopped", accessNotice: "Access ended" }
  expect(fileStatus(file, removed, false)).toBe("On device only")
  expect(fileStatus({ ...file, unsynced: true }, removed, false)).toBe("On device only")
  expect(fileStatus({ ...file, draft: true }, removed, false)).toBe("Unsaved")
  expect(fileStatus({ ...file, conflict: true }, removed, false)).toBe("Conflict")
  expect(fileStatus(file, null, false)).toBe("Synced")
  expect(fileStatus(file, null, true)).toBe("Saved locally")
  expect(fileStatus({ ...file, conflict: true }, null, false)).toBe("Conflict")
})
test("a diagram's status is that of its least settled file, though only its source is listed", () => {
  const files = [
    { ...file, path: "flow.d2" }, { ...file, path: "flow.excalidraw", unsynced: true }, { ...file, path: "flow.d2.json", conflict: true },
    { ...file, path: "sketch.excalidraw" }, { ...file, path: "note.md", draft: true },
  ]
  const status = (path: string) => fileStatus(leastSynced(documentFiles(files, path)), null, false)
  expect(status("flow.d2")).toBe("Conflict")
  expect(status("sketch.excalidraw")).toBe("Synced")
  expect(status("note.md")).toBe("Unsaved")
  expect(documentFiles(files, "missing.md")).toEqual([])
  files[2].conflict = false
  expect(status("flow.d2")).toBe("Waiting to sync")
})
