import { useEffect } from "react"

/** The browser asks before the page goes while `unsent`: text that is only in this page until it is sent. */
export function useAskBeforeLeaving(unsent: boolean) {
  useEffect(() => {
    if (!unsent) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", ask)
    return () => window.removeEventListener("beforeunload", ask)
  }, [unsent])
}
