/** An oversized request is read to its end, up to this much. A larger one is cut off. */
const DISCARD = 32 * 1024 * 1024

/**
 * A body of at most `maxBytes`, or the error `tooLarge`. What is over the limit
 * is never kept. A request is still read to its end first: when a function
 * answers before that, or cancels the body, the Edge runtime sometimes loses
 * the answer and the caller waits until it times out.
 */
export async function readBoundedBody(
  source: Request | Response,
  maxBytes: number,
  tooLarge: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const discard = source instanceof Response ? maxBytes : Math.max(maxBytes, DISCARD)
  const declared = Number(source.headers.get('content-length'))
  const over = declared > maxBytes
  if (declared > discard) {
    await source.body?.cancel().catch(() => {})
    throw new Error(tooLarge)
  }
  if (!source.body) throw new Error(over ? tooLarge : 'Choose an image')
  const reader = source.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > discard) throw new Error(tooLarge)
      if (total <= maxBytes && !over) chunks.push(value)
      else chunks.length = 0
    }
    if (total > maxBytes || over) throw new Error(tooLarge)
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
