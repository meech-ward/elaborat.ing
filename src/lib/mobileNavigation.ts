import { withDepartureGuards } from "@/features/auth/useAuth"
import { MOBILE_BACKGROUND } from "../../shared/mobileLifecycle"

/** Native actions enter the same router and project departure guards as web actions. */
export function installMobileNavigation(push: (path: string) => void) {
  let replacing = false
  window.addEventListener(MOBILE_BACKGROUND, () => {
    // Editors keep their own draft recovery; flush settled edits before iOS suspends WebKit.
    void withDepartureGuards(async () => {}).catch(() => {
      // A rendered edit can still be in progress. It stays mounted and its regular draft write continues.
    })
  })
  window.addEventListener("elaborating:navigate:v1", (event) => {
    if (!(event instanceof CustomEvent) || window !== window.top) return
    const detail: unknown = event.detail
    if (!detail || typeof detail !== "object" || !("action" in detail)) return
    let target: URL | undefined
    if (detail.action === "open" && "url" in detail && typeof detail.url === "string") {
      try { target = new URL(detail.url) } catch { return }
      if (target.origin !== location.origin || target.username || target.password || target.pathname.startsWith("//")) return
    } else if (detail.action !== "reload") return
    event.preventDefault()
    if (replacing) return
    // Supabase reads a sign-in or recovery response on document initialization.
    if (target && !["/sign-in", "/update-password"].includes(target.pathname)) {
      push(target.pathname + target.search + target.hash)
      return
    }
    replacing = true
    void withDepartureGuards(async () => {
      if (target) location.assign(target.href)
      else location.reload()
    }).catch(() => {
      window.alert("Your edits are still open. Finish or save them before leaving this page.")
    }).finally(() => { replacing = false })
  })
}
