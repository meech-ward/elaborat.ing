// What a person decides about a live note: accept suggestions, bring back a
// version, undo an agent's change. Each is one live edit and one version. And
// moving a review to the note's newest text, which decides nothing.
import { z } from 'zod/mini'
import { append, ATTEMPTS, changed, enter, LiveError, pause, requestHash, type Applied, type Keys, type LiveDeps } from './liveNotes.ts'
import { applyTextChanges } from '../../../shared/live-note.ts'
import { mergeText, textChanges, type TextChange } from '../../../shared/text-merge.ts'
import { acceptSuggestions, placeSuggestions, type Displaced, type Suggestion } from '../../../shared/suggestion-placement.ts'

const identity = { project_id: z.uuid(), file_id: z.uuid() }
const version = z.int().check(z.positive())
export const LiveDecision = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('accept'),
    ...identity,
    mutation_id: z.uuid(),
    review_id: z.uuid(),
    review_version: version,
    suggestion_ids: z.array(z.string().check(z.minLength(1), z.maxLength(256))).check(z.minLength(1), z.maxLength(256)),
  }),
  z.strictObject({ action: z.literal('rebase_review'), ...identity, review_id: z.uuid() }),
  z.strictObject({ action: z.literal('restore'), ...identity, mutation_id: z.uuid(), version }),
  z.strictObject({ action: z.literal('revert'), ...identity, mutation_id: z.uuid(), version }),
])
const ACTIONS = ['accept', 'rebase_review', 'restore', 'revert']
/** Whether a request is answered here. liveNotes.ts answers all others. */
export const isDecision = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && 'action' in body && ACTIONS.includes(body.action as string)
/** The part of a stored review (note_reviews.sql) that this needs. */
type ReviewRow = {
  id: string
  version: number
  status: 'open' | 'closed'
  payload: { base: string; suggestions: Suggestion[] }
  displaced: Displaced[]
}
export type DecisionDeps = LiveDeps & {
  /** A saved version the person may read: the one with this number, or the one that has taken newer typing since. */
  version(projectId: string, fileId: string, version: number): Promise<{ version: number; content: string | null } | null>
}
type Work = { changes: TextChange[]; label: string; name?: string; more: Record<string, unknown> }

const cannotChange = () => new LiveError('access', 'Changing this note needs editor access.', 403)

/**
 * Works a change out on the note's newest text and adds it, again whenever the note moved on in between. Null: there is nothing to change.
 * Whoever cannot change the note is refused by the database, which knows whether the project is archived.
 */
async function decide(deps: LiveDeps, keys: Keys, mutationId: string, hash: string, work: (text: string, canEdit: boolean) => Promise<Work | null>): Promise<Applied | null> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await pause(attempt)
    const { read, doc } = await enter(deps, keys, 'or say why not')
    try {
      if (!doc || !read.room) throw cannotChange()
      const planned = await work(doc.getText('source').toString(), read.can_edit)
      if (!planned) return null
      const change = changed(doc, () => applyTextChanges(doc, planned.changes))
      const answer = await append(deps, keys, read.room, doc, change, { mutationId, hash, ...planned })
      if (answer.status === 'applied') return answer
    } finally {
      doc?.destroy()
    }
  }
  throw new LiveError('busy', 'This note is changing quickly. Try again.')
}

async function openReview(deps: LiveDeps, keys: Keys, id: string): Promise<ReviewRow> {
  const { review } = (await deps.rpc('get_note_review', keys)) as { review: ReviewRow | null }
  if (!review || review.id !== id || review.status !== 'open') throw new LiveError('review', 'These suggestions changed. Look at them again.')
  return review
}

/** Moves an open review to the note's newest version. Whoever asks: places are all that changes. */
async function rebase(deps: LiveDeps, keys: Keys, id: string): Promise<{ review: unknown }> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await pause(attempt)
    // For an editor this makes a version of what is typed so far, so new suggestions can stand on it.
    await deps.rpc('save_live_note', keys)
    const review = await openReview(deps, keys, id)
    const file = await deps.file(keys.project_id, keys.file_id)
    if (!file) throw new LiveError('access', 'This note is unavailable.', 403)
    try {
      const answer = (await deps.serviceRpc('rebase_note_review', {
        project_id: keys.project_id,
        review_id: id,
        user_id: deps.userId,
        expected_version: review.version,
        base_version: file.version,
        ...placeSuggestions(review.payload.base, review.payload.suggestions, review.displaced, file.content),
      })) as { status: 'applied' | 'retry'; review: unknown }
      if (answer.status === 'applied') return { review: answer.review }
    } catch (error) {
      // Someone changed a suggestion meanwhile. When the review is closed, reading it again says so.
      if ((error as { details?: string | null } | null)?.details !== 'live_review') throw error
    }
  }
  throw new LiveError('busy', 'This note is changing quickly. Try again.')
}

export async function liveDecision(raw: unknown, deps: DecisionDeps): Promise<unknown> {
  const parsed = LiveDecision.safeParse(raw)
  if (!parsed.success) throw new LiveError('invalid', 'The live note request is malformed.', 400)
  const input = parsed.data,
    keys = { project_id: input.project_id, file_id: input.file_id }
  await deps.rpc('count_live_request', { weight: 1 })
  if (deps.agentClientId) throw new LiveError('access', 'Only a person can decide this.', 403)
  if (input.action === 'rebase_review') return await rebase(deps, keys, input.review_id)
  // Answered first, also while live editing is off or after the note was started again.
  const hash = await requestHash(input)
  const answered = async (): Promise<object | null> => {
    const receipt = (await deps.rpc('read_live_note_receipt', { ...keys, mutation_id: input.mutation_id, request_hash: hash })) as Applied | null
    return receipt && input.action === 'accept' ? { ...receipt, ...((await deps.rpc('get_note_review', keys)) as object) } : receipt
  }
  const earlier = await answered()
  if (earlier) return earlier
  try {
    const applied = await decide(deps, keys, input.mutation_id, hash, input.action === 'accept' ? accepting(deps, keys, input) : await bringingBack(deps, keys, input))
    if (!applied) return { status: 'same' }
    return applied.version === undefined ? await answered() : applied
  } catch (error) {
    // The same request, sent twice, can have arrived meanwhile and be the reason for this.
    const late = await answered()
    if (late) return late
    throw error
  }
}

type Decision<Action> = Extract<z.infer<typeof LiveDecision>, { action: Action }>
function accepting(deps: LiveDeps, keys: Keys, input: Decision<'accept'>) {
  const ids = new Set(input.suggestion_ids)
  return async (text: string, canEdit: boolean): Promise<Work> => {
    if (!canEdit) throw cannotChange()
    const review = await openReview(deps, keys, input.review_id)
    if (review.version !== input.review_version) throw new LiveError('review', 'These suggestions changed. Look at them again.')
    const placed = placeSuggestions(review.payload.base, review.payload.suggestions, review.displaced, text)
    if (placed.suggestions.filter((item) => ids.has(item.id)).length !== ids.size)
      throw new LiveError('passage', 'The text of this suggestion changed. Look at it again before accepting it.')
    const { changes, rest } = acceptSuggestions(text, placed, ids)
    return {
      changes,
      label: ids.size === 1 ? 'Accepted a suggestion' : `Accepted ${ids.size} suggestions`,
      name: 'accept_live_suggestions',
      more: { review_id: review.id, expected_version: review.version, suggestion_ids: [...ids], ...rest },
    }
  }
}
/** A restore replaces whole words at a line's end including their separating
 * space. A writer can concurrently append " more" there. Either run can come
 * first in the shared document, so both need their own leading space. */
export function restoreChanges(before: string, after: string): TextChange[] {
  const changes = textChanges(before, after)
  return changes.map((change, index) => {
    const { from, to, insert } = change
    if (to <= from || from <= (changes[index - 1]?.to ?? 0) || before[from - 1] !== ' ' ||
      !/^\S/.test(insert) || !/\S/.test(before[from]) || (to < before.length && !/[\r\n]/.test(before[to]))) return change
    return { from: from - 1, to, insert: ' ' + insert }
  })
}

async function bringingBack(deps: DecisionDeps, keys: Keys, input: Decision<'restore' | 'revert'>) {
  const look = async () => {
    const old = await deps.version(keys.project_id, keys.file_id, input.version)
    if (!old || old.content === null) throw new LiveError('invalid', 'This version has no text to bring back.', 400)
    return { version: old.version, content: old.content }
  }
  if (input.action === 'restore') {
    // What was typed since goes into the newest version first, so one that still takes newer text is recognised here.
    await deps.rpc('save_live_note', keys)
    return async (text: string): Promise<Work | null> => {
      // Every time: it can also have taken newer text just now.
      const { version, content } = await look()
      if (version !== input.version) throw new LiveError('changed', 'This version has newer text now. Look at it again before restoring it.')
      return text === content
        ? null
        : { changes: restoreChanges(text, content), label: `Restored version ${version}`, more: { origin: 'restore', origin_version: version } }
    }
  }
  const { version, content } = await look()
  // Refuses a version that no agent saved.
  const { previous } = (await deps.rpc('get_agent_change', { ...keys, version, previous_only: true })) as {
    previous: { version: number; content: string | null } | null
  }
  if (!previous || previous.content === null) throw new LiveError('invalid', 'This change made the note. Delete the note to undo it.', 400)
  const before = previous.content
  return async (text: string): Promise<Work | null> => {
    // The agent's change backwards, in the text as it is now.
    const undone = mergeText(content, before, text)
    if (undone.clashes.length)
      throw new LiveError('passage', 'Someone changed the same text since. Change it back by hand, or restore an earlier version.')
    return undone.text === text
      ? null
      : { changes: undone.changes, label: `Undid version ${version}`, more: { origin: 'revert', origin_version: version } }
  }
}
