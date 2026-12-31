import 'jsr:@supabase/functions-js@2.108.2/edge-runtime.d.ts'

import { createMcpHandler, McpServer } from 'npm:@modelcontextprotocol/server@2.3.1'
import { pipeline } from 'npm:@supabase/middleware@0.5.0'
import {
  withOAuthProtectedResource,
  withSupabase,
  type SupabaseContext,
} from 'npm:@supabase/server@1.6.0'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.108.2'

import { boundedRequest } from '../_shared/boundedRequest.ts'
import { postToCallback } from '../_shared/callbacks.ts'
import { lazyEmbedder, type ModelSession } from '../_shared/embedder.ts'
import { FILE_FORMAT_INSTRUCTIONS } from '../_shared/fileFormats.ts'
import { EVENT_CAPABILITIES, type EventsContext, registerEvents } from './events.ts'
import { registerTools, type ToolContext } from './tools/index.ts'
import { embedViewEnabled } from './tools/panel.ts'
import { limitToolCalls, MAX_INPUT_ELEMENTS, MAX_REQUEST_BYTES, REQUEST_TOO_LARGE } from './tools/limits.ts'

// An MCP server as a single Supabase Edge Function, composed as a pipeline:
//
//   withOAuthProtectedResource  OAuth discovery for external MCP clients. Runs
//                               before the auth gate so unauthenticated clients
//                               can fetch the RFC 9728 metadata, and adds the
//                               WWW-Authenticate challenge to the gate's 401.
//   withSupabase                Verifies the user access token and builds an
//                               RLS-scoped client, so both embedded product
//                               agents and external OAuth clients act as the
//                               signed-in user.
//   handleMcp                   MCP transport and tools (./tools/index.ts),
//                               and MCP Events (./events.ts).
//
// On Supabase Edge Functions the public URLs in the OAuth metadata are derived
// automatically, locally and hosted. Off Edge Functions, pass `resourceServer`
// and `authorizationServer` to withOAuthProtectedResource.

function readTextEnv(name: string, fallback: string): string {
  return Deno.env.get(name)?.trim() || fallback
}

// A self-hosted copy can name and describe itself with these function secrets.
const SERVER_NAME = readTextEnv('MCP_SERVER_NAME', 'elaborat.ing')
const SERVER_DESCRIPTION = readTextEnv(
  'MCP_SERVER_DESCRIPTION',
  "Read, write and search the notes, drawings and diagrams in the user's elaborat.ing projects, and work through the comments people leave on them."
)

const SERVER_INSTRUCTIONS =
  `${SERVER_DESCRIPTION} ` +
  "Tools use the signed-in user's project access. " +
  'Find project ids with list_projects and paths with list_files. Before replacing, moving or deleting a file, read_file and pass its current version as base_version. ' +
  'On a conflict or after a user saves in a chat card, re-read before changing the file. Merge conflicts against the latest version. ' +
  'People may be typing in a note at any time, and both sides keep their changes. To change part of an existing note, prefer edit_note with exact passages over write_file. ' +
  'When a result lists a note under merged, others changed it meanwhile and their changes were kept: read_file again before changing it once more. ' +
  'Before set_project_categories, read list_project_categories and preserve assignments the user did not ask to remove. ' +
  // How elaborat.ing files are written, so what agents create renders in the
  // app; the in-app assistant's instructions use the same text.
  FILE_FORMAT_INSTRUCTIONS +
  'Use show_file to display a file and preview_component for a component draft. ' +
  'To inspect drawing or D2 pixels, use get_file_preview; show_file displays to the user. Saves prepare previews in the background. If pending, wait for retry_after; reads do not start rendering. ' +
  // A model's one big tool call shows nothing until it is done; draw and
  // append_to_note saves show in the app, and in its panel beside the chat,
  // as they land. Each call costs the model seconds whatever its size, and
  // the app sketches a drawing's new elements in turn, so a draw call adds
  // several shapes.
  'For live writing in elaborat.ing or its panel, use draw in groups of about 4 to 10 related elements, or append_to_note one section per call, keeping blocks whole. ' +
  'These tools only append; to change or remove existing content, use edit_note for passages of a note and write_file with base_version for anything else. ' +
  'For live creation in chat, use create_and_show; for changes, update_and_show with base_version. ' +
  'Use write_file for quiet replacements and save_files for related atomic changes. ' +
  'For requested comment work, list_comments with ask_agent true. Use reply_comment for project threads and answer_link_comment for owner-requested link threads; include the saved version after changes. Leave resolution to the user unless asked.'

// open_panel and the app beside the chat (tools/panel.ts): on unless the
// function secret EMBED_VIEW_ENABLED is `false`.
const EMBED_VIEW = embedViewEnabled()

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
}

function createServer(context: ToolContext, events: EventsContext): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, description: SERVER_DESCRIPTION, version: '1.0.0' },
    { instructions: SERVER_INSTRUCTIONS, capabilities: EVENT_CAPABILITIES, maxToolInputElements: MAX_INPUT_ELEMENTS }
  )

  // Counts each tool call against the user's limit before the tool runs.
  limitToolCalls(server, context)
  registerTools(server, context, { embedView: EMBED_VIEW })
  registerEvents(server, events)
  return server
}

// The Edge Runtime's built-in models, for the search tool. Its type file
// declares this global, but `deno check` does not apply global declarations
// from a remote module, so the one call used here is declared locally.
declare const Supabase: { ai: { Session: new (model: string) => ModelSession } }
// Loaded on the first search, not at boot: a failed load at boot stopped the
// worker along with whatever request it was serving.
const embed = lazyEmbedder(() => new Supabase.ai.Session('gte-small'))

async function handleMcp(request: Request, ctx: SupabaseContext): Promise<Response> {
  // The server and its tools are bound to this caller for exactly one request.
  const clientId = ctx.jwtClaims?.client_id
  const admin: SupabaseClient = ctx.supabaseAdmin
  const handler = createMcpHandler(
    () =>
      createServer(
        {
          supabase: ctx.supabase,
          // auth: 'user' guarantees both claim shapes before this handler runs.
          userClaims: ctx.userClaims!,
          jwtClaims: ctx.jwtClaims!,
          embed,
        },
        {
          userId: ctx.userClaims!.id,
          clientId: typeof clientId === 'string' && clientId !== '' ? clientId : null,
          countCall: () => ctx.supabase.rpc('count_tool_call'),
          // A local change to the block: only the service role writes
          // subscriptions (events.sql), so one is saved only after this server
          // has checked the caller and heard its callback answer the challenge.
          rpc: (fn, args) => admin.rpc(fn, args),
          post: postToCallback,
        }
      ),
    { maxRequestBodySize: MAX_REQUEST_BYTES, onerror: (error) => console.error('MCP request failed', error) }
  )

  const bounded = await boundedRequest(request, MAX_REQUEST_BYTES, REQUEST_TOO_LARGE)
  return bounded instanceof Response ? bounded : handler.fetch(bounded)
}

// The handler is passed inline so TypeScript infers its context from the entries.
// Passing `handleMcp` directly collapses the inferred context to `object`.
Deno.serve(
  pipeline(
    [withOAuthProtectedResource(), withSupabase({ auth: 'user', cors: { headers: CORS_HEADERS } })],
    (request, ctx) => handleMcp(request, ctx)
  )
)
