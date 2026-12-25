import { expect, test } from "bun:test"
import { MemoryProjectDatabase, type ProjectDatabase } from "./database"
import type { ProjectRemote } from "./remote"
import { ProjectSync } from "./sync"
import { OTHER, OWNER, device, FakeProjectServer, put, shared } from "./testing"

test("a project made offline reaches the server with one save per local save", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  const store = a.files(id)
  await put(store, "a.md", "one")
  await store.writeBatch([
    { path: "b.md", content: "two", expectedRevision: null },
    { path: "c.md", content: "three", expectedRevision: null },
  ])
  server.offline = true
  expect((await a.sync.sync(id)).status).toBe("offline")
  server.offline = false
  expect(await a.sync.sync(id)).toEqual({ status: "synced", projectId: id })

  expect(server.paths(id)).toEqual(["a.md", "b.md", "c.md"])
  expect(server.saves()).toBe(2)
  const files = server.projects.get(id)!.files
  expect(files.get("b.md")!.version).toBe(files.get("c.md")!.version)
  expect((await a.project(id))?.revision).toBe(server.projects.get(id)!.revision)
  expect((await store.listEntries()).files.every((file) => !file.unsynced)).toBe(true)
})

test("a save whose answer was lost is retried with the same mutation id and applied once", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  await put(a.files(id), "a.md", "one")
  await a.sync.sync(id)
  const before = server.projects.get(id)!.revision

  await put(a.files(id), "a.md", "two")
  server.loseResponses = 1
  expect((await a.sync.sync(id)).status).toBe("offline")
  expect((await a.project(id))?.pending).not.toBeNull()
  expect(await a.sync.sync(id)).toEqual({ status: "synced", projectId: id })

  const saves = server.calls.filter((call) => call.method === "saveFiles").slice(-2)
  expect(saves[0].args[1]).toBe(saves[1].args[1])
  expect(server.projects.get(id)!.revision).toBe(before + 1)
  expect(server.content(id, "a.md")).toBe("two")
})

test("one stale file conflicts without holding back the others", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "base", "b.md": "base" })
  await put(a.files(id), "a.md", "from A")
  await a.sync.sync(id)
  await put(b.files(id), "a.md", "from B")
  await put(b.files(id), "b.md", "from B")

  expect((await b.sync.sync(id)).status).toBe("synced")
  expect(server.content(id, "a.md")).toBe("from A")
  expect(server.content(id, "b.md")).toBe("from B")
  const conflicted = await b.record(id, "a.md")
  expect(conflicted?.conflict?.current?.content).toBe("from A")
  expect(conflicted?.content).toBe("from B")

  await b.sync.resolve(id, "a.md", "mine")
  await b.sync.sync(id)
  expect(server.content(id, "a.md")).toBe("from B")
})

test("a conflicted file offers both copies to compare, until it is resolved", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "base", "b.md": "base" })
  await put(a.files(id), "a.md", "from A")
  await a.sync.sync(id)
  await put(b.files(id), "a.md", "from B")
  await b.sync.sync(id)

  expect(await b.files(id).conflictCopies("a.md")).toEqual({ mine: "from B", theirs: "from A" })
  expect(await b.files(id).conflictCopies("b.md")).toBeNull()
  await b.sync.resolve(id, "a.md", "theirs")
  expect(await b.files(id).conflictCopies("a.md")).toBeNull()
})

test("a file deleted on the server compares as missing there", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "base" })
  const store = a.files(id)
  await store.delete("a.md", (await store.read("a.md")).revision)
  await a.sync.sync(id)
  await put(b.files(id), "a.md", "from B")
  await b.sync.sync(id)

  expect(await b.files(id).conflictCopies("a.md")).toEqual({ mine: "from B", theirs: null })
})

test("taking theirs and keeping both retain this device's change beside theirs", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "base", "n/b.md": "base" })
  await put(a.files(id), "a.md", "A")
  await put(a.files(id), "n/b.md", "A")
  await a.sync.sync(id)
  await put(b.files(id), "a.md", "B")
  await put(b.files(id), "n/b.md", "B")
  await b.sync.sync(id)

  await b.sync.resolve(id, "a.md", "theirs")
  await b.sync.resolve(id, "n/b.md", "both")
  expect(await b.sync.sync(id)).toEqual({ status: "synced", projectId: id })
  expect(server.paths(id)).toEqual(["a (my copy).md", "a.md", "n/b (my copy).md", "n/b.md"])
  expect(server.content(id, "n/b (my copy).md")).toBe("B")
  expect((await b.files(id).read("a.md")).content).toBe("A")
  expect((await b.files(id).read("n/b.md")).content).toBe("A")
})

test("a pull brings new, changed, moved and deleted files", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "a", "b.md": "b", "c.md": "c" })
  const store = a.files(id)
  await put(store, "a.md", "a2")
  await store.move("b.md", "d/b.md", (await store.read("b.md")).revision)
  await store.delete("c.md", (await store.read("c.md")).revision)
  await put(store, "e.md", "e")
  await a.sync.sync(id)

  await b.sync.sync(id)
  expect(await b.paths(id)).toEqual(["a.md", "d/b.md", "e.md"])
  expect((await b.files(id).read("a.md")).content).toBe("a2")
  expect((await b.files(id).read("d/b.md")).content).toBe("b")
  expect((await b.project(id))?.revision).toBe(server.projects.get(id)!.revision)
})

test("a skipped file holds the revision, so reverting it locally still converges", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "base" })
  const held = (await b.project(id))!.revision
  await put(a.files(id), "a.md", "from A")
  await a.sync.sync(id)

  await put(b.files(id), "a.md", "typing")
  await b.sync.refresh()
  expect((await b.files(id).read("a.md")).content).toBe("typing")
  expect((await b.project(id))?.revision).toBe(held)

  // Back to the old content: clean again, but on an old base. The held revision brings the update.
  await put(b.files(id), "a.md", "base")
  await b.sync.refresh()
  expect((await b.files(id).read("a.md")).content).toBe("from A")
  expect((await b.project(id))?.revision).toBe(server.projects.get(id)!.revision)
})

test("files from one D2 diagram sync together even when saved apart", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Diagrams")
  await put(a.files(id), "flow.d2", "a -> b")
  await put(a.files(id), "flow.excalidraw", "{}")
  await put(a.files(id), "notes.md", "x")
  await a.sync.sync(id)
  const saves = server.calls.filter((call) => call.method === "saveFiles").map((call) => (call.args[2] as unknown[]).length)
  expect(saves.sort()).toEqual([1, 2])
})

test("renaming a file and reusing its old path syncs, keeping the file's identity", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  await put(a.files(id), "a.md", "old")
  await a.sync.sync(id)
  const original = server.projects.get(id)!.files.get("a.md")!.id
  const store = a.files(id)
  await store.move("a.md", "b.md", (await store.read("a.md")).revision)
  await put(store, "a.md", "new")
  expect(await a.sync.sync(id)).toEqual({ status: "synced", projectId: id })
  expect(server.projects.get(id)!.files.get("b.md")!.id).toBe(original)
  expect(server.content(id, "a.md")).toBe("new")
})

test("a path taken on the server marks the file, and moving the file clears it", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "a" })
  await put(a.files(id), "notes/x.md", "x")
  await a.sync.sync(id)

  await put(b.files(id), "notes", "a file named notes")
  expect((await b.sync.sync(id)).status).toBe("synced")
  expect((await b.record(id, "notes"))?.conflict?.pathTaken).toBe(true)
  await expect(b.sync.resolve(id, "notes", "mine")).rejects.toThrow("taken")

  const store = b.files(id)
  await store.move("notes", "notes.md", (await store.read("notes")).revision)
  expect((await b.record(id, "notes.md"))?.conflict).toBeNull()
  await b.sync.sync(id)
  expect(server.paths(id)).toEqual(["a.md", "notes.md", "notes/x.md"])
})

test("an empty folder whose path is taken on the server is dropped", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "a" })
  await put(a.files(id), "docs", "a file")
  await a.sync.sync(id)
  await b.files(id).createDirectory("docs")
  await b.files(id).createDirectory("kept")
  expect((await b.sync.sync(id)).status).toBe("synced")
  expect([...server.projects.get(id)!.folders]).toEqual(["kept"])
  expect((await b.db.transaction(b.partition, "readonly", (tx) => tx.listFolders(id))).map((folder) => folder.path)).toEqual(["kept"])
  expect(await b.paths(id)).toEqual(["a.md", "docs"])
})

test("a project id someone else holds is replaced, keeping every file", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const local = await a.sync.createProject("Mine")
  await server.remote(OTHER).createProject(local.id, "Theirs")
  await put(a.files(local.id), "a.md", "mine")
  const events: unknown[] = []
  a.sync.subscribe((event) => events.push(event))

  const outcome = await a.sync.sync(local.id)
  expect(outcome.status).toBe("synced")
  expect(outcome.projectId).not.toBe(local.id)
  expect(events).toContainEqual({ type: "rekeyed", projectId: local.id, newId: outcome.projectId })
  expect(server.content(outcome.projectId, "a.md")).toBe("mine")
  expect(server.paths(local.id)).toEqual([])
  expect(await a.project(local.id)).toBeNull()
})

test("a retried create keeps a later rename to send", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("One")
  server.loseResponses = 1
  expect((await a.sync.sync(id)).status).toBe("offline")
  await a.sync.rename(id, "Two")
  expect((await a.sync.sync(id)).status).toBe("synced")
  expect(server.projects.get(id)!.title).toBe("Two")
  expect(await a.project(id)).toMatchObject({ title: "Two", pendingTitle: null, created: true })
})

test("losing access stops sync and keeps the batch for when access returns", async () => {
  const server = new FakeProjectServer()
  const owner = device(server, OWNER)
  const editor = device(server, OTHER)
  const project = await owner.sync.createProject("Shared")
  await put(owner.files(project.id), "a.md", "a")
  await owner.sync.sync(project.id)
  server.share(project.id, OTHER, "editor")
  await editor.sync.download((await editor.sync.refresh())[0])

  await put(editor.files(project.id), "a.md", "edited")
  server.projects.get(project.id)!.members.delete(OTHER)
  const stopped = await editor.sync.sync(project.id)
  expect(stopped).toMatchObject({ status: "stopped", reason: "access-lost" })
  const kept = (await editor.project(project.id))!.pending
  expect(kept).not.toBeNull()

  server.share(project.id, OTHER, "editor")
  await editor.sync.refresh()
  expect((await editor.project(project.id))?.syncError).toBeNull()
  expect((await editor.sync.sync(project.id)).status).toBe("synced")
  expect(server.calls.filter((call) => call.method === "saveFiles").at(-1)!.args[1]).toBe(kept!.mutationId)
  expect(server.content(project.id, "a.md")).toBe("edited")
})

test("an archived project stops sync until it is unarchived", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  await put(a.files(id), "a.md", "a")
  await a.sync.sync(id)
  await put(a.files(id), "a.md", "edited")
  server.projects.get(id)!.archivedAt = new Date().toISOString()
  expect(await a.sync.sync(id)).toMatchObject({ status: "stopped", reason: "archived" })
  expect(await a.project(id)).toMatchObject({ pending: null, syncError: "archived" })

  server.projects.get(id)!.archivedAt = null
  await a.sync.refresh()
  expect((await a.sync.sync(id)).status).toBe("synced")
  expect(server.content(id, "a.md")).toBe("edited")
})

test("a sync takes in the project's role and archived state, so a new role shows without a refresh", async () => {
  const server = new FakeProjectServer()
  const owner = device(server, OWNER)
  const other = device(server, OTHER)
  const project = await owner.sync.createProject("Shared")
  await put(owner.files(project.id), "a.md", "a")
  await owner.sync.sync(project.id)
  server.share(project.id, OTHER, "viewer")
  await other.sync.download((await other.sync.refresh())[0])
  expect(await other.project(project.id)).toMatchObject({ role: "viewer", archivedAt: null })

  server.share(project.id, OTHER, "editor")
  await server.remote(OWNER).archiveProject(project.id)
  expect((await other.sync.sync(project.id)).status).toBe("synced")
  expect(await other.project(project.id)).toMatchObject({ role: "editor", archivedAt: expect.any(String) })
})

test("two files swapping paths on the server are pulled", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "A", "b.md": "B" })
  const remote = server.remote(OWNER)
  const version = (path: string) => server.projects.get(id)!.files.get(path)!.version
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "move", path: "a.md", to: "tmp.md", base_version: version("a.md") }])
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "move", path: "b.md", to: "a.md", base_version: version("b.md") }])
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "move", path: "tmp.md", to: "b.md", base_version: version("tmp.md") }])

  await b.sync.refresh()
  expect((await b.files(id).read("a.md")).content).toBe("B")
  expect((await b.files(id).read("b.md")).content).toBe("A")
  expect((await b.project(id))?.revision).toBe(server.projects.get(id)!.revision)
})

test("a pulled file waits while a file with local changes holds its path", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "original" })
  const store = a.files(id)
  await store.move("a.md", "b.md", (await store.read("a.md")).revision)
  await put(store, "a.md", "new file")
  await a.sync.sync(id)

  await put(b.files(id), "a.md", "B's edit")
  await b.sync.refresh()
  expect(await b.paths(id)).toEqual(["a.md"])
  expect((await b.files(id).read("a.md")).content).toBe("B's edit")

  await b.sync.sync(id)
  expect((await b.record(id, "a.md"))?.conflict?.current?.content).toBe("new file")
  await b.sync.resolve(id, "a.md", "theirs")
  await b.sync.sync(id)
  expect(await b.paths(id)).toEqual(["a (my copy).md", "a.md", "b.md"])
  expect((await b.files(id).read("a (my copy).md")).content).toBe("B's edit")
  expect((await b.files(id).read("a.md")).content).toBe("new file")
  expect((await b.files(id).read("b.md")).content).toBe("original")
  expect((await b.project(id))?.revision).toBe(server.projects.get(id)!.revision)
})

test("an unsaved draft at a path the server fills stays on top", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "a" })
  await b.files(id).persistDrafts([{ path: "n.md", content: "draft", baseRevision: null }])
  await put(a.files(id), "n.md", "server")
  await a.sync.sync(id)
  await b.sync.refresh()
  const n = await b.files(id).read("n.md")
  expect([n.content, n.savedContent, n.draft]).toEqual(["draft", "server", true])
})

test("nothing is pulled while a save is in flight", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "a", "b.md": "b" })
  await put(b.files(id), "a.md", "B")
  server.loseResponses = 1
  expect((await b.sync.sync(id)).status).toBe("offline")
  await put(a.files(id), "b.md", "A")
  await a.sync.sync(id)

  await b.sync.refresh()
  expect((await b.files(id).read("b.md")).content).toBe("b")
  expect(await b.sync.sync(id)).toEqual({ status: "synced", projectId: id })
  expect((await b.files(id).read("b.md")).content).toBe("A")
  expect((await b.record(id, "a.md"))?.conflict).toBeNull()
  expect((await b.project(id))?.revision).toBe(server.projects.get(id)!.revision)
})

test("a pull while someone types keeps their draft on top of the new saved copy", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "a.md": "base" })
  const opened = await b.files(id).read("a.md")
  await b.files(id).persistDrafts([{ path: "a.md", content: "base, typing", baseRevision: opened.revision }])
  await put(a.files(id), "a.md", "from A")
  await a.sync.sync(id)
  await b.sync.refresh()
  const now = await b.files(id).read("a.md")
  expect([now.content, now.savedContent, now.draft]).toEqual(["base, typing", "from A", true])
  expect(now.revision).not.toBe(opened.revision)
  // Saving on the old revision is refused locally, so the editor can show both.
  await expect(b.files(id).write("a.md", "base, typing", opened.revision)).rejects.toThrow("changed on this device")
})

test("moving a D2 diagram moves its three files in one save", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Diagrams")
  const store = a.files(id)
  const written = await store.writeBatch([
    { path: "flow.d2", content: "a -> b", expectedRevision: null },
    { path: "flow.excalidraw", content: "{}", expectedRevision: null },
    { path: "flow.d2.json", content: "{}", expectedRevision: null },
  ])
  await a.sync.sync(id)
  const revision = server.projects.get(id)!.revision
  await store.save(
    written.map((file) => ({ kind: "move" as const, from: file.path, to: `d/${file.path}`, expectedRevision: file.revision })),
  )
  await a.sync.sync(id)
  expect(server.paths(id)).toEqual(["d/flow.d2", "d/flow.d2.json", "d/flow.excalidraw"])
  expect(server.projects.get(id)!.revision).toBe(revision + 1)
})

test("a folder move sends its files and explicit folders in one save", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  const store = a.files(id)
  await store.createDirectories(["docs", "docs/empty"])
  const written = [await put(store, "docs/a.md", "a"), await put(store, "docs/b.md", "b")]
  await a.sync.sync(id)
  expect([...server.projects.get(id)!.folders].sort()).toEqual(["docs", "docs/empty"])

  const saves = server.saves()
  await store.save([
    ...written.map((file) => ({ kind: "move" as const, from: file.path, to: file.path.replace("docs/", "notes/"), expectedRevision: file.revision })),
    { kind: "mkdir", path: "notes" },
    { kind: "mkdir", path: "notes/empty" },
    { kind: "rmdir", path: "docs/empty" },
    { kind: "rmdir", path: "docs" },
  ])
  expect((await a.sync.sync(id)).status).toBe("synced")
  expect(server.saves()).toBe(saves + 1)
  expect(server.paths(id)).toEqual(["notes/a.md", "notes/b.md"])
  expect([...server.projects.get(id)!.folders].sort()).toEqual(["notes", "notes/empty"])
  const folders = await a.db.transaction(a.partition, "readonly", (tx) => tx.listFolders(id))
  expect(folders.map((folder) => [folder.path, folder.base, folder.local, folder.batch])).toEqual([
    ["notes", true, true, null],
    ["notes/empty", true, true, null],
  ])
})

test("folders saved with files wait while those files are in conflict", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const id = await shared(server, a, b, { "docs/a.md": "a" })
  await a.files(id).createDirectory("docs")
  await a.sync.sync(id)
  await put(b.files(id), "docs/a.md", "changed elsewhere")
  await b.sync.sync(id)

  const note = await a.files(id).read("docs/a.md")
  await a.files(id).save([
    { kind: "move", from: "docs/a.md", to: "notes/a.md", expectedRevision: note.revision },
    { kind: "mkdir", path: "notes" },
    { kind: "rmdir", path: "docs" },
  ])
  await a.sync.sync(id)
  expect((await a.record(id, "notes/a.md"))?.conflict).not.toBeNull()
  // Neither half of the folder move reached the server.
  expect(server.paths(id)).toEqual(["docs/a.md"])
  expect([...server.projects.get(id)!.folders]).toEqual(["docs"])
})

for (const role of ["viewer", "commenter"] as const) {
  test(`restoring access as ${role} resumes a clean copy without granting edits`, async () => {
    const server = new FakeProjectServer()
    const owner = device(server, OWNER)
    const member = device(server, OTHER)
    const { id } = await owner.sync.createProject("Shared")
    await put(owner.files(id), "survey.md", "First visit")
    await owner.sync.sync(id)
    server.share(id, OTHER, "editor")
    await member.sync.download((await member.sync.refresh())[0])
    server.projects.get(id)!.members.delete(OTHER)
    await member.sync.refresh()
    expect(await member.project(id)).toMatchObject({ syncError: "access-lost" })

    server.share(id, OTHER, role)
    await member.sync.refresh()
    expect(await member.project(id)).toMatchObject({ role, syncError: null })
    await put(owner.files(id), "survey.md", "Second visit")
    await owner.sync.sync(id)
    expect((await member.sync.sync(id)).status).toBe("synced")
    expect((await member.files(id).read("survey.md")).content).toBe("Second visit")
    await expect(put(member.files(id), "hidden.md", "No edit")).rejects.toThrow()
    expect(server.paths(id)).toEqual(["survey.md"])
  })
}

test("losing access keeps the local work readable", async () => {
  const server = new FakeProjectServer()
  const owner = device(server, OWNER)
  const editor = device(server, OTHER)
  const project = await owner.sync.createProject("Shared")
  await owner.sync.sync(project.id)
  server.share(project.id, OTHER, "editor")
  await editor.sync.download((await editor.sync.refresh())[0])
  await put(editor.files(project.id), "mine.md", "local work")
  server.projects.get(project.id)!.members.delete(OTHER)
  await editor.sync.refresh()
  expect(await editor.project(project.id)).toMatchObject({ syncError: "access-lost" })
  expect((await editor.files(project.id).read("mine.md")).content).toBe("local work")

  server.share(project.id, OTHER, "viewer")
  await editor.sync.refresh()
  expect(await editor.project(project.id)).toMatchObject({ role: "viewer", syncError: "access-lost" })
  expect((await editor.sync.sync(project.id)).status).toBe("stopped")
  expect(server.paths(project.id)).toEqual([])
  expect((await editor.files(project.id).read("mine.md")).content).toBe("local work")

  server.share(project.id, OTHER, "editor")
  await editor.sync.refresh()
  expect((await editor.sync.sync(project.id)).status).toBe("synced")
  expect(server.content(project.id, "mine.md")).toBe("local work")
})

test("a sync that no longer finds the project listed stops it, as a refresh does", async () => {
  const server = new FakeProjectServer()
  const owner = device(server, OWNER)
  const viewer = device(server, OTHER)
  const project = await owner.sync.createProject("Shared")
  await owner.sync.sync(project.id)
  server.share(project.id, OTHER, "viewer")
  await viewer.sync.download((await viewer.sync.refresh())[0])

  await server.remote(OWNER).shareProject(project.id, OTHER, null)
  expect(await viewer.sync.sync(project.id)).toMatchObject({ status: "stopped", reason: "access-lost" })
  expect(await viewer.project(project.id)).toMatchObject({ syncError: "access-lost" })
})

test("a project the server creates while a refresh waits for its list is not taken for one the person lost access to", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const remote = server.remote(OWNER)
  // The first list is read as the server has it when asked for, and arrives later.
  let asked = () => {}
  let arrive = () => {}
  const askedFor = new Promise<void>((resolve) => (asked = resolve))
  const arrived = new Promise<void>((resolve) => (arrive = resolve))
  let lists = 0
  const slow: ProjectRemote = {
    ...remote,
    listProjects: async () => {
      const listed = await remote.listProjects()
      if (lists++ === 0) {
        asked()
        await arrived
      }
      return listed
    },
  }
  const sync = new ProjectSync(a.db, slow, a.partition)
  const { id } = await sync.createProject("Local project")
  await put(a.files(id), "ideas.mdx", "Written before signing up.")

  const refreshing = sync.refresh()
  await askedFor
  expect((await sync.sync(id)).status).toBe("synced")
  arrive()
  await refreshing
  expect(await a.project(id)).toMatchObject({ created: true, syncError: null })
  await put(a.files(id), "ideas.mdx", "And after.")
  expect((await sync.sync(id)).status).toBe("synced")
  expect(server.content(id, "ideas.mdx")).toBe("And after.")
})

test("a refresh does not fail on a project that leaves this device while the list is on its way", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  await put(a.files(id), "a.md", "a")
  await a.sync.sync(id)
  const remote = server.remote(OWNER)
  let asked = () => {}
  let arrive = () => {}
  const askedFor = new Promise<void>((resolve) => (asked = resolve))
  const arrived = new Promise<void>((resolve) => (arrive = resolve))
  const slow: ProjectRemote = {
    ...remote,
    listProjects: async () => {
      const listed = await remote.listProjects()
      asked()
      await arrived
      return listed
    },
  }
  const sync = new ProjectSync(a.db, slow, a.partition)

  const refreshing = sync.refresh()
  await askedFor
  await sync.forget(id)
  arrive()
  expect((await refreshing).map((entry) => entry.id)).toEqual([id])
  expect(await a.project(id)).toBeNull()
})

test("an interrupted download finishes on the next refresh", async () => {
  const server = new FakeProjectServer()
  const [a, b] = [device(server), device(server)]
  const { id } = await a.sync.createProject("Notes")
  await put(a.files(id), "a.md", "a")
  await put(a.files(id), "b.md", "b")
  await a.sync.sync(id)
  const entry = (await b.sync.refresh())[0]
  server.offline = true
  await expect(b.sync.download(entry)).rejects.toThrow()
  server.offline = false
  expect(await b.paths(id)).toEqual([])
  await b.sync.refresh()
  expect(await b.paths(id)).toEqual(["a.md", "b.md"])
})

test("a per-account limit keeps the batch and its mutation id, and says when to try again", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  await put(a.files(id), "a.md", "one")
  await a.sync.sync(id)

  await put(a.files(id), "a.md", "two")
  const message = "You have reached the limit of 300 saves a minute. Try again in 42 seconds."
  server.limited = message
  expect(await a.sync.sync(id)).toEqual({ status: "incomplete", projectId: id, message })
  const kept = (await a.project(id))!
  expect(kept.syncError).toBeNull()
  expect(kept.pending).not.toBeNull()

  server.limited = null
  expect(await a.sync.sync(id)).toEqual({ status: "synced", projectId: id })
  expect(server.calls.filter((call) => call.method === "saveFiles").at(-1)!.args[1]).toBe(kept.pending!.mutationId)
  expect(server.content(id, "a.md")).toBe("two")
})

test("a project refused by a per-account limit stays on the device and is created on a later sync", async () => {
  const server = new FakeProjectServer()
  const a = device(server)
  const { id } = await a.sync.createProject("Notes")
  const message = "You have reached the limit of 100 new projects a day. Try again in 5 hours."
  server.limited = message
  expect(await a.sync.sync(id)).toEqual({ status: "incomplete", projectId: id, message })
  expect(await a.project(id)).toMatchObject({ created: false, syncError: null })

  server.limited = null
  expect(await a.sync.sync(id)).toEqual({ status: "synced", projectId: id })
  expect(server.projects.has(id)).toBe(true)
})

for (const choice of ["mine", "theirs", "both"] as const) {
  test(`resolving with ${choice} retains the alternative and latest unsaved draft`, async () => {
    const server = new FakeProjectServer(), a = device(server), b = device(server)
    const id = await shared(server, a, b, { "note.md": "base" })
    await put(a.files(id), "note.md", "remote saved")
    await a.sync.sync(id)
    await put(b.files(id), "note.md", "local saved")
    await b.sync.sync(id)
    await b.files(id).persistDrafts([{ path: "note.md", content: "local unsaved", baseRevision: (await b.files(id).read("note.md")).revision }])
    await b.files(id).flushDrafts()
    const result = await b.sync.resolve(id, "note.md", choice)
    expect(result.retainedPaths).toEqual([choice === "mine" ? "note (other copy).md" : "note (my copy).md"])
    const copy = await b.files(id).read(result.retainedPaths[0])
    expect(copy.content).toBe(choice === "mine" ? "remote saved" : "local unsaved")
    expect(copy.savedContent).toBe(choice === "mine" ? "remote saved" : "local saved")
    await b.sync.sync(id)
    expect(server.content(id, "note.md")).toBe(choice === "mine" ? "local saved" : "remote saved")
    expect(server.content(id, result.retainedPaths[0])).toBe(copy.savedContent!)
    expect((await b.files(id).read(choice === "mine" ? "note.md" : result.retainedPaths[0])).content).toBe("local unsaved")
  })
}

test("conflict retention keeps diagram companions together and avoids occupied sibling names", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, { "flow.d2": "base", "flow.excalidraw": "scene base", "flow.d2.json": "layout base" })
  await put(a.files(id), "flow.d2", "server source")
  await a.sync.sync(id)
  await put(b.files(id), "flow.d2", "local source")
  await put(b.files(id), "flow.excalidraw", "local scene")
  await put(b.files(id), "flow (my copy).excalidraw", "unrelated drawing")
  await b.files(id).createDirectories(["flow (my copy 2).d2"])
  await b.sync.sync(id)
  const result = await b.sync.resolve(id, "flow.d2", "theirs")
  expect(result.retainedPaths).toEqual(["flow (my copy 3).d2", "flow (my copy 3).excalidraw", "flow (my copy 3).d2.json"])
  expect((await b.files(id).read(result.retainedPaths[1])).content).toBe("local scene")
  expect((await b.files(id).read("flow (my copy).excalidraw")).content).toBe("unrelated drawing")
})

test("a failed recovery copy rolls back resolution and retry retains both originals", async () => {
  const inner = new MemoryProjectDatabase()
  let fail = false
  const db: ProjectDatabase = { listProjects: p => inner.listProjects(p), transaction: (p, mode, work) => inner.transaction(p, mode, tx => work({ ...tx,
    putFile: async file => { if (fail && file.path.includes("copy")) throw new DOMException("Storage full", "QuotaExceededError"); await tx.putFile(file) },
  })) }
  const server = new FakeProjectServer(), a = device(server), b = device(server, OWNER, db)
  const id = await shared(server, a, b, { "note.md": "base" })
  await put(a.files(id), "note.md", "remote")
  await a.sync.sync(id)
  await put(b.files(id), "note.md", "local")
  await b.sync.sync(id)
  fail = true
  await expect(b.sync.resolve(id, "note.md", "theirs")).rejects.toThrow("Storage full")
  expect(await b.files(id).conflictCopies("note.md")).toEqual({ mine: "local", theirs: "remote" })
  fail = false
  const receipt = await b.sync.resolve(id, "note.md", "theirs")
  expect(receipt.retainedPaths).toEqual(["note (my copy).md"])
  expect((await b.files(id).read("note (my copy).md")).content).toBe("local")
})

const DIAGRAM = ["flow.d2", "flow.excalidraw", "flow.d2.json"]

/** Save all three of a diagram's files, as the workbench does. */
async function saveDiagram(files: ReturnType<ReturnType<typeof device>["files"]>, by: string) {
  await files.writeBatch(await Promise.all(DIAGRAM.map(async (path) => ({ path, content: `${path} by ${by}`, expectedRevision: (await files.read(path)).revision }))))
}

for (const choice of ["mine", "theirs", "both"] as const) {
  test(`a diagram saved on two devices is one choice: ${choice} settles its three files and keeps one copy`, async () => {
    const server = new FakeProjectServer(), a = device(server), b = device(server)
    const id = await shared(server, a, b, Object.fromEntries(DIAGRAM.map((path) => [path, "base"])))
    await saveDiagram(a.files(id), "A")
    await a.sync.sync(id)
    await saveDiagram(b.files(id), "B")
    await b.sync.sync(id)
    for (const path of DIAGRAM) expect((await b.record(id, path))?.conflict?.current?.content).toBe(`${path} by A`)

    const { retainedPaths } = await b.sync.resolve(id, "flow.d2", choice)
    const label = choice === "mine" ? "other copy" : "my copy"
    expect(retainedPaths).toEqual([`flow (${label}).d2`, `flow (${label}).excalidraw`, `flow (${label}).d2.json`])
    expect(await b.sync.sync(id)).toEqual({ status: "synced", projectId: id })
    const [kept, copied] = choice === "mine" ? ["B", "A"] : ["A", "B"]
    for (const [index, path] of DIAGRAM.entries()) {
      expect((await b.record(id, path))?.conflict).toBeNull()
      expect(server.content(id, path)).toBe(`${path} by ${kept}`)
      expect(server.content(id, retainedPaths[index])).toBe(`${path} by ${copied}`)
    }
    expect(server.paths(id)).toEqual([...DIAGRAM, ...retainedPaths].sort())
  })
}

for (const choice of ["mine", "theirs", "both"] as const) {
  test(`a diagram whose layout alone changed on two devices is settled from its source: ${choice}`, async () => {
    const server = new FakeProjectServer(), a = device(server), b = device(server)
    const id = await shared(server, a, b, Object.fromEntries(DIAGRAM.map((path) => [path, "base"])))
    const moveShapes = async (files: Parameters<typeof saveDiagram>[0], by: string) => {
      await files.writeBatch(await Promise.all(DIAGRAM.slice(1).map(async (path) => ({ path, content: `${path} by ${by}`, expectedRevision: (await files.read(path)).revision }))))
    }
    await moveShapes(a.files(id), "A")
    await a.sync.sync(id)
    await moveShapes(b.files(id), "B")
    await b.sync.sync(id)
    // The workbench shows only the source, which nobody changed: its hidden files hold the conflict.
    expect((await b.record(id, "flow.d2"))?.conflict).toBeNull()
    expect(await b.files(id).conflictCopies("flow.d2")).toBeNull()
    expect(await b.files(id).conflictCopies("flow.excalidraw")).toEqual({ mine: "flow.excalidraw by B", theirs: "flow.excalidraw by A" })

    const { retainedPaths } = await b.sync.resolve(id, "flow.d2", choice)
    const label = choice === "mine" ? "other copy" : "my copy"
    expect(retainedPaths).toEqual([`flow (${label}).d2`, `flow (${label}).excalidraw`, `flow (${label}).d2.json`])
    expect(await b.sync.sync(id)).toEqual({ status: "synced", projectId: id })
    const [kept, copied] = choice === "mine" ? ["B", "A"] : ["A", "B"]
    expect(server.content(id, "flow.d2")).toBe("base")
    expect(server.content(id, retainedPaths[0])).toBe("base")
    for (const [index, path] of DIAGRAM.entries()) {
      expect((await b.record(id, path))?.conflict).toBeNull()
      if (index === 0) continue
      expect(server.content(id, path)).toBe(`${path} by ${kept}`)
      expect(server.content(id, retainedPaths[index])).toBe(`${path} by ${copied}`)
    }
  })
}

test("comparing a diagram in conflict shows each file that differs, also one changed on one side only", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, Object.fromEntries(DIAGRAM.map((path) => [path, "base"])))
  await put(a.files(id), "flow.d2.json", "A's layout")
  await a.sync.sync(id)
  await put(b.files(id), "flow.excalidraw", "B's scene")
  await put(b.files(id), "flow.d2.json", "B's layout")
  expect(await b.files(id).conflictCopies("flow.excalidraw")).toBeNull()
  await b.sync.sync(id)
  expect(await b.files(id).conflictCopies("flow.d2")).toBeNull()
  expect(await b.files(id).conflictCopies("flow.excalidraw")).toEqual({ mine: "B's scene", theirs: "base" })
})

test("taking the server's diagram takes back a layout changed only on this device", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, { "flow.d2": "base", "flow.excalidraw": "base scene" })
  await put(a.files(id), "flow.d2", "A's source")
  await a.sync.sync(id)
  await put(b.files(id), "flow.d2", "B's source")
  await put(b.files(id), "flow.excalidraw", "B's scene")
  await put(b.files(id), "flow.d2.json", "B's layout")
  await b.sync.sync(id)
  const { retainedPaths } = await b.sync.resolve(id, "flow.d2", "theirs")
  expect(retainedPaths).toEqual(["flow (my copy).d2", "flow (my copy).excalidraw", "flow (my copy).d2.json"])
  await b.sync.sync(id)
  expect(server.content(id, "flow.d2")).toBe("A's source")
  expect(server.content(id, "flow.excalidraw")).toBe("base scene")
  expect(server.paths(id)).toEqual(["flow (my copy).d2", "flow (my copy).d2.json", "flow (my copy).excalidraw", "flow.d2", "flow.excalidraw"])
  expect(server.content(id, "flow (my copy).excalidraw")).toBe("B's scene")
})

test("no copy is made when both versions are the same, or the other one was deleted", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, { "same.md": "base", "gone.md": "base" })
  await put(a.files(id), "same.md", "agreed")
  await a.files(id).delete("gone.md", (await a.files(id).read("gone.md")).revision!)
  await a.sync.sync(id)
  await put(b.files(id), "same.md", "agreed")
  await put(b.files(id), "gone.md", "B kept it")
  await b.sync.sync(id)
  expect(await b.sync.resolve(id, "same.md", "both")).toEqual({ retainedPaths: [] })
  expect(await b.sync.resolve(id, "gone.md", "mine")).toEqual({ retainedPaths: [] })
  await b.sync.sync(id)
  expect(server.paths(id)).toEqual(["gone.md", "same.md"])
  expect(server.content(id, "gone.md")).toBe("B kept it")
})

test("a file deleted on two devices is gone, with nothing left to choose", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, { "a.md": "base", "b.md": "other" })
  await a.files(id).delete("a.md", (await a.files(id).read("a.md")).revision!)
  await a.sync.sync(id)
  await b.files(id).delete("a.md", (await b.files(id).read("a.md")).revision!)
  await b.sync.sync(id)
  expect(await b.record(id, "a.md")).toBeNull()
  expect(await b.sync.sync(id)).toEqual({ status: "synced", projectId: id })
  expect((await b.project(id))?.revision).toBe(server.projects.get(id)!.revision)
})

test("a file deleted here comes back when another device edited it", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, { "docs/a.md": "base", "docs/b.md": "other" })
  await put(a.files(id), "docs/a.md", "edited")
  await a.sync.sync(id)
  await b.files(id).save(await Promise.all(["docs/a.md", "docs/b.md"].map(async (path) => ({ kind: "delete" as const, path, expectedRevision: (await b.files(id).read(path)).revision! }))))
  await b.sync.sync(id)
  await b.sync.sync(id)
  expect((await b.files(id).read("docs/a.md")).content).toBe("edited")
  expect((await b.record(id, "docs/a.md"))?.conflict).toBeNull()
  // The rest of the same delete goes through.
  expect(server.paths(id)).toEqual(["docs/a.md"])
  expect((await b.files(id).listEntries()).files.map((file) => file.path)).toEqual(["docs/a.md"])
})

test("a diagram deleted here comes back whole when its shapes were moved on another device", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, Object.fromEntries(DIAGRAM.map((path) => [path, "base"])))
  await a.files(id).writeBatch(await Promise.all(DIAGRAM.slice(1).map(async (path) => ({ path, content: "moved", expectedRevision: (await a.files(id).read(path)).revision }))))
  await a.sync.sync(id)
  await b.files(id).save(await Promise.all(DIAGRAM.map(async (path) => ({ kind: "delete" as const, path, expectedRevision: (await b.files(id).read(path)).revision! }))))
  await b.sync.sync(id)
  await b.sync.sync(id)
  expect(server.paths(id)).toEqual([...DIAGRAM].sort())
  expect(await Promise.all(DIAGRAM.map(async (path) => (await b.files(id).read(path)).content))).toEqual(["base", "moved", "moved"])
  for (const path of DIAGRAM) expect((await b.record(id, path))?.conflict).toBeNull()
})

test("a deletion an earlier version left in conflict settles at the next sync, with what the server has by then", async () => {
  const server = new FakeProjectServer(), a = device(server), b = device(server)
  const id = await shared(server, a, b, { "a.md": "base", "b.md": "base" })
  await b.files(id).save(await Promise.all(["a.md", "b.md"].map(async (path) => ({ kind: "delete" as const, path, expectedRevision: (await b.files(id).read(path)).revision! }))))
  await put(a.files(id), "a.md", "edited")
  await a.files(id).delete("b.md", (await a.files(id).read("b.md")).revision!)
  await a.sync.sync(id)
  await b.db.transaction(b.partition, "readwrite", async (tx) => {
    for (const file of await tx.listFiles(id)) {
      const current = file.base!.path === "a.md" ? { id: file.base!.id, version: file.base!.version + 1, content: "edited" } : null
      await tx.putFile({ ...file, conflict: { current, pathTaken: false } })
    }
  })
  await put(a.files(id), "a.md", "edited again")
  await a.sync.sync(id)

  expect(await b.sync.sync(id)).toEqual({ status: "synced", projectId: id })
  expect(await b.paths(id)).toEqual(["a.md"])
  expect((await b.files(id).read("a.md")).content).toBe("edited again")
  expect((await b.record(id, "a.md"))?.conflict).toBeNull()
  expect(await b.record(id, "b.md")).toBeNull()
  expect(server.content(id, "a.md")).toBe("edited again")
})
