import { useLayoutEffect, useRef } from "react"
import { observeMobileWorkspaceInput } from "./mobileWorkspaceInput"
import type { MobileSourceDocument, installMobileSource } from "./mobileSource"

/** Load the versioned editor adapter only inside the installed app and only for the active file. */
export function useMobileSource(active: boolean, document: () => MobileSourceDocument | null) {
  const source = useRef(document)
  const installed = useRef<ReturnType<typeof installMobileSource> | null>(null)
  useLayoutEffect(() => {
    source.current = document
    installed.current?.refresh()
  })
  useLayoutEffect(() => {
    if (!active || window !== window.top || !navigator.userAgent.includes("ElaboratingMobile/")) return
    let disposed = false
    const input = observeMobileWorkspaceInput("source", () => installed.current?.refresh())
    void import("./mobileSource").then(({ installMobileSource }) => {
      if (!disposed) installed.current = installMobileSource(window, check => input.allows(check) ? source.current() : null, () => location.pathname)
    }).catch(() => { /* The existing source view stays available. */ })
    return () => {
      disposed = true
      input.dispose()
      installed.current?.dispose()
      installed.current = null
    }
  }, [active])
}
