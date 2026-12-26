import type { McpServer } from 'npm:@modelcontextprotocol/server@2.0.0'
import { z } from 'npm:zod@4.4.3'

import { applyChanges, findLiveEdits } from '../../../../shared/text-merge.ts'
import { noteSyntaxProblems, withSyntaxAdvice } from './noteSyntax.ts'
import { mutationId, path, projectId } from './projects.ts'
import { errorResult, jsonResult, runtimeErrorResult } from './result.ts'
import { idFor, isNote, saveClient } from './saveMerging.ts'
import type { ToolContext } from './types.ts'

// edit_note: changes passages of a note where they stand now, so an agent and
// people can work in one note at the same time. The live-notes function finds
// each passage in the text as it is at that moment, with what people typed a
// second ago. It gets the agent's own token: the function and the database
// check the person's access and show the edit as the agent's. Where live
// editing is off, or the server has no such function, the same passages are
// changed in the saved file.

const failureSchema = z.object({ error: z.string(), code: z.string() })
const passage = z.string().max(2_097_152)
/** How often one call changes the saved file again when others save it at the same time. */
const ATTEMPTS = 5

export function registerLiveNotes(server: McpServer, { supabase }: ToolContext): void {
  server.registerTool(
    'edit_note',
    {
      title: 'Edit note',
      description:
        'Change exact passages of a note (.md or .mdx) while people may be typing in it. ' +
        'Each expected passage must occur exactly once in the current text; edits elsewhere in the note do not matter. ' +
        'To insert, expect the text beside the place and repeat it with the addition. ' +
        'If any passage changed or is ambiguous, nothing is saved. ' +
        "Every call saves one version, and people with the note open see it arrive as the agent's. Returns the new version.",
      inputSchema: z.object({
        project_id: projectId,
        path: path.describe('The note, such as notes/plan.mdx.'),
        edits: z
          .array(
            z.object({
              expected: passage.describe('Text that occurs exactly once in the note. Empty only when the note is empty.'),
              insert: passage.describe('The text that replaces it. Empty removes it.')
            })
          )
          .min(1)
          .max(64),
        label: z.string().max(160).optional().describe('What this change does, in a few words. People with the note open see it.'),
        mutation_id: mutationId
      }),
      annotations: { title: 'Edit note', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    async ({ project_id, path, edits, label, mutation_id }) => {
      if (!isNote(path))
        return errorResult('edit_note changes notes (.md or .mdx). To change another file, read it and use write_file with base_version.')
      try {
        const { data: file, error } = await supabase
          .from('project_files')
          .select('id, content, version')
          .eq('project_id', project_id)
          .eq('path', path)
          .maybeSingle()
        if (error) throw error
        if (!file) return errorResult(`No file at ${path} in this project. Use list_files to see what exists.`)
        const client = saveClient(supabase, project_id)
        /** The version an edit made, and why the note will not render now. A text that cannot be read is not checked. */
        const saved = async (version: number, content?: string) => {
          const text = /\.mdx$/i.test(path) ? (content ?? (await client.textAt(file.id, version).catch(() => null))) : null
          return withSyntaxAdvice(jsonResult({ path, version }), text === null ? [] : noteSyntaxProblems([{ path, content: text }]))
        }
        // A call that saved and is sent again, also when live editing was switched on or off in between.
        const mutation = mutation_id ? await idFor(mutation_id, { path, edits }) : crypto.randomUUID()
        const [earlier] = mutation_id ? await client.savedBy(mutation) : []
        if (earlier) return await saved(earlier.version)
        const body = { action: 'edit', project_id, file_id: file.id, edits, mutation_id: mutation, ...(label ? { label } : {}) }
        const { data: edited, error: refused } = await supabase.functions.invoke('live-notes', { body })
        if (!refused) return await saved(edited.version)
        const response = 'context' in refused && refused.context instanceof Response ? refused.context : null
        const failure = failureSchema.safeParse(await response?.json().catch(() => null))
        if (!failure.success && response?.status !== 404) throw refused
        if (failure.success && failure.data.code !== 'off') return errorResult(failure.data.error)

        // Live editing is off here: the same edits to the saved file, with write_file's version check.
        let current = { content: String(file.content ?? ''), version: Number(file.version) }
        for (let attempt = 1; ; attempt++) {
          let content: string
          try {
            content = applyChanges(current.content, findLiveEdits(current.content, edits))
          } catch (error) {
            return errorResult(error instanceof Error ? error.message : String(error))
          }
          const answer = await client.save(mutation, [{ op: 'put', path, content, base_version: current.version }])
          if (answer.status === 'saved') return await saved(Number(answer.changes[0]?.version), content)
          // Someone saved it in between. The passages are looked for in what they saved.
          const theirs = answer.conflicts[0]?.current
          if (!theirs || attempt === ATTEMPTS) return jsonResult(answer)
          current = theirs
        }
      } catch (error) {
        return runtimeErrorResult(error)
      }
    }
  )
}
