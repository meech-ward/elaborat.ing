import { assertEquals, assertObjectMatch, assertStringIncludes } from 'jsr:@std/assert@1.0.19'

import { type SaveAnswer, type SaveClient, saveMerging } from './saveMerging.ts'

// Whole-file saves of an agent in a note people type in at the same time. The
// note below follows save_files.sql: text typed live becomes a version before
// a change replaces or removes it, a stale change is a conflict that says the
// note is live, and a mutation id saves once.

const FIRST = '# Plan\n\nOne.\n\nTwo.\n'

function note({ live = true } = {}) {
  const versions = [{ version: 1, path: 'note.md', content: FIRST, mutation: crypto.randomUUID() as string }]
  let typed: string | null = null
  let beforeSave = () => {}
  let saves = 0
  const now = () => versions[versions.length - 1]
  const add = (path: string, content: string, mutation: string) => versions.push({ version: now().version + 1, path, content, mutation })
  const text = () => typed ?? now().content
  const saveTyped = () => {
    if (typed !== null && typed !== now().content) add(now().path, typed, crypto.randomUUID())
    typed = null
  }
  const client: SaveClient = {
    save(mutation, [change]): Promise<SaveAnswer> {
      saves++
      beforeSave()
      if (versions.some((version) => version.mutation === mutation)) throw new Error('This mutation id was already used for a different save')
      if (change.op !== 'move' || change.content !== undefined) saveTyped()
      const { version, content, path } = now()
      if (change.base_version !== version) {
        const current = { id: 'note', version, content, ...(live ? { live } : {}) }
        return Promise.resolve({
          status: 'conflict',
          project: null,
          conflicts: [{ path: change.path, base_version: change.base_version ?? null, current }]
        })
      }
      add(change.to ?? path, change.content ?? content, mutation)
      return Promise.resolve({ status: 'saved', project: null, changes: [{ op: change.op, path: change.path, id: 'note', version: now().version }] })
    },
    textAt: (_file, version) => Promise.resolve(versions.find((saved) => saved.version === version)?.content ?? null),
    savedBy: (mutation) =>
      Promise.resolve(versions.filter((saved) => saved.mutation === mutation).map(({ path, version }) => ({ file_id: 'note', path, version })))
  }
  return {
    client,
    now,
    text,
    /** Someone changes the text live. It is not a version yet. */
    type: (from: string, to: string) => (typed = text().replace(from, to)),
    saves: () => saves,
    beforeEachSave: (work: () => void) => (beforeSave = work)
  }
}
const put = (content: string, base_version = 1) => [{ op: 'put', path: 'note.md', content, base_version }]

Deno.test("an agent's whole-file save and what a person types both stay, and its retry adds nothing", async () => {
  const { client, type, text } = note()
  const mutation = crypto.randomUUID()
  type('One.', 'One. typed')
  const changes = put(`${FIRST}\nAgent section.\n`)
  const answer = await saveMerging(client, changes, mutation)
  assertEquals(text(), '# Plan\n\nOne. typed\n\nTwo.\n\nAgent section.\n')
  // No version to build the next save on: the agent has not read this text.
  assertObjectMatch(answer, { status: 'saved', merged: ['note.md'], changes: [{ op: 'put', path: 'note.md' }] })
  assertEquals(answer.status === 'saved' && 'version' in answer.changes[0], false)
  type('Two.', 'Two. more')
  assertObjectMatch(await saveMerging(client, changes, mutation), { status: 'saved', merged: ['note.md'] })
  assertEquals(text().match(/Agent section/g)?.length, 1)
  // The same id with other content is another change, not an answer about the first.
  await saveMerging(client, put(FIRST.replace('# Plan', '# Plan!')), mutation)
  assertStringIncludes(text(), '# Plan!')
})

Deno.test('a stale move of a live note goes through with what people typed', async () => {
  const { client, type, now } = note()
  type('Two.', 'Two. typed')
  await saveMerging(client, put(FIRST.replace('One', 'First')))
  type('First.', 'First. typed')
  assertEquals((await saveMerging(client, [{ op: 'move', path: 'note.md', to: 'renamed.md', base_version: 1 }])).status, 'saved')
  assertEquals(now().path, 'renamed.md')
  assertStringIncludes(now().content, 'Two. typed')
})

Deno.test('the same passage, a delete, and a note nobody has live stay conflicts, and nothing is saved', async () => {
  const { client, type, now } = note()
  type('One.', 'First, typed.')
  const typed = FIRST.replace('One.', 'First, typed.')
  assertObjectMatch(await saveMerging(client, put(FIRST.replace('One.', 'The agent.'))), {
    status: 'conflict',
    conflicts: [{ path: 'note.md', current: { live: true, content: typed } }]
  })
  assertEquals((await saveMerging(client, [{ op: 'delete', path: 'note.md', base_version: 1 }])).status, 'conflict')
  assertEquals(now().content, typed)
  const other = note({ live: false })
  other.type('One.', 'First.')
  assertEquals((await saveMerging(other.client, put(`${FIRST}\nAgent.\n`))).status, 'conflict')
  assertEquals(other.saves(), 1)
})

Deno.test('someone who types without a pause: a few attempts, then the conflict', async () => {
  const { client, type, text, saves, beforeEachSave } = note()
  beforeEachSave(() => type('One.', 'One. x'))
  assertEquals((await saveMerging(client, put(`${FIRST}\nAgent.\n`))).status, 'conflict')
  assertEquals(saves(), 5)
  assertEquals(text().includes('Agent.'), false)
})
