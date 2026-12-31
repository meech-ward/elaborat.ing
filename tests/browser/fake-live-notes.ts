import { createHash } from 'node:crypto'
import type { FakeProjectServer } from '../../src/features/project-storage/fakeServer.ts'
import { FakeLiveNotes, type FakeFile, type Saved } from '../../supabase/functions/_shared/fakeLiveNotes.ts'
import type { FakeNoteReviews } from '../../supabase/functions/_shared/fakeNoteReviews.ts'
import { liveFailure, liveRequest } from '../../supabase/functions/_shared/liveNotes.ts'
import { isDecision, liveDecision } from '../../supabase/functions/_shared/liveReviews.ts'

/** A page of the test, as a device that Realtime reaches. */
export type LivePage = {
  signal(projectId: string, revision: number, quiet?: boolean | "suggestions"): void
  liveSignal(fileId: string, event: string, payload?: object): void
}
type Peer = { peer_id: string; actor_id: string; agent: string | null; editing_until: number; expires_at: number }
const refuse = (code: string, message: string) => Object.assign(new Error(message), { code, details: null })

/** The note's file in the in-memory project server, found by id: it keeps its room under any name. */
class ServerFile implements FakeFile {
  constructor(
    private readonly server: FakeProjectServer,
    readonly projectId: string,
    readonly id: string,
    private readonly written: () => void,
  ) {}
  private get entry() {
    return [...this.server.projects.get(this.projectId)!.files.values()].find((file) => file.id === this.id)
  }
  get path() {
    return this.entry?.path ?? ''
  }
  get content() {
    return this.entry?.content ?? null
  }
  get version() {
    return this.entry?.version ?? 0
  }
  get versions() {
    return this.server.versionsOf(this.projectId, this.id)
  }
  write(saved: Saved, grows = false) {
    this.server.saveLiveText(this.projectId, this.id, saved, grows)
    this.written()
  }
}

/** One note with its room. `room?.source` is its text for everyone, `content` its last version. */
class LiveNote extends FakeLiveNotes {
  /** Edits that arrived, and versions made of them. */
  updates = 0
  checkpoints = 0
  private peers: Peer[] = []
  constructor(
    private readonly owner: FakeLiveServer,
    server: FakeProjectServer,
    projectId: string,
    fileId: string,
  ) {
    super(
      new ServerFile(server, projectId, fileId, () => {
        this.checkpoints++
      }),
    )
    this.revised = (quiet) => {
      for (const page of owner.pages) page.signal(projectId, server.projects.get(projectId)!.revision, quiet)
    }
    this.signal = (payload) => {
      if (typeof payload.sequence === 'number') this.updates++
      for (const page of owner.pages) page.liveSignal(fileId, 'changed', payload)
    }
    this.personName = (user) => server.nameOf(user) ?? 'Member'
    this.agentActive = (user, agent) => this.showAgent(user, agent)
    const isOpen = () => this.open
    server.live.set(fileId, {
      get open() {
        return isOpen()
      },
      saveLive: () => this.saveLive(),
      moved: (from) => this.moved(from),
      end: () => this.end(),
      saved: (version) => this.signal({ version }),
      linked: (version) => void this.link(version),
    })
  }
  source() {
    return this.room?.source ?? this.content ?? ''
  }
  /** An agent of this person changes a passage through edit_note. */
  agent(expected: string, insert: string, user = [...this.roles.keys()][0], client = 'Claude') {
    return this.owner.request(
      user,
      {
        action: 'edit',
        project_id: this.projectId,
        file_id: this.fileId,
        mutation_id: crypto.randomUUID(),
        label: 'Updated the agent passage',
        edits: [{ expected, insert }],
      },
      client,
    )
  }
  /** live_presence.sql: who has the note open, and who is typing. */
  presence(user: string, args: { peer_id?: string; activity?: string }, touch: boolean) {
    const now = Date.now()
    const { peer_id, activity = 'viewing' } = args
    if (touch) {
      if (!peer_id || !['viewing', 'editing', 'left'].includes(activity)) throw refuse('22023', 'Invalid document activity')
      if (activity === 'editing' && !['owner', 'editor'].includes(this.roles.get(user)!)) throw refuse('42501', 'Changing this project needs editor access')
      const before = this.peers.find((peer) => peer.peer_id === peer_id && peer.actor_id === user)
      this.peers = this.peers.filter((peer) => peer !== before)
      const editing = activity === 'editing'
      if (activity !== 'left') this.peers.push({ peer_id, actor_id: user, agent: null, editing_until: now + (editing ? 8_000 : 0), expires_at: now + 45_000 })
      if (!before || before.expires_at <= now || before.editing_until > now !== editing || activity === 'left') this.tellPresence()
    }
    return this.peers
      .filter((peer) => peer.expires_at > now && this.roles.has(peer.actor_id))
      .sort((a, b) => (a.actor_id + a.peer_id < b.actor_id + b.peer_id ? -1 : 1))
      .map(({ peer_id, actor_id, agent, editing_until, expires_at }) => ({
        peer_id,
        actor_id,
        name: this.personName(actor_id),
        via_agent: agent !== null,
        agent_name: agent === null ? null : this.agentName(agent),
        editing: editing_until > now && !this.archived,
        editing_until: new Date(editing_until).toISOString(),
        expires_at: new Date(expires_at).toISOString(),
      }))
  }
  private tellPresence() {
    for (const page of this.owner.pages) page.liveSignal(this.fileId, 'presence')
  }
  /** An agent shows by what it saves, to people who have the note open. */
  private showAgent(actor_id: string, agent: string) {
    const now = Date.now()
    if (!this.peers.some((peer) => peer.agent === null && peer.expires_at > now)) return
    const hash = createHash('md5').update(agent).digest('hex')
    const peer_id = [hash.slice(0, 8), hash.slice(8, 12), `4${hash.slice(13, 16)}`, `8${hash.slice(17, 20)}`, hash.slice(20)].join('-')
    this.peers = [...this.peers.filter((peer) => peer.peer_id !== peer_id), { peer_id, actor_id, agent, editing_until: now + 8_000, expires_at: now + 45_000 }]
    this.tellPresence()
  }
}

/** What a signed-in person may call. The others are for the live-notes function alone. */
const FUNCTIONS = new Set(['read_live_note', 'read_live_note_receipt', 'save_live_note', 'read_live_note_presence', 'touch_live_note_presence'])
/** Thrown in place of an answer that got lost on its way. */
export class LostReply extends Error {}

/**
 * Live editing over the in-memory project server: the live-notes function's own
 * code, and a room for every note someone types in. Off until a test turns it
 * on, as on a server where it is not switched on: then every note opens in the
 * ordinary editor.
 */
export class FakeLiveServer {
  enabled = false
  /** Lose the answer to the next edit or decision that arrives. */
  dropNextReply = false
  readonly pages: LivePage[] = []
  /** The suggestions of a project, once there is a service for them. */
  reviews: ((projectId: string) => FakeNoteReviews) | null = null
  private readonly notes = new Map<string, LiveNote>()
  constructor(private readonly server: FakeProjectServer) {}
  static handles(name: string) {
    return FUNCTIONS.has(name)
  }
  note(projectId: string, path: string): LiveNote {
    return this.find(projectId, this.server.projects.get(projectId)!.files.get(path)!.id)
  }
  /** The live side of a file, for the project's suggestions: with a room or without. */
  find(projectId: string, fileId: string): LiveNote {
    const project = this.server.projects.get(projectId)
    if (!project || ![...project.files.values()].some(({ id }) => id === fileId)) throw refuse('42501', 'File unavailable')
    let note = this.notes.get(fileId)
    if (!note) this.notes.set(fileId, (note = new LiveNote(this, this.server, projectId, fileId)))
    if (this.reviews) note.reviews = this.reviews(projectId)
    note.enabled = this.enabled
    note.archived = project.archivedAt !== null
    note.roles.clear()
    note.roles.set(project.owner, 'owner')
    for (const [user, member] of project.members) if (member.acceptedAt) note.roles.set(user, member.role)
    return note
  }
  /** The database functions the app calls. */
  async rpc(user: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const note = this.find(String(args.project_id), String(args.file_id))
    if (name.endsWith('_presence') && !note.roles.has(user)) throw refuse('42501', 'File unavailable')
    if (name.endsWith('_presence')) return note.presence(user, args, name.startsWith('touch_'))
    return note.deps(user).rpc(name, args)
  }
  /** The live-notes Edge Function. */
  async request(user: string, body: Record<string, unknown>, agentClientId: string | null = null): Promise<unknown> {
    const note = this.find(String(body.project_id), String(body.file_id)),
      result = await (isDecision(body) ? liveDecision : liveRequest)(body, note.deps(user, agentClientId))
    if (this.dropNextReply && (body.action === 'update' || isDecision(body))) {
      this.dropNextReply = false
      throw new LostReply()
    }
    return result
  }
  /** What the function answers for an error. */
  failure(error: unknown) {
    const { code, message, status } = liveFailure(error)
    return { status, body: { error: message, code } }
  }
}

const servers = new WeakMap<FakeProjectServer, FakeLiveServer>()
/** Pages over the same project server share its live notes. */
export function liveNotesFor(server: FakeProjectServer): FakeLiveServer {
  let live = servers.get(server)
  if (!live) servers.set(server, (live = new FakeLiveServer(server)))
  return live
}
