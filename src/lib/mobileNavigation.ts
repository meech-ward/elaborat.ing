import type { AnyRouter } from "@tanstack/react-router"
import { withDepartureGuards } from "@/features/auth/useAuth"
import { MOBILE_BACKGROUND } from "../../shared/mobileLifecycle"

type NavigationPage = EventTarget & {
  readonly top: object | null
  readonly location: Pick<Location, "origin" | "pathname" | "search" | "assign" | "reload">
  readonly history: Pick<History, "state" | "replaceState">
  alert(message: string): void
}

/** Native actions enter the same router and project departure guards as web actions. */
export function installMobileNavigation(router: Pick<AnyRouter, "navigate">, page: NavigationPage = window) {
  let replacing = false
  page.addEventListener(MOBILE_BACKGROUND, () => {
    // Editors keep their own draft recovery; flush settled edits before iOS suspends WebKit.
    void withDepartureGuards(async () => {}).catch(() => {
      // A rendered edit can still be in progress. It stays mounted and its regular draft write continues.
    })
  })
  page.addEventListener("elaborating:navigate:v1", (event) => {
    if (!(event instanceof CustomEvent) || page !== page.top) return
    const detail: unknown = event.detail
    if (!detail || typeof detail !== "object" || !("action" in detail)) return
    let target: URL | undefined
    if (detail.action === "open" && "url" in detail && typeof detail.url === "string") {
      try { target = new URL(detail.url) } catch { return }
      if (target.origin !== page.location.origin || target.username || target.password || target.pathname.startsWith("//")) return
    } else if (detail.action !== "reload") return
    event.preventDefault()
    if (replacing) return
    // Supabase reads a sign-in or recovery response on document initialization.
    if (target && !["/sign-in", "/update-password"].includes(target.pathname)) {
      // The first route may still be loading before RouterProvider subscribes
      // to history. navigate also starts the route load in that interval.
      void router.navigate({ href: target.pathname + target.search + target.hash })
      return
    }
    replacing = true
    void withDepartureGuards(async () => {
      if (!target) {
        page.location.reload()
        return
      }
      // Returning from the system browser can change only the fragment.
      // A hash change alone skips Supabase initialization. Replace this entry
      // before reloading so Back cannot replay the provider response.
      const fragment = new URLSearchParams(target.hash.slice(1))
      if (target.pathname === page.location.pathname && target.search === page.location.search &&
        (fragment.has("access_token") || fragment.has("error"))) {
        page.history.replaceState(page.history.state, "", target.href)
        page.location.reload()
      } else {
        page.location.assign(target.href)
      }
    }).catch(() => {
      page.alert("Your edits are still open. Finish or save them before leaving this page.")
    }).finally(() => { replacing = false })
  })
}
