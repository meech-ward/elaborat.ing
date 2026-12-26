import type { DocumentFormat, SourcePatch } from '../document';
import { hasFormatting } from '../document/formattingMarks';
import { encodeInlineInput } from '../document/structural';
import { componentValuePatch } from './componentValueEdit';
import type { ComponentSlot, TextLeaf } from './instrumentation';
import { encodePropLiteral, type TakenText } from './protocol';
import { encodeTextLeaf } from './sourceRegions';

const EMPTY_LINE = /\n[ \t]*\n/;

/** `text`, with an empty line in it, where a component's text is: its tags, when they touch the text, need lines of their own. Null within a line of text, which it would end. */
export function onOwnLines(source: string, { from, to }: { from: number; to: number }, text: string): string | null {
  if (source[from - 1] === '>' && source.startsWith('</', to)) return `\n${text}\n`;
  const before = source.slice(source.lastIndexOf('\n', from - 1) + 1, from), [after] = /^[^\n]*/.exec(source.slice(to))!;
  return before.trim() || after.trim() ? null : text;
}

/**
 * The change that writes `taken` in the note: what was typed in a table's
 * cell, a component's text or property, or a code block, and taken back
 * there. The note's history gets it as a step already undone, so redo brings
 * it back after the steps undone since. Null when the note already has it, or
 * has no place for it as it is.
 */
export function takenPatch(source: string, format: DocumentFormat, leaves: readonly TextLeaf[], slots: readonly ComponentSlot[], { value, ...range }: TakenText): SourcePatch | null {
  const { from, to, expected } = range;
  const same = (region: Omit<TakenText, 'value'>) => region.from === from && region.to === to && region.expected === expected;
  const patch = (insert: string | null) => insert === null || insert === expected ? null : { from, to, expected, insert };
  if (source.slice(from, to) !== expected) return null;
  const leaf = leaves.find(same);
  if (leaf?.code) return patch(encodeTextLeaf(leaf, value, format));
  if (leaf) {
    // A cell is one line of the note.
    if (!leaf.literal) return /[\r\n]/.test(value) ? null : patch(hasFormatting(value) && !hasFormatting(expected) ? encodeInlineInput(value, format) : encodeTextLeaf(leaf, value, format));
    const insert = encodeTextLeaf(leaf, value, format);
    return patch(EMPTY_LINE.test(insert) ? onOwnLines(source, range, insert) : insert);
  }
  for (const slot of slots.filter(({ supported }) => supported)) {
    const prop = slot.props.find(same);
    if (prop?.kind === 'number') return value.trim() && Number.isFinite(Number(value)) ? patch(encodePropLiteral(prop.syntax, 'number', Number(value))) : null;
    if (prop) return prop.kind === 'string' ? patch(encodePropLiteral(prop.syntax, 'string', value)) : null;
    // A title the component does not have yet.
    if (!expected && from === to && from === slot.from + slot.element.length + 1) return componentValuePatch(source, slots, { slot: slot.index, prop: 'title', value });
  }
  return null;
}
