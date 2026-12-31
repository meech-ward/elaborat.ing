import * as z from "zod/mini"
import { LIBRARY_PAGE_SIZE, type LibraryCommand, type LibraryPage, type LibraryResult } from "../../../shared/libraryContract"
import { categoryTree } from "../project-categories/tree"
import type { LibraryState } from "../project-storage/library"
import type { ProjectAccount } from "./account"
import type { SignInOptions } from "../auth/providers"
import { statusLabel } from "./statusLabel"

export type LibraryHome =
  | { kind: "guest"; open: (action: "local" | "sign-in" | "sign-up") => Promise<void> }
  | { kind: "account"; account?: ProjectAccount; state: LibraryState; online: boolean; error: string | null
      categories?: { id: string; name: string; project_ids: string[]; parent_id?: string | null }[]
      open: (id: string) => Promise<void>
      create: (title: string, current: () => boolean) => Promise<void> }
const fields = { scope: z.uuid(), id: z.uuid() }
const commandSchema: z.ZodMiniType<LibraryCommand> = z.union([
  z.object({ ...fields, action: z.literal("check-access"), projectId: z.uuid() }),
  z.object({ ...fields, action: z.literal("accept"), projectId: z.uuid(), role: z.enum(["viewer", "commenter", "editor"]) }),
  z.object({ ...fields, action: z.enum(["import-local", "cancel-find", "sign-out"]) }),
  z.object({ ...fields, action: z.literal("import-files"), files: z.array(z.object({
    path: z.string().check(z.minLength(1), z.maxLength(255)), content: z.string().check(z.maxLength(2 * 1024 * 1024)),
  })).check(z.minLength(1), z.maxLength(500)) }),
  z.object({ ...fields, action: z.literal("read"), offset: z.int().check(z.nonnegative()), snapshot: z.uuid() }),
  z.object({ ...fields, action: z.literal("find"), query: z.string().check(z.maxLength(200)) }),
  z.object({ ...fields, action: z.literal("authenticate"), method: z.enum(["passkey", "google", "github", "email", "code"]),
    email: z.optional(z.email().check(z.maxLength(320))), code: z.optional(z.string().check(z.maxLength(12))) }),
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

const titleOrder = new Intl.Collator(undefined, { numeric: true })
type Project = LibraryState["entries"][number]
function compareTitles(a: Project, b: Project) {
  return Number(a.archived) - Number(b.archived) || titleOrder.compare(a.title, b.title) || a.id.localeCompare(b.id)
}

function page(home: LibraryHome, scope: string, query: string, requestedOffset: number, category: string | null, ordered?: LibraryState["entries"]): LibraryPage {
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
  const matches = ordered ?? state.entries.filter(entry => entry.title.toLowerCase().includes(needle) && (!within || within.has(entry.id)))
    .sort(compareTitles)
  const offset = Math.min(requestedOffset, Math.max(0, Math.floor((matches.length - 1) / LIBRARY_PAGE_SIZE) * LIBRARY_PAGE_SIZE))
  return {
    scope, kind: "account", offline, loaded: state.loaded, query, offset, total: matches.length,
    invitations: state.invitations.length, deleted: state.deleted.length, error: home.error ? excerpt(home.error) : null,
    categories: tree.places.map(({ category: value, above }) => ({ id: value.id, name: pathName([...above, value].map(entry => entry.name)) })), category: selected?.id ?? null,
    rows: matches.slice(offset, offset + LIBRARY_PAGE_SIZE).map(entry => ({
      id: entry.id, title: excerpt(entry.title), role: entry.role, archived: entry.archived,
      ...(entry.updatedAt && { updatedAt: entry.updatedAt }), ...(entry.fileCount != null && { fileCount: entry.fileCount }),
      status: excerpt(statusLabel(entry, state.syncing.includes(entry.id))),
      ...(entry.stopped === "access-lost" && { blocked: true }),
      available: !offline || entry.status !== "not-downloaded",
      categories: categories.filter(value => value.project_ids.includes(entry.id)).map(value => excerpt(value.name)),
      categoryIds: categories.filter(value => value.project_ids.includes(entry.id)).map(value => value.id),
    })),
  }
}

export type LibraryHomeState = { identity: string; query: string; offset: number; category: string | null }
export const createLibraryHomeState = (): LibraryHomeState => ({ identity: crypto.randomUUID(), query: "", offset: 0, category: null })

export function installLibraryHome(host: EventTarget, currentHome: () => LibraryHome, atHome: () => boolean, state = createLibraryHomeState()) {
  const scope = crypto.randomUUID()
  let active = true
  const current = () => active && atHome()
  let previous: string | undefined
  const native = typeof document !== "undefined" && document.documentElement.dataset.nativeLibrary === "1"
  let methods: SignInOptions | undefined
  let snapshot: string | undefined
  let inventory: string | undefined
  let ordered: LibraryState["entries"] | undefined
  let finding: AbortController | undefined
  let creating: { id: string; title: string; result: Promise<LibraryResult>; pending: boolean } | undefined

  function publish(force = false) {
    const home = current() ? currentHome() : null
    const next = home ? { ...page(home, scope, state.query, state.offset, state.category), identity: state.identity } : null
    if (native && next && home?.kind === "account" && home.account) {
      const currentInventory = JSON.stringify([home.state.entries, home.state.syncing, home.categories, next.offline])
      if (inventory !== currentInventory) {
        inventory = currentInventory
        ordered = [...home.state.entries].sort(compareTitles)
        snapshot = crypto.randomUUID()
      }
      next.invites = home.state.invitations.slice(0, 100)
      next.profile = home.account.userId
      next.email = home.account.email ?? undefined
      next.snapshot = snapshot
    }
    if (native && next?.kind === "guest" && methods) next.methods = methods
    const serialized = JSON.stringify(next)
    if (force || serialized !== previous) {
      previous = serialized
      host.dispatchEvent(new CustomEvent("elaborating:library-state:v1", { detail: next }))
    }
  }

  async function execute(data: LibraryCommand): Promise<LibraryResult> {
    const home = currentHome()
    if (home.kind === "guest") {
      if (data.action === "authenticate" && methods) {
        const { authenticate } = await import("./appleLibrary")
        if (!current()) return { ok: false, error: "The sign-in screen changed." }
        return authenticate(data, methods)
      }
      if (data.action !== "local" && data.action !== "sign-in" && data.action !== "sign-up") return { ok: false, error: "Sign in to see your projects." }
      await home.open(data.action)
      return { ok: true }
    }
    if (native && data.action === "cancel-find") {
      finding?.abort()
      return { ok: true }
    }
    if (native && home.account && data.action === "sign-out") {
      const { signOut } = await import("../auth/useAuth")
      if (!current()) return { ok: false, error: "This account changed." }
      await signOut()
      return { ok: true }
    }
    if (native && home.account && data.action === "import-files") {
      const { importTextFiles } = await import("./appleLibrary")
      if (!current()) return { ok: false, error: "This account changed." }
      const id = await importTextFiles(home.account, data.files)
      if (current()) await home.open(id)
      return { ok: true }
    }
    if (native && data.action === "check-access") {
      const entry = home.state.entries.find(row => row.id === data.projectId)
      return entry?.role && entry.stopped !== "access-lost" && (!home.state.offline && home.online || entry.status !== "not-downloaded")
        ? { ok: true } : { ok: false, error: "This file is no longer available." }
    }
    if (native && home.account && (data.action === "import-local" || data.action === "accept")) {
      if (!home.online || home.state.offline) return { ok: false, error: "Connect to the internet first." }
      const { libraryFor, moveLocalProjectTo } = await import("./account")
      if (!current()) return { ok: false, error: "The library changed." }
      const library = libraryFor(home.account)
      if (data.action === "accept") {
        await library.refreshInvitations()
        if (!current() || library.getState().offline || !library.getState().invitations.some(row => row.projectId === data.projectId && row.role === data.role)) {
          return { ok: false, error: "This invitation changed. Review the latest permissions before accepting." }
        }
        await library.accept(data.projectId)
        if (current()) await home.open(data.projectId)
      } else {
        const id = await moveLocalProjectTo(library, () => import("./welcomeNote"), "manual")
        if (!id) return { ok: false, error: "There’s no local work to move." }
        if (current()) await home.open(id)
      }
      return { ok: true }
    }
    if (data.action === "read" && snapshot === data.snapshot) {
      return { ok: true, rows: page(home, scope, "", data.offset, null, ordered).rows }
    }
    if (native && home.account && data.action === "find") {
      finding?.abort()
      const search = new AbortController()
      finding = search
      const { findFiles } = await import("./appleLibrary")
      const found = await findFiles(home.account, home.state.entries, data.query, search.signal)
      if (!current() || search.signal.aborted) return { ok: false, error: "The search changed." }
      return found
    }
    if (data.action === "search") {
      state.query = data.query
      state.offset = data.offset
      state.category = data.category ?? null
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
    if (current() && !parsed.success && event.detail.command?.action === "authenticate") {
      event.detail.reply({ ok: false, error: "Check your email address and code." })
      return
    }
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
  if (native && current() && currentHome().kind === "guest") {
    methods = { passkeys: false, providers: [] }
    publish()
    void import("./appleLibrary").then(module => module.availableMethods()).then(enabled => {
      if (!current()) return
      methods = enabled
      publish()
    }).catch(() => { /* Email and the local workspace remain available offline. */ })
  }
  return {
    publish,
    dispose() {
      active = false
      finding?.abort()
      host.removeEventListener("elaborating:library-probe:v1", probe)
      host.removeEventListener("elaborating:library-command:v1", handle)
      publish()
    },
  }
}
