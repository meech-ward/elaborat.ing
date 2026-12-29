// A stand-in for live_notes.sql and save_files.sql in memory: one note, the same
// rules in the same order, one call at a time. The tests of the live-notes
// function, the agent tools and the app's live session share it. What the real
// SQL does is tested in supabase/tests/database/live_notes.test.sql and
// live_history.test.sql. The room belongs to a file of its own here, or to one
// in the app's in-memory project server (tests/browser/fake-live-notes.ts). The
// note's suggestions are in fakeNoteReviews.ts.
import type { EarlierRoom, LiveOperation, LiveRead, LiveWriter } from '../../../shared/live-note.ts'
import { FakeNoteReviews, refuse, SERVICE_REVIEWS, type ReviewProject } from './fakeNoteReviews.ts'
import type { DecisionDeps } from './liveReviews.ts'
type Writer = { user: string | null; agent: string | null }
type Room = {
  session: string
  seed: number
  sequence: number
  snapshotSequence: number
  snapshot: string
  source: string
  savedVersion: number
  savedSequence: number
  lastActor: string | null
  lastAgent: string | null
  clients: Map<number, Writer>
  /** The version of nothing but typing that newer typing may still go into, and the characters taken out since it began. */
  stretch: number | null
  stretchRemoved: number
}
type Receipt = LiveOperation & { session: string; hash: string; agent: string | null; at: number }
/** A row of file_versions. Times are in milliseconds. */
export type Version = {
  version: number
  path: string
  content: string | null
  author: string | null
  agent: string | null
  mutation: string
  created: number
  origin: 'save' | 'automatic' | 'restore' | 'revert' | 'review'
  originVersion: number | null
  started: number | null
  first: number | null
  coauthors: string[]
}
export type Saved = Pick<Version, 'content' | 'author' | 'agent' | 'mutation' | 'created'> & Partial<Version>
/** The next version of a file, or its newest one with this in it when that `grows`. */
export function addVersion<Row extends Version>(versions: Row[], version: number, path: string, saved: Saved & Omit<Row, keyof Version>, grows = false) {
  const plain = { origin: 'save', originVersion: null, started: null, first: null, coauthors: [] } as const
  if (!grows) return void versions.push({ ...plain, path, ...saved, coauthors: saved.coauthors ?? [], version } as unknown as Row)
  const newest = versions.pop()!
  versions.push({ ...newest, ...saved, version, first: newest.first ?? newest.version, started: newest.started })
}
/** The saved file. `write` makes its next version, as save_files and save_live_text do. */
export interface FakeFile {
  readonly id: string
  readonly projectId: string
  readonly path: string
  readonly content: string | null
  readonly version: number
  /** Oldest first. */
  readonly versions: Version[]
  write(saved: Saved, grows?: boolean): void
}
/** One file with its whole history. */
class OwnFile implements FakeFile {
  readonly id = crypto.randomUUID()
  readonly projectId = crypto.randomUUID()
  path = 'note.md'
  version = 1
  readonly versions: Version[] = []
  constructor(public content: string | null) {
    addVersion(this.versions, 1, this.path, { content, author: 'ada', agent: null, mutation: crypto.randomUUID(), created: 0 })
  }
  write(saved: Saved, grows = false) {
    this.version++
    this.content = saved.content
    this.path = saved.path ?? this.path
    addVersion(this.versions, this.version, this.path, saved, grows)
  }
}
const LIMIT = 67_108_864
const MINUTE = 60_000
const size = (text: string) => new TextEncoder().encode(text).length
const day = (time: number) => Math.floor(time / (24 * 60 * MINUTE))
export class FakeLiveNotes {
  enabled = true
  archived = false
  roles = new Map<string, string>()
  /** The project's size, counted as the SQL counts it. */
  bytes: number
  room: Room | null = null
  receipts = new Map<string, Receipt>()
  /** A room of the first build of live editing, whose text nobody has read from its document, and the file version it was last saved as. */
  earlier: { room: EarlierRoom; version: number } | null = null
  /** The time as the database has it. Tests move it. */
  now: () => number = Date.now
  /** The suggestions of the note's project. */
  reviews: FakeNoteReviews
  counted = 0
  calls: string[] = []
  /** Runs before each call, to interleave other work. */
  between: () => Promise<void> = async () => {}
  /** What everyone with the note open is told. */
  signal: (payload: Record<string, unknown>) => void = () => {}
  /** The project has a new revision. `quiet`: nothing but typing is new, or nothing but suggestions. */
  revised: (quiet: boolean | 'suggestions') => void = () => {}
  /** An agent changed the note, so people who have it open see it there. */
  agentActive: (user: string, agent: string) => void = () => {}
  /** Names as the people in a project see them. The database looks an agent's name up by its client id. */
  personName = (user: string) => user
  agentName = (client: string) => client
  readonly file: FakeFile
  constructor(file: string | FakeFile) {
    this.file = typeof file === 'string' ? new OwnFile(file) : file
    this.bytes = size(this.file.content ?? '')
    this.reviews = new FakeNoteReviews(this.project())
  }
  /** The project of a note with a file of its own. */
  private project(): ReviewProject {
    const file = () => ({ id: this.fileId, path: this.path, version: this.version, content: this.content!, kind: 'text' })
    return {
      id: this.projectId,
      archived: () => this.archived,
      role: (user) => this.roles.get(user) ?? null,
      file: (id) => (id === this.fileId && this.content !== null ? file() : null),
      room: (id) => (id === this.fileId ? this : null),
      revise: (only) => this.revised(only ?? false),
      put: (user, mutation, path, base, content) => this.saveFile(user, null, { op: 'put', path, base, content, mutation }).status === 'saved',
    }
  }
  get projectId() {
    return this.file.projectId
  }
  get fileId() {
    return this.file.id
  }
  get content() {
    return this.file.content
  }
  get path() {
    return this.file.path
  }
  get version() {
    return this.file.version
  }
  get versions() {
    return this.file.versions
  }
  get open() {
    return this.enabled && this.room !== null
  }
  /** Typed text that is not a version yet. */
  get unsaved() {
    return this.room !== null && this.room.sequence > this.room.savedSequence && this.room.source !== this.content
  }
  /** private.save_live_text for this note. */
  saveLive(origin: Version['origin'] = 'automatic', originVersion: number | null = null) {
    const room = this.room,
      now = this.now()
    if (!room || room.sequence === room.savedSequence) return
    if (this.version > room.savedVersion) throw new Error('behind and unsaved at once')
    if (room.source !== this.content) {
      const typed = (origin === 'automatic' || origin === 'save') && room.lastAgent === null,
        newest = this.versions.at(-1)!,
        continues = typed && room.stretch === this.version && room.stretchRemoved < 100 && this.continues(newest)
      const changes = [...this.receipts.values()]
        .filter((r) => r.session === room.session && r.sequence > room.savedSequence)
        .sort((a, b) => b.sequence - a.sequence)
      const people = [...changes.map((change) => change.actor_id), ...(continues ? [newest.author, ...newest.coauthors] : [])]
      this.file.write(
        {
          content: room.source,
          author: room.lastActor,
          agent: room.lastAgent,
          mutation: changes[0]!.mutation_id,
          created: now,
          origin: origin === 'automatic' && !typed ? 'save' : origin,
          originVersion,
          started: typed ? Math.min(now, ...changes.map(({ at }) => at)) : null,
          coauthors: [...new Set(people)].filter((user): user is string => user !== null && user !== room.lastActor),
        },
        continues,
      )
      this.revised(typed)
      room.savedVersion = this.version
      room.stretch = typed && origin === 'automatic' ? this.version : null
      if (!continues) room.stretchRemoved = 0
    }
    room.savedSequence = room.sequence
  }
  private continues({ started, created }: Version) {
    const now = this.now()
    return started !== null && started > now - 10 * MINUTE && created > now - 5 * MINUTE && day(started) === day(now)
  }
  /** The version that `version` means now: that one, or the one that took newer typing since. */
  covering(version: number) {
    return this.versions.find((row) => row.version >= version && (row.first ?? row.version) <= version) ?? null
  }
  /** private.link_version: from here on that version stays as it is. */
  link(version: number) {
    const found = this.covering(version)
    if (!found) throw refuse('22023', 'No such version of this file')
    if (this.room?.stretch === found.version) this.room.stretch = null
    return found.version
  }
  /** A name changed and nothing else: nothing for the room to take in. */
  moved(from: number) {
    if (this.room?.savedVersion === from) this.room.savedVersion = this.version
  }
  /** The file was deleted, or became an image. */
  end() {
    this.room = null
  }
  /** save_files for one change, for a room with a file of its own. */
  saveFile(
    user: string,
    agent: string | null,
    change: { op: 'put' | 'move' | 'delete'; path: string; base: number; content?: string; to?: string; mutation?: string },
  ) {
    if (!['owner', 'editor'].includes(this.roles.get(user) ?? '')) throw refuse('42501', 'Project unavailable')
    if (this.archived) throw refuse('55000', 'Project is archived')
    if (change.path === this.path && (change.op !== 'move' || change.content !== undefined)) this.saveLive()
    if (change.path !== this.path || this.content === null)
      return { status: 'conflict' as const, conflicts: [{ path: change.path, base_version: change.base, current: null }] }
    if (change.base !== this.version) {
      // The agent has now read this version, so it stays as it is.
      if (agent && this.room) this.room.stretch = null
      const current = { id: this.fileId, version: this.version, content: this.content, ...(this.open ? { live: true } : {}) }
      return { status: 'conflict' as const, conflicts: [{ path: change.path, base_version: change.base, current }] }
    }
    const next = change.op === 'delete' ? null : (change.content ?? this.content)
    this.bytes += size(next ?? '') - size(this.content)
    this.file.write({ content: next, author: user, agent, mutation: change.mutation ?? crypto.randomUUID(), created: this.now(), path: change.to ?? this.path })
    this.revised(false)
    if (change.op === 'move' && change.content === undefined) this.moved(change.base)
    if (next === null) this.end()
    this.signal({ version: this.version })
    return { status: 'saved' as const, changes: [{ op: change.op, path: change.path, version: this.version }] }
  }
  archive() {
    this.saveLive()
    this.archived = true
  }
  fold() {
    if (this.room && this.room.sequence === this.room.savedSequence) this.room = null
  }
  /** private.lock_project_for_live. */
  lock(user: string, anyMember: boolean) {
    const role = this.roles.get(user)
    if (!role || (!anyMember && !['owner', 'editor'].includes(role))) throw refuse('42501', 'Changing this project needs editor access')
    if (this.archived) throw refuse('55000', 'Project is archived')
    if (!this.enabled) throw refuse('PT409', 'Live editing is off for this project', 'live_off')
  }
  private who({ user, agent }: Writer): Omit<LiveWriter, 'client_ids'> {
    return {
      actor_id: user,
      actor_name: user === null ? 'Former member' : this.personName(user),
      via_agent: agent !== null,
      agent_name: agent === null ? null : this.agentName(agent),
    }
  }
  private writers(room: Room): LiveWriter[] {
    const found = new Map<string, LiveWriter>()
    for (const [id, writer] of room.clients) {
      const key = JSON.stringify([writer.user, writer.agent]),
        one = found.get(key) ?? { ...this.who(writer), client_ids: [] }
      one.client_ids.push(id)
      found.set(key, one)
    }
    return [...found.values()]
  }
  deps(userId: string, agentClientId: string | null = null): DecisionDeps {
    const call = (service: boolean) => async (name: string, args: any) => {
      await this.between()
      this.calls.push(name)
      return structuredClone(this.rpc(userId, service, name, args, agentClientId))
    }
    return {
      userId,
      agentClientId,
      rpc: call(false),
      serviceRpc: call(true),
      file: async () => {
        await this.between()
        return this.content === null ? null : { content: this.content, version: this.version }
      },
      version: async (_project, _file, version) => {
        await this.between()
        const found = this.roles.has(userId) ? this.covering(version) : null
        return found && { version: found.version, content: found.content }
      },
    }
  }
  private rpc(user: string, service: boolean, name: string, a: any, asAgent: string | null): unknown {
    const role = this.roles.get(user)
    if (service !== ['start_live_note', 'append_live_note', 'save_earlier_live_note', ...SERVICE_REVIEWS].includes(name))
      throw refuse('42501', `permission denied for function ${name}`)
    if (FakeNoteReviews.handles(name) || SERVICE_REVIEWS.includes(name)) return this.reviews.call(service ? a.user_id : user, name, a)
    if (name === 'count_live_request') {
      this.counted += a.weight
      return null
    }
    if (!role) throw refuse('42501', ['save_live_note', 'read_live_note_receipt'].includes(name) ? 'File unavailable' : 'Project unavailable')
    if (name === 'read_live_note') {
      if (this.content === null) throw refuse('42501', 'File unavailable')
      const room = this.enabled ? this.room : null
      return {
        enabled: this.enabled,
        can_edit: ['owner', 'editor'].includes(role) && !this.archived,
        path: this.path,
        version: this.version,
        ...(this.enabled && this.earlier ? { earlier: this.earlier.room } : {}),
        room: room && {
          session_id: room.session,
          seed_version: room.seed,
          sequence: room.sequence,
          snapshot_sequence: room.snapshotSequence,
          saved_version: room.savedVersion,
          saved_sequence: room.savedSequence,
          ...(() => {
            const whole =
              a.since_session !== room.session ||
              (a.since_sequence ?? null) === null ||
              a.since_sequence < room.snapshotSequence ||
              a.since_sequence > room.sequence
            const after = !whole
              ? a.since_sequence
              : a.since_session === room.session && a.since_sequence < room.snapshotSequence
                ? Math.min(room.snapshotSequence, Math.max(a.since_sequence, room.sequence - 500))
                : room.snapshotSequence
            return {
              snapshot: whole ? room.snapshot : null,
              writers: whole ? this.writers(room) : null,
              operations: [...this.receipts.values()]
                .filter((r) => r.session === room.session && r.sequence > after)
                .sort((x, y) => x.sequence - y.sequence)
                .map(({ session: _s, hash: _h, agent: _a, at: _t, ...operation }) => operation),
            }
          })(),
        },
      } satisfies LiveRead
    }
    if (name === 'get_agent_change') {
      const at = this.versions.findIndex((row) => row.version === a.version && row.agent !== null)
      if (at < 0) throw refuse('22023', 'No such agent change')
      const [previous, change] = [this.versions[at - 1], this.versions[at]!]
      if (!a.previous_only && size(change.content ?? '') + size(previous?.content ?? '') > 1_048_576) throw refuse('54000', 'Too large to show here')
      const text = { kind: 'text', asset_id: null, asset: null }
      return {
        file_id: this.fileId,
        version: change.version,
        ...text,
        content: a.previous_only ? null : change.content,
        previous: previous ? { version: previous.version, content: previous.content, ...text } : null,
      }
    }
    if (name === 'save_live_note') {
      const { room } = this,
        stays = Boolean(a.chosen) || asAgent !== null
      if (room && ['owner', 'editor'].includes(role)) {
        this.saveLive(a.chosen ? 'save' : 'automatic')
        const newest = this.versions.at(-1)!
        // The text can have saved itself just before.
        if (a.chosen && newest.version === room.stretch) newest.origin = 'save'
        if (stays) room.stretch = null
      } else if (room && asAgent !== null) room.stretch = null
      if (this.content === null) throw refuse('42501', 'File unavailable')
      return { status: 'saved', version: this.version }
    }
    if (name === 'read_live_note_receipt') {
      if (this.content === null) throw refuse('42501', 'File unavailable')
      const receipt = this.receipts.get(a.mutation_id)
      if (!receipt) return null
      if (receipt.actor_id !== user || receipt.hash !== a.request_hash)
        throw refuse('22023', 'This mutation id was already used for a different change')
      return { status: 'applied', sequence: receipt.sequence, version: this.versions.findLast((row) => row.mutation === a.mutation_id)?.version ?? null }
    }
    if (name === 'start_live_note') {
      this.lock(user, false)
      if (this.content === null) throw refuse('42501', 'File unavailable')
      if (!/\.mdx?$/i.test(this.path) || /\.excalidraw\.md$/i.test(this.path)) throw refuse('22023', 'Live editing needs a Markdown or MDX note')
      if (a.replace_session === null ? this.room || this.earlier : this.room?.session !== a.replace_session || this.room!.sequence !== a.expected_sequence)
        return false
      if (a.replace_session !== null) this.saveLive()
      if (this.content !== a.source) return false
      this.room = {
        session: a.session_id,
        seed: this.version,
        sequence: 0,
        snapshotSequence: 0,
        snapshot: a.snapshot,
        source: a.source,
        savedVersion: this.version,
        savedSequence: 0,
        lastActor: null,
        lastAgent: null,
        clients: new Map(),
        stretch: null,
        stretchRemoved: 0,
      }
      this.signal({ session_id: a.session_id })
      return true
    }
    if (name === 'save_earlier_live_note') {
      this.lock(user, false)
      if (a.source === null) throw refuse('22023', "The note's text is required")
      if (this.earlier?.room.session_id !== a.session_id) return false
      const { version } = this.earlier!,
        content = this.content ?? ''
      this.earlier = null
      if (a.source !== content) {
        const moved = this.version !== version
        const saved = (text: string) => ({ content: text, author: user, agent: null, mutation: crypto.randomUUID(), created: this.now() })
        this.file.write({ ...saved(a.source), origin: 'automatic', started: this.now() })
        // The file was saved without this text since: it stays as it is, and the text is in its history.
        if (moved) this.file.write(saved(content))
        else this.bytes += size(a.source) - size(content)
      }
      return true
    }
    return this.append(user, a)
  }
  /** private.append_live_note. */
  append(user: string, a: any): { status: 'applied' | 'retry' | 'behind'; sequence?: number; version?: number | null } {
    const taking = (a.take_in_version ?? null) !== null,
      // It becomes a version of its own, with only this change in it.
      saves = !taking && ((a.agent_client_id ?? null) !== null || (a.origin ?? null) !== null)
    this.lock(user, taking)
    const seen = this.receipts.get(a.mutation_id)
    if (seen) {
      if (seen.actor_id !== user || seen.hash !== a.request_hash) throw refuse('22023', 'This mutation id was already used for a different change')
      return { status: 'applied', sequence: seen.sequence }
    }
    const room = this.room
    if (!room || room.session !== a.session_id) throw refuse('PT409', 'This note was started again since these edits were made', 'live_changed')
    if (room.sequence !== a.expected_sequence) return { status: 'retry' }
    if (!a.update_data || a.source === null || a.label === null) throw refuse('22023', 'A checked update is required')
    let author: string | null = user,
      agent: string | null = a.agent_client_id ?? null
    if (taking) {
      if (this.version > room.savedVersion && room.sequence > room.savedSequence) throw new Error('unsaved text behind an outside save')
      if (this.version !== a.take_in_version || this.version <= room.savedVersion || this.content !== a.source) return { status: 'retry' }
      ;({ author, agent } = this.versions.at(-1)!)
    } else if (this.version > room.savedVersion) return { status: 'behind' }
    const growth = size(a.source) - size(room.source)
    if (!taking && growth > 0 && this.bytes + growth > LIMIT) throw refuse('54000', 'A project can hold at most 64 MiB of files')
    for (const id of a.client_ids) {
      const owner = room.clients.get(id)
      if (owner && (owner.user !== author || owner.agent !== agent)) throw refuse('PT409', "These edits use another writer's id", 'live_writer')
    }
    for (const id of a.client_ids) room.clients.set(id, { user: author, agent })
    const removed = Math.min(Math.max(a.removed ?? 0, 0), 100),
      newest = this.versions.at(-1)!
    // What people typed is a version of its own before an agent changes it, and before a large deletion, but then at most every two seconds.
    if (saves || (!taking && removed === 100 && newest.created <= this.now() - 2_000)) this.saveLive()
    // That can be the very version being brought back, which then has other text and another number.
    if ((a.origin_version ?? null) !== null && !this.versions.some(({ version }) => version === a.origin_version)) return { status: 'retry' }
    room.sequence++
    this.receipts.set(a.mutation_id, {
      session: room.session,
      hash: a.request_hash,
      agent,
      at: this.now(),
      sequence: room.sequence,
      mutation_id: a.mutation_id,
      update: (a.snapshot ?? null) === null ? a.update_data : null,
      ...this.who({ user: author, agent }),
      label: a.label,
      created_at: new Date(this.now()).toISOString(),
    })
    room.source = a.source
    room.lastActor = author
    room.lastAgent = agent
    if ((a.snapshot ?? null) !== null) {
      room.snapshot = a.snapshot
      room.snapshotSequence = room.sequence
      for (const receipt of this.receipts.values()) if (receipt.session === room.session) receipt.update = null
    }
    if (taking) {
      room.savedVersion = this.version
      room.savedSequence = room.sequence
    } else {
      this.bytes += growth
      room.stretchRemoved = Math.min(room.stretchRemoved + removed, 100)
    }
    let version: number | null = null
    if (saves) {
      this.saveLive(a.origin ?? 'save', a.origin_version ?? null)
      version = room.savedVersion
      if (agent) this.agentActive(user, agent)
    }
    this.signal({ session_id: room.session, sequence: room.sequence })
    return { status: 'applied', sequence: room.sequence, version }
  }
}
