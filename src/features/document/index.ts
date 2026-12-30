export type DocumentFormat = 'md' | 'mdx';

export type DocumentSnapshot = {
  text: string;
  revision: number;
  format: DocumentFormat;
};

export type SourcePatch = {
  from: number;
  to: number;
  insert: string;
  expected: string;
};

// Offsets are UTF-16 code units (plain JS string indices), so surrogate pairs
// such as emoji count as two units. Callers must derive them from the exact
// snapshot text (e.g. via indexOf on parser-reported content).

function isValidFormat(format: unknown): format is DocumentFormat {
  return format === 'md' || format === 'mdx';
}

function assertSnapshot(document: DocumentSnapshot): void {
  if (
    typeof document !== 'object' ||
    document === null ||
    typeof document.text !== 'string' ||
    !Number.isInteger(document.revision) ||
    document.revision < 0 ||
    !isValidFormat(document.format)
  ) {
    throw new Error('invalid document snapshot: expected { text: string, revision: integer >= 0, format: "md" | "mdx" }');
  }
}

function assertPatchShape(patch: SourcePatch, index: number): void {
  if (typeof patch !== 'object' || patch === null) {
    throw new Error(`invalid patch at index ${index}: expected an object`);
  }
  const { from, to, insert, expected } = patch;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) {
    throw new Error(
      `invalid patch range at index ${index}: expected integers with 0 <= from <= to, got from=${String(from)} to=${String(to)}`,
    );
  }
  if (typeof insert !== 'string' || typeof expected !== 'string') {
    throw new Error(`invalid patch at index ${index}: insert and expected must be strings`);
  }
}

export function applySourcePatches(
  document: DocumentSnapshot,
  revision: number,
  patches: SourcePatch[],
): DocumentSnapshot {
  assertSnapshot(document);
  if (!Number.isInteger(revision)) {
    throw new Error(`invalid revision: expected an integer, got ${String(revision)}`);
  }
  if (revision !== document.revision) {
    throw new Error(
      `stale revision: patch targets revision ${revision} but document is at revision ${document.revision}`,
    );
  }
  if (!Array.isArray(patches)) {
    throw new Error('invalid patches: expected an array of SourcePatch');
  }

  const length = document.text.length;
  patches.forEach((patch, index) => {
    assertPatchShape(patch, index);
    if (patch.to > length) {
      throw new Error(
        `invalid patch range at index ${index}: [${patch.from}, ${patch.to}) exceeds document length ${length}`,
      );
    }
  });

  const sorted = [...patches].sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].from < sorted[i - 1].to) {
      throw new Error(
        `overlapping patches: [${sorted[i - 1].from}, ${sorted[i - 1].to}) overlaps [${sorted[i].from}, ${sorted[i].to})`,
      );
    }
  }

  for (const patch of sorted) {
    const actual = document.text.slice(patch.from, patch.to);
    if (actual !== patch.expected) {
      throw new Error(
        `expected-text mismatch at [${patch.from}, ${patch.to}): expected ${JSON.stringify(patch.expected)} but found ${JSON.stringify(actual)}`,
      );
    }
  }

  if (sorted.length === 0) {
    return document;
  }

  let next = '';
  let cursor = 0;
  for (const patch of sorted) {
    next += document.text.slice(cursor, patch.from) + patch.insert;
    cursor = patch.to;
  }
  next += document.text.slice(cursor);

  // Blank or no-op patches must not mint artificial revisions.
  if (next === document.text) {
    return document;
  }
  return { text: next, revision: document.revision + 1, format: document.format };
}

// Characters escaped inline so edited prose cannot become formatting, links,
// images, code, tables, strikethrough, or (in MDX) expressions/components.
const MD_INLINE_ESCAPES = new Set(['\\', '`', '*', '_', '[', ']', '!', '<', '|', '~']);
// Note: ">" is deliberately not in the inline set. A mid-line ">" is inert,
// and a line-leading ">" is neutralised by the BLOCK_MARKER pass below;
// escaping it in both passes would produce a double backslash.
const MDX_EXTRA_ESCAPES = new Set(['{', '}']);
// Of these, what Markdown reads as itself in most places.
const MOSTLY_PLAIN = new Set(['*', '_', '[', ']', '!', '|', '~']);

// A line consisting only of hyphens (---) is a thematic break or setext
// underline; all-equals (===) is a setext underline. Escape the first char.
const BREAK_RUN = /^(\s{0,3})([-=])[-=\s]*$/;
// Block starters that survive inline escaping: quote, heading, bullet, ordered list.
const BLOCK_MARKER = /^(\s{0,3})(>|(?:#{1,6}|[-+]|\d{1,9}[.)])(?=[ \t]|$))/;

/** Where `line` needs a backslash so that it starts no list, quote, heading or break, or null. */
export function blockMarkerIn(line: string): number | null {
  const marked = BREAK_RUN.exec(line) ?? BLOCK_MARKER.exec(line);
  // Digits are not Markdown-escapable. Escape the list delimiter itself.
  return marked && marked[1].length + (/^\d/.test(marked[2]) ? marked[2].length - 1 : 0);
}

/** Where the parser starts a web address, up to the next space. */
const ADDRESS = /(?<![a-z])https?:\/\/\S*|(?<![^\s(*_[\]~])www\.\S*/giu;
/** Punctuation the parser leaves out of the address it follows. */
const ADDRESS_TAIL = /[!"'*),.:;>?\]_~]*$/;

/**
 * What stands around the text in the source as Markdown's own: the brackets of
 * a link or an image, or the marks of bold, italic or struck text. `'tight'`:
 * marks or brackets right against an address, which would run on into them.
 */
export type ProseWithin = 'brackets' | 'marks' | 'tight';

/** What stands around the text inside `node`, a node of the Markdown parser's, given what stands around the node. */
export function proseWithin(
  node: { type?: string; position?: { start: { offset?: number } } },
  source: string,
  around?: ProseWithin,
): ProseWithin | undefined {
  // A link Markdown makes of an address by itself has no brackets.
  if (node.type === 'link' || node.type === 'linkReference')
    return source[node.position?.start.offset ?? -1] === '[' ? 'brackets' : around;
  return around ?? (node.type === 'strong' || node.type === 'emphasis' || node.type === 'delete' ? 'marks' : undefined);
}

/**
 * A web address, and what is written against it. Markdown makes a link of an
 * address by itself and reads no escapes in it: a backslash there would become
 * part of the address, so its characters are written as they are. The rules
 * are the parser's (micromark-extension-gfm-autolink-literal). Gives the
 * source, and how much of `value` it is of: another address can start in the rest.
 */
function encodeAddress(value: string, format: DocumentFormat, escape: (text: string) => string, within?: ProseWithin): [source: string, length: number] {
  const start = /^https?:\/\//i.exec(value)?.[0] ?? '';
  // Some characters mean something else first, even in an address, and some
  // are read as its own that are not. With its mark escaped, all of it is
  // plain text with escapes, which Markdown still makes a link of.
  if (within === 'tight' || (within === 'marks' && /[*_~]/.test(ADDRESS_TAIL.exec(value)![0]))
    || (format === 'mdx' ? /[<|{}]/ : /[<|]/).test(value) || /&[a-z]+;[^\p{L}\p{N}]*$/iu.test(value)) {
    const mark = start ? start.length - 1 : 3;
    return [`${value.slice(0, mark)}\\${value[mark]}`, mark + 1];
  }
  // The parser reads half characters, so an emoji is no symbol to it.
  const domain = /^(?:[^\p{P}\p{S}]|[-._\u{10000}-\u{10ffff}])*/u.exec(value.slice(start.length).replace(ADDRESS_TAIL, ''))![0];
  // Not an address after all, as long as its domain has no escapes either.
  if (!/^[^-._]/.test(domain) || domain.split('.').slice(-2).some((part) => part.includes('_'))) {
    const next = value.slice(1).search(/(?<![a-z])https?:\/\//i) + 1, length = start.length + domain.length;
    const end = next && next < length ? next : length;
    return [value.slice(0, end), end];
  }
  // Only as a character reference does ">" end one.
  return [value.replace(ADDRESS_TAIL, (tail) => tail.replaceAll('>', '&gt;')), value.length];
}

/**
 * `value` as Markdown source that reads back as exactly that text. With
 * `plain`, punctuation that is only sometimes Markdown's stays as it is, as in
 * "well-known", "R&D" and "snake_case!": for a caller that reads the result
 * back, and writes it without `plain` where it reads as something else.
 */
export function encodeProseText(value: string, format: DocumentFormat, within?: ProseWithin, plain = false): string {
  if (typeof value !== 'string') {
    throw new Error(`invalid prose value: expected a string, got ${typeof value}`);
  }
  if (!isValidFormat(format)) {
    throw new Error(`invalid format: expected "md" or "mdx", got ${String(format)}`);
  }

  const escapes = format === 'mdx' ? new Set([...MD_INLINE_ESCAPES, ...MDX_EXTRA_ESCAPES]) : MD_INLINE_ESCAPES;
  const escape = (text: string) => [...text].map((ch) =>
    plain && (ch === '&' || MOSTLY_PLAIN.has(ch)) ? ch : ch === '&' ? '&amp;' : escapes.has(ch) ? `\\${ch}` : ch).join('');
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => {
      const marker = plain ? null : blockMarkerIn(line);
      let escaped = '', at = 0;
      // Between brackets Markdown makes no address a link, and reads escapes.
      const addresses = new RegExp(ADDRESS);
      for (let found; within !== 'brackets' && (found = addresses.exec(line)); addresses.lastIndex = at) {
        const [address, length] = encodeAddress(found[0], format, escape, within);
        escaped += escape(line.slice(at, found.index)) + address;
        at = found.index + length;
      }
      escaped += escape(line.slice(at));
      // A character reference keeps the visible whitespace without creating
      // an indented code block when this text leaf starts a paragraph.
      if (/^( {4}|\t)/.test(line)) {
        return (line[0] === '\t' ? '&#9;' : '&#32;') + escaped.slice(1);
      }
      // What comes before the marker is unaffected by escaping, so its place
      // survives verbatim.
      return marker === null ? escaped : `${escaped.slice(0, marker)}\\${escaped.slice(marker)}`;
    })
    .join('\n');
}
