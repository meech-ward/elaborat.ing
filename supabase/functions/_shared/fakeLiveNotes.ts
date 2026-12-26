// A stand-in for live_notes.sql and save_files.sql in memory: one note, the same
// rules in the same order, one call at a time. The tests of the live-notes
// function, the agent tools and the app's live session share it. What the real
// SQL does is tested in supabase/tests/database/live_notes.test.sql. The room
// belongs to a file of its own here, or to one in the app's in-memory project
// server (tests/browser/fake-live-notes.ts).
import type { EarlierRoom, LiveOperation, LiveRead, LiveWriter } from '../../../shared/live-note.ts'
import type { LiveDeps } from './liveNotes.ts'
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
}
type Receipt = LiveOperation & { session: string; hash: string; agent: string | null }
export type Version = { version: number; path: string; content: string | null; author: string | null; agent: string | null; mutation: string }
/** The saved file. `write` makes its next version, as save_files and save_live_text do. */
export interface FakeFile {
  readonly id: string
  readonly projectId: string
  readonly path: string
  readonly content: string | null
  readonly version: number
  write(content: string | null, author: string | null, agent: string | null, mutation: string, path?: string): void
  /** Who saved the newest version. */
  author(): { author: string | null; agent: string | null }
}
/** One file with its whole history. */
class OwnFile implements FakeFile {
  readonly id = crypto.randomUUID()
  readonly projectId = crypto.randomUUID()
  path = 'note.md'
  version = 1
  revision = 1
  readonly versions: Version[]
  constructor(public content: string | null) {
    this.versions = [{ version: 1, path: this.path, content, author: 'ada', agent: null, mutation: crypto.randomUUID() }]
  }
  write(content: string | null, author: string | null, agent: string | null, mutation: string, path = this.path) {
    this.version = ++this.revision
    this.content = content
    this.path = path
    this.versions.push({ version: this.version, path, content, author, agent, mutation })
  }
  author() {
    return this.versions.at(-1)!
  }
}
const LIMIT = 67_108_864
const size = (text: string) => new TextEncoder().encode(text).length
const refuse = (code: string, message: string, details: string | null = null) => Object.assign(new Error(message), { code, details })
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
  /** The version each change to the room became. */
  private readonly savedAs = new Map<string, number>()
  counted = 0
  calls: string[] = []
  /** Runs before each call, to interleave other work. */
  between: () => Promise<void> = async () => {}
  /** What everyone with the note open is told. */
  signal: (payload: Record<string, unknown>) => void = () => {}
  /** An agent changed the note, so people who have it open see it there. */
  agentActive: (user: string, agent: string) => void = () => {}
  /** Names as the people in a project see them. The database looks an agent's name up by its client id. */
  personName = (user: string) => user
  agentName = (client: string) => client
  readonly file: FakeFile
  constructor(file: string | FakeFile) {
    this.file = typeof file === 'string' ? new OwnFile(file) : file
    this.bytes = size(this.file.content ?? '')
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
    return (this.file as OwnFile).versions
  }
  get open() {
    return this.enabled && this.room !== null
  }
  saveLive() {
    const room = this.room
    if (!room || room.sequence === room.savedSequence) return
    if (this.version > room.savedVersion) throw new Error('behind and unsaved at once')
    if (room.source !== this.content) {
      const last = [...this.receipts.values()].find((r) => r.session === room.session && r.sequence === room.sequence)!
      this.file.write(room.source, room.lastActor, room.lastAgent, last.mutation_id)
      this.savedAs.set(last.mutation_id, this.version)
      room.savedVersion = this.version
    }
    room.savedSequence = room.sequence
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
      const current = { id: this.fileId, version: this.version, content: this.content, ...(this.open ? { live: true } : {}) }
      return { status: 'conflict' as const, conflicts: [{ path: change.path, base_version: change.base, current }] }
    }
    const next = change.op === 'delete' ? null : (change.content ?? this.content)
    this.bytes += size(next ?? '') - size(this.content)
    this.file.write(next, user, agent, change.mutation ?? crypto.randomUUID(), change.to)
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
  private lock(user: string, anyMember: boolean) {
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
  deps(userId: string, agentClientId: string | null = null): LiveDeps {
    const call = (service: boolean) => async (name: string, args: any) => {
      await this.between()
      this.calls.push(name)
      return structuredClone(this.rpc(userId, service, name, args))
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
    }
  }
  private rpc(user: string, service: boolean, name: string, a: any): unknown {
    const role = this.roles.get(user)
    if (service !== ['start_live_note', 'append_live_note', 'save_earlier_live_note'].includes(name)) throw refuse('42501', `permission denied for function ${name}`)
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
                .map(({ session: _s, hash: _h, agent: _a, ...operation }) => operation),
            }
          })(),
        },
      } satisfies LiveRead
    }
    if (name === 'save_live_note') {
      if (['owner', 'editor'].includes(role)) this.saveLive()
      if (this.content === null) throw refuse('42501', 'File unavailable')
      return { status: 'saved', version: this.version }
    }
    if (name === 'read_live_note_receipt') {
      if (this.content === null) throw refuse('42501', 'File unavailable')
      const receipt = this.receipts.get(a.mutation_id)
      if (!receipt) return null
      if (receipt.actor_id !== user || receipt.hash !== a.request_hash)
        throw refuse('22023', 'This mutation id was already used for a different change')
      return { status: 'applied', sequence: receipt.sequence, version: this.savedAs.get(a.mutation_id) ?? null }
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
        this.file.write(a.source, user, null, crypto.randomUUID())
        // The file was saved without this text since: it stays as it is, and the text is in its history.
        if (moved) this.file.write(content, user, null, crypto.randomUUID())
        else this.bytes += size(a.source) - size(content)
      }
      return true
    }
    // append_live_note
    const taking = a.take_in_version !== null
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
      agent: string | null = a.agent_client_id
    if (taking) {
      if (this.version > room.savedVersion && room.sequence > room.savedSequence) throw new Error('unsaved text behind an outside save')
      if (this.version !== a.take_in_version || this.version <= room.savedVersion || this.content !== a.source) return { status: 'retry' }
      ;({ author, agent } = this.file.author())
    } else if (this.version > room.savedVersion) return { status: 'behind' }
    const growth = size(a.source) - size(room.source)
    if (!taking && growth > 0 && this.bytes + growth > LIMIT) throw refuse('54000', 'A project can hold at most 64 MiB of files')
    for (const id of a.client_ids) {
      const owner = room.clients.get(id)
      if (owner && (owner.user !== author || owner.agent !== agent)) throw refuse('PT409', "These edits use another writer's id", 'live_writer')
    }
    for (const id of a.client_ids) room.clients.set(id, { user: author, agent })
    if (agent && !taking) this.saveLive()
    room.sequence++
    this.receipts.set(a.mutation_id, {
      session: room.session,
      hash: a.request_hash,
      agent,
      sequence: room.sequence,
      mutation_id: a.mutation_id,
      update: a.snapshot === null ? a.update_data : null,
      ...this.who({ user: author, agent }),
      label: a.label,
      created_at: new Date().toISOString(),
    })
    room.source = a.source
    room.lastActor = author
    room.lastAgent = agent
    if (a.snapshot !== null) {
      room.snapshot = a.snapshot
      room.snapshotSequence = room.sequence
      for (const receipt of this.receipts.values()) if (receipt.session === room.session) receipt.update = null
    }
    if (taking) {
      room.savedVersion = this.version
      room.savedSequence = room.sequence
    } else this.bytes += growth
    let version: number | null = null
    if (agent && !taking) {
      this.saveLive()
      version = this.version
      this.agentActive(user, agent)
    }
    this.signal({ session_id: room.session, sequence: room.sequence })
    return { status: 'applied', sequence: room.sequence, version }
  }
}
