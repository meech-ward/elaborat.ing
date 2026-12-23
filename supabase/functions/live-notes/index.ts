import 'jsr:@supabase/functions-js@2.108.2/edge-runtime.d.ts'
import { withSupabase } from 'npm:@supabase/server@1.6.0'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.108.2'
import { liveRequest, LiveError } from '../_shared/liveNotes.ts'
import { readBoundedBody } from '../_shared/readBoundedBody.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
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
    const bytes = await readBoundedBody(request, 8 * 1024 * 1024, 'The live request is too large.')
    const result = await liveRequest(JSON.parse(new TextDecoder().decode(bytes)), {
      userId: ctx.userClaims!.id, viaAgent: Boolean(ctx.jwtClaims?.client_id),
      rpc: rpc(scoped), serviceRpc: rpc(service),
      file: async (project, file) => {
        const { data, error } = await scoped.from('project_files').select('content, version, path').eq('project_id', project).eq('id', file).maybeSingle()
        if (error) throw error
        return data
      },
    })
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    const status = error instanceof LiveError ? error.status : code === '42501' ? 403 : code === 'PT429' ? 429 : code === '40001' || code === '55000' ? 409 : 400
    const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : 'The live edit could not be applied.'
    return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } })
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
