import { personName } from "@/features/auth/accountName"
import type { ProjectDatabase, StorageTransaction } from "./database"
import { isDirty, type LocalFile, type LocalProject, type Role } from "./model"
import { deletedNotes, forgetLiveText, letTextArrive, newestOf, type NewestTexts, wholeTexts } from "./openText"
import { unsentHere } from "../suggestions/unsentHere"
import { RemoteError, type MemberRole, type ProjectRemote, type RemoteInvitation, type RemoteProject } from "./remote"
import { ProjectSync, type SyncOutcome } from "./sync"

/**
 * One account's projects, on this device and on the server, for the project
 * list and project pages. It wraps `ProjectSync`, remembers the server's list
 * from the last refresh, and says what state each project is in. No React.
 */

export type ProjectStatus =
  /** On the server, not yet downloaded to this device. */
  | "not-downloaded"
  /** Readable files are available while the offline copy is still preparing. */
  | "preparing"
  /** On this device and the server, nothing waiting to send. */
  | "synced"
  /** Changes saved on this device that the server does not have yet. */
  | "unsynced"
  /** A save conflicts with the server's copy and needs a decision. */
  | "conflict"
  /** Sync stopped; see `stopped`. */
  | "stopped"

export type ProjectEntry = {
  id: string
  title: string
  role: LocalProject["role"]
  status: ProjectStatus
  stopped: LocalProject["syncError"]
  stoppedDetail?: string | null
  archived: boolean
  preparation?: { initial: boolean; metadata: boolean; images: number; total: number; error?: string }
}

/**
 * A project its owner deleted while this account was in it. It leaves the
 * list, and this device too, unless files in it have changes the server never
 * got (`unsaved`), which stay until the person downloads or removes them.
 */
export type DeletedProject = { id: string; title: string; unsaved: number }

/** A project someone shared with this account, waiting for it to accept. */
export type Invitation = { projectId: string; title: string; role: RemoteInvitation["role"] }

/** Someone with access to a project, or invited to it. */
export type Member = {
  userId: string
  /** Null for an account without an email address. */
  email: string | null
  /** The name they set or their sign-in provider gave, else their email; null when neither. */
  name: string | null
  role: Role
  /** Invited and not yet accepted. Only the owner is shown these. */
  invited: boolean
}

export type LibraryState = {
  entries: ProjectEntry[]
  /** Projects their owner deleted: still on this device with unsaved changes, or removed from it since this page opened. */
  deleted: DeletedProject[]
  /** Invitations waiting for this account, as the server last listed them. */
  invitations: Invitation[]
  /** The server could not be reached on the last refresh. */
  offline: boolean
  /** Projects with sync requests running or waiting for the project's lock, only in this page. */
  syncing: string[]
  loaded: boolean
}

type FileObservation = { metadata: string; saved: Array<string | null> }
type FileSubscription = { listeners: Set<() => void>; observed: FileObservation | null }

/** Files with changes the server does not have: saved but not synced, unsaved edits, or a conflict. */
/** Text of live notes that did not reach the server, and the paths of notes that were deleted elsewhere while someone typed in them here. */
type LiveWork = { texts: NewestTexts | null; deleted: string[] }
const waiting = (files: LocalFile[]) => files.filter((file) => isDirty(file) || file.draft !== null || file.conflict !== null)

/** A remote for a device with no connection to the server: every call is "offline". */
export const offlineRemote: ProjectRemote = new Proxy({} as ProjectRemote, {
  get: () => async () => {
    throw new RemoteError("network", "Offline")
  },
})

export class ProjectLibrary {
  readonly sync: ProjectSync
  private state: LibraryState = { entries: [], deleted: [], invitations: [], offline: false, syncing: [], loaded: false }
  private readonly syncing = new Set<{ projectId: string }>()
  private catalog: RemoteProject[] = []
  /** For each list on its way from the server, what the person changed since it was asked for (null: gone). */
  private readonly listings = new Set<Map<string, RemoteProject | null>>()
  /** How many lists were asked for, and which of them the catalog is from. */
  private asked = 0
  private answered = 0
  private readonly preparationErrors = new Map<string, string>()
  private readonly downloads = new Map<string, { ready: Promise<boolean>; complete: Promise<LocalProject> }>()
  /** Deleted projects removed from this device since this page opened, still to tell the person about. */
  private removed = new Map<string, DeletedProject>()
  /** The last load asked for, which the next one waits for. */
  private loading: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<() => void>()
  private readonly fileSubscriptions = new Map<string, FileSubscription>()
  private readonly preparedProjects = new Set<string>()

  constructor(
    private readonly db: ProjectDatabase,
    private readonly remote: ProjectRemote,
    readonly partition: string,
  ) {
    this.sync = new ProjectSync(db, remote, partition)
    this.sync.subscribe(event => {
      if (event.type === "rekeyed") {
        for (const request of this.syncing) if (request.projectId === event.projectId) request.projectId = event.newId
        this.publishSyncing()
      }
      void this.load()
    })
  }

  getState(): LibraryState {
    return this.state
  }

  /** False without an account or a session: then no request is ever answered. */
  get asksServer(): boolean {
    return this.remote !== offlineRemote
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Observe this project's durable files, including writes another browser
   * tab already synced into the shared database. Library status changes do
   * not themselves mean the file list changed. Keep observations only for
   * open workspaces and compare source strings directly, without copying
   * whole documents into a serialized cache.
   */
  subscribeFiles(projectId: string, listener: () => void): () => void {
    let subscription = this.fileSubscriptions.get(projectId)
    if (!subscription) {
      subscription = { listeners: new Set(), observed: null }
      this.fileSubscriptions.set(projectId, subscription)
      // Establish the observation and catch a write racing the first list.
      void this.load().catch(() => {})
    }
    subscription.listeners.add(listener)
    const current = subscription
    return () => {
      current.listeners.delete(listener)
      if (current.listeners.size === 0 && this.fileSubscriptions.get(projectId) === current) this.fileSubscriptions.delete(projectId)
    }
  }

  private set(next: Partial<LibraryState>) {
    this.state = { ...this.state, ...next }
    for (const listener of [...this.listeners]) listener()
  }

  private publishSyncing() {
    this.set({ syncing: [...new Set([...this.syncing].map(request => request.projectId))] })
  }

  /**
   * Re-read the projects on this device. One load at a time, in the order
   * asked for: a project and its files are read apart, so a load that read a
   * project before it left this device never lands after one that started
   * once it had.
   */
  load(): Promise<void> {
    const next = this.loading.then(() => this.read())
    this.loading = next.catch(() => undefined)
    return next
  }

  private async read(): Promise<void> {
    const local = await this.db.listProjects(this.partition)
    const entries: ProjectEntry[] = []
    const deleted: DeletedProject[] = []
    const observations = new Map<string, { subscription: FileSubscription; observed: FileObservation }>()
    for (const project of local) {
      // Revision zero can also be a completely prepared empty project.
      if (!project.partial || project.revision > 0) this.preparedProjects.add(project.id)
      const subscription = this.fileSubscriptions.get(project.id)
      const { files, folders, cached, observedProject } = await this.db.transaction(this.partition, "readonly", async tx => {
        const files = await tx.listFiles(project.id)
        return {
          files,
          observedProject: subscription ? await tx.getProject(project.id) : undefined,
          folders: subscription ? await tx.listFolders(project.id) : [],
          // Blob handles expose size/type without reading or decoding bytes.
          // Plain-text projects do not visit the image cache for observations.
          cached: project.partial || subscription && files.some(file => file.kind === "image") ? await tx.listAssets(project.id) : [],
        }
      })
      if (subscription) observations.set(project.id, {
        subscription,
        observed: {
          metadata: JSON.stringify({
            // A saved or closed review advances the project without writing a file.
            // Use the revision delivered with the file list, even if images are still loading.
            revision: observedProject?.partial?.metadata ? observedProject.partial.revision : observedProject?.revision,
            files: files.map(file => [file.localId, file.path, file.kind, file.asset, file.base?.id, file.base?.path, file.base?.version,
              isDirty(file), Boolean(file.draft), file.draft?.asset, file.conflict?.pathTaken, file.conflict?.current?.id, file.conflict?.current?.version]),
            folders: folders.filter(folder => folder.local).map(folder => folder.path),
            images: cached.map(asset => [asset.id, asset.asset, asset.bytes.size, asset.bytes.type, asset.preview?.size, asset.preview?.type]),
          }),
          saved: files.map(file => file.content),
        },
      })
      if (project.syncError === "deleted") {
        deleted.push({ id: project.id, title: project.pendingTitle ?? project.title, unsaved: (await this.unsent(project, files)).length })
        continue
      }
      const assets = project.partial ? new Set(cached.filter(asset => asset.preview).map(asset => asset.id)) : null
      const images = files.flatMap(file => file.kind === "image" && file.asset ? [file.asset.id] : [])
      const conflict = files.some((file) => file.conflict !== null)
      const unsynced = !project.created || project.pending !== null || project.pendingTitle !== null || files.some(isDirty)
      entries.push({
        id: project.id,
        title: project.pendingTitle ?? project.title,
        role: project.role,
        status: project.syncError ? "stopped" : conflict ? "conflict" : unsynced ? "unsynced" : project.partial ? "preparing" : "synced",
        stopped: project.syncError,
        stoppedDetail: project.syncError ? project.syncErrorDetail ?? null : null,
        archived: project.archivedAt !== null,
        ...(project.partial ? { preparation: { initial: !this.preparedProjects.has(project.id), metadata: project.partial.metadata, images: images.filter(id => assets?.has(id)).length, total: images.length, ...(this.preparationErrors.has(project.id) ? { error: this.preparationErrors.get(project.id)! } : {}) } } : {}),
      })
    }
    for (const gone of this.removed.values()) if (!deleted.some((entry) => entry.id === gone.id)) deleted.push(gone)
    const known = new Set([...entries, ...deleted].map((entry) => entry.id))
    for (const remote of this.catalog) {
      if (known.has(remote.id)) continue
      entries.push({ id: remote.id, title: remote.title, role: remote.role, status: "not-downloaded", stopped: null, archived: remote.archived_at !== null })
    }
    entries.sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1))
    this.set({ entries, deleted, loaded: true })
    for (const [projectId, subscription] of this.fileSubscriptions) {
      if (!observations.has(projectId)) observations.set(projectId, { subscription, observed: { metadata: "missing", saved: [] } })
    }
    for (const [projectId, { subscription, observed }] of observations) {
      if (this.fileSubscriptions.get(projectId) !== subscription) continue
      const before = subscription.observed
      subscription.observed = observed
      if (before?.metadata === observed.metadata && before.saved.length === observed.saved.length
        && before.saved.every((content, index) => content === observed.saved[index])) continue
      for (const listener of [...subscription.listeners]) listener()
    }
  }

  /**
   * Projects their owner deleted leave this device, unless files in them have
   * changes the server never got: those wait for the person (see
   * `unsavedChanges` and `removeDeleted`).
   */
  private async settleDeleted(): Promise<void> {
    for (const listed of await this.db.listProjects(this.partition)) {
      if (listed.syncError !== "deleted") continue
      // Read again with its files: the person may have removed it since, files and all, which is not having nothing unsaved.
      const project = await this.db.transaction(this.partition, "readonly", async (tx) => {
        const current = await tx.getProject(listed.id)
        const files = current && await tx.listFiles(current.id)
        return files && waiting(files).length === 0 ? { ...current, files } : null
      })
      if (!project || (await this.unsent(project, project.files)).length) continue
      this.removed.set(project.id, { id: project.id, title: project.pendingTitle ?? project.title, unsaved: 0 })
      await this.forget(project.id)
    }
  }

  /** The files of a deleted project with changes the server never got, as they are on this device, for a download. */
  async unsavedChanges(projectId: string): Promise<Array<{ path: string; content: string }>> {
    return (await this.unsentIn(projectId)).flatMap(({ path, content }) => content === null ? [] : [{ path, content }])
  }

  private async unsentIn(projectId: string) {
    const [project, files] = await this.db.transaction(this.partition, "readonly", async (tx) => [await tx.getProject(projectId), await tx.listFiles(projectId)] as const)
    return project ? this.unsent(project, files) : []
  }

  /** The files with something only this device has, with their text here: changes not sent, and what was typed in a live note, also in one that was deleted since. */
  private async unsent(project: LocalProject, files: LocalFile[]): Promise<Array<{ path: string; content: string | null }>> {
    const texts = await wholeTexts(JSON.stringify([this.partition, project.id])), changed = new Set(waiting(files))
    const here = files.flatMap((file) => {
      const live = texts && newestOf(file, texts)
      if (live?.unsaved) return [{ path: file.path, content: live.text }]
      return changed.has(file) ? [{ path: file.path, content: file.draft?.content ?? file.content }] : []
    })
    return [...here, ...await deletedNotes(project, files)]
  }

  /** Take a project from this device, with what its live notes keep here. */
  private async forget(projectId: string, beforeDelete?: (tx: StorageTransaction) => Promise<void>): Promise<void> {
    await this.sync.forget(projectId, beforeDelete)
    await forgetLiveText(this.partition, projectId)
  }

  /** Remove a project its owner deleted from this device, unsaved changes and all, and stop telling the person about it. */
  async removeDeleted(projectId: string): Promise<void> {
    this.removed.delete(projectId)
    const project = await this.db.transaction(this.partition, "readonly", (tx) => tx.getProject(projectId))
    if (project?.syncError === "deleted") await this.forget(projectId)
    await this.load()
  }

  /** Ask the server for a list, with what the person changed meanwhile: the answer can be from before that, and what they did stands. */
  private async listed<T>(ask: () => Promise<T[]>): Promise<{ list: T[]; since: ReadonlyMap<string, RemoteProject | null> }> {
    const since = new Map<string, RemoteProject | null>()
    this.listings.add(since)
    try {
      return { list: await ask(), since }
    } finally {
      this.listings.delete(since)
    }
  }

  private async listProjects(ask: () => Promise<RemoteProject[]>): Promise<void> {
    const asked = ++this.asked
    const { list, since } = await this.listed(ask)
    // A later question was answered first: this answer is from before that one.
    if (asked < this.answered) return
    this.answered = asked
    const catalog = new Map(list.map((entry) => [entry.id, entry]))
    for (const [id, entry] of since) {
      if (!entry) catalog.delete(id)
      // Unless the list is from later, with what someone else changed after that.
      else if ((catalog.get(id)?.revision ?? 0) <= entry.revision) catalog.set(id, entry)
    }
    this.catalog = [...catalog.values()]
  }

  /** A project as the server just changed it for the person, or null when it is no longer theirs. */
  private put(projectId: string, project: RemoteProject | null) {
    for (const since of this.listings) since.set(projectId, project)
    this.catalog = [...this.catalog.filter((entry) => entry.id !== projectId), ...(project ? [project] : [])]
  }

  /** Ask the server for the account's projects and pull changes into those on this device. */
  async refresh(): Promise<void> {
    try {
      await this.listProjects(() => this.sync.refresh())
      this.set({ offline: false })
    } catch (error) {
      if (!(error instanceof RemoteError) || error.kind !== "network") throw error
      this.set({ offline: true })
    }
    await this.settleDeleted()
    await this.load()
  }

  /** Send every project with changes waiting on this device (after the connection returns, for example). */
  async syncWaiting(): Promise<void> {
    for (const entry of this.state.entries) {
      if (entry.status !== "unsynced") continue
      const outcome = await this.syncProject(entry.id)
      if (outcome.status === "offline") return
    }
  }

  /** A new project on this device; it reaches the server on the next sync. */
  async create(title: string): Promise<string> {
    const name = title.trim() || "Untitled project"
    if ([...name].length > 160) throw new Error("Use a title with up to 160 characters.")
    const project = await this.sync.createProject(name)
    await this.load()
    return project.id
  }

  /**
   * Make sure a project is on this device, downloading it if the server has
   * it. Returns false when neither has it.
   */
  async open(projectId: string, path?: string | null, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted()
    const local = await this.db.transaction(this.partition, "readonly", async tx => ({ project: await tx.getProject(projectId), file: path ? await tx.getFile(projectId, path) : null }))
    if (local.project && (!local.project.partial || local.project.partial.metadata || !path || local.file)) return true
    const running = this.downloads.get(projectId)
    if (running) {
      try { return await running.ready }
      catch (error) {
        signal?.throwIfAborted()
        if (!(error instanceof DOMException) || error.name !== "AbortError") throw error
        await running.complete.catch(() => {})
        if (this.downloads.get(projectId) === running) this.downloads.delete(projectId)
        return this.open(projectId, path, signal)
      }
    }
    let entry = this.catalog.find(candidate => candidate.id === projectId)
    if (!entry) {
      try {
        // Opening a requested project must not await pulls of unrelated projects.
        await this.listProjects(() => this.remote.listProjects(signal))
        this.set({ offline: false })
      } catch (error) {
        if (!(error instanceof RemoteError) || error.kind !== "network") throw error
        this.set({ offline: true })
        if (local.project) return true
        throw new RemoteError("network", "Could not check for this project. Check your connection and try again.")
      }
      signal?.throwIfAborted()
      entry = this.catalog.find(candidate => candidate.id === projectId)
    }
    if (!entry) return local.project !== null
    this.preparationErrors.delete(projectId)
    const ready = Promise.withResolvers<boolean>()
    const request = { projectId }
    this.syncing.add(request)
    this.publishSyncing()
    let displayed = false
    const complete = this.sync.download(entry, { path, signal, ready: async () => {
      await this.load()
      signal?.throwIfAborted()
      displayed = true
      ready.resolve(true)
    } })
    this.downloads.set(projectId, { ready: ready.promise, complete })
    void complete.then(async () => {
      await this.load()
      ready.resolve(true)
    }, async error => {
      if (!signal?.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
        this.preparationErrors.set(projectId, preparationFailure(error))
      }
      if (!displayed) ready.reject(error)
      if (error instanceof RemoteError && error.kind === "network") this.set({ offline: true })
      if (error instanceof RemoteError && error.kind === "access") {
        await this.db.transaction(this.partition, "readwrite", async tx => {
          const project = await tx.getProject(projectId)
          if (project && project.syncError !== "deleted") await tx.putProject({ ...project, syncError: "access-lost" })
        })
      }
      await this.load()
    }).finally(() => {
      if (this.downloads.get(projectId)?.complete === complete) this.downloads.delete(projectId)
      this.syncing.delete(request)
      this.publishSyncing()
    }).catch(() => {})
    return ready.promise
  }

  /** Demand for a missing file can run ahead of a still-pending project metadata pull. */
  async requestFile(projectId: string, path: string, signal?: AbortSignal): Promise<void> {
    await this.sync.requestFile(projectId, path, signal)
    // Durable progress emits a sync event, which already queues its reload.
    // An absent optional companion must not publish another files change:
    // its reader would react to that change by requesting it again.
    await this.loading
  }

  /** Explicit complete-package actions wait for every file and verified image. */
  async openComplete(projectId: string): Promise<boolean> {
    if (!await this.open(projectId)) return false
    const running = this.downloads.get(projectId)
    if (running) await running.complete
    const project = await this.db.transaction(this.partition, "readonly", tx => tx.getProject(projectId))
    if (project?.partial) {
      const outcome = await this.syncProject(projectId)
      if (outcome.status !== "synced") throw new Error(outcome.message)
      const current = await this.db.transaction(this.partition, "readonly", tx => tx.getProject(projectId))
      if (current?.partial) throw new Error("This project has not downloaded completely. Connect and sync before downloading it.")
    }
    return true
  }

  /** Ask the server for the invitations waiting for this account. Offline, the last ones stay. */
  async refreshInvitations(): Promise<void> {
    try {
      const { list, since } = await this.listed(() => this.remote.listInvitations())
      const open = list.filter((entry) => !since.has(entry.project_id))
      this.set({ invitations: open.map((entry) => ({ projectId: entry.project_id, title: entry.title, role: entry.role })), offline: false })
    } catch (error) {
      if (!(error instanceof RemoteError) || error.kind !== "network") throw error
      this.set({ offline: true })
    }
  }

  /** Accept an invitation: the project joins the list and is downloaded to this device. */
  async accept(projectId: string): Promise<void> {
    const project = await this.remote.acceptInvitation(projectId)
    this.put(project.id, project)
    this.set({ invitations: this.state.invitations.filter((entry) => entry.projectId !== project.id) })
    // A copy from before their access ended may still be here.
    await this.sync.adopt(project)
    await this.sync.download(project)
    await this.load()
  }

  /**
   * Why leaving a project now would lose work on this device, or null: files
   * with changes the server does not have (saved but not synced, unsaved
   * edits, or a conflict), named, a new title still to send, or suggestions
   * on a live note that were not sent.
   */
  async leaveProblem(projectId: string): Promise<string | null> {
    const live = await this.liveWork(projectId)
    return this.db.transaction(this.partition, "readonly", (tx) => this.checkLeave(tx, projectId, live))
  }

  /** What only this device has of a project's live notes. It is read before a storage transaction, which would end while this waits. */
  private async liveWork(projectId: string): Promise<LiveWork> {
    const scope = JSON.stringify([this.partition, projectId])
    await letTextArrive(scope)
    const [project, files] = await this.db.transaction(this.partition, "readonly", async (tx) => [await tx.getProject(projectId), await tx.listFiles(projectId)] as const)
    return { texts: await wholeTexts(scope), deleted: project ? (await deletedNotes(project, files)).map((note) => note.path) : [] }
  }

  private async checkLeave(tx: StorageTransaction, projectId: string, live: LiveWork): Promise<string | null> {
    const project = await tx.getProject(projectId)
    if (project?.role === "owner" || this.catalog.some((entry) => entry.id === projectId && entry.role === "owner")) return "An owner cannot leave their own project."
    if (!project) return null
    const files = await tx.listFiles(projectId), changed = new Set(waiting(files))
    const paths = files.filter((file) => changed.has(file) || (live.texts && newestOf(file, live.texts)?.unsaved)).map((file) => file.path)
    paths.push(...live.deleted)
    for (const folder of await tx.listFolders(projectId)) if (folder.local !== folder.base) paths.push(folder.path)
    const suggested = files.flatMap((file) => (file.base && unsentHere(JSON.stringify([this.partition, projectId]), file.base.id) ? [file.path] : []))
    const title = project.pendingTitle ?? project.title
    const what = paths.length > 0 ? paths.join(", ") : project.pendingTitle !== null ? "its new title" : project.pending ? "a pending save" : null
    if (what === null && !suggested.length) return null
    if (project.syncError === "access-lost") return `This device is keeping changes to ${title} (${what ?? suggested.join(", ")}). Ask the owner to restore editing access so you can sync them.`
    if (what === null) return `Not left: ${title} has suggestions on this device that were not sent (${suggested.join(", ")}). Open ${suggested.length === 1 ? "that note" : "those notes"} while you are online first, so nothing is lost.`
    return `Not left: ${title} has changes on this device that have not synced (${what}). Sync them first, so nothing is lost.`
  }

  /**
   * Leave a project shared with this account: the server removes the
   * membership, then the project and its files leave this device. Refused
   * while this device holds changes to it that have not synced.
   */
  async leave(projectId: string): Promise<void> {
    const problem = await this.leaveProblem(projectId)
    if (problem) throw new Error(problem)
    try {
      await this.remote.leaveProject(projectId)
    } catch (error) {
      if (error instanceof RemoteError && error.kind === "network") throw new Error("Leaving a project needs a connection. Try again when you are online.")
      // A revoked membership and a retry after a lost reply both mean
      // we are already out. A sign-in failure has the same access code.
      if (!(error instanceof RemoteError && error.kind === "access" && error.message === "You are not a member of this project")) throw error
      // A transfer can make this account the owner since the last refresh.
      // Owners have no membership row either. Keep the copy on any doubt.
      if ((await this.remote.listProjects()).some((entry) => entry.id === projectId)) throw error
    }
    const live = await this.liveWork(projectId)
    await this.forget(projectId, async (tx) => {
      // A save in another tab may have arrived while the server answered.
      const changed = await this.checkLeave(tx, projectId, live)
      if (changed) throw new Error("This device kept the project because it changed while leaving. Ask the owner to restore editing access so you can sync those changes.")
    })
    this.put(projectId, null)
    await this.load()
  }

  /**
   * Who a project is shared with: its owner first, then members, then, for
   * the owner, invitations not yet accepted. Needs a connection.
   */
  async members(projectId: string): Promise<Member[]> {
    const local = await this.db.transaction(this.partition, "readonly", (tx) => tx.getProject(projectId))
    if (local?.created === false && !this.catalog.some((entry) => entry.id === projectId)) {
      throw new Error("This project is only on this device so far, so it is not shared with anyone.")
    }
    try {
      const listed = await this.remote.listMembers(projectId)
      return listed.map((entry) => ({
        userId: entry.user_id,
        email: entry.email,
        name: personName(entry.name, entry.email),
        role: entry.role,
        invited: entry.role !== "owner" && entry.accepted_at === null,
      }))
    } catch (error) {
      if (error instanceof RemoteError && error.kind === "network") throw new Error("Seeing who a project is shared with needs a connection. Try again when you are online.")
      throw error
    }
  }

  /**
   * Who last changed each of these files, by path, as the server knows it:
   * their user id and name (or email). Files it does not know, and people no
   * longer in the project, are left out. Needs a connection.
   */
  async fileEditors(projectId: string, paths: readonly string[]): Promise<Map<string, { userId: string; name: string }>> {
    const [editors, members] = await Promise.all([this.remote.fileEditors(projectId, [...paths]), this.remote.listMembers(projectId)])
    const names = new Map(members.map((member) => [member.user_id, personName(member.name, member.email)]))
    const found = new Map<string, { userId: string; name: string }>()
    for (const { path, updated_by } of editors) {
      const name = updated_by ? names.get(updated_by) : null
      if (updated_by && name && paths.includes(path)) found.set(path, { userId: updated_by, name })
    }
    return found
  }

  /** Change a member's role, or remove a member or an invitation (role null). Owner only; needs a connection. */
  async share(projectId: string, userId: string, role: MemberRole | null): Promise<void> {
    try {
      await this.remote.shareProject(projectId, userId, role)
    } catch (error) {
      if (error instanceof RemoteError && error.kind === "network") throw new Error("Changing who a project is shared with needs a connection. Try again when you are online.")
      throw error
    }
  }

  /**
   * Make a member who has accepted the owner of a project this account owns;
   * this account stays on as an editor, here too. People only; needs a connection.
   */
  async transfer(projectId: string, userId: string): Promise<void> {
    let project: RemoteProject
    try {
      project = await this.remote.transferProject(projectId, userId)
    } catch (error) {
      if (error instanceof RemoteError && error.kind === "network") throw new Error("Transferring a project needs a connection. Try again when you are online.")
      throw error
    }
    this.put(project.id, project)
    await this.sync.adopt(project)
    await this.load()
  }

  /**
   * Invite someone by email. An account gets the usual invitation; an email
   * without one gets an email to join. Owner only; needs a connection.
   */
  async invite(projectId: string, email: string, role: MemberRole): Promise<void> {
    try {
      await this.remote.inviteByEmail(projectId, email, role)
    } catch (error) {
      if (error instanceof RemoteError && error.kind === "network") throw new Error("Inviting someone needs a connection. Try again when you are online.")
      throw error
    }
  }

  /** Archive a project: it stays readable, and refuses changes until it is unarchived. */
  async archive(projectId: string): Promise<void> {
    await this.setArchived(projectId, true)
  }

  /** Unarchive a project, so it takes changes again. */
  async unarchive(projectId: string): Promise<void> {
    await this.setArchived(projectId, false)
  }

  private async setArchived(projectId: string, archived: boolean): Promise<void> {
    let project: RemoteProject
    try {
      project = archived ? await this.remote.archiveProject(projectId) : await this.remote.unarchiveProject(projectId)
    } catch (error) {
      if (error instanceof RemoteError && error.kind === "network") {
        throw new Error(`${archived ? "Archiving" : "Unarchiving"} a project needs a connection. Try again when you are online.`)
      }
      throw error
    }
    this.put(project.id, project)
    await this.sync.adopt(project)
    await this.load()
  }

  /** How many of the project's files on this device have changes the server does not have. */
  async unsyncedFiles(projectId: string): Promise<number> {
    await letTextArrive(JSON.stringify([this.partition, projectId]))
    return (await this.unsentIn(projectId)).length
  }

  /**
   * Permanently delete a project this account owns: from the server, then
   * from this device, changes not yet synced included. The server refuses
   * anyone but the owner, and agents. A project that never reached the
   * server is only removed from this device.
   */
  async deletePermanently(projectId: string): Promise<void> {
    const local = await this.db.transaction(this.partition, "readonly", (tx) => tx.getProject(projectId))
    if (local?.created !== false || this.catalog.some((entry) => entry.id === projectId)) {
      try {
        await this.remote.deleteProject(projectId)
      } catch (error) {
        if (error instanceof RemoteError && error.kind === "network") throw new Error("Deleting a project needs a connection. Try again when you are online.")
        throw error
      }
    }
    this.put(projectId, null)
    await this.forget(projectId)
    await this.load()
  }

  /** Send and receive changes; only an explicit user retry clears a stopped sync. */
  async syncProject(projectId: string, retryStopped = false, signal?: AbortSignal): Promise<SyncOutcome> {
    this.preparationErrors.delete(projectId)
    const request = { projectId }
    this.syncing.add(request)
    this.publishSyncing()
    try {
      const outcome = await (retryStopped ? this.sync.retry(projectId, signal) : this.sync.sync(projectId, signal))
      this.set({ offline: outcome.status === "offline" })
      if (outcome.status === "stopped" && outcome.reason === "deleted") await this.settleDeleted()
      await this.load()
      return outcome
    } finally {
      this.syncing.delete(request)
      this.publishSyncing()
    }
  }
}

/** Background work reports an actionable explanation without copying remote output. */
function preparationFailure(error: unknown): string {
  if (error instanceof DOMException && error.name === "QuotaExceededError") return "Offline preparation paused because this device is out of storage. Free some space, then retry."
  if (error instanceof RemoteError && error.kind === "invalid") return "An image could not be verified for offline use. Retry preparation."
  if (error instanceof RemoteError && error.kind === "network") return "Offline preparation paused. Reconnect, then retry."
  return "Offline preparation paused. Retry to finish keeping this project on the device."
}
