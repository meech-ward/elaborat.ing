import { expect, test } from 'bun:test'
import { LiveProjectionHistory } from './projection'
test('rendered edits rebase across unrelated remote source changes without guessing overlapping text', () => {
  const history = new LiveProjectionHistory()
  history.remember({ text: 'Agent. Human.', revision: 1, format: 'md' })
  history.changed([{ from: 0, to: 6, insert: 'Agent improved.' }])
  expect(history.patches(1, [{ from: 7, to: 12, expected: 'Human', insert: 'Person' }])).toEqual([
    { from: 16, to: 21, expected: 'Human', insert: 'Person' },
  ])
  expect(() => history.patches(1, [{ from: 0, to: 5, expected: 'Agent', insert: 'Peer' }])).toThrow('same passage')
})
