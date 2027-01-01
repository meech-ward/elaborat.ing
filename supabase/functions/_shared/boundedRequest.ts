import { readBoundedBody } from './readBoundedBody.ts'

/**
 * The request with its body read, or the answer to one over `maxBytes`, as
 * JSON-RPC. The MCP SDK has a limit of its own, but it answers before the
 * request is read to its end, and the caller may never get that answer
 * (readBoundedBody).
 */
export async function boundedRequest(request: Request, maxBytes: number, tooLarge: string): Promise<Request | Response> {
  if (!request.body) return request
  try {
    return new Request(request, { body: await readBoundedBody(request, maxBytes, tooLarge) })
  } catch {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: tooLarge } }, { status: 413 })
  }
}
