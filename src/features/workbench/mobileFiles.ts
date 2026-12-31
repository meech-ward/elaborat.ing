import { useLayoutEffect, useMemo, useRef } from "react"
import * as z from "zod/mini"
import { observeMobileWorkspaceInput } from "./mobileWorkspaceInput"
import type { ProjectEntryKind, ProjectScope } from "../../../shared/projectBrowser"
import { actionRequests, fileActionHandler, type FileActions } from "./mobileFileActions"
import { projectPage } from "./projectBrowser"
import { kindForPath } from "./session"

const request = z.discriminatedUnion("action", [
  ...actionRequests,
  z.object({ action: z.literal("project"), key: z.uuid(), command: z.unknown() }),
  z.object({ action: z.literal("probe") }),
  z.object({ action: z.literal("retry-link"), key: z.uuid() }),
  z.object({ action: z.literal("create"), key: z.uuid(), folder: z.string().check(z.maxLength(1024)),
    kind: z.enum(["mdx", "drawing", "diagram", "folder"]), name: z.string().check(z.maxLength(1024)) }),
  z.object({ action: z.literal("browse"), priority: z.optional(z.array(z.string().check(z.maxLength(1024))).check(z.maxLength(100))), key: z.uuid(), folder: z.string().check(z.maxLength(1024)), query: z.string().check(z.maxLength(200)), offset: z.int().check(z.nonnegative()) }),
  z.object({ action: z.literal("keep-draft"), key: z.uuid(), path: z.string().check(z.maxLength(1024)) }),
  z.object({ action: z.literal("open"), key: z.uuid(), path: z.string().check(z.maxLength(1024)), request: z.optional(z.uuid()) }),
  z.object({ action: z.literal("cancel-open"), key: z.uuid(), request: z.uuid() }),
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

type Create = (target: { kind: ProjectEntryKind; dir: string }, name: string) => Promise<void>
type Inventory = {
  retryLink?: () => void
  project?: import("./mobileProject").ProjectContext
  keepDraft?: (path: string) => Promise<void>
  manage?: FileActions
  create?: Create
  directories?: string[]
  visible: string[]
  drafts: string[]
  open: (path: string) => void
  trackedOpen?: {
    start(path: string, request: string): Promise<boolean>
    cancel(request: string): void
  }
}

export function answerMobileFiles(raw: unknown, scope: ProjectScope, inventory: Inventory, perform = fileActionHandler()) {
  const parsed = request.safeParse(raw)
  if (!parsed.success) return null
  const data = parsed.data
  if (data.action === "probe") return scope
  if (data.key !== scope.key) return null
  if (data.action === "retry-link") {
    if (!scope.failedPath || !scope.openError || !inventory.retryLink) return null
    inventory.retryLink()
    return { ok: true }
  }
  const { visible, drafts, open } = inventory
  if (data.action === "project") {
    if (!inventory.project || !scope.access) return null
    const project = inventory.project
    return import("./mobileProject").then(({ runProjectCommand }) => runProjectCommand(scope.projectId, project, data.command))
      .catch((error: unknown) => ({ error: error instanceof Error ? error.message : "Couldn’t complete the request." }))
  }
  if (data.action === "create") {
    if (!scope.canCreate || !inventory.create || (data.folder && !inventory.directories?.includes(data.folder))) return null
    return inventory.create({ kind: data.kind, dir: data.folder }, data.name)
      .then(() => ({ error: null }), (error: unknown) => ({
        error: error instanceof Error ? error.message.slice(0, 2000) : "Couldn’t create the item.",
      }))
  }
  if (data.action === "keep-draft") {
    if (!scope.canKeepDraft || !inventory.keepDraft) return null
    return inventory.keepDraft(data.path).then(
      () => ({ ok: true }),
      (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message.slice(0, 2000) : "Couldn’t keep this draft." }),
    )
  }
  if (data.action === "cancel-open") {
    if (!inventory.trackedOpen) return null
    inventory.trackedOpen.cancel(data.request)
    return true
  }
  if (data.action === "open") {
    if (!visible.includes(data.path) && !drafts.includes(data.path)) return null
    // Older clients require the synchronous boolean. A scoped request asks
    // for the outcome of the read, including failures after the initial tap.
    if (data.request && inventory.trackedOpen) {
      return inventory.trackedOpen.start(data.path, data.request).then(
        ok => ({ ok }),
        (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message.slice(0, 2000) : "Couldn’t open this file." }),
      )
    }
    open(data.path)
    return true
  }
  if (data.action === "browse") return projectPage([...visible, ...drafts], inventory.directories ?? [], data.folder, data.query, data.offset, data.priority)
  if (data.action !== "search") {
    if (!scope.canManage || !inventory.manage) return null
    return perform(data, inventory, inventory.manage)
  }
  // A pending tab with no saved file is already visible in the explorer.
  function *paths() { yield* visible; yield* drafts }
  return mobileFilePage(paths(), data.query, data.offset)
}

/** Let a native navigation stack capture the note after its link menu closes. */
export function prepareFileVisit() {
  let ready: Promise<void> | undefined
  window.dispatchEvent(new CustomEvent("elaborating:file-visit:v1", {
    detail: { waitFor(preview: Promise<void>) { ready = preview } },
  }))
  return ready
}

type MobileFiles = Inventory & {
  enabled: boolean
  projectId: string
  href: string
  title?: string
  problem: string | null
  failedPath?: string
  failedAttempt?: object
  openError?: string
}

export function useMobileFiles({ enabled, project, projectId, href, visible, drafts, open, title, directories = [], problem, failedPath, failedAttempt, openError, retryLink, create, manage, keepDraft, trackedOpen }: MobileFiles) {
  const inventoryKey = JSON.stringify([visible, drafts, directories, project?.access])
  // Repeating a synchronous failure can batch the clear and the identical error.
  // Give the new attempt its own command key without replacing the route.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const version = useMemo(() => crypto.randomUUID(), [inventoryKey, failedAttempt])
  // An inventory refresh changes the command key, but does not revoke the
  // project sheet. A different account or permission set does.
  const accessKey = JSON.stringify([projectId, project?.library.partition, project?.access.owner, project?.readOnly, !!manage, !!create])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lifetime = useMemo(() => crypto.randomUUID(), [accessKey])
  const canCreate = !!create
  const canManage = !!manage
  const canKeepDraft = !!keepDraft
  const names = useRef({ retryLink, visible, drafts, open, directories, create, manage, keepDraft, trackedOpen, project })
  useLayoutEffect(() => { names.current = { retryLink, visible, drafts, open, directories, create, manage, keepDraft, trackedOpen, project } }, [retryLink, visible, drafts, open, directories, create, manage, keepDraft, trackedOpen, project])
  useLayoutEffect(() => {
    if (problem) window.dispatchEvent(new CustomEvent("elaborating:project-status:v1", { detail: { projectId, title: title ?? "Project", loading: false, error: problem.slice(0, 2000) } }))
    if (!enabled || window !== window.top || !navigator.userAgent.includes("ElaboratingMobile/")) return
    const route = location.pathname
    const perform = fileActionHandler()
    let scope: ProjectScope | null = null
    const input = observeMobileWorkspaceInput("files", () => update())
    function update(checkNow = false) {
      const available = input.allows(checkNow)
      if (available === Boolean(scope)) return
      scope = available ? { key: crypto.randomUUID(), profile: names.current.project?.profile, failedPath, openError, lifetime, route, projectId, title, version, canCreate, canManage, canKeepDraft, access: names.current.project?.access } : null
      window.dispatchEvent(new Event("elaborating:file-availability:v1"))
    }
    const handle = (event: Event) => {
      if (location.pathname !== route || !(event instanceof CustomEvent) || typeof event.detail?.reply !== "function") return
      update(event.detail.action !== "search" && event.detail.action !== "browse")
      event.detail.reply(scope ? answerMobileFiles(event.detail, scope, names.current, perform) : null)
    }
    window.addEventListener("elaborating:file-request:v1", handle)
    update()
    return () => {
      input.dispose()
      window.removeEventListener("elaborating:file-request:v1", handle)
      // Let the replacement listener answer the probe on same-turn refreshes.
      queueMicrotask(() => window.dispatchEvent(new Event("elaborating:file-availability:v1")))
    }
  }, [enabled, projectId, href, title, version, lifetime, problem, failedPath, openError, canCreate, canManage, canKeepDraft])
}
