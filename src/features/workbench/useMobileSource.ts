import { useLayoutEffect, useRef } from "react"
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
    void import("./mobileSource").then(({ installMobileSource }) => {
      if (!disposed) installed.current = installMobileSource(window, () => source.current(), () => location.pathname)
    }).catch(() => { /* The existing source view stays available. */ })
    return () => {
      disposed = true
      installed.current?.dispose()
      installed.current = null
    }
  }, [active])
}
