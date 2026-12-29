import { createContext, useContext } from "react"
import type { WorkspaceFileRef } from "./workspaceStore"
import type { PanelSync } from "./SidePanels"

export type FileStatusContextValue = { retrySync?: () => void; manageAccess?: (path: string) => void; files: readonly WorkspaceFileRef[]; sync?: PanelSync | null; local: boolean }
export const FileStatusContext = createContext<FileStatusContextValue>({ files: [], local: false })

export function fileStatus(file: Pick<WorkspaceFileRef, "draft" | "conflict" | "unsynced" | "server"> | undefined,
  sync: PanelSync | null | undefined, local: boolean) {
  if (file?.conflict) return "Conflict"
  if (file?.draft) return "Unsaved"
  if (sync?.accessNotice) return "On device only"
  if (local) return "Saved locally"
  if (file?.unsynced) return sync?.status === "failed" ? "Not synced" : sync?.text === "Syncing" ? "Syncing" : "Waiting to sync"
  if (file?.server) return sync?.status === "offline" ? "Saved locally" : "Synced"
  return "Saved locally"
}

export function useFileStatus(path: string) {
  const { files, sync, local, retrySync, manageAccess } = useContext(FileStatusContext)
  return { retrySync, manageAccess, syncDetail: sync?.label, storedStatus: fileStatus(files.find(file => file.path === path), sync, local), accessNotice: sync?.accessNotice }
}
