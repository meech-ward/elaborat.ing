import { assertEquals, assertRejects } from 'jsr:@std/assert@1.0.19'
import * as Y from 'yjs'
import { liveRequest, type LiveDeps } from '../_shared/liveNotes.ts'
import { createLiveDocument, encodeBytes, decodeBytes, hydrateLiveDocument, type LiveState } from '../../../shared/live-note.ts'

const project_id = '71000000-0000-4000-8000-000000000001'
const file_id = '71000000-0000-4000-8000-000000000002'
const session_id = '71000000-0000-4000-8000-000000000003'
const keys = { project_id, file_id, session_id }
function fixture(source = 'Hello human. Hello agent.') {
  const doc = createLiveDocument(source)
  const state: LiveState = { ...keys, path: 'note.md', sequence: 0, snapshot_sequence: 0,
    snapshot: encodeBytes(Y.encodeStateAsUpdate(doc)), active: true, saved_version: 1, operations: [] }
  doc.destroy()
  const receipts = new Map<string, { hash: string; sequence: number; mutation_id: string }>()
  let saved = source
  let race: (() => void) | null = null
  const deps: LiveDeps = {
    userId: project_id, viaAgent: true,
    file: () => Promise.resolve({ content: saved, version: state.saved_version, path: state.path }),
    rpc: (name, args) => {
      if (name === 'read_live_note') return Promise.resolve(structuredClone(state))
      if (name === 'read_live_note_receipt') {
        const receipt = receipts.get(String(args.mutation_id))
        if (receipt && receipt.hash !== args.request_hash) return Promise.reject(new Error('mutation reuse'))
        return Promise.resolve(receipt ? { sequence: receipt.sequence, mutation_id: receipt.mutation_id } : null)
      }
      if (name === 'checkpoint_live_note') {
        if (args.sequence !== state.sequence) return Promise.resolve({ status: 'retry' })
        if (args.finish) state.active = false
        return Promise.resolve({ status: 'saved', version: state.saved_version, active: state.active })
      }
      throw new Error(name)
    },
    serviceRpc: (name, args) => {
      if (name === 'prepare_live_note_checkpoint') {
        if (args.sequence !== state.sequence) return Promise.resolve(false)
        if (saved !== args.source) { saved = String(args.source); state.saved_version++ }
        return Promise.resolve(true)
      }
      if (name !== 'append_live_note') throw new Error(name)
      if (race) { const run = race; race = null; run() }
      if (args.expected_sequence !== state.sequence) return Promise.resolve({ status: 'retry' })
      state.sequence++
      const mutation_id = String(args.mutation_id)
      receipts.set(mutation_id, { hash: String(args.request_hash), sequence: state.sequence, mutation_id })
      state.operations.push({ sequence: state.sequence, mutation_id, update: String(args.update_data), actor_id: project_id, via_agent: true, label: 'Agent edit', created_at: new Date().toISOString() })
      if (args.snapshot) { state.snapshot = String(args.snapshot); state.snapshot_sequence = state.sequence; state.operations = [] }
      return Promise.resolve({ status: 'applied', sequence: state.sequence, mutation_id })
    },
  }
  return { deps, state, setRace: (run: () => void) => { race = run }, source: () => { const doc = hydrateLiveDocument(state); try { return doc.getText('source').toString() } finally { doc.destroy() } },
    otherEdit: (replace: (doc: Y.Doc) => void) => {
      const doc = hydrateLiveDocument(state); replace(doc)
      state.snapshot = encodeBytes(Y.encodeStateAsUpdate(doc)); state.snapshot_sequence = ++state.sequence; state.operations = []; doc.destroy()
    } }
}
const edit = (expected: string, insert: string) => ({ action: 'edit', ...keys, base_sequence: 0, mutation_id: crypto.randomUUID(), edits: [{ expected, insert }] })

Deno.test('an unrelated concurrent edit rebases; changed passages are refused without partial application', async () => {
  const f = fixture()
  f.setRace(() => f.otherEdit(doc => doc.getText('source').insert(0, 'New heading. ')))
  await liveRequest(edit('Hello agent.', 'Agent finished.'), f.deps)
  assertEquals(f.source(), 'New heading. Hello human. Agent finished.')
  await assertRejects(() => liveRequest(edit('Hello agent.', 'Lost rewrite.'), f.deps), Error, 'passage changed')
  assertEquals(f.source(), 'New heading. Hello human. Agent finished.')
})
Deno.test('lost replies reuse their receipt after compaction, with no duplicate insertion', async () => {
  const f = fixture()
  const request = edit('Hello agent.', 'Hello agent. Extra.')
  const first = await liveRequest(request, f.deps)
  f.otherEdit(doc => doc.getText('source').insert(0, 'Human. '))
  assertEquals(await liveRequest(request, f.deps), first)
  assertEquals(f.source(), 'Human. Hello human. Hello agent. Extra.')
  await assertRejects(() => liveRequest({ ...request, edits: [{ expected: 'Hello', insert: 'Changed' }] }, f.deps), Error, 'mutation reuse')
})
Deno.test('binary updates converge and a checkpoint exposes their current source', async () => {
  const f = fixture()
  const local = hydrateLiveDocument(f.state)
  const vector = Y.encodeStateVector(local)
  local.getText('source').insert(0, 'Human. ')
  const update = encodeBytes(Y.encodeStateAsUpdate(local, vector))
  local.destroy()
  await liveRequest(edit('Hello agent.', 'Agent finished.'), f.deps)
  await liveRequest({ action: 'update', ...keys, mutation_id: crypto.randomUUID(), update }, f.deps)
  assertEquals(f.source(), 'Human. Hello human. Agent finished.')
  assertEquals(await liveRequest({ action: 'checkpoint', ...keys }, f.deps), { status: 'saved', version: 2, active: true })
  assertEquals(await liveRequest({ action: 'checkpoint', ...keys }, f.deps), { status: 'saved', version: 2, active: true })
})
Deno.test('invalid roots and causally incomplete updates never enter the log', async () => {
  const f = fixture()
  const bad = new Y.Doc(); bad.getMap('unexpected').set('value', 1)
  await assertRejects(() => liveRequest({ action: 'update', ...keys, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(bad)) }, f.deps))
  bad.destroy()
  const dependent = new Y.Doc(); dependent.getText('source').insert(0, 'A')
  const vector = Y.encodeStateVector(dependent); dependent.getText('source').insert(1, 'B')
  const update = encodeBytes(Y.encodeStateAsUpdate(dependent, vector)); dependent.destroy()
  assertEquals(decodeBytes(update).length > 0, true)
  await assertRejects(() => liveRequest({ action: 'update', ...keys, mutation_id: crypto.randomUUID(), update }, f.deps))
  assertEquals(f.state.sequence, 0)
})
