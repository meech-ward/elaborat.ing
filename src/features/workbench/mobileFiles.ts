import { useLayoutEffect, useRef } from "react"
import * as z from "zod/mini"
import { observeMobileWorkspaceInput } from "./mobileWorkspaceInput"
import { kindForPath } from "./session"

const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("probe") }),
  z.object({ action: z.literal("open"), key: z.uuid(), path: z.string().check(z.maxLength(1024)) }),
  z.object({ action: z.literal("search"), key: z.uuid(), query: z.string().check(z.maxLength(200)), offset: z.int().check(z.nonnegative()) }),
])
const pageSize = 32

/** The switcher scans only names already in the explorer. Keep at most one page. */
function mobileFilePage(paths: Iterable<string>, query: string, offset: number) {
  const needle = query.trim().toLowerCase()
  const rows = []
  let total = 0
  for (const path of paths) {
    if (!path.toLowerCase().includes(needle)) continue
    if (total >= offset && rows.length < pageSize) rows.push({ path, kind: kindForPath(path) })
    total++
  }
  return { rows, total }
}

type Scope = { key: string; projectId: string; route: string }
type Inventory = { visible: string[]; drafts: string[]; open: (path: string) => void }

export function answerMobileFiles(raw: unknown, scope: Scope, inventory: Inventory) {
  const parsed = request.safeParse(raw)
  if (!parsed.success) return null
  const data = parsed.data
  if (data.action === "probe") return scope
  if (data.key !== scope.key) return null
  const { visible, drafts, open } = inventory
  if (data.action === "open") {
    if (!visible.includes(data.path) && !drafts.includes(data.path)) return null
    open(data.path)
    return true
  }
  // A pending tab with no saved file is already visible in the explorer.
  function *paths() { yield* visible; yield* drafts }
  return mobileFilePage(paths(), data.query, data.offset)
}

export function useMobileFiles(enabled: boolean, projectId: string, href: string, visible: string[], drafts: string[], open: (path: string) => void) {
  const names = useRef({ visible, drafts, open })
  useLayoutEffect(() => { names.current = { visible, drafts, open } }, [visible, drafts, open])
  useLayoutEffect(() => {
    if (!enabled || window !== window.top || !navigator.userAgent.includes("ElaboratingMobile/")) return
    const route = location.pathname
    let scope: Scope | null = null
    const input = observeMobileWorkspaceInput("files", () => update())
    function update(checkNow = false) {
      const available = input.allows(checkNow)
      if (available === Boolean(scope)) return
      scope = available ? { key: crypto.randomUUID(), route, projectId } : null
      window.dispatchEvent(new Event("elaborating:file-availability:v1"))
    }
    const handle = (event: Event) => {
      if (location.pathname !== route || !(event instanceof CustomEvent) || typeof event.detail?.reply !== "function") return
      update(event.detail.action === "probe" || event.detail.action === "open")
      event.detail.reply(scope ? answerMobileFiles(event.detail, scope, names.current) : null)
    }
    window.addEventListener("elaborating:file-request:v1", handle)
    update()
    return () => {
      input.dispose()
      window.removeEventListener("elaborating:file-request:v1", handle)
      window.dispatchEvent(new Event("elaborating:file-availability:v1"))
    }
  }, [enabled, projectId, href])
}
