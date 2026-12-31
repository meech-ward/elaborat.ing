import { assertEquals, assertMatch } from 'jsr:@std/assert@1.0.19'
import type postgres from 'npm:postgres@3.4.9'
import { postgresStore } from './store.ts'

Deno.test('a passage replacement locks its project before its file, in the order a save takes them', async () => {
  const locks: Array<{ statement: string; id: string }> = []
  const tx = (parts: TemplateStringsArray, id: string) => {
    const statement = parts.join('?').replace(/\s+/g, ' ').trim()
    if (statement.includes('for ')) locks.push({ statement, id })
    return Promise.resolve([{ version: '1' }])
  }
  const store = postgresStore({ begin: (work: (query: typeof tx) => Promise<void>) => work(tx) } as unknown as postgres.Sql)
  await store.replace({ id: 'note', projectId: 'book', version: '1', path: 'plan.md', content: 'A' }, [
    { ordinal: 0, headings: '', content: 'A', startOffset: 0, endOffset: 1, embedding: [1] },
  ], 1)
  assertEquals(locks.map(lock => lock.id), ['book', 'note'])
  assertMatch(locks[0].statement, /from public\.projects where id = \? for key share/)
  assertMatch(locks[1].statement, /from public\.project_files where id = \? for share/)
})
