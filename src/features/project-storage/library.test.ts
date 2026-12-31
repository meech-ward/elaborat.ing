import { expect, test } from "bun:test"
import { MemoryProjectDatabase } from "./database"
import { ProjectLibrary, offlineRemote } from "./library"
import { RemoteError } from "./remote"
import { partitionKey } from "./model"
import { FakeProjectServer, OTHER, OWNER, put } from "./testing"
import { ProjectFileStore } from "./fileStore"
import { unsentKey } from "../suggestions/unsentHere"
import { MissingFileError, projectWorkspace, type WorkspaceChange } from "../workbench/workspaceStore"

const partition = partitionKey("https://example.supabase.co", OWNER)

function library(server: FakeProjectServer, db = new MemoryProjectDatabase()) {
  return { db, library: new ProjectLibrary(db, server.remote(OWNER), partition) }
}

test("the offline sheet measures local UTF-8 content and drafts without a network request", async () => {
  const { db, library: here } = library(new FakeProjectServer())
  const id = await here.create("On device")
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "Note.md", "Hello 🦊")
  const saved = await store.read("Note.md")
  await store.persistDrafts([{ path: saved.path, content: "new", baseRevision: saved.revision }])
  expect(await here.offlineContents(id)).toEqual({ bytes: 13, drafts: 1, images: 0 })
})

test("the list shows projects on this device and on the server, with their state", async () => {
  const server = new FakeProjectServer()
  const elsewhere = library(server)
  const shared = await elsewhere.library.create("On the server")
  await elsewhere.library.syncProject(shared)

  const { db, library: here } = library(server)
  const local = await here.create("Only here")
  await here.refresh()
  expect(here.getState().entries.map(({ title, status }) => ({ title, status }))).toEqual([
    { title: "On the server", status: "not-downloaded" },
    { title: "Only here", status: "unsynced" },
  ])

  expect(await here.open(shared)).toBe(true)
  await here.syncProject(local)
  expect(here.getState().entries.map(({ title, status }) => ({ title, status }))).toEqual([
    { title: "On the server", status: "synced" },
    { title: "Only here", status: "synced" },
  ])

  await put(new ProjectFileStore(db, partition, local), "a.md", "edited here")
  await here.load()
  expect(here.getState().entries.find((entry) => entry.id === local)?.status).toBe("unsynced")
})

test("opening a project neither side has says so", async () => {
  const { library: here } = library(new FakeProjectServer())
  expect(await here.open(crypto.randomUUID())).toBe(false)
})

test("missing optional diagram companions in a complete project do not publish file changes", async () => {
  const { db, library: here } = library(new FakeProjectServer())
  const id = await here.create("Diagram")
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "flow.d2", "a -> b")
  await here.syncProject(id)
  const client = projectWorkspace(store, {
    afterSave: () => {}, subscribeSync: listener => here.subscribeFiles(id, listener),
    beforeRead: (path, signal) => here.requestFile(id, path, signal),
  })
  const changes: WorkspaceChange[] = []
  const stop = client.subscribe(change => changes.push(change))
  await here.load()
  changes.length = 0
  const state = here.getState()
  for (let pass = 0; pass < 3; pass++) {
    for (const path of ["flow.excalidraw", "flow.d2.json"])
      await expect(client.read(path)).rejects.toBeInstanceOf(MissingFileError)
  }
  expect(changes).toEqual([])
  expect(here.getState()).toBe(state)
  stop()
})

test("workspace file subscriptions ignore catalog and sync status but publish saved copies", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Notes")
  const other = await here.create("Elsewhere")
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "a.md", "original")
  await here.syncProject(id)
  await here.syncProject(other)
  const changes: WorkspaceChange[] = []
  const client = projectWorkspace(store, {
    afterSave: () => {}, subscribeSync: listener => here.subscribeFiles(id, listener),
  })
  const stop = client.subscribe(change => changes.push(change))

  await here.load()
  changes.length = 0
  await here.refresh()
  await here.syncProject(id)
  await put(new ProjectFileStore(db, partition, other), "b.md", "elsewhere")
  await here.syncProject(other)
  expect(changes).toEqual([])

  const original = await client.read("a.md")
  await client.write("a.md", { content: "saved here", expectedRevision: original.revision })
  expect(changes).toEqual(["files"])
  await here.syncProject(id)
  // The acknowledgment changes the server identity/version and unsynced marker once.
  expect(changes).toEqual(["files", "files"])

  changes.length = 0
  const saved = server.projects.get(id)!.files.get("a.md")!
  await server.remote(OWNER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "saved elsewhere", base_version: saved.version }])
  await here.syncProject(id)
  expect(changes).toEqual(["files"])
  expect((await client.read("a.md")).content).toBe("saved elsewhere")
  stop()
})

test("a review revision reaches the workspace once even when the file is unchanged", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Shared notes")
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "draft.md", "Before")
  await here.syncProject(id)
  const changes: WorkspaceChange[] = []
  const client = projectWorkspace(store, {
    afterSave: () => {}, subscribeSync: listener => here.subscribeFiles(id, listener),
  })
  const stop = client.subscribe(change => changes.push(change))
  await here.load()
  changes.length = 0
  server.projects.get(id)!.revision++
  await here.syncProject(id)
  await here.syncProject(id)
  expect(changes).toEqual(["files"])
  expect((await client.read("draft.md")).content).toBe("Before")
  stop()
})

test("a second tab's already-synced files and folders are discovered without another remote pull", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const elsewhere = new ProjectLibrary(db, server.remote(OWNER), partition)
  const id = await here.create("Shared on this device")
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "a.md", "original")
  await here.syncProject(id)
  let changes = 0
  const stop = here.subscribeFiles(id, () => { changes++ })
  await here.load()
  changes = 0

  await put(new ProjectFileStore(db, partition, id), "a.md", "saved in the other tab")
  await elsewhere.syncProject(id)
  const pulls = server.calls.filter(call => call.method === "changedFiles").length
  await here.refresh()
  expect(server.calls.filter(call => call.method === "changedFiles").length).toBe(pulls)
  expect(changes).toBe(1)

  await new ProjectFileStore(db, partition, id).createDirectory("empty")
  await elsewhere.syncProject(id)
  await here.refresh()
  expect(changes).toBe(2)
  await here.refresh()
  expect(changes).toBe(2)
  await elsewhere.sync.forget(id)
  await here.load()
  expect(changes).toBe(3)
  await here.load()
  expect(changes).toBe(3)
  stop()
})

test("an open project hears that a file in conflict was renamed on another device", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Renamed there")
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "a.md", "original")
  await here.syncProject(id)
  await put(store, "a.md", "changed here")
  await server.remote(OWNER).saveFiles(id, crypto.randomUUID(), [{ op: "move", path: "a.md", to: "plans.md", base_version: server.projects.get(id)!.files.get("a.md")!.version }])
  let listed: Promise<unknown> = Promise.resolve()
  const stop = here.subscribeFiles(id, () => { listed = store.listEntries().then(({ files }) => files.map((file) => [file.conflictWith, file.movedTo])) })
  await here.syncProject(id)
  expect(await listed).toEqual([["moved", "plans.md"]])
  stop()
})

test("the first update to a prepared empty project stays a background preparation", async () => {
  const server = new FakeProjectServer()
  const remote = server.remote(OWNER)
  const held = Promise.withResolvers<void>()
  const reached = Promise.withResolvers<void>()
  let hold = false
  let reads = 0
  const here = new ProjectLibrary(new MemoryProjectDatabase(), {
    ...remote,
    listProjects: async () => {
      if (hold && ++reads === 2) { reached.resolve(); await held.promise }
      return remote.listProjects()
    },
  }, partition)
  const id = await here.create("Empty")
  await here.syncProject(id)
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "first.md", content: "First update" }])
  hold = true
  const syncing = here.syncProject(id)
  await reached.promise
  await here.load()
  expect(here.getState().entries[0].preparation).toMatchObject({ initial: false, metadata: true })
  held.resolve()
  await syncing
})

test("a workspace observes draft and conflict markers without treating draft keystrokes as saved files", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Notes")
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "a.md", "original")
  await here.syncProject(id)
  let changes = 0
  const stop = here.subscribeFiles(id, () => { changes++ })
  await here.load()
  changes = 0
  const base = await store.read("a.md")
  await store.persistDrafts([{ path: "a.md", content: "draft", baseRevision: base.revision }])
  await store.flushDrafts()
  await here.load()
  expect(changes).toBe(1)
  await store.persistDrafts([{ path: "a.md", content: "longer draft", baseRevision: base.revision }])
  await store.flushDrafts()
  await here.load()
  expect(changes).toBe(1)
  await store.discardDraft("a.md")
  await here.load()
  expect(changes).toBe(2)

  const version = server.projects.get(id)!.files.get("a.md")!.version
  await server.remote(OWNER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "remote", base_version: version }])
  await put(store, "a.md", "local")
  await here.load()
  const beforeConflict = changes
  await here.syncProject(id)
  expect(changes).toBeGreaterThan(beforeConflict)
  expect((await store.listEntries()).files[0].conflict).toBe(true)
  const beforeResolve = changes
  await here.sync.resolve(id, "a.md", "theirs")
  await here.load()
  expect(changes).toBe(beforeResolve + 1)
  expect((await store.read("a.md")).content).toBe("remote")
  stop()
})

test("without a connection, projects on this device still open, and new ones wait to sync", async () => {
  const server = new FakeProjectServer()
  const db = new MemoryProjectDatabase()
  const online = new ProjectLibrary(db, server.remote(OWNER), partition)
  const id = await online.create("Notes")
  await online.syncProject(id)

  const offline = new ProjectLibrary(db, offlineRemote, partition)
  await offline.refresh()
  expect(offline.getState().offline).toBe(true)
  expect(await offline.open(id)).toBe(true)
  const created = await offline.create("Written offline")
  expect((await offline.syncProject(created)).status).toBe("offline")
  expect(offline.getState().entries.find((entry) => entry.id === created)?.status).toBe("unsynced")
})

test("a project whose sync stopped says why", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Notes")
  await here.syncProject(id)
  await put(new ProjectFileStore(db, partition, id), "a.md", "x")
  server.projects.get(id)!.archivedAt = new Date().toISOString()
  await here.syncProject(id)
  expect(here.getState().entries[0]).toMatchObject({ status: "stopped", stopped: "archived" })
})

test("projects with changes waiting are sent once the connection returns", async () => {
  const server = new FakeProjectServer()
  const { library: here } = library(server)
  server.offline = true
  const first = await here.create("First")
  const second = await here.create("Second")
  await here.refresh()
  expect(here.getState().offline).toBe(true)
  server.offline = false
  await here.refresh()
  await here.syncWaiting()
  expect([...server.projects.keys()].sort()).toEqual([first, second].sort())
  expect(here.getState().entries.every((entry) => entry.status === "synced")).toBe(true)
})

/** A project OTHER owns, with one file. */
async function othersProject(server: FakeProjectServer, title: string) {
  const owner = server.remote(OTHER)
  const id = crypto.randomUUID()
  await owner.createProject(id, title)
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "notes/a.md", content: "a" }])
  return id
}

test("an accepted invitation joins the list and downloads the project", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.invite(id, OWNER, "editor")
  const { db, library: here } = library(server)
  await here.refresh()
  await here.refreshInvitations()
  expect(here.getState().entries).toEqual([])
  expect(here.getState().invitations).toEqual([{ projectId: id, title: "Their notes", role: "editor" }])

  await here.accept(id)
  expect(here.getState().invitations).toEqual([])
  expect(here.getState().entries.map(({ id, title, role, status }) => ({ id, title, role, status }))).toEqual([
    { id, title: "Their notes", role: "editor", status: "synced" },
  ])
  expect((await new ProjectFileStore(db, partition, id).read("notes/a.md")).content).toBe("a")
})

test("leaving a shared project removes it from the server's list and from this device", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "editor")
  const { db, library: here } = library(server)
  await here.refresh()
  await here.open(id)

  await here.leave(id)
  expect(here.getState().entries).toEqual([])
  expect(await db.listProjects(partition)).toEqual([])
  expect(await db.transaction(partition, "readonly", (tx) => tx.listFiles(id))).toEqual([])
  await here.refresh()
  expect(here.getState().entries).toEqual([])
})

/** The account's remote, whose lists can be held back after the server has answered. */
function heldLists(server: FakeProjectServer) {
  const mine = server.remote(OWNER)
  const lists = { slow: false, answers: [] as Array<() => void> }
  const hold = async <T,>(listed: T): Promise<T> => {
    if (lists.slow) await new Promise<void>((resolve) => lists.answers.push(resolve))
    return listed
  }
  const remote: typeof mine = {
    ...mine,
    listProjects: async (signal) => hold(await mine.listProjects(signal)),
    listInvitations: async () => hold(await mine.listInvitations()),
  }
  /** Start `ask` and wait until its list has left the server; later lists come at once. */
  const start = async (ask: () => Promise<void>) => {
    lists.slow = true
    const asked = ask()
    while (lists.answers.length === 0) await new Promise((resolve) => setTimeout(resolve))
    lists.slow = false
    return async () => {
      for (const answer of lists.answers.splice(0)) answer()
      await asked
    }
  }
  return { mine, remote, start }
}

for (const downloaded of [true, false]) {
  test(`a list from before the person changed ${downloaded ? "projects on this device" : "projects not downloaded"} does not undo it`, async () => {
    const server = new FakeProjectServer()
    const { mine, remote, start } = heldLists(server)
    const left = await othersProject(server, "Their notes")
    server.share(left, OWNER, "editor")
    const own = async (title: string) => {
      const id = crypto.randomUUID()
      await mine.createProject(id, title)
      await mine.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "a" }])
      return id
    }
    const [archived, deleted, given, named] = [await own("Archived"), await own("Deleted"), await own("Given away"), await own("Old name")]
    server.share(given, OTHER, "editor")
    const here = new ProjectLibrary(new MemoryProjectDatabase(), remote, partition)
    await here.refresh()
    // Complete, so no download asks for a list of its own later. A rename needs its project here either way.
    for (const id of downloaded ? [left, archived, deleted, given, named] : [named]) await here.openComplete(id)

    const arrive = await start(() => here.refresh())
    await here.leave(left)
    await here.archive(archived)
    await here.deletePermanently(deleted)
    await here.transfer(given, OTHER)
    await here.sync.rename(named, "New name")
    await here.syncProject(named)
    const shown = () => here.getState().entries.map(({ title, archived, role }) => [title, role, archived])
    const expected = [["Archived", "owner", true], ["Given away", "editor", false], ["New name", "owner", false]]
    expect(shown()).toEqual(expected)
    await arrive()
    expect(shown()).toEqual(expected)
    await here.refresh()
    expect(shown()).toEqual(expected)
  })
}

for (const role of ["viewer", "commenter", "editor"] as const) {
  test(`someone invited again as ${role} has the copy on this device back, also when a list from before arrives late`, async () => {
    const server = new FakeProjectServer()
    const { remote, start } = heldLists(server)
    const id = await othersProject(server, "Their notes")
    server.share(id, OWNER, role)
    const here = new ProjectLibrary(new MemoryProjectDatabase(), remote, partition)
    await here.refresh()
    await here.openComplete(id)
    const shown = () => here.getState().entries.map((entry) => [entry.role, entry.status])
    await server.remote(OTHER).shareProject(id, OWNER, null)
    await here.refresh()
    expect(shown()).toEqual([[role, "stopped"]])

    await server.remote(OTHER).shareProject(id, OWNER, role)
    const arrive = await start(() => here.refresh())
    await here.accept(id)
    expect(shown()).toEqual([[role, "synced"]])
    await arrive()
    expect(shown()).toEqual([[role, "synced"]])
    await here.refresh()
    expect(shown()).toEqual([[role, "synced"]])
  })
}

test("a list from after the person's change shows what someone else changed since", async () => {
  const server = new FakeProjectServer()
  const [mine, theirs] = [server.remote(OWNER), server.remote(OTHER)]
  const id = await othersProject(server, "Old name")
  server.share(id, OWNER, "editor")
  const [archived, listed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  let held = false
  const here = new ProjectLibrary(new MemoryProjectDatabase(), {
    ...mine,
    archiveProject: async (projectId) => {
      const project = await mine.archiveProject(projectId)
      held = true
      await archived.promise
      return project
    },
    listProjects: async (signal) => {
      const list = await mine.listProjects(signal)
      if (held) await listed.promise
      return list
    },
  }, partition)
  await here.refresh()

  const archiving = here.archive(id)
  while (!held) await new Promise((resolve) => setTimeout(resolve))
  await theirs.unarchiveProject(id)
  await theirs.renameProject(id, "New name")
  const refreshing = here.refresh()
  archived.resolve()
  await archiving
  listed.resolve()
  await refreshing
  expect(here.getState().entries).toMatchObject([{ title: "New name", archived: false }])
})

test("a list that arrives after a later one changes nothing", async () => {
  const server = new FakeProjectServer()
  const { remote, start } = heldLists(server)
  server.share(await othersProject(server, "First"), OWNER, "editor")
  const here = new ProjectLibrary(new MemoryProjectDatabase(), remote, partition)
  const arrive = await start(() => here.refresh())
  server.share(await othersProject(server, "Second"), OWNER, "editor")
  await here.refresh()
  const titles = () => here.getState().entries.map((entry) => entry.title)
  expect(titles()).toEqual(["First", "Second"])
  await arrive()
  expect(titles()).toEqual(["First", "Second"])
})

test("an invitation accepted while the list of them is on its way stays accepted", async () => {
  const server = new FakeProjectServer()
  const { remote, start } = heldLists(server)
  const [accepted, open] = [await othersProject(server, "Accepted"), await othersProject(server, "Open")]
  server.invite(accepted, OWNER, "editor")
  server.invite(open, OWNER, "viewer")
  const here = new ProjectLibrary(new MemoryProjectDatabase(), remote, partition)
  const arrive = await start(() => here.refreshInvitations())
  await here.accept(accepted)
  await arrive()
  expect(here.getState().invitations.map((entry) => entry.title)).toEqual(["Open"])
})

test("leaving is refused, naming the files, while this device has changes the server does not", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "editor")
  const { db, library: here } = library(server)
  await here.refresh()
  await here.open(id)
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "notes/a.md", "edited here")
  await store.persistDrafts([{ path: "notes/b.md", content: "unsaved", baseRevision: null }])

  const problem = "Not left: Their notes has changes on this device that have not synced (notes/a.md, notes/b.md). Sync them first, so nothing is lost."
  expect(await here.leaveProblem(id)).toBe(problem)
  await expect(here.leave(id)).rejects.toThrow(problem)
  expect((await server.remote(OWNER).listProjects()).map((project) => project.id)).toEqual([id])
  expect((await store.read("notes/a.md")).content).toBe("edited here")
})

test("leaving is refused while suggestions on a live note were not sent, naming the note", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  await server.remote(OTHER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "notes/a.md", content: "a" }])
  server.share(id, OWNER, "commenter")
  const { library: here } = library(server)
  await here.refresh()
  await here.open(id)
  const file = server.projects.get(id)!.files.get("notes/a.md")!,
    items = new Map([[unsentKey(JSON.stringify([partition, id]), file.id, "tab"), "{}"]]),
    before = globalThis.localStorage
  Object.defineProperty(globalThis, "localStorage", { value: { get length() { return items.size }, key: (n: number) => [...items.keys()][n] ?? null }, configurable: true, writable: true })
  try {
    const problem = "Not left: Their notes has suggestions on this device that were not sent (notes/a.md). Open that note while you are online first, so nothing is lost."
    expect(await here.leaveProblem(id)).toBe(problem)
    await expect(here.leave(id)).rejects.toThrow(problem)
    items.clear()
    expect(await here.leaveProblem(id)).toBeNull()
  } finally {
    Object.defineProperty(globalThis, "localStorage", { value: before, configurable: true, writable: true })
  }
})

test("an editor who became the owner since the last refresh keeps the offline project", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Shared")
  server.share(id, OWNER, "editor")
  const {db, library: here} = library(server)
  await here.refresh()
  await here.open(id)
  await server.remote(OTHER).transferProject(id, OWNER)
  // Which of the two says it depends on whether the new role arrived here first.
  await expect(here.leave(id)).rejects.toThrow(/not a member|owner cannot leave/)
  expect((await new ProjectFileStore(db, partition, id).read("notes/a.md")).content).toBe("a")
})

test("a revoked member can remove a clean offline copy twice", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Shared")
  server.share(id, OWNER, "viewer")
  const { db, library: here } = library(server)
  await here.refresh()
  await here.open(id)
  await server.remote(OTHER).shareProject(id, OWNER, null)
  await here.refresh()
  await here.leave(id)
  await here.leave(id)
  expect(await db.listProjects(partition)).toEqual([])
  expect(here.getState().entries).toEqual([])
})

test("leaving after a lost answer, a sign-in refusal or a new draft", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Shared")
  server.share(id, OWNER, "editor")
  const remote = server.remote(OWNER)
  const db = new MemoryProjectDatabase()
  const store = new ProjectFileStore(db, partition, id)
  let calls = 0
  const here = new ProjectLibrary(db, { ...remote, async leaveProject(project) {
    calls++
    if (calls === 1) throw new RemoteError("access", "Sign in again")
    if (calls === 3) await store.persistDrafts([{path: "new.md", content: "mine", baseRevision: null}])
    await remote.leaveProject(project)
    throw new RemoteError("network", "lost reply")
  } }, partition)
  await here.refresh()
  await here.open(id)
  await expect(here.leave(id)).rejects.toThrow("Sign in again")
  await expect(here.leave(id)).rejects.toThrow("needs a connection")
  await expect(here.leave(id)).rejects.toThrow(/kept the project.*restore editing access/)
  await here.refresh()
  expect(await here.leaveProblem(id)).toContain("new.md")
  await expect(here.leave(id)).rejects.toThrow("restore editing access")
})

test("leaving cannot discard an owner's copy or a member's unsynced folder", async () => {
  const server = new FakeProjectServer()
  const {db, library: here} = library(server)
  const owned = await here.create("Mine")
  await expect(here.leave(owned)).rejects.toThrow("owner")
  const id = await othersProject(server, "Shared")
  server.share(id, OWNER, "editor")
  await here.refresh()
  await here.open(id)
  await db.transaction(partition, "readwrite", tx => tx.putFolder({partition, projectId: id, path: "Drafts", local: true, base: false, batch: null}))
  await expect(here.leave(id)).rejects.toThrow("Drafts")
})

test("leaving needs a connection", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "viewer")
  const { library: here } = library(server)
  await here.refresh()
  await here.open(id)
  server.offline = true
  await expect(here.leave(id)).rejects.toThrow("Leaving a project needs a connection. Try again when you are online.")
  expect(here.getState().entries.map((entry) => entry.id)).toEqual([id])
})

test("an archived project refuses changes on this device until it is unarchived", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Notes")
  await here.syncProject(id)

  await here.archive(id)
  expect(here.getState().entries.map(({ archived, status }) => ({ archived, status }))).toEqual([{ archived: true, status: "synced" }])
  const store = new ProjectFileStore(db, partition, id)
  await expect(put(store, "a.md", "a")).rejects.toThrow("This project is archived. Unarchive it to make changes.")

  await here.unarchive(id)
  expect(here.getState().entries.map(({ archived }) => archived)).toEqual([false])
  await put(store, "a.md", "a")
  expect((await here.syncProject(id)).status).toBe("synced")
  expect(server.content(id, "a.md")).toBe("a")
})

test("changes the server refused while the project was archived sync once it is unarchived here", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Notes")
  await here.syncProject(id)
  await put(new ProjectFileStore(db, partition, id), "a.md", "saved here")
  // Archived elsewhere before this device synced.
  await server.remote(OWNER).archiveProject(id)
  expect((await here.syncProject(id)).status).toBe("stopped")
  expect(here.getState().entries[0]).toMatchObject({ archived: true, status: "stopped", stopped: "archived" })

  await here.unarchive(id)
  expect(here.getState().entries[0]).toMatchObject({ archived: false, status: "unsynced" })
  expect((await here.syncProject(id)).status).toBe("synced")
  expect(server.content(id, "a.md")).toBe("saved here")
})

test("an editor archives a shared project; archiving needs a connection", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "editor")
  const { library: here } = library(server)
  await here.refresh()
  await here.open(id)
  await here.archive(id)
  expect(here.getState().entries.map(({ id, archived }) => ({ id, archived }))).toEqual([{ id, archived: true }])
  expect(server.projects.get(id)?.archivedAt).not.toBeNull()

  server.offline = true
  await expect(here.unarchive(id)).rejects.toThrow("Unarchiving a project needs a connection. Try again when you are online.")
  expect(here.getState().entries.map(({ archived }) => archived)).toEqual([true])
})

test("deleting a project permanently removes it from the server and from this device, unsynced changes included", async () => {
  const server = new FakeProjectServer()
  const { db, library: here } = library(server)
  const id = await here.create("Notes")
  await here.syncProject(id)
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "a.md", "not synced yet")
  await store.persistDrafts([{ path: "b.md", content: "unsaved", baseRevision: null }])
  expect(await here.unsyncedFiles(id)).toBe(2)

  await here.deletePermanently(id)
  expect(here.getState().entries).toEqual([])
  expect(await db.listProjects(partition)).toEqual([])
  expect(await db.transaction(partition, "readonly", (tx) => tx.listFiles(id))).toEqual([])
  expect(server.projects.has(id)).toBe(false)
  await here.refresh()
  expect(here.getState().entries).toEqual([])
})

test("only the owner deletes permanently, it needs a connection, and a project only on this device goes without one", async () => {
  const server = new FakeProjectServer()
  const shared = await othersProject(server, "Their notes")
  server.share(shared, OWNER, "editor")
  const { db, library: here } = library(server)
  await here.refresh()
  await here.open(shared)
  await expect(here.deletePermanently(shared)).rejects.toThrow("Only the project owner can permanently delete it")
  expect(here.getState().entries.map((entry) => entry.id)).toEqual([shared])

  const mine = await here.create("Mine")
  await here.syncProject(mine)
  server.offline = true
  await expect(here.deletePermanently(mine)).rejects.toThrow("Deleting a project needs a connection. Try again when you are online.")
  expect(server.projects.has(mine)).toBe(true)

  // Never sent to the server, so there is nothing to delete there.
  const local = await here.create("Only here")
  await here.deletePermanently(local)
  expect(await db.transaction(partition, "readonly", (tx) => tx.getProject(local))).toBeNull()
  expect(server.calls.filter((call) => call.method === "deleteProject").map((call) => call.args)).toEqual([[shared], [mine]])
})

test("email invitations preserve pending and accepted roles, including concurrent attempts", async () => {
  const server = new FakeProjectServer()
  const { library: here } = library(server)
  const id = await here.create("Shared")
  await here.syncProject(id)
  server.emails.set(OTHER, "alex@example.com")
  server.share(id, OTHER, "editor")
  await expect(here.invite(id, " Alex@Example.com ", "viewer")).rejects.toThrow("already has access")
  const pending = await Promise.allSettled([
    here.invite(id, "sam@example.com", "commenter"), here.invite(id, "SAM@example.com", "viewer"),
  ])
  expect(pending.filter(item => item.status === "fulfilled")).toHaveLength(1)
  expect(server.invitationEmails).toHaveLength(1)
  await expect(here.invite(id, "Sam@example.com", "editor")).rejects.toThrow("already invited")
  expect(await here.members(id)).toEqual(expect.arrayContaining([
    expect.objectContaining({ userId: OTHER, role: "editor", invited: false }),
    expect.objectContaining({ email: "sam@example.com", role: server.invitationEmails[0]!.role, invited: true }),
  ]))
})

test("a role decision cannot restore, replace or overwrite the membership that changed after the read", async () => {
  const server = new FakeProjectServer()
  const { library: here } = library(server)
  const id = await here.create("Review")
  await here.syncProject(id)
  server.share(id, OTHER, "viewer")
  const member = (await here.members(id))[1]!
  const otherWindow = server.remote(OWNER)
  await otherWindow.shareProject(id, OTHER, "commenter")
  await expect(here.changeRole(id, member, "editor")).rejects.toThrow("Access has changed")
  expect((await here.members(id))[1]!.role).toBe("commenter")
  await otherWindow.shareProject(id, OTHER, null)
  await expect(here.changeRole(id, member, "editor")).rejects.toThrow("Access has changed")
  expect(await here.members(id)).toHaveLength(1)
  expect(await server.remote(OTHER).listInvitations()).toEqual([])
  server.invite(id, OTHER, "viewer")
  await expect(here.changeRole(id, member, "editor")).rejects.toThrow("Access has changed")
  expect((await here.members(id))[1]).toMatchObject({ role: "viewer", invited: true })
})

test("a reply lost after a write leaves the outcome unconfirmed until access is checked", async () => {
  const server = new FakeProjectServer()
  const remote = server.remote(OWNER)
  const here = new ProjectLibrary(new MemoryProjectDatabase(), remote, partition)
  const id = await here.create("Shared")
  await here.syncProject(id)
  const invite = remote.inviteByEmail
  remote.inviteByEmail = (...args) => {
    server.loseResponses = 1
    return invite(...args)
  }
  await expect(here.invite(id, "alex@example.com", "viewer")).rejects.toThrow("We couldn’t confirm")
  const invited = (await here.members(id))[1]!
  expect(invited).toMatchObject({ email: "alex@example.com", role: "viewer", invited: true })
  server.loseResponses = 1
  await expect(here.changeRole(id, invited, "editor")).rejects.toThrow("We couldn’t confirm")
  expect((await here.members(id))[1]).toMatchObject({ userId: invited.userId, role: "editor", invited: true })
  expect(server.invitationEmails).toHaveLength(1)
  expect(server.calls.filter(call => call.method === "changeMemberRole")).toHaveLength(1)
})

test("members lists who a project is shared with, and the owner changes a role and removes an invitation", async () => {
  const server = new FakeProjectServer()
  const { library: here } = library(server)
  const id = await here.create("Shared")
  await here.syncProject(id)
  const invited = crypto.randomUUID()
  server.emails.set(OWNER, "owner@example.com")
  server.emails.set(OTHER, "other@example.com")
  server.names.set(OTHER, "Other Person")
  server.share(id, OTHER, "editor")
  server.invite(id, invited, "viewer")

  const members = await here.members(id)
  expect(members).toEqual([
    { userId: OWNER, invitedAt: null, email: "owner@example.com", name: "owner@example.com", role: "owner", invited: false },
    { userId: OTHER, email: "other@example.com", name: "Other Person", role: "editor", invited: false, invitedAt: expect.any(String) },
    { userId: invited, email: null, name: null, role: "viewer", invited: true, invitedAt: expect.any(String) },
  ])
  await here.changeRole(id, members[1]!, "viewer")
  await here.removeMember(id, invited)
  expect((await here.members(id)).map((member) => [member.userId, member.role])).toEqual([
    [OWNER, "owner"],
    [OTHER, "viewer"],
  ])
  await expect(new ProjectLibrary(new MemoryProjectDatabase(), server.remote(OTHER), partition).removeMember(id, OWNER)).rejects.toThrow(
    "Only the project owner can change sharing",
  )
})

test("the owner transfers a project to a member and becomes an editor here too; transferring needs a connection", async () => {
  const server = new FakeProjectServer()
  const { library: here } = library(server)
  const id = await here.create("Handed over")
  await here.syncProject(id)
  server.share(id, OTHER, "viewer")
  const invited = crypto.randomUUID()
  server.invite(id, invited, "editor")

  await expect(here.transfer(id, invited)).rejects.toThrow("Only a member who has accepted their invitation can become the owner")
  server.offline = true
  await expect(here.transfer(id, OTHER)).rejects.toThrow("Transferring a project needs a connection. Try again when you are online.")
  server.offline = false

  await here.transfer(id, OTHER)
  expect(here.getState().entries.find((entry) => entry.id === id)?.role).toBe("editor")
  expect((await here.members(id)).map((member) => [member.userId, member.role])).toEqual([
    [OTHER, "owner"],
    [OWNER, "editor"],
  ])
  await expect(here.deletePermanently(id)).rejects.toThrow("Only the project owner can permanently delete it")
})

test("members and sharing need a connection, and a project only on this device is shared with no one", async () => {
  const server = new FakeProjectServer()
  const { library: here } = library(server)
  const id = await here.create("Notes")
  await expect(here.members(id)).rejects.toThrow("This project is only on this device so far, so it is not shared with anyone.")
  expect(server.calls.filter((call) => call.method === "listMembers")).toEqual([])

  await here.syncProject(id)
  server.offline = true
  await expect(here.members(id)).rejects.toThrow("Seeing who a project is shared with needs a connection. Try again when you are online.")
  await expect(here.removeMember(id, OTHER)).rejects.toThrow("We couldn’t confirm the change")
})

test("who last changed a project's files, by name, as the server knows it", async () => {
  const server = new FakeProjectServer()
  const owner = server.remote(OWNER)
  const id = crypto.randomUUID()
  await owner.createProject(id, "Shared")
  server.names.set(OWNER, "Owner Person")
  server.emails.set(OTHER, "other@example.com")
  server.share(id, OTHER, "editor")
  const first = await owner.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "ui/chart.mdx", content: "export const Chart = () => null" },
    { op: "put", path: "notes/plan.mdx", content: "# Plan" },
  ])
  const version = first.status === "saved" ? first.project.revision : 0
  await server.remote(OTHER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "ui/chart.mdx", content: "export const Chart = () => <p />", base_version: version }])

  const here = new ProjectLibrary(new MemoryProjectDatabase(), server.remote(OTHER), partition)
  expect(await here.fileEditors(id, ["ui/chart.mdx", "notes/plan.mdx", "gone.mdx"])).toEqual(
    new Map([
      ["ui/chart.mdx", { userId: OTHER, name: "other@example.com" }],
      ["notes/plan.mdx", { userId: OWNER, name: "Owner Person" }],
    ]),
  )
  // Someone who left the project is not named.
  await server.remote(OTHER).leaveProject(id)
  expect(await library(server).library.fileEditors(id, ["ui/chart.mdx"])).toEqual(new Map())
})

test("a project its owner deleted leaves the list and this device, and says so", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "editor")
  const { db, library: here } = library(server)
  await here.refresh()
  await here.open(id)

  await server.remote(OTHER).deleteProject(id)
  await here.refresh()
  expect(here.getState().entries).toEqual([])
  expect(here.getState().deleted).toEqual([{ id, title: "Their notes", unsaved: 0 }])
  expect(await db.listProjects(partition)).toEqual([])

  await here.removeDeleted(id)
  expect(here.getState().deleted).toEqual([])
})

test("a deleted project with unsaved changes stays on this device until they are downloaded or removed", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "editor")
  const { db, library: here } = library(server)
  await here.refresh()
  await here.open(id)
  const store = new ProjectFileStore(db, partition, id)
  await put(store, "notes/a.md", "saved here")
  await store.persistDrafts([{ path: "notes/b.md", content: "unsaved", baseRevision: null }])

  await server.remote(OTHER).deleteProject(id)
  expect(await here.syncProject(id)).toMatchObject({ status: "stopped", reason: "deleted", message: "This project was deleted by its owner." })
  expect(here.getState().entries).toEqual([])
  expect(here.getState().deleted).toEqual([{ id, title: "Their notes", unsaved: 2 }])
  expect(await here.unsavedChanges(id)).toEqual([
    { path: "notes/a.md", content: "saved here" },
    { path: "notes/b.md", content: "unsaved" },
  ])

  await here.refresh()
  expect(here.getState().deleted).toEqual([{ id, title: "Their notes", unsaved: 2 }])
  await here.removeDeleted(id)
  expect(here.getState().deleted).toEqual([])
  expect(await db.listProjects(partition)).toEqual([])
})

/** A database whose next list of projects, once read, waits until it is let go, as a slow read would. */
class HeldDatabase extends MemoryProjectDatabase {
  private held: { reached: () => void; go: Promise<void> } | null = null

  holdNextList(): { reached: Promise<void>; release: () => void } {
    let reached = () => {}
    let release = () => {}
    const reachedNow = new Promise<void>((resolve) => (reached = resolve))
    const go = new Promise<void>((resolve) => (release = resolve))
    this.held = { reached, go }
    return { reached: reachedNow, release }
  }

  override async listProjects(partition: string) {
    const projects = await super.listProjects(partition)
    const held = this.held
    if (held) {
      this.held = null
      held.reached()
      await held.go
    }
    return projects
  }
}

/** Their project, open here with an unsaved draft, which its owner then deleted. */
async function deletedWithUnsaved(server: FakeProjectServer, db: HeldDatabase) {
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "editor")
  const { library: here } = library(server, db)
  await here.refresh()
  await here.open(id)
  await new ProjectFileStore(db, partition, id).persistDrafts([{ path: "notes/b.md", content: "unsaved", baseRevision: null }])
  await server.remote(OTHER).deleteProject(id)
  await here.refresh()
  expect(here.getState().deleted).toEqual([{ id, title: "Their notes", unsaved: 1 }])
  return { id, here }
}

test("a deleted project the person removes while deleted projects are being settled is not reported to them again", async () => {
  const server = new FakeProjectServer()
  const db = new HeldDatabase()
  const { id, here } = await deletedWithUnsaved(server, db)

  // Settling has listed the project when the person removes it, unsaved changes and all.
  const list = db.holdNextList()
  const settling = here.syncProject(id)
  await list.reached
  await here.removeDeleted(id)
  list.release()
  await settling
  expect(here.getState().deleted).toEqual([])
})

test("a load that read the projects before the person removed a deleted one does not show it again after", async () => {
  const server = new FakeProjectServer()
  const db = new HeldDatabase()
  const { id, here } = await deletedWithUnsaved(server, db)

  // A load has listed the project when the person removes it.
  const list = db.holdNextList()
  const loading = here.load()
  await list.reached
  const forgotten = new Promise<void>((resolve) => {
    const stop = here.sync.subscribe(() => {
      stop()
      resolve()
    })
  })
  const removing = here.removeDeleted(id)
  await forgotten
  list.release()
  await Promise.all([loading, removing])
  expect(here.getState().deleted).toEqual([])
})

test("a project someone was removed from still says their access ended", async () => {
  const server = new FakeProjectServer()
  const id = await othersProject(server, "Their notes")
  server.share(id, OWNER, "editor")
  const { library: here } = library(server)
  await here.refresh()
  await here.open(id)

  await server.remote(OTHER).shareProject(id, OWNER, null)
  await server.remote(OTHER).deleteProject(id)
  await here.refresh()
  expect(here.getState().deleted).toEqual([])
  expect(here.getState().entries).toMatchObject([{ id, status: "stopped", stopped: "access-lost" }])
})

test("a new project must fit the server title limit before it is saved here", async () => {
  const { library: here } = library(new FakeProjectServer())
  const title = "🌙".repeat(160)
  await expect(here.create(title + "a")).rejects.toThrow("160 characters")
  expect(here.getState().entries).toEqual([])
  const id = await here.create(" " + title + " ")
  expect((await here.syncProject(id)).status).toBe("synced")
  expect(here.getState().entries[0].title).toBe(title)
})

test("an unavailable catalog is not evidence that a new project link is missing", async () => {
  const server = new FakeProjectServer()
  const other = library(server).library
  const id = await other.create("Shared")
  await other.syncProject(id)
  const here = library(server).library
  server.offline = true
  await expect(here.open(id)).rejects.toMatchObject({ kind: "network" })
  expect(here.getState().offline).toBe(true)
  server.offline = false
  expect(await here.open(id)).toBe(true)
  expect(await here.open(crypto.randomUUID())).toBe(false)
})
