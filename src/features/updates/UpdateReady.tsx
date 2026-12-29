import { useRegisterSW } from "virtual:pwa-register/react"
import { Button } from "@/components/ui/button"
import { FloatingPanel } from "@/features/design-system"
import { watchForUpdates } from "./watchForUpdates"

/**
 * Registers the service worker and, once a new version of the app has
 * installed, shows "Update ready". The new version waits until the person
 * chooses it, and then this tab reloads into it. The app never reloads by
 * itself: when the update is chosen in another tab, this one keeps running
 * until the person chooses it here too.
 */
export function UpdateReady() {
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    // Start after load and reuse files already in the browser cache. Async
    // document reads can still be pending; the progressive-loading browser
    // check holds optional precache files to verify they do not gate reading.
    immediate: false,
    onRegisteredSW(_url, registration) {
      if (registration) watchForUpdates(registration)
    },
    // The new version was chosen, here or in another tab. Only the button below reloads.
    onNeedReload() {},
  })
  if (!needRefresh) return null
  return (
    // A small floating panel at the bottom right holding the button in the
    // callout's colours (accentSoft), as the library draws news to act on.
    <FloatingPanel render={<div role="status" />} className="app-update-ready fixed right-4 bottom-12 z-40 p-1.5">
      <Button
        variant="ghost"
        className="h-auto rounded-tile bg-accent-soft px-3 py-2.5 text-accent-soft-text hover:bg-accent-soft hover:text-accent-soft-text hover:underline active:bg-accent-soft"
        onClick={() => {
          void navigator.serviceWorker.getRegistration().then((registration) => {
            const waiting = registration?.waiting
            // Chosen in another tab already, so the new version is running.
            if (!waiting) return window.location.reload()
            // onNeedReload stays silent in a page that loaded before any
            // version was installed, so the reload waits for the version itself.
            waiting.addEventListener("statechange", () => {
              if (waiting.state === "activated") window.location.reload()
            })
            return updateServiceWorker()
          })
        }}
      >
        Update ready
      </Button>
    </FloatingPanel>
  )
}
