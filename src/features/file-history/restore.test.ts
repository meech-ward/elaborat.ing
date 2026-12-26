import { expect, test } from "bun:test"
import { imageDigest, imageObjectKeys, type ImageAsset } from "../images/types"
import { FakeProjectServer, OWNER, device, put } from "../project-storage/testing"
import { projectWorkspace } from "../workbench/workspaceStore"
import type { FileVersion } from "./remote"
import { recoverDeletedVersion, HistoryRestoreError, restoreBlocked, restoreVersion } from "./restore"

async function ready(path = "notes/current.md") {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("History")
  const store = a.files(id)
  await put(store, path, "original")
  await a.sync.sync(id)
  const original = await store.read(path)
  await put(store, path, "current")
  await a.sync.sync(id)
  const file = await store.read(path)
  const version: FileVersion = {
    file_id: original.server!.id, version: original.server!.version, path: "notes/old-name.md",
    kind: "text", asset: null, deleted: false, author_id: OWNER, created_at: "2026-11-12T01:00:00Z",
  }
  const workspace = projectWorkspace(store, { afterSave() {}, subscribeSync: () => () => {} })
  return { server, a, id, store, workspace, file, version }
}

test("restore saves historical text at the current path with the current base version, retaining every historical save", async () => {
  const { server, a, id, store, workspace, file, version } = await ready()
  const before = structuredClone(server.projects.get(id)!.history)
  expect(await restoreVersion({ workspace, projectId: id, file, version, content: "original" })).toBe(file.path)
  expect((await store.read(file.path)).unsynced).toBe(true)
  await a.sync.sync(id)
  expect(server.content(id, file.path)).toBe("original")
  expect(server.content(id, version.path)).toBeUndefined()
  const save = server.calls.findLast(call => call.method === "saveFiles")!
  expect(save.args[2]).toEqual([{ op: "put", path: file.path, content: "original", base_version: file.server!.version }])
  expect(server.projects.get(id)!.history).toEqual([...before, { fileId: file.server!.id, version: file.server!.version + 1, deleted: false }])
})

test("a changed server copy becomes a normal sync conflict instead of being overwritten by restore", async () => {
  const { server, a, id, store, workspace, file, version } = await ready()
  await server.remote(OWNER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: file.path, content: "from another device", base_version: file.server!.version }])
  await restoreVersion({ workspace, projectId: id, file, version, content: "original" })
  await a.sync.sync(id)
  expect(server.content(id, file.path)).toBe("from another device")
  expect(await store.conflictCopies(file.path)).toEqual({ mine: "original", theirs: "from another device" })
})

test("restore refuses saved changes, drafts, a replacement identity, read-only access and no-op content", async () => {
  const { id, store, workspace, file, version } = await ready()
  expect(restoreBlocked(file, version, "This project is archived.")).toBe("This project is archived.")
  expect(restoreBlocked({ ...file, server: { id: crypto.randomUUID(), version: 2 } }, version)).toContain("no longer available")
  expect(restoreBlocked(file, { ...version, deleted: true })).toContain("deletion")
  await expect(restoreVersion({ workspace, projectId: id, file, version, content: "current" })).rejects.toThrow("already current")
  await expect(restoreVersion({ workspace, projectId: id, file, version, content: "original", isDirty: () => true })).rejects.toThrow("unsynced edits")
  await store.persistDrafts([{ path: file.path, content: "uncommitted words", baseRevision: file.revision }])
  await expect(restoreVersion({ workspace, projectId: id, file, version, content: "original" })).rejects.toThrow("unsynced edits")
  expect((await store.read(file.path)).content).toBe("uncommitted words")
  await store.discardDraft(file.path)
  await put(store, file.path, "saved meanwhile")
  await expect(restoreVersion({ workspace, projectId: id, file, version, content: "original" })).rejects.toThrow("changed while")
  expect((await store.read(file.path)).content).toBe("saved meanwhile")
})

test("a same-content newer server revision invalidates a captured restore even when its local content token is unchanged", async () => {
  const { server, a, id, store, workspace, file, version } = await ready()
  await server.remote(OWNER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: file.path, content: "current", base_version: file.server!.version }])
  await a.sync.sync(id)
  expect((await store.read(file.path)).revision).toBe(file.revision)
  await expect(restoreVersion({ workspace, projectId: id, file, version, content: "original" })).rejects.toThrow("changed while")
  expect((await store.read(file.path)).content).toBe("current")
})

test("diagram restore saves source, regenerated canvas and sidecar in one revision-checked batch", async () => {
  const { a, id, store, workspace, file, version } = await ready("flow.d2")
  await put(store, "flow.excalidraw", "current canvas")
  await put(store, "flow.d2.json", "current sidecar")
  await a.sync.sync(id)
  const companions = await Promise.all([store.read("flow.excalidraw"), store.read("flow.d2.json")])
  let saves = 0
  const checkedWorkspace = {
    ...workspace,
    async save(changes: Parameters<typeof workspace.save>[0]) {
      saves++
      expect(changes).toEqual([
        { kind: "write", path: "flow.d2", content: "historical source", expectedRevision: file.revision, requireClean: true, expectedServer: file.server },
        { kind: "write", path: "flow.excalidraw", content: "regenerated canvas", expectedRevision: companions[0].revision, requireClean: true, expectedServer: companions[0].server },
        { kind: "write", path: "flow.d2.json", content: "new baseline", expectedRevision: companions[1].revision, requireClean: true, expectedServer: companions[1].server },
      ])
      return workspace.save(changes)
    },
  }
  await restoreVersion({
    workspace: checkedWorkspace, projectId: id, file, version, content: "historical source",
    prepareDiagram: async (source, nativePath, native, sidecar) => {
      expect(source).toBe("historical source")
      expect(nativePath).toBe("flow.excalidraw")
      expect(native?.savedContent).toBe("current canvas")
      expect(sidecar?.savedContent).toBe("current sidecar")
      return { native: "regenerated canvas", sidecar: "new baseline" }
    },
  })
  expect(saves).toBe(1)
  const records = await a.db.transaction(a.partition, "readonly", tx => tx.listFiles(id))
  expect(new Set(records.map(record => record.batch)).size).toBe(1)
  expect(records[0].batch).not.toBeNull()
})

test("diagram restore stops before saving if a companion changes during regeneration", async () => {
  const { a, id, store, workspace, file, version } = await ready("flow.d2")
  await put(store, "flow.excalidraw", "current canvas")
  await a.sync.sync(id)
  await expect(restoreVersion({
    workspace, projectId: id, file, version, content: "historical source",
    prepareDiagram: async () => {
      await store.persistDrafts([{ path: "flow.excalidraw", content: "new freehand", baseRevision: (await store.read("flow.excalidraw")).revision }])
      return { native: "regenerated canvas", sidecar: "new baseline" }
    },
  })).rejects.toThrow("unsynced edits")
  expect((await store.read(file.path)).content).toBe("current")
  expect((await store.read("flow.excalidraw")).content).toBe("new freehand")
  expect((await workspace.listEntries()).files.some(row => row.path === "flow.d2.json")).toBe(false)
})

test("diagram restore refuses a pending mounted companion before saving any file", async () => {
  const { a, id, store, workspace, file, version } = await ready("flow.d2")
  await put(store, "flow.excalidraw", "current canvas")
  await put(store, "flow.d2.json", "current sidecar")
  await a.sync.sync(id)
  let saved = false
  let prepared = false
  await expect(restoreVersion({
    workspace: { ...workspace, async save(changes) { saved = true; return workspace.save(changes) } },
    projectId: id, file, version, content: "historical source",
    // The source is clean, but a separate mounted companion is still settling
    // an edit that has not reached its persisted draft yet.
    isDirty: path => path === "flow.excalidraw",
    prepareDiagram: async () => { prepared = true; return { native: "regenerated canvas", sidecar: "new baseline" } },
  })).rejects.toThrow("unsynced edits")
  expect(prepared).toBe(false)
  expect(saved).toBe(false)
  expect((await store.read("flow.d2")).savedContent).toBe("current")
  expect((await store.read("flow.excalidraw")).savedContent).toBe("current canvas")
  expect((await store.read("flow.d2.json")).savedContent).toBe("current sidecar")
})

test("image restore caches immutable original and preview before an asset save and guards edits that arrive during download", async () => {
  const { id, workspace, file, version } = await ready("photo.png")
  const bytes = new Blob([Uint8Array.of(1, 2, 3)])
  const assetId = crypto.randomUUID()
  const asset: ImageAsset = {
    id: assetId, ...imageObjectKeys(id, assetId), media_type: "image/png", byte_length: bytes.size,
    width: 1, height: 1, sha256: await imageDigest(new Uint8Array(await bytes.arrayBuffer())),
    preview_type: "image/png", preview_byte_length: bytes.size, preview_width: 1, preview_height: 1,
  }
  const currentAsset = { ...asset, id: crypto.randomUUID() }
  const imageFile = { ...file, kind: "image" as const, asset: currentAsset }
  const imageVersion = { ...version, kind: "image" as const, asset }
  const calls: string[] = []
  let dirty = false
  const imageWorkspace = {
    ...workspace,
    async listEntries() { return { files: [imageFile], folders: [], directories: [] } },
    async read() { return { ...imageFile, content: "", savedContent: "" } },
    async cacheImage() { calls.push("cache") },
    async save() { calls.push("save"); return [] },
  }
  const downloadImage = async (_projectId: string, _asset: ImageAsset, preview?: boolean) => { calls.push(preview ? "preview" : "original"); return bytes }
  await restoreVersion({ workspace: imageWorkspace, projectId: id, file: imageFile, version: imageVersion, content: "", downloadImage })
  expect(calls).toEqual(["original", "preview", "cache", "save"])
  calls.length = 0
  await expect(restoreVersion({
    workspace: imageWorkspace, projectId: id, file: imageFile, version: imageVersion, content: "", isDirty: () => dirty,
    downloadImage: async (...args) => { const downloaded = await downloadImage(...args); dirty = true; return downloaded },
  })).rejects.toBeInstanceOf(HistoryRestoreError)
  expect(calls).not.toContain("save")
})

async function deletedFile(path = "notes/old.md") {
  const fixture = await ready(path)
  const { a, store, id, server, version } = fixture
  await store.delete(path, (await store.read(path)).revision)
  await a.sync.sync(id)
  const deletion = server.projects.get(id)!.history.at(-1)!
  expect(deletion.deleted).toBe(true)
  const deleted = { file_id: version.file_id, path, version: deletion.version, deleted: true as const, created_at: "2026-11-13T01:00:00Z" }
  const recovery = { workspace: fixture.workspace, projectId: id, deleted, version: { ...version, path, content: "original" }, destination: path }
  return { ...fixture, recovery }
}

test("a deleted version recovers as a fresh file without modifying the retired history", async () => {
  const { recovery, a, id, server } = await deletedFile()
  const before = structuredClone(server.projects.get(id)!.history)
  await recoverDeletedVersion(recovery)
  await a.sync.sync(id)
  const recovered = server.projects.get(id)!.files.get(recovery.destination)!
  expect(recovered.content).toBe("original")
  expect(recovered.id).not.toBe(recovery.deleted.file_id)
  expect(server.projects.get(id)!.history).toEqual([...before, { fileId: recovered.id, version: recovered.version, deleted: false }])
  expect(server.calls.findLast(call => call.method === "saveFiles")!.args[2]).toEqual([{ op: "put", path: recovery.destination, content: "original" }])
})

test("recovery refuses a replacement, a draft, a folder, permission loss and a different historical identity", async () => {
  const { recovery, store, a, id, server } = await deletedFile()
  await put(store, recovery.destination, "replacement")
  await a.sync.sync(id)
  const replacement = structuredClone(server.projects.get(id)!.files.get(recovery.destination))
  await expect(recoverDeletedVersion(recovery)).rejects.toThrow("already uses")
  expect(server.projects.get(id)!.files.get(recovery.destination)).toEqual(replacement)
  const destination = "recovery/another.md"
  await expect(recoverDeletedVersion({ ...recovery, destination, readOnly: "This project is archived." })).rejects.toThrow("archived")
  await expect(recoverDeletedVersion({ ...recovery, destination, isDirty: () => true })).rejects.toThrow("already uses")
  await expect(recoverDeletedVersion({ ...recovery, destination: "other.txt" })).rejects.toThrow("ending in .md")
  await expect(recoverDeletedVersion({ ...recovery, destination, version: { ...recovery.version, file_id: crypto.randomUUID() } })).rejects.toThrow("before this file was deleted")
  await expect(recoverDeletedVersion({ ...recovery, destination, version: { ...recovery.version, deleted: true, content: null } })).rejects.toThrow("before this file was deleted")
  await store.save([{ kind: "mkdir", path: "folder.md" }])
  await expect(recoverDeletedVersion({ ...recovery, destination: "folder.md" })).rejects.toThrow("already uses")
  await store.persistDrafts([{ path: destination, content: "draft", baseRevision: null }])
  await expect(recoverDeletedVersion({ ...recovery, destination })).rejects.toThrow()
  expect((await store.read(destination)).content).toBe("draft")
})

test("a server creation racing a deleted-file recovery is preserved through normal conflict handling", async () => {
  const { recovery, a, id, server, store } = await deletedFile()
  const remote = server.remote(OWNER)
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: recovery.destination, content: "someone else's file" }])
  await recoverDeletedVersion(recovery)
  await a.sync.sync(id)
  expect(server.content(id, recovery.destination)).toBe("someone else's file")
  expect(await store.conflictCopies(recovery.destination)).toEqual({ mine: "original", theirs: "someone else's file" })
})

test("D2 recovery creates three files atomically and refuses a companion that appeared during rendering", async () => {
  const { recovery, a, id, server, store } = await deletedFile("flow.d2")
  const prepareDiagram = async () => ({ native: "new canvas", sidecar: "new baseline" })
  await expect(recoverDeletedVersion({ ...recovery, prepareDiagram: async () => {
    await put(store, "flow.excalidraw", "new drawing")
    return prepareDiagram()
  } })).rejects.toThrow("already uses flow.excalidraw")
  expect((await store.listEntries()).files.map(row => row.path)).toEqual(["flow.excalidraw"])
  await recoverDeletedVersion({ ...recovery, destination: "copy.d2", prepareDiagram })
  await a.sync.sync(id)
  const files = server.projects.get(id)!.files
  expect(files.get("flow.excalidraw")?.content).toBe("new drawing")
  for (const [path, content] of [["copy.d2", "original"], ["copy.d2.json", "new baseline"], ["copy.excalidraw", "new canvas"]]) {
    expect(files.get(path)?.content).toBe(content)
    expect(files.get(path)?.version).toBe(files.get("copy.d2")!.version)
  }
})

test("deleted image recovery caches the original asset and preview before its create-only save", async () => {
  const { recovery, id } = await deletedFile("cat.png")
  const bytes = new Blob([Uint8Array.of(1, 2, 3)])
  const assetId = crypto.randomUUID()
  const asset: ImageAsset = {
    id: assetId, ...imageObjectKeys(id, assetId), media_type: "image/png", byte_length: bytes.size,
    width: 1, height: 1, sha256: await imageDigest(new Uint8Array(await bytes.arrayBuffer())),
    preview_type: "image/png", preview_byte_length: bytes.size,
  }
  const calls: string[] = []
  const workspace = { ...recovery.workspace,
    async cacheImage(original: Blob, metadata: ImageAsset, preview?: Blob) {
      expect([original, metadata.id, preview]).toEqual([bytes, assetId, bytes])
      calls.push("cache")
    },
    async save(changes: Parameters<typeof recovery.workspace.save>[0]) {
      expect(changes).toEqual([{ kind: "asset", path: "cat.png", asset, expectedRevision: null, expectedServer: null, requireClean: true }])
      calls.push("save")
      return []
    },
  }
  await recoverDeletedVersion({ ...recovery, workspace, version: { ...recovery.version, kind: "image", asset, content: "" },
    downloadImage: async (project, metadata, preview) => {
      expect([project, metadata.id]).toEqual([id, assetId])
      calls.push(preview ? "preview" : "original")
      return bytes
    },
  })
  expect(calls).toEqual(["original", "preview", "cache", "save"])
})

test("a restore refused because the note changed says to open history again, which is the only way on", async () => {
  const { a, id, store, workspace, file, version } = await ready()
  await put(store, file.path, "typed since")
  await a.sync.sync(id)
  await expect(restoreVersion({ workspace, projectId: id, file, version, content: "original" })).rejects.toThrow("Close and reopen history")
  expect((await store.read(file.path)).content).toBe("typed since")
})
