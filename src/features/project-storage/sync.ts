import { copyBatch, copyPath, roomFor, withoutRoom, type CopyLabel } from "./conflictCopies"
import type { ProjectDatabase, StorageTransaction } from "./database"
import { safeSyncErrorDetail, stoppedSyncMessage } from "./syncDiagnostics"
import {
  canEdit,
  companionPaths,
  fileState,
  isDirty,
  MAX_ENTRIES,
  type FileConflict,
  type ImageAsset,
  type LocalFile,
  type LocalFolder,
  type LocalProject,
  type PendingSave,
  type SaveChange,
} from "./model"
import { BUSY, RemoteError, type ProjectRemote, type RemoteProject, type SaveResult } from "./remote"
import { firstSave, type Item } from "./saveOrder"

/**
 * Keeps projects on this device in step with the server.
 *
 * Sending: files saved together (one local save, or a D2 source with its
 * companions) go in one `save_files` call; everything else goes file by
 * file, so one stale file never blocks the rest. Each batch is stored with
 * its mutation id before it is sent, so a retry after a lost response gets
 * the original result instead of saving twice.
 *
 * Receiving: a project's `revision` is the highest server revision whose
 * changes this device has fully taken in. A pull reads the files changed and
 * deleted after it. Files with local changes are left alone (saving them
 * later ends in a conflict the person resolves), and anything left alone
 * holds `revision` below its version, so a later pull looks at it again.
 */

export type SyncOutcome =
  /** `notice`: a kept copy found no room in the project (`waiting`: it is still on this device, for when there is). Everything else is synced. */
  | { status: "synced"; projectId: string; notice?: string; waiting?: true }
  | { status: "offline"; projectId: string; message: string }
  /** `again`: nobody has to do anything, only to wait. */
  | { status: "incomplete"; projectId: string; message: string; again?: true }
  | { status: "stopped"; projectId: string; reason: NonNullable<LocalProject["syncError"]>; message: string }

export type SyncEvent = { type: "changed"; projectId: string } | { type: "rekeyed"; projectId: string; newId: string }

export type Lock = <T>(name: string, work: () => Promise<T>) => Promise<T>

/** Serializes work per name across tabs with Web Locks, or within this tab when they are unavailable. */
export function defaultLock(): Lock {
  const local = new Map<string, Promise<unknown>>()
  return async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    if (typeof navigator !== "undefined" && navigator.locks) {
      return navigator.locks.request(name, () => {
        const running = work()
        // The caller gets a failure from the request. Firefox, leaving the
        // page while the work stops, can also report this promise as uncaught.
        running.catch(() => {})
        return running
      }) as Promise<T>
    }
    const previous = local.get(name) ?? Promise.resolve()
    const next = previous.then(work, work)
    local.set(name, next.catch(() => {}))
    return next
  }
}

export type DownloadOptions = {
  path?: string | null
  /** Display readiness, separate from the promise for complete offline preparation. */
  ready?: () => void | Promise<void>
  signal?: AbortSignal
}

export type ConflictChoice = "mine" | "theirs" | "both"
/**
 * Where the version a choice replaced is kept. `inHistory`: the project has no
 * room for a copy, so only the file's version history has it. `nowAt`: the
 * file went to another name, the one it has on the server, as when the name
 * it was given here is taken there.
 */
export type ConflictResolution = { retainedPaths: string[]; inHistory?: true; nowAt?: string }

/** A guard against a bug turning one sync into an endless loop; normal syncs stop long before. */
const MAX_ROUNDS = 1000
/** How often one sync puts changes on top of newer text while people type in the same note. The next sync tries again. */
const MAX_LIVE_MERGES = 6

export class ProjectSync {
  private listeners = new Set<(event: SyncEvent) => void>()
  private readonly imageTransfers = new Map<string, import("./cacheRemoteImages").ImageTransfer>()

  /** The newest revision each project's title, role and archived state were taken from: a list on its way can be from before what the person just changed. */
  private readonly described = new Map<string, number>()

  constructor(
    private readonly db: ProjectDatabase,
    private readonly remote: ProjectRemote,
    readonly partition: string,
    private readonly lock: Lock = defaultLock(),
  ) {}

  subscribe(listener: (event: SyncEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: SyncEvent) {
    for (const listener of this.listeners) listener(event)
  }

  private locked<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    return this.lock(`elaborating-sync:${this.partition}:${projectId}`, work)
  }

  listLocal(): Promise<LocalProject[]> {
    return this.db.listProjects(this.partition)
  }

  /** Remove a project and all of its files and folders from this device, waiting for any sync of it to finish. */
  async forget(projectId: string, beforeDelete?: (tx: StorageTransaction) => Promise<void>): Promise<void> {
    await this.locked(projectId, () => this.db.transaction(this.partition, "readwrite", async (tx) => {
      await beforeDelete?.(tx)
      await tx.deleteProject(projectId)
    }))
    this.emit({ type: "changed", projectId })
  }

  /** A new project on this device. The server gets it on the next sync. */
  async createProject(title: string): Promise<LocalProject> {
    const project: LocalProject = {
      partition: this.partition,
      id: crypto.randomUUID(),
      title,
      pendingTitle: null,
      role: "owner",
      revision: 0,
      created: false,
      archivedAt: null,
      syncError: null,
      pending: null,
    }
    await this.db.transaction(this.partition, "readwrite", async (tx) => {
      if (await tx.getProject(project.id)) throw new Error("A project with this id is already on this device.")
      await tx.putProject(project)
    })
    this.emit({ type: "changed", projectId: project.id })
    return project
  }

  /** Rename a project on this device; the new title is sent on the next sync. */
  async rename(projectId: string, title: string): Promise<void> {
    await this.db.transaction(this.partition, "readwrite", async (tx) => {
      const project = await tx.getProject(projectId)
      if (!project) throw new Error("This project is not on this device.")
      if (!canEdit(project.role)) throw new Error("You can view this project but not change it.")
      await tx.putProject({ ...project, pendingTitle: title === project.title ? null : title })
    })
    this.emit({ type: "changed", projectId })
  }

  /** Clear a stopped sync (after the person fixed the cause) and sync again. */
  async retry(projectId: string, signal?: AbortSignal): Promise<SyncOutcome> {
    signal?.throwIfAborted()
    await this.updateProject(projectId, (project) => ({ ...project, syncError: null, syncErrorDetail: null }))
    this.emit({ type: "changed", projectId })
    return this.sync(projectId, signal)
  }

  /**
   * Refresh project details from the server and pull changes into the
   * projects on this device. Projects not yet on this device are only listed.
   */
  async refresh(): Promise<RemoteProject[]> {
    // Read before asking for the list: a project the server creates while the list is on its way is not in it.
    const local = (await this.db.listProjects(this.partition)).filter((project) => project.created)
    const described = new Map(this.described)
    const remote = await this.remote.listProjects()
    const byId = new Map(remote.map((entry) => [entry.id, entry]))
    // A project no longer listed was deleted by its owner, or the person's access ended.
    const gone = local.filter((project) => !byId.has(project.id) && project.syncError !== "deleted").map((project) => project.id)
    const deleted = new Set(gone.length > 0 ? await this.remote.deletedProjects(gone) : [])
    for (const project of local) {
      const entry = byId.get(project.id) ?? null
      // Nor is one the person was invited to again and accepted meanwhile.
      if (!entry && this.described.get(project.id) !== described.get(project.id)) continue
      await this.takeDetails(project, entry, deleted.has(project.id))
    }
    return remote
  }

  /** Take in one project's details as the server just returned them (after archiving it, say), if it is on this device. */
  async adopt(entry: RemoteProject): Promise<void> {
    const local = await this.db.transaction(this.partition, "readonly", (tx) => tx.getProject(entry.id))
    if (local?.created) await this.takeDetails(local, entry)
  }

  /** Update a project on this device from the server's details (none: access is gone, or with `deleted` the project), and pull what it lacks. */
  private async takeDetails(local: LocalProject, entry: RemoteProject | null, deleted = false): Promise<void> {
    await this.updateDetails(local.id, entry, deleted)
    if (entry && entry.revision > local.revision) await this.locked(local.id, () => this.pull(local.id, entry.revision))
  }

  /**
   * A project's title, role and archived state as the server lists them
   * (none: access is gone, or with `deleted` the project). Nothing when the
   * project has left this device since it was read, as when the person
   * removes it while a refresh is on its way.
   */
  private async updateDetails(projectId: string, entry: RemoteProject | null, deleted = false): Promise<void> {
    if (entry) {
      if (entry.revision < (this.described.get(projectId) ?? 0)) return
      this.described.set(projectId, entry.revision)
    }
    const updated = await this.updateProject(projectId, async (current, tx) => {
      if (!entry) return { ...current, syncError: deleted || current.syncError === "deleted" ? "deleted" : "access-lost", syncErrorDetail: null }
      // Someone who can only read it again has access too, unless a change of
      // theirs still waits, also one half sent: the server would refuse it, so
      // it stays stopped here until they may edit again.
      const resumed = (current.syncError === "archived" && !entry.archived_at)
        || (current.syncError === "access-lost" && (canEdit(entry.role) || await hasNoLocalChanges(tx, current)))
      return {
        ...current,
        title: entry.title,
        pendingTitle: current.pendingTitle === entry.title ? null : current.pendingTitle,
        role: entry.role,
        archivedAt: entry.archived_at,
        syncError: resumed ? null : current.syncError,
        syncErrorDetail: resumed || current.syncError === null ? null : current.syncErrorDetail,
      }
    }, { ifPresent: true })
    if (updated) this.emit({ type: "changed", projectId })
  }

  /** Bring a project from the server onto this device. */
  async download(entry: RemoteProject, options: DownloadOptions = {}): Promise<LocalProject> {
    await this.db.transaction(this.partition, "readwrite", async (tx) => {
      if (await tx.getProject(entry.id)) return
      await tx.putProject({
        partition: this.partition,
        id: entry.id,
        title: entry.title,
        pendingTitle: null,
        role: entry.role,
        revision: 0,
        ...(entry.revision > 0 ? { partial: { revision: entry.revision, metadata: false } } : {}),
        created: true,
        archivedAt: entry.archived_at,
        syncError: null,
        pending: null,
      })
    })
    await this.locked(entry.id, () => this.pull(entry.id, entry.revision, options))
    const project = await this.db.transaction(this.partition, "readonly", (tx) => tx.getProject(entry.id))
    if (!project) throw new Error("This project could not be kept on this device.")
    return project
  }

  /** Read a newly requested path without waiting for unrelated metadata or offline work. */
  async requestFile(projectId: string, path: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const { project, file } = await this.db.transaction(this.partition, "readonly", async tx => ({ project: await tx.getProject(projectId), file: await tx.getFile(projectId, path) }))
    if (!project?.created || !project.partial || project.syncError === "access-lost" || project.syncError === "deleted") return
    if (file?.kind === "image" && file.asset && !file.draft?.asset) {
      await this.cacheRemoteImages(projectId, [file.asset], signal)
      return
    }
    if (project.partial.metadata || !this.remote.requestedFile) return
    const requested = await this.remote.requestedFile(projectId, path, project.partial.revision, signal)
    signal?.throwIfAborted()
    if (!requested) return
    const { applyRemoteFiles } = await import("./pullFiles")
    signal?.throwIfAborted()
    const applied = await this.db.transaction(this.partition, "readwrite", async tx => {
      signal?.throwIfAborted()
      const current = await tx.getProject(projectId)
      if (!current?.partial || current.partial.revision !== project.partial!.revision || current.pending || current.syncError === "access-lost" || current.syncError === "deleted") return false
      await applyRemoteFiles(tx, this.partition, projectId, [requested], [], current.revision)
      return true
    })
    if (!applied) return
    this.emit({ type: "changed", projectId })
    if (requested.kind === "image" && requested.asset) await this.cacheRemoteImages(projectId, [requested.asset], signal)
  }

  /**
   * Send this device's changes, then take in the server's. Serialized per
   * project across tabs. The outcome's projectId differs from the argument
   * when the project had to take a fresh id (see `rekeyed` events).
   */
  sync(projectId: string, signal?: AbortSignal): Promise<SyncOutcome> {
    return this.locked(projectId, async () => {
      signal?.throwIfAborted()
      const outcome = await this.push(projectId)
      // A sent mutation is acknowledged durably before optional pull cancellation.
      signal?.throwIfAborted()
      // Refused, or no longer listed (below): the owner may have deleted the project.
      if (outcome.status === "stopped" && outcome.reason === "access-lost") return (await this.deletedOutcome(outcome.projectId)) ?? outcome
      if (outcome.status !== "synced") return outcome
      try {
        const entry = (await this.remote.listProjects(signal)).find((candidate) => candidate.id === outcome.projectId)
        if (entry) {
          // The role and archived state follow too, so a new role or an unarchive shows without waiting for a refresh.
          await this.updateDetails(outcome.projectId, entry)
          await this.pull(outcome.projectId, entry.revision, { signal })
        } else {
          // No longer listed: its owner deleted it, or, as `refresh()` finds, the person's access ended.
          const deleted = await this.deletedOutcome(outcome.projectId)
          if (deleted) return deleted
          await this.updateDetails(outcome.projectId, null)
          return { status: "stopped", projectId: outcome.projectId, reason: "access-lost", message: stoppedSyncMessage("access-lost") }
        }
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof RemoteError && error.kind === "network") return { status: "offline", projectId: outcome.projectId, message: error.message }
        throw error
      }
      return outcome
    })
  }

  /** When the project's owner deleted it: marks it so, and says so; else (or offline) null. */
  private async deletedOutcome(projectId: string): Promise<SyncOutcome | null> {
    const project = await this.db.transaction(this.partition, "readonly", (tx) => tx.getProject(projectId))
    if (!project?.created) return null
    let deleted: string[]
    try {
      deleted = await this.remote.deletedProjects([projectId])
    } catch (error) {
      if (error instanceof RemoteError && error.kind === "network") return null
      throw error
    }
    if (!deleted.includes(projectId)) return null
    await this.updateDetails(projectId, null, true)
    return { status: "stopped", projectId, reason: "deleted", message: stoppedSyncMessage("deleted") }
  }

  private async push(startId: string): Promise<SyncOutcome> {
    let projectId = startId
    let liveMerges = 0
    let notice: string | undefined
    const held = new Set<string>()
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const step = await this.db.transaction(this.partition, "readwrite", async (tx) => {
        const project = await tx.getProject(projectId)
        if (!project) throw new Error("This project is not on this device.")
        if (project.syncError) return { kind: "stopped" as const, reason: project.syncError, detail: project.syncErrorDetail }
        if (!project.created) return { kind: "create" as const, title: project.pendingTitle ?? project.title }
        if (project.pending) return { kind: "send" as const, pending: project.pending }
        if (project.pendingTitle !== null) return { kind: "rename" as const, title: project.pendingTitle }
        if (!canEdit(project.role)) return { kind: "done" as const }
        const files = await tx.listFiles(projectId)
        if (await settleLeftovers(tx, projectId, files)) return { kind: "settled" as const }
        const pending = await nextBatch(tx, project, files.filter((file) => !held.has(file.localId)))
        if (!pending) return { kind: "done" as const }
        await tx.putProject({ ...project, pending })
        return { kind: "send" as const, pending }
      })

      if (step.kind === "done") return { status: "synced", projectId, ...(notice ? { notice } : {}), ...(held.size > 0 ? { waiting: true as const } : {}) }
      if (step.kind === "stopped") return { status: "stopped", projectId, reason: step.reason, message: stoppedSyncMessage(step.reason, step.detail) }
      if (step.kind === "settled") {
        this.emit({ type: "changed", projectId })
        continue
      }
      try {
        if (step.kind === "create") {
          let summary: RemoteProject
          try {
            summary = await this.remote.createProject(projectId, step.title)
          } catch (error) {
            if (!(error instanceof RemoteError) || error.kind !== "unavailable") throw error
            const newId = await this.rekey(projectId)
            this.emit({ type: "rekeyed", projectId, newId })
            projectId = newId
            continue
          }
          // A retried create returns the project as first created; keep any later title pending.
          await this.updateProject(projectId, (project) => {
            const wanted = project.pendingTitle ?? project.title
            return {
              ...project,
              created: true,
              title: summary.title,
              pendingTitle: wanted === summary.title ? null : wanted,
              role: summary.role ?? project.role,
              archivedAt: summary.archived_at,
            }
          })
        } else if (step.kind === "rename") {
          const summary = await this.remote.renameProject(projectId, step.title)
          this.described.set(projectId, summary.revision)
          await this.updateProject(projectId, (project) => ({
            ...project,
            title: summary.title,
            pendingTitle: project.pendingTitle === step.title ? null : project.pendingTitle,
            // A rename is a revision of its own; nothing else changed if it directly follows ours.
            revision: project.revision === summary.revision - 1 ? summary.revision : project.revision,
          }))
        } else {
          step.pending = await this.uploadPendingImages(projectId, step.pending)
          const result = await this.remote.saveFiles(projectId, step.pending.mutationId, step.pending.changes)
          if (result.status === "conflict") await this.cacheRemoteImages(projectId, result.conflicts.flatMap((conflict) => conflict.current?.asset ? [conflict.current.asset] : []))
          const { merged, rest } = await this.putLiveTogether(projectId, step.pending, result)
          if (rest) await this.acknowledge(projectId, step.pending, rest)
          if (merged && ++liveMerges === MAX_LIVE_MERGES) {
            this.emit({ type: "changed", projectId })
            return { status: "incomplete", projectId, message: "Others are typing in this note. Your changes are on this device and will be sent again." }
          }
        }
      } catch (error) {
        if (!(error instanceof RemoteError)) throw error
        const without = step.kind === "send" && error.kind === "limit" ? await this.goOnWithout(projectId, step.pending) : null
        if (without) {
          for (const localId of without.held) held.add(localId)
          notice = without.notice
          this.emit({ type: "changed", projectId })
          continue
        }
        const stopped = await this.handleError(projectId, step.kind === "send" ? step.pending : null, error)
        if (stopped) return stopped
      }
      this.emit({ type: "changed", projectId })
    }
    return { status: "incomplete", projectId, message: "More changes are waiting. Sync again to send them." }
  }

  /** Go on without kept copies the project has no room for, so they never stop the rest. Null for any other batch. */
  private goOnWithout(projectId: string, pending: PendingSave) {
    return this.db.transaction(this.partition, "readwrite", async (tx) => {
      const project = await tx.getProject(projectId)
      if (!project || project.pending?.mutationId !== pending.mutationId) return null
      const without = await withoutRoom(tx, projectId, pending)
      if (without) await tx.putProject({ ...project, pending: null })
      return without
    })
  }

  private async handleError(projectId: string, pending: PendingSave | null, error: RemoteError): Promise<SyncOutcome | null> {
    if (error.kind === "image-expired") return null
    if (error.kind === "network" && error.detail === BUSY) return { status: "incomplete", projectId, message: error.message, again: true }
    if (error.kind === "network") return { status: "offline", projectId, message: error.message }
    // A per-account limit resets with time: keep the batch, with its mutation id, for the next sync.
    if (error.kind === "account-limit") return { status: "incomplete", projectId, message: error.message }
    if (error.kind === "path-taken" && pending && (await this.markPathTaken(projectId, pending, error.detail))) return null
    const reason: NonNullable<LocalProject["syncError"]> =
      error.kind === "access" ? "access-lost" : error.kind === "archived" ? "archived" : error.kind === "limit" ? "limit" : "invalid"
    const detail = reason === "invalid" || reason === "limit" ? safeSyncErrorDetail(error.message) : null
    await this.updateProject(projectId, (project) => ({
      ...project,
      syncError: reason,
      syncErrorDetail: detail,
      archivedAt: reason === "archived" ? (project.archivedAt ?? new Date().toISOString()) : project.archivedAt,
      // Access may come back; keep the batch so it is retried with the same mutation id.
      pending: reason === "access-lost" ? project.pending : null,
    }))
    this.emit({ type: "changed", projectId })
    return { status: "stopped", projectId, reason, message: stoppedSyncMessage(reason, detail) }
  }

  /** Change a project on this device; true when it did. Missing, it throws, or with `ifPresent` changes nothing. */
  private async updateProject(projectId: string, change: (project: LocalProject, tx: StorageTransaction) => LocalProject | Promise<LocalProject>, { ifPresent = false } = {}): Promise<boolean> {
    return this.db.transaction(this.partition, "readwrite", async (tx) => {
      const project = await tx.getProject(projectId)
      if (!project) {
        if (ifPresent) return false
        throw new Error("This project is not on this device.")
      }
      await tx.putProject(await change(project, tx))
      return true
    })
  }

  /** Give a local project a fresh id, keeping all its files. Used when the server says the id is taken. */
  private async rekey(oldId: string): Promise<string> {
    const newId = crypto.randomUUID()
    await this.db.transaction(this.partition, "readwrite", async (tx) => {
      const project = await tx.getProject(oldId)
      if (!project) throw new Error("This project is not on this device.")
      const files = await tx.listFiles(oldId)
      const folders = await tx.listFolders(oldId)
      const assets = await tx.listAssets(oldId)
      await tx.deleteProject(oldId)
      await tx.putProject({ ...project, id: newId })
      for (const file of files) await tx.putFile({ ...file, projectId: newId })
      for (const folder of folders) await tx.putFolder({ ...folder, projectId: newId })
      for (const asset of assets) await tx.putAsset({ ...asset, projectId: newId, uploaded: false })
    })
    return newId
  }

  private async uploadPendingImages(projectId: string, pending: PendingSave): Promise<PendingSave> {
    if (!pending.changes.some(change => change.op === "asset" || change.op === "move" && change.asset_id)) return pending
    const { ImageUploads } = await import("./uploadImages")
    return new ImageUploads(this.db, this.remote, this.partition).uploadPendingImages(projectId, pending)
  }

  /** Cache originals and previews before a remote revision is considered available offline. */
  private async cacheRemoteImages(projectId: string, assets: ImageAsset[], signal?: AbortSignal): Promise<void> {
    if (assets.length === 0) return
    const { cacheRemoteImages } = await import("./cacheRemoteImages")
    await cacheRemoteImages(this.db, this.remote, this.partition, projectId, assets, () => this.emit({type: "changed", projectId}), signal, this.imageTransfers)
  }

  /** Settle what the refused save changed in notes people edit live. `rest` is what is left to acknowledge. */
  private async putLiveTogether(projectId: string, pending: PendingSave, result: SaveResult): Promise<{ merged: boolean; rest: SaveResult | null }> {
    if (result.status === "saved" || !result.conflicts.some(({ current }) => current?.live)) return { merged: false, rest: result }
    const { mergeLive } = await import("./liveMerge")
    return mergeLive(this.db, this.partition, projectId, pending, result)
  }

  private async acknowledge(projectId: string, pending: PendingSave, result: SaveResult): Promise<void> {
    await this.db.transaction(this.partition, "readwrite", async (tx) => {
      const project = await tx.getProject(projectId)
      if (!project || project.pending?.mutationId !== pending.mutationId) return
      const files = new Map((await tx.listFiles(projectId)).map((file) => [file.localId, file]))

      if (result.status === "saved") {
        for (const [index, entry] of pending.files.entries()) {
          const file = files.get(entry.localId)
          if (!file) continue
          const applied = result.changes[index]
          const savedAsset = entry.asset ? (await tx.getAsset(projectId, entry.asset.id))?.asset ?? entry.asset : null
          const base =
            entry.sentPath === null || !applied?.id || !applied.version
              ? null
              : { id: applied.id, path: entry.sentPath, version: applied.version, content: entry.sentContent ?? "", ...(entry.kind === "image" ? { kind: "image" as const, asset_id: savedAsset?.id ?? null, asset: savedAsset } : {}) }
          const next: LocalFile = { ...file, base, conflict: null }
          if (base === null && next.content === null) {
            // Deleted on both sides; keep only an unsaved draft, if any.
            if (next.draft) await tx.putFile({ ...next, batch: null })
            else await tx.deleteFile(projectId, file.path)
            continue
          }
          await tx.putFile({ ...next, batch: isDirty(next) ? next.batch : null })
        }
        const folders = await tx.listFolders(projectId)
        for (const sent of pending.folders) {
          const folder = folders.find((candidate) => candidate.path === sent.path)
          if (!folder) continue
          if (!sent.local && !folder.local) await tx.deleteFolder(projectId, folder.path)
          else await tx.putFolder({ ...folder, base: sent.local, batch: folder.local === sent.local ? null : folder.batch })
        }
        await tx.putProject({
          ...project,
          pending: null,
          // Our save is the only change in its revision; if we had the one before, we have this one.
          revision: project.revision === result.project.revision - 1 ? result.project.revision : project.revision,
        })
        return
      }

      // Conflicts: record on each file what the server has; nothing was saved.
      const marks = new Map<string, { current: FileConflict["current"]; pathTaken: boolean; stale: boolean }>()
      for (const conflict of result.conflicts) {
        const index = pending.changes.findIndex(
          (change) => change.path === conflict.path || (change.op === "move" && change.to === conflict.path),
        )
        const entry = index >= 0 ? pending.files[index] : undefined
        const file = entry ? files.get(entry.localId) : undefined
        if (!entry || !file) continue
        const change = pending.changes[index]
        const mark = marks.get(entry.localId) ?? { current: null, pathTaken: false, stale: false }
        if (change.op === "move" && change.to === conflict.path) mark.pathTaken = true
        else {
          mark.stale = true
          mark.current = conflict.current
        }
        marks.set(entry.localId, mark)
      }
      if (marks.size === 0) {
        // Every conflict names a file in the batch; if none does, retrying would repeat this forever.
        await tx.putProject({ ...project, pending: null, syncError: "invalid", syncErrorDetail: "The server returned an unrecognized save conflict." })
        return
      }
      for (const [localId, mark] of marks) {
        const known = files.get(localId)!
        const deleted = known.content === null && !known.draft
        // Settling one file of a diagram can have put this one back already.
        const file = deleted ? await recordNow(tx, projectId, known) : known
        if (!file || (await leftName(tx, projectId, file, pending, mark.stale))) continue
        // Only the path is taken: the server's copy of this file is still the one this device has.
        const current = mark.stale ? mark.current : file.base ? { id: file.base.id, version: file.base.version, content: file.base.content, ...(file.base.kind === "image" ? { kind: "image" as const, asset_id: file.base.asset_id, asset: file.base.asset } : {}) } : null
        if (deleted) {
          await letOtherDeviceWin(tx, projectId, file, current)
          continue
        }
        // Two devices can independently generate exactly the same files
        // for a diagram. Accept the server version only for an unchanged
        // put of the same text at the same name, never a move or replacement.
        const sent = pending.files.find(entry => entry.localId === localId)
        if (current && !mark.pathTaken && sent?.sentPath === file.path && sent.sentContent === current.content &&
          file.content === current.content && current.kind !== "image" && file.kind !== "image" &&
          (!file.base || (file.base.path === file.path && file.base.id === current.id)) &&
          (file.path.endsWith(".excalidraw") || /\.d2\.json$/i.test(file.path))) {
          // The canvas drops the source extension. The sidecar retains its case.
          const source = file.path.endsWith(".excalidraw") ? companionPaths(file.path)[0] : file.path.slice(0, -".json".length)
          const diagram = await tx.getFile(projectId, source) ??
            (file.path.endsWith(".excalidraw") ? await tx.getFile(projectId, source.slice(0, -2) + "D2") : null)
          if (diagram && diagram.content !== null) {
            const base = { id: current.id, version: current.version, path: file.path, content: current.content }
            await tx.putFile({ ...file, base, conflict: null, batch: null })
            continue
          }
        }
        // The server has nothing under the name it was sent for. Where it went, the pull that follows finds out (pullFiles.ts).
        const base = file.base && current === null && !mark.pathTaken ? { ...file.base, path: file.path } : file.base
        await tx.putFile({ ...file, base, conflict: { current, pathTaken: mark.pathTaken } })
      }
      await tx.putProject({ ...project, pending: null })
    })
  }

  /**
   * The server refused a save because a path it adds is taken (`detail` names
   * it). A file that wanted the path is marked; a folder that wanted it is
   * dropped, since an empty folder holds nothing to lose. False when nothing
   * in the batch matches, so sync stops instead of retrying forever.
   */
  private async markPathTaken(projectId: string, pending: PendingSave, detail: string | null): Promise<boolean> {
    return this.db.transaction(this.partition, "readwrite", async (tx) => {
      const project = await tx.getProject(projectId)
      if (!project || project.pending?.mutationId !== pending.mutationId || detail === null) return false
      const entry = pending.files.find((candidate) => candidate.sentPath === detail)
      const file = entry && (await tx.listFiles(projectId)).find((candidate) => candidate.localId === entry.localId)
      const folder = pending.folders.some((candidate) => candidate.path === detail && candidate.local)
        ? (await tx.listFolders(projectId)).find((candidate) => candidate.path === detail)
        : undefined
      if (file && (await leftName(tx, projectId, file, pending, false))) {
        // Sent again under the name it has now.
      } else if (file) {
        const current = file.base ? { id: file.base.id, version: file.base.version, content: file.base.content, ...(file.base.kind === "image" ? { kind: "image" as const, asset_id: file.base.asset_id, asset: file.base.asset } : {}) } : null
        if (file.content === null && !file.draft) await letOtherDeviceWin(tx, projectId, file, current)
        else await tx.putFile({ ...file, conflict: { current, pathTaken: true } })
      } else if (folder) {
        if (folder.base) await tx.putFolder({ ...folder, local: true })
        else await tx.deleteFolder(projectId, folder.path)
      } else {
        return false
      }
      await tx.putProject({ ...project, pending: null })
      return true
    })
  }

  /** Take in the server's changes after this device's revision, up to `remoteRevision`. Call under the project lock. */
  private async pull(projectId: string, remoteRevision: number, options: DownloadOptions = {}): Promise<void> {
    const { signal } = options
    signal?.throwIfAborted()
    const project = await this.db.transaction(this.partition, "readonly", tx => tx.getProject(projectId))
    // A batch in flight is settled by push, before pulling authoritative copies.
    if (!project?.created || project.pending) {
      await options.ready?.()
      return
    }
    if (remoteRevision <= project.revision) {
      // A legacy revision-zero row was conservatively marked unknown during
      // upgrade. The authenticated catalog confirms that it is truly empty.
      if (project.partial && project.revision === 0 && remoteRevision === 0) {
        await this.updateProject(projectId, current => {
          const complete = { ...current }
          delete complete.partial
          return complete
        })
        this.emit({ type: "changed", projectId })
      }
      await options.ready?.()
      return
    }
    const since = project.revision
    await this.updateProject(projectId, current => ({ ...current, partial: { revision: remoteRevision, metadata: false } }))
    const metadata = Promise.all([
      this.remote.changedFiles(projectId, since, remoteRevision, signal),
      this.remote.deletedFiles(projectId, since, remoteRevision, signal),
      this.remote.folders(projectId, signal),
    ])
    // A failure remains observed while the independent requested-file read runs.
    void metadata.catch(() => {})
    const applying = import("./pullFiles")
    void applying.catch(() => {})
    let shown = false
    const ready = async () => {
      if (shown) return
      signal?.throwIfAborted()
      shown = true
      await options.ready?.()
    }
    if (options.path && this.remote.requestedFile) {
      const requested = await this.remote.requestedFile(projectId, options.path, remoteRevision, signal)
      signal?.throwIfAborted()
      if (requested) {
        const { applyRemoteFiles } = await applying
        await this.db.transaction(this.partition, "readwrite", async tx => {
          signal?.throwIfAborted()
          const current = await tx.getProject(projectId)
          if (!current || current.revision !== since || current.pending) return
          await applyRemoteFiles(tx, this.partition, projectId, [requested], [], since)
        })
        this.emit({ type: "changed", projectId })
        if (requested.kind === "image" && requested.asset) await this.cacheRemoteImages(projectId, [requested.asset], signal)
        await ready()
      }
    }
    const [changed, deleted, folders] = await metadata
    const { applyRemoteFiles, applyRemoteFolders } = await applying
    signal?.throwIfAborted()
    const published = await this.db.transaction(this.partition, "readwrite", async tx => {
      signal?.throwIfAborted()
      const current = await tx.getProject(projectId)
      if (!current || current.revision !== since || current.pending) return false
      await applyRemoteFiles(tx, this.partition, projectId, changed, deleted, since)
      await applyRemoteFolders(tx, this.partition, projectId, folders)
      await tx.putProject({ ...current, partial: { revision: remoteRevision, metadata: true } })
      return true
    })
    if (!published) return
    this.emit({ type: "changed", projectId })
    await ready()
    await this.cacheRemoteImages(projectId, changed.flatMap(file => file.kind === "image" && file.asset ? [file.asset] : []), signal)
    const latest = (await this.remote.listProjects(signal)).find(entry => entry.id === projectId)
    signal?.throwIfAborted()
    if (!latest) {
      if (!await this.deletedOutcome(projectId)) await this.updateDetails(projectId, null)
      throw new RemoteError("access", "Your access to this project ended while its offline copy was being prepared.")
    }
    await this.updateDetails(projectId, latest)
    const applied = await this.db.transaction(this.partition, "readwrite", async tx => {
      signal?.throwIfAborted()
      const current = await tx.getProject(projectId)
      if (!current || current.revision !== since || current.pending) return false
      const reached = await applyRemoteFiles(tx, this.partition, projectId, changed, deleted, remoteRevision)
      await applyRemoteFolders(tx, this.partition, projectId, folders)
      const complete = { ...current, revision: Math.max(since, reached) }
      delete complete.partial
      await tx.putProject(complete)
      return true
    })
    if (applied) this.emit({ type: "changed", projectId })
  }

  /**
   * Settle a conflicted file, with its companions: a diagram's source, canvas
   * and layout are one choice, since the workbench shows only its source.
   * - mine: keep this device's version; the next sync replaces the server's.
   *   Not possible when the path is taken: move the file to another path instead.
   * - theirs, both: take the server's version.
   * The source can be gone already, when only the canvas was changed here and
   * the diagram was renamed on another device: the choice is about what is left.
   * The version not chosen is copied beside it first, in the same
   * transaction, so a write that fails leaves the conflict as it was. The
   * choice waits for no sync: conflicted files are never being sent, and a
   * pull reads each file again in the transaction that changes it.
   */
  async resolve(projectId: string, path: string, choice: ConflictChoice): Promise<ConflictResolution> {
    const resolution = await this.db.transaction(this.partition, "readwrite", async (tx) => {
      const members: LocalFile[] = []
      for (const name of [path, ...companionPaths(path)]) {
        const member = await tx.getFile(projectId, name)
        if (member) members.push(member)
      }
      // A shape moved on two devices leaves the source as it was: only its hidden files are then in conflict.
      if (!members.some((member) => member.conflict)) throw new Error(`${path} has no conflict to resolve.`)
      const taken = choice === "mine" && members.find((member) => member.conflict?.pathTaken)
      if (taken) throw new Error(`${taken.path} is taken on the server. Keep both to save yours under another name.`)
      const retained = await retain(tx, projectId, path, members, choice === "mine" ? "other copy" : "my copy")
      for (const member of members) {
        if (choice === "mine") {
          if (member.conflict) await keepMine(tx, projectId, member, member.conflict.current)
        } else if (member.conflict) await takeTheirs(tx, projectId, member, isRenamedThere(member) ? member.base : member.conflict.current)
        // Changed only here: it goes back too, so the server's source never gets this device's layout.
        else if (isDirty(member) || member.draft) await takeTheirs(tx, projectId, member, member.base)
      }
      if (choice === "mine") return retained
      const own = members.find((member) => member.path === path)
      const now = await recordNow(tx, projectId, own ?? members[0])
      // A diagram's code can have gone to its new name ahead of what was changed here, which is there now too.
      const nowAt = own || !now ? now?.path : companionPaths(now.path)[0]
      return nowAt !== undefined && nowAt !== path && (await tx.getFile(projectId, nowAt)) ? { ...retained, nowAt } : retained
    })
    this.emit({ type: "changed", projectId })
    return resolution
  }
}

async function hasNoLocalChanges(tx: StorageTransaction, project: LocalProject): Promise<boolean> {
  if (project.pending || project.pendingTitle !== null) return false
  if ((await tx.listFiles(project.id)).some(file => isDirty(file) || file.conflict !== null)) return false
  return (await tx.listFolders(project.id)).every(folder => folder.local === folder.base)
}

/** The next group of changes to send, or null when everything is synced. */
async function nextBatch(tx: StorageTransaction, project: LocalProject, files: LocalFile[]): Promise<PendingSave | null> {
  const folders = (await tx.listFolders(project.id)).filter((folder) => folder.local !== folder.base)
  const folderChange = (folder: LocalFolder): SaveChange => ({ op: folder.local ? "mkdir" : "rmdir", path: folder.path })
  for (const group of groupFiles(files)) {
    if (group.some((file) => file.conflict !== null)) continue
    const members = group.filter(isDirty)
    if (members.length === 0) continue
    // Folders made or removed in the same local save (a folder move) go in the same change.
    const batches = new Set(group.flatMap((file) => (file.batch === null ? [] : [file.batch])))
    const withFiles = folders.filter((folder) => folder.batch !== null && batches.has(folder.batch))
    if (members.length + withFiles.length > MAX_ENTRIES) throw new Error("Too many files were changed together to sync at once.")
    const items = await firstSave(tx, project.id, [
      ...members.map((file): Item => ({
        change: changeFor(file),
        file,
        sent: {
          localId: file.localId,
          sentPath: file.content === null ? null : file.path,
          sentContent: file.content,
          ...(file.kind === "image" ? { kind: "image" as const, asset_id: file.asset?.id ?? null, asset: file.asset } : {}),
        },
      })),
      ...withFiles.map((folder): Item => ({ change: folderChange(folder), folder: { path: folder.path, local: folder.local } })),
    ])
    return {
      mutationId: crypto.randomUUID(),
      changes: items.map((item) => item.change),
      files: items.flatMap((item) => item.sent ?? []),
      folders: items.flatMap((item) => item.folder ?? []),
    }
  }
  // A folder saved with files waits for them, so the server never has one without the other.
  const waiting = new Set(files.flatMap((file) => (file.batch !== null && (isDirty(file) || file.conflict !== null) ? [file.batch] : [])))
  const alone = folders.filter((folder) => folder.batch === null || !waiting.has(folder.batch)).slice(0, MAX_ENTRIES)
  if (alone.length === 0) return null
  return {
    mutationId: crypto.randomUUID(),
    changes: alone.map(folderChange),
    files: [],
    folders: alone.map((folder) => ({ path: folder.path, local: folder.local })),
  }
}

/**
 * Groups of files that must sync together: files from one local save, and
 * D2 sources with their companions. Groups that free a path (a delete or a
 * move) go first, so a later group can reuse it.
 */
function groupFiles(files: LocalFile[]): LocalFile[][] {
  const relevant = files.filter((file) => isDirty(file) || file.conflict !== null)
  const parent = new Map(relevant.map((file) => [file.localId, file.localId]))
  const find = (id: string): string => {
    const next = parent.get(id)!
    if (next === id) return id
    const root = find(next)
    parent.set(id, root)
    return root
  }
  const union = (a: string, b: string) => parent.set(find(a), find(b))
  const byBatch = new Map<string, string>()
  const byPath = new Map(relevant.map((file) => [file.path, file.localId]))
  for (const file of relevant) {
    if (file.batch) {
      const first = byBatch.get(file.batch)
      if (first) union(file.localId, first)
      else byBatch.set(file.batch, file.localId)
    }
    for (const companion of companionPaths(file.path)) {
      const other = byPath.get(companion)
      if (other) union(file.localId, other)
    }
  }
  const groups = new Map<string, LocalFile[]>()
  for (const file of relevant) {
    const root = find(file.localId)
    groups.set(root, [...(groups.get(root) ?? []), file])
  }
  const frees = (group: LocalFile[]) => group.some((file) => fileState(file) === "deleted" || fileState(file) === "moved")
  const first = (group: LocalFile[]) => group.map((file) => file.path).sort()[0]
  return [...groups.values()].sort((a, b) => {
    if (frees(a) !== frees(b)) return frees(a) ? -1 : 1
    return first(a) < first(b) ? -1 : first(a) > first(b) ? 1 : 0
  })
}

function changeFor(file: LocalFile): SaveChange {
  const base = file.base
  switch (fileState(file)) {
    case "created":
      return file.kind === "image" && file.asset ? { op: "asset", path: file.path, asset_id: file.asset.id } : { op: "put", path: file.path, content: file.content! }
    case "changed":
      return file.kind === "image" && file.asset ? { op: "asset", path: file.path, asset_id: file.asset.id, base_version: base!.version } : { op: "put", path: file.path, content: file.content!, base_version: base!.version }
    case "moved":
      return {
        op: "move",
        path: base!.path,
        to: file.path,
        base_version: base!.version,
        ...(file.kind === "image" && file.asset && file.asset.id !== base!.asset?.id ? { asset_id: file.asset.id } : file.content !== base!.content ? { content: file.content! } : {}),
      }
    case "deleted":
      return { op: "delete", path: base!.path, base_version: base!.version }
    case "clean":
      throw new Error("A clean file has nothing to send.")
  }
}

/**
 * This file has another name on the server now (pullFiles.ts finds out). The
 * version there is taken as this device last had it, under that name: the
 * next pull brings anything newer.
 */
const isRenamedThere = (file: LocalFile) =>
  file.conflict !== null && file.conflict.current === null && !file.conflict.pathTaken && file.base !== null && file.base.path !== file.path

/** The server's copy of a file: what it had when the save was refused, or what this device last saw. */
const serverCopy = (file: LocalFile) => (file.conflict ? file.conflict.current : file.base)

/** Both versions of a file are the same, with no unsaved edits: choosing one loses nothing. */
function sameVersions(file: LocalFile): boolean {
  const other = serverCopy(file)
  return other !== null && !file.draft && other.content === file.content && (other.kind ?? "text") === (file.kind ?? "text") && (other.asset?.id ?? null) === (file.asset?.id ?? null)
}

/**
 * Copy the version a choice replaces to free names beside it: "my copy" is
 * this device's, with its unsaved edits still unsaved, and "other copy" the
 * server's. Companions are copied together, so a copied diagram opens as it
 * was; one whose source that side does not have (another device made a
 * drawing with the name of this diagram's canvas) is copied without it.
 * Returns the new paths, the chosen file's first; none when that version has
 * nothing in conflict, or when both are the same.
 */
async function retain(tx: StorageTransaction, projectId: string, path: string, members: LocalFile[], label: CopyLabel): Promise<ConflictResolution> {
  if (members.every(sameVersions)) return { retainedPaths: [] }
  const versions = members.flatMap((member) => {
    const version = label === "my copy" ? member : serverCopy(member)
    const draft = label === "my copy" ? member.draft : null
    return version && (version.content !== null || draft) ? [{ member, version, draft }] : []
  })
  if (versions[0]?.member.path !== path && !versions.some(({ member }) => member.conflict)) return { retainedPaths: [] }
  if (label === "other copy" && !roomFor(await tx.listFiles(projectId), versions.map(({ version }) => version))) return { retainedPaths: [], inHistory: true }
  const from = [path, ...companionPaths(path)]
  const copy = await copyPath(tx, projectId, path, label)
  const to = [copy, ...companionPaths(copy)]
  const batch = copyBatch(label)
  const retainedPaths: string[] = []
  for (const { member, version, draft } of versions) {
    const target = to[from.indexOf(member.path)]
    await tx.putFile({
      ...member,
      localId: crypto.randomUUID(),
      path: target,
      base: null,
      content: version.content,
      kind: version.kind ?? "text",
      asset_id: version.asset_id ?? null,
      asset: version.asset ?? null,
      batch,
      draft,
      conflict: null,
    })
    retainedPaths.push(target)
  }
  return { retainedPaths }
}

/** Keep this device's version of a conflicted file: the next sync saves it over the server's copy, or adds it again. */
async function keepMine(tx: StorageTransaction, projectId: string, file: LocalFile, conflicting: FileConflict["current"]) {
  const current = await dropTwins(tx, projectId, file, conflicting)
  const base = current ? { id: current.id, path: file.base?.path ?? file.path, version: current.version, content: current.content, ...(current.kind === "image" ? { kind: "image" as const, asset_id: current.asset_id, asset: current.asset } : {}) } : null
  if (base !== null || file.content !== null) await tx.putFile({ ...file, base, conflict: null })
  // Deleted on both sides; keep only an unsaved draft, if any.
  else if (file.draft) await tx.putFile({ ...file, base: null, conflict: null, batch: null })
  else await tx.deleteFile(projectId, file.path)
}

/** Drop this device's changes to a conflicted file and take the server's copy (or its absence). */
async function takeTheirs(tx: StorageTransaction, projectId: string, file: LocalFile, conflicting: FileConflict["current"]) {
  const current = await dropTwins(tx, projectId, file, conflicting)
  await tx.deleteFile(projectId, file.path)
  if (current === null) return
  const serverPath = file.base?.path ?? file.path
  if (await tx.getFile(projectId, serverPath)) {
    // Another file has its old place, and meets the server's copy when it syncs.
    await pullAgainFrom(tx, projectId, current.version - 1)
    return
  }
  await tx.putFile({
    ...file,
    path: serverPath,
    base: { id: current.id, path: serverPath, version: current.version, content: current.content, ...(current.kind === "image" ? { kind: "image" as const, asset_id: current.asset_id, asset: current.asset } : {}) },
    content: current.content,
    kind: current.kind ?? "text",
    asset_id: current.asset_id ?? null,
    asset: current.asset ?? null,
    batch: null,
    draft: null,
    conflict: null,
  })
}

/**
 * The server can have moved a file this device knows by another name onto the
 * path in conflict. One file on the server is one file here: that other
 * record goes when nothing changed in it (its unsaved edits stay), and keeps
 * the server's file when it has changes to send or a choice of its own to
 * make. Returns the server's copy, or null when another record keeps it.
 */
async function dropTwins(tx: StorageTransaction, projectId: string, file: LocalFile, current: FileConflict["current"]): Promise<FileConflict["current"]> {
  if (current === null) return null
  const twins = (await tx.listFiles(projectId)).filter((other) => other.localId !== file.localId && other.base?.id === current.id)
  if (twins.some((twin) => twin.base!.version > current.version || isDirty(twin) || twin.conflict)) {
    await pullAgainFrom(tx, projectId, current.version - 1)
    return null
  }
  for (const twin of twins) await dropRecord(tx, projectId, twin)
  // This device may never have seen the file itself, or what became of it since.
  await pullAgainFrom(tx, projectId, current.version - 1)
  return current
}

/** Forget a file's saved copy here, not its unsaved edits. */
async function dropRecord(tx: StorageTransaction, projectId: string, file: LocalFile) {
  // An unsaved picture is saved against the copy it was made on, and now there is none.
  if (file.draft) await tx.putFile({ ...file, base: null, content: null, batch: null, draft: file.draft.asset ? { ...file.draft, token: null } : file.draft })
  else await tx.deleteFile(projectId, file.path)
}

/** Have the next pull look at everything after this revision again. */
async function pullAgainFrom(tx: StorageTransaction, projectId: string, revision: number) {
  const project = await tx.getProject(projectId)
  if (project && project.revision > revision) await tx.putProject({ ...project, revision })
}

/**
 * The refused save was about a name this file has left while the save was on
 * its way: a new file, or one whose move was refused. It is sent under its
 * name of now, so there is nothing to choose. Forgets a new file deleted since.
 */
async function leftName(tx: StorageTransaction, projectId: string, file: LocalFile, pending: PendingSave, stale: boolean): Promise<boolean> {
  const sent = pending.files.find((entry) => entry.localId === file.localId)
  if (!sent || sent.sentPath === null || sent.sentPath === file.path || (file.base && stale)) return false
  if (!file.base && file.content === null && !file.draft) await tx.deleteFile(projectId, file.path)
  return true
}

/** A file's record as it is now, when the transaction may have put it back at its old path. Null when it is gone. */
async function recordNow(tx: StorageTransaction, projectId: string, file: LocalFile): Promise<LocalFile | null> {
  for (const path of [file.path, file.base?.path]) {
    const found = path === undefined ? null : await tx.getFile(projectId, path)
    if (found?.localId === file.localId) return found
  }
  return null
}

/**
 * A file deleted here was edited or deleted on another device too. There is
 * no version of it here to choose, and nothing in the explorer to choose it
 * from, so the other device's change stands: an edited file comes back, with
 * the rest of its diagram. When a newer file here has its old place, that
 * file meets the change instead. A file nobody else changed (only the name it
 * had here was taken) stays deleted, and the deletion is sent.
 */
async function letOtherDeviceWin(tx: StorageTransaction, projectId: string, file: LocalFile, current: FileConflict["current"]): Promise<void> {
  if (current && file.base?.id === current.id && file.base.version === current.version) {
    await tx.putFile({ ...file, conflict: null })
    return
  }
  await takeTheirs(tx, projectId, file, current)
  if (!current) return
  for (const name of companionPaths(file.path)) {
    const other = await tx.getFile(projectId, name)
    if (!other?.base || other.content !== null || other.draft || other.conflict) continue
    const place = await tx.getFile(projectId, other.base.path)
    if (!place || place.localId === other.localId) await takeTheirs(tx, projectId, other, other.base)
  }
}

/**
 * Settle what an earlier version of the app left behind: deletions in
 * conflict, and an older record of a file that has a newer one here. The pull
 * that follows brings anything newer. True when there were any.
 */
async function settleLeftovers(tx: StorageTransaction, projectId: string, files: LocalFile[]): Promise<boolean> {
  const stuck = files.filter((file) => file.conflict && file.content === null && !file.draft)
  for (const file of stuck) await letOtherDeviceWin(tx, projectId, file, file.conflict!.current)
  const newest = new Map<string, number>()
  for (const { base } of files) if (base) newest.set(base.id, Math.max(base.version, newest.get(base.id) ?? 0))
  const old = files.filter((file) => file.base && file.base.version < newest.get(file.base.id)! && !isDirty(file) && !file.conflict)
  for (const file of old) await dropRecord(tx, projectId, file)
  return stuck.length + old.length > 0
}
