/** Home in the installed app reads the currently authenticated web library.
 * The scope changes when the account or route changes. */
export const LIBRARY_PAGE_SIZE = 24
export type LibraryRow = {
  id: string
  title: string
  role: "owner" | "editor" | "commenter" | "viewer" | null
  archived: boolean
  status: string
  available: boolean
  categories?: string[]
}
export type LibraryPage = {
  scope: string
  /** Opaque presentation identity; scopes still expire on every departure. */
  identity?: string
  kind: "account" | "guest"
  offline: boolean
  loaded: boolean
  invitations: number
  deleted: number
  query: string
  offset: number
  total: number
  rows: LibraryRow[]
  error: string | null
  categories?: { id: string; name: string }[]
  category?: string | null
}
export type LibraryCommand =
  | { scope: string; id: string; action: "search"; query: string; offset: number; category?: string | null }
  | { scope: string; id: string; action: "open"; projectId: string }
  | { scope: string; id: string; action: "create"; title: string }
  | { scope: string; id: string; action: "local" | "sign-in" | "sign-up" }
export type LibraryResult = { ok: true } | { ok: false; error: string }
