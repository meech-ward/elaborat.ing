import 'jsr:@supabase/functions-js@2.108.2/edge-runtime.d.ts'
import { withSupabase } from 'npm:@supabase/server@1.6.0'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.108.2'
import { LiveError, liveFailure, liveRequest } from '../_shared/liveNotes.ts'
import { isDecision, liveDecision } from '../_shared/liveReviews.ts'
import { readBoundedBody } from '../_shared/readBoundedBody.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
/** One update of 3 MiB in base64, and its envelope. */
const MAX_BODY = 5 * 1024 * 1024
const TOO_LARGE = 'The live request is too large.'

async function readRequest(request: Request): Promise<unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBoundedBody(request, MAX_BODY, TOO_LARGE)))
  } catch (error) {
    if (error instanceof Error && error.message === TOO_LARGE) throw new LiveError('too-large', TOO_LARGE, 413)
    throw new LiveError('invalid', 'The live note request is malformed.', 400)
  }
}

const handler = withSupabase({ auth: 'user' }, async (request, ctx) => {
  if (request.method !== 'POST') return new Response('Expected POST', { status: 405 })
  const scoped: SupabaseClient = ctx.supabase
  const service: SupabaseClient = ctx.supabaseAdmin
  const rpc = (client: SupabaseClient) => async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await client.rpc(name, args)
    if (error) throw error
    return data
  }
  try {
    const body = await readRequest(request)
    const result = await (isDecision(body) ? liveDecision : liveRequest)(body, {
      userId: ctx.userClaims!.id,
      agentClientId: (ctx.jwtClaims?.client_id as string | undefined) || null,
      rpc: rpc(scoped),
      serviceRpc: rpc(service),
      file: async (project, file) => {
        const { data, error } = await scoped.from('project_files').select('content, version').eq('project_id', project).eq('id', file).maybeSingle()
        if (error) throw error
        return data
      },
      version: async (project, file, version) => {
        // The version of someone's typing takes newer text and a newer number: the one that had this number has its text.
        const { data, error } = await scoped
          .from('file_versions')
          .select('version, first_version, content')
          .eq('project_id', project)
          .eq('file_id', file)
          .gte('version', version)
          .order('version')
          .limit(1)
          .maybeSingle()
        if (error) throw error
        return data && (data.first_version ?? data.version) <= version ? { version: data.version, content: data.content } : null
      },
    })
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const { code, message, status } = liveFailure(error)
    // Never the note's text: only what failed.
    if (code === 'failed')
      console.error('A live note request failed', { code: (error as { code?: string })?.code ?? null, message: (error as Error)?.message ?? null })
    return Response.json({ error: message, code }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
})
export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors })
    const response = await handler(request)
    for (const [key, value] of Object.entries(cors)) response.headers.set(key, value)
    return response
  },
}
