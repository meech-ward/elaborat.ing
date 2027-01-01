import type { LibraryCommand, LibraryPage } from "../../shared/libraryContract"
import { libraryCommandScript, readLibraryReport } from "./libraryBridge"

type Action = LibraryCommand extends infer C ? C extends LibraryCommand ? Omit<C, "scope" | "id"> : never : never
type View = { page: LibraryPage | null; active: boolean; hidden: boolean; busy: boolean; uncertain: boolean; error: string | null }
const empty: View = { page: null, active: false, hidden: false, busy: false, uncertain: false, error: null }

export function createLibrarySession(origin: string, capability: string, inject: (js: string) => void, uuid: () => string) {
  const listeners = new Set<() => void>()
  let view = empty
  let pending: LibraryCommand | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  function publish(next: View) {
    view = next
    for (const listener of listeners) listener()
  }
  function reset() {
    clearTimeout(timer)
    pending = null
    if (view !== empty) publish(empty)
  }
  function dispatch(command: LibraryCommand) {
    if (command.action !== "search") {
      pending = command
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (pending === command) publish({ ...view, busy: false, uncertain: true, error: "The library hasn’t answered. Check the request again." })
      }, 12_000)
      publish({ ...view, busy: true, uncertain: false, error: null })
    }
    inject(libraryCommandScript(origin, capability, command))
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot: () => view,
    reset,
    fullLibrary() { publish({ ...view, hidden: true }) },
    open() { if (view.page) publish({ ...view, hidden: false }) },
    action(scope: string, action: Action) {
      if (!view.active || view.page?.scope !== scope || pending || view.hidden) return
      dispatch({ ...action, scope, id: uuid() })
    },
    retry() { if (pending && view.uncertain) dispatch(pending) },
    receive(url: string, raw: string) {
      const data = readLibraryReport(origin, capability, url, raw)
      if (!data) return false
      if (data.type === "library-state") {
        if (!data.page) {
          const path = new URL(url).pathname
          if (view.page?.identity && (path.startsWith("/projects/") || path === "/search")) {
            clearTimeout(timer)
            pending = null
            publish({ ...view, active: false, busy: false, uncertain: false, error: null })
          } else reset()
        }
        else if (data.page.scope === view.page?.scope) publish({ ...view, page: data.page, active: true })
        else {
          clearTimeout(timer)
          pending = null
          publish({ ...empty, page: data.page, active: true })
        }
      } else if (pending?.scope === data.scope && pending.id === data.id) {
        pending = null
        clearTimeout(timer)
        publish({ ...view, busy: false, uncertain: false, error: data.result.ok ? null : data.result.error })
      }
      return true
    },
  }
}
