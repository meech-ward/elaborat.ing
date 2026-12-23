import type { CallToolResult, McpServer } from 'npm:@modelcontextprotocol/server@2.0.0'
import { z } from 'npm:zod@4.4.3'
import { jsonResult, runtimeErrorResult } from './result.ts'
import type { ToolContext } from './types.ts'

const categoryId = z.uuid().describe('A personal category id.')
const categoryName = z.string().trim().min(1)
  .refine(name => [...name.normalize('NFC')].length <= 160, 'Category names can contain up to 160 characters.')
  .refine(name => !/[\u0000-\u001f\u007f-\u009f]/.test(name), 'Category names cannot contain control characters.')
  .describe('A category name of up to 160 characters, such as Video scripts. Active categories in the same place need different names.')

/** Organization belongs to the caller; these tools never change project access. */
export function registerProjectCategoryTools(server: McpServer, { supabase }: ToolContext): void {
  const rpc = async (name: string, args?: Record<string, unknown>, list = false): Promise<CallToolResult> => {
    try {
      const { data, error } = await supabase.rpc(name, args)
      if (error) throw error
      return jsonResult(list ? { categories: data } : data)
    } catch (error) {
      return runtimeErrorResult(error)
    }
  }

  server.registerTool('list_project_categories', {
    title: 'List project categories',
    description: 'List the user’s personal project categories, including archived ones. Each has id, name, parent_id for the category it is inside (null at the top), archived_at, and project_ids for the projects placed directly in it that the user can currently read. Projects in the categories inside it are listed there, not here. Categories organize the user’s own view and grant no access. A project can belong to several categories.',
    annotations: { title: 'List project categories', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, () => rpc('list_project_categories', undefined, true))

  server.registerTool('create_project_category', {
    title: 'Create project category',
    description: 'Create a personal category, such as Video scripts, at the top or inside the category parent_id names. Categories go up to 5 levels deep. This does not move or share projects. An optional category_id preserves the category identity across retries.',
    inputSchema: z.object({
      name: categoryName,
      parent_id: categoryId.nullable().optional().describe('The category to create it inside. Leave out for the top.'),
      category_id: categoryId.optional(),
    }),
    annotations: { title: 'Create project category', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, ({ name, parent_id, category_id }) => rpc('create_project_category', {
    category_id: category_id ?? crypto.randomUUID(),
    name,
    ...(parent_id ? { parent_id } : {}),
  }))

  server.registerTool('rename_project_category', {
    title: 'Rename project category',
    description: 'Rename one of the user’s personal categories. Project titles, contents and permissions stay the same.',
    inputSchema: z.object({ category_id: categoryId, name: categoryName }),
    annotations: { title: 'Rename project category', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, args => rpc('rename_project_category', args))

  server.registerTool('move_project_category', {
    title: 'Move project category',
    description: 'Put a personal category inside another one, or at the top with parent_id null. Everything in it moves with it, and projects stay in the categories they are in. It cannot go inside itself or a category it holds, or below 5 levels.',
    inputSchema: z.object({
      category_id: categoryId,
      parent_id: categoryId.nullable().describe('The category to put it inside, or null for the top.'),
    }),
    annotations: { title: 'Move project category', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, args => rpc('move_project_category', args))

  server.registerTool('set_project_category_archived', {
    title: 'Archive or restore project category',
    description: 'Archive a personal category with the categories inside it, or restore it with archived=false, which brings back the ones archived with it. One inside an archived category cannot be restored before that one, and one archived earlier then needs its own restore. Projects and category assignments are preserved. This never archives or deletes projects, and there is no permanent category deletion tool.',
    inputSchema: z.object({ category_id: categoryId, archived: z.boolean() }),
    annotations: { title: 'Archive or restore project category', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, args => rpc('set_project_category_archived', { ...args, with_contents: true }))

  server.registerTool('set_project_category_membership', {
    title: 'Add or remove project from category',
    description: 'Add a readable project to a personal category (included=true), or remove just that assignment (included=false). Other categories, including those it is inside, and the project itself stay the same. Works for shared, viewer and archived projects. Categories do not grant access or change collaborators’ organization.',
    inputSchema: z.object({ category_id: categoryId, project_id: z.uuid(), included: z.boolean() }),
    annotations: { title: 'Add or remove project from category', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, args => rpc('set_project_category_membership', args))

  server.registerTool('set_project_categories', {
    title: 'Set categories for project',
    description: 'Replace a readable project’s active personal category assignments atomically with the supplied category_ids. Give only the categories the project sits in directly, not the ones those are inside. An empty list makes it Uncategorized. Archived category assignments are retained. This does not change project contents or sharing.',
    inputSchema: z.object({ project_id: z.uuid(), category_ids: z.array(categoryId).max(128) }),
    annotations: { title: 'Set categories for project', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, args => rpc('set_project_categories', args, true))
}
