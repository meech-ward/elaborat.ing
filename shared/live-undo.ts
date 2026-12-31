import * as Y from 'yjs'

/**
 * Undo puts new items immediately before the deleted ones. Yjs keeps the
 * redone link only on the writer's device. Mark the new runs on the plain
 * text root so other readers know which insertions really were Undo or Redo.
 * Only ids and lengths travel, never the deleted words or formatting.
 */
export function undoText(doc: Y.Doc, undo: Y.UndoManager, direction: 'undo' | 'redo') {
  const client = doc.clientID
  let clock = Y.getState(doc.store, client)
  undo[direction]()
  const end = Y.getState(doc.store, client)
  if (clock === end) return
  const source = doc.getText('source')
  doc.transact(() => {
    while (clock < end) {
      const copy = Y.getItem(doc.store, Y.createID(client, clock))
      if (copy.rightOrigin && Y.compareIDs(Y.getItem(doc.store, copy.rightOrigin).redone, copy.id))
        source.setAttribute(`undo:${client}:${clock}`, copy.length)
      clock = copy.id.clock + copy.length
    }
  })
}

type Run = { old: Y.ID; copy: Y.ID; length: number }

function* restored(doc: Y.Doc): Generator<Run> {
  const source = doc.getText('source')
  for (const [key, length] of Object.entries(source.getAttributes())) {
    const match = /^undo:(\d+):(\d+)$/.exec(key)
    if (!match || typeof length !== 'number' || !Number.isSafeInteger(length) || length <= 0) continue
    const client = Number(match[1]), clock = Number(match[2])
    const marker = source._map.get(key)
    if (marker?.id.client !== client || clock + length > marker.id.clock) continue
    const copy = Y.createID(client, clock)
    const first = Y.getItem(doc.store, copy)
    const old = first.rightOrigin
    if (!old || first.parent !== source || first.parentSub !== null || !Y.compareIDs(first.id, copy)) continue
    if (old.clock + length > Y.getState(doc.store, old.client) || !Y.getItem(doc.store, old).deleted) continue
    yield { old, copy, length }
  }
}

/** An anchor in the middle of a deleted run must keep its offset inside the
 * restored text. Follow repeated Undo and Redo, including another writer's. */
export function followRestored(doc: Y.Doc, at: Y.RelativePosition) {
  if (!at.item || at.item.clock >= Y.getState(doc.store, at.item.client) || !Y.getItem(doc.store, at.item).deleted) return at
  const runs = [...restored(doc)]
  const pending = [at.item]
  const seen = new Set<Run>()
  for (const id of pending) {
    for (const run of runs) {
      const offset = id.clock - run.old.clock
      if (seen.has(run) || id.client !== run.old.client || offset < 0 || offset >= run.length) continue
      seen.add(run)
      const copy = Y.createID(run.copy.client, run.copy.clock + offset)
      if (!Y.getItem(doc.store, copy).deleted) return new Y.RelativePosition(at.type, at.tname, copy, at.assoc)
      pending.push(copy)
    }
  }
  return at
}

type Part = { original: number; id: Y.ID; text: string; fresh: boolean }

/**
 * Two offline editors can both delete and restore the same characters.
 * Keep the first accepted restoration. Take out only matching portions of
 * the incoming restoration of those exact ids. Ordinary typing never counts.
 */
export function applyRoomUpdate(doc: Y.Doc, update: Uint8Array) {
  const source = doc.getText('source')
  doc.transact((transaction) => {
    Y.applyUpdate(doc, update)
    if (![...transaction.changed.values()].some((keys) => [...keys].some((key) => key?.startsWith('undo:')))) return
    const parts = new Map<number, Part[]>()
    for (const { old, copy, length } of restored(doc)) {
      const fresh = copy.clock >= (transaction.beforeState.get(copy.client) ?? 0)
      // A later edit can have split or deleted any part of a restoration.
      for (let clock = copy.clock; clock < copy.clock + length;) {
        const item = Y.getItem(doc.store, Y.createID(copy.client, clock))
        if (item.parent !== source || !Y.compareIDs(item.rightOrigin, old) || item.id.clock + item.length > copy.clock + length) break
        if (!item.deleted && item.content instanceof Y.ContentString) {
          const part = { original: old.clock + clock - copy.clock, id: item.id, text: item.content.str, fresh }
          const list = parts.get(old.client)
          if (list) list.push(part)
          else parts.set(old.client, [part])
        }
        clock = item.id.clock + item.length
      }
    }
    const remove: { at: number; length: number }[] = []
    for (const list of parts.values()) {
      const known = list.filter((part) => !part.fresh)
      for (const part of list) {
        if (!part.fresh) continue
        for (const earlier of known) {
          const start = Math.max(part.original, earlier.original)
          const end = Math.min(part.original + part.text.length, earlier.original + earlier.text.length)
          if (end <= start) continue
          const a = start - part.original, b = start - earlier.original, length = end - start
          if (part.text.slice(a, a + length) !== earlier.text.slice(b, b + length)) continue
          const position = Y.createAbsolutePositionFromRelativePosition(new Y.RelativePosition(null, 'source', part.id, 0), doc)
          if (position) remove.push({ at: position.index + a, length })
        }
      }
    }
    // Overlapping marks cannot remove the same text twice.
    let right = source.length
    for (const { at, length } of remove.sort((a, b) => b.at - a.at)) {
      if (at < right) source.delete(at, Math.min(length, right - at))
      right = at
    }
  })
}
