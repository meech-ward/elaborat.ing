import { expect, test } from 'bun:test';
import { EditorState } from 'prosemirror-state';
import { fluidPositionForSourceOffset, prepareFluidTransaction, projectFluidSource } from './fluidProjection';
import { decodeProjection, encodeProjection } from './projectionTransport';

test('a worker projection preserves editable source positions, marks, nested nodes and islands', async () => {
  const text = '# A\n\n- **first** item\n- second item\n\n<Counter initial={3} />\n\nEnd &amp; more.';
  const direct = await projectFluidSource(text, 'mdx');
  const copy = decodeProjection(structuredClone(encodeProjection(direct)));
  expect(copy.doc.eq(direct.doc)).toBe(true);
  expect(copy.code).toBe(direct.code);
  expect(copy.mapping.roots.map(root => root.pos)).toEqual(direct.mapping.roots.map(root => root.pos));
  for (const entry of copy.mapping.nodes) expect(entry.node).toBe(copy.doc.nodeAt(entry.pos)!);
  const at = fluidPositionForSourceOffset(copy, text.indexOf('first') + 2)!;
  const step = EditorState.create({ doc: copy.doc }).tr.insertText('ab', at).steps[0].toJSON();
  const result = await prepareFluidTransaction({ text, format: 'mdx', revision: 4 }, copy, [step]);
  expect(result.text).toBe(text.replace('first', 'fiabrst'));
});
