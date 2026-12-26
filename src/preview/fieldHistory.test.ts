import { expect, test } from 'bun:test';
import { FieldSteps, formattingKey, historyKey } from './fieldHistory';

const input = (inputType: string) => ({ inputType }) as unknown as Event;

test('undo is the browser\'s while a field has typing to take back, then the note\'s, which gets what was typed', () => {
  const steps = new FieldSteps('cell');
  // Nothing typed here: the note's own steps.
  expect(steps.next('undo')).toBe('send');
  expect(steps.leave()).toBeNull();
  steps.heard(input('insertText'), 'cell a');
  steps.heard(input('insertText'), 'cell ab');
  expect(steps.next('undo')).toBe('browser');
  steps.heard(input('historyUndo'), 'cell');
  expect(steps.next('redo')).toBe('browser');
  expect(steps.next('undo')).toBe('note');
  expect(steps.leave()).toBe('cell ab');
  // From there on both are the note's, and nothing is given twice.
  expect(steps.next('redo')).toBe('send');
  expect(steps.next('undo')).toBe('send');
  expect(steps.leave()).toBeNull();
});

test('undo stops at the text the note has, which was sent in between', () => {
  const steps = new FieldSteps('a');
  steps.heard(input('insertText'), 'ab');
  steps.sent();
  expect(steps.next('undo')).toBe('send');
  steps.heard(input('insertText'), 'abc');
  steps.heard(input('historyUndo'), 'ab');
  expect(steps.next('undo')).toBe('note');
  expect(steps.leave()).toBe('abc');
});

test('a text the app puts in the field ends the browser\'s steps in it', () => {
  const steps = new FieldSteps('a');
  steps.heard(input('insertText'), 'ab');
  steps.shows('ab');
  expect(steps.next('undo')).toBe('browser');
  steps.shows('from elsewhere');
  expect(steps.next('undo')).toBe('send');
  expect(steps.leave()).toBeNull();
});

test('the keys for undo, redo, bold and italics', () => {
  const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform);
  const key = (name: string, more: Partial<KeyboardEvent> = {}) => ({ key: name, metaKey: mac, ctrlKey: !mac, altKey: false, shiftKey: false, ...more });
  expect([historyKey(key('z')), historyKey(key('Z', { shiftKey: true })), historyKey(key('y')), historyKey(key('b'))]).toEqual(['undo', 'redo', 'redo', null]);
  expect(['b', 'I', 'u', 'x'].map(name => formattingKey(key(name)))).toEqual(['**', '*', '', null]);
  expect(formattingKey(key('b', { shiftKey: true }))).toBeNull();
  // The other key is the browser's own: on a Mac, Control+B goes back a letter.
  expect(formattingKey(key('b', { metaKey: !mac, ctrlKey: mac }))).toBeNull();
});
