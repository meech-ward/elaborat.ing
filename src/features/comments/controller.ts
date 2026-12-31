import type { TextRange } from "./anchoring"
import { CommentSubmissions } from "./commentSubmissions"
import type { CommentAnchor } from "./placement"

// What the comments panel and the file on screen tell each other, for one
// open project. The file view knows the text on screen, so it works out where
// each thread is now and reports it (`place`); the panel lists the threads and
// asks the file to show one (`reveal`). A marker or highlight in the file
// opens the panel at its thread (`openThread`), and a selection's Comment
// action opens it with a new comment on that text (`requestComment`). While
// the panel attaches a detached thread again (`startAttach`), that action
// attaches the thread to its text instead (`onAttach`).
//
// Plain state and events, no React: context.tsx reads it with
// useSyncExternalStore.

/** A file comments can be on: one the server has, so it has the server's id. */
export type CommentFile = {
  path: string
  /** The server's id for the file. Threads hang off it, so they follow renames and moves. */
  fileId: string
  /** The saved version the text on screen is based on: a new thread records it. */
  fileVersion: number
}

/**
 * The file on screen. `file` is null when it cannot have comments yet (not
 * on the server). `elements` is the file its drawing elements' comments hang
 * on when that is another file: a D2 diagram's generated canvas. The panel
 * lists both files' threads.
 */
export type CommentTarget = { path: string; file: CommentFile | null; elements?: CommentFile | null }

/**
 * Where a thread is in the text on screen now. `attached: false` is a
 * detached thread: its text, heading or element is gone, and the panel shows
 * it with its stored quote. `text` is what the anchor covers now: the quoted
 * text, or a heading's words. `range` is its place in the source.
 */
export type ThreadPlace = { attached: boolean; text?: string; range?: TextRange }

/** A comment being started on part of a file: the panel opens with a draft for it. */
export type CommentRequest = {
  file: CommentFile
  anchor: CommentAnchor
  /** What the anchor covers, as the draft shows it: the selected text, or the heading's words. */
  text?: string
}

export type CommentsUiState = {
  /** The file the panel lists threads for: the one on screen. */
  target: CommentTarget | null
  panelOpen: boolean
  /** The thread open in the panel; its text is marked more strongly in the file. */
  activeThreadId: string | null
  /** A new comment waiting for its words, or null. */
  request: CommentRequest | null
  /**
   * The thread being attached again, or null. Meanwhile the file's Comment
   * actions attach it to their text instead of starting a comment.
   */
  attaching: string | null
  /** Some comment or reply has words that were not sent yet, in the panel or put away. */
  unsent: boolean
}

export const INITIAL: CommentsUiState = { target: null, panelOpen: false, activeThreadId: null, request: null, attaching: null, unsent: false }
const NO_PLACES: ReadonlyMap<string, ThreadPlace> = new Map()

type Listener = () => void
type ThreadListener = (threadId: string) => void
type RequestListener = (request: CommentRequest) => void
type AttachListener = (threadId: string, request: CommentRequest) => void

export class CommentsController {
  private state: CommentsUiState = INITIAL
  private readonly places = new Map<string, ReadonlyMap<string, ThreadPlace>>()
  /** What is written and not sent yet. A new comment with words in it waits with its file while the panel is closed or another file shows. */
  readonly submissions = new CommentSubmissions((unsent) => this.set({ unsent }))
  private readonly listeners = new Set<Listener>()
  private readonly revealListeners = new Set<ThreadListener>()
  private readonly focusListeners = new Set<ThreadListener>()
  private readonly requestListeners = new Set<RequestListener>()
  private readonly attachListeners = new Set<AttachListener>()

  /** Calls `listener` after every change to the state or the places. Returns an unsubscribe function. */
  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getState = (): CommentsUiState => this.state

  // --- From the file on screen ---

  /**
   * The file view that became active says what it shows. Showing another
   * file closes its thread and a thread being attached, and puts away a new
   * comment started on the last one: with words in it, it is back when that
   * file shows again.
   */
  show(target: CommentTarget): void {
    const current = this.state.target
    if (current && current.path === target.path && sameFile(current.file, target.file) && sameFile(current.elements ?? null, target.elements ?? null)) return
    const sameFileId = current?.file?.fileId !== undefined && current.file.fileId === target.file?.fileId
    const request = this.state.request
    const attaching = sameFileId ? this.state.attaching : null
    this.set({
      target,
      activeThreadId: sameFileId ? this.state.activeThreadId : null,
      request:
        request && (request.file.fileId === target.file?.fileId || request.file.fileId === target.elements?.fileId)
          ? request
          : this.state.panelOpen
            ? this.begunOn(target, attaching)
            : null,
      attaching,
    })
  }

  /** The file view at `path` is no longer on screen. */
  leave(path: string): void {
    if (this.state.target?.path !== path) return
    this.set({ target: null, activeThreadId: null, request: null, attaching: null })
  }

  /** Where each thread of a file is in the text on screen now, by thread id. */
  place(fileId: string, places: ReadonlyMap<string, ThreadPlace>): void {
    const before = this.places.get(fileId)
    if (before && samePlaces(before, places)) return
    this.places.set(fileId, places)
    this.notify()
  }

  /**
   * A marker or commented text was chosen: open the panel at its thread. With
   * `focus` (a marker, a button) the keyboard moves to the thread; a click in
   * the text leaves it there.
   */
  openThread(threadId: string, focus = true): void {
    this.set({ panelOpen: true, activeThreadId: threadId, request: this.state.request ?? this.begunOn(this.state.target) })
    if (focus) for (const listener of this.focusListeners) listener(threadId)
  }

  /**
   * The Comment action on a selection or a heading: open the panel with a
   * new comment on it, or attach the thread being attached there. Words
   * already written for this file go along.
   */
  requestComment(request: CommentRequest): void {
    const attaching = this.state.attaching
    if (attaching) {
      for (const listener of this.attachListeners) listener(attaching, request)
      return
    }
    this.submissions.carry(request)
    this.set({ panelOpen: true, activeThreadId: null, request })
  }

  // --- From the panel ---

  /** Where the file view last found each of a file's threads. Threads it has not placed are missing. */
  placesFor(fileId: string): ReadonlyMap<string, ThreadPlace> {
    return this.places.get(fileId) ?? NO_PLACES
  }

  setPanelOpen(open: boolean, retainDraft = false): void {
    this.set(
      open
        ? { panelOpen: true, request: this.state.request ?? this.begunOn(this.state.target) }
        : retainDraft ? { panelOpen: false } : { panelOpen: false, activeThreadId: null, request: null, attaching: null },
    )
  }

  private begunOn(target: CommentTarget | null, attaching = this.state.attaching): CommentRequest | null {
    if (attaching) return null
    return this.submissions.begunOn(target?.file?.fileId) ?? this.submissions.begunOn(target?.elements?.fileId)
  }

  /** The thread open in the panel, or null. */
  select(threadId: string | null): void {
    this.set({ activeThreadId: threadId })
  }

  /** Show a thread's text in the file: it scrolls into view and flashes, and the file takes the keyboard. */
  reveal(threadId: string): void {
    this.set({ activeThreadId: threadId })
    for (const listener of this.revealListeners) listener(threadId)
  }

  /**
   * Show the new comment's text or element in the file, without taking the
   * keyboard from its field: on a phone, once the sheet has made room for it
   * above (the file ends where the sheet starts while a comment is written).
   */
  revealRequest(): void {
    const request = this.state.request
    if (request) for (const listener of this.requestListeners) listener(request)
  }

  /** The new comment was sent (it is now the thread `threadId`) or given up (no id). */
  finishRequest(threadId?: string): void {
    if (this.state.request) this.submissions.release(this.state.request)
    this.set({ request: null, ...(threadId ? { activeThreadId: threadId } : {}) })
  }

  /**
   * Attach to text, on a detached thread: until `stopAttach`, the file's
   * Comment actions attach it to their text (`onAttach`).
   */
  startAttach(threadId: string): void {
    this.set({ panelOpen: true, activeThreadId: threadId, request: null, attaching: threadId })
  }

  /** The thread was attached, or attaching it was given up (Cancel, Escape). */
  stopAttach(): void {
    this.set({ attaching: null, request: this.state.request ?? this.begunOn(this.state.target, null) })
  }

  // --- Events ---

  /** The file views listen: show this thread's text. Returns an unsubscribe function. */
  onReveal(listener: ThreadListener): () => void {
    this.revealListeners.add(listener)
    return () => this.revealListeners.delete(listener)
  }

  /** The file views listen: show the new comment's text or element, leaving the keyboard where it is. Returns an unsubscribe function. */
  onRevealRequest(listener: RequestListener): () => void {
    this.requestListeners.add(listener)
    return () => this.requestListeners.delete(listener)
  }

  /** The panel listens: attach this thread to the text a Comment action is on. Returns an unsubscribe function. */
  onAttach(listener: AttachListener): () => void {
    this.attachListeners.add(listener)
    return () => this.attachListeners.delete(listener)
  }

  /** The panel listens: scroll to this thread and move the keyboard to it. Returns an unsubscribe function. */
  onFocusThread(listener: ThreadListener): () => void {
    this.focusListeners.add(listener)
    return () => this.focusListeners.delete(listener)
  }

  private set(change: Partial<CommentsUiState>) {
    const next = { ...this.state, ...change }
    if ((Object.keys(next) as (keyof CommentsUiState)[]).every((key) => next[key] === this.state[key])) return
    this.state = next
    this.notify()
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }
}

function sameFile(a: CommentFile | null, b: CommentFile | null): boolean {
  if (a === null || b === null) return a === b
  return a.path === b.path && a.fileId === b.fileId && a.fileVersion === b.fileVersion
}

function samePlaces(a: ReadonlyMap<string, ThreadPlace>, b: ReadonlyMap<string, ThreadPlace>): boolean {
  if (a.size !== b.size) return false
  for (const [id, place] of a) {
    const other = b.get(id)
    if (
      !other ||
      other.attached !== place.attached ||
      other.text !== place.text ||
      other.range?.start !== place.range?.start ||
      other.range?.end !== place.range?.end
    )
      return false
  }
  return true
}
