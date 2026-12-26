import type { CallToolResult, McpServer } from 'npm:@modelcontextprotocol/server@2.0.0'
import { z } from 'npm:zod@4.4.3'

import { noteSyntaxProblems, withSyntaxAdvice } from './noteSyntax.ts'
import { completeFile, DrawError } from './drawingCompletion.ts'
import { errorResult, jsonResult, runtimeErrorResult } from './result.ts'
import { type Change, isNote, saveClient, saveMerging, textsNow } from './saveMerging.ts'
import type { ToolContext } from './types.ts'

// Tools for working in the signed-in user's projects. Every call goes through
// the database functions the app itself uses, as this user, so RLS and the
// database's rules apply: agents can archive a project but never permanently
// delete one, and cannot accept invitations on the user's behalf.

export const projectId = z.uuid().describe('The project id.')
export const path = z
  .string()
  .min(1)
  .describe('A path inside the project, such as notes/plan.md. No leading slash.')
export const baseVersion = z
  .number()
  .int()
  .positive()
  .describe('The expected current file version. A different saved version causes a conflict.')
export const mutationId = z
  .uuid()
  .optional()
  .describe('Optional id for this change. Reusing the same id deduplicates retries.')

/**
 * Lets the show_file view call a tool through the host (MCP Apps
 * `tools/call`): the spec's visibility, which is also its default, and
 * ChatGPT's older flag for the same thing.
 */
export const VIEW_CALLABLE = { ui: { visibility: ['model', 'app'] }, 'openai/widgetAccessible': true }

type Rpc = (name: string, args?: Record<string, unknown>, listKey?: string) => Promise<CallToolResult>

/** Who saved a file's current version, as list_file_authors returns it. */
type FileAuthor = {
  path: string
  version: number
  author: { email: string | null; name?: string | null } | null
  via_agent: boolean
  agent: string | null
}

/** Who saved a version, in words: the person, or the agent that saved it for them ("Claude for Ada"). */
function changedBy({ author, via_agent, agent }: FileAuthor) {
  const person = author?.name || author?.email || null
  if (!via_agent) return { changed_by: person }
  return { changed_by: `${agent || 'An agent'} for ${person ?? 'a deleted account'}`, via_agent: true }
}

// MCP structured results must be objects, so list results are wrapped under a key.
function rpcCaller({ supabase }: ToolContext): Rpc {
  return async (name, args, listKey) => {
    try {
      const { data, error } = await supabase.rpc(name, args)
      if (error) throw error
      return jsonResult(listKey ? { [listKey]: data } : data)
    } catch (error) {
      return runtimeErrorResult(error)
    }
  }
}

export function registerProjectTools(server: McpServer, context: ToolContext): void {
  const rpc = rpcCaller(context)
  const { supabase } = context

  /** Saves, and says which of the notes in it (`written`) will not render: a save is never refused for that. */
  const save = async (id: string, changes: Change[], mutation?: string, written: { path: string; content: string }[] = []) => {
    try {
      const saved = await saveMerging(saveClient(supabase, id), changes, mutation)
      if (saved?.status !== 'saved') return jsonResult(saved)
      const problems = noteSyntaxProblems(await textsNow(supabase, id, saved.merged ?? [], written))
      return problems.length ? withSyntaxAdvice(jsonResult({ ...saved, syntax_errors: problems }), problems) : jsonResult(saved)
    } catch (error) {
      return runtimeErrorResult(error)
    }
  }

  server.registerTool(
    'list_projects',
    {
      description:
        "List the projects the user can read: their own and ones shared with them. Each has an id, title, revision, archived_at and the user's role.",
      annotations: { title: 'List projects', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    () => rpc('list_projects', undefined, 'projects')
  )

  server.registerTool(
    'list_files',
    {
      description:
        'List the files and folders in a project, with each file version and who saved it (changed_by; via_agent when ' +
        'an agent saved it for them, named like "Claude for Ada"). Does not return file contents.',
      inputSchema: z.object({ project_id: projectId }),
      annotations: { title: 'List files', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ project_id }) => {
      try {
        const [files, folders, authors] = await Promise.all([
          supabase
            .from('project_files')
            .select('path, kind, asset, version, updated_at')
            .eq('project_id', project_id)
            .order('path'),
          supabase.from('project_folders').select('path').eq('project_id', project_id).order('path'),
          supabase.rpc('list_file_authors', { project_id }),
        ])
        if (files.error) throw files.error
        if (folders.error) throw folders.error
        // Who saved each version is extra: a server without it still lists the files.
        const saved = new Map(((authors.error ? null : authors.data) as FileAuthor[] | null ?? []).map((entry) => [entry.path, entry]))
        return jsonResult({
          files: (files.data as { path: string; version: number }[]).map((file) => {
            const author = saved.get(file.path)
            return author && author.version === file.version ? { ...file, ...changedBy(author) } : file
          }),
          folders: folders.data.map((folder) => folder.path),
        })
      } catch (error) {
        return runtimeErrorResult(error)
      }
    }
  )

  server.registerTool(
    'read_file',
    {
      description:
        'Read a file: text content or image metadata, and its version. In a note people are typing in, this includes what they typed so far. Image bytes are not returned.',
      inputSchema: z.object({ project_id: projectId, path }),
      annotations: { title: 'Read file', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      // update_and_show's card reads the file as saved before the change, to show what stays.
      _meta: VIEW_CALLABLE,
    },
    async ({ project_id, path }) => {
      try {
        const read = async () => {
          const { data, error } = await supabase
            .from('project_files')
            .select('id, path, content, kind, asset, version, updated_at')
            .eq('project_id', project_id)
            .eq('path', path)
            .maybeSingle()
          if (error) throw error
          return data
        }
        let data = await read()
        if (data && isNote(path)) {
          // What people typed a moment ago is saved as a version first, so this is the text they see.
          // Reading works without it: the text is then at most two minutes old.
          const { data: saved } = await supabase.rpc('save_live_note', { project_id, file_id: data.id })
          if (saved && saved.version !== data.version) data = await read()
        }
        if (!data) return errorResult(`No file at ${path} in this project. Use list_files to see what exists.`)
        const { id: _id, ...file } = data
        if (file.kind === 'image') {
          const { content: _content, ...metadata } = file
          return jsonResult(metadata)
        }
        return jsonResult(file)
      } catch (error) {
        return runtimeErrorResult(error)
      }
    }
  )

  server.registerTool(
    'create_project',
    {
      description: 'Create a new project owned by the user.',
      inputSchema: z.object({ title: z.string().min(1).max(160).describe('The project title.') }),
      annotations: { title: 'Create project', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ title }) => rpc('create_project', { project_id: crypto.randomUUID(), title })
  )

  server.registerTool(
    'rename_project',
    {
      description: 'Change a project title. Needs editor access.',
      inputSchema: z.object({ project_id: projectId, title: z.string().min(1).max(160) }),
      annotations: { title: 'Rename project', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id, title }) => rpc('rename_project', { project_id, title })
  )

  server.registerTool(
    'write_file',
    {
      description:
        'Create or replace one text file. Existing image files cannot be overwritten as text. ' +
        'An omitted base_version creates a new file; replacing an existing file requires its current version. ' +
        'A stale base_version returns a conflict without saving changes. ' +
        'The exception is a note people are typing in: what they changed since base_version is kept beside the new content, ' +
        'merged in the result names the note, and only a passage changed on both sides is a conflict.',
      inputSchema: z.object({
        project_id: projectId,
        path,
        content: z.string().describe('The complete new file content.'),
        base_version: baseVersion.optional(),
        mutation_id: mutationId,
      }),
      annotations: { title: 'Write file', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      // The show_file card saves an edited note with this tool.
      _meta: VIEW_CALLABLE,
    },
    ({ project_id, path, content, base_version, mutation_id }) => {
      let saved: string
      try {
        // A drawing's elements in draw's short form are saved completed.
        saved = completeFile(path, content)
      } catch (error) {
        return error instanceof DrawError ? errorResult(error.message) : runtimeErrorResult(error)
      }
      return save(project_id, [{ op: 'put', path, content: saved, base_version }], mutation_id, [{ path, content: saved }])
    }
  )

  server.registerTool(
    'save_files',
    {
      description:
        'Apply several changes to a project at once. Either every change is saved or none is. ' +
        'Each change is {"op":"put","path","content","base_version"?}, {"op":"delete","path","base_version"}, ' +
        '{"op":"move","path","to","base_version"}, {"op":"mkdir","path"} or {"op":"rmdir","path"}. ' +
        'Related files, such as a D2 diagram and its generated canvas, can change in the same atomic save. ' +
        'A stale base_version is a conflict. In a note people are typing in, what they changed since base_version is kept instead, and merged names the note.',
      inputSchema: z.object({
        project_id: projectId,
        changes: z
          .array(
            z.discriminatedUnion('op', [
              z.object({ op: z.literal('put'), path, content: z.string(), base_version: baseVersion.optional() }),
              z.object({ op: z.literal('delete'), path, base_version: baseVersion }),
              z.object({ op: z.literal('move'), path, to: path, base_version: baseVersion }),
              z.object({ op: z.literal('mkdir'), path }),
              z.object({ op: z.literal('rmdir'), path }),
            ])
          )
          .min(1)
          .max(4096),
        mutation_id: mutationId,
      }),
      annotations: { title: 'Save files', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id, changes, mutation_id }) => {
      const completed: typeof changes = []
      for (const change of changes) {
        try {
          // A drawing put in draw's short form is saved completed, as write_file saves it.
          completed.push(change.op === 'put' ? { ...change, content: completeFile(change.path, change.content) } : change)
        } catch (error) {
          return error instanceof DrawError ? errorResult(`${change.path}: ${error.message}`) : runtimeErrorResult(error)
        }
      }
      return save(project_id, completed, mutation_id, completed.flatMap((change) => (change.op === 'put' ? [change] : [])))
    }
  )

  server.registerTool(
    'move_file',
    {
      description: 'Move or rename a file at its current version. A stale base_version returns a conflict without moving it. A note people are typing in moves with what they typed.',
      inputSchema: z.object({ project_id: projectId, path, to: path, base_version: baseVersion, mutation_id: mutationId }),
      annotations: { title: 'Move file', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id, path, to, base_version, mutation_id }) =>
      save(project_id, [{ op: 'move', path, to, base_version }], mutation_id)
  )

  server.registerTool(
    'delete_file',
    {
      description:
        'Delete a file at its current version. Its history is kept, so a person can restore it. A stale base_version returns a conflict without deleting it.',
      inputSchema: z.object({ project_id: projectId, path, base_version: baseVersion, mutation_id: mutationId }),
      annotations: { title: 'Delete file', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id, path, base_version, mutation_id }) =>
      save(project_id, [{ op: 'delete', path, base_version }], mutation_id)
  )

  server.registerTool(
    'create_folder',
    {
      description: 'Create an empty folder. Folders that contain files exist without this.',
      inputSchema: z.object({ project_id: projectId, path, mutation_id: mutationId }),
      annotations: { title: 'Create folder', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id, path, mutation_id }) => save(project_id, [{ op: 'mkdir', path }], mutation_id)
  )

  server.registerTool(
    'archive_project',
    {
      description:
        'Archive a project, making it read-only until unarchived. This is how an agent removes a project; only the user can permanently delete one, in the app.',
      inputSchema: z.object({ project_id: projectId }),
      annotations: { title: 'Archive project', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id }) => rpc('archive_project', { project_id })
  )

  server.registerTool(
    'unarchive_project',
    {
      description: 'Unarchive a project so it can be changed again.',
      inputSchema: z.object({ project_id: projectId }),
      annotations: { title: 'Unarchive project', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id }) => rpc('unarchive_project', { project_id })
  )

  server.registerTool(
    'share_project',
    {
      description:
        "Invite another account to one of the user's own projects, change their role, or remove them (role null). " +
        'An invitation grants nothing until that person accepts it in the app.',
      inputSchema: z.object({
        project_id: projectId,
        member_id: z.uuid().describe("The other person's account id."),
        role: z.enum(['viewer', 'commenter', 'editor']).nullable().describe('null removes them.'),
      }),
      annotations: { title: 'Share project', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id, member_id, role }) =>
      rpc('share_project', { project_id, member_id, member_role: role })
  )

  server.registerTool(
    'list_members',
    {
      description:
        'List who a project is shared with: its owner first, then the members, each with user_id, email, name (their email when they have none), role, invited_at and accepted_at. ' +
        'The owner also sees invitations not yet accepted (accepted_at null).',
      inputSchema: z.object({ project_id: projectId }),
      annotations: { title: 'List project members', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    ({ project_id }) => rpc('list_members', { project_id }, 'members')
  )

  server.registerTool(
    'list_invitations',
    {
      description:
        'List projects other people have invited the user to. Only the user can accept an invitation, in the app.',
      annotations: { title: 'List project invitations', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    () => rpc('list_invitations', undefined, 'invitations')
  )

  server.registerTool(
    'leave_project',
    {
      description: 'Leave a project shared with the user, or decline an invitation to it.',
      inputSchema: z.object({ project_id: projectId }),
      annotations: { title: 'Leave project', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ project_id }) => rpc('leave_project', { project_id })
  )
}
