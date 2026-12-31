import { expect, test } from "bun:test"
import { device, FakeProjectServer, OWNER } from "../project-storage/testing"
import { projectWorkspace } from "../workbench/workspaceStore"
import { AgentChangeContents, type AgentChange } from "./remote"
import { revertDiagram } from "./revertDiagram"

const drawing = { "map.d2": "a -> b", "map.excalidraw": "ink", "map.d2.json": "layout" }

async function diagram(action: "create" | "delete" | "source" | "mixed") {
  const server = new FakeProjectServer()
  const client = device(server)
  const { id } = await client.sync.createProject("Maps")
  await client.sync.sync(id)
  const remote = server.remote(OWNER)
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries(drawing).map(([path, content]) => ({ op: "put", path, content })))
  const project = server.projects.get(id)!
  const files = [...project.files.values()].filter((file) => action !== "source" || file.path === "map.d2")
  const deleted = action !== "create"
  const edited = (path: string) => action === "mixed" && path === "map.excalidraw"
  if (deleted) await remote.saveFiles(id, crypto.randomUUID(), files.map((file) => edited(file.path)
    ? { op: "put", path: file.path, content: "changed", base_version: file.version }
    : { op: "delete", path: file.path, base_version: file.version }))
  const version = project.revision
  const source = files.find((file) => file.path === "map.d2")!
  const change: AgentChange = {
    file_id: source.id, version, path: source.path, deleted, latest: true, size: null,
    created_at: "", author: null, agent: null, thread: null,
    previous: deleted ? { version: source.version, path: source.path, deleted: false, same_content: false, size: 6 } : null,
  }
  const saved = AgentChangeContents.parse({
    file_id: source.id, version, content: null,
    previous: deleted ? { version: source.version, content: source.content } : null,
    companions: files.filter((file) => file.id !== source.id).map((file) => ({
      file_id: file.id, path: file.path, deleted: deleted && !edited(file.path), latest: true,
      previous: deleted ? { path: file.path, content: file.content } : null,
    })),
  })
  await client.sync.sync(id)
  const store = client.files(id)
  const workspace = projectWorkspace(store, { afterSave: () => {}, subscribeSync: () => () => {} })
  return { saved, workspace, store, revert: () => revertDiagram(workspace, change, saved), sync: async () => {
    expect((await client.sync.sync(id)).status).toBe("synced")
    return Object.fromEntries([...project.files.values()].map((file) => [file.path, file.content]))
  } }
}

test("reverting a deletion brings back ink and layout, whether the agent deleted one file or three", async () => {
  for (const action of ["delete", "source"] as const) {
    const { revert, sync } = await diagram(action)
    await revert()
    expect(await sync()).toEqual(drawing)
  }
})

test("an agent edit to the canvas in the same save as a deletion also reverts", async () => {
  const { revert, sync } = await diagram("mixed")
  await revert()
  expect(await sync()).toEqual(drawing)
})

test("reverting a creation removes all its files together", async () => {
  const { revert, sync } = await diagram("create")
  await revert()
  expect(await sync()).toEqual({})
})

test("missing history, a newer drawing or a draft refuses the whole revert", async () => {
  const old = await diagram("delete")
  delete old.saved.companions
  await expect(old.revert()).rejects.toThrow("history")
  expect(await old.sync()).toEqual({})
  const replacement = await diagram("delete")
  await replacement.store.write("map.excalidraw", "new art", null)
  await expect(replacement.revert()).rejects.toThrow("Another file")
  expect(await replacement.sync()).toEqual({ "map.excalidraw": "new art" })
  const created = await diagram("create")
  const file = await created.store.read("map.excalidraw")
  await created.store.persistDrafts([{ path: file.path, content: "extra ink", baseRevision: file.revision }])
  await expect(created.revert()).rejects.toThrow("edits")
  expect((await created.store.read(file.path)).content).toBe("extra ink")
  expect(await created.sync()).toEqual(drawing)
})

test("a folder or drawing arriving between listing and restoring blocks the entire diagram", async () => {
  for (const folder of [false, true]) {
    const { workspace, revert, store, saved } = await diagram("delete")
    saved.companions = []
    const list = workspace.listEntries
    workspace.listEntries = async () => {
      const before = await list()
      if (folder) await store.createDirectory("map.excalidraw")
      else await store.write("map.excalidraw", "later", null)
      return before
    }
    await expect(revert()).rejects.toThrow("Another file")
    expect((await list()).files.some((file) => file.path === "map.d2")).toBe(false)
  }
})
