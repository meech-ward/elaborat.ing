export async function readBoundedBody(
  source: Request | Response,
  maxBytes: number,
  tooLarge: string,
): Promise<Uint8Array> {
  if (Number(source.headers.get('content-length')) > maxBytes) {
    throw new Error(tooLarge)
  }
  if (!source.body) throw new Error('Choose an image')
  const reader = source.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new Error(tooLarge)
      chunks.push(value)
    }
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
