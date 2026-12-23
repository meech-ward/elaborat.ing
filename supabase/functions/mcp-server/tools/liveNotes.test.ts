import { assertEquals } from 'jsr:@std/assert@1.0.19'
import { Client } from 'npm:@modelcontextprotocol/client@2.0.0'
import { InMemoryTransport, McpServer } from 'npm:@modelcontextprotocol/server@2.0.0'
import type { ToolContext } from './types.ts'
import { registerLiveNotes } from './liveNotes.ts'

const project_id = '71000000-0000-4000-8000-000000000001'
const file_id = '71000000-0000-4000-8000-000000000002'
const session_id = '71000000-0000-4000-8000-000000000003'
const mutation_id = '71000000-0000-4000-8000-000000000004'
const keys = { project_id, file_id, session_id }
for (const [name, args, actions] of [
  ['read_live_note', { project_id, path: 'note.md' }, ['read_text']],
  ['start_live_note', { project_id, path: 'note.md', base_version: 1 }, ['start', 'read_text']],
  ['edit_live_note', { ...keys, mutation_id, base_sequence: 7, edits: [{ expected: 'old passage', insert: 'new passage' }] }, ['edit']],
  ['checkpoint_live_note', keys, ['checkpoint']],
] as const) Deno.test(`${name} uses the authenticated validator and preserves mutation identity`, async () => {
  const requests: Record<string, unknown>[] = []
  const presence: Record<string, unknown>[] = []
  const query = { select: () => query, eq: () => query, maybeSingle: () => Promise.resolve({ data: { id: file_id }, error: null }) }
  const context = { supabase: {
    from: () => query,
    rpc: (name: string, args: Record<string, unknown>) => { assertEquals(name, 'touch_live_note_presence'); presence.push(args); return Promise.resolve({ data: [], error: null }) },
    functions: { invoke: (name: string, { body }: { body: Record<string, unknown> }) => {
      assertEquals(name, 'live-notes'); requests.push(body)
      return Promise.resolve({ data: { ok: true }, error: null })
    } },
  } } as unknown as ToolContext
  const server = new McpServer({ name: 'test', version: '1' })
  registerLiveNotes(server, context)
  const client = new Client({ name: 'test', version: '1' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await server.connect(right); await client.connect(left)
  try {
    const result = await client.callTool({ name, arguments: args })
    assertEquals(result.isError, undefined)
    assertEquals(requests.map(request => request.action), [...actions])
    assertEquals(requests.every(request => request.project_id === project_id && request.file_id === file_id), true)
    if (name === 'edit_live_note') {
      assertEquals(requests[0], { action: 'edit', ...args })
      assertEquals(presence.map(request => request.activity), ['editing', 'viewing'])
      assertEquals(presence.every(request => request.peer_id === mutation_id && request.file_id === file_id), true)
    }
  } finally { await client.close(); await server.close() }
})
