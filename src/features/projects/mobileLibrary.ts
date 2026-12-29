import * as z from "zod/mini"
import { LIBRARY_PAGE_SIZE, type LibraryCommand, type LibraryPage, type LibraryResult } from "../../../shared/libraryContract"
import { categoryTree } from "../project-categories/tree"
import type { LibraryState } from "../project-storage/library"
import { statusLabel } from "./statusLabel"

export type LibraryHome =
  | { kind: "guest"; open: (action: "local" | "sign-in" | "sign-up") => Promise<void> }
  | { kind: "account"; state: LibraryState; online: boolean; error: string | null
      categories?: { id: string; name: string; project_ids: string[]; parent_id?: string | null }[]
      open: (id: string) => Promise<void>
      create: (title: string, current: () => boolean) => Promise<void> }
const fields = { scope: z.uuid(), id: z.uuid() }
const commandSchema: z.ZodMiniType<LibraryCommand> = z.union([
  z.object({ ...fields, action: z.literal("search"), query: z.string().check(z.maxLength(200)), offset: z.int().check(z.nonnegative()), category: z.optional(z.nullable(z.uuid())) }),
  z.object({ ...fields, action: z.literal("open"), projectId: z.uuid() }),
  z.object({ ...fields, action: z.literal("create"), title: z.string().check(z.maxLength(320)) }),
  z.object({ ...fields, action: z.enum(["local", "sign-in", "sign-up"]) }),
])
const excerpt = (text: string) => text.length > 600 ? text.slice(0, 599) + "…" : text
/** The filter is one flat row in the app, so a category inside others is named with them: "Videos › Shorts". Its own name alone when that is too long. */
const pathName = (names: string[]) => {
  const path = names.join(" › ")
  return excerpt(path.length > 160 ? names.at(-1)! : path)
}

function page(home: LibraryHome, scope: string, query: string, requestedOffset: number, category: string | null): LibraryPage {
  if (home.kind === "guest") return {
    scope, kind: "guest", offline: false, loaded: true, error: null, query: "", offset: 0,
    total: 0, invitations: 0, deleted: 0, rows: [],
  }
  const { state } = home
  const offline = !home.online || state.offline
  const needle = query.trim().toLowerCase()
  const categories = home.categories ?? []
  const tree = categoryTree(categories)
  const selected = tree.places.find(place => place.category.id === category)?.category
  const within = selected && tree.projectIds(selected.id)
  const matches = state.entries.filter(entry => entry.title.toLowerCase().includes(needle) && (!within || within.has(entry.id)))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.title.localeCompare(b.title, undefined, { numeric: true }) || a.id.localeCompare(b.id))
  const offset = Math.min(requestedOffset, Math.max(0, Math.floor((matches.length - 1) / LIBRARY_PAGE_SIZE) * LIBRARY_PAGE_SIZE))
  return {
    scope, kind: "account", offline, loaded: state.loaded, query, offset, total: matches.length,
    invitations: state.invitations.length, deleted: state.deleted.length, error: home.error ? excerpt(home.error) : null,
    categories: tree.places.map(({ category: value, above }) => ({ id: value.id, name: pathName([...above, value].map(entry => entry.name)) })), category: selected?.id ?? null,
    rows: matches.slice(offset, offset + LIBRARY_PAGE_SIZE).map(entry => ({
      id: entry.id, title: excerpt(entry.title), role: entry.role, archived: entry.archived,
      status: excerpt(statusLabel(entry, state.syncing.includes(entry.id))),
      available: !offline || entry.status !== "not-downloaded",
      categories: categories.filter(value => value.project_ids.includes(entry.id)).map(value => excerpt(value.name)),
    })),
  }
}

export function installLibraryHome(host: EventTarget, currentHome: () => LibraryHome, atHome: () => boolean) {
  const scope = crypto.randomUUID()
  let active = true
  const current = () => active && atHome()
  let query = ""
  let offset = 0
  let category: string | null = null
  let previous: string | undefined
  let creating: { id: string; title: string; result: Promise<LibraryResult>; pending: boolean } | undefined

  function publish(force = false) {
    const next = current() ? page(currentHome(), scope, query, offset, category) : null
    const serialized = JSON.stringify(next)
    if (force || serialized !== previous) {
      previous = serialized
      host.dispatchEvent(new CustomEvent("elaborating:library-state:v1", { detail: next }))
    }
  }

  async function execute(data: LibraryCommand): Promise<LibraryResult> {
    const home = currentHome()
    if (home.kind === "guest") {
      if (data.action !== "local" && data.action !== "sign-in" && data.action !== "sign-up") return { ok: false, error: "Sign in to see your projects." }
      await home.open(data.action)
      return { ok: true }
    }
    if (data.action === "search") {
      query = data.query
      offset = data.offset
      category = data.category ?? null
      publish(true)
      return { ok: true }
    }
    if (data.action === "create") {
      if (Array.from(data.title).length > 160) return { ok: false, error: "Use a title with up to 160 characters." }
      if (creating?.id === data.id) return creating.title === data.title ? creating.result : { ok: false, error: "This request already has a different title." }
      if (creating?.pending) return { ok: false, error: "A project is being created." }
      const result = Promise.resolve().then(() => {
        if (!current()) throw new Error("The project library changed.")
        return home.create(data.title, current)
      }).then((): LibraryResult => ({ ok: true }), (error): LibraryResult => ({ ok: false, error: error instanceof Error ? error.message : "Could not create the project." }))
      creating = { id: data.id, title: data.title, result, pending: true }
      try { return await result } finally { if (creating?.id === data.id) creating.pending = false }
    }
    if (data.action === "open") {
      const entry = home.state.entries.find(entry => entry.id === data.projectId)
      if (!entry) return { ok: false, error: "This project is no longer in your library." }
      if ((!home.online || home.state.offline) && entry.status === "not-downloaded") return { ok: false, error: "This project needs a connection to open for the first time." }
      await home.open(entry.id)
      return { ok: true }
    }
    return { ok: false, error: "This action is unavailable for this account." }
  }
  const probe = () => publish(true)
  const handle = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail?.reply !== "function") return
    const parsed = commandSchema.safeParse(event.detail.command)
    if (!current() || !parsed.success || parsed.data.scope !== scope) {
      event.detail.reply({ ok: false, error: "The project library changed. Open it again." })
      return
    }
    void execute(parsed.data).then(event.detail.reply, (error: unknown) => event.detail.reply({
      ok: false, error: error instanceof Error ? error.message : "Could not open this project.",
    }))
  }
  host.addEventListener("elaborating:library-probe:v1", probe)
  host.addEventListener("elaborating:library-command:v1", handle)
  publish()
  return {
    publish,
    dispose() {
      active = false
      host.removeEventListener("elaborating:library-probe:v1", probe)
      host.removeEventListener("elaborating:library-command:v1", handle)
      publish()
    },
  }
}
