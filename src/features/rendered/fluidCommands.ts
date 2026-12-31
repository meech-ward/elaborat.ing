import { NodeSelection, Selection, TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from "prosemirror-model";
import { canJoin, Mapping, ReplaceStep, Transform, type Step } from "prosemirror-transform";
import { joinTextblockBackward, joinTextblockForward, setBlockType } from "prosemirror-commands";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { fluidSchema } from "./fluidSchema";
import { changeTo, lineBefore } from "./nearestForm";

/**
 * A paragraph that is only a code fence's opening line, as typed: three or
 * more backticks and an optional language, in plain text. Enter turns it into
 * a code block (fluidEditor.ts asks, `codeFenceFromParagraph` makes it).
 */
export function codeFenceOpener(
  paragraph: PMNode,
): { ticks: string; info: string } | null {
  if (paragraph.type !== fluidSchema.nodes.paragraph) return null;
  let plain = true;
  paragraph.forEach((child) => {
    if (!child.isText || child.marks.length) plain = false;
  });
  const match = plain ? /^(`{3,})([^`]*)$/.exec(paragraph.textContent) : null;
  return match ? { ticks: match[1], info: match[2].trim() } : null;
}

/** What a line typed as a component says so far (`typedComponent`). */
export type TypedComponent = {
  /** Its name so far, empty for the `<` alone. */
  name: string;
  /** What follows the name and a space (`<Drawing flow`), or null without one. */
  rest: string | null;
  /** The whole tag is typed (`<Note>`, `<Drawing />`). */
  closed: boolean;
};

/**
 * A paragraph that is only a component being typed, in plain text: `<`, its
 * first letters, its name, or the name and more. The list of components
 * reads it (componentPopup.ts), and the parent reads it again in its own
 * projection before it puts a block there (`componentFromParagraph`).
 */
export function typedComponent(paragraph: PMNode): TypedComponent | null {
  if (paragraph.type !== fluidSchema.nodes.paragraph || paragraph.childCount !== 1) return null;
  const child = paragraph.firstChild!;
  if (child.text?.[0] !== "<" || child.marks.length) return null;
  const match = /^<(?:([A-Za-z][\w.]*)(?:(\s*\/?>)|\s+(.*))?)?$/.exec(child.text);
  return match && { name: match[1] ?? "", rest: match[3] ?? null, closed: match[2] !== undefined };
}

/** Backspace removes an empty middle item, returning to the previous textblock.
 * Lifting it would split its list around an empty paragraph, which Markdown
 * cannot hold. An empty first line with blocks after it, as Enter at the end
 * of an item with a nested list or a code block leaves, joins the item above,
 * which takes those blocks back. At the list's edges, keep the usual lift out
 * of the list. Other selections stay on the native Backspace chain. */
export const emptyListBackspace: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty) return false;
  if ($from.parent.type !== fluidSchema.nodes.paragraph) return false;
  if ($from.parent.content.size !== 0) return false;
  if ($from.depth < 1) return false;
  if ($from.node($from.depth - 1).type !== fluidSchema.nodes.list_item)
    return false;
  const itemDepth = $from.depth - 1;
  const listDepth = itemDepth - 1;
  const item = $from.node(itemDepth);
  const index = $from.index(listDepth);
  if (
    item.childCount === 1 &&
    index > 0 &&
    index < $from.node(listDepth).childCount - 1
  ) {
    if (joinTextblockBackward(state, dispatch, view)) return true;
    // An isolated block at the end of the previous item stops the standard
    // join. Delete only this proven empty item, preserving that block.
    if (dispatch) {
      const from = $from.before(itemDepth);
      const tr = state.tr.delete(from, $from.after(itemDepth));
      const before = tr.doc.resolve(from);
      dispatch(
        tr.setSelection(
          Selection.findFrom(before, -1, true) ?? Selection.near(before, -1),
        ).scrollIntoView(),
      );
    }
    return true;
  }
  // Only into the paragraph that ends the item above, as Enter left it: the
  // last line of a nested list there would take the blocks a level deeper.
  if (
    item.childCount > 1 &&
    index > 0 &&
    $from.index(itemDepth) === 0 &&
    $from.node(listDepth).child(index - 1).lastChild?.type === fluidSchema.nodes.paragraph &&
    joinTextblockBackward(state, dispatch, view)
  )
    return true;
  return liftItem(state, dispatch, view);
};

/** Backspace at an item's text joins it to the preceding item's text in one
 * step, undoing an Enter split without leaving two paragraphs in that item.
 * At the first item of a nested list it moves the item out a level, as
 * Shift+Tab does, instead of making it a second paragraph of the item above.
 * The item takes the marker of the list it moves into, a bullet or a number.
 * Empty items keep their separate exit behavior above. */
export const listItemBackspace: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  const { list_item } = fluidSchema.nodes;
  if (
    !empty ||
    $from.parent.type !== fluidSchema.nodes.paragraph ||
    !$from.parent.content.size ||
    $from.parentOffset !== 0 ||
    $from.depth < 3 ||
    $from.node(-1).type !== list_item ||
    $from.index(-1) !== 0
  )
    return false;
  if ($from.index(-2) > 0) return joinTextblockBackward(state, dispatch, view);
  return $from.depth >= 4 && $from.node(-3).type === list_item ? liftItem(state, dispatch, view) : false;
};

/** Delete at the end of an item's text joins the text after it (the next
 * item's, or its nested list's first) in one step, as Backspace at the start
 * of that text does, instead of joining two items into one item with two
 * paragraphs. In an empty item it joins the next item's text into it. */
export const listItemDelete: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (
    !empty ||
    $from.parent.type !== fluidSchema.nodes.paragraph ||
    $from.parentOffset !== $from.parent.content.size ||
    $from.depth < 2 ||
    $from.node(-1).type !== fluidSchema.nodes.list_item
  )
    return false;
  return joinTextblockForward(state, dispatch, view);
};

const isList = (node: PMNode | null | undefined) =>
  node?.type === fluidSchema.nodes.bullet_list || node?.type === fluidSchema.nodes.ordered_list;

/** `state` changed to `doc` in one step, since the parent checks each on its own, with `selection`, one in that document. */
export function asOneStep(state: EditorState, doc: PMNode, selection: Selection): Transaction {
  const tr = state.tr;
  for (const step of changeTo(state.doc, doc).steps) tr.step(step);
  return tr.setSelection(selection.map(tr.doc, new Mapping()));
}

/**
 * The lists an edit leaves side by side, joined, or null: two of one kind that
 * were not so before, as when the text between them goes, or an item whose
 * text joins the one above has a list of its own. Markdown reads them as one.
 */
export function listsJoined(before: PMNode, after: PMNode): Transform | null {
  const start = before.content.findDiffStart(after.content);
  if (start === null) return null;
  const end = before.content.findDiffEnd(after.content)!;
  const $start = before.resolve(start);
  if ($start.parent.isTextblock && end.a >= start && $start.sameParent(before.resolve(end.a))) return null;
  const pair = (parent: PMNode, index: number) => index > 0 && isList(parent.maybeChild(index)) && parent.child(index).type === parent.child(index - 1).type;
  /** The nodes a place in a document is in. */
  const holders = (doc: PMNode, ...places: number[]) =>
    places.flatMap((place) => {
      const $at = doc.resolve(Math.max(0, Math.min(place, doc.content.size)));
      return Array.from({ length: $at.depth + 1 }, (_, depth) => ({ parent: $at.node(depth), index: $at.index(depth), start: $at.start(depth) }));
    });
  const was = holders(before, start, end.a);
  const apart = (one: PMNode, two: PMNode) =>
    !was.some(({ parent }) => parent.content.content.some((child, i) => pair(parent, i) && (child === two || parent.child(i - 1) === one)));
  const places = new Set<number>();
  for (const { parent, index, start: from } of holders(after, start, end.b))
    for (const at of [index, index + 1])
      if (pair(parent, at) && apart(parent.child(at - 1), parent.child(at))) {
        let place = from;
        for (let i = 0; i < at; i++) place += parent.child(i).nodeSize;
        places.add(place);
      }
  const tr = new Transform(after);
  for (const place of [...places].sort((a, b) => b - a)) if (canJoin(tr.doc, place)) tr.join(place);
  return tr.steps.length ? tr : null;
}

/**
 * Enter over a selection of more than one block, or of all of a paragraph
 * under an item's first: what is selected goes, and `enter` is Enter where it
 * was, unless that leaves an empty line to write on. So do spaces typed at the
 * start of a line, before its text: Markdown has none there, and Enter is what
 * it is at that start.
 */
export const enterOver = (enter: Command): Command => (state, dispatch, view) => {
  const { selection } = state, { $from, $to } = selection;
  const under = $from.depth > 1 && $from.node(-1).type === fluidSchema.nodes.list_item && $from.index(-1) > 0;
  const line = !$from.sameParent($to) || (under && !$from.parentOffset && $to.parentOffset === $to.parent.content.size);
  const { start, spaces } = lineBefore(state.doc, $from.pos);
  // Code has the spaces it starts with.
  const opening = selection.empty && spaces > 0 && start + spaces === $from.pos && $from.parentOffset < $from.parent.content.size && !state.doc.rangeHasMark(start, $from.pos, fluidSchema.marks.code);
  if (!(selection instanceof TextSelection) || !(opening || (line && !selection.empty))) return enter(state, dispatch, view);
  const out = opening ? state.tr.delete(start, $from.pos) : state.tr.deleteSelection(), joined = listsJoined(state.doc, out.doc);
  let made = asOneStep(state, joined?.doc ?? out.doc, joined ? out.selection.map(joined.doc, joined.mapping) : out.selection);
  if (made.selection.$from.parent.content.size) enter(state.apply(made), (tr) => (made = asOneStep(state, tr.doc, tr.selection)), view);
  dispatch?.(made.scrollIntoView());
  return true;
};

/**
 * Shift+Tab: the list item around the selection moves out a level
 * (liftListItem). Out of its list, its own nested list and the items after
 * it would be two lists of one kind side by side, which Markdown reads back
 * as one list: they are joined into that one list. The parent checks each
 * step of an edit on its own, and a lift's first steps can pass through
 * documents it cannot write (such lists side by side, or an item wrapped
 * for a moment), so a lift of more than one step is sent as one step, from
 * the document before it to the one after.
 */
export const liftItem: Command = (state, dispatch) => {
  const item = fluidSchema.nodes.list_item;
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (node) => node.childCount > 0 && node.firstChild!.type === item);
  let lifted: Transaction | undefined;
  if (!range || !liftListItem(item)(state, (tr) => (lifted = tr)) || !lifted) return false;
  if (!dispatch) return true;
  const tr: Transaction = lifted;
  // Out of the list, the items after the lifted one stay in a copy of it,
  // which opens just before where the lifted items ended.
  if ($from.node(range.depth - 1).type !== item && range.endIndex < range.parent.childCount) {
    const $after = tr.doc.resolve(tr.mapping.map(range.end, -1) - 1);
    if (isList($after.nodeBefore) && $after.nodeAfter?.type === $after.nodeBefore!.type && canJoin(tr.doc, $after.pos))
      tr.join($after.pos);
  }
  if (tr.steps.length === 1) {
    dispatch(tr);
    return true;
  }
  dispatch(asOneStep(state, tr.doc, tr.selection).scrollIntoView());
  return true;
};

/** Mod-Enter in a task item ticks or unticks its box, as Notion's shortcut
 * does, with the edit a click on the box makes. */
export const toggleTask: Command = (state, dispatch) => {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type !== fluidSchema.nodes.list_item) continue;
    if (node.attrs.checked === null) return false;
    dispatch?.(state.tr.setNodeMarkup($from.before(depth), undefined, { ...node.attrs, checked: !node.attrs.checked }));
    return true;
  }
  return false;
};

/**
 * Shift+Enter: a line break in a paragraph, with no formatting (Markdown
 * writes a break with none), in place of the selection and of the spaces
 * after it, which Markdown cannot write at the start of a line, and the caret
 * after it, on the new line. A heading has no line breaks in Markdown, so
 * there the key does nothing.
 */
export const hardBreak: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  // A selected island stays: a break in its place would replace it.
  if (state.selection instanceof NodeSelection) return true;
  if ($from.parent.type !== fluidSchema.nodes.paragraph || !$from.sameParent($to)) return true;
  // A line break or an island counts one character, as it takes one position.
  const after = $to.parent.textBetween($to.parentOffset, $to.parent.content.size, undefined, "￼");
  const spaces = /^[ \t]*/.exec(after)![0].length;
  if (!dispatch) return true;
  const br = fluidSchema.nodes.hard_break.create();
  // Just before a line break the note has (one typed in Source, a "\n" in
  // the text), Markdown cannot write another: that one becomes a break too,
  // and the caret goes between the two, on the new line. A "\n" left beside
  // the caret would not last either: the editor reads text typed next to it
  // back from the page with the "\n" as a space.
  const soft = after[spaces] === "\n" ? 1 : 0;
  const tr = state.tr.replaceWith($from.pos, $to.pos + spaces + soft, soft ? [br, br] : br);
  dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.pos + 1)).scrollIntoView());
  return true;
};

/**
 * Where an edit put a line break that ends its paragraph (Shift+Enter at the
 * end of a line) in place of nothing but spaces, made on `before`, or null.
 * Markdown cannot write a break there, so the editor shows it but holds it
 * back until text follows (fluidEditor.ts). A break that took the place of
 * text is not held: the text's deletion is an edit of its own (`leftBreak`).
 */
export function trailingBreak(steps: readonly Step[], doc: PMNode, before: PMNode): ReplaceStep | null {
  const [step] = steps;
  if (steps.length !== 1 || !(step instanceof ReplaceStep) || step.slice.openStart || step.slice.openEnd) return null;
  if (step.slice.content.lastChild?.type !== fluidSchema.nodes.hard_break) return null;
  if (!/^[ \t]*$/.test(before.textBetween(step.from, step.to, undefined, "￼"))) return null;
  const $end = doc.resolve(step.from + step.slice.size);
  return $end.parent.type === fluidSchema.nodes.paragraph && $end.parentOffset === $end.parent.content.size ? step : null;
}

/**
 * The line break ending a paragraph: a hard one, or the last one the source
 * wraps its text with. Null when it ends in anything else.
 */
export function endingBreak(paragraph: PMNode): PMNode | null {
  const last = paragraph.lastChild;
  if (last?.type === fluidSchema.nodes.hard_break) return last;
  const soft = last?.isText ? /\r?\n$/.exec(last.text!) : null;
  return soft && fluidSchema.text(soft[0], last!.marks);
}

/**
 * An edit that leaves a line break ending its paragraph without putting it
 * there, as taking out the text typed after a break does. Markdown cannot
 * write that break, so the parent gets the edit with the break taken out
 * too (`steps`, one step making `base`), and the editor holds the break
 * (`hold`, the step that puts it back on `base`) as if it was just typed.
 * Null for any other edit.
 */
export function leftBreak(before: PMNode, after: PMNode): { steps: Step[]; base: PMNode; hold: ReplaceStep } | null {
  const start = before.content.findDiffStart(after.content);
  if (start === null) return null;
  const end = before.content.findDiffEnd(after.content)!.b;
  const breaks: Array<{ at: number; ending: PMNode }> = [];
  after.nodesBetween(Math.min(start, end), Math.max(start, end), (node, pos) => {
    if (!node.isTextblock) return true;
    const ending = endingBreak(node);
    // One the source wraps text with only where text was taken out, not where Enter split a line.
    if (ending && (!ending.isText || after.content.size < before.content.size)) breaks.push({ at: pos + node.nodeSize - 1 - ending.nodeSize, ending });
    return false;
  });
  if (breaks.length !== 1) return null;
  const [{ at, ending }] = breaks;
  const base = new Transform(after).delete(at, at + ending.nodeSize).doc;
  return {
    steps: changeTo(before, base).steps,
    base,
    hold: new ReplaceStep(at, at, new Slice(Fragment.from(ending), 0, 0)),
  };
}

/**
 * The spaces an edit leaves alone on the last line of a paragraph, as taking
 * out the word before them does, or null. Markdown cannot write them, so they
 * go with the word, which leaves the line break before them (`leftBreak`). So
 * do those alone in a paragraph that cannot be empty (`isNeverEmpty`), as
 * typing one over its only word does: the line then waits for text.
 */
export function loneSpaces(before: PMNode, after: PMNode): { from: number; to: number } | null {
  const start = before.content.findDiffStart(after.content);
  if (start === null) return null;
  const end = before.content.findDiffEnd(after.content)!.b;
  let spaces: { from: number; to: number } | null = null;
  after.nodesBetween(Math.min(start, end), Math.max(start, end), (node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, undefined, (leaf) => (leaf.type === fluidSchema.nodes.hard_break ? "\n" : "\ufffc"));
    const lone = /(?<=^|\n)[ \t]+$/.exec(text);
    // Formatted, they are written as they are.
    if (lone && (lone.index ? after.content.size < before.content.size : node.type === fluidSchema.nodes.paragraph && !node.firstChild!.marks.length && isNeverEmpty(after.resolve(pos + 1))))
      spaces = { from: pos + 1 + lone.index, to: pos + 1 + text.length };
    return false;
  });
  return spaces;
}

/**
 * An edit made just after a held line break (`held`, the step that made it),
 * with it, as one step: another break, which is held too, or text, which
 * Markdown can write after the break. "spaces" for spaces alone, which
 * Markdown cannot write at the start of a line. Null for any other edit.
 */
export function afterHeldBreak(held: ReplaceStep, steps: readonly Step[]): ReplaceStep | "spaces" | null {
  const [step] = steps;
  const end = held.from + held.slice.size;
  if (steps.length !== 1 || !(step instanceof ReplaceStep) || step.from !== end || step.to !== end) return null;
  if (step.slice.openStart || step.slice.openEnd || !step.slice.size) return null;
  let inline = true;
  step.slice.content.forEach((node) => {
    inline &&= node.isInline;
  });
  if (!inline) return null;
  const text = step.slice.content.textBetween(0, step.slice.content.size, undefined, "\n");
  if (/^[ \t]+$/.test(text)) return "spaces";
  const merged = held.merge(step);
  return merged instanceof ReplaceStep ? merged : null;
}

/** Two edits made one after the other, such as letters typed or deleted in
 * a row, as one step (ReplaceStep.merge); null when they are not one. */
export function typedTogether(first: readonly Step[], next: readonly Step[]): Step | null {
  if (first.length !== 1 || next.length !== 1 || !(first[0] instanceof ReplaceStep) || !(next[0] instanceof ReplaceStep))
    return null;
  return first[0].merge(next[0]);
}

/**
 * Enter at the start of a paragraph or heading in a quote. Markdown has no
 * empty paragraph inside a quote, so it goes just outside it, above that
 * line: above the quote at its first line, as Enter at the start of a
 * heading puts one above the heading, or at a later line between the two
 * quotes it splits into there. The caret stays at the start of the line.
 */
export const quoteStartEnter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (
    !empty ||
    $from.depth !== 2 ||
    $from.parentOffset !== 0 ||
    !$from.parent.content.size ||
    $from.node(1).type !== fluidSchema.nodes.blockquote
  )
    return false;
  if (dispatch) {
    const tr = state.tr;
    const paragraph = fluidSchema.nodes.paragraph.create();
    if ($from.index(1) === 0) tr.insert($from.before(1), paragraph);
    else tr.split($from.before()).insert($from.before() + 1, paragraph);
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/**
 * Enter at the start of a paragraph or heading further into the note than
 * that, where Markdown has no empty paragraph to put above it either. In a
 * list item with text above, that text stays and the rest of the item is the
 * next item. Before a heading in an item, and in a quote within a quote or a
 * list, nothing changes.
 */
export const nestedStartEnter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const { list_item, blockquote } = fluidSchema.nodes;
  if (!empty || $from.depth < 2 || $from.parentOffset !== 0 || !$from.parent.content.size) return false;
  const holder = $from.node(-1);
  if (holder.type === blockquote) return $from.depth > 2;
  if (holder.type !== list_item || !$from.index(-1)) return false;
  const attrs = holder.attrs.checked == null ? holder.attrs : { ...holder.attrs, checked: false };
  // An item cannot start with a heading here.
  if ($from.parent.type === fluidSchema.nodes.paragraph) dispatch?.(state.tr.split($from.before(), 1, [{ type: list_item, attrs }]).scrollIntoView());
  return true;
};

/**
 * Enter at either end of a line inside a paragraph, beside a hard line break or
 * one the source wraps the text with, or over text next to one: the break goes,
 * as Markdown has none at a paragraph's start or end, and the two lines are the
 * two paragraphs. So do spaces with nothing after them. `split` is the Enter
 * that makes the two.
 */
export const lineBreakEnter = (split: Command): Command => (state, dispatch, view) => {
  const { $from, $to, empty } = state.selection;
  if (state.selection instanceof NodeSelection || !$from.sameParent($to) || $from.parent.type !== fluidSchema.nodes.paragraph) return false;
  const start = $from.start(), from = $from.parentOffset, to = $to.parentOffset;
  const text = $from.parent.textBetween(0, $from.parent.content.size, undefined, (leaf) => (leaf.type === fluidSchema.nodes.hard_break ? "\v" : "\ufffc"));
  const before = /(?:\r?\n|\v)$/.exec(text.slice(0, from))?.[0].length ?? 0;
  const spaces = empty && /^[ \t]+$/.test(text.slice(to));
  const after = spaces ? text.length - to : /^(?:\r?\n|\v)/.exec(text.slice(to))?.[0].length ?? 0;
  if (!before && !after) return false;
  // With nothing else on one side there are not two lines to part.
  if (empty && (!text.slice(0, from - before).trim() || (!spaces && !text.slice(to + after).trim()))) return false;
  const interim = state.apply(state.tr.delete(start + from - before, start + to + after));
  return split(interim, dispatch && ((next) => dispatch(asOneStep(state, next.doc, next.selection).scrollIntoView())), view);
};

/** The paragraph at the caret as a heading. A heading is one line of the note, so line breaks in its text become spaces. */
export const headingFrom = (level: number): Command => (state, dispatch) =>
  setBlockType(fluidSchema.nodes.heading, { level })(state, dispatch && ((tr) => {
    const { $head } = tr.selection;
    const text = $head.parent.textBetween(0, $head.parent.content.size, undefined, (leaf) => (leaf.type === fluidSchema.nodes.hard_break ? "\n" : "\ufffc"));
    for (const match of [...text.matchAll(/[ \t]*\r?\n[ \t]*/g)].reverse()) {
      const from = $head.start() + match.index, to = from + match[0].length;
      const after = tr.doc.resolve(to).nodeAfter?.marks ?? [];
      const marks = (tr.doc.resolve(from).nodeBefore?.marks ?? []).filter((mark) => mark.isInSet(after));
      tr.replaceWith(from, to, fluidSchema.text(" ", marks));
    }
    dispatch(tr);
  }));

/** The paragraph at the caret as a task, in a list of its own. */
export const taskFrom = (checked: boolean): Command => (state, dispatch) =>
  wrapInList(fluidSchema.nodes.bullet_list)(state, dispatch && ((tr) => {
    const { $head } = tr.selection;
    dispatch(tr.setNodeMarkup($head.before(-1), undefined, { ...$head.node(-1).attrs, checked }));
  }));

/**
 * Whether Markdown can write the empty paragraphs between a note's blocks:
 * blank lines make one at most between two blocks or before the first, and
 * two at the end of the note (`blankParagraphPatch` in fluidProjection.ts).
 */
export function holdsEmptyParagraphs(doc: PMNode): boolean {
  let run = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const block = doc.child(i);
    if (block.type === fluidSchema.nodes.paragraph && !block.content.size) {
      run++;
      continue;
    }
    if (run > 1) return false;
    run = 0;
  }
  return run <= (run === doc.childCount ? 1 : 2);
}

const isEmptyLine = (node: PMNode | null | undefined) =>
  node?.type === fluidSchema.nodes.paragraph && !node.content.size;

/**
 * `command`, except where its change would leave empty paragraphs side by
 * side that Markdown cannot write (`holdsEmptyParagraphs`). Where the line it
 * would make is there already, just below the caret's (Enter at the end of a
 * heading with an empty line under it, or out of a list above one), the
 * caret goes to that line. On an empty line it makes one more, which the
 * editor holds until text is typed on it (`awaitsText`). Where text would not
 * make that line one Markdown can write either, it does nothing, instead of
 * an edit that would be refused.
 */
export function keepingEmptyParagraphs(command: Command): Command {
  return (state, dispatch, view) => {
    let made: Transaction | undefined;
    if (!command(state, dispatch && ((tr) => (made = tr)), view)) return false;
    if (!made || !dispatch) return true;
    const { $from, empty } = made.selection;
    if (holdsEmptyParagraphs(made.doc)) dispatch(made);
    else if (!empty || $from.depth !== 1 || !isEmptyLine($from.parent)) {
      // An edit away from the empty lines, in a document that has too many already.
      if (!holdsEmptyParagraphs(state.doc)) dispatch(made);
    } else if (isEmptyLine(made.doc.nodeAt($from.after()))) {
      // The line the command made and the one there already are the same: one stays.
      const doc = new Transform(made.doc).delete($from.after(), $from.after() + 2).doc;
      if (!holdsEmptyParagraphs(doc)) return true;
      const tr = state.tr;
      for (const step of changeTo(state.doc, doc).steps) tr.step(step);
      dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.pos)).scrollIntoView());
    } else if (holdsEmptyParagraphs(new Transform(made.doc).insert($from.pos, fluidSchema.text("x")).doc)) dispatch(made);
    return true;
  };
}

/**
 * Backspace (-1) or Delete (1) on an empty line between the note's blocks
 * takes the line out, with the caret at the end of the block above or the
 * start of the one below, or an island or divider there selected. Delete at
 * the end of the block above an empty line takes that line out too. The base
 * commands do so beside a paragraph, but would make the line an item of a
 * list above it or part of a quote there, and would take a list item or a
 * quote below it apart.
 */
export const removeEmptyLine =
  (direction: -1 | 1): Command =>
  (state, dispatch) => {
    const { $from, empty } = state.selection;
    if (!empty || !$from.depth) return false;
    const index = $from.index(0);
    if ($from.depth === 1 && isEmptyLine($from.parent)) {
      const beside = index + direction;
      if (beside < 0 || beside >= state.doc.childCount) return false;
      if (!dispatch) return true;
      const at = $from.before();
      const tr = state.tr.delete(at, $from.after());
      const selection = Selection.findFrom(tr.doc.resolve(at), direction);
      dispatch((selection ? tr.setSelection(selection) : tr).scrollIntoView());
      return true;
    }
    // At the very end of the block: of its last line, in a list or a quote.
    const end = $from.after(1);
    if (direction < 0 || end - $from.pos !== $from.depth || !isEmptyLine(state.doc.maybeChild(index + 1))) return false;
    dispatch?.(state.tr.delete(end, end + 2).scrollIntoView());
    return true;
  };

/**
 * Backspace (-1) at the start of a block just after an island, or Delete (1)
 * at the end of one just before it, selects the island. The base commands
 * would delete it, which the note's rendered view refuses.
 */
export const selectIsland =
  (direction: -1 | 1): Command =>
  (state, dispatch) => {
    const { $from, empty } = state.selection;
    if (!empty || !$from.parent.isTextblock || !$from.depth) return false;
    // A picture or a value in the line, right beside the caret.
    if ((direction < 0 ? $from.nodeBefore : $from.nodeAfter)?.type === fluidSchema.nodes.inline_object) {
      dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, $from.pos - (direction < 0 ? 1 : 0))).scrollIntoView());
      return true;
    }
    if ($from.parentOffset !== (direction < 0 ? 0 : $from.parent.content.size)) return false;
    const at = direction < 0 ? $from.before() : $from.after();
    const $at = state.doc.resolve(at);
    const island = direction < 0 ? $at.nodeBefore : $at.nodeAfter;
    if (island?.type !== fluidSchema.nodes.object) return false;
    dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, direction < 0 ? at - island.nodeSize : at)).scrollIntoView());
    return true;
  };

/** The block a selected island is: itself, or the paragraph a picture is alone in. Null for one among words. */
export function blockOf({ node, $from, from, to }: NodeSelection): { from: number; to: number } | null {
  if (node.isBlock) return { from, to };
  return $from.parent.childCount === 1 ? { from: $from.before(), to: $from.after() } : null;
}

/**
 * Backspace or Delete with an island selected (a drawing, a table, a
 * component, a picture) takes it out of the note. The step's metadata
 * `removesIsland` says where it was: the place between two blocks of the
 * note, a quote or a list item, for an empty line, or -1 for one among words.
 */
export const removeIsland: Command = ({ selection, doc, tr }, dispatch) => {
  const { object, inline_object, paragraph } = fluidSchema.nodes;
  if (!(selection instanceof NodeSelection)) return false;
  const { node, from, to } = selection;
  if (node.type !== object && node.type !== inline_object) return false;
  const block = blockOf(selection);
  if (!block) dispatch?.(tr.delete(from, to).setMeta("removesIsland", -1).scrollIntoView());
  else {
    // The only block of the note, a quote or a list item leaves an empty line.
    if (doc.resolve(block.from).parent.childCount === 1) tr.replaceWith(block.from, block.to, paragraph.create());
    else tr.delete(block.from, block.to);
    dispatch?.(tr.setMeta("removesIsland", block.from).scrollIntoView());
  }
  return true;
};

/**
 * Backspace in an empty heading, or at the start of a heading with nothing
 * above it, makes it a paragraph: the way back from a "#" typed by mistake.
 * At the start of any other heading it joins the block above, as ever.
 */
export const headingBackspace: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== fluidSchema.nodes.heading || $from.parentOffset) return false;
  if ($from.parent.content.size && $from.pos > 1) return false;
  return setBlockType(fluidSchema.nodes.paragraph)(state, dispatch, view);
};

/**
 * Enter on an empty item in the middle of a nested list moves it out a level
 * (`liftItem`). The base command would leave an empty paragraph between two
 * lists in the item above, which Markdown cannot write.
 */
export const emptyNestedItemEnter: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  const { list_item } = fluidSchema.nodes;
  if (!empty || $from.depth < 5 || !isEmptyLine($from.parent)) return false;
  if ($from.node(-1).type !== list_item || $from.node(-1).childCount !== 1 || $from.node(-3).type !== list_item) return false;
  if ($from.index(-2) === $from.node(-2).childCount - 1) return false;
  return liftItem(state, dispatch, view);
};

/**
 * Whether Markdown has no form for the paragraph at `$at` when it is empty: one
 * among other blocks in a quote, or in a list item anywhere but on its
 * marker's line, or on that line with a paragraph after it.
 */
function isNeverEmpty($at: ResolvedPos): boolean {
  if ($at.depth < 2) return false;
  const holder = $at.node(-1);
  if (holder.childCount === 1) return false;
  if (holder.type !== fluidSchema.nodes.list_item) return true;
  return $at.index(-1) > 0 || holder.child(1).type === fluidSchema.nodes.paragraph;
}

/**
 * Whether the caret is in an empty paragraph Markdown has no form for
 * (`isNeverEmpty`), or one more beside another at the note's top level than
 * blank lines can hold. The editor shows it, and does not send it until text
 * is typed in it (fluidEditor.ts).
 */
export function awaitsText({ doc, selection }: { doc: PMNode; selection: Selection }): boolean {
  if (!selection.empty || selection.$from.doc !== doc) return false;
  const { $from } = selection;
  if (!$from.depth || !isEmptyLine($from.parent)) return false;
  return $from.depth === 1 ? !holdsEmptyParagraphs(doc) : isNeverEmpty($from);
}

/** Whether `doc` is `base` with only empty lines, or spaces and line breaks, added between its blocks. */
export function addsOnlyEmptyLines(base: PMNode, doc: PMNode): boolean {
  let kept = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const block = doc.child(i);
    if (kept < base.childCount && block.eq(base.child(kept))) kept++;
    else if (block.type !== fluidSchema.nodes.paragraph || /\S/.test(block.textBetween(0, block.content.size, undefined, (leaf) => (leaf.type === fluidSchema.nodes.hard_break ? "\n" : "*")))) return false;
  }
  return kept === base.childCount;
}

