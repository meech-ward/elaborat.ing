import { useId, useLayoutEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import type { ProjectLibrary } from "@/features/project-storage/library"
import { RemoteError } from "@/features/project-storage/remote"
import { versionOpenNotes } from "@/features/collaboration/openVersions"
import { downloadBlob } from "@/features/workbench/download"
import { workspacePersistenceKey } from "@/features/workbench/workspaceStore"
import { fileStoreFor } from "./account"

type Snapshot = Awaited<ReturnType<ReturnType<typeof fileStoreFor>["snapshot"]>>

/** A project with nothing saved in it: told as a notice, since nothing went wrong. */
class NothingToDownload extends Error {}

/** Builds the .zip; the archive code (with fflate) loads on the first download. */
async function save(snapshot: Snapshot, title: string, drafts: boolean, signal: AbortSignal) {
  const { filesToDownload, zipName, zipProject } = await import("./projectArchive")
  if (signal.aborted) return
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

/**
 * Download a project as a .zip, built on this device from its copy there, so
 * it works offline. A project not on this device yet is downloaded first
 * (that needs a connection). When files have unsaved changes, a dialog asks
 * whether to include them; otherwise the download starts at once.
 */
export function useProjectDownload(library: ProjectLibrary, onError: (message: string) => void, onNotice: (message: string) => void) {
  const [asking, setAsking] = useState<{ title: string; snapshot: Snapshot; signal: AbortSignal; library: ProjectLibrary } | null>(null)
  const lifetime = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    lifetime.current = new AbortController()
    function invalidate() {
      lifetime.current?.abort()
      lifetime.current = new AbortController()
      setAsking(null)
    }
    window.addEventListener("elaborating:export-invalidated:v1", invalidate)
    return () => {
      window.removeEventListener("elaborating:export-invalidated:v1", invalidate)
      lifetime.current?.abort()
      lifetime.current = null
    }
  }, [library])
  const report = (cause: unknown) => {
    if (cause instanceof NothingToDownload) onNotice(cause.message)
    else onError(`Not downloaded: ${cause instanceof Error ? cause.message : String(cause)}`)
  }

  const start = async (projectId: string, title: string) => {
    const signal = lifetime.current?.signal
    if (!signal) return
    try {
      // What people type in live notes is in the saved copies first.
      const store = fileStoreFor(library, projectId)
      const live = await versionOpenNotes(workspacePersistenceKey(library.partition, projectId))
      if (live.asked) await library.syncProject(projectId)
      const snapshot = await prepareProjectDownload(signal, () => library.openComplete(projectId), () => store.snapshot())
      if (signal.aborted) return
      if (snapshot.files.some((file) => file.draft !== null)) setAsking({ title, snapshot, signal, library })
      else await save(snapshot, title, false, signal)
      if (live.left && !signal.aborted) onNotice(`${live.left === 1 ? "1 open note has" : `${live.left} open notes have`} changes that are not saved yet. The download has the saved text without them.`)
    } catch (cause) {
      if (!signal.aborted) report(cause)
    }
  }

  const dialog = asking?.library === library ? (
    <DownloadDialog
      title={asking.title}
      drafts={asking.snapshot.files.filter((file) => file.draft !== null).length}
      onDownload={(drafts) => {
        setAsking(null)
        save(asking.snapshot, asking.title, drafts, asking.signal).catch(cause => { if (!asking.signal.aborted) report(cause) })
      }}
      onClose={() => setAsking(null)}
    />
  ) : null
  return { start, dialog }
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
