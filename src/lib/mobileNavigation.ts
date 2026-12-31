import type { AnyRouter } from "@tanstack/react-router"
import { withDepartureGuards } from "@/features/auth/useAuth"
import { loadClient } from "./supabase/client"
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
  let background: Promise<void> | undefined
  page.addEventListener(MOBILE_BACKGROUND, () => {
    if (background || replacing) return
    // Editors keep their own draft recovery; flush settled edits before iOS suspends WebKit.
    background = withDepartureGuards(async () => {}).catch(() => {
      // A rendered edit can still be in progress. It stays mounted and its regular draft write continues.
    }).finally(() => { background = undefined })
  })
  page.addEventListener("elaborating:navigate:v1", async (event) => {
    if (!(event instanceof CustomEvent) || page !== page.top) return
    const detail: unknown = event.detail
    if (!detail || typeof detail !== "object" || !("action" in detail)) return
    let target: URL | undefined
    if (detail.action === "open" && "url" in detail && typeof detail.url === "string") {
      try { target = new URL(detail.url) } catch { return }
      if (target.origin !== page.location.origin || target.username || target.password || target.pathname.startsWith("//")) return
    } else if (detail.action !== "reload") return
    event.preventDefault()
    // An app link can return before the background save releases the project.
    // Wait for that release, then check the current edits again as usual.
    const request = target?.pathname === "/" && "request" in detail && typeof detail.request === "string" ? detail.request : undefined
    const refused = () => {
      if (request) page.dispatchEvent(new CustomEvent("elaborating:departure-refused:v1", {
        detail: { request, reason: "Couldn’t leave this project. Check your edits and try again." },
      }))
    }
    while (background) await background
    if (replacing) return refused()
    // Supabase reads a sign-in or recovery response on document initialization.
    if (target && !["/sign-in", "/update-password"].includes(target.pathname)) {
      // The first route may still be loading before RouterProvider subscribes
      // to history. navigate also starts the route load in that interval.
      // Leaving a cold app link for Home should not put the link behind
      // Home again. A regular link still creates a new visit.
      const replace = target.href === page.location.origin + "/" && "replace" in detail && detail.replace === true
      // A blocked navigation can resolve without committing a history entry.
      // Carry the request to the blocker and the committed route separately.
      const href = target.pathname + target.search + target.hash
      if (request) {
        try {
          await router.navigate({ href, replace, state: previous => ({ ...previous, nativeDeparture: request }) })
        } catch { refused() }
      } else void router.navigate({ href, replace })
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
        // Let the outgoing client read the original URL before exposing the
        // response. A failed module load can still recover on the fresh page.
        await loadClient().catch(() => undefined)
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
