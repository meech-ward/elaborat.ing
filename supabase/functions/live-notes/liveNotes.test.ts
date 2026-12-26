import { assert, assertEquals, assertObjectMatch, assertStringIncludes } from 'jsr:@std/assert@1.0.19'
import * as Y from 'yjs'

import { encodeBytes, hydrateLiveRoom, type LiveRead, seedLiveDocument } from '../../../shared/live-note.ts'
import { FakeLiveNotes } from '../_shared/fakeLiveNotes.ts'
import { LiveError, liveRequest } from '../_shared/liveNotes.ts'

// Every action of the live-notes function against the database's rules
// (_shared/fakeLiveNotes.ts), with real Yjs documents on both sides.

const NOTE = '# Plan\n\nThe first paragraph.\n\nThe second paragraph.\n'
type Answer = LiveRead & { status: string; version: number | null; sequence: number }

function world(first = NOTE) {
  const db = new FakeLiveNotes(first)
  db.roles.set('ada', 'owner').set('bob', 'editor').set('eve', 'viewer')
  const keys = { project_id: db.projectId, file_id: db.fileId }
  const ask = (user: string, body: Record<string, unknown>, agent: string | null = null) =>
    liveRequest({ ...keys, ...body }, db.deps(user, agent)) as Promise<Answer>
  const send = (user: string, session_id: string, doc: Y.Doc, change: () => void, mutation_id = crypto.randomUUID()) => {
    const vector = Y.encodeStateVector(doc)
    change()
    const body = { action: 'update', session_id, mutation_id, update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) }
    return { body, result: ask(user, body) }
  }
  /** One open copy of the note, as a browser tab holds it. */
  const join = async (user: string) => {
    const read = await ask(user, { action: 'open' })
    const doc = hydrateLiveRoom(read.room!)
    const source = doc.getText('source')
    return {
      read,
      doc,
      text: () => source.toString(),
      type: (after: string, insert: string) =>
        send(user, read.room!.session_id, doc, () => source.insert(source.toString().indexOf(after) + after.length, insert))
    }
  }
  const text = async () =>
    hydrateLiveRoom((await ask('ada', { action: 'open' })).room!)
      .getText('source')
      .toString()
  return { db, ask, send, join, text }
}
/** The code a refused request ends with, from the function or the database. */
async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error) {
    const { code, details } = error as { code?: string; details?: string | null }
    return error instanceof LiveError ? error.code : (details ?? code ?? String(error))
  }
  return 'nothing'
}
const edit = (expected: string, insert: string) => ({ action: 'edit', mutation_id: crypto.randomUUID(), edits: [{ expected, insert }] })

Deno.test("two people and an agent change one note; every change survives and the agent's is one version", async () => {
  const { db, ask, join, text } = world()
  const ada = await join('ada')
  const bob = await join('bob')
  assertEquals(ada.read.room!.session_id, bob.read.room!.session_id)
  await ada.type('first paragraph', ', by Ada').result
  await bob.type('second paragraph', ', by Bob').result
  assertEquals((await ask('ada', edit('# Plan', '# The plan'), 'agent-1')).version, 3)
  assertEquals(
    await text(),
    NOTE.replace('# Plan', '# The plan').replace('first paragraph', 'first paragraph, by Ada').replace('second paragraph', 'second paragraph, by Bob')
  )
  // The version before the agent's holds only what people typed: undoing the agent keeps it.
  assertEquals(
    db.versions.map((version) => [version.version, version.author, version.agent]),
    [
      [1, 'ada', null],
      [2, 'bob', null],
      [3, 'ada', 'agent-1']
    ]
  )
  assertStringIncludes(db.versions[1].content!, 'by Bob')
  assertStringIncludes(db.versions[1].content!, '# Plan')
})

Deno.test('the database learns how many characters a change took out', async () => {
  const { db, join } = world()
  const removed: unknown[] = []
  const deps = db.deps('ada')
  const counting = {
    ...deps,
    serviceRpc: (name: string, args: Record<string, unknown>) => {
      if (name === 'append_live_note') removed.push(args.removed)
      return deps.serviceRpc(name, args)
    },
  }
  const { read, doc, type } = await join('ada')
  const request = (body: Record<string, unknown>) => liveRequest({ project_id: db.projectId, file_id: db.fileId, ...body }, counting)
  await type('first paragraph', ', by Ada').result
  const source = doc.getText('source')
  const vector = Y.encodeStateVector(doc)
  source.delete(0, 6)
  source.insert(0, '# The plan')
  source.delete(source.length - 3, 3)
  await request({ action: 'update', session_id: read.room!.session_id, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) })
  await request(edit('second', 'last'))
  await request(edit('The last', 'The very last'))
  assertEquals(removed, [9, 6, 0])
})

Deno.test('a whole-file save made outside is taken in between what people are typing', async () => {
  const { db, join, text } = world()
  const ada = await join('ada')
  const content = NOTE.replace('The second', 'The renamed second')
  assertEquals(db.saveFile('bob', null, { op: 'put', path: 'note.md', base: 1, content }).status, 'saved')
  await ada.type('first paragraph', ' typed meanwhile').result
  assertEquals(await text(), content.replace('first paragraph', 'first paragraph typed meanwhile'))
})

Deno.test('text that is only in a document of the first build becomes a version before the note is edited live', async () => {
  for (const savedSince of [false, true]) {
    const { db, ask } = world()
    const doc = seedLiveDocument(NOTE)
    const snapshot = encodeBytes(Y.encodeStateAsUpdate(doc))
    const vector = Y.encodeStateVector(doc)
    doc.getText('source').insert(NOTE.length, 'Typed then.\n')
    db.earlier = { version: 1, room: { session_id: crypto.randomUUID(), snapshot, updates: [encodeBytes(Y.encodeStateAsUpdate(doc, vector))] } }
    if (savedSince) db.saveFile('bob', null, { op: 'put', path: 'note.md', base: 1, content: 'Saved since.\n' })
    // A viewer's visit changes nothing.
    assertEquals((await ask('eve', { action: 'open' })).room, null)
    assert(db.earlier)
    const read = await ask('bob', { action: 'open' })
    assertEquals('earlier' in read, false)
    assertEquals(hydrateLiveRoom(read.room!).getText('source').toString(), savedSince ? 'Saved since.\n' : NOTE + 'Typed then.\n')
    assert(db.versions.some(({ content }) => content === NOTE + 'Typed then.\n'))
  }
})

Deno.test('one edit that arrives twice at the same moment is added once, and both get the same answer', async () => {
  const { db, ask, text } = world()
  await ask('ada', { action: 'open' })
  const body = edit('# Plan', '# The plan')
  const [first, second] = await Promise.all([ask('ada', body, 'agent-1'), ask('ada', body, 'agent-1')])
  assertEquals(first, second)
  assertEquals(first.version, 2)
  assertEquals(db.versions.length, 2)
  assertEquals(await text(), NOTE.replace('# Plan', '# The plan'))
})

Deno.test('a lost answer is given again, also after the note was started again and while live editing is off', async () => {
  const { db, ask, join, text } = world()
  const ada = await join('ada')
  const { body, result } = ada.type('first paragraph', ' typed')
  const { status, sequence } = await result
  assertEquals(await ask('ada', body), { status, sequence, version: null } as Answer)
  db.saveLive()
  db.fold()
  await ask('bob', { action: 'open' })
  assertEquals((await ask('ada', body)).status, 'applied')
  db.enabled = false
  assertEquals((await ask('ada', body)).status, 'applied')
  assertEquals(await refusal(ask('ada', { action: 'open' })), 'off')
  db.enabled = true
  assertEquals((await text()).match(/typed/g)?.length, 1)
  assertEquals(await refusal(ask('ada', { ...body, mutation_id: crypto.randomUUID() })), 'changed')
  assertEquals(await refusal(ask('bob', body)), '22023')
})

Deno.test("nobody can write as another person, or as the document's first text", async () => {
  const { ask, join, send, text } = world()
  const ada = await join('ada')
  await ada.type('first paragraph', ' one').result
  for (const [client, expected] of [
    [ada.doc.clientID, 'live_writer'],
    [1, 'writer']
  ] as const) {
    const { room } = await ask('bob', { action: 'open' })
    const forged = hydrateLiveRoom(room!)
    forged.clientID = client
    assertEquals(await refusal(send('bob', room!.session_id, forged, () => forged.getText('source').insert(0, 'x'.repeat(40))).result), expected)
  }
  await ada.type('first paragraph one', ' two').result
  assertStringIncludes(await text(), 'first paragraph one two')
})

Deno.test('viewers read and take saves in, but cannot start, type or edit; agents cannot send updates', async () => {
  const { db, ask, join, text } = world()
  assertEquals((await ask('eve', { action: 'open' })).room, null)
  const ada = await join('ada')
  const eve = await join('eve')
  assertEquals(await refusal(eve.type('first paragraph', ' no').result), '42501')
  assertEquals(await refusal(ask('eve', edit('# Plan', '# No'))), '42501')
  const typed = ada.type('first paragraph', ' no')
  await typed.result
  assertEquals(await refusal(ask('ada', { ...typed.body, mutation_id: crypto.randomUUID() }, 'agent-1')), 'access')
  db.saveLive()
  db.saveFile('ada', null, { op: 'put', path: 'note.md', base: db.version, content: 'Outside\n' })
  assertEquals(
    hydrateLiveRoom((await ask('eve', { action: 'open' })).room!)
      .getText('source')
      .toString(),
    'Outside\n'
  )
  assertEquals(await text(), 'Outside\n')
})

Deno.test('a changed or repeated passage is refused, and a full document starts again with its text', async () => {
  const { db, ask, join, send, text } = world()
  assertEquals(await refusal(ask('ada', edit('missing', 'x'), 'agent-1')), 'passage')
  assertEquals(await refusal(ask('ada', edit('paragraph', 'x'), 'agent-1')), 'passage')
  const ada = await join('ada')
  const first = ada.read.room!.session_id
  const letters = (doc: Y.Doc, count: number) => () => {
    const source = doc.getText('source')
    doc.transact(() => {
      for (let i = 0; i < count; i++) source.insert(Math.floor(Math.random() * source.length), 'a')
    })
  }
  for (let round = 0; round < 3; round++) await send('ada', first, ada.doc, letters(ada.doc, 8000)).result
  assertEquals(await text(), ada.text())
  assert(db.room!.session !== first)
  assertEquals(db.content, ada.text())
  const flood = seedLiveDocument(ada.text())
  assertEquals(await refusal(send('ada', db.room!.session, flood, letters(flood, 12_000)).result), 'invalid')
})

Deno.test('invalid roots and updates that build on missing edits never enter the note', async () => {
  const { db, ask, send } = world()
  const { room } = await ask('ada', { action: 'open' })
  const other = new Y.Doc()
  assertEquals(await refusal(send('ada', room!.session_id, other, () => void other.getMap('unexpected').set('value', 1)).result), 'invalid')
  const dependent = new Y.Doc()
  dependent.getText('source').insert(0, 'A')
  assertEquals(await refusal(send('ada', room!.session_id, dependent, () => dependent.getText('source').insert(1, 'B')).result), 'changed')
  assertEquals(
    await refusal(ask('ada', { action: 'update', session_id: room!.session_id, mutation_id: crypto.randomUUID(), update: 'not base64!' })),
    'invalid'
  )
  assertEquals(db.room!.sequence, 0)
  assert(db.counted >= 4, 'refused requests count towards the limit')
})

Deno.test('archiving saves what was typed, and later edits are refused as archived', async () => {
  const { db, join } = world()
  const ada = await join('ada')
  await ada.type('first paragraph', ' typed').result
  db.archive()
  assertStringIncludes(db.content!, 'typed')
  assertEquals(await refusal(ada.type('first paragraph', ' late').result), '55000')
})

Deno.test('an archived note opens as it was saved last, also when its room never took that save in', async () => {
  const { db, ask, join } = world()
  const ada = await join('ada')
  await ada.type('first paragraph', ' typed').result
  db.saveLive()
  assertEquals((await ask('eve', { action: 'open' })).room!.sequence, 1)
  assertEquals(db.saveFile('bob', null, { op: 'put', path: 'note.md', base: 2, content: 'Saved outside\n' }).status, 'saved')
  db.archive()
  for (const user of ['eve', 'bob', 'ada']) {
    const read = await ask(user, { action: 'open' })
    // No room: its text is older than the file's.
    assertEquals([read.enabled, read.can_edit, read.version, read.room], [true, false, 3, null])
  }
  assertEquals(await refusal(ada.type('first paragraph', ' late').result), '55000')
  assertEquals(await refusal(ask('ada', edit('Saved', 'Changed'), 'agent-1')), '55000')
  db.archived = false
  assertEquals(hydrateLiveRoom((await ask('ada', { action: 'open' })).room!).getText('source').toString(), 'Saved outside\n')
})

Deno.test('an edit that others keep getting ahead of waits for a gap between them', async () => {
  const { db, ask, join, text } = world()
  const bob = await join('bob')
  // Bob types without a pause for a while: before every step of anyone else, he is there first.
  const until = Date.now() + 60
  let typed = 0
  db.between = async () => {
    if (Date.now() > until) return
    const { between } = db
    db.between = async () => {}
    await bob.type('second paragraph', ` ${typed++}`).result
    db.between = between
  }
  // Six tries without waits are over well before he stops. How many he gets ahead of depends on the waits.
  assertEquals((await ask('ada', edit('# Plan', '# The plan'), 'agent-1')).status, 'applied')
  assert(typed > 1)
  db.between = async () => {}
  assertStringIncludes(await text(), '# The plan')
})

Deno.test('a save over text typed live is a conflict that already holds it', async () => {
  const { db, join } = world()
  await (await join('ada')).type('first paragraph', ' typed').result
  const refused = db.saveFile('bob', null, { op: 'put', path: 'note.md', base: 1, content: 'Replaced' })
  assertObjectMatch(refused, {
    status: 'conflict',
    conflicts: [{ current: { version: 2, live: true, content: NOTE.replace('first paragraph', 'first paragraph typed') } }]
  })
})
