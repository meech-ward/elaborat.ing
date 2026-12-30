import { expect, test } from "bun:test"
import { RemoteError } from "../project-storage/remote"
import { offline, type AgentChangesRemote } from "./remote"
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
      if (version === 6) throw new RemoteError("invalid", "No such agent change")
      return {file_id: id, version: 7, content: null, previous: null}
    },
  }
  const changes = new ProjectAgentChanges(remote, crypto.randomUUID())
  expect(await changes.linkedCanvas({fileId, version: 7}, target)).toBe("flow.d2")
  expect(await changes.linkedCanvas({fileId: crypto.randomUUID(), version: 7}, target)).toBeNull()
  expect(await changes.linkedCanvas({fileId, version: 8}, target)).toBeNull()
  expect(await changes.linkedCanvas({fileId, version: 6}, target)).toBeNull()
  await expect(changes.linkedCanvas({fileId, version: 5}, target)).rejects.toThrow("connection")
})
