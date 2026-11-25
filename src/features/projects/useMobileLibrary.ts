import { useLayoutEffect, useRef } from "react"
import type { installLibraryHome, LibraryHome } from "./mobileLibrary"

/** The bridge is fetched only for the installed app's main library route. */
export function useMobileLibrary(home: LibraryHome | null, identity: string | null) {
  const value = useRef(home)
  const installed = useRef<ReturnType<typeof installLibraryHome> | undefined>(undefined)
  useLayoutEffect(() => {
    value.current = home
    installed.current?.publish()
  }, [home])
  useLayoutEffect(() => {
    if (!identity || window !== window.top || !navigator.userAgent.includes("ElaboratingMobile/")) return
    const atHome = () => location.pathname === "/" && !new URLSearchParams(location.search).has("category") && value.current !== null
    let active = true
    void import("./mobileLibrary").then(({ installLibraryHome }) => {
      if (active && atHome()) installed.current = installLibraryHome(window, () => value.current!, atHome)
    }).catch(() => { /* The shared library stays available when a new chunk cannot load offline. */ })
    return () => {
      active = false
      installed.current?.dispose()
      installed.current = undefined
    }
  }, [identity])
}
