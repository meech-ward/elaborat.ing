import { encodeInlineInput } from '../document/structural';
import { encodeProseText, type DocumentFormat, type ProseWithin } from '../document';

export type CodeRegion = {
  value: string;
  language: string;
  opening: string;
  closing: string;
  marker: string;
  /** What each line of the code has before it, as its container (a list item, a quote) writes it. */
  indent: string;
  newline: string;
};

/** What a quote or a list item, or several of them, start a line with. */
const CONTAINERS = /^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))*$/;
const quoteMarks = (prefix: string) => prefix.replace(/[^>]/g, '');

/** Parser-owned ranges only. Indented code remains protected. */
export function codeRegion(source: string, from: number, to: number, value: string, language = ''): CodeRegion | undefined {
  const raw = source.slice(from, to);
  const open = /^(`{3,}|~{3,})([^\r\n]*)(\r?\n)/.exec(raw);
  if (!open) return undefined;
  const prefix = source.slice(source.lastIndexOf('\n', from - 1) + 1, from);
  if (!CONTAINERS.test(prefix)) return undefined;
  // A list marker is as many spaces on the lines after it.
  const indent = prefix.replace(/[^ \t>]/g, ' ');
  const lastLine = raw.slice(raw.lastIndexOf('\n') + 1);
  const close = /^([ \t>]*)(`{3,}|~{3,})([ \t]*)$/.exec(lastLine);
  const closed = close && quoteMarks(close[1]) === quoteMarks(indent) && close[2][0] === open[1][0] && close[2].length >= open[1].length;
  // Native textarea values normalize CRLF. Match that editing representation,
  // while keeping exact source bytes in the authoritative expected slice.
  return { value: value.replace(/\r\n?/g, '\n'), language, opening: open[0], closing: closed ? lastLine : '', marker: open[1], indent, newline: open[3] };
}

/** `text` with the lines after its first as far in as `indent`, but for empty ones. */
export const indented = (text: string, indent: string) => indent ? text.replace(/\n(?!\r?\n|$)/g, `\n${indent}`) : text;

/** The new `lines` of a code block as its container holds them. Those before and after the change stay as they are in the source, `expected`. */
function codeLines(lines: readonly string[], region: CodeRegion, expected: string): string[] {
  const was = region.value.split('\n'), source = expected.split(/\r?\n/).slice(1, region.closing ? -1 : undefined);
  const most = source.length === was.length ? Math.min(was.length, lines.length) : 0;
  let before = 0, after = 0;
  while (before < most && lines[before] === was[before]) before++;
  while (after < most - before && lines.at(-1 - after) === was.at(-1 - after)) after++;
  return [
    ...source.slice(0, before),
    ...lines.slice(before, lines.length - after).map(line => line ? region.indent + line : region.indent.trimEnd()),
    ...source.slice(source.length - after),
  ];
}

/** The parent chooses encoding from its own instrumentation, never from the frame. */
export function encodeTextLeaf(
  leaf: { expected: string; code?: CodeRegion; within?: ProseWithin; tight?: boolean; around?: readonly [string, string] },
  value: string,
  format: DocumentFormat,
  shortcut?: 'table' | 'prose',
): string {
  if (!leaf.code) {
    const [letter = ''] = leaf.tight ? /^[\p{L}\p{N}]/u.exec(value) ?? [] : [];
    const rest = value.slice(letter.length);
    const text = (letter && `&#${letter.codePointAt(0)};`) + (shortcut
      ? encodeInlineInput(rest, format, shortcut === 'table')
      : encodeProseText(rest, format, leaf.within));
    if (!leaf.around) return text;
    return text ? leaf.around.join(indented(text, /[ \t]*$/.exec(leaf.around[0])![0])) : leaf.expected;
  }
  const region = leaf.code;
  if (value === region.value) return leaf.expected;
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  const runs = lines.map(line => /^[ \t]*([`~]+)[ \t]*$/.exec(line)?.[1] ?? '');
  const needed = Math.max(region.marker.length, ...runs.filter(run => run[0] === region.marker[0]).map(run => run.length + 1));
  const marker = region.marker[0].repeat(needed);
  const opening = marker + region.opening.slice(region.marker.length);
  const body = codeLines(lines, region, leaf.expected).join(region.newline);
  const closing = region.closing.replace(/[`~]{3,}/, original => original.length >= needed ? original : marker);
  return opening + body + (closing ? region.newline + closing : '');
}
