import { copyPath } from "./conflictCopies"
import type { StorageTransaction } from "./database"
import { companionPaths, type LocalFile, type PendingSave, type SaveChange } from "./model"

/** One change of a save, with the file it is for (none for a folder). */
export type Item = { change: SaveChange; file?: LocalFile; sent?: PendingSave["files"][number]; folder?: PendingSave["folders"][number] }

const freed = (change: SaveChange) => (change.op === "move" || change.op === "delete" || change.op === "rmdir" ? change.path : null)
const taken = (change: SaveChange) => (change.op === "move" ? change.to : change.op === "delete" || change.op === "rmdir" ? null : change.path)
const within = (path: string, folder: string) => path.startsWith(`${folder}/`)

/**
 * The part of a group to send first. The server takes each path once per
 * save, so a file that gets the name another one in the group leaves waits
 * for the save after. So does one that needs a name, or a folder, which a
 * waiting file still has. Everything goes at once when no name is used twice.
 *
 * Files that wait for each other in a circle (two that swapped names) have no
 * first: one of them, with the rest of its diagram, steps aside to a name of
 * its own, and the saves that follow bring each file to its place.
 */
export async function firstSave(tx: StorageTransaction, projectId: string, items: Item[]): Promise<Item[]> {
  // Two can leave one name, when the server's file there is a new one since the first was renamed here. They take turns.
  const leaving = new Map<string, Item>()
  for (const item of items) {
    const path = freed(item.change)
    if (path !== null && !leaving.has(path)) leaving.set(path, item)
  }
  const inTurn = (item: Item) => {
    const first = leaving.get(freed(item.change) ?? "")
    return first === item ? undefined : first
  }
  const waiting = new Set(items.filter((item) => leaving.has(taken(item.change) ?? "") || inTurn(item)))
  if (waiting.size === 0) return items
  const before = (item: Item): Item | undefined => {
    const path = taken(item.change)
    const exact = leaving.get(path ?? "") ?? inTurn(item)
    if (exact || path === null) return exact
    return [...waiting].find((other) => other !== item && freed(other.change) !== null && (within(path, freed(other.change)!) || within(freed(other.change)!, path)))
  }
  for (let settled = false; !settled; ) {
    settled = true
    for (const item of items) {
      if (waiting.has(item) || !before(item)) continue
      waiting.add(item)
      settled = false
    }
  }
  if (waiting.size < items.length) return items.filter((item) => !waiting.has(item))

  // Whoever is reached twice is in the circle.
  const seen = new Set<Item>()
  let circled = items[0]
  while (!seen.has(circled)) {
    seen.add(circled)
    circled = before(circled)!
  }
  if (circled.change.op !== "move") return [circled]
  const path = circled.change.path
  const aside = await copyPath(tx, projectId, path, `being renamed ${crypto.randomUUID().slice(0, 8)}`)
  const from = [path, ...companionPaths(path)], to = [aside, ...companionPaths(aside)]
  return items.flatMap((item): Item[] => {
    const { change, file } = item
    const base = file?.base
    if (change.op !== "move" || !base || !from.includes(change.path) || inTurn(item)) return []
    const target = to[from.indexOf(change.path)]
    return [{
      change: { op: "move", path: change.path, to: target, base_version: change.base_version },
      file,
      sent: { localId: file.localId, sentPath: target, sentContent: base.content, ...(base.kind === "image" ? { kind: "image" as const, asset_id: base.asset_id, asset: base.asset } : {}) },
    }]
  })
}
