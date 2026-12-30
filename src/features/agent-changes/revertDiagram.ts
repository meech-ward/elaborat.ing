import type { LocalChange } from "../project-storage/fileStore"
import type { WorkspaceStore } from "../workbench/workspaceStore"
import type { AgentChange, AgentChangeContents } from "./remote"

/** The list shows one diagram. Revert exactly the files in that save, in one transaction. */
export async function revertDiagram(workspace: Pick<WorkspaceStore, "listEntries" | "save">, change: AgentChange, saved: AgentChangeContents) {
  if (!saved.companions || saved.file_id !== change.file_id || saved.version !== change.version) {
    throw new Error("The diagram's file history is unavailable. Refresh and try again.")
  }
  const previous = change.previous?.deleted ? null : change.previous
  const content = saved.previous?.content
  if (previous && (content == null || saved.previous?.version !== previous.version)) {
    throw new Error("The previous diagram did not load.")
  }
  const { files } = await workspace.listEntries()
  const source = {
    ...change,
    previous: previous && content != null ? { path: previous.path, content } : null,
  }
  const parts = [source, ...saved.companions]
  const changes: LocalChange[] = []
  for (const part of parts) {
    const local = files.find((file) => file.server?.id === part.file_id)
    if (!part.latest || (part.deleted ? local !== undefined : local?.server?.version !== change.version || local.path !== part.path)) {
      throw new Error(`${part.path} has changed or has not synced yet.`)
    }
    const guard = {
      requireClean: true, expectedServer: local?.server ?? null,
      ...(part === source && previous && (change.deleted || previous.path !== change.path)
        ? { restoreDiagramBefore: change.version } : {}),
    }
    if (!part.previous) {
      if (!local?.revision) throw new Error(`${part.path} is not on this device.`)
      changes.push({ kind: "delete", path: local.path, expectedRevision: local.revision, ...guard })
      continue
    }
    const { path, content } = part.previous
    if (local?.path !== path && files.some((file) => file.path === path)) {
      throw new Error(`Another file is at ${path} now.`)
    }
    if (local?.revision && local.path !== path) {
      changes.push({ kind: "move", from: local.path, to: path, content, expectedRevision: local.revision, ...guard })
    } else {
      changes.push({ kind: "write", path, content, expectedRevision: local?.revision ?? null, ...guard })
    }
  }
  await workspace.save(changes)
}
