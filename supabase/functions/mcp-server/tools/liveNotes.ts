import type { McpServer } from 'npm:@modelcontextprotocol/server@2.0.0'
import { z } from 'npm:zod@4.4.3'
import type { ToolContext } from './types.ts'
import { jsonResult, runtimeErrorResult } from './result.ts'
import { projectId, path, baseVersion } from './projects.ts'

/** The same authenticated validator used by the browser, never an admin client. */
export function registerLiveNotes(server: McpServer, { supabase }: ToolContext) {
  const call = async (body: Record<string, unknown>) => {
    const { data, error } = await supabase.functions.invoke('live-notes', { body })
    if (error) {
      const response = 'context' in error && error.context instanceof Response ? error.context : null
      const detail = z.object({ error: z.string() }).safeParse(await response?.json().catch(() => null))
      throw new Error(detail.success ? detail.data.error : error.message)
    }
    return data
  }
  const identify = async (project_id: string, path: string) => {
    const { data, error } = await supabase.from('project_files').select('id').eq('project_id', project_id).eq('path', path).maybeSingle()
    if (error) throw error
    if (!data) throw new Error('The note is unavailable. Use list_files to find its current path.')
    return data.id as string
  }
  const keys = { project_id: projectId, file_id: z.uuid(), session_id: z.uuid() }
  const presence = async (input: { project_id: string; file_id: string; session_id: string; peer_id: string; activity: string }) => {
    const { data, error } = await supabase.rpc('touch_live_note_presence', input)
    if (error) throw error
    return data
  }
  server.registerTool('set_live_note_presence', {
    description: 'Show that this agent is viewing or editing a live note, without sending any document content. Reuse a stable peer_id for this work. Editing expires after 8 seconds; viewing after 45 seconds. Send left when done. Names and agent identity come from the authenticated account.',
    inputSchema: z.object({ ...keys, peer_id: z.uuid(), activity: z.enum(['viewing', 'editing', 'left']) }),
    annotations: { title: 'Show document activity', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async input => {
    try { return jsonResult(await presence(input)) }
    catch (error) { return runtimeErrorResult(error) }
  })
  server.registerTool('read_live_note', {
    description: 'Read the current shared Markdown source, including edits not yet checkpointed as a file version. Returns file_id, session_id and sequence for guarded passage edits. If inactive, returns the saved file instead.',
    inputSchema: z.object({ project_id: projectId, path }),
    annotations: { title: 'Read live note', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ project_id, path }) => {
    try { return jsonResult(await call({ action: 'read_text', project_id, file_id: await identify(project_id, path) })) }
    catch (error) { return runtimeErrorResult(error) }
  })
  server.registerTool('start_live_note', {
    description: 'Start shared editing of an existing Markdown note at its exact saved base_version, or join its existing live session. Returns current shared source and its session and sequence. Ordinary whole-file saves are blocked until the person finishes live editing.',
    inputSchema: z.object({ project_id: projectId, path, base_version: baseVersion }),
    annotations: { title: 'Start live editing', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ project_id, path, base_version }) => {
    try {
      const file_id = await identify(project_id, path)
      await call({ action: 'start', project_id, file_id, base_version })
      return jsonResult(await call({ action: 'read_text', project_id, file_id }))
    } catch (error) { return runtimeErrorResult(error) }
  })
  server.registerTool('edit_live_note', {
    description: 'Replace exact unique passages in a live note. Each expected passage must still occur once; unrelated concurrent edits may move it. Include surrounding context for insertions or ambiguous text. Changed or overlapping passages are refused atomically. Reuse mutation_id with identical arguments after an uncertain response. Checkpoint after a completed edit, not per token.',
    inputSchema: z.object({ ...keys, mutation_id: z.uuid(), base_sequence: z.number().int().nonnegative(),
      edits: z.array(z.object({ expected: z.string().max(2_097_152), insert: z.string().max(2_097_152) })).min(1).max(64),
      label: z.string().max(160).optional().describe('Short description shown in live activity.'), }),
    annotations: { title: 'Edit live passage', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async input => {
    const activity = { project_id: input.project_id, file_id: input.file_id, session_id: input.session_id, peer_id: input.mutation_id }
    try {
      await presence({ ...activity, activity: 'editing' })
      return jsonResult(await call({ action: 'edit', ...input }))
    } catch (error) { return runtimeErrorResult(error) }
    finally { await presence({ ...activity, activity: 'viewing' }).catch(() => {}) }
  })
  server.registerTool('checkpoint_live_note', {
    description: 'Save the current live source as an ordinary file revision for history, search and export. Identical content adds no revision. Live editing stays open. Call once after a completed group of passage edits.',
    inputSchema: z.object(keys),
    annotations: { title: 'Save live checkpoint', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async input => {
    try { return jsonResult(await call({ action: 'checkpoint', ...input })) }
    catch (error) { return runtimeErrorResult(error) }
  })
}
