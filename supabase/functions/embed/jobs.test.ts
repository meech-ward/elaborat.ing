import { assertEquals } from 'jsr:@std/assert@1.0.19'
import {
  embeddingInput,
  type FileRow,
  type Job,
  newWorker,
  type PassageRow,
  type PassageStore,
  processBatch,
  processJobs,
  RETRY_AFTER_PROGRESS_SECONDS,
} from './jobs.ts'

/** An in-memory store that records what the jobs did. */
function fakeStore(files: FileRow[]) {
  const replaced: Array<{ fileId: string; version: string; rows: PassageRow[]; jobId: number }> = []
  const finished: number[] = []
  const retried: Array<{ jobIds: number[]; seconds: number }> = []
  const moved: Array<{ jobId: number; seconds: number }> = []
  // Each file's current passages, and the embeddings kept for it since.
  const passages = new Map<string, PassageRow[]>()
  const kept = new Map<string, Map<string, number[]>>()
  const store: PassageStore = {
    file: async (fileId) => files.find((file) => file.id === fileId) ?? null,
    passages: async (fileId) => passages.get(fileId) ?? [],
    kept: async (fileId) => new Map(kept.get(fileId)),
    keep: async (fileId, inputHash, embedding) => {
      const forFile = kept.get(fileId) ?? new Map<string, number[]>()
      if (!forFile.has(inputHash)) forFile.set(inputHash, embedding)
      kept.set(fileId, forFile)
    },
    replace: async (file, rows, jobId) => {
      replaced.push({ fileId: file.id, version: file.version, rows, jobId })
      passages.set(file.id, rows)
      kept.delete(file.id)
    },
    finish: async (jobId) => {
      finished.push(jobId)
    },
    retryIn: async (jobIds, seconds) => {
      retried.push({ jobIds, seconds })
    },
    toTheEnd: async ({ jobId }, seconds) => {
      moved.push({ jobId, seconds })
      return jobId + 100
    },
  }
  return { store, replaced, finished, retried, moved }
}

const note: FileRow = {
  id: '00000000-0000-4000-8000-000000000001',
  projectId: '00000000-0000-4000-8000-0000000000aa',
  path: 'notes/sauce.md',
  content: '# Sauce\n\nSlow simmered tomato sauce.\n\n## Serving\n\nWith pasta.\n',
  version: '7',
}
const job = (jobId: number, fileId: string): Job => ({ jobId, fileId })
const inputs: string[] = []
const embed = async (text: string) => {
  inputs.push(text)
  return [text.length, 0, 1]
}

Deno.test('a note becomes one passage per heading, each embedded with its headings', async () => {
  inputs.length = 0
  const { store, replaced, finished } = fakeStore([note])
  const outcome = await processJobs([job(1, note.id)], store, embed)
  assertEquals(outcome, { completed: [job(1, note.id)], failed: [] })
  assertEquals(finished, [])
  assertEquals(replaced.length, 1)
  const [write] = replaced
  // The job went to the end of the queue after the first of the two, and is finished there.
  assertEquals([write.fileId, write.version, write.jobId], [note.id, '7', 101])
  assertEquals(
    write.rows.map((row) => [row.ordinal, row.headings, row.content]),
    [
      [0, 'Sauce', 'Slow simmered tomato sauce.'],
      [1, 'Sauce > Serving', 'With pasta.'],
    ],
  )
  assertEquals(inputs, ['Sauce\n\nSlow simmered tomato sauce.', 'Sauce > Serving\n\nWith pasta.'])
  for (const row of write.rows) {
    assertEquals(note.content.slice(row.startOffset, row.endOffset).includes(row.content.split(' ')[0]), true)
    assertEquals(row.embedding, [embeddingInput(row.headings.split(' > '), row.content).length, 0, 1])
  }
})

Deno.test('a drawing becomes a passage of its text, embedded as that text', async () => {
  inputs.length = 0
  const elements = [
    { id: 'b', type: 'text', x: 0, y: 80, text: 'Simmer for an hour', originalText: 'Simmer for an hour' },
    { id: 'a', type: 'text', x: 0, y: 0, text: 'Tomato sauce', originalText: 'Tomato sauce' },
    { id: 'c', type: 'ellipse', x: 0, y: 40 },
  ]
  const drawing: FileRow = { ...note, path: 'sketches/sauce.excalidraw', content: JSON.stringify({ type: 'excalidraw', elements }) }
  const { store, replaced } = fakeStore([drawing])
  await processJobs([job(4, drawing.id)], store, embed)
  assertEquals(
    replaced.map((write) => write.rows.map((row) => [row.ordinal, row.headings, row.content, row.startOffset, row.endOffset])),
    [[[0, '', 'Tomato sauce\nSimmer for an hour', 0, drawing.content.length]]],
  )
  assertEquals(inputs, ['Tomato sauce\nSimmer for an hour'])
})

Deno.test('a file that no longer exists just finishes its job', async () => {
  const { store, replaced, finished } = fakeStore([])
  const outcome = await processJobs([job(2, note.id)], store, embed)
  assertEquals(outcome.completed.length, 1)
  assertEquals(replaced, [])
  assertEquals(finished, [2])
})

Deno.test('a file renamed to something that is not a note or diagram loses its passages', async () => {
  const { store, replaced } = fakeStore([{ ...note, path: 'notes/sauce.json' }])
  await processJobs([job(3, note.id)], store, embed)
  assertEquals(replaced.map((write) => write.rows), [[]])
})

Deno.test('one failing job leaves the others to finish, and is reported', async () => {
  const other: FileRow = { ...note, id: '00000000-0000-4000-8000-000000000002', path: 'b.md', content: '# B\n\nText.\n' }
  const { store, replaced } = fakeStore([note, other])
  const failing = async (text: string) => {
    if (text.includes('tomato')) throw new Error('model unavailable')
    return [1]
  }
  const outcome = await processJobs([job(1, note.id), job(2, other.id)], store, failing)
  assertEquals(outcome.completed, [job(2, other.id)])
  assertEquals(outcome.failed, [{ ...job(1, note.id), error: 'model unavailable' }])
  assertEquals(replaced.map((write) => write.fileId), [other.id])
})

Deno.test('a passage before any heading is embedded as its text alone', () => {
  assertEquals(embeddingInput([], 'Intro.'), 'Intro.')
})

Deno.test("a diagram's generated canvas gets no passages: its words are the diagram's", async () => {
  const canvas: FileRow = {
    id: '00000000-0000-4000-8000-000000000009',
    projectId: note.projectId,
    path: 'flows/signup.excalidraw',
    content: JSON.stringify({ type: 'excalidraw', elements: [{ id: 't', type: 'text', x: 0, y: 0, text: 'api', originalText: 'api' }] }),
    version: '2',
    diagramCanvas: true,
  }
  const { store, replaced } = fakeStore([canvas])
  await processJobs([job(9, canvas.id)], store, embed)
  // Replaced with nothing, so passages written before are removed.
  assertEquals(replaced.map((write) => [write.fileId, write.rows.length]), [[canvas.id, 0]])
})

// Four passages whose embedding inputs differ in length, so each fake embedding is its own.
const recipes: FileRow = {
  ...note,
  id: '00000000-0000-4000-8000-000000000003',
  path: 'notes/recipes.md',
  content: 'Family recipes.\n\n# Sauce\n\nSlow simmered tomato sauce.\n\n## Serving\n\nWith pasta.\n\n# Bread\n\nA crusty loaf.\n',
  version: '1',
}

Deno.test('a job stopped partway carries on where it stopped: the retry embeds only what is left', async () => {
  inputs.length = 0
  const { store, replaced } = fakeStore([recipes])
  // The worker stops (its CPU limit, say) after two embeddings.
  let made = 0
  const stopping = async (text: string) => {
    if (made === 2) throw new Error('cpu')
    made++
    return await embed(text)
  }
  const stopped = await processJobs([job(5, recipes.id)], store, stopping)
  assertEquals(stopped.failed, [{ ...job(5, recipes.id), error: 'cpu' }])
  assertEquals(replaced, [])
  assertEquals(inputs, ['Family recipes.', 'Sauce\n\nSlow simmered tomato sauce.'])

  inputs.length = 0
  const retried = await processJobs([job(5, recipes.id)], store, embed)
  assertEquals(retried.completed, [job(5, recipes.id)])
  assertEquals(inputs, ['Sauce > Serving\n\nWith pasta.', 'Bread\n\nA crusty loaf.'])
  assertEquals(
    replaced.map((write) => write.rows.map((row) => [row.ordinal, row.headings, row.content, row.embedding])),
    [[
      [0, '', 'Family recipes.', [15, 0, 1]],
      [1, 'Sauce', 'Slow simmered tomato sauce.', [34, 0, 1]],
      [2, 'Sauce > Serving', 'With pasta.', [28, 0, 1]],
      [3, 'Bread', 'A crusty loaf.', [21, 0, 1]],
    ]],
  )
})

Deno.test('an edit to one passage embeds only that passage', async () => {
  inputs.length = 0
  const files = [recipes]
  const { store, replaced } = fakeStore(files)
  await processJobs([job(6, recipes.id)], store, embed)
  assertEquals(inputs.length, 4)

  inputs.length = 0
  files[0] = { ...recipes, content: recipes.content.replace('With pasta.', 'With pasta and basil.'), version: '2' }
  const outcome = await processJobs([job(7, recipes.id)], store, embed)
  assertEquals(outcome.completed, [job(7, recipes.id)])
  assertEquals(inputs, ['Sauce > Serving\n\nWith pasta and basil.'])
  assertEquals(
    replaced.map((write) => [write.version, write.rows.map((row) => [row.ordinal, row.headings, row.content, row.embedding])]),
    [
      ['1', [
        [0, '', 'Family recipes.', [15, 0, 1]],
        [1, 'Sauce', 'Slow simmered tomato sauce.', [34, 0, 1]],
        [2, 'Sauce > Serving', 'With pasta.', [28, 0, 1]],
        [3, 'Bread', 'A crusty loaf.', [21, 0, 1]],
      ]],
      ['2', [
        [0, '', 'Family recipes.', [15, 0, 1]],
        [1, 'Sauce', 'Slow simmered tomato sauce.', [34, 0, 1]],
        [2, 'Sauce > Serving', 'With pasta and basil.', [38, 0, 1]],
        [3, 'Bread', 'A crusty loaf.', [21, 0, 1]],
      ]],
    ],
  )
})

/**
 * The worker stops during the `at`th embedding asked for, as the runtime stops
 * one that has used its CPU time: `stopping` aborts, and that embedding never
 * comes back.
 */
function stopsAt(at: number, embed: (text: string) => Promise<number[]>) {
  const controller = new AbortController()
  let asked = 0
  return {
    stopping: controller.signal,
    embed: async (text: string) => {
      if (++asked < at) return await embed(text)
      controller.abort('cpu')
      return await new Promise<number[]>(() => {})
    },
  }
}

const small: FileRow = { ...note, id: '00000000-0000-4000-8000-000000000004', path: 'b.md', content: '# B\n\nText.\n' }

Deno.test('a stop after the request kept a new embedding brings its unfinished jobs back within seconds', async () => {
  const { store, replaced, retried, moved } = fakeStore([small, recipes, note])
  // The small note takes one embedding; the worker stops during recipes' second.
  const { stopping, embed: stoppingEmbed } = stopsAt(3, embed)
  const outcome = await processBatch([job(10, small.id), job(11, recipes.id), job(12, note.id)], store, stoppingEmbed, stopping)
  assertEquals(outcome, {
    completed: [job(10, small.id)],
    failed: [{ ...job(11, recipes.id), error: 'cpu' }, { ...job(12, note.id), error: 'cpu' }],
  })
  assertEquals(replaced.map((write) => write.fileId), [small.id])
  assertEquals(retried, [{ jobIds: [10, 11, 12], seconds: RETRY_AFTER_PROGRESS_SECONDS }])
  // The file that had a turn and needs another waits behind the rest.
  assertEquals(moved, [{ jobId: 11, seconds: RETRY_AFTER_PROGRESS_SECONDS }])
})

Deno.test('a stop before the request kept any new embedding leaves its jobs to their visibility timeout', async () => {
  const { store, retried } = fakeStore([recipes, note])
  // On a host where not even one embedding fits, the worker stops during the first.
  const { stopping, embed: stoppingEmbed } = stopsAt(1, embed)
  const outcome = await processBatch([job(13, recipes.id), job(14, note.id)], store, stoppingEmbed, stopping)
  assertEquals(outcome.failed, [{ ...job(13, recipes.id), error: 'cpu' }, { ...job(14, note.id), error: 'cpu' }])
  assertEquals(retried, [])
})

Deno.test('a job that failed before any progress waits out its visibility timeout, even when its batch stops after progress', async () => {
  const broken: FileRow = { ...note, id: '00000000-0000-4000-8000-000000000005', path: 'broken.md', content: '# Broken\n\nUnreadable.\n' }
  const { store, retried } = fakeStore([broken, recipes])
  const failing = async (text: string) => {
    if (text.includes('Unreadable')) throw new Error('model unavailable')
    return await embed(text)
  }
  // The broken note fails at its embedding; the worker stops during recipes' second.
  const { stopping, embed: stoppingEmbed } = stopsAt(3, failing)
  const outcome = await processBatch([job(15, broken.id), job(16, recipes.id)], store, stoppingEmbed, stopping)
  assertEquals(outcome.failed, [{ ...job(15, broken.id), error: 'model unavailable' }, { ...job(16, recipes.id), error: 'cpu' }])
  assertEquals(retried, [{ jobIds: [16], seconds: RETRY_AFTER_PROGRESS_SECONDS }])
})

Deno.test('when bringing the jobs back early fails, the batch still answers and their timeout brings them back', async () => {
  const { store } = fakeStore([recipes])
  const { stopping, embed: stoppingEmbed } = stopsAt(2, embed)
  const retryFails: PassageStore = { ...store, retryIn: () => Promise.reject(new Error('connection lost')) }
  const outcome = await processBatch([job(17, recipes.id)], retryFails, stoppingEmbed, stopping)
  assertEquals(outcome, { completed: [], failed: [{ ...job(17, recipes.id), error: 'cpu' }] })
})

Deno.test('once the worker is stopping, no new embedding starts', async () => {
  inputs.length = 0
  const { store, replaced } = fakeStore([recipes])
  const controller = new AbortController()
  // The stop comes as the second embedding is made, and that one does come back.
  const stopsAfterSecond = async (text: string) => {
    const embedding = await embed(text)
    if (inputs.length === 2) controller.abort('cpu')
    return embedding
  }
  // The next job starting shows the stopped one has ended. Its file is gone, so it just finishes.
  const gone = '00000000-0000-4000-8000-000000000006'
  const next = Promise.withResolvers<void>()
  const watched: PassageStore = {
    ...store,
    file: (fileId) => {
      if (fileId === gone) next.resolve()
      return store.file(fileId)
    },
  }
  await processBatch([job(18, recipes.id), job(19, gone)], watched, stopsAfterSecond, controller.signal)
  await next.promise
  assertEquals(inputs, ['Family recipes.', 'Sauce\n\nSlow simmered tomato sauce.'])
  assertEquals(replaced, [])
})

/** An `embed` that never answers its `at`th call, as when the runtime kills the worker in the middle of it, and tells of it. */
function killedAt(at: number) {
  const killed = Promise.withResolvers<'killed'>()
  let asked = 0
  return {
    killed: killed.promise,
    embed: async (text: string) => {
      if (++asked < at) return await embed(text)
      killed.resolve('killed')
      return await new Promise<number[]>(() => {})
    },
  }
}
const goesOn = new AbortController().signal

Deno.test('a worker killed without a word has its jobs come back within seconds, once the request has kept an embedding', async () => {
  const { store, replaced, retried, moved } = fakeStore([recipes, note])
  const first = killedAt(3)
  assertEquals(await Promise.race([processBatch([job(20, recipes.id), job(21, note.id)], store, first.embed, goesOn), first.killed]), 'killed')
  assertEquals(retried, [{ jobIds: [20, 21], seconds: RETRY_AFTER_PROGRESS_SECONDS }])
  assertEquals(moved, [{ jobId: 20, seconds: RETRY_AFTER_PROGRESS_SECONDS }])
  assertEquals(replaced, [])

  const none = fakeStore([recipes])
  const at = killedAt(1)
  assertEquals(await Promise.race([processBatch([job(22, recipes.id)], none.store, at.embed, goesOn), at.killed]), 'killed')
  assertEquals([none.retried, none.moved], [[], []])
})

Deno.test('a worker that made an embedding for an earlier request may have no time for another: its jobs come back within seconds from the start', async () => {
  const { store, retried } = fakeStore([small, note])
  const worker = newWorker()
  const { killed, embed: killedEmbed } = killedAt(2)
  await processBatch([job(23, small.id)], store, killedEmbed, goesOn, worker)
  retried.length = 0
  assertEquals(await Promise.race([processBatch([job(24, note.id)], store, killedEmbed, goesOn, worker), killed]), 'killed')
  assertEquals(retried, [{ jobIds: [24], seconds: RETRY_AFTER_PROGRESS_SECONDS }])
})

Deno.test('when a worker has several requests at once, one new embedding brings back the jobs of all of them', async () => {
  const { store, retried } = fakeStore([recipes, note, small])
  const worker = newWorker()
  const { killed, embed: killedEmbed } = killedAt(4)
  // Each request is at its first embedding when the worker keeps one, and it is killed soon after.
  const batches = [[job(27, recipes.id)], [job(28, note.id), job(29, small.id)]].map((jobs) => processBatch(jobs, store, killedEmbed, goesOn, worker))
  assertEquals(await Promise.race([...batches, killed]), 'killed')
  assertEquals(retried, [
    { jobIds: [27], seconds: RETRY_AFTER_PROGRESS_SECONDS },
    { jobIds: [28, 29], seconds: RETRY_AFTER_PROGRESS_SECONDS },
  ])

  // One that has answered is no longer under way: its jobs are done, or wait out their timeout.
  const answered = fakeStore([small])
  const later = newWorker()
  await processBatch([job(30, small.id)], answered.store, embed, goesOn, later)
  assertEquals(later.underWay.size, 0)
})

Deno.test('a file moved to the end of the queue finishes the job it has there', async () => {
  const { store, replaced } = fakeStore([recipes])
  await processJobs([job(25, recipes.id)], store, embed)
  assertEquals(replaced.map((write) => write.jobId), [125])
  // Another request had finished it: there is nothing to move, and nothing is lost.
  const gone = fakeStore([recipes])
  await processJobs([job(26, recipes.id)], { ...gone.store, toTheEnd: async () => null }, embed)
  assertEquals(gone.replaced.map((write) => [write.jobId, write.rows.length]), [[26, 4]])
})

Deno.test('many long notes, each worker killed at its third embedding: all finish, nothing is embedded twice, and a small edit waits for one turn of each at most', async () => {
  inputs.length = 0
  const long = Array.from({ length: 12 }, (_, index): FileRow => ({
    ...note,
    id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
    path: `long-${index}.md`,
    content: Array.from({ length: 9 }, (_, part) => `# Part ${part} of ${index}\n\nText.\n`).join('\n'),
  }))
  const { store, replaced } = fakeStore([...long, small])
  // The queue as pgmq keeps it: the oldest job first.
  let next = 1
  let queue = [...long, small].map((file) => job(next++, file.id))
  const finish = (jobId: number) => {
    queue = queue.filter((waiting) => waiting.jobId !== jobId)
  }
  const queued: PassageStore = {
    ...store,
    replace: async (file, rows, jobId) => {
      await store.replace(file, rows, jobId)
      finish(jobId)
    },
    toTheEnd: async ({ jobId, fileId }) => {
      finish(jobId)
      queue.push(job(next, fileId))
      return next++
    },
  }
  let requests = 0
  let smallAfter = 0
  while (queue.length > 0 && requests < 200) {
    requests++
    const { killed, embed: killedEmbed } = killedAt(3)
    await Promise.race([processBatch(queue.slice(0, 10), queued, killedEmbed, goesOn), killed])
    if (!smallAfter && replaced.some((write) => write.fileId === small.id)) smallAfter = requests
  }
  assertEquals(queue, [])
  assertEquals([inputs.length, new Set(inputs).size], [12 * 9 + 1, 12 * 9 + 1])
  assertEquals(replaced.length, 13)
  // Two embeddings a request, and each long note takes one turn before the small one has its own.
  assertEquals([requests <= 60, smallAfter <= 13], [true, true])
})
