/**
 * The newest text of a project's notes on live text, open or not. A live
 * note's text is not in the project's own files here until the server has made
 * a version of it, so the file store asks here, and everything that reads
 * files with it is right at once.
 *
 * It loads with every project, also where live editing is off: nothing here
 * may load Yjs, and the device's live notes are read only where there are some.
 */
import { moduleLoader } from "@/lib/moduleLoader"
import type { ProjectDatabase } from "./database"
import type { LocalFile, LocalProject } from "./model"

/**
 * `unsaved`: something typed here is on this device only. `waiting` goes by itself when it can, `private` waits for Save.
 * `typing`: another tab has the note open, and is sending text that is not in `text`.
 * `shared`: with a private draft, what everyone has by now, where that is newer than the saved file.
 */
export type NewestText = { text: string; unsaved: null | "private" | "waiting"; typing?: boolean; shared?: string }
export type OpenText = {
  /** `WorkspaceStore.persistenceKey`: account and project. */
  scope: string
  /** The file's id on the server, which it keeps when it moves. */
  fileId: string
  /** The journal it keeps its text in on this device. */
  journal?: string
  /** Null when the saved file says it. */
  look(): NewestText | null
}
/** The text for a file's id, placed in its saved copy, or null when it has none of its own. `version`: the server's, when the copy is that. */
export type NewestTexts = (fileId: string, saved: string, version?: number) => NewestText | null

/** A file with a draft of the ordinary editor is not live yet: that draft is what its editor shows. */
export const newestOf = (file: LocalFile, texts: NewestTexts): NewestText | null =>
  file.kind === "image" || !file.base || file.content === null || file.draft ? null : texts(file.base.id, file.content, file.content === file.base.content ? file.base.version : undefined)

const open = new Set<OpenText>()
const listeners = new Set<(scope: string) => void>()

/** A note goes on live text on this page. Returns what takes it out again. */
export function addOpenText(note: OpenText): () => void {
  open.add(note)
  keepsText(note.scope)
  return () => {
    open.delete(note)
    openTextChanged(note.scope)
  }
}
/** A note started or stopped having text that is only on this device. */
export function openTextChanged(scope: string) {
  for (const listener of [...listeners]) listener(scope)
}
export function subscribeOpenText(scope: string, listener: () => void): () => void {
  const hear = (changed: string) => {
    if (changed === scope) listener()
  }
  listeners.add(hear)
  return () => {
    listeners.delete(hear)
  }
}

/** That a project may have text of notes that are not open now. Set when a note goes live, and taken away when a look finds none. */
const KEPT = "live-kept:"
function keepsText(scope: string) {
  try {
    localStorage.setItem(KEPT + scope, "1")
  } catch {
    // Without browser storage nothing is left on this device either.
  }
}
export function mayKeepText(scope: string): boolean {
  try {
    return localStorage.getItem(KEPT + scope) !== null
  } catch {
    return false
  }
}
export function keepsNoText(scope: string) {
  if ([...open].some((note) => note.scope === scope)) return
  try {
    localStorage.removeItem(KEPT + scope)
  } catch {
    // It looks again the next time.
  }
}

/** The projects of an account (`ProjectLibrary.partition`) that may have such text. */
function keptScopes(account: string): string[] {
  const start = KEPT + JSON.stringify([account]).slice(0, -1) + ","
  try {
    return Object.keys(localStorage).flatMap((key) => (key.startsWith(start) ? [key.slice(KEPT.length)] : []))
  } catch {
    return []
  }
}

/** What reads the device's live notes. It loads only where there are some. */
export const leftTexts = moduleLoader(() => import("@/features/collaboration/leftText"))

/** Null when no note of the project has text of its own: always where live editing is off. */
export async function newestTexts(scope: string): Promise<NewestTexts | null> {
  const here = new Map([...open].filter((note) => note.scope === scope).map((note) => [note.fileId, note]))
  // What cannot be read now is read the next time: the saved files are not kept from anyone for it.
  const closed = mayKeepText(scope) ? await leftTexts.load().then((code) => code.leftTexts(scope)).catch(() => null) : null
  if (!here.size && !closed?.size) return null
  return (fileId, saved) => {
    const note = here.get(fileId)
    return note ? note.look() : (closed?.get(fileId)?.(saved) ?? null)
  }
}
/**
 * The same with every word this device has: what was typed and did not reach
 * the server, whichever tab has the note, passages that lost their place, and
 * what others wrote since the last version. It is what counts when a project
 * is copied, left or deleted, so unlike `newestTexts` it rejects when it
 * cannot know. It takes longer than a list may.
 */
export async function wholeTexts(scope: string, fileId?: string): Promise<NewestTexts | null> {
  const here = new Map([...open].filter((note) => note.scope === scope).map((note) => [note.fileId, note]))
  const all = mayKeepText(scope) ? await (await leftTexts.load()).everyText(scope, fileId) : null
  if (!here.size && !all?.size) return null
  return (fileId, saved, version) => {
    const note = here.get(fileId),
      shown = note?.look() ?? null,
      whole = all?.get(fileId)
    return whole ? whole(saved, version, shown, note?.journal) : shown
  }
}
const mayKeepTextOf = ({ partition, id }: LocalProject) => mayKeepText(JSON.stringify([partition, id]))
/**
 * A note that someone deleted elsewhere takes its file from the list. What was
 * typed in it here becomes a file of its own that is not saved yet. True when
 * the project's files may be others now.
 */
export const keepDeletedText = async (db: ProjectDatabase, project: LocalProject, files: readonly LocalFile[]): Promise<boolean> =>
  mayKeepTextOf(project) && (await leftTexts.load()).keepDeleted(db, project, files)
/** What was typed in such notes, also while a tab still has them open. */
export const deletedNotes = async (project: LocalProject, files: readonly LocalFile[]): Promise<{ path: string; content: string }[]> =>
  mayKeepTextOf(project) ? (await leftTexts.load()).deletedNotes(project, files) : []
/** Before that is counted: text typed in Live a moment ago gets a little time to arrive. */
export async function letTextArrive(scope: string): Promise<void> {
  if (mayKeepText(scope)) await (await leftTexts.load()).letArrive(scope)
}

/**
 * When the app starts, comes back, or is online again: what was typed in live
 * notes that are closed goes out, without opening them. One tab does it.
 * Returns the projects where something went.
 */
export async function sendLeftText(account: string, filesOf: Parameters<Awaited<ReturnType<typeof leftTexts.load>>["sendLeft"]>[2]): Promise<string[]> {
  const scopes = keptScopes(account)
  if (!scopes.length) return []
  return navigator.locks.request(`live-send:${account}`, { ifAvailable: true }, async (lock) => (lock ? (await leftTexts.load()).sendLeft(account, scopes, filesOf) : []))
}

/** What a project's live notes keep in this browser besides their text: how each is saved, suggestions that were not sent, and passages that wait for a choice. */
const SETTINGS = ["live-mode:", "live-on:", "live-passages:", KEPT, "elaborating:unsent-suggestions:"]
/** A project leaves this device, or a whole account does, and its live notes with it. */
export async function forgetLiveText(partition: string, projectId?: string): Promise<void> {
  const start = projectId === undefined ? JSON.stringify([partition]).slice(0, -1) + "," : JSON.stringify([partition, projectId])
  // In a longer key the project's own is a string inside a list.
  const inside = JSON.stringify(start).slice(1, -1)
  const settings = () => {
    try {
      return Object.keys(localStorage).filter((key) => SETTINGS.some((name) => key.startsWith(name)) && (key.includes(start) || key.includes(inside)))
    } catch {
      // Storage may be blocked; then nothing of it was kept.
      return []
    }
  }
  // KEPT goes when no text was left the last time someone looked, and the others stay. Without any of them no note was ever live here.
  if (!settings().length) return
  await (await leftTexts.load()).forgetLiveNotes((scope) => scope.startsWith(start))
  for (const key of settings()) localStorage.removeItem(key)
}
