import { describe, expect, test } from 'bun:test';
import type { DocumentFormat } from '../document';
import { instrumentMarkdownSource, instrumentMdxSource } from './instrumentation';
import { takenPatch } from './takenText';

/** The note once `value`, typed where `expected` stands and taken back there, is in it. Null when it stays as it is. */
async function brought(source: string, expected: string, value: string, { format = 'mdx' as DocumentFormat, at = source.indexOf(expected) } = {}) {
  const read = (text: string) => format === 'mdx' ? instrumentMdxSource(text) : instrumentMarkdownSource(text);
  const { leaves, components } = await read(source);
  const patch = takenPatch(source, format, leaves, components, { from: at, to: at + expected.length, expected, value });
  const note = patch && source.slice(0, patch.from) + patch.insert + source.slice(patch.to);
  // A note that no longer reads says so here.
  if (note) await read(note);
  return note;
}

describe('text typed in a field and taken back there', () => {
  const note = 'Top\n\n<Note title="Old">\n\nBody\n\n</Note>\n';

  test('is written where the field is', async () => {
    expect(await brought(note, 'Body', 'Body and *more*')).toBe(note.replace('Body', 'Body and \\*more\\*'));
    expect(await brought(note, '"Old"', 'A "new" one')).toContain('title="A &quot;new&quot; one"');
    const counter = '<Counter initial={7} step={1} />\n';
    expect(await brought(counter, '7', '12')).toBe(counter.replace('7', '12'));
    const code = 'Top\n\n```js\na = 1\n```\n';
    expect(await brought(code, '```js\na = 1\n```', 'a = 1\nb = 2')).toBe(code.replace('a = 1', 'a = 1\nb = 2'));
    for (const format of ['md', 'mdx'] as const) {
      const table = '| a | b |\n| - | - |\n| cell | d |\n';
      expect(await brought(table, 'cell', 'cell | bar', { format })).toBe(table.replace('cell', 'cell \\| bar'));
      expect(await brought(table, 'cell', 'a **bold** cell', { format })).toBe(table.replace('cell', 'a **bold** cell'));
    }
  });

  test('is a title the component did not have, or its first text', async () => {
    expect(await brought('<Note>\n\nBody\n\n</Note>\n', '', 'New', { at: '<Note'.length })).toContain('<Note title="New">');
    expect(await brought('<Note>\n</Note>\n', '\n', 'First')).toBe('<Note>\nFirst\n</Note>\n');
  });

  test('has its tags on lines of their own once it is several paragraphs', async () => {
    expect(await brought('<Note>Body</Note>\n', 'Body', 'One\n\nTwo')).toBe('<Note>\nOne\n\nTwo\n</Note>\n');
    expect(await brought(note, 'Body', 'One\n\nTwo')).toBe(note.replace('Body', 'One\n\nTwo'));
    expect(await brought('- item\n\n  <Note>Body</Note>\n', 'Body', 'One\n\nTwo')).toBe('- item\n\n  <Note>\n  One\n\n  Two\n  </Note>\n');
    expect(await brought('- item\n\n  <Note>\n  </Note>\n', '\n  ', 'One\n\nTwo\nthree', { at: '- item\n\n  <Note>'.length })).toBe('- item\n\n  <Note>\n  One\n\n  Two\n  three\n  </Note>\n');
    // Within a line of text there is no place for paragraphs.
    for (const line of ['Some <Note>Body</Note>\n', '<Note>Body</Note> text\n', '- <Note>Body</Note>\n', '<Note>\n\n**Some** Body\n\n</Note>\n'])
      expect(await brought(line, line.includes('**') ? ' Body' : 'Body', 'One\n\nTwo')).toBeNull();
  });

  test('is left out where the note has it, has no place for it, or has changed there', async () => {
    expect(await brought(note, 'Body', 'Body')).toBeNull();
    expect(await brought(note, 'Bo', 'Bow')).toBeNull();
    expect(await brought('<Counter initial={7} step={1} />\n', '7', '-')).toBeNull();
    expect(await brought('| a |\n| - |\n| cell |\n', 'cell', 'two\nlines')).toBeNull();
    const { leaves, components } = await instrumentMdxSource(note);
    const from = note.indexOf('Body');
    expect(takenPatch(note, 'mdx', leaves, components, { from, to: from + 4, expected: 'Text', value: 'New' })).toBeNull();
  });
});
