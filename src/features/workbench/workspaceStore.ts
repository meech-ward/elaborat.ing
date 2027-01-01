import { MissingFileError } from "./missingFileError"
import { FileStoreError, type ConflictCopies, type FileRef, type FileStoreChange, type LocalChange, type ProjectFileStore, type StoredFile } from "@/features/project-storage/fileStore"
import { subscribeOpenText } from "@/features/project-storage/openText"
import type { ImageAsset } from "@/features/images/types"

/**
 * The storage the workbench edits through: one project's files on this
 * device. Saves are local and checked against the revision the editor last
 * read (a content token); sync sends them to the server separately. A save
 * whose saved copy changed in the meantime throws `LocalConflictError` from
 * the file store.
 */
export interface WorkspaceStore {
  /** Scopes the workbench's browser preferences (tabs, views, folders) to this project. */
  readonly persistenceKey: string
  readonly projectId?: string
  /** Signed-in projects keep note reviews in Supabase. Absent for the accountless project. */
  readonly sharedReviews?: {
    readonly userId: string
    readonly commenter: boolean
    /** Pull canonical files after an atomic server-side review decision. */
    refresh(): Promise<void>
    /** Hears that a suggestion may be new, declined or accepted: a review is not a file, so `subscribe` does not tell of it. `files`: what is new in the project's files with it is here. */
    subscribe?(listener: (files: Promise<void>) => void): () => void
  }
  stageImage?(path: string, bytes: Blob, asset: ImageAsset, noteDrafts?: Array<{ path: string; content: string; baseRevision: string | null }>, preview?: Blob): Promise<WorkspaceFile>
  readImage?(path: string, preview?: boolean, signal?: AbortSignal, expectedAssetId?: string): Promise<Blob>
  readImageAsset?(assetId: string, preview?: boolean): Promise<Blob>
  saveImages?(paths: string[], writes?: Array<{ path: string; content: string; expectedRevision: string | null }>): Promise<Array<{ path: string; revision: string; size: number }>>
  draftImageAsset?(path: string): Promise<ImageAsset | null>
  cacheImage?(bytes: Blob, asset: ImageAsset, preview?: Blob): Promise<void>
  /** `directories` holds every folder, including file/folder ancestors; `folders` only the explicit ones. */
  listEntries(): Promise<{ files: WorkspaceFileRef[]; directories: string[]; folders: string[] }>
  read(path: string, signal?: AbortSignal): Promise<WorkspaceFile>
  /** Fetches versions of live notes that were announced and not fetched yet, before something works with the saved files. */
  catchUp?(): Promise<void>
  /** The file with the text its note shows, for what copies or exports it: live, and with what is typed here and not sent (`openText.ts`). */
  readNewest?(path: string): Promise<WorkspaceFile>
  /** Stable identity on this device, when the store supports identity-checked writes. */
  fileIdentity?(path: string): Promise<string>
  /** Both versions of a file whose sync conflicts (this device's and the server's), or null when it has none. */
  readConflict(path: string): Promise<ConflictCopies | null>
  write(path: string, input: { content: string; expectedRevision: string | null; expectedIdentity?: string }): Promise<{ path: string; revision: string; size: number }>
  createDirectory(path: string): Promise<{ path: string }>
  /** Apply moves and writes on this device as one save that syncs together. */
  save(changes: LocalChange[]): Promise<Array<{ path: string; revision: string; size: number }>>
  keepDiagramDraft?(before: WorkspaceFile & { revision: string }, content: string): Promise<void>
  /** Null takes a file's draft away, whatever its saved copy is by now. */
  persistDrafts(entries: Array<{ path: string; content: string | null; baseRevision: string | null }>): Promise<void>
  flushLocalDrafts(): Promise<void>
  discardLocalDraft(path: string): Promise<void>
  /** Rename a new file that was never saved: only the name it will be saved under changes. */
  renameDraft(from: string, to: string): Promise<void>
  /** Put the unsaved edits kept at each `from` on the file now at `to`, for files moved elsewhere while open. */
  moveDrafts(moves: ReadonlyArray<{ from: string; to: string }>): Promise<void>
  /**
   * Called after any change on this device, including changes sync brings in.
   * "drafts" says it only replaced the unsaved text of files that already had
   * unsaved edits (typing), which nothing in the file list shows. "unsaved"
   * says it only changed unsaved text too, but a file started or stopped
   * having unsaved edits, or is new (the list's markers): no saved copy and
   * no image changed. "files" is anything else.
   */
  subscribe(listener: (change: WorkspaceChange) => void): () => void
}

export type WorkspaceChange = FileStoreChange

/** A listed file. `revision` is null for a file that exists only as an unsaved draft. */
export type WorkspaceFileRef = Omit<FileRef, "revision"> & { revision: string | null }
export type WorkspaceFile = Omit<StoredFile, "revision" | "draftRevision"> & { revision: string | null; draftRevision?: string | null }

const revisionOf = (token: string): string | null => (token === "" ? null : token)

export { MissingFileError }

/** The key that scopes a project's workbench preferences in this browser (`WorkspaceStore.persistenceKey`). */
export const workspacePersistenceKey = (partition: string, projectId: string): string => JSON.stringify([partition, projectId])

/**
 * The workbench's storage for one project. `afterSave` runs after every local
 * save (to start a sync); `subscribeSync` reports changes sync makes.
 */
export function projectWorkspace(
  store: ProjectFileStore,
  { afterSave, subscribeSync, beforeRead, catchUp }: { afterSave: () => void; subscribeSync: (listener: () => void) => () => void; catchUp?: () => Promise<void>; beforeRead?: (path: string, signal?: AbortSignal) => Promise<void> },
): WorkspaceStore {
  return {
    persistenceKey: workspacePersistenceKey(store.partition, store.projectId),
    projectId: store.projectId,
    async stageImage(path, bytes, asset, noteDrafts, preview) {
      const file = await store.stageImage(path, bytes, asset, noteDrafts, preview)
      return { ...file, revision: revisionOf(file.revision) }
    },
    async readImage(path, preview, signal, expectedAssetId) {
      try { return await store.readImage(path, preview, expectedAssetId) }
      catch (error) {
        if (!beforeRead || !(error instanceof FileStoreError) || !error.message.includes("has not downloaded completely")) throw error
        await beforeRead(path, signal)
        signal?.throwIfAborted()
        return store.readImage(path, preview, expectedAssetId)
      }
    },
    readImageAsset: (assetId, preview) => store.readImageAsset(assetId, preview),
    async saveImages(paths, writes) {
      const saved = await store.saveImages(paths, writes)
      afterSave()
      return saved
    },
    draftImageAsset: (path) => store.draftImageAsset(path),
    cacheImage: (bytes, asset, preview) => store.cacheImage(bytes, asset, preview),
    async listEntries() {
      const { files, directories, folders } = await store.listEntries()
      return { files: files.map((file) => ({ ...file, revision: revisionOf(file.revision) })), directories, folders }
    },
    async read(path, signal) {
      let file: StoredFile
      try {
        try { file = await store.read(path) }
        catch (error) {
          if (!beforeRead || !(error instanceof FileStoreError) || !error.message.endsWith("is not in this project.")) throw error
          await beforeRead(path, signal)
          signal?.throwIfAborted()
          file = await store.read(path)
        }
      } catch (error) {
        if (error instanceof FileStoreError && error.message.endsWith("is not in this project.")) throw new MissingFileError(path)
        throw error
      }
      const { draftRevision, ...read } = file
      return { ...read, revision: revisionOf(file.revision), ...(draftRevision === undefined ? {} : { draftRevision: revisionOf(draftRevision) }) }
    },
    catchUp,
    async readNewest(path) {
      await catchUp?.()
      const { draftRevision, ...read } = await store.readNewest(path)
      return { ...read, revision: revisionOf(read.revision), ...(draftRevision === undefined ? {} : { draftRevision: revisionOf(draftRevision) }) }
    },
    readConflict: (path) => store.conflictCopies(path),
    fileIdentity: (path) => store.fileIdentity(path),
    async write(path, { content, expectedRevision, expectedIdentity }) {
      const [saved] = await store.save([{
        kind: "write", path, content, expectedRevision, reserveCompanions: expectedRevision === null,
        ...(expectedIdentity === undefined ? {} : { expectedIdentity }),
      }])
      afterSave()
      return saved
    },
    async save(changes) {
      const saved = await store.save(changes)
      afterSave()
      return saved
    },
    async createDirectory(path) {
      await store.createDirectory(path)
      afterSave()
      return { path }
    },
    keepDiagramDraft: (before, content) => store.keepDiagramDraft(before, content),
    persistDrafts: (entries) => store.persistDrafts(entries),
    flushLocalDrafts: () => store.flushDrafts(),
    discardLocalDraft: (path) => store.discardDraft(path),
    renameDraft: (from, to) => store.renameDraft(from, to),
    moveDrafts: (moves) => store.moveDrafts(moves),
    subscribe(listener) {
      const local = store.subscribe(listener)
      const synced = subscribeSync(() => listener("files"))
      const live = subscribeOpenText(workspacePersistenceKey(store.partition, store.projectId), () => listener("unsaved"))
      return () => {
        local()
        live()
        synced()
      }
    },
  }
}

/** The same files, each with the text its note shows: for exports and copies. */
export const newestWorkspace = (client: WorkspaceStore): WorkspaceStore => ({ ...client, read: (path, signal) => client.readNewest?.(path) ?? client.read(path, signal) })
