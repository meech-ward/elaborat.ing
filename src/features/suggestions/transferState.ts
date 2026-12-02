import { z } from "zod/mini"
import { LOCAL_PARTITION, LOCAL_PROJECT_ID } from "../project-storage/localProject"
import { workspacePersistenceKey } from "../workbench/workspaceStore"

export const localReviewScope = workspacePersistenceKey(LOCAL_PARTITION, LOCAL_PROJECT_ID)
export const transferKey = "elaborating:local-review-transfer:v1"
const Transfer = z.strictObject({
  partition: z.string().check(z.minLength(1)), projectId: z.uuid(), fileIds: z.array(z.uuid()),
})

export function readTransfer(storage: Storage) {
  const raw = storage.getItem(transferKey)
  return raw === null ? null : Transfer.parse(JSON.parse(raw))
}
