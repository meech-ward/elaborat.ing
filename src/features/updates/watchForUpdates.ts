/** How often a page that stays open asks whether a new version was deployed. */
const HOUR = 60 * 60 * 1000

/**
 * Looks for a new version while the page stays open. The browser looks by
 * itself only as a page loads, and a project can stay open for days. A new
 * version installs behind the running one and waits for "Update ready"
 * (UpdateReady.tsx), so nothing here reloads the page.
 */
export function watchForUpdates(registration: Pick<ServiceWorkerRegistration, "installing" | "update">): void {
  let checked = Date.now()
  const check = () => {
    if (document.visibilityState !== "visible" || !navigator.onLine || registration.installing || Date.now() - checked < HOUR) return
    checked = Date.now()
    // The site could not be reached: the next check asks again.
    registration.update().catch(() => {})
  }
  window.setInterval(check, 5 * 60 * 1000)
  document.addEventListener("visibilitychange", check)
  window.addEventListener("online", check)
}
