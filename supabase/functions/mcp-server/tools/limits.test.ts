import { assert, assertEquals } from 'jsr:@std/assert@1.0.19'
import { Client } from 'npm:@modelcontextprotocol/client@2.3.1'
import { type CallToolResult, createMcpHandler, InMemoryTransport, McpServer } from 'npm:@modelcontextprotocol/server@2.3.1'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.108.2'

import { boundedRequest } from '../../_shared/boundedRequest.ts'
import { registerTools, type ToolContext } from './index.ts'
import { limitToolCalls, MAX_INPUT_ELEMENTS, MAX_REQUEST_BYTES, REQUEST_TOO_LARGE } from './limits.ts'

// The server wraps every tool so that a call first counts against the user's
// limit in the database. The Supabase client is a stand-in that records rpc
// names and answers each with `answers[name]`.

const PROJECT = '6f1c2d3e-4b5a-4c6d-8e7f-901a2b3c4d5e'
const LIMITED = {
  data: null,
  error: {
    code: 'PT429',
    message: 'You have reached the limit of 300 agent tool calls a minute. Try again in 42 seconds.',
    details: 'tool_calls_per_minute',
    hint: null,
  },
}

type Answer = { data: unknown; error: unknown }

async function callTool(name: string, args: Record<string, unknown>, answers: Record<string, Answer> = {}) {
  const rpcs: string[] = []
  const supabase = {
    rpc(rpcName: string) {
      rpcs.push(rpcName)
      return Promise.resolve(answers[rpcName] ?? { data: null, error: null })
    },
  } as unknown as SupabaseClient
  const context = { supabase, userClaims: { id: 'user' }, jwtClaims: {} } as unknown as ToolContext
  const server = new McpServer({ name: 'test', version: '1.0.0' })
  limitToolCalls(server, context)
  registerTools(server, context)
  const client = new Client({ name: 'test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    return { result: (await client.callTool({ name, arguments: args })) as CallToolResult, rpcs }
  } finally {
    await client.close()
    await server.close()
  }
}

const text = (result: CallToolResult) => {
  const [content] = result.content
  return content.type === 'text' ? content.text : ''
}

Deno.test('a tool call is counted before the tool runs', async () => {
  const { result, rpcs } = await callTool('list_projects', {}, { list_projects: { data: [], error: null } })
  assert(!result.isError, JSON.stringify(result))
  assertEquals(rpcs, ['count_tool_call', 'list_projects'])
})

Deno.test('over the limit, the tool does not run and the message comes back as is', async () => {
  const { result, rpcs } = await callTool('list_projects', {}, { count_tool_call: LIMITED })
  assertEquals(result.isError, true)
  assertEquals(text(result), LIMITED.error.message)
  assertEquals(rpcs, ['count_tool_call'])
})

Deno.test('when counting fails for another reason, the tool still runs', async () => {
  const missing = { data: null, error: { code: 'PGRST202', message: 'Could not find the function', details: null, hint: null } }
  const { result, rpcs } = await callTool('list_projects', {}, { count_tool_call: missing, list_projects: { data: [], error: null } })
  assert(!result.isError, JSON.stringify(result))
  assertEquals(rpcs, ['count_tool_call', 'list_projects'])
})

Deno.test('a call with invalid arguments is refused before it is counted', async () => {
  const { result, rpcs } = await callTool('list_members', { project_id: 'not an id' })
  assertEquals(result.isError, true)
  assertEquals(rpcs, [])
})

Deno.test("a limit reached inside a tool, such as saves a minute, comes back as is", async () => {
  const saves = { ...LIMITED, error: { ...LIMITED.error, message: 'You have reached the limit of 300 saves a minute. Try again in 5 seconds.' } }
  const { result } = await callTool('write_file', { project_id: PROJECT, path: 'a.md', content: 'x' }, { save_files: saves })
  assertEquals(result.isError, true)
  assertEquals(text(result), saves.error.message)
})

/** One tool call over HTTP, as raw JSON, with the limits index.ts sets. */
async function post(name: string, args: string) {
  const rpcs: string[] = []
  const supabase = {
    rpc(rpcName: string) {
      rpcs.push(rpcName)
      return Promise.resolve({ data: { status: 'ok', changes: [] }, error: null })
    },
  } as unknown as SupabaseClient
  const context = { supabase, userClaims: { id: 'user' }, jwtClaims: {} } as unknown as ToolContext
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'test', version: '1.0.0' }, { maxToolInputElements: MAX_INPUT_ELEMENTS })
      registerTools(server, context)
      return server
    },
    { maxRequestBodySize: MAX_REQUEST_BYTES }
  )
  const request = new Request('https://site.test/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${name}","arguments":${args}}}`,
  })
  const bounded = await boundedRequest(request, MAX_REQUEST_BYTES, REQUEST_TOO_LARGE)
  const response = bounded instanceof Response ? bounded : await handler.fetch(bounded)
  return { status: response.status, answer: await response.text(), rpcs }
}

Deno.test('the largest file is saved, also when every character is escaped', async () => {
  // Accented letters, 2 bytes each in the file and 6 in the request: almost 2 MiB of text.
  const escaped = '\\u00e9'.repeat(1_048_000)
  const { status, answer, rpcs } = await post('write_file', `{"project_id":"${PROJECT}","path":"a.md","content":"${escaped}"}`)
  assertEquals(status, 200)
  assert(!answer.includes('"isError":true'), answer.slice(0, 300))
  assertEquals(rpcs, ['save_files'])
})

Deno.test('save_files takes as many changes as the database does', async () => {
  const changes = Array.from({ length: 4096 }, (_, i) => `{"op":"put","path":"${i}.md","content":"x","base_version":1}`).join(',')
  const { answer, rpcs } = await post('save_files', `{"project_id":"${PROJECT}","changes":[${changes}]}`)
  assert(!answer.includes('"isError":true'), answer.slice(0, 300))
  assertEquals(rpcs, ['save_files'])
})

Deno.test('a call with too many list items is refused before they are checked', async () => {
  const points = '0,'.repeat(MAX_INPUT_ELEMENTS) + '0'
  const { answer, rpcs } = await post('draw', `{"project_id":"${PROJECT}","path":"a.excalidraw","elements":[{"id":"a","type":"line","x":0,"y":0,"points":[${points}]}]}`)
  assert(answer.includes('"isError":true') && answer.includes('100000'), answer.slice(0, 300))
  // One message for the call, not one for each of the numbers.
  assert(answer.length < 1000, `${answer.length} characters`)
  assertEquals(rpcs, [])
})

Deno.test('a request over the size limit is refused', async () => {
  const { status, answer, rpcs } = await post('write_file', `{"project_id":"${PROJECT}","path":"a.md","content":"${'x'.repeat(MAX_REQUEST_BYTES)}"}`)
  assertEquals(status, 413)
  assertEquals(JSON.parse(answer).error.message, 'The request is larger than 6 MiB. Save fewer files in one call.')
  assertEquals(rpcs, [])
})
