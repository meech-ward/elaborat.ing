import { randomUUID } from "expo-crypto"
import { useEffect, useState, useSyncExternalStore } from "react"
import { createProjectBrowser } from "./projectBrowserSession"

export function useProjectBrowser(origin: string, capability: string, inject: (script: string) => void) {
  const [session] = useState(() => createProjectBrowser(origin, capability, inject, randomUUID))
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  useEffect(() => () => session.reset(), [session])
  return { ...session, ...view }
}
