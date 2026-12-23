import type { Page } from '@playwright/test'
import { liveRequest, type LiveDeps } from '../../supabase/functions/_shared/liveNotes.ts'
import { hydrateLiveDocument, type LiveState } from '../../shared/live-note.ts'
import { CORS, person, SUPABASE, type FakeSupabase } from './fake-supabase.ts'

/** Browser transport fixture uses the real Edge validator and the usual file server. */
export class FakeLiveNotes {
  state: LiveState | null = null
  presence = new Map<string, Record<string, unknown>>()
  peers: FakeSupabase[] = []
  receipts = new Map<string, { hash: unknown; sequence: number; mutation_id: string }>()
  prepared: { sequence: number; source: string } | null = null
  updates = 0
  checkpoints = 0
  dropNextReply = false
  offline = false
  constructor(readonly fake: FakeSupabase, readonly projectId: string, readonly path: string) {}
  get file() { return this.fake.server.projects.get(this.projectId)!.files.get(this.path)! }
  signal() { for (const peer of this.peers) peer.liveSignal(this.file.id) }
  source() {
    if (!this.state) return this.file.content
    const doc = hydrateLiveDocument(this.state)
    try { return doc.getText('source').toString() } finally { doc.destroy() }
  }
  private deps(viaAgent: boolean): LiveDeps {
    return {
      userId: person.id, viaAgent,
      file: () => Promise.resolve({ content: this.file.content, version: this.file.version, path: this.path }),
      rpc: async (name, args) => {
        if (name === 'read_live_note') return structuredClone(this.state)
        if (name === 'read_live_note_receipt') {
          const receipt = this.receipts.get(String(args.mutation_id))
          if (receipt && receipt.hash !== args.request_hash) throw new Error('Mutation reuse')
          return receipt ? { sequence: receipt.sequence, mutation_id: receipt.mutation_id } : null
        }
        if (name !== 'checkpoint_live_note') throw new Error(name)
        if (this.prepared?.sequence !== this.state!.sequence) return { status: 'retry' }
        if (this.prepared.source !== this.file.content) {
          await this.fake.server.remote(person.id).saveFiles(this.projectId, crypto.randomUUID(), [{ op: 'put', path: this.path, base_version: this.file.version, content: this.prepared.source }])
          this.checkpoints++
          for (const peer of this.peers) peer.signal(this.projectId, this.fake.server.projects.get(this.projectId)!.revision)
        }
        this.state!.saved_version = this.file.version
        if (args.finish) { this.state!.active = false; this.signal() }
        return { status: 'saved', version: this.file.version, active: this.state!.active }
      },
      serviceRpc: (name, args) => {
        if (name === 'start_live_note') {
          this.state = { file_id: this.file.id, project_id: this.projectId, path: this.path, session_id: String(args.session_id),
            sequence: 0, snapshot_sequence: 0, snapshot: String(args.snapshot), saved_version: this.file.version, active: true, operations: [] }
          this.signal(); return Promise.resolve(true)
        }
        if (name === 'prepare_live_note_checkpoint') {
          this.prepared = { sequence: Number(args.sequence), source: String(args.source) }; return Promise.resolve(true)
        }
        if (name !== 'append_live_note') throw new Error(name)
        const state = this.state!
        if (state.sequence !== args.expected_sequence) return Promise.resolve({ status: 'retry' })
        const mutation_id = String(args.mutation_id)
        state.sequence++; this.updates++
        this.receipts.set(mutation_id, { hash: args.request_hash, sequence: state.sequence, mutation_id })
        state.operations.push({ sequence: state.sequence, mutation_id, update: String(args.update_data), actor_id: person.id,
          via_agent: viaAgent, label: String(args.label), created_at: new Date().toISOString() })
        if (args.snapshot) { state.snapshot = String(args.snapshot); state.snapshot_sequence = state.sequence; state.operations = [] }
        this.signal()
        return Promise.resolve({ status: 'applied', sequence: state.sequence, mutation_id })
      },
    }
  }
  async agent(expected: string, insert: string) {
    const result = await liveRequest({ action: 'edit', project_id: this.projectId, file_id: this.file.id, session_id: this.state!.session_id,
      base_sequence: this.state!.sequence, mutation_id: crypto.randomUUID(), label: 'Updated the agent passage', edits: [{ expected, insert }] }, this.deps(true))
    this.signal()
    return result
  }
  async attach(page: Page, fake: FakeSupabase) {
    this.peers.push(fake)
    await page.route(`${SUPABASE}/rest/v1/rpc/read_live_note`, async route => {
      if (this.offline) return route.abort('internetdisconnected')
      await route.fulfill({ headers: CORS, contentType: 'application/json', body: JSON.stringify(this.state) })
    })
    for (const method of ['read_live_note_presence', 'touch_live_note_presence']) await page.route(`${SUPABASE}/rest/v1/rpc/${method}`, async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ headers: CORS })
      if (this.offline) return route.abort('internetdisconnected')
      const args = route.request().postDataJSON()
      if (method === 'touch_live_note_presence') {
        if (args.activity === 'left') this.presence.delete(args.peer_id)
        else this.presence.set(args.peer_id, { peer_id: args.peer_id, actor_id: person.id, name: 'Sam', via_agent: false,
          editing: args.activity === 'editing', editing_until: new Date(Date.now() + (args.activity === 'editing' ? 8000 : 0)).toISOString(), expires_at: new Date(Date.now() + 45000).toISOString() })
        for (const peer of this.peers) peer.liveSignal(this.file.id, 'presence')
      }
      await route.fulfill({ headers: CORS, contentType: 'application/json', body: JSON.stringify([...this.presence.values()]) })
    })
    await page.route(`${SUPABASE}/functions/v1/live-notes`, async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ headers: CORS })
      if (this.offline) return route.abort('internetdisconnected')
      try {
        const request = route.request().postDataJSON()
        const result = await liveRequest(request, this.deps(false))
        if (this.dropNextReply && request.action === 'update') { this.dropNextReply = false; return route.abort('failed') }
        return route.fulfill({ headers: CORS, contentType: 'application/json', body: JSON.stringify(result) })
      } catch (error) { return route.fulfill({ status: 409, headers: CORS, contentType: 'application/json', body: JSON.stringify({ error: String(error) }) }) }
    })
  }
}
