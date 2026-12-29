import { expect, test } from 'bun:test';
import { isReadOnly, isShownOnly, setReadOnly, subscribeReadOnly } from './readOnly';

test('read-only tells its subscribers when it changes, and only then', () => {
  const seen: boolean[] = [];
  const stop = subscribeReadOnly(() => seen.push(isReadOnly()));
  setReadOnly(true);
  setReadOnly(true);
  setReadOnly(false);
  stop();
  setReadOnly(true);
  expect(seen).toEqual([true, false]);
  setReadOnly(false);
});

test('a document only being prepared cannot be changed, and keeps its fields', () => {
  const seen: boolean[][] = [];
  const stop = subscribeReadOnly(() => seen.push([isReadOnly(), isShownOnly()]));
  setReadOnly(true, true);
  setReadOnly(true, true);
  setReadOnly(false);
  setReadOnly(true);
  setReadOnly(true, true);
  setReadOnly(false, true);
  stop();
  expect(seen).toEqual([[true, false], [false, false], [true, true], [true, false], [false, false]]);
});
