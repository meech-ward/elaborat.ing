import * as Y from 'yjs'
import { applyRoomUpdate } from '../../../shared/live-undo.ts'
import { z } from 'zod/mini'
import {
  applyLiveEdits,
  applyTextChanges,
  decodeBytes,
  earlierText,
  encodeBytes,
  findLiveEdits,
  hydrateLiveRoom,
  isFull,
  LIVE_UPDATE_LIMIT,
  SEED_CLIENT,
  seedLiveDocument,
  UPDATE_STRUCTS,
  validateLiveDocument,
  writersOf,
  type LiveRead,
  type LiveRoom,
} from '../../../shared/live-note.ts'
import { textChanges } from '../../../shared/text-merge.ts'

const identity = { project_id: z.uuid(), file_id: z.uuid() }
const passage = z.string().check(z.maxLength(2_097_152))
export const LiveRequest = z.discriminatedUnion('action', [
  // The note's room: started at an editor's first edit, with saves made outside it taken in.
  z.strictObject({ action: z.literal('open'), ...identity }),
  // One tab's typing.
  z.strictObject({
    action: z.literal('update'),
    ...identity,
    session_id: z.uuid(),
    mutation_id: z.uuid(),
    update: z.string().check(z.minLength(1), z.maxLength(4_194_304)),
  }),
  // An agent's passage edits, saved as a version.
  z.strictObject({
    action: z.literal('edit'),
    ...identity,
    mutation_id: z.uuid(),
    label: z.optional(z.string().check(z.maxLength(160))),
    edits: z.array(z.strictObject({ expected: passage, insert: passage })).check(z.minLength(1), z.maxLength(64)),
  }),
])
type LiveRequest = z.infer<typeof LiveRequest>
export type LiveCode =
  'off' | 'changed' | 'review' | 'writer' | 'busy' | 'passage' | 'access' | 'archived' | 'limit' | 'account-limit' | 'too-large' | 'invalid' | 'failed'
export class LiveError extends Error {
  constructor(
    readonly code: LiveCode,
    message: string,
    readonly status = 409,
  ) {
    super(message)
    this.name = 'LiveError'
  }
}
export type LiveDeps = {
  userId: string
  /** The agent acting for the person, from the verified token; null in the app. */
  agentClientId: string | null
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>
  serviceRpc(name: string, args: Record<string, unknown>): Promise<unknown>
  file(projectId: string, fileId: string): Promise<{ content: string; version: number } | null>
}
export type Keys = { project_id: string; file_id: string }
/** Without `version` when the change had arrived already. */
export type Applied = { status: 'applied'; sequence: number; version?: number | null }
export const ATTEMPTS = 6
/** Before trying again: up to 20 ms, then 40, up to 320. At random, so two who got in each other's way do not meet again. */
export const pause = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, 10 * 2 ** (attempt - 1) * (1 + Math.random())))

/** Shared code says what is wrong with an update in plain errors; here they refuse the request for good. */
function checked<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    throw error instanceof LiveError ? error : new LiveError('invalid', error instanceof Error ? error.message : String(error), 400)
  }
}

/** What a failure means to the caller: a code it can act on, and a message that says nothing about the database. */
export function liveFailure(error: unknown): LiveError {
  if (error instanceof LiveError) return error
  const { code, message, details } = (error && typeof error === 'object' ? error : {}) as { code?: string; message?: string; details?: string | null }
  if (code === '42501') return new LiveError('access', 'This note is unavailable, or changing it needs editor access.', 403)
  if (code === '55000') return new LiveError('archived', 'This project is archived.')
  if (code === '54000') return new LiveError('limit', 'A project can hold at most 64 MiB of files.', 413)
  if (code === 'PT429') return new LiveError('account-limit', message ?? 'Too many requests. Try again in a minute.', 429)
  if (code === '22023') return new LiveError('invalid', message ?? 'The live note request is malformed.', 400)
  if (code === 'PT409' && details === 'live_off') return new LiveError('off', 'Live editing is off for this project.')
  if (code === 'PT409' && details === 'live_review') return new LiveError('review', 'These suggestions changed. Look at them again.')
  if (code === 'PT409' && details === 'live_writer') return new LiveError('writer', "These edits use another writer's id.")
  if (code === 'PT409') return new LiveError('changed', 'This note was started again since these edits were made.')
  return new LiveError('failed', 'The live edit could not be saved. Try again.', 500)
}

export async function requestHash(input: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)))
  return [...new Uint8Array(bytes)].map((value) => value.toString(16).padStart(2, '0')).join('')
}
const stateSize = (room: LiveRoom | null) =>
  (room?.snapshot?.length ?? 0) + (room?.operations.reduce((size, { update }) => size + (update?.length ?? 0), 0) ?? 0)

/** `removed` is how many characters were taken out. */
type Change = { update: Uint8Array; vector: Uint8Array; removed: number }

/** Change a room's document and return only what that added and removed: not the whole list of what was ever deleted. */
export function changed(doc: Y.Doc, work: () => void): Change {
  const vector = Y.encodeStateVector(doc),
    updates: Uint8Array[] = []
  const collect = (update: Uint8Array) => updates.push(update)
  const source = doc.getText('source')
  let removed = 0
  const count = (event: Y.YTextEvent) => {
    for (const part of event.delta) removed += part.delete ?? 0
  }
  doc.on('update', collect)
  source.observe(count)
  try {
    work()
  } finally {
    doc.off('update', collect)
    source.unobserve(count)
  }
  // Two zero bytes are an update that changes nothing: what was sent is already here.
  return { update: updates.length ? Y.mergeUpdates(updates) : new Uint8Array(2), vector, removed }
}

/**
 * Add a change to the room its document was read from, with the text the
 * document now holds. With `name` another database function adds it, one that
 * decides something else in the same transaction, and `more` is what that needs.
 */
export async function append(
  deps: LiveDeps,
  keys: Keys,
  room: LiveRoom,
  doc: Y.Doc,
  { update, vector, removed }: Change,
  change: { mutationId: string; hash: string; label: string; takeIn?: number; name?: string; more?: Record<string, unknown> },
): Promise<Applied | { status: 'retry' | 'behind' }> {
  // Edits that build on something the room does not have cannot be added; the sender starts from the room's text.
  if (doc.store.pendingStructs || doc.store.pendingDs) throw new LiveError('changed', 'These edits build on text this note no longer has.')
  const source = checked(() => validateLiveDocument(doc))
  if (update.length > LIVE_UPDATE_LIMIT) throw new LiveError('too-large', 'Split this edit into smaller passages.', 413)
  const writers = checked(() => writersOf(update, vector))
  if (writers.includes(SEED_CLIENT)) throw new LiveError('writer', "These edits use another writer's id.")
  const compact =
    room.sequence - room.snapshot_sequence >= 15 ||
    room.operations.reduce((size, { update }) => size + (update?.length ?? 0), update.length) > 1_048_576
  return (await deps.serviceRpc(change.name ?? 'append_live_note', {
    ...keys,
    session_id: room.session_id,
    user_id: deps.userId,
    agent_client_id: deps.agentClientId,
    expected_sequence: room.sequence,
    mutation_id: change.mutationId,
    request_hash: change.hash,
    label: change.label,
    update_data: encodeBytes(update),
    source,
    client_ids: writers,
    snapshot: compact ? encodeBytes(Y.encodeStateAsUpdate(doc)) : null,
    ...(change.name ? {} : { take_in_version: change.takeIn ?? null }),
    removed,
    ...change.more,
  })) as Applied | { status: 'retry' | 'behind' }
}

/**
 * The note's room with nothing waiting outside it. Starts one for an editor
 * when `start`, starts it again from the same text when its history is full,
 * and takes in what was saved outside it. The caller destroys `doc`. With
 * 'or say why not' the database refuses whoever cannot start it.
 */
export async function enter(deps: LiveDeps, keys: Keys, start: boolean | 'or say why not'): Promise<{ read: LiveRead; doc: Y.Doc | null }> {
  // Someone else changed the note first.
  let late = false
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (late) await pause(attempt)
    late = false
    const { earlier, ...read } = (await deps.rpc('read_live_note', keys)) as LiveRead
    if (!read.enabled) throw new LiveError('off', 'Live editing is off for this project.')
    if (earlier && read.can_edit) {
      // The database cannot read this document. Its text becomes a version before the note gets a room.
      await deps.serviceRpc('save_earlier_live_note', { ...keys, user_id: deps.userId, session_id: earlier.session_id, source: checked(() => earlierText(earlier)) })
      continue
    }
    const { room } = read
    // A large document costs more to read, so it counts for more.
    const extra = Math.floor(stateSize(room) / 524_288)
    if (extra) await deps.rpc('count_live_request', { weight: extra })
    const restart = async (source: string, replaced: LiveRoom | null) => {
      const doc = seedLiveDocument(source)
      try {
        late = !(await deps.serviceRpc('start_live_note', {
          ...keys,
          user_id: deps.userId,
          session_id: crypto.randomUUID(),
          source,
          snapshot: encodeBytes(Y.encodeStateAsUpdate(doc)),
          replace_session: replaced?.session_id ?? null,
          expected_sequence: replaced?.sequence ?? null,
        }))
      } finally {
        doc.destroy()
      }
    }
    if (!room) {
      if (!start || (!read.can_edit && start !== 'or say why not')) return { read, doc: null }
      const file = await deps.file(keys.project_id, keys.file_id)
      if (!file) throw new LiveError('access', 'This note is unavailable.', 403)
      await restart(file.content, null)
      continue
    }
    const doc = hydrateLiveRoom(room)
    let keep = false
    try {
      const behind = read.version > room.saved_version
      const file = behind ? await deps.file(keys.project_id, keys.file_id) : null
      if (behind && !file) throw new LiveError('access', 'This note is unavailable.', 403)
      if (read.can_edit && isFull(doc, room)) {
        await restart(file?.content ?? validateLiveDocument(doc), room)
        continue
      }
      if (!file) {
        keep = true
        return { read, doc }
      }
      if (file.version <= room.saved_version) continue
      const before = doc.getText('source').toString()
      const edits = textChanges(before, file.content)
      // Replacing the entire middle here would detach unsent edits from
      // unchanged lines. A fresh room rebases them against the saved text.
      if (edits.length > UPDATE_STRUCTS && edits.filter((edit) => edit.insert).length > UPDATE_STRUCTS) {
        if (!read.can_edit) return { read: { ...read, room: null }, doc: null }
        await restart(file.content, room)
        continue
      }
      const outside = changed(doc, () => applyTextChanges(doc, edits))
      const taken = await append(deps, keys, room, doc, outside, {
        mutationId: crypto.randomUUID(),
        hash: '0'.repeat(64),
        label: 'Saved outside live editing',
        takeIn: file.version,
      })
      late = taken.status !== 'applied'
    } finally {
      if (!keep) doc.destroy()
    }
  }
  throw new LiveError('busy', 'This note is changing quickly. Try again.')
}

export async function liveRequest(raw: unknown, deps: LiveDeps): Promise<unknown> {
  const parsed = LiveRequest.safeParse(raw)
  if (!parsed.success) throw new LiveError('invalid', 'The live note request is malformed.', 400)
  const input = parsed.data,
    keys = { project_id: input.project_id, file_id: input.file_id }
  await deps.rpc('count_live_request', { weight: 1 + (input.action === 'update' ? Math.floor(input.update.length / 65_536) : 0) })
  if (input.action === 'open') {
    try {
      const { read, doc } = await enter(deps, keys, true)
      doc?.destroy()
      return read
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== '55000') throw error
      // An archived project takes nothing in. A note saved outside its room is
      // read from the file, because the room's text is older.
      const { earlier: _, ...read } = (await deps.rpc('read_live_note', keys)) as LiveRead
      return { ...read, room: read.room && read.version > read.room.saved_version ? null : read.room }
    }
  }
  if (input.action === 'update' && deps.agentClientId)
    throw new LiveError('access', 'Agents change passages; they cannot send document updates.', 403)
  // Answered first, also for a room that has since been started again or while live editing is off.
  const hash = await requestHash(input)
  const answer = () => deps.rpc('read_live_note_receipt', { ...keys, mutation_id: input.mutation_id, request_hash: hash })
  const earlier = await answer()
  if (earlier) return earlier
  const incoming = input.action === 'update' ? checked(() => decodeBytes(input.update, LIVE_UPDATE_LIMIT)) : null
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await pause(attempt)
    const { read, doc } = await enter(deps, keys, input.action === 'edit')
    const room = read.room
    try {
      if (!doc || !room || (input.action === 'update' && room.session_id !== input.session_id)) {
        if (input.action === 'edit') throw new LiveError('access', 'Changing this note needs editor access.', 403)
        // An earlier copy of this request can have arrived just before the note was started again; none can after.
        const late = await answer()
        if (late) return late
        throw new LiveError('changed', 'This note was started again since these edits were made.')
      }
      const change = changed(doc, () => {
        if (incoming) checked(() => applyRoomUpdate(doc, incoming))
        else if (input.action === 'edit') {
          try {
            applyLiveEdits(doc, findLiveEdits(doc.getText('source').toString(), input.edits))
          } catch (error) {
            throw new LiveError('passage', error instanceof Error ? error.message : String(error))
          }
        }
      })
      const result = await append(deps, keys, room, doc, change, {
        mutationId: input.mutation_id,
        hash,
        label: input.action === 'edit' ? (input.label ?? 'Edited a passage') : '',
      })
      if (result.status === 'applied') return result.version === undefined ? await answer() : result
    } finally {
      doc?.destroy()
    }
  }
  throw new LiveError('busy', 'This note is changing quickly. Send the same edit again.')
}
