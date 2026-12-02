import { type ReviewTransfer } from "../project-storage/localProject"
import type { LocalFile } from "../project-storage/model"
import { workspacePersistenceKey } from "../workbench/workspaceStore"
import { loadReviewDraft, reviewDraftStorageKey } from "./storage"
import { localReviewScope, transferKey, readTransfer } from "./transferState"

// One accountless library per browser. Its existing Web Lock serializes the move
// with other tabs and with new writes to a local review.
const moved = JSON.stringify({ version: 2, moved: true })

/** Keep the destination and every source token recoverable if either storage write is interrupted. */
export function prepareReviewTransfer(files: Pick<LocalFile, "localId">[], partition: string): ReviewTransfer | null {
  const storage = globalThis.localStorage
  if (!storage) return null
  const ids = new Set(files.map(file => file.localId))
  const previous = readTransfer(storage)
  const resuming = previous?.fileIds.some(id => ids.has(id)) ? previous : null
  if (resuming && resuming.partition !== partition) throw new Error("Sign back into the account that started moving this local project to finish transferring its suggestions.")
  const fileIds = files.flatMap(({localId}) => {
    const value = storage.getItem(reviewDraftStorageKey(localReviewScope, localId))
    return value && value !== moved ? [localId] : []
  })
  if (!fileIds.length && !resuming) return null
  const plan = { partition, projectId: resuming?.projectId ?? crypto.randomUUID(),
    fileIds: [...new Set([...(resuming?.fileIds ?? []), ...fileIds])] }
  storage.setItem(transferKey, JSON.stringify(plan))
  const scope = workspacePersistenceKey(partition, plan.projectId)
  for (const id of fileIds) {
    // Read through the same bounds and validation as a browser restore. Never remove
    // an unreadable source, or replace an account's independently changed recovery.
    const original = loadReviewDraft(localReviewScope, id)
    const existing = loadReviewDraft(scope, id)
    if (!original || (existing && existing.token !== original.token)) throw new Error("The transferred review changed. Open the project in its original account to recover the saved suggestions.")
    if (!existing) storage.setItem(reviewDraftStorageKey(scope, id), storage.getItem(reviewDraftStorageKey(localReviewScope, id))!)
  }
  return {
    projectId: plan.projectId,
    copied() {
      // A stale tab cannot recreate a transferred sidecar, even with an old null CAS token.
      for (const id of plan.fileIds) storage.setItem(reviewDraftStorageKey(localReviewScope, id), moved)
    },
    finished() { storage.removeItem(transferKey) },
  }
}
