import { useEffect, useState } from "react"

/**
 * A part of the app that loads in its own chunk the first time it is needed
 * (the code editor, the rendered note, the compare view). It loads once; a
 * failed load (a file missing after a deploy, or no connection before the
 * service worker has cached it) is let go, so the next use tries again. Only
 * Firefox then asks for the file again (`loadPageAgain`).
 */
export type ModuleLoader<T> = {
  load(): Promise<T>
  /** Start loading without waiting, for example when the pointer reaches the button that shows it. */
  preload(): void
  /** The module when it has loaded, or null. */
  loaded(): T | null
}

export function moduleLoader<T extends object>(load: () => Promise<T>): ModuleLoader<T> {
  let loading: Promise<T> | null = null
  let module: T | null = null
  const start = () => {
    loading ??= load().then(
      (value) => {
        module = value
        return value
      },
      (error: unknown) => {
        loading = null
        throw error
      },
    )
    return loading
  }
  return {
    load: start,
    preload: () => {
      start().catch(() => {})
    },
    loaded: () => module,
  }
}

// As the page starts to leave for another document (a reload, another
// address, a link to another site), Firefox stops its downloads, and a module
// still loading fails while the page is on screen. That failure is not shown:
// the page is on its way out. Nor is it an error when code that does not catch
// it imported the module, such as the code editor's highlighting or the
// drawing's file dialogs. A page the person uses again (they chose to stay)
// shows failures again, and one that comes back from the back-forward cache
// asks again for what failed as it left.
let leaving = false
const onReturn = new Set<() => void>()
/** How Firefox, Chromium and Safari say a module did not load. */
const MODULE_NOT_LOADED = /dynamically imported module|Importing a module script failed/
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    leaving = true
  })
  window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason
    if (leaving && MODULE_NOT_LOADED.test(reason instanceof Error ? reason.message : String(reason))) event.preventDefault()
  })
  const stayed = () => {
    leaving = false
  }
  window.addEventListener("pointerdown", stayed, true)
  window.addEventListener("keydown", stayed, true)
  window.addEventListener("pageshow", () => {
    stayed()
    for (const again of onReturn) again()
    onReturn.clear()
  })
}

/**
 * Chromium and Safari remember until the page loads again that a module did
 * not load, and answer from that. So once Try again has failed too, the page
 * loads again, if the app can be reached. What was typed is kept on this
 * device, and the browser asks first when it is not stored yet.
 */
async function loadPageAgain() {
  // Not in a frame: a note's is replaced by the app, a chat's belongs to the chat.
  if (window !== window.top) return
  const reached = await fetch(import.meta.env.BASE_URL, { method: "HEAD", cache: "no-store" }).then((answer) => answer.ok, () => false)
  if (reached) window.location.reload()
}

/**
 * The loader's module once `wanted` (at once when it is already loaded), or
 * why it could not load and a way to try again.
 */
export function useModule<T extends object>(loader: ModuleLoader<T>, wanted: boolean): { module: T | null; error: string | null; retry: () => void } {
  const [state, setState] = useState<{ module: T | null; error: string | null; attempt: number; pressed: number | null }>(() => ({ module: loader.loaded(), error: null, attempt: 0, pressed: null }))
  const { module, attempt } = state
  /** Whether this attempt is one the person asked for with Try again. */
  const pressed = state.pressed === attempt
  useEffect(() => {
    if (!wanted || module) return
    let alive = true
    const again = () => setState((current) => ({ ...current, attempt: current.attempt + 1 }))
    loader.load().then(
      (loaded) => {
        if (alive) setState((current) => ({ ...current, module: loaded, error: null }))
      },
      (error: unknown) => {
        if (!alive) return
        if (leaving) {
          onReturn.add(again)
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        setState((current) => ({ ...current, error: message }))
        if (pressed && MODULE_NOT_LOADED.test(message)) void loadPageAgain()
      },
    )
    return () => {
      alive = false
      onReturn.delete(again)
    }
  }, [attempt, loader, module, pressed, wanted])
  return {
    module,
    error: state.error,
    retry: () => setState((current) => ({ ...current, error: null, attempt: current.attempt + 1, pressed: current.attempt + 1 })),
  }
}
