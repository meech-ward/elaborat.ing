import { NodeSelection, TextSelection } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";
import { fluidSchema } from "../features/rendered/fluidSchema";
import type { FluidEditor } from "./fluidEditor";

/**
 * Click to write. A click on blank space in a note puts the caret where text
 * can go there: in the nearest line of text, in an empty line that is there
 * already, or, beside a block that holds no caret (a drawing, a table, a
 * divider) and under the note's last block, in a new line the note does not
 * have until text is typed in it (`FluidEditor.openLine`). A click inside a
 * table's cell or a component, beside its words, goes to the words.
 */

/** A block of the note on screen. `empty`: an empty line; `object`: a block the caret cannot go in, or a picture alone in its paragraph. */
export type BlockRow = { top: number; bottom: number; left: number; right: number; kind: "text" | "empty" | "object" };

/** What a click on blank space does: a new line before block `line` (after the last when there is no such block), the caret in block `caret`, or block `select` selected. */
export type BlankAction = { line: number } | { caret: number } | { select: number };

/** The space between two blocks (noteType.css). A click this close under the last line of text is a click on it. */
const BLOCK_GAP = 14;

/** What a click on blank space at `x`, `y` does, given the note's blocks from top to bottom. */
export function blankAction(rows: readonly BlockRow[], x: number, y: number): BlankAction | null {
  if (!rows.length) return null;
  const last = rows.length - 1;
  const below = rows.findIndex((row) => y < row.top);
  // The first block that ends below the click is the one beside it.
  const beside = rows.findIndex((row) => y >= row.top && y < row.bottom);
  if (beside >= 0) {
    const row = rows[beside];
    if (row.kind !== "object") return { caret: beside };
    return x < row.left || x >= row.right ? { select: beside } : null;
  }
  if (below < 0) {
    const { kind, bottom } = rows[last];
    return kind === "empty" || (kind === "text" && y - bottom < BLOCK_GAP) ? { caret: last } : { line: rows.length };
  }
  if (below === 0) return rows[0].kind === "object" ? { line: 0 } : { caret: 0 };
  // Between two blocks: an empty line there, else the nearer one's text, else a new line.
  const above = below - 1;
  if (rows[below].kind === "empty") return { caret: below };
  if (rows[above].kind === "empty") return { caret: above };
  const near = y - rows[above].bottom <= rows[below].top - y ? above : below;
  return rows[near].kind === "text" ? { caret: near } : { line: below };
}

const kindOf = (node: PMNode): BlockRow["kind"] =>
  node.type === fluidSchema.nodes.paragraph
    ? !node.content.size
      ? "empty"
      : node.childCount === 1 && node.firstChild!.type === fluidSchema.nodes.inline_object
        ? "object"
        : "text"
    : node.isAtom
      ? "object"
      : "text";

/** Text to edit inside a component or a table (EditableText in authoring.tsx), and what in there has clicks of its own. */
const FIELD = "[data-authoring-from]";
const PRESSED = `${FIELD},a,button,input,select,textarea,label,summary,.document-code`;

/**
 * The text a click at `x`, `y` inside a component or a table is beside, and
 * the place in it nearest to the click: anywhere in the text's own table
 * cell, or on its line. Null on the text itself, and on anything to press.
 * ProseMirror leaves these clicks alone too (`objectView` in fluidEditor.ts):
 * it would select the whole component.
 */
export function textBeside(target: EventTarget | null, x: number, y: number): { field: HTMLElement; x: number; y: number } | null {
  if (!(target instanceof Element) || !target.closest("[data-fluid-object]") || target.closest(PRESSED)) return null;
  const cell = target.closest("td,th");
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
  const lines = [...(cell ?? target).querySelectorAll<HTMLElement>(FIELD)].flatMap((field) =>
    [...field.getClientRects()].map((box) => ({ field, x: clamp(x, box.left, box.right - 1), y: clamp(y, box.top + 1, box.bottom - 1), onLine: y >= box.top && y < box.bottom })),
  );
  const [near] = lines.filter((line) => cell || line.onLine).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
  return near ? { field: near.field, x: near.x, y: near.y } : null;
}

/** Put the caret in `field`, at the place nearest to `x`, `y`. */
function writeIn({ field, x, y }: { field: HTMLElement; x: number; y: number }) {
  const page = field.ownerDocument;
  field.focus();
  const at = page.caretPositionFromPoint?.(x, y);
  const range = at ? null : page.caretRangeFromPoint?.(x, y);
  const node = at?.offsetNode ?? range?.startContainer, offset = at?.offset ?? range?.startOffset ?? 0;
  if (field instanceof HTMLInputElement) {
    // A property's field: the place is one in its value.
    const place = node === field ? offset : field.value.length;
    field.setSelectionRange(place, place);
    return;
  }
  const selection = page.getSelection();
  if (node && field.contains(node)) selection?.collapse(node, offset);
  else selection?.collapse(field, field.childNodes.length);
}

/** The pointer may move this far between press and release and still click, and a finger may stay down this long and still tap. */
const STILL = 5;
const TAP_MS = 500;

/** Listen for clicks and taps on blank space in the page, for `editor`'s document, until `signal` aborts. */
export function clickToWrite(page: Document, editor: () => FluidEditor | null, signal?: AbortSignal) {
  /** A press that may become a click on blank space. */
  let press: { x: number; y: number; at: number } | null = null;

  /** Blank space is the page around the blocks: never a block, a control or anything in one. */
  const blank = (target: EventTarget | null, dom: Element) =>
    target instanceof Element && (target === dom || target.contains(dom) || target.matches("#root, .authoring-insert"));

  /** The press ended at `x`, `y`: put the caret there. Whether it did. */
  const write = (event: UIEvent, x: number, y: number, touch: boolean): boolean => {
    const from = press;
    press = null;
    const shown = editor();
    if (!from || !shown?.view.editable || event.defaultPrevented) return false;
    const { view } = shown;
    const text = textBeside(event.target, x, y);
    if ((!text && !blank(event.target, view.dom)) || Math.hypot(x - from.x, y - from.y) > STILL) return false;
    // A finger that rests, or the hand holding the phone by its edges, does not open the keyboard.
    const column = view.dom.getBoundingClientRect();
    if (touch && (event.timeStamp - from.at > TAP_MS || x < column.left || x >= column.right)) return false;
    // A click that ends a selection is not for the blank space.
    if (page.getSelection()?.isCollapsed === false && !(view.state.selection instanceof NodeSelection)) return false;
    if (text) {
      writeIn(text);
      return true;
    }
    const { doc } = view.state;
    const rows: BlockRow[] = [];
    const starts: number[] = [];
    doc.forEach((node, start) => {
      const block = view.nodeDOM(start);
      if (!(block instanceof Element)) return;
      const { top, bottom, left, right } = block.getBoundingClientRect();
      rows.push({ top, bottom, left, right, kind: kindOf(node) });
      starts.push(start);
    });
    const action = blankAction(rows, x, y);
    if (!action) return false;
    if ("line" in action) return shown.openLine(starts[action.line] ?? doc.content.size);
    if ("select" in action) view.dispatch(view.state.tr.setSelection(NodeSelection.create(doc, starts[action.select])));
    else {
      const row = rows[action.caret];
      const start = starts[action.caret];
      const end = start + doc.nodeAt(start)!.nodeSize;
      const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
      const at = view.posAtCoords({ left: clamp(x, row.left + 1, row.right - 1), top: clamp(y, row.top + 1, row.bottom - 1) });
      const pos = at && at.pos > start && at.pos < end ? at.pos : y < row.top ? start + 1 : end - 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.near(doc.resolve(pos), y < row.top ? 1 : -1)));
    }
    view.focus();
    return true;
  };

  page.addEventListener(
    "pointerdown",
    (event) => {
      const dom = editor()?.view.dom;
      // A press that closes a menu or a dialog does only that, and one with a modifier extends the selection.
      const closes = page.querySelector(".authoring-block-menu:popover-open, dialog[open]") !== null;
      const plain = event.isPrimary && event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
      press = dom && plain && !closes && (blank(event.target, dom) || textBeside(event.target, event.clientX, event.clientY)) ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    },
    { capture: true, signal },
  );
  // The finger scrolled the page.
  page.addEventListener("pointercancel", () => { press = null; }, { capture: true, signal });
  page.addEventListener("click", (event) => { write(event, event.clientX, event.clientY, false); }, { signal });
  // A tap is taken before its click: Safari on a phone sends none for the page
  // itself, and elsewhere the mouse press that comes with it takes the keyboard back.
  page.addEventListener(
    "touchend",
    (event) => {
      const [touch] = event.changedTouches;
      if (!event.touches.length && write(event, touch.clientX, touch.clientY, true)) event.preventDefault();
    },
    { passive: false, signal },
  );
}
