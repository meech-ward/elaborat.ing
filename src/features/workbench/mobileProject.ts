import * as z from "zod/mini"
import type { ProjectAccess } from "../../../shared/projectBrowser"
import { memberLabel, type ProjectLibrary } from "../project-storage/library"
import type { WorkspaceStore } from "./workspaceStore"
import { loadClient } from "@/lib/supabase/client"

export type ProjectServices = { profile: string; library: ProjectLibrary; access: ProjectAccess }
export type ProjectContext = ProjectServices & {
  client: WorkspaceStore
  readOnly: string | null
  dirty(path: string): boolean
  refresh(): Promise<unknown> | void
}

const file = { file_id: z.uuid(), version: z.int().check(z.positive()) }
const memberRole = z.enum(["viewer", "commenter", "editor"])
const command = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("access") }),
  z.object({ kind: z.literal("offline") }),
  z.object({ kind: z.literal("storage") }),
  z.object({ kind: z.literal("rename"), title: z.string().check(z.trim(), z.minLength(1), z.maxLength(160)) }),
  z.object({ kind: z.literal("invite"), email: z.email(), role: memberRole }),
  // Decode older commands so they can receive a refreshed list. A write still requires the original stamp.
  z.object({ kind: z.literal("change-role"), userId: z.uuid(), previous: memberRole, invitedAt: z.optional(z.string()), role: memberRole }),
  z.object({ kind: z.literal("versions"), path: z.string().check(z.minLength(1), z.maxLength(1024)), before: z.optional(z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/))) }),
  z.object({ kind: z.literal("deleted"), before: z.optional(z.object(file)) }),
  z.object({ kind: z.literal("restore"), ...file, destination: z.string().check(z.minLength(1), z.maxLength(1024)) }),
])

export async function runProjectCommand(id: string, context: ProjectContext, input: unknown) {
  const { library, client, dirty, readOnly, refresh } = context
  const state = library.getState()
  const entry = state.entries.find(row => row.id === id)
  if (!entry || entry.stopped === "access-lost" || !entry.role || client.projectId !== id) throw new Error("Reopen this project to check access.")
  const data = command.parse(input)
  if (data.kind === "rename") {
    if (readOnly || entry.role !== "owner") throw new Error("Only the owner can rename this project.")
    await library.sync.rename(id, data.title)
    await library.load()
    if (context.access.online) void library.syncProject(id)
    return {}
  }
  if (data.kind === "storage") return library.offlineContents(id)
  if (!context.access.online || state.offline) throw new Error("Connect to the internet and try again.")
  if (data.kind === "offline") {
    if (!await library.openComplete(id)) throw new Error("Could not download all project files.")
    await library.load()
    const local = library.getState().entries.find(row => row.id === id)
    if (!local?.role || local.stopped === "access-lost" || local.preparation || local.status === "not-downloaded") {
      throw new Error("This project isn’t fully downloaded. Reopen it and check its offline status.")
    }
    return { prepared: true, ...await library.offlineContents(id) }
  }
  if (data.kind === "access" || data.kind === "invite" || data.kind === "change-role") {
    let problem: string | undefined
    if (data.kind !== "access") {
      if (entry.role !== "owner" || entry.archived || readOnly) throw new Error("Only the owner can manage access to an active project.")
      try {
        if (data.kind === "invite") await library.invite(id, data.email, data.role)
        else {
          const member = (await library.members(id)).find(row => row.userId === data.userId)
          if (!member || member.role !== data.previous || !data.invitedAt || member.invitedAt !== data.invitedAt) {
            throw new Error("Access has changed. Check the current role before changing it.")
          }
          await library.changeRole(id, member, data.role)
        }
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error)
      }
    }
    // A missing acknowledgement can follow a successful write. Display the
    // current membership without claiming who made the change.
    try {
      const members = await library.members(id)
      return { error: problem, members: members.map(member => ({
        userId: member.userId, name: memberLabel(member, members), role: member.role,
        invited: member.invited, invitedAt: member.invitedAt,
      })) }
    } catch (error) {
      if (data.kind === "access") throw error
      if (problem) return { error: problem }
      const outcome = data.kind === "invite" ? "Invitation created." : "Role changed."
      return { warning: outcome + " Reopen Project access to refresh the list." }
    }
  }
  const { SupabaseFileHistoryRemote } = await import("../file-history/remote")
  const service = new SupabaseFileHistoryRemote(await loadClient())
  if (data.kind === "versions") {
    const fileId = (await client.listEntries()).files.find(file => file.path === data.path)?.server?.id
    if (!fileId) return { versions: [] }
    const { historyDay, historyAuthorName } = await import("../file-history/grouping")
    const [page, authors] = await Promise.all([service.list(id, fileId, data.before), service.authors(id).catch(() => [])])
    const last = page.versions.at(-1)
    return {
      versions: page.versions.map(v => ({
        fileId, number: v.version, path: v.path, deleted: v.deleted,
        author: historyAuthorName(v.author_id, authors), timestamp: new Date(v.created_at).getTime() / 1000,
      })),
      before: page.more && last ? historyDay(last.created_at) : null,
    }
  }
  if (data.kind === "deleted") return service.deleted(id, data.before)
  if (readOnly || entry.archived || !["owner", "editor"].includes(entry.role)) throw new Error("You can’t restore files in this project.")
  const item = await service.content(id, data.file_id, data.version)
  if (!item.deleted || item.file_id !== data.file_id || item.version !== data.version) throw new Error("The selected version is not a deleted file.")
  const previous = await service.predecessor(id, item.file_id, item.version)
  if (!previous || previous.deleted) throw new Error("No previous version is available.")
  const version = await service.content(id, item.file_id, previous.version)
  const { recoverDeletedVersion } = await import("../file-history/restore")
  await recoverDeletedVersion({ workspace: client, projectId: id, isDirty: dirty, readOnly,
    deleted: { ...item, deleted: true }, version, destination: data.destination })
  try { await refresh() }
  catch { return { warning: "Restored the file. Reopen this project to refresh the list." } }
  return {}
}
