import { assert, assertEquals, assertObjectMatch, assertStringIncludes } from 'jsr:@std/assert@1.0.19'
import * as Y from 'yjs'

import { encodeBytes, hydrateLiveRoom, type LiveRead } from '../../../shared/live-note.ts'
import { FakeLiveNotes } from '../_shared/fakeLiveNotes.ts'
import { LiveError, liveFailure, liveRequest } from '../_shared/liveNotes.ts'
import { isDecision, liveDecision } from '../_shared/liveReviews.ts'

// A person's decisions about a live note, against the database's rules
// (_shared/fakeLiveNotes.ts and fakeNoteReviews.ts). Longer games with several
// people are in src/features/suggestions/liveSession.test.ts.

const NOTE = '# Plan\n\nThe first paragraph.\n\nThe second paragraph.\n'
function world(note = NOTE) {
  const db = new FakeLiveNotes(note)
  let now = Date.UTC(2026, 0, 5, 12)
  db.now = () => now
  db.roles.set('ada', 'owner').set('bob', 'editor').set('cat', 'commenter').set('eve', 'viewer')
  const keys = { project_id: db.projectId, file_id: db.fileId }
  // deno-lint-ignore no-explicit-any
  type Answer = any
  const live = (who: string, body: object, agent: string | null = null) => liveRequest({ ...keys, ...body }, db.deps(who, agent)) as Promise<Answer>
  const decide = (who: string, body: object, agent: string | null = null) =>
    liveDecision({ ...keys, mutation_id: crypto.randomUUID(), ...body }, db.deps(who, agent)) as Promise<Answer>
  const move = (who: string) => liveDecision({ ...keys, action: 'rebase_review', review_id: review().id }, db.deps(who)) as Promise<Answer>
  const review = () => [...db.reviews.records.values()].at(-1)!
  /** Types over `part`, as a person's browser sends it. */
  const type = async (who: string, part: string, insert: string) => {
    const { room } = (await live(who, { action: 'open' })) as LiveRead
    const doc = hydrateLiveRoom(room!)
    const vector = Y.encodeStateVector(doc)
    const source = doc.getText('source')
    doc.transact(() => {
      const from = source.toString().indexOf(part)
      source.delete(from, part.length)
      source.insert(from, insert)
    })
    const update = encodeBytes(Y.encodeStateAsUpdate(doc, vector))
    await live(who, { action: 'update', session_id: room!.session_id, mutation_id: crypto.randomUUID(), update })
  }
  /** A commenter's suggestion, stored on the saved note. */
  const suggest = async (expected: string, insert: string, from = note.indexOf(expected)) => {
    const suggestion = { id: crypto.randomUUID(), from, to: from + expected.length, expected, insert }
    const payload = { base: note, suggestions: [suggestion] }
    await db.deps('cat').rpc('save_note_review', {
      ...keys,
      review_id: crypto.randomUUID(),
      mutation_id: crypto.randomUUID(),
      expected_version: null,
      base_version: 1,
      payload,
    })
    return { action: 'accept', review_id: review().id, review_version: 1, suggestion_ids: [suggestion.id] }
  }
  const text = () => db.room?.source ?? db.content!
  return { db, live, decide, move, review, type, suggest, text, pass: (seconds: number) => void (now += seconds * 1000) }
}
const refused = async (work: Promise<unknown>, code: string) => {
  try {
    await work
  } catch (error) {
    return assertEquals(liveFailure(error).code, code)
  }
  throw new Error(`Expected ${code}`)
}

Deno.test('a suggestion is accepted once, on the text as it is now, as a version of its own', async () => {
  const w = world(),
    accept = { ...(await w.suggest('second', 'last')), mutation_id: crypto.randomUUID() }
  await w.type('ada', 'The first', 'My first')
  const answer = await w.decide('bob', accept)
  assertObjectMatch(answer, { status: 'applied', version: 3, review: { version: 2, base_version: 3, payload: { suggestions: [] } } })
  assertEquals(w.text(), '# Plan\n\nMy first paragraph.\n\nThe last paragraph.\n')
  assertEquals(
    w.db.versions.map(({ origin, author, coauthors }) => [origin, author, coauthors]),
    [
      ['save', 'ada', []],
      ['automatic', 'ada', []],
      ['review', 'bob', []],
    ],
  )
  // The answer got lost and the request comes again, also while live editing is off.
  assertObjectMatch(await w.decide('bob', accept), { status: 'applied', version: 3, sequence: answer.sequence, review: { version: 2 } })
  w.db.enabled = false
  assertObjectMatch(await w.decide('bob', accept), { status: 'applied', version: 3 })
  assertEquals([w.text().split('last').length, w.db.reviews.decisions.length], [2, 1])
  w.db.enabled = true
  await refused(w.decide('bob', { ...accept, review_version: 2 }), 'invalid')
})
Deno.test('the same request twice at one moment, and two people who accept the same suggestion, change the note once', async () => {
  for (const people of [
    ['bob', 'bob'],
    ['ada', 'bob'],
  ]) {
    const w = world(),
      accept = await w.suggest('second', 'last'),
      once = { ...accept, mutation_id: crypto.randomUUID() }
    const answers = await Promise.allSettled(people.map((who) => w.decide(who, people[0] === people[1] ? once : accept)))
    assertEquals(answers.filter(({ status }) => status === 'fulfilled').length, people[0] === people[1] ? 2 : 1)
    assertEquals([w.text(), w.db.reviews.decisions.length], [NOTE.replace('second', 'last'), 1])
  }
})
Deno.test('a suggestion is not accepted when its words changed, nor by an agent, a commenter or a viewer', async () => {
  const w = world(),
    accept = await w.suggest('second', 'last')
  await refused(w.decide('ada', accept, 'an agent'), 'access')
  await refused(w.decide('cat', accept), 'access')
  await refused(w.decide('eve', accept), 'access')
  await w.type('ada', 'second', 'middle')
  await refused(w.decide('bob', accept), 'passage')
  await refused(w.decide('bob', { ...accept, review_version: 9 }), 'review')
  assertStringIncludes(w.text(), 'middle')
  assertEquals(w.review().payload.suggestions.length, 1)
  w.db.archive()
  await refused(w.decide('bob', accept), 'access')
})
Deno.test('a review moves to the newest text for anyone who can suggest, and keeps what lost its place', async () => {
  const w = world(),
    accept = await w.suggest('second', 'last')
  await w.type('ada', '# Plan', '# The plan')
  // A commenter saves nothing: the review follows the newest saved version, which it is on.
  assertObjectMatch(await w.move('cat'), { review: { version: 1, base_version: 1 } })
  assertObjectMatch(await w.move('bob'), { review: { version: 2, base_version: 2, payload: { suggestions: [{ expected: 'second', from: NOTE.indexOf('second') + 4 }] } } })
  await refused(w.move('eve'), 'access')
  await w.type('ada', 'second', 'middle')
  const { review } = await w.move('ada')
  assertObjectMatch(review, { payload: { suggestions: [] }, displaced: [{ expected: 'second', insert: 'last', before: 'plan\n\nThe first paragraph.\n\nThe ' }] })
  await w.type('ada', 'middle', 'second')
  // Its words are back, so it can be accepted where they are, although the stored review does not have it there.
  const { review: moved } = await w.decide('bob', { ...accept, review_version: review.version })
  assertEquals([w.text(), moved.displaced], [NOTE.replace('# Plan', '# The plan').replace('second', 'last'), []])
})
Deno.test('moving a review goes on while others type and suggest', async () => {
  const w = world()
  await w.suggest('second', 'last')
  let typed = 0
  w.db.between = async () => {
    if (typed === 4) return
    const { between } = w.db
    w.db.between = () => Promise.resolve()
    await w.type('ada', '# Plan', `# Plan ${typed++}`)
    w.db.saveLive()
    w.db.between = between
  }
  const { review } = await w.move('bob')
  assertEquals([review.base_version, review.payload.base], [w.db.version, w.db.content])
})
Deno.test('restoring keeps what was typed in a version of its own and leaves everyone in the room', async () => {
  const w = world(),
    restore = { action: 'restore', version: 1, mutation_id: crypto.randomUUID() }
  await w.type('ada', 'The first', 'My first')
  const { session } = w.db.room!
  assertObjectMatch(await w.decide('bob', restore), { status: 'applied', version: 3 })
  assertEquals([w.text(), w.db.room!.session], [NOTE, session])
  assertEquals(
    w.db.versions.map(({ origin, originVersion }) => [origin, originVersion]),
    [
      ['save', null],
      ['automatic', null],
      ['restore', 1],
    ],
  )
  assertObjectMatch(await w.decide('bob', restore), { status: 'applied', version: 3 })
  assertEquals(await w.decide('bob', { action: 'restore', version: 1 }), { status: 'same' })
  await refused(w.decide('ada', { action: 'restore', version: 1 }, 'an agent'), 'access')
  await refused(w.decide('cat', { action: 'restore', version: 2 }), 'access')
  await refused(w.decide('bob', { action: 'restore', version: 99 }), 'invalid')
})
Deno.test('restoring and undoing say whether the person may only read or the project is archived, also for a note without a room', async () => {
  const typed = world(),
    quiet = world()
  await typed.type('ada', 'The first', 'My first')
  for (const [w, versions] of [[typed, 2], [quiet, 1]] as const) {
    await refused(w.decide('cat', { action: 'restore', version: 1 }), 'access')
    w.db.archive()
    await refused(w.decide('bob', { action: 'restore', version: 1 }), 'archived')
    await refused(w.decide('eve', { action: 'restore', version: 1 }), 'access')
    assertEquals(w.db.versions.length, versions)
  }
  assertEquals(quiet.db.room, null)
})
Deno.test('a version that took newer typing since it was shown is not restored by its old number', async () => {
  const w = world()
  await w.type('ada', 'The first', 'My first')
  w.db.saveLive()
  w.pass(60)
  await w.type('bob', 'second', 'next')
  // The restore itself saves that, into version 2, which is version 3 then.
  await refused(w.decide('bob', { action: 'restore', version: 2 }), 'changed')
  assertObjectMatch(w.db.versions.at(-1)!, { version: 3, first: 2, author: 'bob', coauthors: ['ada'] })
  await w.live('bob', { action: 'edit', mutation_id: crypto.randomUUID(), edits: [{ expected: 'next', insert: 'last' }] }, 'an agent')
  assertObjectMatch(await w.decide('bob', { action: 'restore', version: 3 }), { status: 'applied', version: 5 })
})
Deno.test('a restored version still has its number and its text, whenever others type and pause meanwhile', async () => {
  const answers = new Set<string>()
  // Someone types and a pause is saved just before the first call the restore makes, the second one, and so on.
  for (let at = 0, asked = Infinity; at < asked; at++) {
    const w = world()
    await w.type('ada', 'The first', 'My first')
    w.db.saveLive()
    let calls = 0
    w.db.between = async () => {
      if (calls++ !== at) return
      const { between } = w.db
      w.db.between = () => Promise.resolve()
      await w.type('ada', 'My first', 'Our first')
      w.db.saveLive()
      await w.type('ada', 'Our first', 'Their first')
      w.db.between = between
    }
    const answer = await w.decide('bob', { action: 'restore', version: 2 }).then(({ status }) => status, (error) => liveFailure(error).code)
    asked = calls
    answers.add(answer)
    const restored = w.db.versions.find(({ origin }) => origin === 'restore')
    assertEquals(Boolean(restored), answer === 'applied')
    if (restored) assertEquals(w.db.versions.find(({ version }) => version === restored.originVersion)?.content, restored.content)
  }
  assert(answers.has('changed'))
})
Deno.test('undoing an agent change keeps later typing, and asks when someone changed the same words', async () => {
  const w = world()
  const edit = (insert: string) => w.live('ada', { action: 'edit', mutation_id: crypto.randomUUID(), edits: [{ expected: 'second', insert }] }, 'an agent')
  const { version } = await edit('final')
  await w.type('bob', 'The first', 'Our first')
  await w.decide('bob', { action: 'revert', version })
  assertEquals(w.text(), NOTE.replace('The first', 'Our first'))
  assertObjectMatch(w.db.versions.at(-1)!, { origin: 'revert', originVersion: version, author: 'bob', agent: null })
  const again = await edit('final')
  await w.type('bob', 'final', 'closing')
  await refused(w.decide('bob', { action: 'revert', version: again.version }), 'passage')
  assertStringIncludes(w.text(), 'closing')
  // Only what an agent did can be undone this way.
  await refused(w.decide('bob', { action: 'revert', version: 1 }), 'invalid')
})
Deno.test('only decisions are answered by the decision module', async () => {
  for (const action of ['accept', 'rebase_review', 'restore', 'revert']) assert(isDecision({ action }))
  for (const body of [null, 'restore', {}, { action: 'edit' }, { action: ['restore'] }]) assert(!isDecision(body))
  await refused(world().decide('bob', { action: 'restore' }), 'invalid')
  assert(liveFailure({ code: 'PT409', details: 'live_review' }) instanceof LiveError)
})

Deno.test('rebasing twice cannot place a displaced suggestion inside a longer word at either edge', async () => {
  for (const [note, word, next] of [
    ['Meet at the plan', 'plan', 'plans'],
    ['cat sat on the mat', 'cat', 'bobcat'],
  ]) {
    const w = world(note)
    const accept = await w.suggest(word, 'replacement')
    await w.type('ada', word, next)
    const { review } = await w.move('bob')
    assertEquals(review.displaced.length, 1)
    await refused(w.decide('bob', { ...accept, review_version: review.version }), 'passage')
    assertEquals(w.text(), note.replace(word, next))
    await w.type('ada', next, word)
    await w.decide('bob', { ...accept, review_version: review.version })
    assertEquals(w.text(), note.replace(word, 'replacement'))
  }
})

Deno.test('an insertion cannot be accepted against a word someone just replaced', async () => {
  for (const [note, word, replacement, insert] of [
    ['One plan', 'plan', 'strategy', 's'],
    ['One plan', 'plan', 'plans', 's'],
    ['Total $10', '10', '20', '0'],
  ]) {
    const w = world(note)
    const accept = await w.suggest('', insert, note.length)
    await w.type('ada', word, replacement)
    await refused(w.decide('bob', accept), 'passage')
    assertEquals(w.text(), note.replace(word, replacement))
  }
})

Deno.test('an insertion still follows its unchanged word past earlier edits', async () => {
  const w = world('One plan')
  const accept = await w.suggest('', 's', 'One plan'.length)
  await w.type('ada', 'One', 'Several')
  await w.decide('bob', accept)
  assertEquals(w.text(), 'Several plans')
})

Deno.test('a displaced insertion cannot reattach to a longer amount after a rebase', async () => {
  for (const {note, at, next} of [
    {note: '10 dollars', at: 2, next: '110'},
    {note: 'Total $10', at: 7, next: '100'},
  ]) {
    const w = world(note)
    const accept = await w.suggest('', '0', at)
    await w.type('ada', '10', next)
    const { review } = await w.move('bob')
    assertEquals(review.displaced.length, 1)
    await refused(w.decide('bob', { ...accept, review_version: review.version }), 'passage')
    assertEquals(w.text(), note.replace('10', next))
  }
})

Deno.test('a displaced insertion does not follow a repeated passage to a different section', async () => {
  const amount = "\nMonthly subscription amount charged $10 to the business card on the last day.\n"
  const note = '## First' + amount + '## Second' + amount
  const w = world(note)
  const accept = await w.suggest('', '0', note.indexOf('10') + 2)
  await w.type('ada', '10', '20')
  const { review } = await w.move('bob')
  await refused(w.decide('bob', { ...accept, review_version: review.version }), 'passage')
  assertEquals(w.text(), note.replace('10', '20'))
})

Deno.test('restoring the whole short note also restores a displaced insertion', async () => {
  const w = world('# Note')
  const accept = await w.suggest('', 's', 6)
  await w.type('ada', 'Note', 'Draft')
  const { review } = await w.move('bob')
  await w.type('ada', 'Draft', 'Note')
  await w.decide('bob', { ...accept, review_version: review.version })
  assertEquals(w.text(), '# Notes')
})

Deno.test('restored words can be followed by a new paragraph', async () => {
  const w = world('Meet at the plan')
  const accept = await w.suggest('plan', 'meeting')
  await w.type('ada', 'plan', 'plans')
  const { review } = await w.move('bob')
  await w.type('ada', 'plans', 'plan\n\nMore.')
  await w.decide('bob', { ...accept, review_version: review.version })
  assertEquals(w.text(), 'Meet at the meeting\n\nMore.')
})
