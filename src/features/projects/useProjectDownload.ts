import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import type { ProjectLibrary } from "@/features/project-storage/library"
import { importAgain } from "@/lib/moduleLoader"

// The download, with the archive code and its dialog, loads the first time one
// is asked for, so it stays out of the first paint of the home and project pages.
const load = importAgain(() => import("./DownloadProject"))

/**
 * Download a project as a .zip, built on this device from its copy there, so
 * it works offline. A project not on this device yet is downloaded first
 * (that needs a connection). When files have unsaved changes, a dialog asks
 * whether to include them; otherwise the download starts at once.
 */
export function useProjectDownload(library: ProjectLibrary, onError: (message: string) => void, onNotice: (message: string) => void) {
  const [asking, setAsking] = useState<{ library: ProjectLibrary; dialog: ReactNode } | null>(null)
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

  const start = async (projectId: string, title: string) => {
    const signal = lifetime.current?.signal
    if (!signal) return
    const module = await load().catch(() => null)
    if (module) await module.downloadProject({ library, projectId, title, signal, onError, onNotice, ask: (dialog) => setAsking({ library, dialog }) })
    else if (!signal.aborted) onError("Not downloaded: part of the app could not load. Check your connection and try again.")
  }
  return { start, dialog: asking?.library === library ? asking.dialog : null }
}
