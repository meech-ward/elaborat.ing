import * as Y from 'yjs'
import { z } from 'zod/mini'
import {
  applyLiveEdits, createLiveDocument, decodeBytes, encodeBytes, findLiveEdits,
  hydrateLiveDocument, LIVE_UPDATE_LIMIT, type LiveState, validateLiveDocument,
} from '../../../shared/live-note.ts'

const identity = { project_id: z.uuid(), file_id: z.uuid() }
const session = { ...identity, session_id: z.uuid() }
const sequence = z.int().check(z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER))
const label = z.optional(z.string().check(z.maxLength(160)))
export const LiveRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read_text'), ...identity }),
  z.strictObject({ action: z.literal('read'), ...identity, since_sequence: z.optional(sequence) }),
  z.strictObject({ action: z.literal('start'), ...identity, base_version: sequence }),
  z.strictObject({ action: z.literal('update'), ...session, mutation_id: z.uuid(), update: z.string().check(z.maxLength(4_194_304)), label }),
  z.strictObject({ action: z.literal('edit'), ...session, mutation_id: z.uuid(), base_sequence: sequence, label,
    edits: z.array(z.strictObject({ expected: z.string().check(z.maxLength(2_097_152)), insert: z.string().check(z.maxLength(2_097_152)) })).check(z.minLength(1), z.maxLength(64)) }),
  z.strictObject({ action: z.literal('checkpoint'), ...session }),
  z.strictObject({ action: z.literal('finish'), ...session }),
])
export type LiveRequest = z.infer<typeof LiveRequest>
export type LiveDeps = {
  userId: string; viaAgent: boolean
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>
  serviceRpc(name: string, args: Record<string, unknown>): Promise<unknown>
  file(projectId: string, fileId: string): Promise<{ content: string; version: number; path: string } | null>
}
export class LiveError extends Error {
  constructor(message: string, readonly status = 409) { super(message); this.name = 'LiveError' }
}

async function requestHash(input: LiveRequest): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)))
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('')
}

export async function liveRequest(raw: unknown, deps: LiveDeps): Promise<unknown> {
  const parsed = LiveRequest.safeParse(raw)
  if (!parsed.success) throw new LiveError('The live note request is malformed.', 400)
  const input = parsed.data
  const keys = { project_id: input.project_id, file_id: input.file_id }
  const read = () => deps.rpc('read_live_note', keys) as Promise<LiveState | null>
  if (input.action === 'read_text') {
    const state = await read()
    if (!state?.active) return { active: false, file_id: input.file_id, file: await deps.file(input.project_id, input.file_id) }
    const doc = hydrateLiveDocument(state)
    try { return { active: true, file_id: state.file_id, path: state.path, session_id: state.session_id,
      sequence: state.sequence, saved_version: state.saved_version, content: validateLiveDocument(doc) } }
    finally { doc.destroy() }
  }
  if (input.action === 'read') return deps.rpc('read_live_note', { ...keys, since_sequence: input.since_sequence ?? null })
  if (input.action === 'start') {
    const existing = await read()
    if (existing?.active) return existing
    const file = await deps.file(input.project_id, input.file_id)
    if (!file) throw new LiveError('The note is unavailable.', 403)
    if (file.version !== input.base_version) throw new LiveError('The saved note changed. Synchronize before starting live editing.')
    const doc = createLiveDocument(file.content)
    try {
      validateLiveDocument(doc)
      await deps.serviceRpc('start_live_note', { ...keys, user_id: deps.userId,
        session_id: crypto.randomUUID(), base_version: input.base_version, snapshot: encodeBytes(Y.encodeStateAsUpdate(doc)) })
    } finally { doc.destroy() }
    return read()
  }
  const sessionKeys = { ...keys, session_id: input.session_id }
  if (input.action === 'checkpoint' || input.action === 'finish') {
    for (let attempt = 0; attempt < 5; attempt++) {
      const state = await read()
      if (!state || state.session_id !== input.session_id) throw new LiveError('This live session has ended. Keep your recovery copy.')
      if (!state.active) return { status: 'saved', version: state.saved_version, active: false }
      const doc = hydrateLiveDocument(state)
      try {
        const prepared = await deps.serviceRpc('prepare_live_note_checkpoint', {
          ...sessionKeys, user_id: deps.userId, sequence: state.sequence, source: validateLiveDocument(doc),
        })
        if (!prepared) continue
        const saved = await deps.rpc('checkpoint_live_note', { ...sessionKeys, sequence: state.sequence, finish: input.action === 'finish' }) as { status: string }
        if (saved.status !== 'retry') return saved
      } finally { doc.destroy() }
    }
    throw new LiveError('Edits are still arriving. Your live changes are retained; retry the checkpoint.')
  }
  // A closed room may still answer a lost acknowledgement of an accepted edit.
  const hash = await requestHash(input)
  const receipt = await deps.rpc('read_live_note_receipt', { ...sessionKeys, mutation_id: input.mutation_id, request_hash: hash })
  if (receipt) return { status: 'applied', ...receipt as object }
  const incoming = input.action === 'update' ? decodeBytes(input.update, LIVE_UPDATE_LIMIT) : null
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = await read()
    if (!state?.active || state.session_id !== input.session_id) throw new LiveError('This live session has ended. Keep your recovery copy.')
    const doc = hydrateLiveDocument(state)
    try {
      const vector = Y.encodeStateVector(doc)
      if (incoming) Y.applyUpdate(doc, incoming)
      else if (input.action === 'edit') {
        if (input.base_sequence > state.sequence) throw new LiveError('Read the current note before editing.')
        const before = doc.getText('source').toString()
        if (input.base_sequence !== state.sequence && input.edits.some(edit => edit.expected === ''))
          throw new LiveError('The empty note changed. Read it again before inserting.')
        applyLiveEdits(doc, findLiveEdits(before, input.edits))
      }
      validateLiveDocument(doc)
      const update = incoming ?? Y.encodeStateAsUpdate(doc, vector)
      if (update.length > LIVE_UPDATE_LIMIT) throw new LiveError('Split this edit into smaller passages.', 413)
      const compact = state.sequence - state.snapshot_sequence >= 15 ||
        state.operations.reduce((bytes, op) => bytes + (op.update?.length ?? 0), update.length) > 1_048_576
      const result = await deps.serviceRpc('append_live_note', { ...sessionKeys, user_id: deps.userId,
        via_agent: deps.viaAgent, expected_sequence: state.sequence, mutation_id: input.mutation_id,
        request_hash: hash, update_data: encodeBytes(update), label: input.label ?? (deps.viaAgent ? 'Agent edit' : 'Editing'),
        snapshot: compact ? encodeBytes(Y.encodeStateAsUpdate(doc)) : null,
      }) as { status: string; sequence?: number }
      if (result.status !== 'retry') return result
    } finally { doc.destroy() }
  }
  throw new LiveError('The note is busy. Retry this same edit with the same mutation id.')
}
