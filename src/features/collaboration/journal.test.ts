import { test, expect } from 'bun:test'
import { IDBFactory } from 'fake-indexeddb'
import { LiveJournal } from './journal'

test('an uncertain batch retains its exact identity on reopen and acknowledges only its captured records', async () => {
  const factory = new IDBFactory()
  const first = new LiveJournal('one', factory)
  await first.append(new Uint8Array([1]), true)
  const records = (await first.read()).records
  const batch = { id: crypto.randomUUID(), update: 'AQ==', records: records.map(record => record.id) }
  await first.setBatch(batch)
  await first.append(new Uint8Array([2]), true)
  const reopened = new LiveJournal('one', factory)
  expect((await reopened.read()).batch).toEqual(batch)
  await reopened.acknowledge(batch)
  const remaining = await reopened.read()
  expect(remaining.records.map(record => record.order)).toEqual([1, 2])
  expect(remaining.batch).toBeNull()
  expect(remaining.records.filter(record => record.pending).map(record => [...record.update])).toEqual([[2]])
  expect((await new LiveJournal('another-account', factory).read()).records).toEqual([])
})

test('compaction never deletes a pending or newly appended record', async () => {
  const factory = new IDBFactory()
  const journal = new LiveJournal('room', factory)
  for (let index = 0; index < 128; index++) await journal.append(new Uint8Array([index]), false)
  await journal.append(new Uint8Array([200]), true)
  const captured = (await journal.read()).records
  await journal.append(new Uint8Array([201]), false)
  await journal.compact(captured, new Uint8Array([202]))
  const records = (await journal.read()).records
  expect(records).toHaveLength(3)
  expect(records.find(record => record.pending)?.update).toEqual(new Uint8Array([200]))
  expect(records.some(record => record.update[0] === 201)).toBe(true)
})

test('a captured manual snapshot replaces only private records at or before its boundary', async () => {
  const journal = new LiveJournal('manual', new IDBFactory())
  await journal.append(new Uint8Array([1]), true, false, 1)
  await journal.append(new Uint8Array([2]), true, false, 2)
  await journal.publishSnapshot(new Uint8Array([3]), 1)
  const records = (await journal.read()).records
  expect(records.find(record => record.update[0] === 1)?.pending).toBe(false)
  expect(records.find(record => record.update[0] === 2)).toMatchObject({ pending: true, publish: false })
  expect(records.find(record => record.update[0] === 3)).toMatchObject({ pending: true, publish: true })
})
