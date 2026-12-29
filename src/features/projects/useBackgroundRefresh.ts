import { useEffect } from "react"
import type { ProjectLibrary } from "@/features/project-storage/library"
import { sendLeftText } from "@/features/project-storage/openText"
import { fileStoreFor } from "./account"
import { MOBILE_FOREGROUND } from "../../../shared/mobileLifecycle"
import { askAgainSoon } from "./askAgain"

const INTERVAL_MS = 60_000

/**
 * Keep the project list current and send changes waiting on this device: now,
 * when the window regains focus or the connection returns, and every minute.
 * After a request that got no answer it asks again sooner.
 * With `invitations`, the account's invitations are kept current too.
 */
export function useBackgroundRefresh(library: ProjectLibrary, onError: (message: string) => void, { invitations = false } = {}) {
  useEffect(() => {
    const refresh = () => {
      library
        .refresh()
        .then(() => (invitations && !library.getState().offline ? library.refreshInvitations() : undefined))
        .then(() => (library.getState().offline ? undefined : library.syncWaiting()))
        .then(async () => {
          if (library.getState().offline) return
          // What cannot be sent now stays on this device, and is tried again.
          const sent = await sendLeftText(library.partition, (id) => fileStoreFor(library, id)).catch(() => [])
          for (const projectId of sent) await library.syncProject(projectId)
        })
        .catch((error: unknown) => onError(error instanceof Error ? error.message : String(error)))
    }
    refresh()
    const timer = window.setInterval(refresh, INTERVAL_MS)
    const enough = askAgainSoon(library, refresh, INTERVAL_MS)
    window.addEventListener("online", refresh)
    window.addEventListener("focus", refresh)
    window.addEventListener(MOBILE_FOREGROUND, refresh)
    return () => {
      window.clearInterval(timer)
      enough()
      window.removeEventListener("online", refresh)
      window.removeEventListener("focus", refresh)
      window.removeEventListener(MOBILE_FOREGROUND, refresh)
    }
  }, [invitations, library, onError])
}
