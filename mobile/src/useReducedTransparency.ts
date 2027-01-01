import { useEffect, useState } from "react"
import { AccessibilityInfo, Platform } from "react-native"

/** Older iOS WebViews do not expose this system preference through CSS. */
export function useReducedTransparency() {
  const [reduced, setReduced] = useState<boolean | null>(null)
  useEffect(() => {
    if (Platform.OS !== "ios") return
    let active = true, changed = false
    const subscription = AccessibilityInfo.addEventListener("reduceTransparencyChanged", value => {
      changed = true
      if (active) setReduced(value)
    })
    void AccessibilityInfo.isReduceTransparencyEnabled().then(value => {
      // A live setting change wins over a pending initial query.
      if (active && !changed) setReduced(value)
    }).catch(() => { /* Keep the browser's CSS preference when native lookup is unavailable. */ })
    return () => { active = false; subscription.remove() }
  }, [])
  return reduced
}
