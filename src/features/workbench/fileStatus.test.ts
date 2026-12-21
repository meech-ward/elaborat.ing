import { expect, test } from "bun:test"
import { fileStatus } from "./fileStatus"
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
