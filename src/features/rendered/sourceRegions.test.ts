import { expect, test } from 'bun:test';
import { applySourcePatches } from '../document';
import { encodeTextLeaf, instrumentMdxSource } from './instrumentation';
import { checkProseEdit } from './protocol';

test('code editing preserves surrounding bytes and code syntax, widening colliding fences only', async () => {
  const original = 'export const untouched = "keep";\n\n<Instruction.Implementation>\n\n```tsx title="Demo"\nconst before = 1;\n```\n\n</Instruction.Implementation>\n\nAfter.';
  const map = await instrumentMdxSource(original);
  const leaf = map.leaves.find(entry => entry.code)!;
  expect(checkProseEdit(map.leaves, leaf)).toBe(true);
  expect(checkProseEdit(map.leaves, { ...leaf, from: leaf.from + 1 })).toBe(false);
  const value = 'const node = <div>{"a&b"}</div>;\n```\nconst path = "c:\\tmp";\n';
  const insert = encodeTextLeaf(leaf, value, 'mdx');
  expect(insert).toBe('````tsx title="Demo"\n' + value + '\n````');
  const changed = applySourcePatches({ text: original, revision: 3, format: 'mdx' }, 3, [{ ...leaf, insert }]);
  expect(changed.text.slice(0, leaf.from)).toBe(original.slice(0, leaf.from));
  expect(changed.text.slice(leaf.from + insert.length)).toBe(original.slice(leaf.to));
  const updated = await instrumentMdxSource(changed.text);
  expect(updated.leaves.find(entry => entry.code)?.code?.value).toBe(value);
  const undo = applySourcePatches(changed, 4, [{ from: leaf.from, to: leaf.from + insert.length, expected: insert, insert: leaf.expected }]);
  expect(undo.text).toBe(original);
});

test('code no-op preserves CRLF and edits preserve indentation and longer closing fence', async () => {
  const source = '<Note>\r\n\r\n  ~~~js\r\n  const before = 1;\r\n  ~~~~\r\n\r\n</Note>';
  const map = await instrumentMdxSource(source);
  const leaf = map.leaves.find(entry => entry.code)!;
  expect(leaf).toBeDefined();
  expect(leaf.code!.value).toBe('const before = 1;');
  expect(encodeTextLeaf(leaf, leaf.code!.value, 'mdx')).toBe(leaf.expected);
  const insert = encodeTextLeaf(leaf, 'const after = 2;\nconst next = 3;', 'mdx');
  expect(insert).toBe('~~~js\r\n  const after = 2;\r\n  const next = 3;\r\n  ~~~~');
  const next = source.slice(0, leaf.from) + insert + source.slice(leaf.to);
  expect((await instrumentMdxSource(next)).leaves.find(entry => entry.code)?.code?.value).toBe('const after = 2;\nconst next = 3;');
});

test('code in a quote or a list item is written with their marks before each line, and lines that stay keep their own', async () => {
  const f = '```';
  for (const [source, value, written] of [
    [`> a\n>\n> ${f}js\n> one\n>\n>two\n> ${f}\n`, 'one 1\n\ntwo', `> a\n>\n> ${f}js\n> one 1\n>\n>two\n> ${f}\n`],
    [`> ${f}js\n> ${f}\n`, 'one\n\ntwo', `> ${f}js\n> one\n>\n> two\n> ${f}\n`],
    [`> ${f}js\r\n> one\r\n> ${f}\r\n`, 'one\ntwo', `> ${f}js\r\n> one\r\n> two\r\n> ${f}\r\n`],
    [`> ${f}js\n> one\n> ${f}\n`, `one\n${f}`, `> ${f}\`js\n> one\n> ${f}\n> ${f}\`\n`],
    // Not closed: it goes on to the end of the quote, and a deeper mark is code.
    [`> ${f}js\n> > ${f}\n\nafter\n`, `> ${f}\nnew`, `> ${f}js\n> > ${f}\n> new\n\nafter\n`],
    [`- ${f}js\n  one\n  ${f}\n- b\n`, 'one\n\ntwo', `- ${f}js\n  one\n\n  two\n  ${f}\n- b\n`],
    [`10. > ${f}js\n    > one\n    > ${f}\n`, 'one\n\ntwo', `10. > ${f}js\n    > one\n    >\n    > two\n    > ${f}\n`],
  ]) {
    const leaf = (await instrumentMdxSource(source)).leaves.find(entry => entry.code)!;
    expect(encodeTextLeaf(leaf, leaf.code!.value, 'mdx')).toBe(leaf.expected);
    const next = source.slice(0, leaf.from) + encodeTextLeaf(leaf, value, 'mdx') + source.slice(leaf.to);
    expect(next).toBe(written);
    expect((await instrumentMdxSource(next)).leaves.find(entry => entry.code)?.code?.value).toBe(value);
  }
});

test('text beside or inside an address is written by what stands around it, as in a table cell', async () => {
  const source = '| https://example.com/a_b | **bold** | [words](https://example.org) |\n| --- | --- | --- |\n| a | b | c |\n';
  const { leaves } = await instrumentMdxSource(source);
  const write = (expected: string, value: string) => encodeTextLeaf(leaves.find((leaf) => leaf.expected === expected)!, value, 'mdx');
  expect(write('https://example.com/a_b', 'https://example.com/a_b_c')).toBe('https://example.com/a_b_c');
  expect(write('bold', 'https://example.com/a_')).toBe('https:/\\/example.com/a\\_');
  expect(write('words', 'https://example.com/a_b')).toBe('https://example.com/a\\_b');
});

test('a letter right after formatted text in a table cell leaves the formatting closed', async () => {
  for (const [cell, value, written] of [
    ['**x!**', 'more', '**x!**&#109;ore'],
    ['**x!**', ' more', '**x!** more'],
    ['**bold**', 's', '**bold**s'],
    ['_soft_', 'er', '_soft_&#101;r'],
  ]) {
    const source = `| ${cell} |\n| - |\n`;
    const { leaves } = await instrumentMdxSource(source);
    const leaf = leaves.find((leaf) => leaf.from === leaf.to)!;
    const next = source.slice(0, leaf.from) + encodeTextLeaf(leaf, value, 'mdx') + source.slice(leaf.to);
    expect(next).toBe(`| ${written} |\n| - |\n`);
  }
});

test('a second edit after emphasis in a table cell keeps the leading character escaped', async () => {
  for (const marked of ['_red_', '**what!**']) {
    const source = `| ${marked}&#98; |
| - |
`;
    const { leaves } = await instrumentMdxSource(source);
    const leaf = leaves.find(entry => entry.expected === '&#98;')!;
    expect(encodeTextLeaf(leaf, 'blue', 'mdx')).toBe('&#98;lue');
  }
});

test('typing a shortcut in a table cannot consume the previous word or a path separator', () => {
  expect(encodeTextLeaf({expected: '', tight: true}, 'blue **new**', 'mdx', 'table')).toBe('&#98;lue **new**');
  expect(encodeTextLeaf({expected: ''}, 'C:\\work\\folder **red**', 'mdx', 'table')).toBe('C:\\\\work\\\\folder **red**');
});
