import { mergeText } from "../../../shared/text-merge"
import type { ProjectDatabase } from "./database"
import { byteLength, isDirty, MAX_FILE_BYTES, type FileConflict, type LocalFile, type PendingSave } from "./model"
import type { SaveResult } from "./remote"

type Refused = Extract<SaveResult, { status: "conflict" }>

/**
 * A save was refused because people changed a note live meanwhile (a conflict
 * with `live`). Both sides' changes are put together here, on top of the newest
 * text, and the next round sends that. What this cannot settle stays the
 * conflict it is, in `rest`: a passage changed on both sides, a file deleted
 * here, a name that is taken, and every other file.
 */
export async function mergeLive(db: ProjectDatabase, partition: string, projectId: string, pending: PendingSave, refused: Refused): Promise<{ merged: boolean; rest: Refused | null }> {
  const settled = new Set<string>()
  await db.transaction(partition, "readwrite", async (tx) => {
    const project = await tx.getProject(projectId)
    if (project?.pending?.mutationId !== pending.mutationId) return
    const files = await tx.listFiles(projectId)
    for (const { path, current } of refused.conflicts) {
      const index = current?.live ? pending.changes.findIndex((change) => change.path === path) : -1
      const change = pending.changes[index]
      if (!current || !change || (change.op === "move" && refused.conflicts.some((other) => other.path === change.to))) continue
      const file = files.find(({ localId }) => localId === pending.files[index]?.localId)
      const moved = file && onNewerText(file, current)
      if (!moved) continue
      await tx.putFile({ ...moved, batch: isDirty(moved) ? moved.batch : null })
      settled.add(path)
    }
    if (settled.size === refused.conflicts.length) await tx.putProject({ ...project, pending: null })
  })
  // `live` says how to settle a conflict. It is not kept with the file.
  const conflicts = refused.conflicts.filter(({ path }) => !settled.has(path)).map((conflict) => {
    if (!conflict.current) return conflict
    const current = { ...conflict.current }
    delete current.live
    return { ...conflict, current }
  })
  return { merged: settled.size > 0, rest: conflicts.length ? { ...refused, conflicts } : null }
}

/** This device's change, placed in the text the note has now. Null when a person has to decide. */
function onNewerText(file: LocalFile, current: NonNullable<FileConflict["current"]>): LocalFile | null {
  if (!file.base || file.base.id !== current.id || file.content === null || file.kind === "image" || current.kind === "image") return null
  const { text, clashes } = mergeText(file.base.content, file.content, current.content)
  if (clashes.length || byteLength(text) > MAX_FILE_BYTES) return null
  return { ...file, base: { ...file.base, version: current.version, content: current.content }, content: text, conflict: null }
}
