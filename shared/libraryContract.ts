/** Home in the installed app reads the currently authenticated web library.
 * The scope changes when the account or route changes. */
export const LIBRARY_PAGE_SIZE = 24
export type LibraryRow = {
  id: string
  title: string
  role: "owner" | "editor" | "commenter" | "viewer" | null
  updatedAt?: string
  fileCount?: number
  archived: boolean
  status: string
  available: boolean
  blocked?: boolean
  categoryIds?: string[]
  categories?: string[]
}
export type LibraryPage = {
  scope: string
  profile?: string
  snapshot?: string
  methods?: { passkeys: boolean; providers: string[] }
  /** Opaque presentation identity; scopes still expire on every departure. */
  identity?: string
  kind: "account" | "guest"
  offline: boolean
  loaded: boolean
  email?: string
  invites?: { projectId: string; title: string; role: string }[]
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
export type LibraryFile = { projectId: string; path: string }
export type LibraryCommand =
  | { scope: string; id: string; action: "import-local" | "cancel-find" | "sign-out" }
  | { scope: string; id: string; action: "import-files"; files: { path: string; content: string }[] }
  | { scope: string; id: string; action: "accept"; projectId: string; role: "viewer" | "commenter" | "editor" }
  | { scope: string; id: string; action: "check-access"; projectId: string }
  | { scope: string; id: string; action: "read"; offset: number; snapshot: string }
  | { scope: string; id: string; action: "find"; query: string }
  | { scope: string; id: string; action: "authenticate"; method: "passkey" | "google" | "github" | "email" | "code"; email?: string; code?: string }
  | { scope: string; id: string; action: "search"; query: string; offset: number; category?: string | null }
  | { scope: string; id: string; action: "open"; projectId: string }
  | { scope: string; id: string; action: "create"; title: string }
  | { scope: string; id: string; action: "local" | "sign-in" | "sign-up" }
export type LibraryResult = { ok: true; rows?: LibraryRow[]; files?: LibraryFile[]; warning?: string | null } | { ok: false; error: string }
