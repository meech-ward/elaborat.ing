import { expect, test } from 'bun:test';
import { indentCode } from './codeFence';

/** The code after Tab or Shift+Tab, as the editor writes it, and its selection. */
const indented = (value: string, start: number, end: number, outdent: boolean) => {
  const { from, to, insert, ...selection } = indentCode(value, start, end, outdent);
  return { value: value.slice(0, from) + insert + value.slice(to), ...selection };
};

test('code Tab indents the current line without moving the caret to another line', () => {
  expect(indented('first\nsecond', 8, 8, false)).toEqual({ value: 'first\n  second', start: 10, end: 10 });
  expect(indented('  first', 1, 1, true)).toEqual({ value: 'first', start: 0, end: 0 });
  expect(indented('\tfirst', 3, 3, true)).toEqual({ value: 'first', start: 2, end: 2 });
  expect(indented('first', 3, 3, true)).toEqual({ value: 'first', start: 3, end: 3 });
  expect(indented('\nnext', 0, 0, false)).toEqual({ value: '  \nnext', start: 2, end: 2 });
});

test('Tab on one line changes only the start of that line', () => {
  expect(indentCode('first\nsecond', 8, 8, false)).toMatchObject({ from: 6, to: 6, insert: '  ' });
  expect(indentCode('first\n  second', 10, 12, true)).toMatchObject({ from: 6, to: 8, insert: '' });
});

test('code selection indentation and outdent preserve trailing unselected line', () => {
  const value = 'one\ntwo\nthree';
  const next = indented(value, 0, 8, false);
  expect(next).toEqual({ value: '  one\n  two\nthree', start: 2, end: 12 });
  expect(indented(next.value, next.start, next.end, true)).toEqual({ value, start: 0, end: 8 });
});
