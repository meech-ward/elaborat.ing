import { expect, test } from "bun:test"
import { linkedDiagram } from "./linkedDiagram"
import { MissingAgentChange, SupabaseAgentChangesRemote, offline, type AgentChangesRemote } from "./remote"
import { ProjectAgentChanges } from "./store"

test("a shape comment opens its diagram only for the linked agent version of its canvas", async () => {
  const fileId = crypto.randomUUID()
  const target = { path: "flow.d2", file: null, elements: {path: "flow.excalidraw", fileId, fileVersion: 9} }
  const remote: AgentChangesRemote = {
    list() { throw offline() },
    count() { throw offline() },
    markSeen() { throw offline() },
    async contents(_project, id, version, previousOnly) {
      expect(previousOnly).toBe(true)
      if (version === 5) throw offline()
      if (version === 6) throw new MissingAgentChange()
      return {file_id: id, version: 7, content: null, previous: null}
    },
  }
  const changes = new ProjectAgentChanges(remote, crypto.randomUUID())
  expect(await linkedDiagram(changes, {fileId, version: 7}, () => target)).toBe("flow.d2")
  expect(await linkedDiagram(changes, {fileId: crypto.randomUUID(), version: 7}, () => target)).toBeNull()
  expect(await linkedDiagram(changes, {fileId, version: 8}, () => target)).toBeNull()
  expect(await linkedDiagram(changes, {fileId, version: 6}, () => target)).toBeNull()
  await expect(linkedDiagram(changes, {fileId, version: 5}, () => target)).rejects.toThrow("connection")
})

test("a diagram can move or disappear while its canvas version loads", async () => {
  const fileId = crypto.randomUUID()
  const focus = {fileId, version: 7}
  let target = { path: "flow.d2", file: null, elements: {path: "flow.excalidraw", fileId, fileVersion: 9} }
  const changes = new ProjectAgentChanges({
    list() { throw offline() },
    count() { throw offline() },
    markSeen() { throw offline() },
    async contents() { return {file_id: fileId, version: 7, content: null, previous: null} },
  }, crypto.randomUUID())
  const loading = linkedDiagram(changes, focus, () => target)
  target = { ...target, path: "reviewed.d2", elements: {...target.elements, path: "reviewed.excalidraw"} }
  expect(await loading).toBe("reviewed.d2")
  const again = linkedDiagram(changes, focus, () => target)
  target = { ...target, elements: {...target.elements, fileId: crypto.randomUUID()} }
  expect(await again).toBeNull()
})

test("a timeout while checking the linked canvas stays retryable", async () => {
  const fileId = crypto.randomUUID()
  const target = { path: "flow.d2", file: null, elements: {path: "flow.excalidraw", fileId, fileVersion: 9} }
  for (const code of ["57014", "PGRST003", "22023"]) {
    const remote = new SupabaseAgentChangesRemote({
      rpc: async () => ({ error: { code, message: "Request failed" } }),
    } as unknown as ConstructorParameters<typeof SupabaseAgentChangesRemote>[0])
    const changes = new ProjectAgentChanges(remote, crypto.randomUUID())
    const result = linkedDiagram(changes, {fileId, version: 7}, () => target)
    if (code === "22023") expect(await result).toBeNull()
    // A server that is too busy counts as no connection, which is tried again. It never means that there is no such change.
    else await expect(result).rejects.toMatchObject({ kind: "network" })
  }
})
