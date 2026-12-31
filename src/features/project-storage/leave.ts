import { unsentHere } from "../suggestions/unsentHere"
import type { ProjectDatabase, StorageTransaction } from "./database"
import { hasUnsyncedWork } from "./model"
import { deletedNotes, letTextArrive, newestOf, type NewestTexts, wholeTexts } from "./openText"
import { RemoteError, type ProjectRemote } from "./remote"

/**
 * Leaving a project that someone shared. Few people do, so it loads when it is
 * asked for (`ProjectLibrary`), off the first paint of the project page.
 */
export type LeavingFrom = {
  db: ProjectDatabase
  partition: string
  remote: Pick<ProjectRemote, "leaveProject" | "listProjects">
  /** Whether the last list from the server says that this account owns the project. */
  owns(projectId: string): boolean
  /** Take the project from this device, unless `beforeDelete` fails in the same transaction. */
  forget(projectId: string, beforeDelete: (tx: StorageTransaction) => Promise<void>): Promise<void>
}

/** Text of live notes that did not reach the server, and the paths of notes that were deleted elsewhere while someone typed in them here. */
type LiveWork = { texts: NewestTexts | null; deleted: string[] }

/** What only this device has of a project's live notes. It is read before a storage transaction, which would end while this waits. */
async function liveWork({ db, partition }: LeavingFrom, projectId: string): Promise<LiveWork> {
  const scope = JSON.stringify([partition, projectId])
  await letTextArrive(scope)
  const [project, files] = await db.transaction(partition, "readonly", async (tx) => [await tx.getProject(projectId), await tx.listFiles(projectId)] as const)
  return { texts: await wholeTexts(scope), deleted: project ? (await deletedNotes(project, files)).map((note) => note.path) : [] }
}

async function problemIn(tx: StorageTransaction, { partition, owns }: LeavingFrom, projectId: string, live: LiveWork): Promise<string | null> {
  const project = await tx.getProject(projectId)
  if (project?.role === "owner" || owns(projectId)) return "An owner cannot leave their own project."
  if (!project) return null
  const files = await tx.listFiles(projectId)
  const paths = files.filter((file) => hasUnsyncedWork(file) || (live.texts && newestOf(file, live.texts)?.unsaved)).map((file) => file.path)
  paths.push(...live.deleted)
  for (const folder of await tx.listFolders(projectId)) if (folder.local !== folder.base) paths.push(folder.path)
  const suggested = files.flatMap((file) => (file.base && unsentHere(JSON.stringify([partition, projectId]), file.base.id) ? [file.path] : []))
  const title = project.pendingTitle ?? project.title
  const what = paths.length > 0 ? paths.join(", ") : project.pendingTitle !== null ? "its new title" : project.pending ? "a pending save" : null
  if (what === null && !suggested.length) return null
  if (project.syncError === "access-lost") return `This device is keeping changes to ${title} (${what ?? suggested.join(", ")}). Ask the owner to restore editing access so you can sync them.`
  if (what === null) return `Not left: ${title} has suggestions on this device that were not sent (${suggested.join(", ")}). Open ${suggested.length === 1 ? "that note" : "those notes"} while you are online first, so nothing is lost.`
  return `Not left: ${title} has changes on this device that have not synced (${what}). Sync them first, so nothing is lost.`
}

/**
 * Why leaving a project now would lose work on this device, or null: files
 * with changes the server does not have (saved but not synced, unsaved
 * edits, or a conflict), named, a new title still to send, or suggestions
 * on a live note that were not sent.
 */
export async function leaveProblem(from: LeavingFrom, projectId: string): Promise<string | null> {
  const live = await liveWork(from, projectId)
  return from.db.transaction(from.partition, "readonly", (tx) => problemIn(tx, from, projectId, live))
}

/** The server removes the membership, then the project and its files leave this device. */
export async function leaveProject(from: LeavingFrom, projectId: string): Promise<void> {
  const problem = await leaveProblem(from, projectId)
  if (problem) throw new Error(problem)
  try {
    await from.remote.leaveProject(projectId)
  } catch (error) {
    if (error instanceof RemoteError && error.kind === "network") throw new Error("Leaving a project needs a connection. Try again when you are online.")
    // A revoked membership and a retry after a lost reply both mean
    // we are already out. A sign-in failure has the same access code.
    if (!(error instanceof RemoteError && error.kind === "access" && error.message === "You are not a member of this project")) throw error
    // A transfer can make this account the owner since the last refresh.
    // Owners have no membership row either. Keep the copy on any doubt.
    if ((await from.remote.listProjects()).some((entry) => entry.id === projectId)) throw error
  }
  const live = await liveWork(from, projectId)
  await from.forget(projectId, async (tx) => {
    // A save in another tab may have arrived while the server answered.
    const changed = await problemIn(tx, from, projectId, live)
    if (changed) throw new Error("This device kept the project because it changed while leaving. Ask the owner to restore editing access so you can sync those changes.")
  })
}
