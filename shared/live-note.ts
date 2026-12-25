import * as Y from 'yjs'
import { textChanges, type TextChange, type TextEdit } from './text-merge.ts'

export const LIVE_SOURCE_LIMIT = 2 * 1024 * 1024
export const LIVE_STATE_LIMIT = 8 * 1024 * 1024
export const LIVE_UPDATE_LIMIT = 3 * 1024 * 1024
export const LIVE_REMOTE = Symbol('remote live update')
export const LIVE_LOCAL = Symbol('local live edit')
export type { TextChange, TextEdit }
export { findLiveEdits } from './text-merge.ts'
export type LiveOperation = {
  sequence: number
  mutation_id: string
  update: string | null
  actor_id: string | null
  actor_name: string
  via_agent: boolean
  agent_name: string | null
  label: string
  created_at: string
}
/** Whose each Yjs client id is, so the app can say who wrote a passage. */
export type LiveWriter = { actor_id: string | null; actor_name: string; via_agent: boolean; agent_name: string | null; client_ids: number[] }
export type LiveRoom = {
  session_id: string
  seed_version: number
  sequence: number
  snapshot_sequence: number
  snapshot: string | null
  saved_version: number
  saved_sequence: number
  operations: LiveOperation[]
  /** With a whole document only. */
  writers: LiveWriter[] | null
}
/** A note's live state. `version` above `room.saved_version` means a save from outside waits to be taken in. */
export type LiveRead = { enabled: boolean; can_edit: boolean; path: string; version: number; room: LiveRoom | null; earlier?: EarlierRoom }
/** A room of the first build of live editing. Its text is only in its document, and only the live-notes function reads it. */
export type EarlierRoom = { session_id: string; snapshot: string; updates: string[] }

export function encodeBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(binary)
}

export function decodeBytes(encoded: string, limit = LIVE_STATE_LIMIT): Uint8Array {
  if (encoded.length > Math.ceil(limit / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))
    throw new Error('The collaboration update is too large or malformed.')
  const binary = atob(encoded)
  if (binary.length > limit) throw new Error('The collaboration update is too large.')
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

/** The document has one unformatted text root, never executable rich objects. */
export function validateLiveDocument(doc: Y.Doc): string {
  if ([...doc.share.keys()].some((key) => key !== 'source')) throw new Error('Unknown shared document field.')
  const source = doc.getText('source')
  if (source.toDelta().some((part: { insert: unknown; attributes?: unknown }) => typeof part.insert !== 'string' || part.attributes))
    throw new Error('Live notes contain plain Markdown or MDX source only.')
  const text = source.toString()
  if (text.includes('\u0000') || new TextEncoder().encode(text).length > LIVE_SOURCE_LIMIT) throw new Error('The live note exceeds the source limit.')
  if (Y.encodeStateAsUpdate(doc).length > LIVE_STATE_LIMIT) throw new Error('The live note history is full.')
  // Unresolved causal dependencies must not be acknowledged as applied edits.
  if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('This update depends on missing edits. Synchronize and retry.')
  return text
}

/**
 * Validate all expected ranges before applying any part of a transaction. Only
 * the words that differ are replaced, so what someone else types inside a
 * passage at the same moment stays beside the words it was typed next to.
 */
export function applyLiveEdits(doc: Y.Doc, edits: readonly TextEdit[], origin: unknown = LIVE_LOCAL): void {
  const source = doc.getText('source')
  const before = source.toString()
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to)
  let previousTo = -1
  let previousFrom = -1
  let size = before.length
  for (const edit of sorted) {
    if (
      !Number.isSafeInteger(edit.from) ||
      !Number.isSafeInteger(edit.to) ||
      edit.from < 0 ||
      edit.to < edit.from ||
      edit.to > before.length ||
      edit.from < previousTo ||
      edit.from === previousFrom ||
      before.slice(edit.from, edit.to) !== edit.expected
    )
      throw new Error('The passage changed. Read it again before editing.')
    for (const offset of [edit.from, edit.to]) {
      if (offset > 0 && offset < before.length && /[\uD800-\uDBFF]/.test(before[offset - 1]) && /[\uDC00-\uDFFF]/.test(before[offset]))
        throw new Error('An edit splits a Unicode character.')
    }
    previousTo = edit.to
    previousFrom = edit.from
    size += edit.insert.length - (edit.to - edit.from)
  }
  if (size > LIVE_SOURCE_LIMIT) throw new Error('The live note exceeds the source limit.')
  let candidate = before
  for (const edit of [...sorted].reverse()) candidate = candidate.slice(0, edit.from) + edit.insert + candidate.slice(edit.to)
  if (candidate.includes('\u0000') || new TextEncoder().encode(candidate).length > LIVE_SOURCE_LIMIT)
    throw new Error('The live note exceeds the source limit.')
  doc.transact(() => {
    for (const edit of [...sorted].reverse()) {
      for (const { from, to, insert } of textChanges(edit.expected, edit.insert).reverse()) {
        if (to > from) source.delete(edit.from + from, to - from)
        if (insert) source.insert(edit.from + from, insert)
      }
    }
  }, origin)
}

/** Old-source ranges from a Y.Text delta, retaining separate unchanged passages. */
export function changesFromDelta(delta: Y.YTextEvent['delta']): TextChange[] {
  const changes: TextChange[] = []
  let offset = 0
  for (const part of delta) {
    if (part.retain) offset += part.retain
    if (part.delete) {
      const previous = changes.at(-1)
      if (previous && previous.to === offset) previous.to += part.delete
      else changes.push({ from: offset, to: offset + part.delete, insert: '' })
      offset += part.delete
    }
    if (typeof part.insert === 'string') {
      const previous = changes.at(-1)
      if (previous && previous.to === offset) previous.insert += part.insert
      else changes.push({ from: offset, to: offset, insert: part.insert })
    }
  }
  return changes
}

/** Fallback for input surfaces without a precise transaction. */
export function replacementEdit(before: string, after: string): TextEdit[] {
  if (before === after) return []
  let from = 0
  while (from < before.length && from < after.length && before[from] === after[from]) from++
  let to = before.length
  let end = after.length
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to--
    end--
  }
  // Keep UTF-16 pairs intact at shared prefix/suffix boundaries.
  if (from && /[\uD800-\uDBFF]/.test(before[from - 1])) from--
  if (to < before.length && to && /[\uD800-\uDBFF]/.test(before[to - 1])) {
    to++
    end++
  }
  return [{ from, to, expected: before.slice(from, to), insert: after.slice(from, end) }]
}

/** Writes a new document's first text. Everyone who starts from one saved version builds the same document. */
export const SEED_CLIENT = 1
/** Past either, the next editor starts a new document from the same text. */
const FULL_STRUCTS = 20_000
const FULL_STATE = 6 * 1024 * 1024
/** One change cannot carry more separate insertions than this. */
export const UPDATE_STRUCTS = 10_000

export function seedLiveDocument(source: string): Y.Doc {
  const doc = new Y.Doc()
  const own = doc.clientID
  doc.clientID = SEED_CLIENT
  const text = doc.getText('source')
  if (source) text.insert(0, source)
  doc.clientID = own
  return doc
}

export function hydrateLiveRoom(room: LiveRoom): Y.Doc {
  if (!room.snapshot) throw new Error('A complete live snapshot is required.')
  const doc = new Y.Doc()
  try {
    doc.getText('source')
    Y.applyUpdate(doc, decodeBytes(room.snapshot), LIVE_REMOTE)
    for (const operation of room.operations) if (operation.update) Y.applyUpdate(doc, decodeBytes(operation.update, LIVE_UPDATE_LIMIT), LIVE_REMOTE)
    validateLiveDocument(doc)
    return doc
  } catch (error) {
    doc.destroy()
    throw error
  }
}

/** The text of a room of the first build. */
export function earlierText({ snapshot, updates }: EarlierRoom): string {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, decodeBytes(snapshot))
    for (const update of updates) Y.applyUpdate(doc, decodeBytes(update, LIVE_UPDATE_LIMIT))
    return validateLiveDocument(doc)
  } finally {
    doc.destroy()
  }
}

export function isFull(doc: Y.Doc, room: LiveRoom): boolean {
  let structs = 0
  for (const list of doc.store.clients.values()) structs += list.length
  return structs > FULL_STRUCTS || (room.snapshot?.length ?? 0) * 0.75 > FULL_STATE
}

/** The writers an update adds text for, past what `vector` already holds. */
export function writersOf(update: Uint8Array, vector: Uint8Array): number[] {
  const known = Y.decodeStateVector(vector),
    writers = new Set<number>()
  const { structs } = Y.decodeUpdate(update)
  if (structs.length > UPDATE_STRUCTS) throw new Error('Split this edit into smaller passages.')
  for (const struct of structs)
    if (!(struct instanceof Y.Skip) && struct.id.clock + struct.length > (known.get(struct.id.client) ?? 0)) writers.add(struct.id.client)
  return [...writers]
}

/** Put a text's changes into the document as separate edits, so what others are typing between them stays. */
export function applyTextChanges(doc: Y.Doc, changes: readonly TextChange[], origin: unknown = LIVE_LOCAL): void {
  const source = doc.getText('source')
  doc.transact(() => {
    for (const { from, to, insert } of [...changes].reverse()) {
      if (to > from) source.delete(from, to - from)
      if (insert) source.insert(from, insert)
    }
  }, origin)
}
