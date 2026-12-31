import { createContext, useContext } from "react"
import { companionPaths } from "@/features/project-storage/model"
import type { WorkspaceFileRef } from "./workspaceStore"
import type { PanelSync } from "./SidePanels"

/** `told`: the project says on screen that this person is out of it. */
export type FileStatusContextValue = { retrySync?: () => void; manageAccess?: (path: string) => void; files: readonly WorkspaceFileRef[]; sync?: PanelSync | null; local: boolean; told?: boolean }
export const FileStatusContext = createContext<FileStatusContextValue>({ files: [], local: false })

export function fileStatus(file: Pick<WorkspaceFileRef, "draft" | "unsent" | "conflict" | "unsynced" | "server"> | undefined,
  sync: PanelSync | null | undefined, local: boolean) {
  if (file?.conflict) return "Conflict"
  if (file && hasUnsaved(file)) return "Unsaved"
  if (sync?.accessNotice) return "On device only"
  if (local) return "Saved locally"
  if (file?.unsynced || file?.unsent) return sync?.status === "failed" ? "Not synced" : sync?.text === "Syncing" ? "Syncing" : "Waiting to sync"
  if (file?.server) return sync?.status === "offline" ? "Saved locally" : "Synced"
  return "Saved locally"
}

/** Its text waits for Save, in the ordinary editor or as a live note's private draft. */
export const hasUnsaved = (file: Pick<WorkspaceFileRef, "draft" | "unsent">) => file.draft || file.unsent === "private"

/** The files one tab stands for: a diagram's source, canvas and layout are one document, and only its source is listed. */
export function documentFiles<T extends { path: string }>(files: readonly T[], path: string): T[] {
  return [path, ...companionPaths(path)].flatMap(name => files.find(file => file.path === name) ?? [])
}

/** The file of a document that is furthest from being synced. */
export function leastSynced<T extends Pick<WorkspaceFileRef, "draft" | "unsent" | "conflict" | "unsynced">>(files: readonly T[]): T | undefined {
  return files.find(file => file.conflict) ?? files.find(hasUnsaved) ?? files.find(file => file.unsynced || file.unsent) ?? files[0]
}

export function useFileStatus(path: string) {
  const { files, sync, local, retrySync, manageAccess } = useContext(FileStatusContext)
  return { retrySync, manageAccess, syncDetail: sync?.label, storedStatus: fileStatus(leastSynced(documentFiles(files, path)), sync, local), accessNotice: sync?.accessNotice }
}
