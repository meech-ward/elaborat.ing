import { expect, test } from 'bun:test';
import type { Node as PMNode } from 'prosemirror-model';
import { fluidSchema } from '../features/rendered/fluidSchema';
import { mapReadingAnchor, mapRenderedSelection, readingAnchor } from './readingPosition';

const paragraph = (text: string) => fluidSchema.node('paragraph', null, fluidSchema.text(text));
const note = (...blocks: PMNode[]) => fluidSchema.node('doc', null, blocks);
const positionOf = (doc: PMNode, text: string) => {
  let result = -1;
  doc.descendants((node, position) => {
    if (node.isText && node.text!.includes(text)) result = position + node.text!.indexOf(text);
  });
  if (result < 0) throw new Error(`Missing fixture text: ${text}`);
  return result;
};

test('keeps the same visible words when a save changes above and below the viewport', () => {
  const reading = paragraph('The paragraph being read stays exactly in place.');
  const before = note(paragraph('Before.'), reading, paragraph('After.'));
  const after = note(paragraph('Several new lines above.'), paragraph('Another new paragraph.'), reading, paragraph('Rewritten below.'));
  const anchor = readingAnchor(before, positionOf(before, 'being read'));
  expect(mapReadingAnchor(anchor, after)).toBe(positionOf(after, 'being read'));
});

test('follows an unchanged nested paragraph after blocks above it are deleted', () => {
  const quote = fluidSchema.node('blockquote', null, paragraph('A quotation being read.'));
  const before = note(paragraph('Remove this.'), paragraph('And this.'), quote, paragraph('End.'));
  const after = note(quote, paragraph('New end.'));
  expect(mapReadingAnchor(readingAnchor(before, positionOf(before, 'being read')), after))
    .toBe(positionOf(after, 'being read'));
});

test('maps an edited paragraph and falls back to a surviving position when it is deleted', () => {
  const before = note(paragraph('First.'), paragraph('The quick fox reads this.'), paragraph('Last.'));
  const after = note(paragraph('First.'), paragraph('The slow fox reads this.'), paragraph('Last.'));
  const anchor = readingAnchor(before, positionOf(before, 'reads'));
  expect(mapReadingAnchor(anchor, after)).toBe(positionOf(after, 'reads'));
  const removed = note(paragraph('First.'), paragraph('Last.'));
  expect(mapReadingAnchor(anchor, removed)).toBe(removed.child(0).nodeSize);
});

test('does not jump to an earlier duplicate paragraph when its position still maps', () => {
  const repeated = paragraph('Repeated paragraph.');
  const before = note(repeated, paragraph('Middle.'), repeated);
  const after = note(paragraph('Inserted.'), repeated, paragraph('Middle.'), repeated);
  const anchor = readingAnchor(before, positionOf(before, 'paragraph'));
  expect(mapReadingAnchor(anchor, after)).toBe(positionOf(after, 'paragraph'));
});

test('uses neighboring context for a repeated paragraph inside a widely changed range', () => {
  const repeated = paragraph('Repeated paragraph.');
  const before = note(paragraph('Old start. '.repeat(100)), repeated, paragraph('Middle.'), repeated, paragraph('Old end. '.repeat(200)));
  const after = note(paragraph('New start.'), repeated, paragraph('Middle.'), repeated, paragraph('New end.'));
  const anchor = readingAnchor(before, positionOf(before, 'paragraph'));
  expect(mapReadingAnchor(anchor, after)).toBe(positionOf(after, 'paragraph'));
});

test('keeps both ends of a backward selection inside unchanged prose between separate edits', () => {
  const selected = paragraph('Keep these selected words while edits arrive elsewhere.');
  const before = note(paragraph('Old introduction.'), selected, paragraph('Old conclusion.'));
  const after = note(paragraph('A longer revised introduction.'), paragraph('An added paragraph.'), selected, paragraph('A revised conclusion.'));
  const head = positionOf(before, 'selected words');
  const anchor = head + 'selected words'.length;
  const mappedHead = mapReadingAnchor(readingAnchor(before, head), after);
  const mappedAnchor = mapReadingAnchor(readingAnchor(before, anchor), after);
  expect(mappedHead).toBe(positionOf(after, 'selected words'));
  expect(after.textBetween(mappedHead, mappedAnchor)).toBe('selected words');
});

test('keeps a boundary beside an unchanged chart between separate edits', () => {
  const chart = fluidSchema.node('object', { id: 'unchanged-chart' });
  const before = note(paragraph('Old introduction.'), chart, paragraph('Old conclusion.'));
  const after = note(paragraph('A longer revised introduction.'), paragraph('An added paragraph.'), chart, paragraph('A revised conclusion.'));
  const boundary = before.child(0).nodeSize;
  expect(mapReadingAnchor(readingAnchor(before, boundary), after)).toBe(after.child(0).nodeSize + after.child(1).nodeSize);
});

test('editing one repeated paragraph does not move its selection into another copy', () => {
  const repeated = paragraph('Same line');
  const before = note(paragraph('Alpha'), repeated, paragraph('First context'), paragraph('Beta'), repeated, paragraph('Second context'));
  const after = note(paragraph('Alpha'), paragraph('Changed line'), paragraph('First context'), paragraph('Beta'), repeated, paragraph('Second context'));
  const start = before.child(0).nodeSize + 1 + 'Same '.length;
  const mapped = mapReadingAnchor(readingAnchor(before, start), after);
  expect(mapped).toBe(after.child(0).nodeSize + 1 + 'Changed '.length);
  expect(after.textBetween(mapped, mapped + 'line'.length)).toBe('line');
});

test('a backwards selection across paragraphs keeps its words even when only one entire block survives', () => {
  const before = note(paragraph('old'), paragraph('keep this'), paragraph('and these words'), paragraph('long tail '.repeat(20)), paragraph('end'));
  const after = note(paragraph('a longer start'), paragraph('keep this'), paragraph('and these instead'), paragraph('long tail '.repeat(20)), paragraph('done'));
  const { anchor, head } = mapRenderedSelection(before, after, {
    anchor: positionOf(before, ' words'), head: positionOf(before, 'this'),
  });
  expect(after.textBetween(head, anchor, '/')).toBe('this/and these');
});

test('a rendered selection excludes text added at its start', () => {
  const before = note(paragraph('see notes'));
  const after = note(paragraph('see our notes'));
  const { anchor, head } = mapRenderedSelection(before, after, { anchor: 5, head: 10 });
  expect(after.textBetween(anchor, head)).toBe('notes');
});

test('a new paragraph below the caret does not send it to a repeated group', () => {
  const group = [paragraph('Review'), paragraph('Ready'), paragraph('Next')];
  const before = note(...group, paragraph('Later'), ...group);
  const after = note(group[0], group[1], paragraph('Done'), group[2], paragraph('Later'), ...group);
  const caret = group[0].nodeSize + 3;
  expect(mapReadingAnchor(readingAnchor(before, caret), after)).toBe(caret);
});

test('matching the new introduction by coincidence does not move a selection', () => {
  const body = ['Left', 'Ready', 'Right', 'End of the long report'].map(paragraph);
  const before = note(paragraph('Old'), ...body, paragraph('End'));
  const after = note(paragraph('Ready'), ...body, paragraph('Done'));
  const at = positionOf(before, 'Ready');
  expect(mapRenderedSelection(before, after, { anchor: at, head: at + 5 })).toEqual({ anchor: at + 2, head: at + 7 });
});

test('heading levels and inline formatting change without shifting the selected text', () => {
  const heading = (level: number) => fluidSchema.node('heading', { level }, fluidSchema.text('Launch plan'));
  const linked = (href: string) => fluidSchema.node('paragraph', null,
    fluidSchema.text('Launch plan', [fluidSchema.marks.link.create({ href })]));
  for (const [previous, updated] of [[heading(2), heading(3)], [linked('old'), linked('new')],
    [paragraph('Launch plan'), fluidSchema.node('paragraph', null, fluidSchema.text('Launch plan', [fluidSchema.marks.strong.create()]))]]) {
    const before = note(previous, paragraph('Body'));
    const after = note(updated, paragraph('Body'));
    for (const range of [{ anchor: 10, head: 10 }, { anchor: 10, head: 8 }])
      expect(mapRenderedSelection(before, after, range)).toEqual(range);
  }
});

test('a changed title keeps its caret in the replacement block', () => {
  const before = note(paragraph('Old title'), paragraph('Body'));
  const after = note(fluidSchema.node('heading', { level: 1 }, fluidSchema.text('Updated plan')), paragraph('Body'));
  const at = positionOf(before, 'e');
  const caret = mapReadingAnchor(readingAnchor(before, at), after);
  expect(after.resolve(caret).parent).toBe(after.firstChild!);
  expect(caret).toBe('Updated plan'.length + 1);
});

test('repeated paragraphs use the neighbouring list items when both ends of a note change', () => {
  const items = fluidSchema.node('bullet_list', null, ['Pending', 'Milk', 'Pending', 'Bread'].map(label =>
    fluidSchema.node('list_item', null, paragraph(label))));
  const before = note(paragraph('Old introduction'), items, paragraph('Old ending'));
  const after = note(paragraph('A longer introduction about the groceries'), items, paragraph('Done'));
  const at = positionOf(before, 'Pending') + 2;
  expect(mapReadingAnchor(readingAnchor(before, at), after)).toBe(positionOf(after, 'Pending') + 2);
});

test('typing on an edited list item never moves to an unchanged copy with the same neighbour', () => {
  const list = (labels: string[]) => note(fluidSchema.node('bullet_list', null, labels.map(label =>
    fluidSchema.node('list_item', null, paragraph(label)))));
  for (const rest of [['Pending request', 'Pending request'], ['Owner', 'Pending request', 'Owner']]) {
    const before = list(['Pending request', ...rest]);
    const after = list(['Approved request', ...rest]);
    const start = positionOf(list(['Pending request']), 'request');
    const moved = positionOf(after, 'Approved') + 'Approved '.length;
    expect(mapRenderedSelection(before, after, { anchor: start, head: start + 7 })).toEqual({ anchor: moved, head: moved + 7 });
  }
});
