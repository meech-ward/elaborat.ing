import { useLayoutEffect, useRef } from "react"
import type { installLibraryHome, LibraryHome, LibraryHomeState } from "./mobileLibrary"

// Presentation state only. A different account replaces it; every mount still
// receives a fresh command scope, so hidden or old controls cannot act.
let retained: { account: string; state: LibraryHomeState } | undefined

/** The bridge is fetched only for the installed app's main library route. */
export function useMobileLibrary(home: LibraryHome | null, identity: string | null, presentationIdentity = identity) {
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
    void import("./mobileLibrary").then(({ installLibraryHome, createLibraryHomeState }) => {
      if (active && atHome()) {
        const account = presentationIdentity ?? identity
        if (retained?.account !== account) retained = { account, state: createLibraryHomeState() }
        installed.current = installLibraryHome(window, () => value.current!, atHome, retained.state)
      }
    }).catch(() => { /* The shared library stays available when a new chunk cannot load offline. */ })
    return () => {
      active = false
      installed.current?.dispose()
      installed.current = undefined
    }
  }, [identity, presentationIdentity])
}
