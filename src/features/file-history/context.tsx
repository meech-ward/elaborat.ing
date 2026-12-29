import { createContext, useCallback, useContext, useState, type ReactNode } from "react"
import { X } from "lucide-react"
import { Banner, BannerAction, FloatingPanel, IconButton, LoadingLine } from "@/features/design-system"
import { moduleLoader, useModule } from "@/lib/moduleLoader"
import type { WorkspaceStore } from "../workbench/workspaceStore"

export type HistorySelection = { fileId: string; version: number }
const HistoryContext = createContext<((path: string, selected?: HistorySelection) => void) | null>(null)
const historyView = moduleLoader(() => import("./FileHistoryView"))

export const useFileHistory = () => useContext(HistoryContext)

export type FileHistoryViewProps = {
  workspace: WorkspaceStore
  projectId: string
  path: string
  selected?: HistorySelection
  compact: boolean
  readOnly: string | null
  isDirty: (path: string) => boolean
  onClose: () => void
}

function HistorySurface({ path, ...props }: Omit<FileHistoryViewProps, "path"> & { path: string | null }) {
  const { module, error, retry } = useModule(historyView, true)
  if (module) return path === null ? <module.DeletedHistoryView {...props} /> : <module.FileHistoryView {...props} path={path} />
  return <div className={props.compact ? "fixed inset-x-0 bottom-0 z-50 h-[90svh]" : "fixed inset-y-0 right-0 z-50 w-[min(800px,100vw)]"}>
    <FloatingPanel role="dialog" aria-label="Version history" className="flex h-full flex-col overflow-hidden">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        <span className="text-sm font-semibold">Version history</span>
        <IconButton label="Close version history" className="ml-auto" onClick={props.onClose}><X /></IconButton>
      </div>
      {error ? <Banner tone="danger" action={<BannerAction onClick={retry}>Try again</BannerAction>}>Version history could not load.</Banner> : <LoadingLine label="Loading version history" />}
    </FloatingPanel>
  </div>
}

/** The entry stays small. History data and comparisons load only when opened. */
export function FileHistoryProvider({ children, workspace, enabled, deletedOpen, onCloseDeleted, ...props }: Omit<FileHistoryViewProps, "path" | "onClose" | "projectId"> & { children: ReactNode; enabled: boolean; deletedOpen: boolean; onCloseDeleted: () => void }) {
  const [opened, setOpened] = useState<{ path: string; selected?: HistorySelection } | null>(null)
  const open = useCallback((path: string, selected?: HistorySelection) => setOpened({ path, selected }), [])
  const path = opened?.path ?? null
  return <HistoryContext value={enabled && workspace.projectId ? open : null}>
    {children}
    {enabled && workspace.projectId && (deletedOpen || path !== null) && <HistorySurface key={`${workspace.persistenceKey}:${deletedOpen ? "deleted-files" : "file/" + path}`} {...props} workspace={workspace} projectId={workspace.projectId} path={deletedOpen ? null : path} selected={deletedOpen ? undefined : opened?.selected} onClose={deletedOpen ? onCloseDeleted : () => setOpened(null)} />}
  </HistoryContext>
}
