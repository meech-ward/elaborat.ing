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
  // The first block that ends below the click is the one beside it. A click
  // names a whole pixel, and the one a block begins in is the block's.
  const beside = rows.findIndex((row) => y >= Math.floor(row.top) && y < row.bottom);
  if (beside >= 0) {
    const row = rows[beside];
    if (row.kind !== "object") return { caret: beside };
    return x < row.left || x >= row.right || y < row.top ? { select: beside } : null;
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

/** Text to edit inside a component or a table (EditableText in authoring.tsx), and what in there has clicks of its own: code too, open in its editor or not. */
const FIELD = "[data-authoring-from]:not(textarea)";
const PRESSED = `${FIELD},a,button,input,select,textarea,label,summary,.document-code`;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** The lines `field` has on the page, each with the place in it nearest to `x`, `y`. */
const linesOf = (field: HTMLElement, x: number, y: number) =>
  [...field.getClientRects()].map((box) => {
    const at = { x: clamp(x, box.left, box.right - 1), y: clamp(y, box.top + 1, box.bottom - 1) };
    return { ...at, field, away: Math.hypot(at.x - x, at.y - y), level: y >= box.top && y < box.bottom };
  });
const nearest = (lines: ReturnType<typeof linesOf>) => lines.sort((a, b) => a.away - b.away).at(0);

/**
 * The text a press at `x`, `y` inside a component or a table is beside: the
 * nearest in the press's own table cell, or on its line. Null on the text
 * itself, and on anything to press. ProseMirror leaves these presses alone
 * too (`objectView` in fluidEditor.ts): it would select the whole component.
 */
export function textBeside(target: EventTarget | null, x: number, y: number): HTMLElement | null {
  if (!(target instanceof Element) || !target.closest("[data-fluid-object]") || target.closest(PRESSED)) return null;
  const cell = target.closest("td,th");
  const lines = [...(cell ?? target).querySelectorAll<HTMLElement>(FIELD)].flatMap((field) => linesOf(field, x, y));
  return nearest(lines.filter(({ level }) => cell || level))?.field ?? null;
}

/** Put the caret in `field`, at the place nearest to `x`, `y`. */
function writeIn(field: HTMLElement, x: number, y: number) {
  const page = field.ownerDocument;
  field.focus();
  const near = nearest(linesOf(field, x, y)) ?? { x, y };
  const at = page.caretPositionFromPoint?.(near.x, near.y);
  const range = at ? null : page.caretRangeFromPoint?.(near.x, near.y);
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

/** A press of the first button, or a finger, with no key held that gives it another meaning. */
export const isPlainPress = ({ button, shiftKey, ctrlKey, metaKey, altKey }: MouseEvent) =>
  button === 0 && !shiftKey && !ctrlKey && !metaKey && !altKey;

/** The pointer may move this far between press and release and still click, and a finger may stay down this long and still tap. */
const STILL = 5;
const TAP_MS = 500;
/** A drag this short is a click during which the mouse slipped (`pullByPicture` in fluidEditor.ts). */
const SLIP = 8;
const SLIP_MS = 400;
type Point = { x: number; y: number };
export const isStill = (from: Point, { x, y }: Point, still = STILL) => Math.hypot(x - from.x, y - from.y) <= still;

/**
 * Listen for clicks and taps on blank space in the page, for `editor`'s
 * document, until `signal` aborts. `samePlace` finds a component's text again
 * once the component is made anew (fieldHistory.ts).
 */
export function clickToWrite(
  page: Document,
  editor: () => FluidEditor | null,
  { samePlace = (text) => () => text, signal }: { samePlace?: (text: HTMLElement) => () => HTMLElement | null; signal?: AbortSignal } = {},
) {
  /** A press that may become a click on blank space, or `text`, the one it is beside, as it is on the page now. */
  let press: { x: number; y: number; at: number; text: (() => HTMLElement | null) | null } | null = null;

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
    const moved = !isStill(from, { x, y });
    // A finger that rests, or the hand holding the phone by its edges, does not open the keyboard.
    const column = view.dom.getBoundingClientRect();
    if (touch && (moved || event.timeStamp - from.at > TAP_MS || x < column.left || x >= column.right)) return false;
    if (from.text) {
      const text = from.text(), selection = page.getSelection();
      if (!text) return false;
      // Words in it that the pointer was drawn over stay selected.
      if (moved && selection?.isCollapsed === false && text.contains(selection.anchorNode) && text.contains(selection.focusNode)) text.focus();
      else writeIn(text, from.x, from.y);
      return true;
    }
    if (moved || !blank(event.target, view.dom)) return false;
    // A click that ends a selection is not for the blank space.
    if (page.getSelection()?.isCollapsed === false && !(view.state.selection instanceof NodeSelection)) return false;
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
      const text = textBeside(event.target, event.clientX, event.clientY);
      press = dom && event.isPrimary && isPlainPress(event) && !closes && (text || blank(event.target, dom))
        ? { x: event.clientX, y: event.clientY, at: event.timeStamp, text: text && samePlace(text) }
        : null;
    },
    { capture: true, signal },
  );
  // The finger scrolled the page. A mouse drags something then, and the end of that counts.
  page.addEventListener("pointercancel", ({ pointerType }) => { if (pointerType !== "mouse") press = null; }, { capture: true, signal });
  // A press that slips in a selected component is a short drag of it to the browser.
  page.addEventListener("dragend", (event) => {
    if (press?.text && event.timeStamp - press.at < SLIP_MS && isStill(press, event, SLIP)) write(event, press.x, press.y, false);
    press = null;
  }, { signal });
  // Beside a text the release counts, not the click. The press takes the
  // keyboard out of the field that was typed in, which sends its text, and a
  // component made anew with it before the release gets no click.
  page.addEventListener("mouseup", (event) => { if (press?.text) write(event, event.clientX, event.clientY, false); }, { signal });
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
