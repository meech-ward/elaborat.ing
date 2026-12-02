import {expect, test} from 'bun:test'
import {componentFragment, componentStep, parseComponentFragment, resolveComponentStep} from './target'

const file = {id: '11000000-0000-4000-8000-000000000001', version: 3}
const widget = '<PrivateForm label="Example" />'
const ranges = (source: string) => [...source.matchAll(/<PrivateForm[^>]*\/>/g)].map(match => ({from: match.index!, to: match.index! + match[0].length}))

test('the same saved instance can be resolved without placing source in the URL', async () => {
  const source = 'First\n' + widget + '\nSecond\n' + widget
  const target = await componentStep(file, source, ranges(source)[1])
  const fragment = componentFragment([target])
  expect(parseComponentFragment(fragment)).toEqual([target])
  expect(atob(fragment.split('.')[1].replaceAll('-', '+').replaceAll('_','/'))).not.toContain('PrivateForm')
  expect(await resolveComponentStep(target, file.id, source, ranges(source))).toEqual(ranges(source)[1])
  expect(await resolveComponentStep(target, crypto.randomUUID(), source, ranges(source))).toBeNull()
  const other = 'Earlier prose.\n\n<PrivateForm label="Changed" />'
  const altered = await componentStep(file, other, ranges(other)[0])
  const differentSnippet: typeof target = [...target]
  differentSnippet[5] = altered[5]
  expect(await resolveComponentStep(differentSnippet, file.id, source, ranges(source))).toBeNull()
  expect(await resolveComponentStep(target, file.id, widget, ranges(widget))).toBeNull()
})

test('unrelated edits preserve a unique component, while deletion, replacement and ambiguous duplicates safely fail', async () => {
  const source = 'Earlier prose.\n\n' + widget
  const target = await componentStep(file, source, ranges(source)[0])
  const changed = 'New lead. ' + source
  expect(await resolveComponentStep(target, file.id, changed, ranges(changed))).toEqual(ranges(changed)[0])
  expect(await resolveComponentStep(target, file.id, '', [])).toBeNull()
  const duplicated = widget + '\n' + widget
  expect(await resolveComponentStep(target, file.id, duplicated, ranges(duplicated))).toBeNull()
  expect(parseComponentFragment('#component=v1.!')).toBeNull()
  expect(parseComponentFragment('#component=v1.' + 'a'.repeat(1600))).toBeNull()
})

test('five nested steps fit the versioned URL and larger or malformed selectors are rejected', async () => {
  const step = await componentStep(file, widget, ranges(widget)[0])
  const chain = Array.from({length: 5}, () => step)
  const hash = componentFragment(chain)
  expect(hash.length).toBeLessThanOrEqual(1536)
  expect(parseComponentFragment(hash)).toEqual(chain)
  expect(() => componentFragment([...chain, step])).toThrow()
  expect(parseComponentFragment(hash.replace('v1.', 'v2.'))).toBeNull()
  const invalid = [...step]
  invalid[3] = step[4]
  expect(parseComponentFragment('#component=v1.' + btoa(JSON.stringify([invalid])).replace(/=+$/, ''))).toBeNull()
})
