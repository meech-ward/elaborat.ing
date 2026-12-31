import { useId, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import type { ProjectLibrary } from "@/features/project-storage/library"
import { letTextArrive } from "@/features/project-storage/openText"
import { RemoteError } from "@/features/project-storage/remote"
import { versionOpenNotes } from "@/features/collaboration/openVersions"
import { downloadBlob } from "@/features/workbench/download"
import { workspacePersistenceKey } from "@/features/workbench/workspaceStore"
import { fileStoreFor } from "./account"
import { filesToDownload, zipName, zipProject } from "./projectArchive"

type Snapshot = Awaited<ReturnType<ReturnType<typeof fileStoreFor>["snapshot"]>>

/** A project with nothing saved in it: told as a notice, since nothing went wrong. */
class NothingToDownload extends Error {}

function save(snapshot: Snapshot, title: string, drafts: boolean) {
  const files = filesToDownload(snapshot.files, drafts)
  if (files.length === 0 && snapshot.folders.length === 0) throw new NothingToDownload("Nothing to download: this project has no saved files or folders yet.")
  const zip = zipProject(files, snapshot.folders)
  downloadBlob(new Blob([zip], { type: "application/zip" }), zipName(title))
}

/** Open and snapshot belong to the same mounted account as the eventual handoff. */
export async function prepareProjectDownload(signal: AbortSignal, open: () => Promise<boolean>, read: () => Promise<Snapshot>) {
  let found: boolean
  try { found = await open() } catch (cause) {
    if (cause instanceof RemoteError && cause.kind === "network") throw new Error("This project is not on this device yet, and downloading it needs a connection.")
    throw cause
  }
  signal.throwIfAborted()
  if (!found) throw new Error("This project is not on this device or the server.")
  const snapshot = await read()
  signal.throwIfAborted()
  return snapshot
}

/** Opens the project on this device, then saves its .zip, or asks first about unsaved changes. */
export async function downloadProject({ library, projectId, title, signal, onError, onNotice, ask }: {
  library: ProjectLibrary
  projectId: string
  title: string
  /** Aborted when the page or its account is left. */
  signal: AbortSignal
  onError: (message: string) => void
  onNotice: (message: string) => void
  /** Puts the question on screen, or takes it away. */
  ask: (dialog: ReactNode) => void
}) {
  if (signal.aborted) return
  const attempt = async (work: () => void | Promise<void>) => {
    try {
      await work()
    } catch (cause) {
      if (signal.aborted) return
      if (cause instanceof NothingToDownload) onNotice(cause.message)
      else onError(`Not downloaded: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  await attempt(async () => {
    // What people type in live notes is in the saved copies first.
    const store = fileStoreFor(library, projectId)
    const live = await versionOpenNotes(workspacePersistenceKey(library.partition, projectId))
    if (live) await library.syncProject(projectId)
    await letTextArrive(workspacePersistenceKey(library.partition, projectId))
    const snapshot = await prepareProjectDownload(signal, () => library.openComplete(projectId), () => store.snapshot())
    const drafts = snapshot.files.filter((file) => file.draft !== null).length
    if (!drafts) return save(snapshot, title, false)
    ask(
      <DownloadDialog
        title={title}
        drafts={drafts}
        onDownload={(include) => {
          ask(null)
          void attempt(() => save(snapshot, title, include))
        }}
        onClose={() => ask(null)}
      />,
    )
  })
}

/** Asks whether a download includes the unsaved changes on this device; it leaves them out unless asked. */
function DownloadDialog({ title, drafts, onDownload, onClose }: {
  title: string
  /** Files with unsaved changes. */
  drafts: number
  onDownload: (includeDrafts: boolean) => void
  onClose: () => void
}) {
  const [include, setInclude] = useState(false)
  const switchId = useId()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            onDownload(include)
          }}
        >
          <DialogHeader>
            <DialogTitle>Download {title}</DialogTitle>
            <DialogDescription>
              {drafts === 1 ? "1 file has unsaved changes." : `${drafts} files have unsaved changes.`} The .zip has the saved copies unless you
              include them.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor={switchId}>Include unsaved changes</Label>
            <Switch id={switchId} checked={include} onCheckedChange={setInclude} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Download</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
