import * as Y from 'yjs'

export const LIVE_SOURCE_LIMIT = 2 * 1024 * 1024
export const LIVE_STATE_LIMIT = 8 * 1024 * 1024
export const LIVE_UPDATE_LIMIT = 3 * 1024 * 1024
export const LIVE_REMOTE = Symbol('remote live update')
export const LIVE_LOCAL = Symbol('local live edit')
export type TextEdit = { from: number; to: number; expected: string; insert: string }
export type TextChange = { from: number; to: number; insert: string }
export type LiveOperation = {
  sequence: number; mutation_id: string; update: string | null
  actor_id: string | null; actor_name?: string; via_agent: boolean; label: string; created_at: string
}
export type LiveState = {
  file_id: string; project_id: string; path: string; session_id: string
  sequence: number; snapshot_sequence: number; snapshot: string | null
  saved_version: number; active: boolean; operations: LiveOperation[]
}

export function encodeBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(binary)
}

export function decodeBytes(encoded: string, limit = LIVE_STATE_LIMIT): Uint8Array {
  if (encoded.length > Math.ceil(limit / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))
    throw new Error('The collaboration update is too large or malformed.')
  const binary = atob(encoded)
  if (binary.length > limit) throw new Error('The collaboration update is too large.')
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

export function createLiveDocument(source = ''): Y.Doc {
  const doc = new Y.Doc()
  if (source) doc.getText('source').insert(0, source)
  else doc.getText('source')
  return doc
}

/** The document has one unformatted text root, never executable rich objects. */
export function validateLiveDocument(doc: Y.Doc): string {
  if ([...doc.share.keys()].some(key => key !== 'source')) throw new Error('Unknown shared document field.')
  const source = doc.getText('source')
  if (source.toDelta().some((part: { insert: unknown; attributes?: unknown }) => typeof part.insert !== 'string' || part.attributes))
    throw new Error('Live notes contain plain Markdown or MDX source only.')
  const text = source.toString()
  if (text.includes('\u0000') || new TextEncoder().encode(text).length > LIVE_SOURCE_LIMIT)
    throw new Error('The live note exceeds the source limit.')
  if (Y.encodeStateAsUpdate(doc).length > LIVE_STATE_LIMIT)
    throw new Error('The live note history is full. Save and start a new live session.')
  // Unresolved causal dependencies must not be acknowledged as applied edits.
  if (doc.store.pendingStructs || doc.store.pendingDs)
    throw new Error('This update depends on missing edits. Synchronize and retry.')
  return text
}

export function hydrateLiveDocument(state: LiveState): Y.Doc {
  if (!state.snapshot) throw new Error('A complete live snapshot is required.')
  const doc = createLiveDocument()
  try {
    Y.applyUpdate(doc, decodeBytes(state.snapshot), LIVE_REMOTE)
    for (const operation of state.operations) {
      if (operation.update) Y.applyUpdate(doc, decodeBytes(operation.update, LIVE_UPDATE_LIMIT), LIVE_REMOTE)
    }
    validateLiveDocument(doc)
    return doc
  } catch (error) { doc.destroy(); throw error }
}

/** Validate all expected ranges before applying any part of a transaction. */
export function applyLiveEdits(doc: Y.Doc, edits: readonly TextEdit[], origin: unknown = LIVE_LOCAL): void {
  const source = doc.getText('source')
  const before = source.toString()
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to)
  let previousTo = -1
  let previousFrom = -1
  let size = before.length
  for (const edit of sorted) {
    if (!Number.isSafeInteger(edit.from) || !Number.isSafeInteger(edit.to) || edit.from < 0 || edit.to < edit.from ||
      edit.to > before.length || edit.from < previousTo || edit.from === previousFrom || before.slice(edit.from, edit.to) !== edit.expected)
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
      if (edit.to > edit.from) source.delete(edit.from, edit.to - edit.from)
      if (edit.insert) source.insert(edit.from, edit.insert)
    }
  }, origin)
}

/** A guarded unique passage can move through unrelated edits without stale offsets. */
export function findLiveEdits(source: string, replacements: readonly { expected: string; insert: string }[]): TextEdit[] {
  if (!replacements.length || replacements.length > 64) throw new Error('Provide between 1 and 64 passage edits.')
  return replacements.map(edit => {
    if (!edit.expected) {
      if (source !== '' || replacements.length !== 1) throw new Error('Anchor an insertion to a nonempty passage.')
      return { ...edit, from: 0, to: 0 }
    }
    const from = source.indexOf(edit.expected)
    if (from < 0 || source.indexOf(edit.expected, from + 1) >= 0)
      throw new Error('The passage changed or appears more than once. Read again and include more context.')
    return { ...edit, from, to: from + edit.expected.length }
  })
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
  while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end-- }
  // Keep UTF-16 pairs intact at shared prefix/suffix boundaries.
  if (from && /[\uD800-\uDBFF]/.test(before[from - 1])) from--
  if (to < before.length && to && /[\uD800-\uDBFF]/.test(before[to - 1])) { to++; end++ }
  return [{ from, to, expected: before.slice(from, to), insert: after.slice(from, end) }]
}
