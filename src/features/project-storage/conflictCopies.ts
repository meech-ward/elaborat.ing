import type { StorageTransaction } from "./database"
import { byteLength, companionPaths, isValidProjectPath, MAX_ENTRIES, MAX_PROJECT_BYTES, type LocalFile, type PendingSave } from "./model"

/**
 * The copies a conflict choice keeps: their names, and what happens to them
 * in a project that has no room for more files.
 *
 * A copy is marked by its batch until it is on the server. "other copy" holds
 * a version the server has already, so its file's version history keeps it
 * too; "my copy" holds work that is nowhere else.
 */
export type CopyLabel = "my copy" | "other copy"

const MARKS: Record<CopyLabel, string> = { "my copy": "my-copy:", "other copy": "other-copy:" }

export const copyBatch = (label: CopyLabel): string => `${MARKS[label]}${crypto.randomUUID()}`

/** A file's batch after its saved copy changed here: a copy of the other version is then work of this device's. */
export function editedBatch(batch: string | null): string | null {
  return batch?.startsWith(MARKS["other copy"]) ? `${MARKS["my copy"]}${batch.slice(MARKS["other copy"].length)}` : batch
}

/** Whether these new files fit in the project, as far as this device knows. The server has the last word (`withoutRoom`). */
export function roomFor(files: LocalFile[], added: Pick<LocalFile, "content" | "kind" | "asset">[]): boolean {
  const all = [...files.filter((file) => file.content !== null), ...added]
  if (all.length > MAX_ENTRIES) return false
  const size = (measure: (text: string) => number) =>
    all.reduce((sum, file) => sum + (file.kind === "image" ? (file.asset?.byte_length ?? 0) : measure(file.content ?? "")), 0)
  // A character is at most three bytes, so most projects need no exact count.
  return size((text) => text.length * 3) <= MAX_PROJECT_BYTES || size(byteLength) <= MAX_PROJECT_BYTES
}

/**
 * The server has no room for this batch. When it is only kept copies, the
 * rest of the project goes on without them: a copy of the other version goes,
 * since the version history has it, and a copy of this device's version is
 * `held` here until there is room. Null for any other batch.
 */
export async function withoutRoom(tx: StorageTransaction, projectId: string, pending: PendingSave): Promise<{ held: string[]; notice: string } | null> {
  if (pending.files.length === 0 || pending.folders.length > 0) return null
  const sent = new Set(pending.files.map((entry) => entry.localId))
  const files = (await tx.listFiles(projectId)).filter((file) => sent.has(file.localId))
  const marked = (file: LocalFile, label: CopyLabel) => file.base === null && Boolean(file.batch?.startsWith(MARKS[label]))
  if (files.length === 0 || !files.every((file) => marked(file, "my copy") || marked(file, "other copy"))) return null
  const name = files.find((file) => file.localId === pending.files[0].localId)?.path ?? files[0].path
  if (files.every((file) => marked(file, "other copy") && !file.draft)) {
    for (const file of files) await tx.deleteFile(projectId, file.path)
    return { held: [], notice: `This project has no room for ${name}. That version is in the version history of the file you kept.` }
  }
  return { held: files.map((file) => file.localId), notice: `This project has no room for ${name}, so it stays on this device only. Delete something from the project to make room.` }
}

const parentOf = (dir: string) => dir.slice(0, dir.lastIndexOf("/", dir.length - 2) + 1)

/**
 * A free path for a kept copy (or a file on its way), beside the file: "notes/a (my copy).md", then
 * "(my copy 2)" and so on. In a folder above when the folder's name is a file
 * (here or on the server), and with a shorter name when it would be too long.
 */
export async function copyPath(tx: StorageTransaction, projectId: string, path: string, label: string): Promise<string> {
  const files = await tx.listFiles(projectId), folders = await tx.listFolders(projectId)
  const names = files.flatMap((file) => [file.path, ...(file.base ? [file.base.path] : [])])
  const occupied = new Set([...names, ...folders.map((folder) => folder.path)])
  // A directory may exist only implicitly through one of its children.
  for (const name of [...occupied]) {
    for (let slash = name.indexOf("/"); slash !== -1; slash = name.indexOf("/", slash + 1)) occupied.add(name.slice(0, slash))
  }
  const isFile = new Set(names)
  let dir = path.slice(0, path.lastIndexOf("/") + 1)
  for (let slash = dir.indexOf("/"); slash !== -1; slash = dir.indexOf("/", slash + 1)) {
    if (isFile.has(dir.slice(0, slash))) dir = parentOf(dir.slice(0, slash + 1))
  }
  const name = path.slice(path.lastIndexOf("/") + 1)
  const dot = name.indexOf(".")
  // Everything after the first dot, unless that is most of a long name.
  const extension = dot <= 0 ? "" : name.length - dot <= 32 ? name.slice(dot) : (/(?:\.excalidraw\.md|\.d2\.json|\.[^.]{1,32})$/.exec(name)?.[0] ?? "")
  const stem = name.slice(0, name.length - extension.length)
  for (; ; dir = parentOf(dir)) {
    for (let n = 1; n < 1000; n++) {
      const candidate = shortened(dir, stem, ` (${label}${n > 1 ? ` ${n}` : ""})${extension}`)
      if (candidate === null) break
      if ([candidate, ...companionPaths(candidate)].every((path) => !occupied.has(path))) return candidate
    }
    if (dir === "") throw new Error("Could not find a free name for the copy.")
  }
}

/** `dir` + `stem` + `ending`, with the end of the stem cut off until it and its companions are valid paths. Null when nothing of the stem is left. */
function shortened(dir: string, stem: string, ending: string): string | null {
  const letters = [...stem]
  for (; letters.length > 0; letters.pop()) {
    const path = `${dir}${letters.join("")}${ending}`
    if ([path, ...companionPaths(path)].every(isValidProjectPath)) return path
  }
  return null
}
