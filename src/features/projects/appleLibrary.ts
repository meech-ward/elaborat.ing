import type { LibraryCommand, LibraryResult } from "../../../shared/libraryContract"
import { parseConfig } from "@/lib/config"
import { loadClient } from "@/lib/supabase/client"
import { browserSupportsPasskeys, passkeyErrorMessage } from "../auth/passkeys"
import { signInOptions, type SignInOptions } from "../auth/providers"
import { emailLinkRedirect } from "../auth/returnPath"
import type { ProjectEntry } from "../project-storage/library"
import { fileStoreFor, libraryFor, type ProjectAccount } from "./account"
import { searchAllProjects, uniqueSearchHits, type ProjectSearchHit } from "./search"

export async function availableMethods() {
  const options = await signInOptions(parseConfig(import.meta.env))
  return { ...options, passkeys: options.passkeys && browserSupportsPasskeys() }
}

// Keep the auth session in the same web storage partition as the editor.
export async function authenticate(
  { method, email, code }: Extract<LibraryCommand, { action: "authenticate" }>, options: SignInOptions,
): Promise<LibraryResult> {
  const { auth } = await loadClient()
  const redirectTo = emailLinkRedirect(window.location.origin, null)
  if (method === "passkey" && options.passkeys) {
    const { error } = await auth.signInWithPasskey()
    return error ? { ok: false, error: passkeyErrorMessage(error, "sign-in") } : { ok: true }
  }
  if ((method === "google" || method === "github") && options.providers.includes(method)) {
    const { error } = await auth.signInWithOAuth({ provider: method, options: { redirectTo } })
    return error ? { ok: false, error: error.message } : { ok: true }
  }
  if (method === "email" && email) {
    const { error } = await auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } })
    return error ? { ok: false, error: error.message } : { ok: true }
  }
  if (method === "code" && email && code) {
    const { error } = await auth.verifyOtp({ email, token: code, type: "email" })
    return error ? { ok: false, error: error.message } : { ok: true }
  }
  return { ok: false, error: "Choose another sign-in method." }
}

export async function importTextFiles(account: ProjectAccount, files: { path: string; content: string }[]) {
  const { importPrototype, planImport, SAVE_BYTES } = await import("./prototypeImport")
  const { libraryFor, fileStoreFor } = await import("./account")
  const library = libraryFor(account)
  const title = files[0].path.replace(/\.[^.]+$/, "").trim().slice(0, 160) || "Imported files"
  const encoder = new TextEncoder()
  let total = 0
  for (const file of files) {
    const bytes = encoder.encode(file.content).length
    total += bytes
    if (file.path.includes("/") || file.content.includes("\0") || bytes > 2 * 1024 * 1024 || total > SAVE_BYTES) {
      throw new Error("Choose text files up to 2 MiB each and 8 MiB in total.")
    }
  }
  const plan = planImport({ title, files, directories: [] })
  if (plan.skipped.length || plan.saves.flat().length !== files.length) {
    throw new Error("Some file names are invalid or duplicated. Rename them and try again.")
  }
  const id = await importPrototype(library, key => fileStoreFor(library, key), plan)
  if (account.online) void library.syncProject(id)
  return id
}

export async function findFiles(
  account: ProjectAccount, entries: ProjectEntry[], query: string, signal: AbortSignal,
): Promise<LibraryResult> {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return { ok: true, files: [] }
  const library = libraryFor(account)
  const projects = entries.filter(entry => !entry.archived && entry.role != null && entry.stopped !== "access-lost")
  const allowed = new Set(projects.map(entry => entry.id))
  const cached: ProjectSearchHit[] = []
  const remote = account.online && !account.local && navigator.onLine
    ? searchAllProjects(query.trim(), signal).catch(() => ({ hits: [], warning: "Online search could not finish. Showing saved files." }))
    : Promise.resolve({ hits: [], warning: "Searching files saved on this device." })
  for (const entry of projects) {
    signal.throwIfAborted()
    if (entry.status === "not-downloaded") continue
    try {
      const { files } = await fileStoreFor(library, entry.id).listEntries()
      for (const { path } of files) {
        if (path.toLocaleLowerCase().includes(needle)) cached.push({ projectId: entry.id, path, text: "" })
      }
    } catch { /* A project need not be cached to have an online result. */ }
  }
  const { hits, warning } = await remote
  signal.throwIfAborted()
  const matches = uniqueSearchHits([...cached, ...hits]).filter(hit => allowed.has(hit.projectId))
  const files = matches.slice(0, 200).map(({ projectId, path }) => ({ projectId, path }))
  return { ok: true, files, warning: matches.length > files.length ? "Showing 200 results. Refine your search for more." : warning }
}
