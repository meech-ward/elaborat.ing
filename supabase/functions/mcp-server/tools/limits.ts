import type { McpServer } from 'npm:@modelcontextprotocol/server@2.3.1'

import { errorResult, LIMIT_ERROR_CODE } from './result.ts'
import type { ToolContext } from './types.ts'

/**
 * The largest request, in bytes. A file holds up to 2 MiB, and text escaped in
 * JSON takes up to three times as much. A worker has 256 MB: the worst JSON of
 * this size, nothing but empty objects, was read in 200 MB, and 8 MiB was not.
 */
export const MAX_REQUEST_BYTES = 6 * 1024 * 1024
export const REQUEST_TOO_LARGE = 'The request is larger than 6 MiB. Save fewer files in one call.'

/**
 * The most list items and object keys in one call's arguments. Checking them
 * takes far more memory than reading them: 1 MB of numbers sent as a line's
 * points stopped the worker. The largest save_files call, 4096 changes, has
 * about 20,000.
 */
export const MAX_INPUT_ELEMENTS = 100_000

// Every tool call counts against the user's agent tool calls a minute. The
// count and the limit live in the database (supabase/schemas/limits.sql), as
// every other per-user limit does. Over the limit, the call returns the
// database's message, which says when to try again, and the tool does not run.
// Any other failure to count lets the call through: the limit is there to stop
// runaway agents, not to take the server down with the counter, and the tool's
// own database calls still check everything else.
// Call this before registering the tools; it wraps each one as it is registered.
export function limitToolCalls(server: McpServer, { supabase }: ToolContext): void {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown
  const registerCounted = (name: unknown, config: unknown, callback: (...args: unknown[]) => unknown) =>
    register(name, config, async (...args: unknown[]) => {
      const counted = await Promise.resolve(supabase.rpc('count_tool_call')).catch(() => null)
      if (counted?.error?.code === LIMIT_ERROR_CODE) return errorResult(counted.error.message)
      return await callback(...args)
    })
  server.registerTool = registerCounted as unknown as McpServer['registerTool']
}
