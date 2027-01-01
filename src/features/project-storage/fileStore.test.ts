import { expect, test } from "bun:test"
import { MemoryProjectDatabase, type ProjectDatabase, type StorageTransaction } from "./database"
import { FileStoreError, LocalConflictError, ProjectFileStore } from "./fileStore"
import { contentToken } from "./model"
import { device, FakeProjectServer, put } from "./testing"
import { fileToOpen } from "../workbench/tabs"
import { projectWorkspace } from "../workbench/workspaceStore"

async function setup() {
  const a = device(new FakeProjectServer())
  const project = await a.sync.createProject("Notes")
  return { a, id: project.id, store: a.files(project.id) }
}

test("an embedded diagram keeps its draft and refuses stale edits from another window", async () => {
  const { store } = await setup()
  await store.write("flow.d2", "a -> b", null)
  const original = await store.read("flow.d2")
  await store.keepDiagramDraft(original, "b -> c")
  const changed = await store.read("flow.d2")
  expect(changed.content).toBe("b -> c")
  expect(changed.savedContent).toBe(original.content)
  await expect(store.keepDiagramDraft(original, "stale")).rejects.toThrow("changed")
  expect((await store.read("flow.d2")).content).toBe("b -> c")
  await store.keepDiagramDraft(changed, original.content)
  expect((await store.read("flow.d2")).draft).toBe(false)
  await store.write("flow.d2", "new", original.revision)
  await expect(store.keepDiagramDraft(original, "stale")).rejects.toThrow("changed")
  expect((await store.read("flow.d2")).content).toBe("new")
})

test("a save is checked against the revision it was based on", async () => {
  const { a, id, store } = await setup()
  const first = await store.write("a.md", "one", null)
  expect(first.revision).toBe(await contentToken("one"))
  await store.write("a.md", "two", first.revision)
  await expect(store.write("a.md", "three", first.revision)).rejects.toBeInstanceOf(LocalConflictError)
  await expect(store.write("a.md", "new", null)).rejects.toBeInstanceOf(LocalConflictError)
  expect((await store.read("a.md")).content).toBe("two")
  expect((await a.record(id, "a.md"))?.batch).toBeNull()
})

test("file identity survives a server acknowledgement and move, and excludes missing or deleted files", async () => {
  const { a, id, store } = await setup()
  const saved = await store.write("a.md", "same bytes", null)
  const identity = await store.fileIdentity("a.md")
  expect(identity).toBe((await a.record(id, "a.md"))!.localId)
  await a.sync.sync(id)
  expect((await store.read("a.md")).server?.id).toBeString()
  expect(await store.fileIdentity("a.md")).toBe(identity)
  await store.move("a.md", "moved.md", saved.revision)
  expect(await store.fileIdentity("moved.md")).toBe(identity)
  await expect(store.fileIdentity("a.md")).rejects.toBeInstanceOf(FileStoreError)
  await store.delete("moved.md", saved.revision)
  await expect(store.fileIdentity("moved.md")).rejects.toBeInstanceOf(FileStoreError)
  await store.persistDrafts([{ path: "draft.md", content: "not saved", baseRevision: null }])
  await expect(store.fileIdentity("draft.md")).rejects.toBeInstanceOf(FileStoreError)
})

test("identity-checked writes refuse a different file with identical content and roll back their entire batch", async () => {
  const { store } = await setup()
  const saved = await store.write("a.md", "same bytes", null)
  await store.write("other.md", "same bytes", null)
  const otherIdentity = await store.fileIdentity("other.md")
  await expect(store.write("a.md", "accepted", saved.revision, otherIdentity)).rejects.toBeInstanceOf(LocalConflictError)
  await expect(store.save([
    { kind: "write", path: "new.md", content: "must not save", expectedRevision: null },
    { kind: "write", path: "a.md", content: "accepted", expectedRevision: saved.revision, expectedIdentity: otherIdentity },
  ])).rejects.toBeInstanceOf(LocalConflictError)
  expect((await store.read("a.md")).content).toBe("same bytes")
  await expect(store.read("new.md")).rejects.toBeInstanceOf(FileStoreError)
  const accepted = await store.write("a.md", "accepted", saved.revision, await store.fileIdentity("a.md"))
  expect((await store.read("a.md")).content).toBe("accepted")
  await store.write("a.md", "ordinary write", accepted.revision)
  expect((await store.read("a.md")).content).toBe("ordinary write")
})

test("an identity-checked write rejects a move and same-content replacement between its read and write transactions", async () => {
  const inner = new MemoryProjectDatabase()
  let beforeWrite: (() => Promise<void>) | null = null
  const db: ProjectDatabase = {
    listProjects: partition => inner.listProjects(partition),
    transaction: async (partition, mode, work) => {
      if (mode === "readwrite" && beforeWrite) {
        const mutate = beforeWrite
        beforeWrite = null
        await mutate()
      }
      return inner.transaction(partition, mode, work)
    },
  }
  const a = device(new FakeProjectServer(), undefined, db)
  const { id } = await a.sync.createProject("Notes")
  const store = a.files(id)
  const saved = await store.write("a.md", "same bytes", null)
  const identity = await store.fileIdentity("a.md")
  beforeWrite = () => inner.transaction(a.partition, "readwrite", async tx => {
    const original = (await tx.getFile(id, "a.md"))!
    await tx.deleteFile(id, "a.md")
    await tx.putFile({ ...original, path: "moved.md" })
    await tx.putFile({ ...original, localId: crypto.randomUUID() })
  })
  let notices = 0
  store.subscribe(() => notices++)
  await expect(store.write("a.md", "accepted", saved.revision, identity)).rejects.toBeInstanceOf(LocalConflictError)
  expect(notices).toBe(0)
  expect((await store.read("a.md")).content).toBe("same bytes")
  expect((await store.read("moved.md")).content).toBe("same bytes")
  expect(await store.fileIdentity("moved.md")).toBe(identity)
  expect(await store.fileIdentity("a.md")).not.toBe(identity)
})

test("a guarded write also detects a changed server identity with the same local identity and bytes", async () => {
  const inner = new MemoryProjectDatabase()
  let beforeWrite: (() => Promise<void>) | null = null
  const db: ProjectDatabase = {
    listProjects: partition => inner.listProjects(partition),
    transaction: async (partition, mode, work) => {
      if (mode === "readwrite" && beforeWrite) {
        const mutate = beforeWrite
        beforeWrite = null
        await mutate()
      }
      return inner.transaction(partition, mode, work)
    },
  }
  const a = device(new FakeProjectServer(), undefined, db)
  const { id } = await a.sync.createProject("Notes")
  const store = a.files(id)
  const saved = await store.write("a.md", "same bytes", null)
  await a.sync.sync(id)
  const identity = await store.fileIdentity("a.md")
  beforeWrite = () => inner.transaction(a.partition, "readwrite", async tx => {
    const original = (await tx.getFile(id, "a.md"))!
    await tx.putFile({ ...original, base: { ...original.base!, id: crypto.randomUUID() } })
  })
  await expect(store.write("a.md", "accepted", saved.revision, identity)).rejects.toBeInstanceOf(LocalConflictError)
  expect((await store.read("a.md")).content).toBe("same bytes")
  expect(await store.fileIdentity("a.md")).toBe(identity)
})

test("importing one file cannot claim another drawing, even when it is only a draft", async () => {
  const { store } = await setup()
  const workspace = projectWorkspace(store, { afterSave: () => {}, subscribeSync: () => () => {} })
  await store.persistDrafts([{ path: "art/Flow.excalidraw", content: "sketch", baseRevision: null }])
  const create = (path: string) => workspace.write(path, { content: "a -> b", expectedRevision: null })
  await expect(create("art/flow.d2")).rejects.toThrow("already uses this name")
  expect((await store.read("art/Flow.excalidraw")).content).toBe("sketch")
  await create("plan.d2")
  await expect(create("plan.excalidraw")).rejects.toThrow("already uses this name")
  await workspace.save([
    { kind: "write", path: "plan.excalidraw", content: "generated", expectedRevision: null },
    { kind: "write", path: "plan.d2.json", content: "layout", expectedRevision: null },
  ])
  expect((await workspace.read("plan.excalidraw")).content).toBe("generated")
})

test("a duplicate checks the whole destination again in the write transaction", async () => {
  const { store } = await setup()
  const workspace = projectWorkspace(store, { afterSave: () => {}, subscribeSync: () => () => {} })
  await store.write("flow copy.d2", "from another tab", null)
  await store.write("map.excalidraw/notes.md", "notes", null)
  await expect(workspace.write("Flow copy.D2", { content: "test", expectedRevision: null })).rejects.toThrow("already uses")
  await expect(workspace.write("map.d2", { content: "test", expectedRevision: null })).rejects.toThrow("already uses")
  await expect(workspace.save([
    { kind: "write", path: "flow copy.excalidraw", content: "copy", expectedRevision: null, reserveCompanions: true },
  ])).rejects.toThrow("already uses")
  expect((await store.read("flow copy.d2")).content).toBe("from another tab")
})

test("a new drawing cannot replace a recovery draft created after the destination was chosen", async () => {
  const { store } = await setup()
  const workspace = projectWorkspace(store, { afterSave: () => {}, subscribeSync: () => () => {} })
  const path = "map copy.excalidraw"
  await store.persistDrafts([{ path, content: "recovered", baseRevision: null }])
  await expect(workspace.save([
    { kind: "write", path, content: "duplicate", expectedRevision: null, reserveCompanions: true },
  ])).rejects.toThrow("already uses")
  await expect(workspace.write(path, { content: "import", expectedRevision: null })).rejects.toThrow("already uses")
  expect((await store.read(path)).content).toBe("recovered")
  await workspace.write(path, { content: "recovered", expectedRevision: null })
  expect((await store.read(path)).savedContent).toBe("recovered")
})

test("the workbench adapter forwards stable identity checks without weakening ordinary writes", async () => {
  const { store } = await setup()
  let saves = 0
  const workspace = projectWorkspace(store, { afterSave: () => { saves++ }, subscribeSync: () => () => {} })
  const saved = await workspace.write("a.md", { content: "base", expectedRevision: null })
  const identity = await workspace.fileIdentity!("a.md")
  expect(identity).toBe(await store.fileIdentity("a.md"))
  await expect(workspace.write("a.md", { content: "wrong target", expectedRevision: saved.revision, expectedIdentity: crypto.randomUUID() })).rejects.toBeInstanceOf(LocalConflictError)
  expect(saves).toBe(1)
  await workspace.write("a.md", { content: "accepted", expectedRevision: saved.revision, expectedIdentity: identity })
  expect(saves).toBe(2)
  expect((await workspace.read("a.md")).content).toBe("accepted")
})

test("changes saved together share a batch and fail together", async () => {
  const { a, id, store } = await setup()
  await store.writeBatch([
    { path: "x.md", content: "x", expectedRevision: null },
    { path: "y.md", content: "y", expectedRevision: null },
  ])
  const [x, y] = [await a.record(id, "x.md"), await a.record(id, "y.md")]
  expect(x?.batch).not.toBeNull()
  expect(x?.batch).toBe(y?.batch ?? "")

  const stale = await contentToken("stale")
  await expect(
    store.save([
      { kind: "write", path: "z.md", content: "z", expectedRevision: null },
      { kind: "write", path: "x.md", content: "x2", expectedRevision: stale },
    ]),
  ).rejects.toBeInstanceOf(LocalConflictError)
  expect(await a.record(id, "z.md")).toBeNull()
})

test("a clean-only restore refuses a draft arriving between the revision read and write transaction, rolling back the whole batch", async () => {
  const inner = new MemoryProjectDatabase()
  let race: (() => Promise<void>) | null = null
  const db: ProjectDatabase = {
    listProjects: partition => inner.listProjects(partition),
    async transaction(partition, mode, work) {
      if (mode === "readwrite" && race) {
        const competingWrite = race
        race = null
        await competingWrite()
      }
      return inner.transaction(partition, mode, work)
    },
  }
  const a = device(new FakeProjectServer(), undefined, db)
  const { id } = await a.sync.createProject("History")
  const store = a.files(id)
  await store.writeBatch([
    { path: "a.md", content: "current a", expectedRevision: null },
    { path: "b.md", content: "current b", expectedRevision: null },
  ])
  await a.sync.sync(id)
  const [first, second] = await Promise.all([store.read("a.md"), store.read("b.md")])
  race = () => inner.transaction(a.partition, "readwrite", async tx => {
    const file = (await tx.getFile(id, "b.md"))!
    await tx.putFile({ ...file, draft: { content: "new words in another tab", token: second.revision } })
  })
  await expect(store.save([
    { kind: "write", path: "a.md", content: "old a", expectedRevision: first.revision, requireClean: true },
    { kind: "write", path: "b.md", content: "old b", expectedRevision: second.revision, requireClean: true },
  ])).rejects.toThrow("unsynced edits in b.md")
  expect((await store.read("a.md")).content).toBe("current a")
  expect(await store.read("b.md")).toMatchObject({ content: "new words in another tab", savedContent: "current b", draft: true })
})

test.each(["newer revision", "replacement identity"])("a restore refuses a same-content %s arriving after its revision read", async change => {
  const inner = new MemoryProjectDatabase()
  let race: (() => Promise<void>) | null = null
  const db: ProjectDatabase = {
    listProjects: partition => inner.listProjects(partition),
    async transaction(partition, mode, work) {
      if (mode === "readwrite" && race) {
        const competingWrite = race
        race = null
        await competingWrite()
      }
      return inner.transaction(partition, mode, work)
    },
  }
  const a = device(new FakeProjectServer(), undefined, db)
  const { id } = await a.sync.createProject("History")
  const store = a.files(id)
  await store.writeBatch([
    { path: "a.md", content: "current a", expectedRevision: null },
    { path: "b.md", content: "current b", expectedRevision: null },
  ])
  await a.sync.sync(id)
  const [first, second] = await Promise.all([store.read("a.md"), store.read("b.md")])
  const nextId = change === "replacement identity" ? crypto.randomUUID() : second.server!.id
  race = () => inner.transaction(a.partition, "readwrite", async tx => {
    const file = (await tx.getFile(id, "b.md"))!
    await tx.putFile({ ...file, base: { ...file.base!, id: nextId, version: file.base!.version + 1 } })
  })
  await expect(store.save([
    { kind: "write", path: "a.md", content: "old a", expectedRevision: first.revision, requireClean: true, expectedServer: first.server },
    { kind: "write", path: "b.md", content: "old b", expectedRevision: second.revision, requireClean: true, expectedServer: second.server },
  ])).rejects.toBeInstanceOf(LocalConflictError)
  expect((await store.read("a.md")).content).toBe("current a")
  expect(await store.read("b.md")).toMatchObject({
    content: "current b", revision: second.revision, draft: false, unsynced: false,
    server: { id: nextId, version: second.server!.version + 1 },
  })
})

test("a clean-only restore still requires its expected revision and refuses an existing unsynced save or conflict", async () => {
  const { a, id, store } = await setup()
  const saved = await store.write("a.md", "saved locally", null)
  await expect(store.save([{ kind: "write", path: "a.md", content: "historical", expectedRevision: saved.revision, requireClean: true }])).rejects.toThrow("unsynced edits")
  await a.sync.sync(id)
  await expect(store.save([{ kind: "write", path: "a.md", content: "historical", expectedRevision: null, requireClean: true }])).rejects.toBeInstanceOf(LocalConflictError)
  await a.db.transaction(a.partition, "readwrite", async tx => {
    const file = (await tx.getFile(id, "a.md"))!
    await tx.putFile({ ...file, conflict: { current: { id: file.base!.id, version: file.base!.version + 1, content: "from elsewhere" }, pathTaken: false } })
  })
  await expect(store.save([{ kind: "write", path: "a.md", content: "historical", expectedRevision: saved.revision, requireClean: true }])).rejects.toThrow("unsynced edits")
  expect((await store.read("a.md")).content).toBe("saved locally")
})

test("moves refuse to lose unsaved edits or overwrite a file", async () => {
  const { store } = await setup()
  const a = await store.write("a.md", "a", null)
  await store.write("b.md", "b", null)
  await expect(store.move("a.md", "b.md", a.revision)).rejects.toThrow("already exists")
  await store.persistDrafts([{ path: "a.md", content: "unsaved", baseRevision: a.revision }])
  await expect(store.move("a.md", "c.md", a.revision)).rejects.toThrow("unsaved edits")
  await store.discardDraft("a.md")
  const moved = await store.move("a.md", "c.md", a.revision, "a, edited while moving")
  expect(moved.path).toBe("c.md")
  expect((await store.read("c.md")).content).toBe("a, edited while moving")
  await expect(store.read("a.md")).rejects.toBeInstanceOf(FileStoreError)
})

test("a draft that something else keeps now goes, also when the saved copy is a newer one", async () => {
  const { store } = await setup()
  const first = await store.write("a.md", "a", null)
  await store.persistDrafts([{ path: "a.md", content: "a, typed", baseRevision: first.revision }])
  await store.persistDrafts([{ path: "a.md", content: null, baseRevision: first.revision }])
  expect(await store.read("a.md")).toMatchObject({ content: "a", draft: false })
  // Nothing to take away makes no draft either, of the file as it was or of one that is not there.
  await store.write("a.md", "b", first.revision)
  await store.persistDrafts([
    { path: "a.md", content: null, baseRevision: first.revision },
    { path: "none.md", content: null, baseRevision: null },
  ])
  expect(await store.read("a.md")).toMatchObject({ content: "b", draft: false })
  await expect(store.read("none.md")).rejects.toBeInstanceOf(FileStoreError)
})

test("deleting refuses to lose unsaved edits, and changes nothing", async () => {
  const { store } = await setup()
  const a = await store.write("a.md", "a", null)
  const b = await store.write("b.md", "b", null)
  await store.persistDrafts([{ path: "a.md", content: "unsaved", baseRevision: a.revision }])
  await expect(
    store.save([
      { kind: "delete", path: "b.md", expectedRevision: b.revision },
      { kind: "delete", path: "a.md", expectedRevision: a.revision },
    ]),
  ).rejects.toThrow(new FileStoreError("Save or discard the unsaved edits in a.md before deleting it."))
  // Both files are still there, and so is the draft.
  expect(await store.read("a.md")).toMatchObject({ savedContent: "a", content: "unsaved", draft: true })
  expect((await store.read("b.md")).content).toBe("b")

  await store.discardDraft("a.md")
  await store.delete("a.md", a.revision)
  await expect(store.read("a.md")).rejects.toBeInstanceOf(FileStoreError)
})

test("deleting a file never synced forgets it; deleting a synced file keeps the deletion to send", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  const store = a.files(id)
  const local = await store.write("local.md", "x", null)
  await store.delete("local.md", local.revision)
  expect(await a.record(id, "local.md")).toBeNull()

  const synced = await store.write("synced.md", "x", null)
  await a.sync.sync(id)
  await store.delete("synced.md", synced.revision)
  expect((await a.record(id, "synced.md"))?.content).toBeNull()
  expect((await store.listEntries()).files).toEqual([])

  // Saving at the path again replaces the pending deletion with an edit.
  await store.write("synced.md", "back", null)
  expect((await a.record(id, "synced.md"))?.base?.content).toBe("x")
})

test("a file and a folder cannot share a path, and a file cannot contain anything", async () => {
  const { store } = await setup()
  await store.write("a", "file", null)
  await expect(store.write("a/b.md", "x", null)).rejects.toThrow("is a file")
  await store.write("d/e.md", "x", null)
  await expect(store.write("d", "x", null)).rejects.toThrow("already contains")
  await store.createDirectory("empty")
  await expect(store.write("empty", "x", null)).rejects.toThrow("is a folder")
  await expect(store.createDirectory("a")).rejects.toThrow("is a file")
  expect((await store.listEntries()).directories).toEqual(["d", "empty"])
  await store.removeDirectory("empty")
  expect((await store.listEntries()).directories).toEqual(["d"])
})

test("within one save, each change sees the ones before it", async () => {
  const { store } = await setup()
  const write = (path: string, content = "x") => ({ kind: "write" as const, path, content, expectedRevision: null })
  await expect(store.save([write("a"), write("a/b.md")])).rejects.toThrow("a is a file, so it cannot contain a/b.md.")
  await expect(store.save([write("d/e.md"), write("d")])).rejects.toThrow("d already contains other files.")
  expect((await store.listEntries()).files).toEqual([])

  // A move or a delete earlier in the save frees its path for later changes.
  const x = await store.write("x", "file", null)
  const gone = await store.write("gone", "file", null)
  await store.save([
    { kind: "move", from: "x", to: "y", expectedRevision: x.revision },
    write("x/z.md"),
    { kind: "delete", path: "gone", expectedRevision: gone.revision },
    write("gone/kept.md"),
  ])
  expect((await store.listEntries()).files.map((file) => file.path).sort()).toEqual(["gone/kept.md", "x/z.md", "y"])
})

test("several folders are created together, or none is", async () => {
  const { store } = await setup()
  await store.write("a", "file", null)
  await expect(store.createDirectories(["fine", "a"])).rejects.toThrow("a is a file.")
  await expect(store.createDirectories(["fine", "a/inside"])).rejects.toThrow("a is a file, so it cannot contain a/inside.")
  expect((await store.listEntries()).directories).toEqual([])
  await store.createDirectories(["one", "two/three"])
  expect((await store.listEntries()).directories).toEqual(["one", "two", "two/three"])
})

/** Counts write transactions, to see how many writes a burst of drafts takes. */
class CountingDatabase extends MemoryProjectDatabase {
  writes = 0
  override transaction<T>(partition: string, mode: "readonly" | "readwrite", work: (tx: StorageTransaction) => Promise<T>): Promise<T> {
    if (mode === "readwrite") this.writes++
    return super.transaction(partition, mode, work)
  }
}

test("a save that moves files also makes and removes folders, all or nothing", async () => {
  const { a, id, store } = await setup()
  await store.createDirectories(["docs", "docs/empty"])
  const note = await store.write("docs/a.md", "a", null)
  const folders = () => a.db.transaction(a.partition, "readonly", (tx) => tx.listFolders(id))

  // A file in the way of a new folder refuses the whole save.
  await put(store, "taken", "a file")
  await expect(
    store.save([
      { kind: "move", from: "docs/a.md", to: "notes/a.md", expectedRevision: note.revision },
      { kind: "mkdir", path: "taken" },
    ]),
  ).rejects.toThrow("taken is a file.")
  expect(await a.paths(id)).toEqual(["docs/a.md", "taken"])
  expect((await folders()).map((folder) => folder.path)).toEqual(["docs", "docs/empty"])

  await store.save([
    { kind: "move", from: "docs/a.md", to: "notes/a.md", expectedRevision: note.revision },
    { kind: "mkdir", path: "notes" },
    { kind: "mkdir", path: "notes/empty" },
    { kind: "rmdir", path: "docs/empty" },
    { kind: "rmdir", path: "docs" },
  ])
  expect((await store.listEntries()).directories).toEqual(["notes", "notes/empty"])
  // The folders share the file's batch, so sync sends them together.
  const batch = (await a.record(id, "notes/a.md"))!.batch
  expect(batch).not.toBeNull()
  expect((await folders()).map((folder) => [folder.path, folder.local, folder.batch])).toEqual([
    ["notes", true, batch],
    ["notes/empty", true, batch],
  ])
  await expect(store.save([{ kind: "rmdir", path: "docs" }])).rejects.toThrow("There is no folder docs.")
})

test("drafts made faster than they are written coalesce, and the latest text is kept", async () => {
  const db = new CountingDatabase()
  const a = device(new FakeProjectServer(), undefined, db)
  const project = await a.sync.createProject("Notes")
  const store = a.files(project.id)
  const saved = await store.write("a.md", "saved", null)
  const before = db.writes
  // Five keystrokes, each asking for its draft to be kept before the first is written.
  const kept = ["savedd", "saveddr", "saveddra", "saveddraf", "saveddraft"].map((content) =>
    store.persistDrafts([{ path: "a.md", content, baseRevision: saved.revision }]),
  )
  await Promise.all(kept)
  expect((await store.read("a.md")).content).toBe("saveddraft")
  expect(db.writes - before).toBeLessThanOrEqual(2)
  // Another file's draft made meanwhile is kept too.
  await Promise.all([
    store.persistDrafts([{ path: "a.md", content: "saveddrafts", baseRevision: saved.revision }]),
    store.persistDrafts([{ path: "b.md", content: "other", baseRevision: null }]),
  ])
  expect([(await store.read("a.md")).content, (await store.read("b.md")).content]).toEqual(["saveddrafts", "other"])
})

test("typing into a draft says it changed only draft text; a draft starting or ending and a new file say they changed only unsaved edits; a save says files", async () => {
  const { store } = await setup()
  const changes: string[] = []
  store.subscribe((change) => changes.push(change))
  const saved = await store.write("a.md", "saved", null)
  expect(changes).toEqual(["files"])
  const kept = async (path: string, content: string, baseRevision: string | null) => {
    changes.length = 0
    await store.persistDrafts([{ path, content, baseRevision }])
    return changes.join()
  }
  // The first edit gives the file its unsaved marker.
  expect(await kept("a.md", "saved and", saved.revision)).toBe("unsaved")
  // More typing changes only the draft's text.
  expect(await kept("a.md", "saved and more", saved.revision)).toBe("drafts")
  expect(await kept("a.md", "saved and more", saved.revision)).toBe("drafts")
  // Typed back to the saved copy: the draft goes, and so does the marker.
  expect(await kept("a.md", "saved", saved.revision)).toBe("unsaved")
  expect(await kept("a.md", "saved", saved.revision)).toBe("drafts")
  // A file that is only a draft is new to the list.
  expect(await kept("new.md", "brand new", null)).toBe("unsaved")
  expect(await kept("new.md", "brand new idea", null)).toBe("drafts")
  // Several files at once: one of them starting a draft is enough.
  changes.length = 0
  await store.persistDrafts([
    { path: "new.md", content: "brand new ideas", baseRevision: null },
    { path: "a.md", content: "saved again", baseRevision: saved.revision },
  ])
  expect(changes).toEqual(["unsaved"])
  changes.length = 0
  await store.write("a.md", "saved again", saved.revision)
  expect(changes).toEqual(["files"])
  expect((await store.listEntries()).files.map((file) => [file.path, file.draft])).toEqual([["a.md", false], ["new.md", true]])
})

test("drafts are kept apart from the saved copy until saved or discarded", async () => {
  const { store } = await setup()
  const saved = await store.write("a.md", "saved", null)
  await store.persistDrafts([{ path: "a.md", content: "typing", baseRevision: saved.revision }])
  await store.persistDrafts([{ path: "new.md", content: "brand new", baseRevision: null }])
  await store.flushDrafts()
  const a = await store.read("a.md")
  expect([a.content, a.savedContent, a.draft, a.revision]).toEqual(["typing", "saved", true, saved.revision])
  expect((await store.read("new.md")).savedContent).toBeNull()

  await store.write("a.md", "typing", saved.revision)
  expect((await store.read("a.md")).draft).toBe(false)
  await store.discardDraft("new.md")
  expect((await store.listEntries()).files.map((file) => file.path)).toEqual(["a.md"])
})

test("viewers and archived projects cannot change files", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  await put(a.files(id), "a.md", "x")
  await a.db.transaction(a.partition, "readwrite", async (tx) => {
    const project = (await tx.getProject(id))!
    await tx.putProject({ ...project, role: "viewer" })
  })
  await expect(put(a.files(id), "b.md", "x")).rejects.toThrow("view this project")
  await a.db.transaction(a.partition, "readwrite", async (tx) => {
    const project = (await tx.getProject(id))!
    await tx.putProject({ ...project, role: "owner", archivedAt: new Date().toISOString() })
  })
  await expect(put(a.files(id), "b.md", "x")).rejects.toThrow("archived")
})

test("a save that fails to store keeps the old bytes and reports no save", async () => {
  const inner = new MemoryProjectDatabase()
  let failWrites = false
  const db: ProjectDatabase = {
    listProjects: (partition) => inner.listProjects(partition),
    transaction: (partition, mode, work) =>
      inner.transaction(partition, mode, (tx) =>
        work({
          ...tx,
          putFile: async (file) => {
            if (failWrites) throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
            return tx.putFile(file)
          },
        }),
      ),
  }
  const a = device(new FakeProjectServer(), undefined, db)
  const { id } = await a.sync.createProject("Notes")
  const store = new ProjectFileStore(db, a.partition, id)
  const saved = await store.write("a.md", "old", null)
  let notices = 0
  store.subscribe(() => notices++)
  failWrites = true
  await expect(store.write("a.md", "new", saved.revision)).rejects.toThrow("quota")
  failWrites = false
  expect(notices).toBe(0)
  expect(await store.read("a.md")).toMatchObject({ content: "old", revision: saved.revision })
})

test("a later save supersedes an older draft, and undoing to the saved bytes drops the draft", async () => {
  const { store } = await setup()
  const saved = await store.write("a.md", "v1", null)
  await store.persistDrafts([{ path: "a.md", content: "v1 and some", baseRevision: saved.revision }])
  await store.write("a.md", "v1 and some more", saved.revision)
  expect((await store.read("a.md")).draft).toBe(false)

  const current = await store.read("a.md")
  await store.persistDrafts([{ path: "a.md", content: "changed", baseRevision: current.revision }])
  await store.persistDrafts([{ path: "a.md", content: "v1 and some more", baseRevision: current.revision }])
  expect((await store.read("a.md")).draft).toBe(false)
})

test("a new file that was never saved can be renamed, and nothing else can", async () => {
  const { store } = await setup()
  await store.persistDrafts([{ path: "notes/untitled.md", content: "An idea.", baseRevision: null }])
  await store.renameDraft("notes/untitled.md", "notes/ideas.md")
  const { files } = await store.listEntries()
  expect(files.map((file) => [file.path, file.draft, file.revision])).toEqual([["notes/ideas.md", true, ""]])
  expect((await store.read("notes/ideas.md")).content).toBe("An idea.")
  await expect(store.read("notes/untitled.md")).rejects.toBeInstanceOf(FileStoreError)

  await store.write("a.md", "saved", null)
  await expect(store.renameDraft("a.md", "b.md")).rejects.toThrow("a.md is not a new file that was never saved.")
  await expect(store.renameDraft("notes/ideas.md", "a.md")).rejects.toThrow("a.md already exists.")
  await expect(store.renameDraft("notes/ideas.md", "a.md/inside.md")).rejects.toThrow("a.md is a file, so it cannot contain a.md/inside.md.")
  expect((await store.read("notes/ideas.md")).content).toBe("An idea.")
})

test("a snapshot has every file's saved copy and unsaved edits, and the explicit folders", async () => {
  const { store } = await setup()
  const a = await store.write("a.md", "saved", null)
  await store.write("gone.md", "deleted", null).then((gone) => store.delete("gone.md", gone.revision))
  await store.persistDrafts([
    { path: "a.md", content: "edited", baseRevision: a.revision },
    { path: "new.md", content: "never saved", baseRevision: null },
  ])
  await store.createDirectory("empty")
  const snapshot = await store.snapshot()
  expect(snapshot.files.sort((x, y) => (x.path < y.path ? -1 : 1))).toEqual([
    { path: "a.md", saved: "saved", draft: "edited" },
    { path: "new.md", saved: null, draft: "never saved" },
  ])
  expect(snapshot.folders).toEqual(["empty"])
})

test("unsaved edits open at the saved version they started from, whatever was saved since", async () => {
  const { store } = await setup()
  const workspace = projectWorkspace(store, { afterSave: () => {}, subscribeSync: () => () => {} })
  const first = await store.write("a.md", "one", null)
  await store.persistDrafts([{ path: "a.md", content: "one, edited", baseRevision: first.revision }])
  expect(fileToOpen("a.md", await workspace.read("a.md"))).toEqual({ path: "a.md", content: "one, edited", revision: first.revision, savedContent: "one" })
  // Another tab of this browser (or a sync) saves a newer version: the edits are kept, and still based on the first.
  await store.persistDrafts([{ path: "a.md", content: "one, edited", baseRevision: first.revision }])
  const second = await store.write("a.md", "two", first.revision)
  await store.persistDrafts([{ path: "a.md", content: "one, edited", baseRevision: first.revision }])
  expect(fileToOpen("a.md", await workspace.read("a.md"))).toEqual({ path: "a.md", content: "one, edited", revision: first.revision, savedContent: "two" })
  await store.discardDraft("a.md")
  expect(fileToOpen("a.md", await workspace.read("a.md"))).toEqual({ path: "a.md", content: "two", revision: second.revision, savedContent: "two" })
  // A file never saved, and one whose saved copy is gone, open as not saved yet.
  await store.persistDrafts([{ path: "new.md", content: "never saved", baseRevision: null }])
  expect(fileToOpen("new.md", await workspace.read("new.md")).revision).toBeNull()
  await store.delete("a.md", second.revision)
  await store.persistDrafts([{ path: "a.md", content: "kept", baseRevision: second.revision }])
  expect(fileToOpen("a.md", await workspace.read("a.md")).revision).toBeNull()
})

test("unsaved edits follow files that moved while open, with their base and new images", async () => {
  const { store } = await setup()
  const one = await store.write("one.md", "one", null)
  const two = await store.write("two.md", "two", null)
  // Both files changed places, and each editor kept its edits under the old path.
  await store.save([{ kind: "move", from: "one.md", to: "one-then.md", expectedRevision: one.revision }])
  await store.save([{ kind: "move", from: "two.md", to: "one.md", expectedRevision: two.revision }])
  await store.persistDrafts([
    { path: "one.md", content: "one, edited", baseRevision: one.revision },
    { path: "two.md", content: "two, edited", baseRevision: two.revision },
  ])
  await store.moveDrafts([{ from: "one.md", to: "one-then.md" }, { from: "two.md", to: "one.md" }, { from: "none.md", to: "one.md" }])
  const read = async (path: string) => {
    const { content, savedContent, draftRevision } = await store.read(path)
    return { content, savedContent, draftRevision }
  }
  expect(await read("one-then.md")).toEqual({ content: "one, edited", savedContent: "one", draftRevision: one.revision })
  expect(await read("one.md")).toEqual({ content: "two, edited", savedContent: "two", draftRevision: two.revision })
  expect((await store.listEntries()).files.map((file) => file.path).sort()).toEqual(["one-then.md", "one.md"])
})
