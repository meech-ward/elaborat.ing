import { addVersion, type Saved, type Version } from "../../../supabase/functions/_shared/fakeLiveNotes.ts"
import { isValidProjectPath, MAX_ENTRIES, MAX_PROJECT_BYTES, byteLength, type Role, type SaveChange, type ImageAsset } from "./model"
import {
  RemoteError,
  RemoteProject,
  SaveResult,
  type DeletedFile,
  type MemberRole,
  type ProjectRemote,
  type RemoteFile,
  type RemoteInvitation,
  type RemoteMember,
} from "./remote"

/**
 * An in-memory stand-in for the project service, for tests. It follows the
 * rules of `supabase/schemas/save_files.sql` and the project functions:
 * versions, conflicts, path collisions, limits and stored results by
 * mutation id. Each `remote(userId)` acts as one signed-in person.
 */

type ServerFile = RemoteFile
/** A row of `file_versions`. One without text is a deletion. */
export type ServerVersion = Version & { kind?: "text" | "image"; asset?: ImageAsset | null }
type ServerProject = {
  id: string
  owner: string
  title: string
  revision: number
  archivedAt: string | null
  files: Map<string, ServerFile>
  history: Array<{ fileId: string; version: number; deleted: boolean }>
  folders: Set<string>
  savedResults: Map<string, { user: string; payload: string; result: SaveResult }>
  /** Everyone the owner shared the project with. An invitation grants nothing until its person accepts it. */
  members: Map<string, { role: MemberRole; invitedAt: string; acceptedAt: string | null }>
}

/** What save_files does for a note people type in live, whose newest text is in its room (live_notes.sql). */
export interface LiveRoomRules {
  /** Live editing is on and the note has a room. */
  readonly open: boolean
  /** Make what was typed so far a version. */
  saveLive(): void
  /** The file got another name and kept its text. */
  moved(from: number): void
  /** The file was deleted or became an image. */
  end(): void
  /** The file has a new version: tell everyone who has the note open. */
  saved(version: number): void
  /** Something links to this version, so it takes no newer text any more. */
  linked(version: number): void
}

const ancestors = (path: string) => {
  const parts = path.split("/")
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"))
}

export class FakeProjectServer {
  readonly projects = new Map<string, ServerProject>()
  readonly assets = new Map<string, { projectId: string; asset: ImageAsset; bytes: Blob; preview: Blob }>()
  /** Every call made, for asserting what sync sent. */
  readonly calls: Array<{ user: string; method: string; args: unknown[] }> = []
  offline = false
  /** Apply the next N calls but lose their responses, as a dropped connection would. */
  loseResponses = 0
  /** Refuse every call with this message, as the database does when a per-account limit is reached. */
  limited: string | null = null
  maxFiles = MAX_ENTRIES
  /** Each account's email, as `auth.users` holds it; an account without one lists as null. */
  readonly emails = new Map<string, string>()
  /** Each account's name, set in Settings or given by its sign-in provider; without one it is named by its email. */
  readonly names = new Map<string, string>()
  /** Who last changed each file, by file id, as `project_files.updated_by` holds it. */
  readonly editors = new Map<string, string>()
  /** Every version of each file, by file id, oldest first. `history` in its project has their numbers. */
  private readonly versions = new Map<string, ServerVersion[]>()
  /** The rooms of live notes, by file id. Tests add them. */
  readonly live = new Map<string, LiveRoomRules>()
  /** Projects deleted while each person was in them, by person, as `deleted_projects` holds them. */
  readonly deletions = new Map<string, Set<string>>()

  /** An account's name as the database gives it (private.person_name): its name, else its email. */
  nameOf(id: string): string | null {
    return this.names.get(id) ?? this.emails.get(id) ?? null
  }
  /** Emails sent to invite people who had no account, oldest first, as the `share` Edge Function sends them. */
  readonly invitationEmails: Array<{ to: string; projectId: string; role: MemberRole }> = []
  /** Orders invitations and acceptances, newest last, as their times would. */
  private ticks = 0

  remote(user: string): ProjectRemote {
    const call = async <T>(method: string, args: unknown[], work: () => T): Promise<T> => {
      this.calls.push({ user, method, args: structuredClone(args) })
      if (this.offline) throw new RemoteError("network", "Failed to fetch")
      if (this.limited) throw new RemoteError("account-limit", this.limited)
      const result = work()
      if (this.loseResponses > 0) {
        this.loseResponses--
        throw new RemoteError("network", "The connection was lost")
      }
      return structuredClone(result)
    }
    return {
      listProjects: () => call("listProjects", [], () => this.list(user)),
      createProject: (id, title) => call("createProject", [id, title], () => this.create(user, id, title)),
      renameProject: (id, title) => call("renameProject", [id, title], () => this.rename(user, id, title)),
      imageUploadStatus: (projectId, assetId) => call("imageUploadStatus", [projectId, assetId], () => {
        this.readable(user, projectId)
        const found = this.assets.get(`${projectId}/${assetId}`)
        return found ? { status: "available" as const, asset: found.asset } : { status: "missing" as const }
      }),
      uploadImage: (projectId, asset, bytes) => call("uploadImage", [projectId, asset, bytes], () => {
        const project = this.editable(user, projectId)
        if (project.archivedAt) throw new RemoteError("archived", "Project is archived")
        const key = `${projectId}/${asset.id}`
        const existing = this.assets.get(key)
        if (existing) {
          if (existing.asset.sha256 !== asset.sha256) throw new RemoteError("invalid", "An image identity cannot be overwritten")
          return existing.asset
        }
        const verified = { ...asset, object_key: `${key}/original`, preview_key: `${key}/preview` }
        const preview = bytes.size === asset.preview_byte_length ? bytes : new Blob([new Uint8Array(asset.preview_byte_length)], { type: asset.preview_type })
        this.assets.set(key, { projectId, asset: verified, bytes, preview })
        return verified
      }),
      downloadImage: (projectId, asset, preview) => call("downloadImage", [projectId, asset.id, preview ?? false], () => {
        this.readable(user, projectId)
        const found = this.assets.get(`${projectId}/${asset.id}`)
        if (!found) throw new RemoteError("invalid", "The image is unavailable")
        return preview ? found.preview : found.bytes
      }),
      saveFiles: (projectId, mutationId, changes) =>
        call("saveFiles", [projectId, mutationId, changes], () => SaveResult.parse(this.save(user, projectId, mutationId, changes))),
      requestedFile: (projectId, path, until) => call("requestedFile", [projectId, path, until], () => {
        const file = this.readable(user, projectId).files.get(path)
        return file && file.version <= until ? file : null
      }),
      changedFiles: (projectId, since, until) =>
        call("changedFiles", [projectId, since, until], () =>
          [...this.readable(user, projectId).files.values()]
            .filter((file) => file.version > since && file.version <= until)
            .sort((a, b) => a.version - b.version || (a.id < b.id ? -1 : 1)),
        ),
      deletedFiles: (projectId, since, until) =>
        call("deletedFiles", [projectId, since, until], () =>
          this.readable(user, projectId)
            .history.filter((entry) => entry.deleted && entry.version > since && entry.version <= until)
            .map((entry): DeletedFile => ({ id: entry.fileId, version: entry.version })),
        ),
      folders: (projectId) => call("folders", [projectId], () => [...this.readable(user, projectId).folders].sort()),
      fileEditors: (projectId, paths) =>
        call("fileEditors", [projectId, paths], () => {
          const files = this.readable(user, projectId).files
          return paths.flatMap((path) => {
            const file = files.get(path)
            return file ? [{ path, updated_by: this.editors.get(file.id) ?? null }] : []
          })
        }),
      listInvitations: () => call("listInvitations", [], () => this.pendingFor(user)),
      acceptInvitation: (projectId) => call("acceptInvitation", [projectId], () => this.accept(user, projectId)),
      leaveProject: (projectId) => call("leaveProject", [projectId], () => this.leave(user, projectId)),
      listMembers: (projectId) => call("listMembers", [projectId], () => this.members(user, projectId)),
      changeMemberRole: (projectId, memberId, previous, invitedAt, role) =>
        call("changeMemberRole", [projectId, memberId, previous, invitedAt, role], () => {
          const project = this.projects.get(projectId)
          if (!project || project.owner !== user) throw new RemoteError("access", "Only the project owner can change sharing")
          const member = project.members.get(memberId)
          if (!member || member.invitedAt !== invitedAt || member.role !== previous) {
            throw new RemoteError("invalid", "Access has changed. Check the current role before changing it.")
          }
          if (role === previous) throw new RemoteError("invalid", "Choose a different role")
          member.role = role
          project.revision++
        }),
      shareProject: (projectId, memberId, role) =>
        call("shareProject", [projectId, memberId, role], () => this.setMember(user, projectId, memberId, role)),
      transferProject: (projectId, newOwnerId) => call("transferProject", [projectId, newOwnerId], () => this.transfer(user, projectId, newOwnerId)),
      inviteByEmail: (projectId, email, role) => call("inviteByEmail", [projectId, email, role], () => this.inviteByEmail(user, projectId, email, role)),
      archiveProject: (projectId) => call("archiveProject", [projectId], () => this.setArchived(user, projectId, true)),
      unarchiveProject: (projectId) => call("unarchiveProject", [projectId], () => this.setArchived(user, projectId, false)),
      deleteProject: (projectId) => call("deleteProject", [projectId], () => this.remove(user, projectId)),
      deletedProjects: (projectIds) => call("deletedProjects", [projectIds], () => projectIds.filter((id) => this.deletions.get(user)?.has(id))),
    }
  }

  role(user: string, project: ServerProject): Role | null {
    if (project.owner === user) return "owner"
    const member = project.members.get(user)
    return member?.acceptedAt ? member.role : null
  }

  /** Make `user` a member, as if they had accepted an invitation. */
  share(projectId: string, user: string, role: MemberRole) {
    this.invite(projectId, user, role)
    this.projects.get(projectId)!.members.get(user)!.acceptedAt = this.tick()
  }

  /** Invite `user`, as `share_project` does: they see nothing of the project until they accept. */
  invite(projectId: string, user: string, role: MemberRole) {
    const project = this.projects.get(projectId)!
    project.members.set(user, { role, invitedAt: this.tick(), acceptedAt: null })
    project.revision++
  }

  private tick(): string {
    return new Date(Date.UTC(2026, 0, 1, 0, 0, ++this.ticks)).toISOString()
  }

  private pendingFor(user: string): RemoteInvitation[] {
    return [...this.projects.values()]
      .flatMap((project) => {
        const member = project.members.get(user)
        return member && !member.acceptedAt ? [{ project_id: project.id, title: project.title, role: member.role, invited_at: member.invitedAt }] : []
      })
      .sort((a, b) => (a.invited_at < b.invited_at ? 1 : -1))
  }

  /** Only the invited person can accept, and only their own invitation (42501 otherwise). */
  private accept(user: string, projectId: string): RemoteProject {
    const project = this.projects.get(projectId)
    const member = project?.members.get(user)
    if (!project || !member) throw new RemoteError("access", "No invitation for this project")
    if (!member.acceptedAt) {
      member.acceptedAt = this.tick()
      project.revision++
    }
    return this.summary(project, user)
  }

  /** A member leaves, or declines an invitation. The owner is not a member, so cannot leave (42501, as for anyone else). */
  private leave(user: string, projectId: string): void {
    const project = this.projects.get(projectId)
    if (!project || !project.members.delete(user)) throw new RemoteError("access", "You are not a member of this project")
    project.revision++
  }

  /**
   * The owner first, then accepted members, then invitations not yet
   * accepted, which only the owner sees. Anyone else, a person still invited
   * included, is refused (42501).
   */
  private members(user: string, projectId: string): RemoteMember[] {
    const project = this.projects.get(projectId)
    const role = project ? this.role(user, project) : null
    if (!project || !role) throw new RemoteError("access", "Project unavailable")
    const listed = [...project.members]
      .filter(([, member]) => member.acceptedAt || role === "owner")
      .map(([id, member]): RemoteMember => ({
        user_id: id,
        email: this.emails.get(id) ?? null,
        name: this.nameOf(id),
        role: member.role,
        invited_at: member.invitedAt,
        accepted_at: member.acceptedAt,
      }))
      .sort((a, b) => Number(a.accepted_at === null) - Number(b.accepted_at === null) || a.invited_at!.localeCompare(b.invited_at!))
    const owner: RemoteMember = {
      user_id: project.owner,
      email: this.emails.get(project.owner) ?? null,
      name: this.nameOf(project.owner),
      role: "owner",
      invited_at: null,
      accepted_at: null,
    }
    return [owner, ...listed]
  }

  /**
   * The owner invites someone, changes their role, or removes them or their
   * invitation (role null), as `share_project` does. Changing the role of an
   * invitation keeps it an invitation.
   */
  private setMember(user: string, projectId: string, memberId: string, role: MemberRole | null): void {
    const project = this.projects.get(projectId)
    if (!project || project.owner !== user) throw new RemoteError("access", "Only the project owner can change sharing")
    if (memberId === project.owner) throw new RemoteError("invalid", "Invalid member")
    if (role !== null && !["viewer", "commenter", "editor"].includes(role)) throw new RemoteError("invalid", "Role must be viewer, commenter or editor")
    const member = project.members.get(memberId)
    if (role === null) {
      if (project.members.delete(memberId)) project.revision++
    } else if (!member) {
      this.invite(projectId, memberId, role)
    } else if (member.role !== role) {
      member.role = role
      project.revision++
    }
  }

  /**
   * The owner makes a member who has accepted the owner, and stays as an
   * editor, as `transfer_project` does (archived projects included).
   */
  private transfer(user: string, projectId: string, newOwnerId: string): RemoteProject {
    const project = this.projects.get(projectId)
    if (!project || project.owner !== user) throw new RemoteError("access", "Only the project owner can transfer it")
    if (newOwnerId === user) throw new RemoteError("invalid", "Invalid member")
    if (!project.members.get(newOwnerId)?.acceptedAt) throw new RemoteError("invalid", "Only a member who has accepted their invitation can become the owner")
    project.members.delete(newOwnerId)
    project.members.set(user, { role: "editor", invitedAt: this.tick(), acceptedAt: this.tick() })
    project.owner = newOwnerId
    project.revision++
    return this.summary(project, user)
  }

  /**
   * The owner invites an email, as the `share` Edge Function does: an account
   * with that email gets the usual invitation; otherwise an account is made
   * for it and an invitation email sent. The answer is the same either way.
   */
  private inviteByEmail(user: string, projectId: string, email: string, role: MemberRole): void {
    const project = this.projects.get(projectId)
    if (!project || project.owner !== user) throw new RemoteError("access", "Only the project owner can change sharing")
    const address = email.trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+$/.test(address)) throw new RemoteError("invalid", "Enter an email address")
    let member = [...this.emails].find(([, known]) => known.toLowerCase() === address)?.[0]
    if (member === project.owner) throw new RemoteError("invalid", "You own this project already")
    if (member === undefined) {
      member = crypto.randomUUID()
      this.emails.set(member, address)
      this.invitationEmails.push({ to: address, projectId, role })
    }
    if (project.members.has(member)) throw new RemoteError("invalid", "Already a member or invited. Change their role in Project access.")
    this.setMember(user, projectId, member, role)
  }

  /** Owners and editors archive and unarchive, whether or not the project is archived already (42501 for anyone else). */
  private setArchived(user: string, projectId: string, archived: boolean): RemoteProject {
    const project = this.editable(user, projectId)
    if ((project.archivedAt !== null) !== archived) {
      if (archived) for (const file of project.files.values()) this.live.get(file.id)?.saveLive()
      project.archivedAt = archived ? new Date().toISOString() : null
      project.revision++
    }
    return this.summary(project, user)
  }

  /** Only the owner deletes, and the project goes with everything in it (42501 for anyone else). */
  private remove(user: string, projectId: string): void {
    const project = this.projects.get(projectId)
    if (!project || project.owner !== user) throw new RemoteError("access", "Only the project owner can permanently delete it")
    this.drop(projectId)
  }

  /** Delete a project as `delete_project` does: everyone who had accepted it hears it was deleted. */
  drop(projectId: string): void {
    const project = this.projects.get(projectId)
    if (!project) return
    for (const [member, { acceptedAt }] of project.members) {
      if (acceptedAt) this.deletions.set(member, new Set([...(this.deletions.get(member) ?? []), projectId]))
    }
    this.projects.delete(projectId)
  }

  private summary(project: ServerProject, user: string): RemoteProject {
    return RemoteProject.parse({
      id: project.id,
      title: project.title,
      revision: project.revision,
      archived_at: project.archivedAt,
      updated_at: new Date(0).toISOString(),
      role: this.role(user, project),
    })
  }

  private list(user: string) {
    return [...this.projects.values()].filter((project) => this.role(user, project)).map((project) => this.summary(project, user))
  }

  private readable(user: string, projectId: string): ServerProject {
    const project = this.projects.get(projectId)
    if (!project || !this.role(user, project)) throw new RemoteError("access", "Project not found or access denied")
    return project
  }

  private editable(user: string, projectId: string): ServerProject {
    const project = this.readable(user, projectId)
    const role = this.role(user, project)
    if (role !== "owner" && role !== "editor") throw new RemoteError("access", "Editor access required")
    return project
  }

  private create(user: string, id: string, title: string) {
    let project = this.projects.get(id)
    if (!project) {
      project = {
        id,
        owner: user,
        title,
        revision: 0,
        archivedAt: null,
        files: new Map(),
        history: [],
        folders: new Set(),
        savedResults: new Map(),
        members: new Map(),
      }
      this.projects.set(id, project)
    }
    if (project.owner !== user) throw new RemoteError("unavailable", "Project unavailable")
    return this.summary(project, user)
  }

  private rename(user: string, id: string, title: string) {
    const project = this.editable(user, id)
    if (project.archivedAt) throw new RemoteError("archived", "Project is archived")
    project.title = title
    project.revision++
    return this.summary(project, user)
  }

  /** A file's versions, with a row for one that a test made by hand. */
  versionsOf(projectId: string, fileId: string): ServerVersion[] {
    let rows = this.versions.get(fileId)
    if (!rows) this.versions.set(fileId, (rows = []))
    const file = [...this.projects.get(projectId)!.files.values()].find(({ id }) => id === fileId)
    if (file && rows.at(-1)?.version !== file.version)
      addVersion(rows, file.version, file.path, {
        content: file.content, author: this.editors.get(fileId) ?? null, agent: null, mutation: crypto.randomUUID(), created: Date.now(), kind: file.kind, asset: file.asset,
      })
    return rows
  }

  /** private.link_version: what `version` means now, for a link that is kept. */
  linkVersion(projectId: string, fileId: string, version: number): number {
    const found = this.versionsOf(projectId, fileId).find((row) => row.version >= version && (row.first ?? row.version) <= version)
    if (!found) throw new RemoteError("invalid", "No such version of this file")
    this.live.get(fileId)?.linked(found.version)
    return found.version
  }

  /** The text of a live note becomes a version of its own, or goes into the newest one, which gets a newer number then. */
  saveLiveText(projectId: string, fileId: string, saved: Saved, grows: boolean): number {
    const project = this.projects.get(projectId)!,
      file = [...project.files.values()].find(({ id }) => id === fileId)
    if (!file || saved.content === null) throw new Error("Only the text of a note that exists is saved here")
    const rows = this.versionsOf(projectId, fileId),
      last = project.history.findLast((entry) => entry.fileId === fileId),
      version = ++project.revision
    project.files.set(file.path, { ...file, content: saved.content, version })
    if (grows && last) last.version = version
    else project.history.push({ fileId, version, deleted: false })
    addVersion(rows, version, file.path, saved, grows)
    if (saved.author) this.editors.set(fileId, saved.author)
    return version
  }

  /** save_files, called by another database function in its own transaction. */
  saveFor(user: string, projectId: string, mutationId: string, changes: SaveChange[]): SaveResult {
    this.calls.push({ user, method: "saveFiles", args: structuredClone([projectId, mutationId, changes]) })
    if (this.limited) throw new RemoteError("account-limit", this.limited)
    return this.save(user, projectId, mutationId, changes)
  }

  private save(user: string, projectId: string, mutationId: string, changes: SaveChange[]): SaveResult {
    const project = this.editable(user, projectId)
    const payload = JSON.stringify(changes)
    const earlier = project.savedResults.get(mutationId)
    if (earlier) {
      if (earlier.user !== user || earlier.payload !== payload) throw new RemoteError("invalid", "This mutation id was already used for a different save")
      return earlier.result
    }
    if (project.archivedAt) throw new RemoteError("archived", "Project is archived")
    if (changes.length < 1 || changes.length > 4096) throw new RemoteError("invalid", "Changes must be a list of 1 to 4096 items")

    for (const change of changes) {
      const replaces = change.op === "put" || change.op === "asset" || change.op === "delete" || (change.op === "move" && (change.content !== undefined || change.asset_id !== undefined))
      const file = replaces && project.files.get(change.path)
      if (file) this.live.get(file.id)?.saveLive()
    }
    const touched = new Set<string>()
    const conflicts: Array<{ path: string; base_version: number | null; current: (Omit<RemoteFile, "path"> & { live?: boolean }) | null }> = []
    const currentOf = (file: ServerFile | undefined) => (file ? { id: file.id, version: file.version, content: file.content, kind: file.kind ?? "text", asset_id: file.asset_id ?? null, asset: file.asset ?? null } : null)
    const liveOf = (file: ServerFile | undefined) => (file && this.live.get(file.id)?.open ? { live: true } : {})
    for (const change of changes) {
      if (!isValidProjectPath(change.path)) throw new RemoteError("invalid", `Invalid path: ${change.path}`)
      if (touched.has(change.path)) throw new RemoteError("invalid", `A save can change each path only once: ${change.path}`)
      touched.add(change.path)
      if (change.op === "put" || change.op === "asset" || change.op === "delete" || change.op === "move") {
        const base = "base_version" in change ? (change.base_version ?? null) : null
        const file = project.files.get(change.path)
        if ((base === null && file) || (base !== null && file?.version !== base)) {
          const current = currentOf(file)
          conflicts.push({ path: change.path, base_version: base, current: current && { ...current, ...liveOf(file) } })
        }
      }
      if (change.op === "move") {
        if (!isValidProjectPath(change.to)) throw new RemoteError("invalid", `Invalid path: ${change.to}`)
        if (touched.has(change.to)) throw new RemoteError("invalid", `A save can change each path only once: ${change.to}`)
        touched.add(change.to)
        const occupant = project.files.get(change.to)
        if (occupant) conflicts.push({ path: change.to, base_version: null, current: currentOf(occupant) })
      }
    }
    if (conflicts.length > 0) return { status: "conflict", project: { id: project.id, revision: project.revision }, conflicts }

    // Apply to copies, so a refusal below leaves nothing behind.
    const files = new Map(project.files)
    const folders = new Set(project.folders)
    const history: ServerProject["history"] = []
    const revision = project.revision + 1
    const addedPaths: string[] = []
    const addedFiles: string[] = []
    const applied: Array<{ op: SaveChange["op"]; path: string; to?: string; id?: string; version?: number }> = []
    for (const change of changes) {
      if (change.op === "put" || change.op === "asset") {
        const existing = files.get(change.path)
        if (change.op === "put" && existing?.kind === "image") throw new RemoteError("invalid", "An image cannot be overwritten with text")
        const staged = change.op === "asset" ? this.assets.get(`${projectId}/${change.asset_id}`) : null
        if (change.op === "asset" && !staged) throw new RemoteError("invalid", "The image must be uploaded before it is saved")
        const file: RemoteFile = { id: existing?.id ?? crypto.randomUUID(), path: change.path, content: change.op === "put" ? change.content : "", version: revision, ...(staged ? { kind: "image" as const, asset_id: staged.asset.id, asset: staged.asset } : {}) }
        files.set(change.path, file)
        if (!existing) {
          addedPaths.push(change.path)
          addedFiles.push(change.path)
        }
        history.push({ fileId: file.id, version: revision, deleted: false })
        applied.push({ op: change.op, path: change.path, id: file.id, version: revision })
      } else if (change.op === "delete") {
        const file = files.get(change.path)!
        files.delete(change.path)
        history.push({ fileId: file.id, version: revision, deleted: true })
        applied.push({ op: "delete", path: change.path, id: file.id, version: revision })
      } else if (change.op === "move") {
        const file = files.get(change.path)!
        files.delete(change.path)
        if (file.kind === "image" && change.content !== undefined) throw new RemoteError("invalid", "An image cannot be moved with text content")
        if (change.asset_id && change.content !== undefined) throw new RemoteError("invalid", "An image move cannot contain text")
        const staged = change.asset_id ? this.assets.get(`${projectId}/${change.asset_id}`) : null
        if (change.asset_id && !staged) throw new RemoteError("invalid", "Upload the image before moving it")
        const moved = { ...file, path: change.to, content: staged ? "" : change.content ?? file.content, version: revision, ...(staged ? { kind: "image" as const, asset_id: staged.asset.id, asset: staged.asset } : {}) }
        files.set(change.to, moved)
        addedPaths.push(change.to)
        addedFiles.push(change.to)
        history.push({ fileId: file.id, version: revision, deleted: false })
        applied.push({ op: "move", path: change.path, to: change.to, id: file.id, version: revision })
      } else if (change.op === "mkdir") {
        folders.add(change.path)
        addedPaths.push(change.path)
        applied.push({ op: "mkdir", path: change.path })
      } else {
        folders.delete(change.path)
        applied.push({ op: "rmdir", path: change.path })
      }
    }
    const collision =
      addedPaths.find((path) => ancestors(path).some((ancestor) => files.has(ancestor)) || (files.has(path) && folders.has(path))) ??
      addedFiles.find((path) => [...files.keys(), ...folders].some((other) => other.startsWith(`${path}/`)))
    if (collision) throw new RemoteError("path-taken", `Path is already used by a file or folder: ${collision}`, collision)
    if (files.size > this.maxFiles || folders.size > 4096) throw new RemoteError("limit", "A project can hold at most 4096 files and 4096 folders")
    if ([...files.values()].reduce((sum, file) => sum + (file.kind === "image" ? file.asset?.byte_length ?? 0 : byteLength(file.content)), 0) > MAX_PROJECT_BYTES) {
      throw new RemoteError("limit", "A project can hold at most 64 MiB of files")
    }

    // From the state before, so that each file has the row it was changed from.
    for (const { id } of applied) if (id && [...project.files.values()].some((file) => file.id === id)) this.versionsOf(projectId, id)
    const before = new Map([...project.files.values()].map((file) => [file.id, file]))
    project.files = files
    project.folders = folders
    project.history.push(...history)
    for (const change of applied) if (change.id && change.op !== "delete") this.editors.set(change.id, user)
    project.revision = revision
    for (const { id, op } of applied) {
      if (!id) continue
      const file = op === "delete" ? before.get(id)! : [...files.values()].find((entry) => entry.id === id)!,
        rows = this.versions.get(id) ?? []
      this.versions.set(id, rows)
      addVersion(rows, revision, file.path, {
        content: op === "delete" ? null : file.content, author: user, agent: null, mutation: mutationId, created: Date.now(), kind: file.kind, asset: file.asset,
      })
    }
    for (const [index, change] of changes.entries()) {
      const id = applied[index].id
      const room = id && this.live.get(id)
      if (!room) continue
      if (change.op === "delete" || change.op === "asset" || (change.op === "move" && change.asset_id)) room.end()
      else {
        if (change.op === "move" && change.content === undefined) room.moved(change.base_version)
        room.saved(revision)
      }
    }
    const result: SaveResult = { status: "saved", project: { id: project.id, revision }, changes: applied }
    project.savedResults.set(mutationId, { user, payload, result })
    return result
  }

  /** A file's content on the server, or undefined. */
  content(projectId: string, path: string): string | undefined {
    return this.projects.get(projectId)?.files.get(path)?.content
  }

  paths(projectId: string): string[] {
    return [...(this.projects.get(projectId)?.files.keys() ?? [])].sort()
  }

  saves(): number {
    return this.calls.filter((entry) => entry.method === "saveFiles").length
  }
}
