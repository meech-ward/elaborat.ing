import { useEffect, useRef, useState } from "react"

/**
 * A part of the app that loads in its own chunk the first time it is needed
 * (the code editor, the rendered note, the compare view). It loads once; a
 * failed load (a file missing after a deploy, or no connection before the
 * service worker has cached it) is let go, so the next use tries again. Only
 * Firefox then asks for a script again (`loadPageAgain`).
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
  /** The stylesheets that did not load with this part, which it does not show without. */
  const styles = new Set<string>()
  const start = () => {
    if (loading) return loading
    const before = new Set(failedStyles.keys())
    loading = (failedStyles.size || askedAgain.size ? loadStylesAgain(styles).then(load) : load()).then(
      (value) => {
        module = value
        return value
      },
      (error: unknown) => {
        loading = null
        for (const href of failedStyles.keys()) if (!before.has(href)) styles.add(href)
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

/**
 * For a part that loads by itself, with nobody to press Try again: when it did
 * not download, asks for it under another address, since Chromium and Safari
 * answer the first one from their memory of the failure.
 */
export function importAgain<T>(load: () => Promise<T>): () => Promise<T> {
  let failures = 0
  return () => load().catch((error: unknown) => {
    const address = /https?:\/\/[^\s?]+\.js/.exec(error instanceof Error ? error.message : "")?.[0]
    // The first time it is the network that failed. Its next try is what this is for.
    if (!failures++ || !address?.startsWith(`${window.origin}${import.meta.env.BASE_URL}`)) throw error
    return import(/* @vite-ignore */ `${address}?again=${failures}`) as Promise<T>
  })
}

/**
 * The app's own stylesheets that did not load, by address. Vite asks for each
 * only once, and then shows a part that needs it without it, so the next part
 * to load asks again first. One that a note's author or a browser extension
 * links to is theirs: no part needs it, and a note's frame may not load any.
 */
const failedStyles = new Map<string, HTMLLinkElement>()
if (typeof window !== "undefined") {
  window.addEventListener("error", ({ target }) => {
    if (target instanceof HTMLLinkElement && target.rel === "stylesheet" && target.href.startsWith(`${window.origin}${import.meta.env.BASE_URL}assets/`)) failedStyles.set(target.href, target)
  }, true)
}

/** The stylesheets asked for again now, for every part that starts to load meanwhile. */
const askedAgain = new Map<string, Promise<void>>()
/** Fails when one of `needed` still does not load. Any other is another part's: this one opens without it. */
async function loadStylesAgain(needed: ReadonlySet<string>): Promise<void> {
  for (const [href, link] of failedStyles) {
    const again = link.cloneNode() as HTMLLinkElement
    askedAgain.set(href, new Promise<void>((resolve, reject) => {
      again.onload = () => resolve()
      again.onerror = () => reject(new Error(`Unable to preload CSS for ${href}`))
    }).finally(() => askedAgain.delete(href)))
    failedStyles.delete(href)
    link.replaceWith(again)
  }
  await Promise.all([...askedAgain].map(([href, asked]) => needed.has(href) ? asked : asked.catch(() => {})))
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
/** How Firefox, Chromium and Safari say a module did not load, and Vite that its stylesheet did not. */
const MODULE_NOT_LOADED = /dynamically imported module|Importing a module script failed|Unable to preload CSS/
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    leaving = true
  })
  window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason
    if (leaving && MODULE_NOT_LOADED.test(reason instanceof Error ? reason.message : String(reason))) event.preventDefault()
  })
  const stayed = () => {
    if (!leaving) return
    leaving = false
    for (const again of onReturn) again()
    onReturn.clear()
  }
  window.addEventListener("pointerdown", stayed, true)
  window.addEventListener("keydown", stayed, true)
  window.addEventListener("pageshow", stayed)
}

/** Whether the app answers within a few seconds, asked once for everyone who wants to know. */
let reaching: Promise<boolean> | null = null
function reached(): Promise<boolean> {
  reaching ??= fetch(import.meta.env.BASE_URL, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(5_000) })
    .then((answer) => answer.ok, () => false)
    .finally(() => { reaching = null })
  return reaching
}

/**
 * Chromium and Safari remember until the page loads again that a module did
 * not load, and answer from that. So once Try again has failed too, the page
 * loads again, if the app can be reached and the person still wants the part.
 * What was typed in a file is kept on this device, and the browser asks first
 * when something is not stored yet, as with a comment being written.
 */
export async function loadPageAgain(wanted?: AbortSignal) {
  // Not in a frame: a note's is replaced by the app, a chat's belongs to the chat.
  if (window !== window.top) return
  if (await reached() && !wanted?.aborted) window.location.reload()
}

/**
 * The loader's module once `wanted` (at once when it is already loaded), or
 * why it could not load and a way to try again.
 */
export function useModule<T extends object>(loader: ModuleLoader<T>, wanted: boolean, active = true): { module: T | null; error: string | null; retry: () => void } {
  const [state, setState] = useState<{ module: T | null; error: string | null; attempt: number }>(() => ({ module: loader.loaded(), error: null, attempt: 0 }))
  const { module, attempt } = state
  // One press authorizes one retry, even if the panel is later reopened.
  const retryRequested = useRef(false)
  // Finish an in-flight download for a background tab, but after a failure
  // let returning to it start a new attempt without reloading the page.
  const load = wanted && (active || !state.error)
  useEffect(() => {
    const pressed = retryRequested.current
    retryRequested.current = false
    if (!load || module) return
    /** Aborted once this attempt is no longer the one on screen. */
    const control = new AbortController()
    const again = () => setState((current) => ({ ...current, attempt: current.attempt + 1 }))
    loader.load().then(
      (loaded) => {
        if (!control.signal.aborted) setState((current) => ({ ...current, module: loaded, error: null }))
      },
      (error: unknown) => {
        if (control.signal.aborted) return
        if (leaving) {
          onReturn.add(again)
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        setState((current) => ({ ...current, error: message }))
        if (pressed && MODULE_NOT_LOADED.test(message)) void loadPageAgain(control.signal)
      },
    )
    return () => {
      control.abort()
      onReturn.delete(again)
    }
  }, [attempt, loader, module, load])
  return {
    module,
    error: state.error,
    retry: () => {
      retryRequested.current = true
      setState((current) => ({ ...current, error: null, attempt: current.attempt + 1 }))
    },
  }
}
