import { Fragment, Slice, type Mark, type MarkType, type Node as PMNode } from "prosemirror-model";
import { AddMarkStep, Mapping, RemoveMarkStep, ReplaceStep, StepMap, Transform, type Step } from "prosemirror-transform";
import { fluidSchema } from "./fluidSchema";

/**
 * The nearest form Markdown can store (docs/architecture.md, Rendered
 * editing). An edit in a note's Rendered view is accepted when the document
 * its source change reads back as is the editor's own, or differs from it
 * only by whitespace and line breaks Markdown cannot hold: `markdownForm` says
 * exactly which.
 * The editor then takes the document the source makes in place of its own
 * (`changeTo`), and redoes on it the edits it made since (`rebaseSteps`).
 * The app and the frame both use this module.
 */

/**
 * Markdown can wrap existing code in a link or emphasis. Applying Code
 * replaces formatting on text only. Make that change in the editor as
 * well as the writer, so confirmation never replaces newly formatted text.
 */
export function formatCode(tr: Transform, steps: readonly Step[] = tr.steps) {
  // A single command can add one mark per paragraph. Earlier replacements
  // (such as removing the typed backticks) have different coordinates.
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!(step instanceof AddMarkStep || step instanceof RemoveMarkStep)) break;
    if (!(step instanceof AddMarkStep) || step.mark.type !== fluidSchema.marks.code) continue;
    tr.doc.nodesBetween(step.from, step.to, (node, pos) => {
      if (!node.isInline) return;
      for (const mark of node.marks) {
        if (node.isText ? mark.type !== fluidSchema.marks.code : mark.type === fluidSchema.marks.code)
          tr.removeMark(Math.max(pos, step.from), Math.min(pos + node.nodeSize, step.to), mark);
      }
    });
  }
  return tr.doc;
}

/** Formatting whose delimiters cannot have a space or tab just inside them. */
const DELIMITED: readonly MarkType[] = [
  fluidSchema.marks.em,
  fluidSchema.marks.strong,
  fluidSchema.marks.strike,
];

/**
 * `doc` with its line breaks as Markdown can hold them: one in a heading or in
 * code, which stay on one line, is a space, and one in a paragraph has no
 * formatting. Nor is an island code.
 */
export function heldBreaks(doc: PMNode): Transform {
  const tr = new Transform(doc);
  const { hard_break, heading } = fluidSchema.nodes, { code } = fluidSchema.marks;
  const spaces: Array<{ from: number; to: number; marks: readonly Mark[] }> = [];
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    block.forEach((child, offset, index) => {
      const at = pos + 1 + offset;
      if (child.isText) {
        if (code.isInSet(child.marks) || block.type === heading)
          for (const { 0: ended, index } of child.text!.matchAll(/\r\n?|\n/g)) spaces.push({ from: at + index, to: at + index + ended.length, marks: child.marks });
      } else if (child.type !== hard_break) tr.removeMark(at, at + child.nodeSize, code);
      else if (block.type === heading) {
        // With the formatting on both sides of it.
        const after = block.maybeChild(index + 1)?.marks ?? [];
        spaces.push({ from: at, to: at + 1, marks: (block.maybeChild(index - 1)?.marks ?? []).filter((mark) => mark.isInSet(after)) });
      } else tr.removeMark(at, at + 1);
    });
    return false;
  });
  // From the end, so each place still holds.
  for (const { from, to, marks } of spaces.reverse()) tr.replaceWith(from, to, fluidSchema.text(" ", marks));
  return tr;
}

/**
 * `doc` as Markdown can hold it: line breaks as `heldBreaks` has them, spaces
 * and tabs at the start or end of bold, italics or strikethrough moved just
 * outside them (`*a *b` holds as `*a* b`), and none at the start of a
 * paragraph, a heading or a line in one, where Markdown drops them. Nothing
 * else changes: the same blocks, every other character, and the formatting on
 * every other character. Its mapping says where each position goes.
 */
export function markdownForm(doc: PMNode): Transform {
  const tr = heldBreaks(doc);
  const dropped: Array<[number, number]> = [];
  tr.doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    const start = pos + 1;
    // One character per position: an atom or a hard line break is not whitespace.
    const text = block.textBetween(0, block.content.size, undefined, (leaf) => (leaf.type === fluidSchema.nodes.hard_break ? "\v" : "￼"));
    for (const type of DELIMITED) {
      let from: number | null = null;
      const span = (to: number) => {
        const marked = text.slice(from!, to);
        const head = /^[ \t]*/.exec(marked)![0].length;
        const tail = head === marked.length ? 0 : /[ \t]*$/.exec(marked)![0].length;
        if (head) tr.removeMark(start + from!, start + from! + head, type);
        if (tail) tr.removeMark(start + to - tail, start + to, type);
        from = null;
      };
      block.forEach((child, offset) => {
        if (type.isInSet(child.marks)) from ??= offset;
        else if (from !== null) span(offset);
      });
      if (from !== null) span(block.content.size);
    }
    for (const match of text.matchAll(/(?<=^|[\n\v])[ \t]+/g))
      dropped.push([start + match.index, start + match.index + match[0].length]);
    return false;
  });
  // Marks move no position; take the spaces out from the end, so each range still holds.
  for (const [from, to] of dropped.reverse()) tr.delete(from, to);
  return tr;
}

/** The text of a block, a line break in it as `\n` and a picture or component as a character that is none of the rest. */
const textIn = (block: PMNode, from: number, to: number) =>
  block.textBetween(from, to, undefined, (leaf) => (leaf.type === fluidSchema.nodes.hard_break ? "\n" : "\ufffc"));

/** The character before `pos` in its block of text, or "" at its start. */
export function textBefore(doc: PMNode, pos: number): string {
  const { parent, parentOffset: at } = doc.resolve(pos);
  return parent.isTextblock && at ? textIn(parent, at - 1, at) : "";
}

/** The spaces at `pos` when they start a line of text, or only spaces are before them there: Markdown drops them all (`markdownForm`). */
export function openingSpaces(doc: PMNode, pos: number): Fragment | null {
  const { parent, parentOffset: at } = doc.resolve(pos);
  if (!parent.isTextblock || !/(?:^|\n)[ \t]*$/.test(textIn(parent, 0, at))) return null;
  const [, spaces] = /^([ \t]+)\S/.exec(textIn(parent, at, parent.content.size)) ?? [];
  return spaces ? parent.content.cut(at, at + spaces.length) : null;
}

/** The line of text `pos` is in, as far as there: where it starts, and how many spaces it starts with. */
export function lineBefore(doc: PMNode, pos: number): { start: number; spaces: number } {
  const { parent, parentOffset: at } = doc.resolve(pos);
  const line = /[^\n]*$/.exec(textIn(parent, 0, at))![0];
  return { start: pos - line.length, spaces: /^[ \t]*/.exec(line)![0].length };
}

/** Whether two documents differ only by whitespace and line breaks Markdown cannot hold. */
export function sameMarkdownForm(a: PMNode, b: PMNode): boolean {
  return a.eq(b) || markdownForm(a).doc.eq(markdownForm(b).doc);
}

/** Give `tr`'s document the links of `to`, by mark steps, which move no position; false when the two differ by more than links. */
function takeLinks(tr: Transform, to: PMNode): boolean {
  const start = tr.doc.content.findDiffStart(to.content), end = tr.doc.content.findDiffEnd(to.content);
  if (start === null || !end || end.a !== end.b) return false;
  const { link } = fluidSchema.marks;
  tr.removeMark(start, end.a, link);
  to.nodesBetween(start, end.a, (node, pos) => {
    const mark = node.isInline && link.isInSet(node.marks);
    if (mark) tr.addMark(Math.max(pos, start), Math.min(pos + node.nodeSize, end.a), mark);
  });
  return tr.doc.eq(to);
}

/**
 * A change from `from` to `to` whose mapping says where each position in
 * `from` goes: Markdown's form of `from` when that is `to`, or is but for the
 * links, so only the whitespace it changes moves, else one replacement of the
 * stretch where the two differ.
 */
export function changeTo(from: PMNode, to: PMNode): Transform {
  // A link alone moves no position. Normalizing the entire note first
  // could also move a deliberately marked space in an unrelated paragraph.
  const links = new Transform(from);
  if (from.eq(to) || takeLinks(links, to)) return links;
  const form = markdownForm(from);
  if (form.doc.eq(to) || takeLinks(form, to)) return form;
  const tr = new Transform(from);
  const start = from.content.findDiffStart(to.content);
  if (start === null) return tr;
  let { a, b } = from.content.findDiffEnd(to.content)!;
  // Text taken out or added beside text just like it: the stretch starts at the first difference.
  const overlap = start - Math.min(a, b);
  if (overlap > 0) {
    a += overlap;
    b += overlap;
  }
  tr.replace(start, a, to.slice(start, b));
  return tr.doc.eq(to) ? tr : new Transform(from).replaceWith(0, from.content.size, to.content);
}

/**
 * `redone`, which types or pastes text in `onto` as `step` did in `made`, with
 * the link its place has there. Text typed in the middle of an address takes
 * that address's link, and Markdown has since made another of the changed one:
 * the old one would be written out in brackets around the letters.
 */
function withLinkThere(redone: Step, step: Step, made: PMNode, onto: PMNode): Step {
  if (!(step instanceof ReplaceStep && redone instanceof ReplaceStep)) return redone;
  const { link } = fluidSchema.marks;
  const linkAt = (doc: PMNode, pos: number) => link.isInSet(doc.resolve(pos).marks());
  const was = linkAt(made, step.from), now = linkAt(onto, redone.from);
  if (!was || (now && was.eq(now))) return redone;
  const { content, openStart, openEnd } = redone.slice;
  const nodes = content.content.map((node) => (was.isInSet(node.marks) ? node.mark(now ? now.addToSet(node.marks) : was.removeFromSet(node.marks)) : node));
  return new ReplaceStep(redone.from, redone.to, new Slice(Fragment.from(nodes), openStart, openEnd));
}

/** `step` with `spaces` after what it puts in its place. */
function withSpaces({ from, to, slice }: ReplaceStep, spaces: Fragment, following: Fragment | null): Step {
  // Carry a separately typed space with the word. A later reply can
  // remove it from the start of the line before this step is sent.
  if (following) {
    to += following.size;
    spaces = spaces.append(following);
  }
  const after = (blocks: Fragment, open: number): Fragment =>
    open ? blocks.replaceChild(blocks.childCount - 1, blocks.lastChild!.copy(after(blocks.lastChild!.content, open - 1))) : blocks.append(spaces);
  return new ReplaceStep(from, to, new Slice(after(slice.content, slice.openEnd), slice.openStart, slice.openEnd));
}

/** A gap after step `last`, at `pos` in the shorter document and `original` on screen.
 * A later edit of the gap itself needs the spaces back before it can be replayed. */
type Dropped = { pos: number; original: number | null; last: number; spaces: Fragment; followedBySpace: boolean };

/**
 * Steps made one after another from `from`, redone one after another from
 * `to` (what `from` became through a change they did not make), each mapped
 * through that change, as prosemirror-collab rebases unconfirmed steps.
 * `docs[i]` is the document the first `i` redone steps make, and
 * `mapping(i)` maps a position in the one the first `i` steps made from
 * `from` to it. Null when a step no longer applies.
 *
 * Spaces Markdown dropped at the start of a line are back (`spaces`) where the
 * steps put another word before them, which would run into the next one.
 */
export function rebaseSteps(
  steps: readonly Step[],
  from: PMNode,
  to: PMNode,
): Rebased | null {
  const plain = redo(steps, from, to, []);
  if (!plain?.spaces.length) return plain;
  const end = plain.docs.at(-1)!;
  const between = plain.spaces.filter(({ pos, original, followedBySpace }) => original === null ||
    (/\S/.test(textBefore(end, pos)) && pos < end.resolve(pos).end() && (followedBySpace || /\S/.test(textBefore(end, pos + 1)))));
  return between.length ? redo(steps, from, to, between) : { ...plain, spaces: [] };
}

type Rebased = { steps: Step[]; docs: PMNode[]; mapping: (i: number) => Mapping; spaces: Dropped[] };

function redo(steps: readonly Step[], from: PMNode, to: PMNode, back: readonly Dropped[]): Rebased | null {
  const count = steps.length;
  // Back through the steps, newest first, then through the change, then forward through each redone step.
  const mapping = new Mapping();
  for (let i = count - 1; i >= 0; i--) mapping.appendMap(steps[i].getMap().invert());
  mapping.appendMapping(changeTo(from, to).mapping);
  /** How many maps lead to each of `docs`. */
  const maps = [mapping.maps.length];
  // Once restoring a separator makes the two documents identical, going
  // back through its deletion would collapse its two sides to one position.
  let aligned = count + 1;
  const mapAt = (i: number) => i >= aligned ? new Mapping() : mapping.slice(count - i, maps[i]);
  const redone: Step[] = [];
  const docs = [to];
  let spaces: Dropped[] = [];
  let made: PMNode | null = from;
  // As in the editor after an acknowledgement, an edit elsewhere ends
  // the opportunity to put back the separator of a deleted first word.
  let first = steps[0] instanceof ReplaceStep ? steps[0].to : null;
  for (let i = 0; i < count; i++) {
    const own = steps[i], through = mapAt(i);
    const dropped = made && own instanceof ReplaceStep && first !== null && made.resolve(first).sameParent(made.resolve(own.to))
      ? openingSpaces(made, own.to) : null;
    if (first !== null) first = own.getMap().map(first);
    // The near side of removed leading spaces is before anything typed
    // on their far side. ProseMirror normally puts a replacement after it.
    let mapped = own.map(through);
    if (made && own instanceof ReplaceStep && mapped instanceof ReplaceStep && through.map(own.from, -1) < mapped.from) {
      const starts = spaces.some((entry) => entry.original === own.from);
      const inside = spaces.some(({ original, spaces }) => original !== null && original < own.from && own.from <= original + spaces.size);
      if (starts || (!inside && openingSpaces(made, own.from))) {
        mapped = own.map({ map: (pos) => through.map(pos, -1), mapResult: (pos) => through.mapResult(pos, -1) });
      }
    }
    const step: Step | null = mapped && made ? withLinkThere(mapped, own, made, docs[i]) : mapped;
    made = made && own.apply(made).doc;
    const place = step instanceof ReplaceStep ? step.to : -1;
    // Once the documents match, even a suffix of a previously restored
    // run of spaces is already on screen. Replay later edits exactly once.
    const gap = i < aligned && step instanceof ReplaceStep ? back.find(({ last }) => last === i) : undefined;
    const returned = gap?.spaces;
    const following = gap?.followedBySpace ? openingSpaces(docs[i], place) : null;
    const all = returned ? withSpaces(step as ReplaceStep, returned, following) : step;
    const doc = all?.apply(docs[i]).doc;
    if (!step || !all || !doc) return null;
    // The redone step mirrors the one undone, so a position in what it typed comes back to its place.
    const map = step.getMap(), end = map.map(place);
    mapping.appendMap(map, count - 1 - i);
    // The caret right before the spaces that are back stays there: they count as put in a place further on.
    const more = new StepMap(returned ? [end + 1, 0, returned.size] : []);
    mapping.appendMap(more);
    if (returned && made?.eq(doc)) aligned = Math.min(aligned, i + 1);
    // An edit just after a dropped space looks like one just before it
    // in the shortened document. Only the latter extends the first word.
    spaces = spaces.flatMap((entry) => {
      if (entry.original === null) return [entry];
      if (own instanceof ReplaceStep && own.to > entry.original && own.from < entry.original + entry.spaces.size) {
        // On the first pass remember where to restore the whole gap. On the
        // second the edit acted on those spaces and they are ordinary text.
        return back.length ? [] : [{ ...entry, original: null }];
      }
      const original = own.getMap().map(entry.original);
      const before = own instanceof ReplaceStep && own.to === entry.original;
      const pos = more.map(map.map(entry.pos, before ? 1 : -1));
      return [{ ...entry, pos, original, last: before ? i : entry.last }];
    });
    // Deleting a space that Markdown already removed can leave an empty
    // step. It did not put another word in front of a separator.
    if (dropped && own instanceof ReplaceStep && !doc.eq(docs[i]) && !spaces.some(({ last }) => last === i)) {
      const missing = dropped.size - (openingSpaces(docs[i], place)?.size ?? 0);
      // A space typed on the far side belongs to the following text. It
      // cannot take the place of the one that separated the words.
      if (missing > 0) spaces.push({
        pos: end, original: own.getMap().map(own.to), last: i,
        spaces: dropped.cut(0, missing), followedBySpace: missing < dropped.size,
      });
    }
    redone.push(all);
    docs.push(doc);
    maps.push(mapping.maps.length);
  }
  return { steps: redone, docs, mapping: mapAt, spaces };
}
