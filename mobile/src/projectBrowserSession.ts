import * as z from "zod/mini"
import type { ProjectPage, ProjectScope } from "../../shared/projectBrowser"
import { chooseFileScript, fileEnvelope, readFileReport } from "./fileList"
import { classifyLink } from "./links"

const report = z.object({ type: z.literal("project-page"), capability: z.string(), key: z.uuid(), id: z.uuid(),
  page: z.nullable(z.object({ rows: z.array(z.object({ path: z.string().check(z.maxLength(1024)), kind: z.enum(["folder", "note", "diagram", "drawing", "image", "text"]) })).check(z.maxLength(64)), total: z.int().check(z.nonnegative()) })) })
type View = { scope: ProjectScope | null; folder: string; query: string; page: ProjectPage; busy: boolean; error: string | null; loading: boolean; title: string }
const initial: View = { scope: null, folder: "", query: "", page: { rows: [], total: 0 }, busy: false, error: null, loading: true, title: "Project" }

export function createProjectBrowser(origin: string, capability: string, inject: (script: string) => void, uuid: () => string) {
  let view = initial
  let retainedProject: string | null = null
  let pending: { id: string; key: string; offset: number } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  const publish = (next: View) => { view = next; for (const listener of listeners) listener() }
  const clear = () => { clearTimeout(timer); pending = null }
  function search(folder: string, query: string, offset = 0) {
    if (!view.scope) return
    const { key } = view.scope
    const id = uuid()
    clear()
    pending = { key, id, offset }
    const preserve = folder === view.folder && query === view.query
    publish({ ...view, folder, query, busy: true, error: null, page: offset || preserve ? view.page : { rows: [], total: 0 } })
    timer = setTimeout(() => { if (pending?.id === id) { clear(); publish({ ...view, busy: false, error: "The project files did not respond. Try again." }) } }, 8000)
    inject(fileEnvelope(origin, capability, `emit({type:"project-page",key:${JSON.stringify(key)},id:${JSON.stringify(id)},page:request(${JSON.stringify({ action: "browse", key, folder, query, offset })})});`))
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot: () => view,
    reset() { clear(); retainedProject = null; publish(initial) },
    search,
    more() { if (!view.busy && view.page.rows.length < view.page.total) search(view.folder, view.query, view.page.rows.length) },
    choose(path: string) {
      if (!view.scope) return
      const row = view.page.rows.find(row => row.path === path)
      if (row?.kind === "folder") search(path, "")
      else if (row) inject(chooseFileScript(origin, capability, view.scope.key, path))
    },
    receive(url: string, raw: string) {
      const status = readFileReport(origin, capability, url, raw)
      if (status?.type === "project-status") {
        if (new URL(url).pathname.split("/")[2] !== status.status.projectId) return true
        publish({ ...view, title: status.status.title, loading: status.status.loading, error: status.status.error })
        return true
      }
      if (status?.type === "file-status") {
        const scope = status.scope
        if (!scope) { clear(); publish({ ...view, scope: null, busy: false }); return true }
        const sameProject = scope.projectId === retainedProject
        retainedProject = scope.projectId
        if (scope.key === view.scope?.key) return true
        clear()
        publish({ ...(sameProject ? view : initial), scope, loading: false, title: scope.title ?? view.title })
        search(view.folder, view.query)
        return true
      }
      if (raw.length > 160_000 || classifyLink(url, origin) !== "workbench") return false
      let parsed
      try { parsed = report.safeParse(JSON.parse(raw)) } catch { return false }
      if (!parsed.success || parsed.data.capability !== capability) return false
      const data = parsed.data
      if (pending?.key !== data.key || pending.id !== data.id) return true
      const { offset } = pending
      clear()
      publish({ ...view, busy: false, error: data.page ? null : "The project files changed. Try again.",
        page: data.page ? { total: data.page.total, rows: offset ? [...view.page.rows, ...data.page.rows] : data.page.rows } : view.page })
      return true
    },
  }
}
