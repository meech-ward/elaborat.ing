import { expect, test } from 'bun:test';
import { SourceDraftStore, rebaseDraftRegion } from './sourceDrafts';

const region = { from: 20, to: 24, expected: 'Body' };
const body = (revision = 1) => ({ kind: 'prose-edit' as const, session: 'session-test', revision, ...region, value: 'Body edited' });

test('range rebasing permits disjoint offsets and refuses overlap', () => {
  expect(rebaseDraftRegion(region, [{ from: 3, to: 8, insertLength: 9 }])).toEqual({ ...region, from: 24, to: 28 });
  expect(rebaseDraftRegion(region, [{ from: 22, to: 22, insertLength: 2 }])).toBeNull();
  expect(rebaseDraftRegion(region, [{ from: 19, to: 21, insertLength: 0 }])).toBeNull();
});

test('title, body and code edits serialize against each acknowledged compiled source range', () => {
  const sent: unknown[] = [], store = new SourceDraftStore(message => sent.push(message));
  const code = { from: 40, to: 44, expected: 'Code' };
  store.beginRender('session-test', 1); store.finishRender([region, code]);
  store.queue({ kind: 'component-value-edit', session: 'session-test', revision: 1, slot: 0, prop: 'title', value: 'Changed title' });
  store.capture(region, { value: 'Body edited', start: 11, end: 11, focused: false }, 'Body');
  store.queue(body());
  store.capture(code, { value: 'Code edited', start: 11, end: 11, focused: true }, 'Code');
  store.queue({ ...body(), ...code, value: 'Code edited' });
  expect(sent).toHaveLength(1);
  store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 4, to: 4, insertLength: 5 }] });
  const moved = { ...region, from: 25, to: 29 };
  expect(store.get(moved)?.value).toBe('Body edited');
  expect(sent).toHaveLength(1);
  store.finishRender([moved, { ...code, from: 45, to: 49 }]);
  expect(sent[1]).toEqual({ ...body(), ...moved, revision: 2, draftId: 2 });
  store.beginRender('session-test', 3, { fromRevision: 2, draftId: 2, patches: [{ from: 25, to: 29, insertLength: 11 }] });
  const movedCode = { ...code, from: 52, to: 56 };
  store.finishRender([{ from: 25, to: 36, expected: 'Body edited' }, movedCode]);
  // Its editor still has the keyboard: refused as late, it comes again.
  expect(sent[2]).toEqual({ ...body(), ...movedCode, value: 'Code edited', revision: 3, draftId: 3, open: true });
  store.beginRender('session-test', 4, { fromRevision: 3, draftId: 3, patches: [{ from: 52, to: 56, insertLength: 11 }] });
  store.finishRender([{ from: 25, to: 36, expected: 'Body edited' }, { from: 52, to: 63, expected: 'Code edited' }]);
  expect(store.recovery).toEqual([]);
});

test('an edit already sent is not called interrupted when its editor closes before the answer', () => {
  const store = new SourceDraftStore(() => {});
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.capture(region, { value: 'Body edited', start: 11, end: 11, focused: false }, 'Body');
  store.queue(body());
  // The same revision renders again, without the editor, before the app answers.
  store.beginRender('session-test', 1); store.finishRender([]);
  expect(store.recovery).toEqual([]);
  store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 11 }] });
  store.finishRender([]);
  expect(store.recovery).toEqual([]);
  // Refused, it is kept for recovery all the same.
  store.capture(region, { value: 'Body again', start: 0, end: 0, focused: false }, 'Body');
  store.queue({ ...body(2), value: 'Body again' });
  store.beginRender('session-test', 2); store.finishRender([]);
  store.settle(2, 'rejected', 'Refused.');
  expect(store.recovery).toEqual([{ value: 'Body again', reason: 'Refused.' }]);
});

test('external revisions and mismatched new baselines retain drafts without sending stale edits', () => {
  for (const external of [true, false]) {
    const sent: unknown[] = [], store = new SourceDraftStore(message => sent.push(message));
    store.beginRender('session-test', 1); store.finishRender([region]);
    store.queue({ kind: 'component-value-edit', session: 'session-test', revision: 1, slot: 0, prop: 'title', value: 'Title' });
    store.capture(region, { value: 'Body edited', start: 11, end: 11, focused: true }, 'Body');
    store.queue(body());
    store.beginRender('session-test', 2, external ? undefined : { fromRevision: 1, patches: [] });
    store.finishRender([{ ...region, expected: 'Else' }]);
    expect(sent).toHaveLength(1);
    expect(store.recovery.some(draft => draft.value === 'Body edited')).toBe(true);
    expect(store.get(region)).toBeUndefined();
  }
});

test('Escape baseline clears an unsent draft and stale callers cannot submit', () => {
  const sent: unknown[] = [], store = new SourceDraftStore(message => sent.push(message));
  store.beginRender('session-test', 2); store.finishRender([region]);
  store.capture(region, { value: 'Body edited', start: 0, end: 0, focused: true }, 'Body');
  store.capture(region, { value: 'Body', start: 0, end: 0, focused: false }, 'Body');
  expect(store.get(region)).toBeUndefined();
  store.queue(body(1));
  expect(sent).toEqual([]);
  expect(store.recovery[0].value).toBe('Body edited');
});

test('a newly focused unchanged field keeps its caret across a disjoint acknowledgement', () => {
  const store = new SourceDraftStore(() => {});
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.capture(region, { value: 'Body', start: 2, end: 2, focused: true }, 'Body');
  store.beginRender('session-test', 2, { fromRevision: 1, patches: [{ from: 0, to: 0, insertLength: 3 }] });
  const moved = { ...region, from: 23, to: 27 };
  store.finishRender([moved]);
  expect(store.get(moved)).toMatchObject({ value: 'Body', start: 2, end: 2, focused: true });
  expect(store.recovery).toEqual([]);
});

test('pending covers the serialized queue and explicit rejection retains input while unblocking it', () => {
  const states: boolean[] = [], sent: unknown[] = [];
  const store = new SourceDraftStore(message => sent.push(message), pending => states.push(pending));
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.queue(body());
  expect(states.at(-1)).toBe(true);
  expect(store.settle(99, 'rejected', 'Unrelated reply.')).toBeNull();
  expect(states.at(-1)).toBe(true);
  // The settled edit comes back, so the text that sent it can send again.
  expect(store.settle(1, 'rejected', 'Source refused the edit.')).toMatchObject({ ...body(), draftId: 1 });
  expect(states.at(-1)).toBe(false);
  expect(store.recovery[0].value).toBe('Body edited');
  expect(store.settle(1, 'rejected', 'Source refused the edit.')).toBeNull();
});

test('a body acknowledgement releases an omitted title only when its fresh supported component matches', () => {
  const original = [{ index: 0, element: 'Note', supported: true }];
  for (const next of [original, [], [{ index: 0, element: 'Warning', supported: true }], [{ index: 0, element: 'Note', supported: false }]]) {
    const sent: unknown[] = [], store = new SourceDraftStore(message => sent.push(message));
    store.beginRender('session-test', 1, undefined, original); store.finishRender([region]);
    store.queue(body());
    store.queue({ kind: 'component-value-edit', session: 'session-test', revision: 1, slot: 0, prop: 'title', value: 'New title' });
    expect(sent).toHaveLength(1);
    store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 11 }] }, next);
    store.finishRender([{ from: 20, to: 31, expected: 'Body edited' }]);
    if (next === original) {
      expect(sent[1]).toMatchObject({ kind: 'component-value-edit', draftId: 2, revision: 2, value: 'New title' });
      expect(store.recovery).toEqual([]);
    } else {
      expect(sent).toHaveLength(1);
      expect(store.recovery.some(draft => draft.value === 'New title')).toBe(true);
    }
  }
});

test('an active omitted-title draft survives a body ack and its own insertion ack clears it', () => {
  const sent: unknown[] = [], store = new SourceDraftStore(message => sent.push(message));
  const slots = [{ index: 0, element: 'Note', supported: true }];
  const anchor = { from: 5, to: 5, expected: '' };
  store.beginRender('session-test', 1, undefined, slots); store.finishRender([region, anchor]);
  store.queue(body());
  store.capture(anchor, { value: 'My title', start: 8, end: 8, focused: true }, 'Note');
  store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 11 }] }, slots);
  store.finishRender([{ from: 20, to: 31, expected: 'Body edited' }, anchor]);
  expect(store.get(anchor)).toMatchObject({ value: 'My title', focused: true, start: 8 });
  store.queue({ kind: 'component-value-edit', session: 'session-test', revision: 2, slot: 0, prop: 'title', value: 'My title' }, 'My title', anchor);
  store.beginRender('session-test', 3, { fromRevision: 2, draftId: 2, patches: [{ from: 5, to: 5, insertLength: 17 }] }, slots);
  store.finishRender([{ from: 12, to: 22, expected: '"My title"' }]);
  expect(store.get(anchor)).toBeUndefined();
  expect(store.recovery).toEqual([]);
});

test('a focused table edit stays pending through its acknowledgement while newer input survives at the verified leaf', () => {
  const states: boolean[] = [];
  const store = new SourceDraftStore(() => {}, pending => states.push(pending));
  store.beginRender('session-test', 1);
  store.finishRender([region]);
  const selection = { start: 2, end: 2, focused: true };
  store.capture(region, { ...selection, value: 'A|B' }, 'Body', true);
  expect(states).toEqual([true]);
  store.queue({ ...body(), value: 'A|B' });
  store.capture(region, { ...selection, value: 'A|B!' }, 'Body', true);
  const next = { from: 20, to: 24, expected: 'A\\|B' };
  store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 4 }] });
  expect(store.cell({ ...next, to: 23 }, 'A|B')).toBeUndefined();
  expect(store.cell(next, 'unrelated')).toBeUndefined();
  expect(store.cell(next, 'A|B')).toMatchObject({ ...selection, value: 'A|B!' });
  store.finishRender([next]);
  expect(states).toEqual([true]);
  store.queue({ ...body(2), ...next, value: 'A|B!' });
  const final = { from: 20, to: 25, expected: 'A\\|B!' };
  store.beginRender('session-test', 3, { fromRevision: 2, draftId: 2, patches: [{ from: 20, to: 24, insertLength: 5 }] });
  expect(store.cell(final, 'A|B!')).toMatchObject(selection);
  store.finishRender([final]);
  expect(states).toEqual([true, false]);
  expect(store.recovery).toEqual([]);
});

test('a cell typed with formatting, now several texts, is given once with what was typed since', () => {
  const store = new SourceDraftStore(() => {});
  store.beginRender('session-test', 1); store.finishRender([region]);
  expect(store.busy).toBe(false);
  store.capture(region, { value: 'Body **x** ', start: 11, end: 11, focused: true, saved: 'Body **x**' }, 'Body', true);
  store.queue({ ...body(), value: 'Body **x**', shortcut: true, caret: 11 }, 'Body **x** ', undefined, true);
  expect(store.busy).toBe(true);
  store.capture(region, { value: 'Body **x** y', start: 12, end: 12, focused: true, saved: 'Body **x** y' }, 'Body', true);
  expect(store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 10 }] })).toBe('edit');
  expect(store.takeSplit()).toMatchObject({ from: 20, to: 30, sent: 'Body **x** ', caret: 11, value: 'Body **x** y', focused: true });
  expect(store.takeSplit()).toBeNull();
  store.finishRender([]);
  expect(store.busy).toBe(false);
  expect(store.recovery).toEqual([]);
  // A newer version from elsewhere is no edit from here.
  expect(store.beginRender('session-test', 3)).toBeNull();
});

test('spaces around the words of a cell are not something to save', () => {
  const store = new SourceDraftStore(() => {});
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.capture(region, { value: ' Body ', start: 6, end: 6, focused: true, saved: 'Body' }, 'Body', true);
  store.beginRender('session-test', 2); store.finishRender([]);
  expect(store.recovery).toEqual([]);
});

/** A store with `texts` on the page, each `[from, text]` long, and what it says. */
function open(texts: [number, string][] = [[20, 'Body']]) {
  const sent: { value?: string; open?: boolean; from?: number; to?: number; expected?: string; revision: number }[] = [], pending: boolean[] = [];
  const store = new SourceDraftStore(message => sent.push(message), now => pending.push(now));
  const at = ([from, text]: [number, string]) => ({ from, to: from + text.length, expected: text, baseline: text });
  store.beginRender('session-test', 1); store.finishRender(texts.map(at));
  let revision = 1;
  return {
    store, sent, pending, at,
    /** The keyboard is in `text` at `from`, which now says `value`. */
    type: (from: number, text: string, value: string, focused = true, saved?: string) =>
      store.capture(at([from, text]), { value, start: value.length, end: value.length, focused, saved }, text),
    queue: (from: number, text: string, value: string) => store.queue({ ...body(revision), ...region, ...at([from, text]), value }),
    /** The page answers the edit `draftId` of `text` at `from` with a version that has `written` there. */
    answer: (draftId: number, from: number, text: string, written: string, now: [number, string][]) => {
      const own = store.beginRender('session-test', revision + 1, { fromRevision: revision, draftId, patches: [{ from, to: from + text.length, insertLength: written.length }] });
      revision++;
      store.finishRender(now.map(at));
      return own;
    },
    /** A version made elsewhere. */
    change: (now: [number, string][], typedOn?: () => void) => {
      store.beginRender('session-test', ++revision);
      typedOn?.();
      store.finishRender(now.map(at));
    },
  };
}

test('text in an open field is unsaved from its first letter until the note has it', () => {
  const { store, sent, pending, type, queue, answer } = open();
  type(20, 'Body', 'Body');
  expect(pending).toEqual([]);
  type(20, 'Body', 'Body a');
  expect(pending).toEqual([true]);
  queue(20, 'Body', 'Body a');
  expect(sent).toMatchObject([{ value: 'Body a', open: true }]);
  expect(answer(1, 20, 'Body', 'Body a', [[20, 'Body a']])).toBe('text');
  expect(pending).toEqual([true, false]);
  expect(store.get({ from: 20, to: 26, expected: 'Body a' })).toMatchObject({ value: 'Body a', focused: true });
  expect(store.recovery).toEqual([]);
});

test('text typed while the text before it is on its way goes on in the version made with that', () => {
  const { store, sent, pending, type, queue, answer } = open();
  type(20, 'Body', 'Body a');
  queue(20, 'Body', 'Body a');
  type(20, 'Body', 'Body ab');
  queue(20, 'Body', 'Body ab');
  expect(sent).toHaveLength(1);
  expect(store.going(region)).toBe('Body ab');
  type(20, 'Body', 'Body abc');
  answer(1, 20, 'Body', 'Body a', [[20, 'Body a']]);
  // The next goes at once, to where the text is now, and the letter after it is still unsaved.
  expect(sent[1]).toMatchObject({ value: 'Body ab', from: 20, to: 26, expected: 'Body a', revision: 2 });
  expect(store.get({ from: 20, to: 26, expected: 'Body a' })).toMatchObject({ value: 'Body abc', focused: true });
  answer(2, 20, 'Body a', 'Body ab', [[20, 'Body ab']]);
  expect(pending).toEqual([true]);
  expect(store.recovery).toEqual([]);
});

test('text left with more of it still to go is not called interrupted, and arrives', () => {
  const { store, sent, pending, type, queue, answer } = open();
  type(20, 'Body', 'Body a');
  queue(20, 'Body', 'Body a');
  type(20, 'Body', 'Body ab', false);
  queue(20, 'Body', 'Body ab');
  answer(1, 20, 'Body', 'Body a', [[20, 'Body a']]);
  expect(sent[1]).toMatchObject({ value: 'Body ab', from: 20, to: 26, expected: 'Body a' });
  expect(sent[1].open).toBeUndefined();
  answer(2, 20, 'Body a', 'Body ab', [[20, 'Body ab']]);
  expect(pending).toEqual([true, false]);
  expect(store.get({ from: 20, to: 27, expected: 'Body ab' })).toBeUndefined();
  expect(store.recovery).toEqual([]);
});

test('a change made elsewhere leaves what is typed in a field still on screen, and says what else it interrupted', () => {
  // The field is still there, further down, and holds what was typed.
  const { store, sent, type, queue, change } = open();
  type(20, 'Body', 'Body a');
  queue(20, 'Body', 'Body a');
  change([[30, 'Body']], () => type(30, 'Body', 'Body a'));
  expect(store.recovery).toEqual([]);
  queue(30, 'Body', 'Body a');
  expect(sent[1]).toMatchObject({ value: 'Body a', from: 30, revision: 2 });
  // It has the text already.
  change([[30, 'Body a']]);
  expect(store.recovery).toEqual([]);
  // Its text was changed there, and the field was made anew.
  type(30, 'Body a', 'Body b');
  change([[30, 'Else']]);
  expect(store.recovery).toEqual([{ value: 'Body b', reason: 'A source update interrupted this draft.' }]);
});

test('text refused while its field is open is no longer on its way, until more is typed or the field is left', () => {
  const { store, sent, pending, type, queue } = open();
  type(20, 'Body', 'Body {');
  queue(20, 'Body', 'Body {');
  store.settle(1, 'rejected', 'Refused.');
  expect(pending.at(-1)).toBe(false);
  expect(store.recovery).toEqual([]);
  expect(store.get(region)).toMatchObject({ value: 'Body {' });
  type(20, 'Body', 'Body {a');
  expect(pending.at(-1)).toBe(true);
  type(20, 'Body', 'Body {', false);
  queue(20, 'Body', 'Body {');
  expect(sent).toHaveLength(2);
  store.settle(2, 'rejected', 'Refused.');
  expect(store.recovery).toEqual([{ value: 'Body {', reason: 'Refused.' }]);
});

test('text the note took but reads otherwise is no longer on its way, until more is typed', () => {
  const sent: unknown[] = [], pending: boolean[] = [];
  const store = new SourceDraftStore(message => sent.push(message), value => pending.push(value));
  store.beginRender('session-test', 1); store.finishRender([{ ...region, baseline: 'Body' }]);
  const type = (from: typeof region, value: string, baseline: string) => store.capture(from, { value, start: value.length, end: value.length, focused: true }, baseline);
  type(region, 'Body\n more', 'Body');
  store.queue({ ...body(), value: 'Body\n more' });
  store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 10 }] });
  const next = { from: 20, to: 30, expected: 'Body\n more' };
  // Markdown leaves out the space that starts the line; the field still shows it.
  type(next, 'Body\n more', 'Body\nmore');
  store.finishRender([{ ...next, baseline: 'Body\nmore' }]);
  expect(pending.at(-1)).toBe(false);
  type(next, 'Body\n more!', 'Body\nmore');
  expect(pending.at(-1)).toBe(true);
  expect(sent).toHaveLength(1);
});

test('while the note is only being prepared nothing is sent, and it goes with the next version', () => {
  const { store, sent, pending, type, queue, at } = open();
  store.setTakes('later');
  store.beginRender('session-test', 1); store.finishRender([at([20, 'Body'])]);
  type(20, 'Body', 'Body a');
  queue(20, 'Body', 'Body a');
  expect(sent).toEqual([]);
  expect(pending).toEqual([true]);
  store.setTakes('edits');
  store.beginRender('session-test', 1); store.finishRender([at([20, 'Body'])]);
  expect(sent).toMatchObject([{ value: 'Body a' }]);
});

test('text in a field of a note that became read-only is not waited for', () => {
  const { store, pending, type, at } = open();
  type(20, 'Body', 'Body a');
  store.setTakes('none');
  store.beginRender('session-test', 1); store.finishRender([at([20, 'Body'])]);
  expect(pending).toEqual([true, false]);
});

test('half a number, and line breaks at the ends of a component\'s text, are not something to save', () => {
  const { pending, type } = open([[20, '7'], [40, 'Text']]);
  type(20, '7', '7.', true, '7');
  type(40, 'Text', 'Text\n\n', true, 'Text');
  expect(pending).toEqual([]);
});

test('a component\'s text that is several paragraphs now is given once, for the caret and what was typed since', () => {
  const { store, type, queue } = open();
  type(20, 'Body', 'One\n\nTwo');
  queue(20, 'Body', 'One\n\nTwo');
  type(20, 'Body', 'One\n\nTwo!');
  expect(store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 10 }] })).toBe('text');
  const paragraphs = [{ from: 21, to: 24, expected: 'One', baseline: 'One' }, { from: 26, to: 29, expected: 'Two', baseline: 'Two' }];
  expect(store.takeSplit(paragraphs)).toMatchObject({ from: 20, to: 30, sent: 'One\n\nTwo', value: 'One\n\nTwo!', cell: false });
  store.finishRender(paragraphs);
  expect(store.recovery).toEqual([]);
});

test('a title typed where there was none goes on in the property made for it', () => {
  const { store, sent, pending } = open([]);
  const slots = [{ index: 0, element: 'Note', supported: true }], place = { from: 5, to: 5, expected: '' };
  store.beginRender('session-test', 1, undefined, slots); store.finishRender([place]);
  store.capture(place, { value: 'My', start: 2, end: 2, focused: true }, 'Note');
  store.queue({ kind: 'component-value-edit', session: 'session-test', revision: 1, slot: 0, prop: 'title', value: 'My' }, 'My', place);
  store.capture(place, { value: 'My title', start: 8, end: 8, focused: true }, 'Note');
  expect(sent).toMatchObject([{ value: 'My', open: true }]);
  expect(store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 5, to: 5, insertLength: 11 }] }, slots)).toBe('edit');
  const title = { from: 12, to: 16, expected: '"My"' };
  expect(store.get(title, 'My')).toMatchObject({ value: 'My title', focused: true });
  store.finishRender([{ ...title, baseline: 'My' }]);
  expect(store.get(title)).toMatchObject({ value: 'My title', focused: true });
  expect(pending).toEqual([true]);
  expect(store.recovery).toEqual([]);
});

const others = (from: number, to: number, insertLength: number, fromRevision = 1) => ({ fromRevision, others: true, patches: [{ from, to, insertLength }] });
/** A field at `region` with `typed` in it, open and with the caret at its end, as someone else's version of the note comes. */
const typing = (typed: string, cell = false) => {
  const sent: unknown[] = [], store = new SourceDraftStore(message => sent.push(message));
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.capture(region, { value: typed, start: typed.length, end: typed.length, focused: true }, 'Body', cell);
  return { store, sent };
};

test('what is typed in a field stays there when someone else changes the note around it', () => {
  const { store } = typing('Body typed');
  expect(store.touched(others(3, 3, 6).patches)).toBe(false);
  store.beginRender('session-test', 2, others(3, 3, 6));
  const moved = { ...region, from: 26, to: 30 };
  expect(store.get(moved, 'Body')).toMatchObject({ value: 'Body typed', start: 10, focused: true });
  store.finishRender([moved]);
  expect(store.recovery).toEqual([]);
});

test('and beside what they write in the same field', () => {
  for (const cell of [false, true]) {
    const { store } = typing('Body typed', cell);
    expect(store.touched(others(20, 20, 4).patches)).toBe(true);
    store.beginRender('session-test', 2, others(20, 20, 4));
    const now = { from: 20, to: 28, expected: 'New Body' };
    // Asked twice, as React draws twice, it answers the same.
    for (let time = 0; time < 2; time++)
      expect(cell ? store.cell(now, 'New Body') : store.get(now, 'New Body')).toMatchObject({ value: 'New Body typed', start: 14, end: 14, focused: true });
    store.finishRender([now]);
    expect(store.recovery).toEqual([]);
  }
});

test('a text beside it that they added is not the one it was typed in', () => {
  const { store } = typing('Body typed', true);
  // `x | ` put before the cell: both cells touch the place.
  store.beginRender('session-test', 2, others(20, 20, 4));
  const added = { from: 20, to: 21, expected: 'x' }, own = { from: 24, to: 28, expected: 'Body' };
  expect(store.cell(added, 'x')).toBeUndefined();
  expect(store.cell(own, 'Body')).toMatchObject({ value: 'Body typed' });
  store.finishRender([added, own]);
  expect(store.recovery).toEqual([]);
});

test('of a text that became several, the one typed in takes it', () => {
  const { store } = typing('Body typed', true);
  // `**Bo**dy`
  store.beginRender('session-test', 2, { fromRevision: 1, others: true, patches: [{ from: 20, to: 20, insertLength: 2 }, { from: 22, to: 22, insertLength: 2 }] });
  const first = { from: 22, to: 24, expected: 'Bo', baseline: 'Bo' }, second = { from: 26, to: 28, expected: 'dy', baseline: 'dy' };
  expect(store.cell(first, 'Bo')).toBeUndefined();
  expect(store.cell(second, 'dy')).toBeUndefined();
  expect(store.placeByTyping([first, second], true)).toEqual([second]);
  expect(store.get(second)).toMatchObject({ value: 'dy typed', start: 8 });
  store.finishRender([first, second]);
  expect(store.recovery).toEqual([]);
});

test('typed in a field someone else took out, it can be recovered', () => {
  const { store } = typing('Body typed');
  store.beginRender('session-test', 2, others(10, 40, 0));
  expect(store.get({ from: 10, to: 14, expected: 'Next' }, 'Next')).toBeUndefined();
  store.finishRender([{ from: 10, to: 14, expected: 'Next' }]);
  expect(store.recovery.map(item => item.value)).toEqual(['Body typed']);
});

test('typed in a text that took in what is beside it, it goes on in that one', () => {
  for (const [typed, patch, now, baseline, value, start] of [
    ['Body typed', { from: 25, to: 25, insertLength: 4 }, { from: 20, to: 29 }, 'Body\nNew', 'Body typed\nNew', 10],
    ['Body typed', { from: 19, to: 19, insertLength: 4 }, { from: 19, to: 28 }, 'New Body', 'New Body typed', 14],
  ] as const) {
    const { store } = typing(typed, true);
    expect(store.touched([patch])).toBe(false);
    store.beginRender('session-test', 2, { fromRevision: 1, others: true, patches: [patch] });
    const field = { ...now, expected: baseline, baseline };
    expect(store.placeByTyping([field], true)).toEqual([field]);
    expect(store.get(field)).toMatchObject({ value, start, focused: true });
    store.finishRender([field]);
    expect(store.recovery).toEqual([]);
  }
});

test('the keyboard goes on in the text its own became, with all of it saved', () => {
  const { store } = typing('Body', true);
  store.beginRender('session-test', 2, { fromRevision: 1, others: true, patches: [{ from: 20, to: 20, insertLength: 2 }, { from: 22, to: 22, insertLength: 2 }] });
  const texts = [{ from: 22, to: 24, expected: 'Bo', baseline: 'Bo' }, { from: 26, to: 28, expected: 'dy', baseline: 'dy' }];
  expect(store.placeByTyping(texts, true)).toEqual([texts[1]]);
  expect(store.get(texts[1])).toMatchObject({ value: 'dy', start: 2, focused: true });
});

test('a word put in the empty cell typed in is in that cell, not in the one beside it', () => {
  const store = new SourceDraftStore(() => {}), empty = { from: 20, to: 20, expected: '' };
  store.beginRender('session-test', 1); store.finishRender([empty]);
  store.capture(empty, { value: 'typed', start: 5, end: 5, focused: true }, '', true);
  // `|  | b |`: `New ` right after the bar, before the space the cell's text starts after.
  store.beginRender('session-test', 2, others(19, 19, 4));
  const cell = { from: 19, to: 22, expected: 'New', baseline: 'New' }, next = { from: 27, to: 28, expected: 'b', baseline: 'b' };
  expect(store.placeByTyping([next, cell], true)).toEqual([cell]);
  expect(store.get(cell)).toMatchObject({ value: 'typedNew', start: 5 });
});

test('of a row that moved, the cell typed in goes on where it is now', () => {
  for (const typed of ['Body typed', 'Body']) {
    const { store } = typing(typed, true);
    store.beginRender('session-test', 2, { fromRevision: 1, others: true, patches: [{ from: 10, to: 40, insertLength: 0 }, { from: 60, to: 60, insertLength: 30 }] });
    const same = { from: 12, to: 16, expected: 'Body', baseline: 'Body' }, moved = { from: 40, to: 44, expected: 'Body', baseline: 'Body' };
    expect(store.cell(same, 'Body')).toBeUndefined();
    expect(store.placeByTyping([same, moved], true)).toEqual([moved]);
    expect(store.get(moved)).toMatchObject({ value: typed, start: typed.length, focused: true });
    store.finishRender([same, moved]);
    expect(store.recovery).toEqual([]);
  }
});

test('undo in a field puts the caret where the typing began, wherever it was when the field was last looked at', () => {
  const store = new SourceDraftStore(() => {});
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.capture(region, { value: 'Body', start: 1, end: 1, focused: true }, 'Body');
  store.capture(region, { value: 'Body t', start: 6, end: 6, focused: true }, 'Body');
  expect(store.step(region, 'undo')).toEqual({ value: 'Body', start: 4, end: 4 });
});

test('all of a field is taken out: its text is not sent, and is offered for another place first', () => {
  const { store, sent } = typing('Body typed');
  // The space before a property goes with it, and nothing after it.
  expect(store.touched(others(19, 24, 0).patches)).toBe(false);
  store.beginRender('session-test', 2, others(19, 24, 0));
  expect(store.placeByTyping([], false)).toEqual([]);
  const offered: string[] = [];
  store.landRest(field => { offered.push(field.value); return false; });
  store.finishRender([]);
  expect(offered).toEqual(['Body typed']);
  expect(sent).toEqual([]);
  expect(store.recovery.map(item => item.value)).toEqual(['Body typed']);
});

test('undo of what was typed in a field goes on in the version made with others\' changes', () => {
  const { store } = typing('Body t');
  store.capture(region, { value: 'Body typed', start: 10, end: 10, focused: true }, 'Body');
  store.beginRender('session-test', 2, others(20, 20, 4));
  const field = { from: 20, to: 28, expected: 'New Body', baseline: 'New Body' };
  expect(store.get(field, 'New Body')).toMatchObject({ value: 'New Body typed' });
  store.finishRender([field]);
  expect(store.step(field, 'undo')).toEqual({ value: 'New Body', start: 8, end: 8 });
  expect(store.step(field, 'undo')).toBeNull();
  expect(store.step(field, 'redo')).toEqual({ value: 'New Body typed', start: 14, end: 14 });
  // What is on its way is the note's to take back.
  store.queue({ kind: 'prose-edit', session: 'session-test', revision: 2, ...field, value: 'New Body typed' });
  expect(store.step(field, 'undo')).toBeNull();
});

test('of a number both changed, the person keeps their own', () => {
  const store = new SourceDraftStore(() => {});
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.capture(region, { value: '125', start: 3, end: 3, focused: true, saved: '125', number: true }, '12');
  store.beginRender('session-test', 2, others(20, 24, 2));
  expect(store.get({ from: 20, to: 22, expected: '40' }, '40')).toMatchObject({ value: '125', saved: '125' });
});

test('a component\'s first text is found between its tags, on the line made for it', () => {
  const { store, sent } = open([]);
  const place = { from: 30, to: 32, expected: '\n\n' }, text = { from: 31, to: 36, expected: 'First' };
  store.beginRender('session-test', 1); store.finishRender([{ ...place, baseline: '' }]);
  store.capture(place, { value: 'First', start: 5, end: 5, focused: true }, '');
  store.queue({ ...body(), ...place, value: 'First' }, 'First');
  store.capture(place, { value: 'First!', start: 6, end: 6, focused: true }, '');
  expect(store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 30, to: 32, insertLength: 7, around: [1, 1] }] })).toBe('text');
  expect(store.get(text, 'First')).toMatchObject({ value: 'First!', focused: true });
  store.finishRender([{ ...text, baseline: 'First' }]);
  // Cleared, nothing stands there: its place is all of the space between the tags.
  store.capture(text, { value: '', start: 0, end: 0, focused: true }, 'First');
  store.queue({ ...body(2), ...text, value: '' }, '');
  store.beginRender('session-test', 3, { fromRevision: 2, draftId: 2, patches: [{ from: 31, to: 36, insertLength: 0 }] });
  expect(store.get(place, '')).toMatchObject({ value: '', focused: true });
  store.finishRender([{ ...place, baseline: '' }]);
  expect(sent).toHaveLength(2);
  expect(store.recovery).toEqual([]);
});

test('text the note took is not called interrupted by a change made elsewhere, and text it refused is', () => {
  for (const outcome of ['noop', 'rejected'] as const) {
    const { store, type, queue, change } = open();
    type(20, 'Body', 'one \n two');
    queue(20, 'Body', 'one \n two');
    store.settle(1, outcome);
    change([]);
    expect(store.recovery.map(item => item.value)).toEqual(outcome === 'noop' ? [] : ['one \n two']);
  }
});

test('each of the paragraphs typed in a component\'s text is known as a part of it, until they are shown', () => {
  const { store, type, queue, at } = open();
  type(20, 'Body', 'One\n\nTwo');
  queue(20, 'Body', 'One\n\nTwo');
  store.beginRender('session-test', 2, { fromRevision: 1, draftId: 1, patches: [{ from: 20, to: 24, insertLength: 8 }] });
  expect([at([20, 'One']), at([25, 'Two']), at([40, 'End'])].map(region => store.splits(region))).toEqual([true, true, false]);
  store.takeSplit([at([20, 'One']), at([25, 'Two'])]);
  expect(store.splits(at([20, 'One']))).toBe(false);
});

test('an edit of the note\'s prose leaves what is typed in a cell where it is', () => {
  const { store, at } = open();
  store.capture(at([20, 'Body']), { value: 'Body 5', start: 6, end: 6, focused: true }, 'Body', true);
  store.beginRender('session-test', 2, { fromRevision: 1, patches: [{ from: 3, to: 4, insertLength: 3 }] });
  expect(store.cell(at([22, 'Body']), 'Body')).toMatchObject({ value: 'Body 5', focused: true });
  store.finishRender([at([22, 'Body'])]);
  expect(store.recovery).toEqual([]);
});

test('text of a field waits while an edit of the note itself is on its way, and goes for the version made with that', () => {
  const sent: unknown[] = [], pending: boolean[] = [], note = { sending: true };
  const store = new SourceDraftStore(message => sent.push(message), value => pending.push(value), () => note.sending);
  store.beginRender('session-test', 1); store.finishRender([region]);
  store.capture(region, { value: 'Body edited', start: 11, end: 11, focused: true }, 'Body');
  store.queue(body());
  expect(sent).toEqual([]);
  expect(store.busy).toBe(true);
  expect(pending).toEqual([true]);
  // The answer to the note's own edit.
  store.beginRender('session-test', 2, { fromRevision: 1, patches: [{ from: 3, to: 4, insertLength: 3 }] });
  note.sending = false;
  store.finishRender([{ ...region, from: 22, to: 26 }]);
  expect(sent).toEqual([{ ...body(2), from: 22, to: 26, draftId: 1, open: true }]);
  expect(store.recovery).toEqual([]);
});
