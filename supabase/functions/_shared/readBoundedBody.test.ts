import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1.0.19'
import { readBoundedBody } from './readBoundedBody.ts'

const KIB = 1024
/** A body of `kib` KiB in pieces of one, and how it was used. */
function body(kib: number) {
  const seen = { read: 0, ended: false, cancelled: false }
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.read === kib) {
        seen.ended = true
        return controller.close()
      }
      seen.read++
      controller.enqueue(new Uint8Array(KIB).fill(seen.read))
    },
    cancel() {
      seen.cancelled = true
    },
  }, { highWaterMark: 0 })
  return { stream, seen }
}
const request = (stream: ReadableStream, length?: number) =>
  new Request('https://example.test', { method: 'POST', body: stream, headers: length === undefined ? {} : { 'content-length': String(length) } })

Deno.test('a body up to the limit is returned whole, whatever its length header says', async () => {
  for (const length of [undefined, 4 * KIB]) {
    const { stream } = body(4)
    const bytes = await readBoundedBody(request(stream, length), 4 * KIB, 'Too large')
    assertEquals([bytes.length, bytes[0], bytes.at(-1)], [4 * KIB, 1, 4])
  }
})

Deno.test('a request over the limit is read to its end before it is refused, so its answer arrives', async () => {
  for (const length of [undefined, 9 * KIB]) {
    const { stream, seen } = body(9)
    await assertRejects(() => readBoundedBody(request(stream, length), 4 * KIB, 'Too large'), Error, 'Too large')
    assertEquals(seen, { read: 9, ended: true, cancelled: false })
  }
})

Deno.test('a request far over any limit, and a response over its own, are cut off', async () => {
  const far = body(100 * KIB)
  await assertRejects(() => readBoundedBody(request(far.stream), 4 * KIB, 'Too large'), Error, 'Too large')
  assert(far.seen.cancelled && far.seen.read < 40 * KIB)
  const named = body(9)
  await assertRejects(() => readBoundedBody(request(named.stream, 100 * KIB * KIB), 4 * KIB, 'Too large'), Error, 'Too large')
  assertEquals(named.seen, { read: 0, ended: false, cancelled: true })
  const answer = body(9)
  await assertRejects(() => readBoundedBody(new Response(answer.stream), 4 * KIB, 'Too large'), Error, 'Too large')
  assert(answer.seen.cancelled && answer.seen.read < 9)
})
