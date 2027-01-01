import { useEffect, useState } from "react"
import type { ChromeInsets } from "../../shared/mobileChrome"
import { requireOptionalNativeModule } from "expo"
import { Platform } from "react-native"

const systemBars = Platform.OS === "android"
  ? requireOptionalNativeModule<{ setImmersive(value: boolean): Promise<void>; observeGeometry?(): Promise<void>; addListener?(event: "onGeometry", receive: (geometry: ChromeInsets) => void): { remove(): void } }>("WorkspaceNavigation") : null

export function setImmersive(value: boolean) {
  // A prior shell retains its system controls. Never assume a new binary API.
  return systemBars?.setImmersive(value) ?? Promise.resolve()
}

export function useAndroidGeometry() {
  const [geometry, setGeometry] = useState<ChromeInsets | null>(null)
  useEffect(() => {
    const subscription = systemBars?.addListener?.("onGeometry", setGeometry)
    void systemBars?.observeGeometry?.().catch(() => {})
    return () => subscription?.remove()
  }, [])
  return geometry
}
