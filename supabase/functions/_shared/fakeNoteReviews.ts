// A stand-in for note_reviews.sql in memory: one project's reviews, the same
// rules in the same order, for ordinary notes and live ones. What the real SQL
// does is tested in supabase/tests/database/note_reviews.test.sql and
// live_reviews.test.sql. The browser tests use it too (tests/browser/fake-note-reviews.ts).
import type { Displaced, Suggestion } from '../../../shared/suggestion-placement.ts'
import type { FakeLiveNotes } from './fakeLiveNotes.ts'

type Annotation = {
  id: string
  kind: string
  anchor?: { projection: 'base' | 'proposed' | 'docx-original' | 'docx-accepted' | 'docx-review'; from: number; to: number; quote?: string }
}
export type ReviewPayload = {
  base: string
  suggestions: Suggestion[]
  provenance?: { label: string; sourceSha256?: string; base?: string; proposed?: string; annotations: Annotation[] }
}
/** A row of note_reviews. */
export type FakeReview = {
  id: string
  project_id: string
  file_id: string
  path: string
  base_version: number
  version: number
  status: 'open' | 'closed'
  payload: ReviewPayload
  suggestion_authors: Record<string, string | null>
  original_bundle: ReviewPayload
  created_by: string
  updated_by: string
  created_at: string
  updated_at: string
  closed_at: string | null
  displaced: Displaced[]
}
type Item = Suggestion | Displaced
export type FakeReviewDecision = {
  reviewId: string
  decision: 'accept' | 'reject'
  suggestionId: string | null
  actor: string
  selected: Item[]
  before: ReviewPayload
  after: ReviewPayload
}
/** What reviews need of the project they are in. */
export interface ReviewProject {
  readonly id: string
  archived(): boolean
  role(user: string): string | null
  /** A file that exists now. */
  file(id: string): { id: string; path: string; version: number; content: string; kind: string } | null
  /** The note's live editing, with a room or without. */
  room(fileId: string): FakeLiveNotes | null
  /** The project has a new revision. `only`: with nothing new in it but suggestions. */
  revise(only?: 'suggestions'): void
  /** save_files with this one text. False when it is a conflict. */
  put(user: string, mutation: string, path: string, base: number, content: string): boolean
}

export const refuse = (code: string, message: string, details: string | null = null) => Object.assign(new Error(message), { code, details })
const invalid = (message: string) => refuse('22023', message)
const conflict = (message: string) => refuse('40001', message)
const closed = () => refuse('PT409', 'These suggestions changed. Look at them again.', 'live_review')
/** What the app may call, and what only the live-notes function may. */
const FUNCTIONS = ['get_note_review', 'save_note_review', 'decide_note_review', 'finish_note_review']
export const SERVICE_REVIEWS = ['rebase_note_review', 'accept_live_suggestions']

const bytes = (text: string) => new TextEncoder().encode(text).length
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, one]) => one !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, one]) => [key, sorted(one)]),
        )
      : value
/** Two values are the same jsonb. */
const print = (value: unknown) => JSON.stringify(sorted(value)) ?? 'null'
const same = (a: unknown, b: unknown) => print(a) === print(b)

function keys(value: unknown, required: string[], optional: string[]) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid('A review object is malformed')
  for (const key of required) if (!(key in value)) throw invalid(`A review object is missing ${key}`)
  for (const key of Object.keys(value)) if (![...required, ...optional].includes(key)) throw invalid(`Unknown review field: ${key.slice(0, 100)}`)
}
function string(value: unknown, maximum: number, nonempty = false) {
  if (typeof value !== 'string' || value.length > maximum || (nonempty && value === '')) throw invalid('A review string is malformed or too long')
}
function whole(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 4_194_304) throw invalid('A review offset is malformed')
  return value
}
function boundaries(source: string, offsets: number[]) {
  for (const at of offsets) {
    if (at > source.length) throw invalid('A review range is outside its source')
    if (/[\uD800-\uDBFF]/.test(source[at - 1] ?? '') && /[\uDC00-\uDFFF]/.test(source[at] ?? ''))
      throw invalid('A review range splits a Unicode character or is out of order')
  }
}
/** private.note_review_apply. */
function apply(source: string, suggestions: Suggestion[]): string {
  if (bytes(source) > 2_097_152 || !Array.isArray(suggestions) || suggestions.length > 256) throw invalid('Review source or suggestion count is too large')
  const ids = new Set<string>()
  let last = -1
  for (const item of suggestions) {
    keys(item, ['id', 'from', 'to', 'expected', 'insert'], ['sourceIds', 'edited'])
    string(item.id, 256, true)
    if (ids.has(item.id)) throw invalid('Review suggestion IDs must be unique')
    ids.add(item.id)
    if (whole(item.from) <= last || whole(item.to) < item.from) throw invalid('Review suggestions must be ordered and separate')
    last = item.to
    string(item.expected, 2_097_152)
    string(item.insert, 2_097_152)
    if (item.expected === item.insert) throw invalid('A review suggestion must change text')
    if ('edited' in item && item.edited !== true) throw invalid('Invalid review edited flag')
  }
  boundaries(source, suggestions.flatMap(({ from, to }) => [from, to]))
  let text = '',
    at = 0
  for (const item of suggestions) {
    if (source.slice(item.from, item.to) !== item.expected) throw invalid('A review suggestion does not match its original text')
    text += source.slice(at, item.from) + item.insert
    at = item.to
  }
  text += source.slice(at)
  if (bytes(text) > 2_097_152) throw invalid('Proposed review source is larger than 2 MiB')
  return text
}
/** private.note_review_payload_source: the whole contract, with what an import kept. */
function check(payload: ReviewPayload) {
  if (bytes(JSON.stringify(payload)) > 4_194_304) throw invalid('A review is larger than 4 MiB')
  keys(payload, ['base', 'suggestions'], ['provenance'])
  if (typeof payload.base !== 'string') throw invalid('A review needs its exact original source')
  const { provenance } = payload,
    ids = new Set<string>()
  if (provenance !== undefined) {
    keys(provenance, ['label', 'annotations'], ['sourceSha256', 'base', 'proposed'])
    string(provenance.label, 1024, true)
    if ('sourceSha256' in provenance && !/^[a-f0-9]{64}$/i.test(String(provenance.sourceSha256))) throw invalid('Invalid imported source checksum')
    for (const field of ['base', 'proposed'] as const)
      if (field in provenance && (typeof provenance[field] !== 'string' || bytes(provenance[field]) > 2_097_152)) throw invalid('Invalid imported source snapshot')
    if (!Array.isArray(provenance.annotations) || provenance.annotations.length > 2048) throw invalid('Invalid imported annotation count')
    for (const annotation of provenance.annotations) {
      keys(annotation, ['id', 'kind'], ['sourceId', 'author', 'date', 'text', 'locator', 'rawXml', 'anchor'])
      string(annotation.id, 256, true)
      if (ids.has(annotation.id)) throw invalid('Imported annotation IDs must be unique')
      ids.add(annotation.id)
      const { anchor } = annotation
      if (!anchor) continue
      if (!['base', 'proposed', 'docx-original', 'docx-accepted', 'docx-review'].includes(anchor.projection) || whole(anchor.to) < whole(anchor.from))
        throw invalid('Invalid imported annotation anchor')
      if (anchor.projection !== 'base' && anchor.projection !== 'proposed') continue
      const snapshot = provenance[anchor.projection]
      if (snapshot === undefined) throw invalid('An imported annotation needs its source snapshot')
      boundaries(snapshot, [anchor.from, anchor.to])
      if (anchor.quote !== undefined && snapshot.slice(anchor.from, anchor.to) !== anchor.quote)
        throw invalid('An imported annotation does not match its source snapshot')
    }
  }
  if (Array.isArray(payload.suggestions))
    for (const { sourceIds } of payload.suggestions) {
      if (sourceIds === undefined) continue
      if (!Array.isArray(sourceIds) || sourceIds.length > 2048) throw invalid('Invalid imported source references')
      if (sourceIds.some((id, at) => !ids.has(id) || sourceIds.indexOf(id) !== at)) throw invalid('Unknown or repeated imported source reference')
    }
  apply(payload.base, payload.suggestions)
}
/** private.suggestion_words: what moving suggestions must never change. */
function words(suggestions: Suggestion[], displaced: Displaced[], except: string[] = []) {
  if (!Array.isArray(suggestions) || !Array.isArray(displaced) || displaced.length > 256) throw invalid('Invalid or too many suggestions')
  for (const item of displaced) {
    keys(item, ['id', 'expected', 'insert', 'before', 'after'], ['sourceIds', 'edited'])
    string(item.before, 32)
    string(item.after, 32)
  }
  return print(
    [
      ...suggestions.map(({ from: _from, to: _to, ...rest }) => rest),
      ...displaced.map(({ before: _before, after: _after, ...rest }) => rest),
    ]
      .filter(({ id }) => !except.includes(id))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  )
}

export class FakeNoteReviews {
  readonly records = new Map<string, FakeReview>()
  /** Oldest first. */
  readonly decisions: FakeReviewDecision[] = []
  /** Each time a review was stored: which suggestions it had, and when. */
  readonly saves: { reviewId: string; ids: string[]; at: string }[] = []
  private readonly receipts = new Map<string, { actor: string; request: string; result: unknown }>()
  private ticks = 0
  constructor(private readonly project: ReviewProject) {}
  static handles(name: string) {
    return FUNCTIONS.includes(name)
  }
  private at() {
    return new Date(Date.UTC(2026, 10, 17, 10, 0, ++this.ticks)).toISOString()
  }

  call(user: string, name: string, a: any): unknown {
    if (name === 'get_note_review') return this.get(user, a)
    if (name === 'save_note_review') return this.save(user, a)
    if (name === 'decide_note_review') return this.decide(user, a)
    if (name === 'finish_note_review') return this.finish(user, a)
    if (name === 'rebase_note_review') return this.rebase(user, a)
    if (name === 'accept_live_suggestions') return this.accept(user, a)
    throw new Error(`No fake for ${name}`)
  }
  private live(fileId: string) {
    return this.project.room(fileId)?.open === true
  }
  private lock(user: string, comment: boolean) {
    const role = this.project.role(user)
    if (!role) throw refuse('42501', 'Project unavailable')
    if (role === 'viewer' && comment) throw refuse('42501', 'Commenting needs commenter access')
    if (!comment && role !== 'owner' && role !== 'editor') throw refuse('42501', 'Changing this project needs editor access')
    return role
  }
  /** One request with its own id, answered once. */
  private once<T>(user: string, mutation: string, request: unknown, work: () => T): T {
    const receipt = this.receipts.get(mutation)
    if (receipt) {
      if (receipt.actor !== user || receipt.request !== print(request)) throw invalid('This mutation id was already used for a different review operation')
      return structuredClone(receipt.result) as T
    }
    if (this.project.archived()) throw refuse('55000', 'Project is archived')
    const result = work()
    this.receipts.set(mutation, { actor: user, request: print(request), result: structuredClone(result) })
    return result
  }
  private store(review: FakeReview, user: string | null, change: Partial<FakeReview>): FakeReview {
    const next = { ...review, ...structuredClone(change), version: review.version + 1, updated_at: this.at(), ...(user ? { updated_by: user } : {}) }
    this.records.set(next.id, next)
    return next
  }
  private pending(id: string, expected: number, todo: string): FakeReview {
    const review = this.records.get(id)
    if (!review) throw refuse('42501', 'Review unavailable')
    if (review.status !== 'open') throw refuse('55000', 'This review is closed')
    if (review.version !== expected) throw conflict(`This shared review changed. Reload it before ${todo}.`)
    return review
  }

  private get(user: string, a: any) {
    if (!this.project.role(user)) throw refuse('42501', 'Project unavailable')
    const [review = null] = [...this.records.values()]
      .filter(({ file_id }) => file_id === a.file_id)
      .sort((x, y) => Number(y.status === 'open') - Number(x.status === 'open') || (x.created_at < y.created_at ? 1 : -1))
    const asked = (a.suggestion_ids ?? null) as string[] | null
    if (!asked) return { review }
    if (asked.length > 512) throw invalid('Ask about at most 512 suggestions')
    const decided = this.decisions
      .filter(({ reviewId }) => this.records.get(reviewId)!.file_id === a.file_id)
      .flatMap(({ decision, selected }) => selected.filter(({ id }) => asked.includes(id)).map(({ id, expected, insert }) => ({ id, action: decision, expected, insert })))
    return { review, decided }
  }

  private save(user: string, a: any) {
    if (!a.file_id || !a.review_id || !a.mutation_id || (a.base_version ?? null) === null) throw invalid('Review identifiers and saved version are required')
    const role = this.lock(user, true),
      payload = a.payload as ReviewPayload,
      expected = (a.expected_version ?? null) as number | null
    return this.once(user, a.mutation_id, ['save', a.file_id, a.review_id, expected, a.base_version, payload], () => {
      check(payload)
      const file = this.project.file(a.file_id),
        live = file !== null && this.live(file.id),
        follows = live && expected !== null
      if (!file || file.kind !== 'text' || !/\.mdx?$/i.test(file.path) || (!follows && (file.version !== a.base_version || file.content !== payload.base)))
        throw conflict('The saved note changed or disappeared. Keep the review for recovery.')
      const review = this.records.get(a.review_id)
      if (review && review.file_id !== file.id) throw refuse('42501', 'Review unavailable')
      const ids = payload.suggestions.map(({ id }) => id)
      if (
        live &&
        this.decisions.some(
          ({ decision, reviewId, selected }) =>
            this.records.get(reviewId)!.file_id === file.id && (decision === 'accept' || reviewId === a.review_id) && selected.some(({ id }) => ids.includes(id)),
        )
      )
        throw conflict('A suggestion in this review was already decided. Reload it before saving.')
      let next: FakeReview
      if (expected === null) {
        if (review || [...this.records.values()].some(({ file_id, status }) => file_id === file.id && status === 'open'))
          throw conflict('A shared review already exists. Reload it before saving.')
        const at = this.at()
        next = {
          id: a.review_id,
          project_id: this.project.id,
          file_id: file.id,
          path: file.path,
          base_version: file.version,
          version: 1,
          status: 'open',
          payload: structuredClone(payload),
          suggestion_authors: {},
          original_bundle: structuredClone(payload),
          created_by: user,
          updated_by: user,
          created_at: at,
          updated_at: at,
          closed_at: null,
          displaced: [],
        }
        this.records.set(next.id, next)
      } else {
        if (!review) throw refuse('42501', 'Review unavailable')
        if (review.status !== 'open') throw refuse('55000', 'This review is closed')
        if (
          review.version !== expected ||
          review.base_version !== a.base_version ||
          (!follows && review.path !== file.path) ||
          review.payload.base !== payload.base ||
          review.displaced.some(({ id }) => ids.includes(id))
        )
          throw conflict('This shared review changed. Reload it before saving.')
        if (ids.length + review.displaced.length > 256) throw invalid('A review holds at most 256 suggestions')
        if (!same(payload.provenance, review.payload.provenance)) throw invalid('Original review provenance cannot change')
        const author = (id: string) => (id in review.suggestion_authors ? review.suggestion_authors[id]! : review.created_by),
          before = review.payload.suggestions
        if (role === 'commenter' && before.some((item) => author(item.id) !== user && !payload.suggestions.some((other) => same(item, other))))
          throw refuse('42501', 'Only an editor can change another person’s suggestion')
        const suggestion_authors = Object.fromEntries([
          ...ids.map((id) => [id, before.some((item) => item.id === id) ? author(id) : user]),
          ...review.displaced.map(({ id }) => [id, author(id)]),
        ])
        next = this.store(review, user, { payload, suggestion_authors })
      }
      this.project.revise('suggestions')
      this.saves.push({ reviewId: next.id, ids, at: next.updated_at })
      return { review: next }
    })
  }

  private decide(user: string, a: any) {
    const only = (a.suggestion_id ?? null) as string | null
    if (!a.review_id || !a.mutation_id || (a.expected_version ?? null) === null || !['accept', 'reject'].includes(a.decision)) throw invalid('Invalid review decision')
    const found = this.records.get(a.review_id),
      // Declining never changes the note, so in a live one a commenter may take back a suggestion of their own.
      own = a.decision === 'reject' && this.project.role(user) === 'commenter' && found !== undefined && this.live(found.file_id),
      role = this.lock(user, own)
    return this.once(user, a.mutation_id, ['decide', a.review_id, a.expected_version, a.decision, only], () => {
      const review = this.pending(a.review_id, a.expected_version, 'deciding')
      if (role === 'commenter' && (only === null || (review.suggestion_authors[only] ?? review.created_by) !== user))
        throw refuse('42501', 'Only an editor can decide about another person’s suggestion')
      const selected: Item[] = [...review.payload.suggestions, ...(a.decision === 'reject' ? review.displaced : [])].filter(({ id }) => only === null || id === only)
      if (!selected.length) throw invalid('This suggestion is no longer pending')
      const chosen = new Set(selected.map(({ id }) => id)),
        accepted = a.decision === 'accept' ? (selected as Suggestion[]) : []
      const shift = (item: Suggestion) =>
        accepted.filter(({ to }) => to <= item.from).reduce((sum, { from, to, insert }) => sum + insert.length - (to - from), 0)
      const payload: ReviewPayload = {
        ...review.payload,
        base: apply(review.payload.base, accepted),
        suggestions: review.payload.suggestions
          .filter(({ id }) => !chosen.has(id))
          .map((item) => ({ ...item, from: item.from + shift(item), to: item.to + shift(item) })),
      }
      let saved: { id: string; path: string; version: number; content: string } | null = null
      if (a.decision === 'accept') {
        const file = this.project.file(review.file_id)
        if (!file || file.kind !== 'text' || file.path !== review.path || file.version !== review.base_version || file.content !== review.payload.base)
          throw conflict('The saved note changed or moved. Keep the review for recovery.')
        check(payload)
        // Text typed live would become a version first, and the refusal undoes that again.
        if (this.project.room(file.id)?.unsaved || !this.project.put(user, a.mutation_id, file.path, file.version, payload.base))
          throw conflict('The saved note changed before acceptance')
        const { id, path, version, content } = this.project.file(file.id)!
        saved = { id, path, version, content }
        const row = this.project.room(id)?.versions.at(-1)
        if (row) row.origin = 'review'
      } else {
        check(payload)
        this.project.revise()
      }
      const next = this.store(review, user, {
        payload,
        displaced: review.displaced.filter(({ id }) => !chosen.has(id)),
        ...(saved ? { base_version: saved.version } : {}),
      })
      this.decided(review, a.decision, only, user, selected, payload)
      return { review: next, file: saved }
    })
  }
  private decided(review: FakeReview, decision: 'accept' | 'reject', suggestionId: string | null, actor: string, selected: Item[], after: ReviewPayload) {
    this.decisions.push(structuredClone({ reviewId: review.id, decision, suggestionId, actor, selected, before: review.payload, after }))
  }

  private finish(user: string, a: any) {
    if (!a.review_id || !a.mutation_id || (a.expected_version ?? null) === null) throw invalid('Review identifiers and version are required')
    this.lock(user, false)
    return this.once(user, a.mutation_id, ['finish', a.review_id, a.expected_version], () => {
      const review = this.pending(a.review_id, a.expected_version, 'finishing')
      const { displaced, payload } = review
      if (payload.suggestions.length || (displaced.length && this.live(review.file_id))) throw invalid('Accept or reject the remaining suggestions first')
      // An app from before cannot show the ones without a place.
      if (displaced.length)
        this.decisions.push({ reviewId: review.id, decision: 'reject', suggestionId: null, actor: user, selected: displaced, before: payload, after: payload })
      this.project.revise()
      return { review: this.store(review, user, { displaced: [], status: 'closed', closed_at: this.at() }) }
    })
  }

  private rebase(user: string, a: any) {
    const review = this.records.get(a.review_id),
      room = review && this.project.room(review.file_id)
    if (!review || !room) throw refuse('42501', 'Review unavailable')
    room.lock(user, true)
    if (this.project.role(user) === 'viewer') throw refuse('42501', 'Suggesting needs commenter access')
    const file = this.project.file(review.file_id)
    if (!file || !/\.mdx?$/i.test(file.path) || /\.excalidraw\.md$/i.test(file.path)) throw refuse('42501', 'Review unavailable')
    if (review.status !== 'open') throw closed()
    if (review.base_version === file.version && review.path === file.path) return { status: 'applied', review }
    if (review.version !== a.expected_version) throw closed()
    if (file.version !== a.base_version) return { status: 'retry' }
    if (words(a.suggestions, a.displaced) !== words(review.payload.suggestions, review.displaced)) throw invalid('Moving suggestions cannot change them')
    const payload = { ...review.payload, base: file.content, suggestions: a.suggestions }
    check(payload)
    return { status: 'applied', review: this.store(review, null, { payload, displaced: a.displaced, base_version: file.version, path: file.path }) }
  }

  private accept(user: string, a: any) {
    if ((a.agent_client_id ?? null) !== null) throw refuse('42501', 'Only a person can accept suggestions')
    const review = this.records.get(a.review_id),
      room = review && this.project.room(review.file_id)
    if (!room) {
      this.lock(user, false)
      throw refuse('42501', 'Review unavailable')
    }
    room.lock(user, false)
    if (review.file_id !== a.file_id) throw refuse('42501', 'Review unavailable')
    const reused = () => invalid('This mutation id was already used for a different change')
    if (room.receipts.has(a.mutation_id)) {
      const answer = room.append(user, a),
        receipt = this.receipts.get(a.mutation_id)
      if (!receipt || receipt.request !== a.request_hash) throw reused()
      return { ...answer, version: receipt.result, review }
    }
    if (this.receipts.has(a.mutation_id)) throw reused()
    if (review.status !== 'open' || review.version !== a.expected_version) throw closed()
    const ids: string[] = a.suggestion_ids,
      selected = [...review.payload.suggestions, ...review.displaced].filter(({ id }) => ids.includes(id))
    if (!selected.length || selected.length !== ids.length) throw invalid('This suggestion is no longer pending')
    if (words(a.suggestions, a.displaced) !== words(review.payload.suggestions, review.displaced, ids)) throw invalid('Accepting suggestions cannot change the others')
    const payload = { ...review.payload, base: a.source, suggestions: a.suggestions }
    check(payload)
    const answer = room.append(user, { ...a, origin: 'review' })
    if (answer.status !== 'applied') return answer
    const next = this.store(review, user, { payload, displaced: a.displaced, base_version: answer.version!, path: this.project.file(review.file_id)!.path })
    this.decided(review, 'accept', ids.length === 1 ? ids[0]! : null, user, selected, payload)
    this.receipts.set(a.mutation_id, { actor: user, request: a.request_hash, result: answer.version })
    return { ...answer, review: next }
  }
}
