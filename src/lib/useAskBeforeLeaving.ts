import { useEffect } from "react"

const ask = (event: BeforeUnloadEvent) => event.preventDefault()
/** How many parts of the page hold unsent text. One listener serves them all: the React Compiler would make it one anyway, which the first to be done would then take away. */
let unsentParts = 0

/** The browser asks before the page goes while `unsent`: text that is only in this page until it is sent. */
export function useAskBeforeLeaving(unsent: boolean) {
  useEffect(() => {
    if (!unsent) return
    if (unsentParts++ === 0) window.addEventListener("beforeunload", ask)
    return () => {
      if (--unsentParts === 0) window.removeEventListener("beforeunload", ask)
    }
  }, [unsent])
}
