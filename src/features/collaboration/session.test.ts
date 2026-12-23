import { afterEach, beforeEach, expect, test } from 'bun:test'
import { IDBFactory } from 'fake-indexeddb'
import * as Y from 'yjs'
import { createLiveDocument, encodeBytes, decodeBytes, applyLiveEdits, replacementEdit, validateLiveDocument, type LiveState } from '../../../shared/live-note'
import { LiveSession } from './session'
import type { LiveRemote } from './remote'

const sessions: LiveSession[] = []
const globals = ['indexedDB', 'window', 'document'] as const
const original = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
beforeEach(() => {
  Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true })
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true })
  Object.defineProperty(globalThis, 'document', { value: new EventTarget(), configurable: true })
})
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.dispose()
  for (const key of globals) { const descriptor = original.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key) }
})
function setup() {
  const server = createLiveDocument('Human passage.\nAgent passage.\n')
  const initial: LiveState = { file_id: crypto.randomUUID(), project_id: crypto.randomUUID(), session_id: crypto.randomUUID(), path: 'note.md', sequence: 0, snapshot_sequence: 0, snapshot: encodeBytes(Y.encodeStateAsUpdate(server)), saved_version: 1, active: true, operations: [] }
  let state = initial, pushes = 0
  const payloads: string[] = []
  const remote: LiveRemote = {
    read: async () => structuredClone(state), start: async () => state, subscribe: () => () => {},
    checkpoint: async () => ({ version: 1, active: true }),
    push: async (_session, mutation, update) => {
      pushes++; payloads.push(new TextDecoder().decode(decodeBytes(update)))
      Y.applyUpdate(server, decodeBytes(update))
      validateLiveDocument(server)
      state = { ...state, sequence: state.sequence + 1, operations: [...state.operations, { sequence: state.sequence + 1, mutation_id: mutation, update, actor_id: null, via_agent: false, label: 'Human edit', created_at: new Date().toISOString() }] }
      return state.sequence
    },
  }
  const open = async (writer = crypto.randomUUID()) => {
    const session = new LiveSession(remote, 'test', state, writer)
    sessions.push(session); await session.open(state); return session
  }
  const agent = (before: string, after: string) => {
    const vector = Y.encodeStateVector(server)
    applyLiveEdits(server, replacementEdit(server.getText('source').toString(), server.getText('source').toString().replace(before, after)))
    state = { ...state, sequence: state.sequence + 1, operations: [...state.operations, { sequence: state.sequence + 1, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(server, vector)), actor_id: null, via_agent: true, label: 'Agent edit', created_at: new Date().toISOString() }] }
  }
  return { open, agent, remote, payloads, text: () => server.getText('source').toString(), pushes: () => pushes }
}

test('manual-save live incoming merges agent edits without publishing a private draft, including from another live tab', async () => {
  const room = setup(), manual = await room.open(), live = await room.open()
  await manual.setMode('manual-live')
  manual.change(manual.text().replace('Human passage.', 'Private human draft.'))
  await manual.keep()
  room.agent('Agent passage.', 'Agent improvement.')
  await manual.pull(); await manual.flush(); await live.pull(); await live.flush()
  expect(manual.text()).toContain('Private human draft.')
  expect(manual.text()).toContain('Agent improvement.')
  expect(live.text()).not.toContain('Private human draft.')
  expect(room.text()).not.toContain('Private human draft.')
  expect(room.pushes()).toBe(0)
  await manual.checkpoint()
  expect(room.text()).toContain('Private human draft.')
  expect(room.text()).toContain('Agent improvement.')
  expect(manual.snapshot().pending).toBe(false)
})

test('manual incoming remains paused after review and reload, and explicit pull preserves the private draft', async () => {
  const room = setup(), writer = crypto.randomUUID(), manual = await room.open(writer)
  await manual.setMode('manual')
  manual.change(manual.text().replace('Human passage.', 'Private draft.'))
  await manual.keep()
  room.agent('Agent passage.', 'Agent improvement.')
  await manual.pull()
  expect(manual.text()).not.toContain('Agent improvement.')
  expect(manual.snapshot().incoming).toBe(true)
  expect(manual.review().after).toContain('Agent improvement.')
  await manual.markReviewed()
  expect(manual.snapshot().incoming).toBe(true)
  expect(manual.snapshot().unseen).toBe(0)
  await manual.dispose(); sessions.splice(sessions.indexOf(manual), 1)
  const reopened = await room.open(writer)
  expect(reopened.snapshot().mode).toBe('manual')
  expect(reopened.text()).toContain('Private draft.')
  expect(reopened.text()).not.toContain('Agent improvement.')
  expect(reopened.snapshot().incoming).toBe(true)
  await reopened.pullIncoming()
  expect(reopened.text()).toContain('Private draft.')
  expect(reopened.text()).toContain('Agent improvement.')
  await reopened.flush()
  expect(room.pushes()).toBe(0)
})

test('switching to Live requires explicit draft publication and never authorizes another tab', async () => {
  const room = setup(), first = await room.open(), second = await room.open()
  await first.setMode('manual'); await second.setMode('manual-live')
  first.change(first.text() + 'First private.')
  second.change(second.text() + 'Second private.')
  await expect(first.setMode('live')).rejects.toThrow('Publish draft')
  await first.setMode('live', true); await first.flush(); await second.flush()
  expect(room.text()).toContain('First private.')
  expect(room.text()).not.toContain('Second private.')
})

test('Save authorizes a fixed boundary, later edits stay private while the request is in flight', async () => {
  const room = setup(), manual = await room.open()
  await manual.setMode('manual-live')
  manual.change(manual.text() + 'First draft.')
  let release!: () => void, started!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const sent = new Promise<void>(resolve => { started = resolve })
  const push = room.remote.push
  room.remote.push = async (...args) => { started(); await wait; return push(...args) }
  const saving = manual.checkpoint()
  await sent
  manual.change(manual.text() + ' Later draft.')
  await manual.keep()
  release(); await saving
  expect(room.text()).toContain('First draft.')
  expect(room.text()).not.toContain('Later draft.')
  expect(manual.snapshot().pending).toBe(true)
  expect(manual.snapshot().queued).toBe(false)
})

test('selective Undo after an incoming edit preserves the agent change', async () => {
  const room = setup(), manual = await room.open()
  await manual.setMode('manual-live')
  manual.change(manual.text() + 'Private sentence.')
  room.agent('Agent passage.', 'Improved by agent.')
  await manual.pull()
  manual.history('undo')
  expect(manual.text()).toContain('Improved by agent.')
  expect(manual.text()).not.toContain('Private sentence.')
  await manual.flush()
  expect(room.pushes()).toBe(0)
})

test('explicit Save waits for a rendered edit already in progress', async () => {
  const room = setup(), manual = await room.open()
  await manual.setMode('manual-live')
  manual.setInputPending(true)
  const saving = manual.checkpoint()
  await Promise.resolve()
  expect(room.pushes()).toBe(0)
  manual.change(manual.text() + 'Rendered draft arriving.')
  manual.setInputPending(false)
  await saving
  expect(room.text()).toContain('Rendered draft arriving.')
  expect(manual.snapshot().pending).toBe(false)
})


test('manual Save does not upload deleted private draft history', async () => {
  const room = setup(), manual = await room.open()
  await manual.setMode('manual-live')
  manual.change(manual.text() + 'PRIVATE_DISCARDED_SENTENCE')
  manual.change(manual.text().replace('PRIVATE_DISCARDED_SENTENCE', 'Approved sentence.'))
  await manual.checkpoint()
  expect(room.text()).toContain('Approved sentence.')
  expect(room.payloads.join('')).not.toContain('PRIVATE_DISCARDED_SENTENCE')
})
