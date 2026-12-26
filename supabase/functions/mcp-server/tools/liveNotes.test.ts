import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1.0.19'
import { Client } from 'npm:@modelcontextprotocol/client@2.0.0'
import { type CallToolResult, InMemoryTransport, McpServer } from 'npm:@modelcontextprotocol/server@2.0.0'

import { registerLiveNotes } from './liveNotes.ts'
import { idFor } from './saveMerging.ts'
import type { ToolContext } from './types.ts'

// edit_note on a real McpServer through a real MCP client. The live-notes
// function is a stand-in here; live-notes/liveNotes.test.ts tests what it does
// with the passages.

const PROJECT = '71000000-0000-4000-8000-000000000001'
const FILE = '71000000-0000-4000-8000-000000000002'
const MUTATION = '71000000-0000-4000-8000-000000000004'
const EDITS = [{ expected: 'One.', insert: 'One. Agent.' }]
/** What MUTATION with these edits is known by. */
const SENT = await idFor(MUTATION, { path: 'note.md', edits: EDITS })

type Failure = { error: string; code: string; status: number }
type Save = { mutation_id: string; changes: { op: string; path: string; content: string; base_version: number }[] }

/** Calls edit_note where the live-notes function answers with `answer`, and records what it was sent and what was saved. */
async function editNote(
  args: Record<string, unknown>,
  answer: { version: number } | Failure,
  saved: { version: number; mutation_id: string }[] = [],
  /** What someone else saves just before each of the first saves here. */
  between: string[] = [],
  /** The text of each version. */
  texts: Record<number, string> = {}
) {
  const requests: unknown[] = []
  const saves: Save[] = []
  const supabase = {
    from(table: string) {
      const eq: Record<string, unknown> = {}
      const builder = {
        select: () => builder,
        eq: (key: string, value: unknown) => ((eq[key] = value), builder),
        maybeSingle: () => {
          if (table === 'file_versions') {
            assertEquals([eq.project_id, eq.file_id], [PROJECT, FILE])
            const content = texts[Number(eq.version)]
            return Promise.resolve({ data: content === undefined ? null : { content }, error: null })
          }
          assertEquals([table, eq.project_id], ['project_files', PROJECT])
          return Promise.resolve({ data: /^note\.mdx?$/.test(String(eq.path)) ? { id: FILE, content: 'One.\n\nTwo.\n', version: 3 } : null, error: null })
        },
        then: (resolve: (value: unknown) => void) => {
          assertEquals([table, eq.project_id], ['file_versions', PROJECT])
          resolve({ data: saved.filter((version) => version.mutation_id === eq.mutation_id), error: null })
        }
      }
      return builder
    },
    rpc(name: string, save: Save) {
      assertEquals(name, 'save_files')
      saves.push(save)
      const content = between[saves.length - 1]
      if (content !== undefined) {
        const conflicts = [{ path: 'note.md', base_version: save.changes[0].base_version, current: { id: FILE, version: 3 + saves.length, content } }]
        return Promise.resolve({ data: { status: 'conflict', project: { id: PROJECT, revision: 4 }, conflicts }, error: null })
      }
      return Promise.resolve({
        data: { status: 'saved', project: { id: PROJECT, revision: 4 }, changes: [{ op: 'put', path: 'note.md', id: FILE, version: 4 }] },
        error: null
      })
    },
    functions: {
      invoke(name: string, { body }: { body: unknown }) {
        assertEquals(name, 'live-notes')
        requests.push(body)
        if ('version' in answer) return Promise.resolve({ data: { status: 'applied', sequence: 9, ...answer }, error: null })
        const { status, ...failure } = answer
        const context = Response.json(failure, { status })
        return Promise.resolve({ data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { context }) })
      }
    }
  }
  const server = new McpServer({ name: 'test', version: '1.0.0' })
  registerLiveNotes(server, { supabase } as unknown as ToolContext)
  const client = new Client({ name: 'test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    const called = await client.callTool({ name: 'edit_note', arguments: { project_id: PROJECT, path: 'note.md', edits: EDITS, ...args } })
    return { result: called as CallToolResult, requests, saves }
  } finally {
    await client.close()
    await server.close()
  }
}
const said = ({ content: [first] }: CallToolResult) => (first.type === 'text' ? first.text : '')
const OFF = { error: 'Live editing is off for this project.', code: 'off', status: 409 }

Deno.test('edit_note sends its passages under one mutation id and returns the version they became', async () => {
  const { result, requests, saves } = await editNote({ mutation_id: MUTATION, label: 'Add a sentence' }, { version: 7 })
  assertEquals(requests, [{ action: 'edit', project_id: PROJECT, file_id: FILE, edits: EDITS, mutation_id: SENT, label: 'Add a sentence' }])
  assertEquals(result.structuredContent, { path: 'note.md', version: 7 })
  assertEquals(saves, [])
})

Deno.test('edit_note where live editing is off changes the saved file at the version it read, once', async () => {
  const { result, saves } = await editNote({ mutation_id: MUTATION }, OFF)
  assertEquals(saves, [
    {
      project_id: PROJECT,
      mutation_id: SENT,
      changes: [{ op: 'put', path: 'note.md', content: 'One. Agent.\n\nTwo.\n', base_version: 3 }]
    } as Save
  ])
  assertEquals(result.structuredContent, { path: 'note.md', version: 4 })
  for (const expected of ['Missing', '.']) {
    const refused = await editNote({ edits: [{ expected, insert: 'x' }] }, OFF)
    assertEquals([refused.result.isError, refused.saves], [true, []])
  }
})

Deno.test('edit_note sent again answers with the version it made, whether live editing is on or off now', async () => {
  for (const answer of [OFF, { version: 9 }]) {
    const retry = await editNote({ mutation_id: MUTATION }, answer, [{ version: 4, mutation_id: SENT }])
    assertEquals([retry.requests, retry.saves], [[], []])
    assertEquals(retry.result.structuredContent, { path: 'note.md', version: 4 })
  }
  // The same id with other edits is another change, not an answer about the first.
  const other = await editNote({ mutation_id: MUTATION, edits: [{ expected: 'Two.', insert: 'Three.' }] }, OFF, [{ version: 4, mutation_id: SENT }])
  assertEquals(other.saves[0].changes[0].content, 'One.\n\nThree.\n')
})

Deno.test('edit_note works on a server without the live-notes function, and beside others who save the note', async () => {
  const missing = { code: 'NOT_FOUND', message: 'Requested function was not found', status: 404 } as unknown as Failure
  const { result, saves } = await editNote({}, missing, [], ['Zero.\n\nOne.\n'])
  assertEquals(result.structuredContent, { path: 'note.md', version: 4 })
  assertEquals(saves.map((save) => save.changes[0].content), ['One. Agent.\n\nTwo.\n', 'Zero.\n\nOne. Agent.\n'])
  const gone = await editNote({}, OFF, [], ['Someone rewrote it.\n'])
  assert(gone.result.isError)
  assertEquals(gone.saves.length, 1)
})

Deno.test('edit_note says when the note will not render with the edit in it', async () => {
  const advice = ({ content }: CallToolResult) => content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).filter((text) => text.includes('will not render'))
  const edits = [{ expected: 'One.', insert: 'One <b.' }]
  // The whole text as it is now decides, with what people typed at the same time.
  const live = await editNote({ path: 'note.mdx', edits }, { version: 7 }, [], [], { 7: 'One <b.\n\nTwo and more.\n' })
  assertEquals(live.result.structuredContent, { path: 'note.mdx', version: 7 })
  assertStringIncludes(advice(live.result)[0], 'Saved, but note.mdx will not render. Invalid MDX:')
  const off = await editNote({ path: 'note.mdx', edits }, OFF)
  assertEquals(advice(off.result).length, 1)
  for (const [path, texts] of [['note.mdx', { 7: 'One. Agent.\n' }], ['note.mdx', {}], ['note.md', { 7: 'One <b.\n' }]] as const)
    assertEquals(advice((await editNote({ path, edits }, { version: 7 }, [], [], texts)).result), [])
})

Deno.test('edit_note passes on why an edit was refused, and saves nothing', async () => {
  const message = 'The passage changed or appears more than once. Read again and include more context.'
  const { result, saves } = await editNote({}, { error: message, code: 'passage', status: 409 })
  assert(result.isError)
  assertEquals([said(result), saves], [message, []])
})

Deno.test('edit_note changes notes only, and says so before asking anything', async () => {
  for (const path of ['drawing.excalidraw', 'drawing.excalidraw.md', 'flow.d2']) {
    const { result, requests } = await editNote({ path }, { version: 7 })
    assert(result.isError)
    assertStringIncludes(said(result), 'edit_note changes notes')
    assertEquals(requests, [])
  }
  assertStringIncludes(said((await editNote({ path: 'missing.md' }, { version: 7 })).result), 'No file at missing.md')
})
