import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod/mini"
import { ProjectPath, Role, SaveChange, ImageAssetSchema, type ImageAsset } from "./model"

/**
 * The project service as sync sees it: the database functions and tables
 * from `supabase/schemas`, called as the signed-in user. Every response is
 * validated before it is used.
 */

const Revision = z.int().check(z.nonnegative())
const Version = z.int().check(z.positive())
const imageFields = { kind: z.optional(z.enum(["text", "image"])), asset_id: z.optional(z.nullable(z.uuid())), asset: z.optional(z.nullable(ImageAssetSchema)) }

export const RemoteProject = z.object({
  id: z.uuid(),
  title: z.string(),
  revision: Revision,
  archived_at: z.nullable(z.string()),
  updated_at: z.string(),
  role: z.nullable(Role),
})
export type RemoteProject = z.infer<typeof RemoteProject>

/** An invitation waiting for the caller to accept, as `list_invitations` returns it. */
export const RemoteInvitation = z.object({
  project_id: z.uuid(),
  title: z.string(),
  role: z.enum(["viewer", "commenter", "editor"]),
  invited_at: z.string(),
})
export type RemoteInvitation = z.infer<typeof RemoteInvitation>

/** The roles the owner can give someone else. */
export type MemberRole = RemoteInvitation["role"]

/**
 * A person with access to a project, or invited to it, as `list_members`
 * returns them. The owner has neither time; an invitation not yet accepted
 * has no `accepted_at`.
 */
export const RemoteMember = z.object({
  user_id: z.uuid(),
  email: z.nullable(z.string()),
  /** The name they set or their sign-in provider gave, else their email (older servers leave it out). */
  name: z.nullish(z.string()),
  role: Role,
  invited_at: z.nullable(z.string()),
  accepted_at: z.nullable(z.string()),
})
export type RemoteMember = z.infer<typeof RemoteMember>

export const RemoteFile = z.object({
  id: z.uuid(),
  path: ProjectPath,
  content: z.string(),
  version: Version,
  ...imageFields,
}).check(z.refine((file) => file.kind !== "image" || Boolean(file.asset && file.asset_id === file.asset.id && file.content === ""), "The image file metadata is incomplete."))
export type RemoteFile = z.infer<typeof RemoteFile>

const SavedChange = z.object({
  op: z.enum(["put", "asset", "delete", "move", "mkdir", "rmdir"]),
  path: ProjectPath,
  to: z.optional(ProjectPath),
  id: z.optional(z.uuid()),
  version: z.optional(Version),
})

export const SaveResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("saved"),
    project: z.object({ id: z.uuid(), revision: Version }),
    changes: z.array(SavedChange),
  }),
  z.object({
    status: z.literal("conflict"),
    project: z.object({ id: z.uuid(), revision: Revision }),
    conflicts: z.array(z.object({
      path: ProjectPath,
      base_version: z.nullable(Version),
      current: z.nullable(z.object({ id: z.uuid(), version: Version, content: z.string(), ...imageFields,
        /** People edit this note together, so both sides' changes can be put together (sync.ts). */
        live: z.optional(z.boolean()) })),
    })),
  }),
])
export type SaveResult = z.infer<typeof SaveResult>

/** Why a remote call failed, in the terms sync acts on. */
export type RemoteErrorKind =
  | "network" // no answer; retry later with the same request
  | "access" // not signed in, or no access to this project (42501)
  | "image-expired" // PT410: uncommitted image staging expired; recover with a fresh identity
  | "archived" // 55000
  | "limit" // 54000: the project would exceed its size limits
  | "account-limit" // PT429: a per-account limit, such as saves a minute; the message says when to try again
  | "path-taken" // 23505: a path is already used by a file or folder
  | "invalid" // 22023 and other refusals of the request itself
  | "unavailable" // create_project only: the id already belongs to someone else

/** The `detail` of a "network" error where the server was reached and could not do it now. */
export const BUSY = "busy"

export class RemoteError extends Error {
  constructor(readonly kind: RemoteErrorKind, message: string, readonly detail: string | null = null) {
    super(message)
    this.name = "RemoteError"
  }
}

/**
 * The database was reached and could not do it now: its connections are used up
 * or gone (08, 53, PGRST000 to 003), it is restarting or took too long (57), or
 * two writes were in each other's way (40). The same request can work in a moment.
 */
const NOT_NOW = /^(?:08|40|53|57)...$|^PGRST00[0-3]$/

type PostgrestLikeError = { code?: string; message?: string; details?: string | null }

export function classify(error: PostgrestLikeError): RemoteError {
  const message = error.message ?? "The project service refused the request."
  switch (error.code) {
    case "42501":
    case "PGRST301":
    case "PGRST302":
      return new RemoteError("access", message)
    case "PT410":
      return new RemoteError("image-expired", message)
    case "55000":
      return new RemoteError("archived", message)
    case "54000":
      return new RemoteError("limit", message)
    case "PT429":
      return new RemoteError("account-limit", message)
    case "23505":
      return new RemoteError("path-taken", message, error.details ?? null)
    case undefined:
    case "":
      return new RemoteError("network", message)
    default:
      return new RemoteError(NOT_NOW.test(error.code) ? "network" : "invalid", message)
  }
}

/** A refusal from an Edge Function, whose body is `{ error }`, in the same terms as the database's. */
async function classifyFunctionError(error: unknown, operation: "images" | "share"): Promise<RemoteError> {
  // Already loaded: the client that made the request came from it. A static
  // import would put supabase-js in every page's first paint.
  const { FunctionsHttpError } = await import("@supabase/supabase-js")
  if (!(error instanceof FunctionsHttpError)) return new RemoteError("network", error instanceof Error ? error.message : String(error))
  const response = error.context as Response
  const body: unknown = await response.json().catch(() => null)
  const parsed = z.object({ error: z.string() }).safeParse(body)
  const message = parsed.success ? parsed.data.error : error.message
  // The recorder can commit and lose its reply inside the share service.
  // Treat a server failure like a lost response, even with older error text.
  if (operation === "share" && response.status >= 500) return new RemoteError("network", message)
  if (response.status === 401 || response.status === 403) return new RemoteError("access", message)
  if (response.status === 410) return new RemoteError("image-expired", message)
  if (response.status === 429) return new RemoteError("account-limit", message)
  return new RemoteError("invalid", message)
}

/** Rows per request; the API returns at most 1000 (`max_rows` in config.toml). */
const PAGE = 500

export const ImageUploadStatus = z.discriminatedUnion("status", [
  z.object({ status: z.literal("available"), asset: ImageAssetSchema }),
  z.object({ status: z.enum(["pending", "expired", "missing"]) }),
])
export type ImageUploadStatus = z.infer<typeof ImageUploadStatus>

export type DeletedFile = { id: string; version: number }

export const FileEditor = z.object({ path: z.string(), updated_by: z.nullable(z.uuid()) })
export type FileEditor = z.infer<typeof FileEditor>

export interface ProjectRemote {
  listProjects(signal?: AbortSignal): Promise<RemoteProject[]>
  /** Creates the project, or returns it if this account already created it with this id. */
  createProject(id: string, title: string): Promise<RemoteProject>
  renameProject(id: string, title: string): Promise<RemoteProject>
  saveFiles(projectId: string, mutationId: string, changes: SaveChange[]): Promise<SaveResult>
  /** Serialized with file saves: distinguishes a committed lost answer from expired staging. */
  imageUploadStatus(projectId: string, assetId: string): Promise<ImageUploadStatus>
  uploadImage(projectId: string, asset: ImageAsset, bytes: Blob): Promise<ImageAsset>
  downloadImage(projectId: string, asset: ImageAsset, preview?: boolean, signal?: AbortSignal): Promise<Blob>
  /** One requested file, through the same authenticated RLS boundary. */
  requestedFile?(projectId: string, path: string, until: number, signal?: AbortSignal): Promise<RemoteFile | null>
  /** Files whose version is in (since, until]: new, changed or moved in that range. */
  changedFiles(projectId: string, since: number, until: number, signal?: AbortSignal): Promise<RemoteFile[]>
  /** Files deleted at a version in (since, until]. */
  deletedFiles(projectId: string, since: number, until: number, signal?: AbortSignal): Promise<DeletedFile[]>
  /** The project's explicit folders. */
  folders(projectId: string, signal?: AbortSignal): Promise<string[]>
  /** Who last changed each of these files (null when their account is gone); files not there are left out. */
  fileEditors(projectId: string, paths: string[]): Promise<FileEditor[]>
  /** Invitations waiting for the caller to accept, newest first. */
  listInvitations(): Promise<RemoteInvitation[]>
  /** Accept an invitation; returns the project as the caller now sees it. */
  acceptInvitation(projectId: string): Promise<RemoteProject>
  /** Leave a project shared with the caller, or decline an invitation. Owners cannot leave. */
  leaveProject(projectId: string): Promise<void>
  /**
   * Who the project is shared with: the owner, then members, then (for the
   * owner only) invitations not yet accepted. Anyone else is refused (42501).
   */
  listMembers(projectId: string): Promise<RemoteMember[]>
  /** Only update the membership that the owner saw when confirming. */
  changeMemberRole(projectId: string, memberId: string, previous: MemberRole, invitedAt: string, role: MemberRole): Promise<void>
  /** Legacy invitation API. Current clients use it only for removal (role null). */
  shareProject(projectId: string, memberId: string, role: MemberRole | null): Promise<void>
  /**
   * Make a member who has accepted the owner; the caller stays as an editor.
   * Owner only, and never with an agent's token. Returns the project as the
   * caller now sees it.
   */
  transferProject(projectId: string, newOwnerId: string): Promise<RemoteProject>
  /**
   * Invite someone by email (the `share` Edge Function). An email with an
   * account gets the usual invitation; one without gets an account and an
   * email to join. The answer does not say which. Owner only, and never with
   * an agent's token.
   */
  inviteByEmail(projectId: string, email: string, role: MemberRole): Promise<void>
  /** Archive a project, so it refuses changes (55000) until unarchived. Owners and editors, agents included. */
  archiveProject(projectId: string): Promise<RemoteProject>
  unarchiveProject(projectId: string): Promise<RemoteProject>
  /** Permanently delete a project and everything in it. Only its owner, and never with an agent's token. */
  deleteProject(projectId: string): Promise<void>
  /** Which of these projects their owner deleted while the caller was in them (`deleted_projects`). */
  deletedProjects(projectIds: string[]): Promise<string[]>
}

type Page = PromiseLike<{ data: unknown[] | null; error: PostgrestLikeError | null }>

export class SupabaseProjectRemote implements ProjectRemote {
  constructor(private readonly supabase: SupabaseClient) {}

  private async rpc(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    let response
    try {
      let query = this.supabase.rpc(name, args)
      if (signal) query = query.abortSignal(signal)
      response = await query
      signal?.throwIfAborted()
    } catch (error) {
      signal?.throwIfAborted()
      throw new RemoteError("network", error instanceof Error ? error.message : String(error))
    }
    if (response.error) throw classify(response.error)
    return response.data
  }

  async listProjects(signal?: AbortSignal) {
    return z.array(RemoteProject).parse(await this.rpc("list_projects", {}, signal))
  }

  async createProject(id: string, title: string) {
    try {
      return RemoteProject.parse(await this.rpc("create_project", { project_id: id, title }))
    } catch (error) {
      // From create_project, "Project unavailable" means the id is taken.
      if (error instanceof RemoteError && error.kind === "access" && error.message === "Project unavailable") {
        throw new RemoteError("unavailable", error.message)
      }
      throw error
    }
  }

  async renameProject(id: string, title: string) {
    return RemoteProject.parse(await this.rpc("rename_project", { project_id: id, title }))
  }

  async saveFiles(projectId: string, mutationId: string, changes: SaveChange[]) {
    return SaveResult.parse(await this.rpc("save_files", { project_id: projectId, mutation_id: mutationId, changes }))
  }

  async imageUploadStatus(projectId: string, assetId: string): Promise<ImageUploadStatus> {
    return ImageUploadStatus.parse(await this.rpc("read_image_upload", { project_id: projectId, asset_id: assetId, include_status: true }))
  }

  async uploadImage(projectId: string, asset: ImageAsset, bytes: Blob): Promise<ImageAsset> {
    const query = new URLSearchParams({ project_id: projectId, asset_id: asset.id })
    let response
    try {
      response = await this.supabase.functions.invoke(`images?${query}`, { body: bytes, headers: { "Content-Type": asset.media_type } })
    } catch (error) {
      throw new RemoteError("network", error instanceof Error ? error.message : String(error))
    }
    if (response.error) {
      // The gateway, or the function itself when it could not reach the storage: the same request can work in a moment.
      const status = "context" in response.error && response.error.context instanceof Response ? response.error.context.status : 0
      if (status >= 502 && status <= 504) throw new RemoteError("network", "The image service did not answer.", BUSY)
      throw await classifyFunctionError(response.error, "images")
    }
    const verified = z.object({ asset: ImageAssetSchema }).parse(response.data).asset
    if (verified.id !== asset.id || verified.sha256 !== asset.sha256 || verified.byte_length !== bytes.size || verified.media_type !== asset.media_type || verified.width !== asset.width || verified.height !== asset.height) throw new RemoteError("invalid", "The uploaded image does not match the local image.")
    return verified
  }

  async downloadImage(projectId: string, asset: ImageAsset, preview = false, signal?: AbortSignal): Promise<Blob> {
    const key = preview ? asset.preview_key : asset.object_key
    if (key !== `${projectId}/${asset.id}/${preview ? "preview" : "original"}`) throw new RemoteError("invalid", "The image object does not belong to this project.")
    let response
    try { response = await this.supabase.storage.from("project-images").download(key, {}, { signal }); signal?.throwIfAborted() }
    catch (error) { signal?.throwIfAborted(); throw new RemoteError("network", error instanceof Error ? error.message : String(error)) }
    if (response.error) {
      const status = String(response.error.statusCode ?? "")
      throw new RemoteError(status === "401" || status === "403" ? "access" : status === "404" ? "invalid" : "network", response.error.message)
    }
    if (!response.data) throw new RemoteError("network", "The image could not be downloaded.")
    return response.data
  }

  async listInvitations() {
    return z.array(RemoteInvitation).parse(await this.rpc("list_invitations", {}))
  }

  async acceptInvitation(projectId: string) {
    return RemoteProject.parse(await this.rpc("accept_invitation", { project_id: projectId }))
  }

  async leaveProject(projectId: string) {
    z.object({ project_id: z.uuid(), left: z.literal(true) }).parse(await this.rpc("leave_project", { project_id: projectId }))
  }

  async listMembers(projectId: string) {
    return z.array(RemoteMember).parse(await this.rpc("list_members", { project_id: projectId }))
  }

  async changeMemberRole(projectId: string, memberId: string, previous: MemberRole, invitedAt: string, role: MemberRole) {
    z.object({ project_id: z.literal(projectId), member_id: z.literal(memberId), role: z.literal(role) }).parse(
      await this.rpc("change_member_role", {
        project_id: projectId, member_id: memberId, previous_role: previous, invited_at: invitedAt, member_role: role,
      }),
    )
  }

  async shareProject(projectId: string, memberId: string, role: MemberRole | null) {
    z.object({ project_id: z.uuid(), member_id: z.uuid() }).parse(
      await this.rpc("share_project", { project_id: projectId, member_id: memberId, member_role: role }),
    )
  }

  async transferProject(projectId: string, newOwnerId: string) {
    return RemoteProject.parse(await this.rpc("transfer_project", { project_id: projectId, new_owner_id: newOwnerId }))
  }

  async inviteByEmail(projectId: string, email: string, role: MemberRole) {
    let response
    try {
      response = await this.supabase.functions.invoke("share", { body: { projectId, email, role } })
    } catch (error) {
      throw new RemoteError("network", error instanceof Error ? error.message : String(error))
    }
    if (response.error) throw await classifyFunctionError(response.error, "share")
    z.object({ projectId: z.uuid(), email: z.string() }).parse(response.data)
  }

  async archiveProject(projectId: string) {
    return RemoteProject.parse(await this.rpc("archive_project", { project_id: projectId }))
  }

  async unarchiveProject(projectId: string) {
    return RemoteProject.parse(await this.rpc("unarchive_project", { project_id: projectId }))
  }

  async deleteProject(projectId: string) {
    z.object({ id: z.uuid(), deleted: z.literal(true) }).parse(await this.rpc("delete_project", { project_id: projectId }))
  }

  /**
   * Reads every page of a query, continuing after the last row seen rather
   * than by offset, so rows that change between pages never shift others out.
   */
  private async keyset<T>(page: (after: T | null) => Page, parse: (row: unknown) => T, signal?: AbortSignal): Promise<T[]> {
    const rows: T[] = []
    let after: T | null = null
    for (;;) {
      let response
      try {
        signal?.throwIfAborted()
        response = await page(after)
        signal?.throwIfAborted()
      } catch (error) {
        signal?.throwIfAborted()
        throw new RemoteError("network", error instanceof Error ? error.message : String(error))
      }
      if (response.error) throw classify(response.error)
      const data = (response.data ?? []).map(parse)
      rows.push(...data)
      if (data.length < PAGE) return rows
      after = data[data.length - 1]
    }
  }

  async requestedFile(projectId: string, path: string, until: number, signal?: AbortSignal): Promise<RemoteFile | null> {
    ProjectPath.parse(path)
    let query = this.supabase.from("project_files").select("id, path, content, version, kind, asset_id, asset").eq("project_id", projectId).eq("path", path).lte("version", until)
    if (signal) query = query.abortSignal(signal)
    let response
    try { response = await query.maybeSingle() }
    catch (error) { signal?.throwIfAborted(); throw new RemoteError("network", error instanceof Error ? error.message : String(error)) }
    signal?.throwIfAborted()
    if (response.error) throw classify(response.error)
    return response.data === null ? null : RemoteFile.parse(response.data)
  }

  changedFiles(projectId: string, since: number, until: number, signal?: AbortSignal) {
    return this.keyset<RemoteFile>(
      (after) => {
        let query = this.supabase
          .from("project_files")
          .select("id, path, content, version, kind, asset_id, asset")
          .eq("project_id", projectId)
          .gt("version", since)
          .lte("version", until)
        if (after) query = query.or(`version.gt.${after.version},and(version.eq.${after.version},id.gt.${after.id})`)
        const ordered = query.order("version").order("id").limit(PAGE)
        return signal ? ordered.abortSignal(signal) : ordered
      },
      (row) => RemoteFile.parse(row),
      signal,
    )
  }

  deletedFiles(projectId: string, since: number, until: number, signal?: AbortSignal) {
    return this.keyset<DeletedFile>(
      (after) => {
        let query = this.supabase
          .from("file_versions")
          .select("file_id, version")
          .eq("project_id", projectId)
          .eq("deleted", true)
          .gt("version", since)
          .lte("version", until)
        if (after) query = query.or(`version.gt.${after.version},and(version.eq.${after.version},file_id.gt.${after.id})`)
        const ordered = query.order("version").order("file_id").limit(PAGE)
        return signal ? ordered.abortSignal(signal) : ordered
      },
      (row) => {
        const parsed = z.object({ file_id: z.uuid(), version: Version }).parse(row)
        return { id: parsed.file_id, version: parsed.version }
      },
      signal,
    )
  }

  async deletedProjects(projectIds: string[]) {
    const found: string[] = []
    // A hundred ids at a time keeps the request's URL short.
    for (let start = 0; start < projectIds.length; start += 100) {
      let response
      try {
        response = await this.supabase.from("deleted_projects").select("project_id").in("project_id", projectIds.slice(start, start + 100))
      } catch (error) {
        throw new RemoteError("network", error instanceof Error ? error.message : String(error))
      }
      if (response.error) throw classify(response.error)
      found.push(...z.array(z.object({ project_id: z.uuid() })).parse(response.data ?? []).map((row) => row.project_id))
    }
    return found
  }

  async fileEditors(projectId: string, paths: string[]) {
    if (paths.length === 0) return []
    let response
    try {
      response = await this.supabase.from("project_files").select("path, updated_by").eq("project_id", projectId).in("path", paths)
    } catch (error) {
      throw new RemoteError("network", error instanceof Error ? error.message : String(error))
    }
    if (response.error) throw classify(response.error)
    return z.array(FileEditor).parse(response.data ?? [])
  }

  folders(projectId: string, signal?: AbortSignal) {
    return this.keyset<string>(
      (after) => {
        let query = this.supabase.from("project_folders").select("path").eq("project_id", projectId)
        if (after !== null) query = query.gt("path", after)
        const ordered = query.order("path").limit(PAGE)
        return signal ? ordered.abortSignal(signal) : ordered
      },
      (row) => z.object({ path: ProjectPath }).parse(row).path,
      signal,
    )
  }
}
