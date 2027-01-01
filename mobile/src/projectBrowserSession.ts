import * as z from "zod/mini"
import type { ProjectEntryKind, ProjectPage, ProjectScope } from "../../shared/projectBrowser"
import { chooseFileScript, fileEnvelope, projectPageSchema, readFileReport } from "./fileList"
import { classifyLink } from "./links"

const response = { capability: z.string(), key: z.uuid(), id: z.uuid() }
const report = z.discriminatedUnion("type", [
  z.object({ ...response, type: z.literal("project-page"), page: z.nullable(projectPageSchema) }),
  z.object({ ...response, type: z.literal("project-created"), error: z.nullable(z.string().check(z.maxLength(2000))) }),
])
type View = {
  projectId: string | null; scope: ProjectScope | null; folder: string; query: string
  page: ProjectPage; busy: boolean; error: string | null; loading: boolean; title: string
}
const empty = { rows: [], total: 0 }
const initial: View = { projectId: null, scope: null, folder: "", query: "", page: empty, busy: false, error: null, loading: true, title: "Project" }

export function projectDestination(path: string) {
  const parts = path.split("/")
  if (parts[1] !== "projects" || !z.uuid().safeParse(parts[2]).success) return null
  return { projectId: parts[2], document: parts.slice(3).some(Boolean) }
}

export function createProjectBrowser(origin: string, capability: string, inject: (script: string) => void, uuid: () => string) {
  let view = initial
  let route: string | null = null
  let pending: { id: string; key: string; offset: number; type: "project-page" | "project-created" } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  function publish(next: View) {
    view = next
    for (const listener of listeners) listener()
  }
  function clear() { clearTimeout(timer); pending = null }

  // Invalidate commands synchronously with history, even if the next page
  // never loads. Only the position within the same project survives.
  function visit(path: string) {
    if (route === path) return
    route = path
    clear()
    const projectId = projectDestination(path)?.projectId ?? null
    if (!projectId || projectId !== view.projectId) publish({ ...initial, projectId })
    else publish({ ...view, scope: null, page: empty, busy: false, loading: true, error: null })
  }
  function search(folder: string, query: string, offset = 0) {
    if (!view.scope || pending?.type === "project-created") return
    const { key } = view.scope
    const id = uuid()
    clear()
    pending = { key, id, offset, type: "project-page" }
    const preserve = folder === view.folder && query === view.query
    publish({ ...view, folder, query, busy: true, error: null, page: offset || preserve ? view.page : empty })
    timer = setTimeout(() => {
      clear()
      publish({ ...view, busy: false, error: "The project files did not respond. Try again." })
    }, 8000)
    const request = JSON.stringify({ action: "browse", key, folder, query, offset })
    inject(fileEnvelope(origin, capability, `const input = ${request};
      emit({type:"project-page",key:input.key,id:${JSON.stringify(id)},page:request(input)});`))
  }
  function create(key: string, folder: string, kind: ProjectEntryKind, name: string) {
    if (!view.scope?.canCreate || key !== view.scope.key || folder !== view.folder || view.busy) return
    const id = uuid()
    clear()
    pending = { key, id, offset: 0, type: "project-created" }
    publish({ ...view, busy: true, error: null })
    timer = setTimeout(() => {
      clear()
      publish({ ...view, busy: false, error: "Creation wasn’t confirmed. Check the folder before trying again." })
    }, 15000)
    const request = JSON.stringify({ action: "create", key, folder, kind, name })
    inject(fileEnvelope(origin, capability, `const input = ${request};
      const reply = error => emit({type:"project-created",key:input.key,id:${JSON.stringify(id)},error});
      Promise.resolve(request(input)).then(result => result ? reply(result.error) : reply("Reopen the folder and try again."),
        () => reply("Couldn’t create the item."));`))
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot: () => view,
    reset() { clear(); route = null; publish(initial) },
    visit, search, create,
    more() { if (!view.busy && view.page.rows.length < view.page.total) search(view.folder, view.query, view.page.rows.length) },
    choose(path: string) {
      if (!view.scope || pending?.type === "project-created") return
      const entry = view.page.rows.find(row => row.path === path)
      if (entry?.kind === "folder") search(path, "")
      else if (entry) inject(chooseFileScript(origin, capability, view.scope.key, path))
    },
    receive(url: string, raw: string) {
      if (raw.length > 160_000 || classifyLink(url, origin) !== "workbench") return false
      const status = readFileReport(origin, capability, url, raw)
      if (status?.type === "project-status") {
        if (view.projectId !== status.status.projectId) return true
        const { title, loading, error } = status.status
        if (error) {
          clear()
          publish({ ...initial, projectId: view.projectId, title, loading: false, error })
        } else publish({ ...view, title, loading: loading || !view.scope })
        return true
      }
      if (status?.type === "file-status") {
        const scope = status.scope
        if (!scope) {
          clear()
          publish({ ...view, scope: null, busy: false, page: empty, loading: !view.error })
          return true
        }
        if (scope.route !== route || scope.projectId !== view.projectId || scope.key === view.scope?.key) return true
        clear()
        const next = { ...view, scope, loading: false, title: scope.title ?? view.title, error: null, busy: false }
        const { listing } = status
        if (listing && listing.folder === view.folder && listing.query === view.query) {
          publish({ ...next, page: listing.page })
        } else {
          publish(next)
          search(view.folder, view.query)
        }
        return true
      }
      let parsed
      try { parsed = report.safeParse(JSON.parse(raw)) } catch { return false }
      if (!parsed.success || parsed.data.capability !== capability) return false
      const data = parsed.data
      if (pending?.key !== data.key || pending.id !== data.id || pending.type !== data.type) return true
      const { offset } = pending
      clear()
      if (data.type === "project-created") {
        publish({ ...view, busy: false, error: data.error })
        if (!data.error) search(view.folder, "")
        return true
      }
      publish({ ...view, busy: false, error: data.page ? null : "The project files changed. Try again.",
        page: data.page ? { total: data.page.total, rows: offset ? [...view.page.rows, ...data.page.rows] : data.page.rows } : view.page })
      return true
    },
  }
}
