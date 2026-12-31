import {
  AllSelection,
  EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection as EditorSelection,
  TextSelection,
  type Transaction,
  type Command,
} from "prosemirror-state";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import { keymap } from "prosemirror-keymap";
import {
  baseKeymap,
  chainCommands,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import {
  splitListItem,
  sinkListItem,
  wrapInList,
} from "prosemirror-schema-list";
import { DOMParser, DOMSerializer, Fragment, Mark, Slice, type Node as PMNode, type ParseOptions } from "prosemirror-model";
import { dropPoint, Mapping, ReplaceStep, Step, Transform } from "prosemirror-transform";
import { dropCursor } from "prosemirror-dropcursor";
import { fluidSchema } from "../features/rendered/fluidSchema";
import {
  addsOnlyEmptyLines,
  afterHeldBreak,
  asOneStep,
  awaitsText,
  blockOf,
  codeFenceOpener,
  emptyListBackspace,
  emptyNestedItemEnter,
  hardBreak,
  headingBackspace,
  leftBreak,
  liftItem,
  listItemBackspace,
  listItemDelete,
  keepingEmptyParagraphs,
  endingBreak,
  enterOver,
  headingFrom,
  taskFrom,
  lineBreakEnter,
  listsJoined,
  loneSpaces,
  nestedStartEnter,
  quoteStartEnter,
  removeEmptyLine,
  removeIsland,
  selectIsland,
  toggleTask,
  trailingBreak,
  typedTogether,
} from "../features/rendered/fluidCommands";
import { opensFormatting } from "../features/document/formattingMarks";
import { isPlainPress, textBeside } from "./blankClick";
import { shownIn } from "./copyHtml";
import { copiedText } from "../features/rendered/copyMarkdown";
import { isAddress, linkableWords } from "../features/rendered/linkRange";
import { APPLE, linkWords, textSelected } from "./linkActions";
import { changeTo, formatCode, lineBefore, openingSpaces, rebaseSteps, textBefore } from "../features/rendered/nearestForm";
import type { DocumentFormat } from "../features/document";
import { runsOwnCode } from "../features/document/componentCatalog";
import type {
  RenderAckMessage,
  Clip,
  RenderMessage,
  FluidSyntaxHint,
  TakenText,
} from "../features/rendered/protocol";
import { blockShape, isStructuralHistoryBoundary } from "../features/source/renderedHistory";
import { isReadOnly, isShownOnly } from "./readOnly";
import { mapReadingAnchor, mapRenderedSelection, readingAnchor } from "./readingPosition";
import { OUTSIDE_CHANGE, OUTSIDE_CHANGE_MS } from "@/features/design-system/ui/commentHighlightClass";

/** The editable DOM already contains Markdown's soft breaks as literal newlines. */
class EditorDOMParser extends DOMParser {
  override parse(dom: Node, options: ParseOptions = {}): PMNode {
    return super.parse(dom, { ...options, preserveWhitespace: "full" });
  }
}
// Clipboard input uses parseSlice and keeps the schema's standard whitespace rules.
const editorDOMParser = new EditorDOMParser(fluidSchema, DOMParser.fromSchema(fluidSchema).rules);

/** Enter in text. A new item after a task item is a task too, not yet ticked. */
const splitText = chainCommands((state, dispatch) => {
  const { $from } = state.selection;
  const task = $from.depth > 1 && $from.node(-1).attrs.checked != null;
  return splitListItem(fluidSchema.nodes.list_item, task ? { checked: false } : undefined)(state, dispatch);
}, baseKeymap.Enter);

type Selection = { anchor: number; head: number };
type Operation = {
  steps: ReturnType<Transaction["steps"][number]["toJSON"]>[];
  before: Selection;
  after: Selection;
  group: string;
  syntax?: FluidSyntaxHint;
  /** The document the edit made here. Never sent. */
  doc: PMNode;
};
const selectionOf = (state: EditorState): Selection => ({
  anchor: state.selection.anchor,
  head: state.selection.head,
});
/**
 * A line break at the end of a paragraph, shown but held back: `step`, made
 * from `base`, puts it in. Markdown cannot write a break there, so the editor
 * shows it (in `doc`) but sends nothing until text is typed after it, then
 * sends the break and the text as one step. Anything else takes it out
 * again. `sent`: the break was in the note until the edit just sent, which
 * took out the text after it (`leftBreak`); one typed with Shift+Enter
 * (`hardBreak`) the parent never had.
 */
type HeldBreak = { step: ReplaceStep; base: PMNode; doc: PMNode; before: Selection; sent: boolean };
/**
 * An empty line shown but held back: `doc` is `base`, the note as the parent
 * has it, with the line put in by `step`. A click on blank space opens one
 * (`openLine`), and Enter makes one where Markdown has no empty paragraph,
 * such as in a quote (`awaitsText`). The note does not change until text is
 * typed there: the line and the text then go as one step. Until then the
 * line stays only while the caret is in it, at `pos`. `before` is the
 * selection undo goes back to, in `base`. `clicked`: no key made it, so
 * undo takes back the edit before it. `sent`: the edit just sent took out the
 * text it had, and undo takes that back.
 */
type HeldLine = { step: ReplaceStep; base: PMNode; doc: PMNode; pos: number; before: Selection; clicked: boolean; sent: boolean };
/** A paste the parent puts in the note it has, in place of `from` to `to`, and takes out of `cut` when it was dragged from there. `before` is the selection undo goes back to. `spaced`: a space was after it (`Dropped`). */
type Paste = { clip: Clip; from: number; to: number; cut?: { from: number; to: number }; spaced?: true; before: Selection };
/** The spaces an edit left at the start of a line, at `pos`, which Markdown dropped, while nothing else is edited (`spaced`). */
type Dropped = { doc: PMNode; pos: number; spaces: Fragment };
/** How many spaces were typed at the start of the line with the caret, at `pos`, that neither the note nor the screen has, as Markdown has none there. */
type Leading = { doc: PMNode; pos: number; count: number };
type Direction = "undo" | "redo";
/** A step in the note's history. `taken`: what a field held before its own undo, for redo to bring back. */
type HistoryStep = { direction: Direction; taken?: () => TakenText | null };
/**
 * What the parent is asked for and answers with a whole new document: a code
 * block in place of the opening typed in the paragraph at `pos`, a `component`
 * in place of what is typed there, a `paste`, or steps in the note's
 * `history`. Until then what is `typed` is kept here for the code block, or
 * for after the rest, as the text on screen is not the one it goes in.
 */
type Asked = { pos: number; sent: boolean; typed: string; component?: { element: string; path?: string }; paste?: Paste; history?: HistoryStep[] };
/** Keys that move the caret or split text: they take a held break out first. */
const LEAVING_KEYS = new Set(["Enter", "Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
/** Keys whose move, from the line a held break made, ends where taking the break out leaves the caret. */
const BACK_KEYS = new Set(["ArrowLeft", "ArrowUp"]);
/** The longest paste the parent takes (`MAX_PASTE_LENGTH`). */
const LONGEST_PASTE = 2_097_152;
/** What a line of text has when it may be Markdown: marks, a tag, or the start of a heading, a list, a quote or a table. */
const MARKDOWN = /[*_`~]|\]\(|<\/?[a-z]|^\s*(?:#{1,6}\s|[-+>]\s|\d+[.)]\s|\|)/i;
/** What is on the clipboard or was dropped, for the parent to read, or null when it has no text or too much. */
function clipOf(from: DataTransfer | null, plain: boolean): Clip | null {
  const data = (type: string) => from?.getData(type) ?? "";
  const text = data("text/plain") || data("text/uri-list");
  // A picture's own pixels say nothing here, and can be most of it.
  const html = plain ? "" : data("text/html").replace(/\ssrc=(["'])data:[^]*?\1/gi, "");
  if (!(text.trim() || html.trim()) || text.length > LONGEST_PASTE) return null;
  let language: unknown;
  try {
    language = JSON.parse(data("vscode-editor-data")).mode;
  } catch {
    // Not from a code editor that says so.
  }
  return {
    text,
    ...(html && html.length <= LONGEST_PASTE ? { html } : {}),
    ...(!plain && typeof language === "string" && language.length <= 100 ? { language } : {}),
    ...(plain ? { plain } : {}),
  };
}
/** What HTML says and the slice of a paste does not have: formatting in styles, and the source of code and pictures copied from a note. */
const UNREAD = /font-weight:\s*(?:bold|[6-9]\d\d)|font-style:\s*italic|line-through|\sdata-markdown=/i;
/** Whether a paste, read as `slice`, is one line of text with no formatting but what is `around` the caret, and nothing of Markdown's in it: it goes in as typed text does. */
function isLineOfText({ content }: Slice, { text, html, plain }: Clip, around: readonly Mark[]): boolean {
  const line = text.trim();
  if (!line || /[\r\n]/.test(line) || content.childCount > 1 || (html && (UNREAD.test(html) || (line.includes("\t") && /<t[dh]\b/i.test(html))))) return false;
  if (!plain && MARKDOWN.test(line) && !/^(?:https?:\/\/|www\.)\S+$/i.test(line)) return false;
  let only = true;
  content.descendants((node) => {
    if ((!node.isText && node.type !== fluidSchema.nodes.paragraph) || node.marks.some((mark) => !around.includes(mark))) only = false;
  });
  return only;
}
/** Whether what is pasted or dropped, read as `slice`, goes in as typed text does, and not by the parent. */
const goesAsTyped = (slice: Slice, clip: Clip, around: readonly Mark[]) => !(clip.html && fluidSchema.marks.code.isInSet(around)) && isLineOfText(slice, clip, around);
/** The caret where a held break (the step that puts it in) goes. */
const atBreak = (step: ReplaceStep): Selection => ({ anchor: step.from, head: step.from });
/** Where the caret is just after a held break. */
const afterBreak = (step: ReplaceStep) => step.from + step.slice.size;
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);
const shapes = new WeakMap<PMNode, string>();
/** `blockShape`, once per document. */
function shapeOf(doc: PMNode): string {
  let shape = shapes.get(doc);
  if (shape === undefined) shapes.set(doc, (shape = blockShape(doc)));
  return shape;
}
const mapSelection = ({ anchor, head }: Selection, mapping: Mapping): Selection => ({
  anchor: mapping.map(anchor),
  head: mapping.map(head),
});
/** The text of a document, with a mark for each line break and island in it. */
const textOf = (doc: PMNode) => doc.textBetween(0, doc.content.size, undefined, (leaf) => (leaf.type === fluidSchema.nodes.hard_break ? "\n" : "￼"));
/** The notice for an edit that would lose an island: a cut of one, or a change the browser made by itself. */
export const SELECTION_REFUSED = "This selection includes a drawing, table or component. Change it in Source.";
/** The document `tr` makes without the empty line its caret is on. */
const withoutLine = ({ doc, selection: { $from } }: Transaction) => new Transform(doc).delete($from.before(), $from.after()).doc;
/** Whether a document has nothing in it but one empty line. */
const blank = (doc: PMNode) => doc.childCount === 1 && doc.firstChild!.type === fluidSchema.nodes.paragraph && !doc.firstChild!.content.size;
/** How many list items a document has. */
function bullets(doc: PMNode): number {
  let count = 0;
  doc.descendants((node) => {
    if (node.type === fluidSchema.nodes.list_item) count++;
    return !node.isTextblock;
  });
  return count;
}
/** A DOM node in the editable document, outside any object island. */
function inProse(view: EditorView, node: Node): boolean {
  const element =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return (
    !!element &&
    view.dom.contains(element) &&
    !element.closest("[data-fluid-object]")
  );
}

/**
 * Chromium reports a caret moved by a native key (an arrow, Home, End) with a
 * `selectionchange` event that can arrive after the next keydown, and
 * ProseMirror updates its selection only from that event. A key command run
 * in between, such as Enter's split, would act where the caret was before.
 * So take the browser's caret first. A click is reported the same way, and
 * after a select-all (Mod-a) the next keys would replace the whole document,
 * which a note with computed output refuses, losing them: so a select-all is
 * taken over too. Untouched, it reads back from the page as itself. With an
 * object selected, only the caret of a click just made (`clicked`), in text
 * away from the object, is one the person put there. Carets in object islands
 * stay as ProseMirror has them.
 */
function adoptDOMCaret(view: EditorView, clicked: boolean) {
  const current = view.state.selection;
  const dom = view.dom.ownerDocument.getSelection();
  if (!view.hasFocus() || !dom) return;
  const object = current instanceof NodeSelection;
  if (object ? !clicked || !dom.isCollapsed : !(current instanceof TextSelection || current instanceof AllSelection)) return;
  const { anchorNode, focusNode } = dom;
  if (!anchorNode || !focusNode) return;
  if (!inProse(view, anchorNode) || !inProse(view, focusNode)) return;
  const anchor = view.posAtDOM(anchorNode, dom.anchorOffset);
  const head = view.posAtDOM(focusNode, dom.focusOffset);
  if (anchor === current.anchor && head === current.head) return;
  const { doc } = view.state;
  if (object && (!doc.resolve(head).parent.isTextblock || (head >= current.from && head <= current.to))) return;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.between(doc.resolve(anchor), doc.resolve(head)),
    ),
  );
}

/** Which way a key goes to the start or end of the line, also with Shift. A Mac's own Home and End only scroll. */
function lineKey({ key, metaKey, altKey, ctrlKey }: KeyboardEvent): -1 | 1 | null {
  if (altKey || ctrlKey) return null;
  if (metaKey) return key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : null;
  return APPLE ? null : key === "End" ? 1 : key === "Home" ? -1 : null;
}

/**
 * The places beside an object that `toLineEdge` went to, and which way. Where a
 * line on screen is full, its end is the start of the next one too: this tells
 * on which of the two the caret is.
 */
const edges = new WeakMap<EditorSelection, -1 | 1>();

type Line = { top: number; bottom: number };
/** Whether two things are on one line on screen: a picture and the words beside it are of other heights. */
const areLevel = (a: Line, b: Line) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;

/**
 * To the start (-1) or end (1) of the line with the caret, or select that far,
 * past the pictures and values in it. A browser takes the line to end beside
 * one, on either side of it, or to begin on the line above, or it puts the caret
 * inside, where nothing can be typed; ProseMirror would stop at its other side.
 * So where the browser goes counts only as far as it is on the line on screen.
 * False when there is no object in the paragraph: the key is the browser's then.
 */
function toLineEdge(view: EditorView, side: -1 | 1, extend: boolean): boolean {
  const { doc, selection } = view.state;
  const { $anchor, $head } = selection, caret = document.getSelection();
  const isObject = (node: PMNode | null | undefined) => node?.type === fluidSchema.nodes.inline_object;
  if (!caret || !(selection instanceof TextSelection) || !$head.parent.children.some(isObject)) return false;
  const back = side > 0 ? -1 : 1;
  /** What is beside a place, on that side of it, unless the line or the paragraph ends there. */
  const beside = (pos: number, way: -1 | 1) => {
    const $pos = doc.resolve(pos), node = way > 0 ? $pos.nodeAfter : $pos.nodeBefore;
    if (!node || node.type === fluidSchema.nodes.hard_break || (way > 0 ? node.text?.[0] : node.text?.at(-1)) === "\n") return null;
    return { object: isObject(node), box: view.coordsAtPos(pos, way) };
  };
  let head = $head.pos, at = head;
  const edge = edges.get(selection);
  /** The line, by what is on it beside the caret. */
  let lines: Line[] = (edge ? [edge > 0 ? -1 : 1] as const : [-1, 1] as const).flatMap((way) => beside(head, way)?.box ?? []);
  const isLevel = (box: Line | undefined) => !!box && lines.some((line) => areLevel(line, box));
  const go = (pos: number, box: Line) => {
    head = pos;
    lines = lines.filter((line) => areLevel(line, box));
  };
  const place = () => {
    at = head;
    const to = TextSelection.create(doc, extend ? $anchor.pos : head, head);
    // Only the browser's caret went elsewhere, which ProseMirror would not see.
    if (to.eq(view.state.selection)) view.focus();
    else view.dispatch(view.state.tr.setSelection(to));
    edges.set(view.state.selection, side);
  };
  const isInside = () => {
    const node = caret.focusNode;
    return !!(node instanceof Element ? node : node?.parentElement)?.closest("[data-fluid-object]");
  };
  for (;;) {
    const from = head;
    caret.modify(extend ? "extend" : "move", side > 0 ? "forward" : "backward", "lineboundary");
    const node = caret.focusNode;
    at = node && view.dom.contains(node) ? view.posAtDOM(node, caret.focusOffset, side) : -1;
    const passed = at >= $head.start() && at <= $head.end() ? beside(at, back)?.box : undefined;
    if (passed && isLevel(passed) && (at - head) * side >= 0) go(at, passed);
    else {
      // It went to another line, or nowhere. All that is level is on this one.
      for (let pos = head, next = beside(pos, side); next; next = beside(pos, side)) {
        if (lines.every((line) => (side > 0 ? next!.box.top >= line.bottom : next!.box.bottom <= line.top))) break;
        pos += side;
        if (isLevel(next.box)) go(pos, next.box);
      }
      break;
    }
    const next = beside(head, side);
    if (next?.object && isLevel(next.box)) {
      go(head + side, next.box);
      place();
    } else if (head === from || !beside(head, back)?.object) break;
    // It stopped right past an object: the line may go on.
    else if (isInside()) place();
  }
  if (at !== head || isInside()) place();
  return true;
}

/**
 * ProseMirror's own focus handler runs straight after `handleDOMEvents.focus`
 * and sets a 20 ms timer that writes ProseMirror's selection back to the DOM
 * if the DOM caret moved without ProseMirror seeing it. The click that gave the
 * focus, or a key pressed in those 20 ms, can have moved the caret without
 * ProseMirror seeing it yet (see `adoptDOMCaret`), so the timer would undo the
 * move, and typing would go where the caret was before. ProseMirror has no
 * option for this, so wrap the next timer set during this focus event and run
 * `first` at the start of its callback, in the same task: key events can run
 * between two separate timers. The check goes on only when `first` says so.
 *
 * The check is skipped when the document has no selection to write to. In
 * Firefox a hidden frame has none (`getSelection()` is null) and ProseMirror
 * would throw, which the frame reports as a failed preview. Clicking a link
 * that opens a file in another tab focuses the editor and hides its frame,
 * and the timer can run after the frame is hidden.
 */
function beforeFocusCheck(first: () => boolean) {
  const setTimer = window.setTimeout;
  const restore = () => {
    window.setTimeout = setTimer;
  };
  window.setTimeout = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
    restore();
    if (typeof handler !== "function") return setTimer(handler, timeout, ...rest);
    return setTimer(
      (...args: unknown[]) => {
        if (first() && document.getSelection()) handler(...args);
      },
      timeout,
      ...rest,
    );
  }) as typeof window.setTimeout;
  // Also restore if this focus event sets no timer.
  queueMicrotask(restore);
}

/** Commented text to mark, as document ranges; `active` is the thread open in the panel. */
export type CommentMarkRange = { id: string; from: number; to: number; active: boolean; suggestion?: string };

/** Marks words that someone else just wrote, for a moment. The marks move with edits. */
const outsideKey = new PluginKey<DecorationSet>("outside-changes");
type OutsideMeta = { batch: object; add?: { from: number; to: number }[] };
function outsideChangesPlugin() {
  return new Plugin<DecorationSet>({
    key: outsideKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, value) {
        const meta = tr.getMeta(outsideKey) as OutsideMeta | undefined;
        const set = tr.docChanged ? value.map(tr.mapping, tr.doc) : value;
        if (!meta) return set;
        if (meta.add) return set.add(tr.doc, meta.add.map(({ from, to }) => Decoration.inline(from, to, { class: OUTSIDE_CHANGE }, { batch: meta.batch })));
        return set.remove(set.find(undefined, undefined, (spec) => spec.batch === meta.batch));
      },
    },
    props: { decorations: (state) => outsideKey.getState(state) },
  });
}

type Flash = { from: number; to: number };
type CommentMarksState = { marks: CommentMarkRange[]; flash: Flash | null; set: DecorationSet };
type CommentMarksMeta = { marks?: CommentMarkRange[]; flash?: Flash | null };
const commentMarksKey = new PluginKey<CommentMarksState>("comment-marks");

/**
 * Marks commented text with the app's highlight classes (the library's
 * commentHighlight.css, which the frame's stylesheet imports). The marks move
 * with edits until the next set arrives; each carries its thread's id, so a
 * click on it can open the thread. `flash` is text being shown from the
 * panel, marked as the open thread's and flashed once.
 */
function commentMarksPlugin() {
  const clamp = (doc: PMNode, position: number) => Math.max(0, Math.min(position, doc.content.size));
  const flashRange = (doc: PMNode, from: number, to: number) => {
    const node = doc.nodeAt(from);
    const attrs = { class: "comment-highlight comment-highlight-active comment-highlight-flash" };
    return node?.isAtom && node.isBlock && from + node.nodeSize === to
      ? Decoration.node(from, to, attrs)
      : Decoration.inline(from, to, attrs);
  };
  const decorate = (doc: PMNode, marks: CommentMarkRange[], flash: Flash | null) =>
    DecorationSet.create(doc, [
      ...marks.flatMap((mark) => {
        const from = clamp(doc, mark.from);
        const to = clamp(doc, mark.to);
        if (from >= to) return [];
        const classes = mark.active ? "comment-highlight comment-highlight-active" : "comment-highlight";
        if (mark.suggestion) return [Decoration.inline(from, to, { class: "suggestion-highlight", title: mark.suggestion, "data-comment-thread": mark.id })];
        return [Decoration.inline(from, to, { class: classes, "data-comment-thread": mark.id })];
      }),
      ...(flash && clamp(doc, flash.from) < clamp(doc, flash.to)
        ? [flashRange(doc, clamp(doc, flash.from), clamp(doc, flash.to))]
        : []),
    ]);
  return new Plugin<CommentMarksState>({
    key: commentMarksKey,
    state: {
      init: () => ({ marks: [], flash: null, set: DecorationSet.empty }),
      apply(tr, value, _old, state) {
        const meta = tr.getMeta(commentMarksKey) as CommentMarksMeta | undefined;
        let { marks, flash } = value;
        if (tr.docChanged) {
          marks = marks.map((mark) => ({ ...mark, from: tr.mapping.map(mark.from, 1), to: tr.mapping.map(mark.to, -1) }));
          if (flash) flash = { from: tr.mapping.map(flash.from, 1), to: tr.mapping.map(flash.to, -1) };
        }
        if (!meta && !tr.docChanged) return value;
        if (meta?.marks) marks = meta.marks;
        if (meta && "flash" in meta) flash = meta.flash ?? null;
        return { marks, flash, set: decorate(state.doc, marks, flash) };
      },
    },
    props: { decorations: (state) => commentMarksKey.getState(state)?.set },
  });
}

/**
 * A list item. A task item ("- [ ] step") shows its box, the library's task
 * box (taskList.css), named by the item's text. Ticking it while the note
 * can be edited sets the item's `checked`, an edit like any other, which the
 * parent writes as `[x]` or `[ ]` in the source.
 */
function listItemView(
  node: PMNode,
  view: EditorView,
  getPos: () => number | undefined,
  history: (direction: "undo" | "redo") => void,
  sendField: () => void,
): NodeView {
  const dom = document.createElement("li");
  if (node.attrs.checked === null)
    return { dom, contentDOM: dom, update: (next) => next.type === node.type && next.attrs.checked === null };
  dom.className = "task-list-item";
  // A label, so the space around the box ticks it too.
  const holder = document.createElement("label");
  holder.className = "task-list-box";
  holder.contentEditable = "false";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "task-list-check";
  holder.append(box);
  const contentDOM = document.createElement("div");
  contentDOM.className = "task-list-text";
  dom.append(holder, contentDOM);
  let current = node;
  const show = () => {
    box.checked = current.attrs.checked === true;
    box.disabled = isShownOnly();
    box.setAttribute("aria-label", current.firstChild?.textContent.trim() || "Task");
  };
  show();
  // Ticked with the pointer while someone writes, in the note's text or in a
  // field of one of its objects, the box leaves them the keyboard, and their
  // caret where it was.
  let writing = false;
  holder.addEventListener("mousedown", (event) => {
    writing = !!document.activeElement?.matches("[contenteditable=true],textarea,input:not([type=checkbox],[type=radio],[type=button])");
    if (writing) event.preventDefault();
  });
  holder.addEventListener("click", (event) => {
    if (!writing || event.target === box) return;
    // A click beside the box would focus it all the same.
    event.preventDefault();
    box.click();
  });
  box.addEventListener("change", () => {
    const pos = getPos();
    // Ticked while a newer version of the note is prepared: it waits for that (`settleRender`).
    if (!view.editable && !isShownOnly()) return;
    if (!view.editable || pos === undefined) return show();
    if (box.checked === (current.attrs.checked === true)) return;
    sendField();
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, checked: box.checked }).setMeta("uiEvent", "tick"));
  });
  // Undo and redo work from the box as from the text.
  box.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || (key !== "z" && key !== "y")) return;
    event.preventDefault();
    history(key === "z" && !event.shiftKey ? "undo" : "redo");
  });
  return {
    dom,
    contentDOM,
    update: (next) => {
      if (next.type !== node.type || next.attrs.checked === null) return false;
      current = next;
      show();
      return true;
    },
    stopEvent: (event) => event.target instanceof Node && holder.contains(event.target),
    ignoreMutation: (mutation) => holder.contains(mutation.target),
  };
}

/** The islands of a document: which, and where. */
function objects(doc: PMNode): Array<{ id: string; pos: number }> {
  const found: Array<{ id: string; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "object" || node.type.name === "inline_object") found.push({ id: node.attrs.id, pos });
  });
  return found;
}
/** Whether a picture or a value is among the words selected, or right beside the caret. */
function isNearObject({ $from, $to, from, to, empty }: TextSelection): boolean {
  const isObject = (node: PMNode | null) => node?.type === fluidSchema.nodes.inline_object;
  if (empty) return isObject($from.nodeBefore) || isObject($from.nodeAfter);
  let found = false;
  $from.doc.nodesBetween(from, $to.sameParent($from) ? to : from, (node) => {
    found ||= isObject(node);
  });
  return found;
}
/** What an island's name says of it: what it holds. The number after it tells those alike apart. */
const contentOf = (id: string) => id.slice(0, id.lastIndexOf(":"));
/**
 * Whether `tr` leaves the note's islands as they are, but for those in the
 * selection it replaces: Backspace, a letter, a cut or a paste over a
 * selection takes out what is in it. A browser's own change of the page that
 * loses any other is not the person's edit.
 */
function keepsObjects(tr: Transaction, { doc, selection }: EditorState): boolean {
  const before = objects(doc), after = objects(tr.doc);
  const left = new Set(after.map(({ id }) => id));
  const kept = before.filter(({ id }) => left.has(id));
  if (kept.length !== after.length || kept.some(({ id }, i) => id !== after[i].id)) return false;
  return before.every(({ id, pos }) => left.has(id) || (pos >= selection.from && pos < selection.to));
}

/**
 * Where `position` is in the document that takes this one's place, when
 * someone else changed the paragraph it is in: as far from the change beside
 * it as it was. Null when nothing changed there, and the paragraph is found
 * by what it says. `moved`: each change's range before and after (offer.ts).
 */
export function besideChange(before: PMNode, after: PMNode, moved: readonly (readonly [number, number, number, number])[], position: number): number | null {
  const $at = before.resolve(Math.max(0, Math.min(position, before.content.size)));
  if (!$at.parent.isTextblock) return null;
  let next: number | null = null;
  for (const [from, to, newFrom, newTo] of moved) {
    if (to < $at.start() || from > $at.end()) continue;
    if (to < position || (to === position && from < to)) next = newTo + position - to;
    else {
      next ??= from >= position ? newFrom - (from - position) : newFrom;
      break;
    }
  }
  if (next === null || next < 0 || next > after.content.size || !after.resolve(next).parent.isTextblock) return null;
  return next;
}

/** The same text, wherever its lines break. */
export const sameWords = (a: string, b: string) => a.length === b.length && a.replace(/\s/g, " ") === b.replace(/\s/g, " ");

/** Whether something of the paragraph `position` is in that no change touched is in the one `at` is in, where it should be. Null when nothing was left as it was. */
function keepsWords(before: PMNode, after: PMNode, moved: readonly (readonly [number, number, number, number])[], position: number, at: number): boolean | null {
  const $was = before.resolve(position), $now = after.resolve(at);
  const was = textOf($was.parent), now = textOf($now.parent);
  let from = $was.start(), shift: number | null = null, left = false;
  const kept = (to: number, by: number) => {
    const words = was.slice(from - $was.start(), to - $was.start());
    if (!words.trim()) return false;
    left = true;
    const start = from + by - $now.start();
    return start >= 0 && sameWords(now.slice(start, start + words.length), words);
  };
  for (const [changed, to, newFrom, newTo] of moved) {
    if (to < $was.start() || changed > $was.end()) continue;
    if (changed > from && kept(changed, shift ?? newFrom - changed)) return true;
    from = Math.max(from, to);
    shift = newTo - to;
  }
  if (from < $was.end() && kept($was.end(), shift ?? 0)) return true;
  return left ? false : null;
}

/**
 * The paragraph of `after` that says `text`, unless each one that does was
 * there `before`, where `gone` of them were the one looked for. The one
 * nearest `near`, of several.
 */
function paragraphOf(text: string, before: PMNode, after: PMNode, near: number, gone = 0): number | null {
  if (!text.trim()) return null;
  const places = (doc: PMNode) => {
    const found: number[] = [];
    doc.descendants((node, pos) => {
      if (node.isTextblock && sameWords(textOf(node), text)) found.push(pos + 1);
      return !node.isTextblock;
    });
    return found;
  };
  const found = places(after);
  return found.length > places(before).length - gone ? found.reduce((best, at) => (Math.abs(at - near) < Math.abs(best - near) ? at : best)) : null;
}

/**
 * Where `position` is in the document that takes this one's place by someone
 * else's changes: with the words it was in, wherever they went. Null when
 * the document has them no more.
 */
export function followWords(before: PMNode, after: PMNode, moved: readonly (readonly [number, number, number, number])[], position: number): number | null {
  const beside = besideChange(before, after, moved, position);
  const $at = before.resolve(Math.max(0, Math.min(position, before.content.size)));
  const read = () => mapReadingAnchor(readingAnchor(before, position), after);
  if (!$at.parent.isTextblock || !$at.parent.content.size) return beside ?? read();
  const kept = beside === null ? null : keepsWords(before, after, moved, position, beside);
  if (kept) return beside;
  const text = textOf($at.parent);
  const near = beside ?? read();
  const $near = after.resolve(near);
  if (beside === null && $near.parent.isTextblock && (sameWords(textOf($near.parent), text) || !moved.some(([from, to]) => to >= $at.start() && from <= $at.end()))) return near;
  const start = paragraphOf(text, before, after, near, 1);
  if (start !== null) return start + $at.parentOffset;
  // Written anew, all of it: where that is.
  return kept === null && moved.some(([from, to, newFrom, newTo]) => from <= position && to >= position && from < to && newFrom < newTo) ? beside : null;
}

/** The place between two of the top blocks of `after` that is where `at`, one between those of `before`, was. */
function betweenBlocks(before: PMNode, after: PMNode, at: number): number {
  const index = before.resolve(at).index(0);
  /** Where the top block `block` of `before` is in `after`. */
  const now = (block: number) => {
    const node = before.child(block);
    const alike = (doc: PMNode) => {
      const found: { index: number; pos: number }[] = [];
      doc.forEach((child, pos, index) => { if (child.eq(node)) found.push({ index, pos }); });
      return found;
    };
    const were = alike(before), are = alike(after);
    return were.length === are.length ? are[were.findIndex((one) => one.index === block)].pos : null;
  };
  for (let away = 0; away < before.childCount; away++) {
    const below = index + away < before.childCount ? now(index + away) : null;
    if (below !== null) return below;
    const above = index - 1 - away >= 0 ? now(index - 1 - away) : null;
    if (above !== null) return above + after.nodeAt(above)!.nodeSize;
  }
  return after.content.size;
}

/** What in the note takes a press itself, and the keys typed after it, rather than the text around it. */
const OWN_PRESS = "button,input,select,textarea,[data-authoring-from],.task-list-box,.document-code pre";

/** Words the document has no more: the caret was `start` letters into them, or in a field of the block that ends at `at` in `doc`. */
export type LostWords = { text: string; start: number; doc: PMNode; at: number };

/**
 * What is pulled inside an object is the object, wherever on it the press was.
 * Only words selected in it, a field, and what a component itself lets be
 * dragged go their own way.
 */
function ownDrag(target: Element | null, object: HTMLElement): boolean {
  const own = target?.closest('input,select,textarea,[draggable="true"]');
  if (own && own !== object && object.contains(own)) return true;
  const selected = document.getSelection();
  const inside = (node: Node | null | undefined) => !!node && node !== object && object.contains(node);
  return !!selected && !selected.isCollapsed && inside(selected.anchorNode) && inside(selected.focusNode);
}

/** The picture a press is on, when the object is that picture: a drawing, a diagram or an image. Not one in a table or a component. */
function pictureOf(target: Element | null, object: Element): HTMLElement | null {
  const picture = target?.closest<HTMLElement>("[data-view-resource],.project-image-open") ?? null;
  let around = picture?.parentElement;
  while (around && around !== object && around.matches("figure,p,.project-image")) around = around.parentElement;
  return around === object ? picture : null;
}

/** The object or divider that a place on the page is in, and where the note has it. */
function objectAt(view: EditorView, place: Node | null | undefined): { object: HTMLElement; pos: number } | null {
  const around = place instanceof Element ? place : place?.parentElement;
  const object = around?.closest<HTMLElement>("[data-fluid-object]") ?? around?.closest<HTMLElement>("hr");
  return object && view.dom.contains(object) ? { object, pos: view.posAtDOM(object, 0) } : null;
}

/** The browser drags an object that says at the press that it can be dragged. ProseMirror says so of a selected one only. */
function letPull(object: HTMLElement) {
  object.draggable = true;
  window.addEventListener("mouseup", () => endPull(object), { once: true });
}
function endPull(object: HTMLElement) {
  if (!object.classList.contains("ProseMirror-selectednode")) object.removeAttribute("draggable");
}

/** Whether an element an event names can be asked anything: one of another page cannot, nor even be tested, in Firefox. */
const isOfThisPage = (target: EventTarget | null) => {
  try {
    return target === null || target instanceof Node;
  } catch {
    return false;
  }
};

/** One persistent source-derived view. No history plugin, serializer, or IO. */
export class FluidEditor {
  readonly view: EditorView;
  readonly islands = new Map<string, HTMLElement>();
  /** The source of each island of the note, by `contentOf` its name, for a copy of it. */
  private sources = new Map<string, string>();
  private session = "";
  private revision = 0;
  private epoch = -1;
  private operation = 0;
  private inFlight = false;
  /** The edit in flight, with the document it made here and the one it was made on. */
  private sent: (Operation & { on: PMNode }) | null = null;
  private queue: Operation[] = [];
  private group = 0;
  /** The epoch the groups are counted in: someone else's change does not end a step of undo. */
  private groupEpoch = -1;
  /** The last thing done here was undo or redo: the caret goes where that puts it. */
  private stepping = false;
  private lastInput = 0;
  private keysSinceFocus = false;
  /** A key was pressed last, not the pointer. */
  private keyed = false;
  /** Until when Tab and Shift+Tab leave the text, after Escape (see `indenting`). */
  private tabLeaves = 0;
  private held: HeldBreak | null = null;
  private line: HeldLine | null = null;
  private dropped: Dropped | null = null;
  /** Those spaces once they are back, as long as what is typed goes right before them, or after them when a space typed there was theirs (`over`). */
  private returned: (Dropped & { over: boolean }) | null = null;
  /** Backspace takes these back before anything else, while the person types on in that line. */
  private leading: Leading | null = null;
  /** Text just made italic or bold by an underscore typed after it, while that is the last thing typed (`handleTextInput`). */
  private underscored: { doc: PMNode; from: number; to: number; mark: string } | null = null;
  /** The document the parent has, from the first edit waiting on it: what the queue starts from. */
  private base: PMNode | null = null;
  /** The pointer is down: nothing on screen moves under it until it is up. */
  private pressed = false;
  /** When the pointer last went up. */
  private released = -Infinity;
  /** What the pointer was pressed on, until its click. */
  private pressedOn: Element | null = null;
  /** The pointer was last pressed in the text, to put the caret there or to select some, and not on a drawing, a table or a component. */
  private pressedText = false;
  private flashTimer = 0;
  private readonly outsideTimers = new Set<number>();
  private asked: Asked | null = null;
  /** How many steps in the note's history were asked for: an answer says which it has. */
  private historySteps = 0;
  /** The version of the note just taken is what undo or redo, asked for here, made of it. Another can come before that one. */
  answersHistory = false;
  /** Pasted or undone while something else was `asked`, each with what was typed after it: done one by one. */
  private later: Array<{ then: Clip | HistoryStep; typed: string }> = [];
  /** Shift is down: what is pasted is only text. */
  private shift = false;
  /** What was typed while the code block now shown was made, until its editor takes it (`takeTypedCode`); null when none was made. */
  private codeTyped: string | null = null;
  /** What was typed while anything else was `asked`, until the text can be edited again (`typeKept`); null when nothing was. */
  private kept: string | null = null;
  /** `kept` is for keys pressed while a newer version of the note was prepared (`settleRender`). */
  private keptPreparing = false;
  /** While a version of the note is taken in which only text inside its objects changed: each object's new id by the one on screen. */
  private renamed: ReadonlyMap<string, string> | undefined;
  /** The words the caret was in, that the document taken last has no more, and the place after them in the one before (`takeLost`). */
  private lost: LostWords | null = null;
  private notifyIslands: () => void;
  private send: (message: object) => void;
  private busy: () => boolean;

  /**
   * `send` delivers the editor's messages to whatever checks its edits: the
   * parent page over the frame's port, or a checker in the same page (the
   * chat card). `format` is the note's, for what is copied from it. With `codeFences`, Enter after a typed fence opening (```js)
   * asks for a code block; the chat card's code blocks are not editable, so
   * it has none. `plugins` join the view's own, such as the preview frame's
   * type-in (typeIn.ts). While `busy` says so, edits wait here: text typed in
   * a table's cell or a code block is on its way to the note, by another way,
   * and an edit sent meanwhile would be about the note before it (`resume`).
   * `sendField` sends what the field with the keyboard holds, for an edit made
   * without leaving it.
   */
  constructor(
    mount: HTMLElement,
    notifyIslands: () => void,
    send: (message: object) => void,
    { format, codeFences = false, plugins = [], busy = () => false, sendField = () => {} }: { format: () => DocumentFormat; codeFences?: boolean; plugins?: readonly Plugin[]; busy?: () => boolean; sendField?: () => void },
  ) {
    this.busy = busy;
    this.notifyIslands = notifyIslands;
    this.send = send;
    const requestHistory =
      (direction: Direction): Command =>
      () => {
        this.history({ direction });
        return true;
      };
    const nodes = fluidSchema.nodes;
    const backspace = chainCommands(this.removeSelected, removeEmptyLine(-1), selectIsland(-1), headingBackspace, emptyListBackspace, listItemBackspace, baseKeymap.Backspace);
    const del = chainCommands(this.removeSelected, removeEmptyLine(1), selectIsland(1), listItemDelete, baseKeymap.Delete);
    // Above a selected first block, or below a selected last one, there is no
    // text for the arrow to go to: it opens a line there.
    const lineBeyond =
      (direction: -1 | 1): Command =>
      ({ selection, doc }) => {
        if (!(selection instanceof NodeSelection) || selection.$from.depth || selection.node.isInline) return false;
        if (direction < 0 ? selection.from > 0 : selection.to < doc.content.size) return false;
        return this.openLine(direction < 0 ? 0 : doc.content.size);
      };
    // Tab and Shift+Tab move a list item in and out a level, and otherwise
    // do nothing: the keyboard stays in the text, where taking it away would
    // lose what is typed next. Escape, then Tab or Shift+Tab, takes it out as
    // the browser would (CodeMirror's convention), so it is never trapped.
    // From a control inside the note (a table's scroll region), Tab moves on.
    const indenting =
      (command: Command): Command =>
      (state, dispatch, view) => {
        if (performance.now() < this.tabLeaves || !view?.hasFocus()) return false;
        command(state, dispatch, view);
        return true;
      };
    const sourceOf = (id: string) => this.sources.get(contentOf(id)) ?? "";
    // A drawing, table, component or code block is copied with its source, for
    // a note, around what it shows, for other apps.
    const copied = (tag: "div" | "span") => (node: PMNode) => {
      const copy = document.createElement(tag), island = this.islands.get(node.attrs.id);
      copy.dataset.markdown = sourceOf(node.attrs.id);
      if (island) copy.append(shownIn(island));
      return copy;
    };
    const { nodes: written, marks } = DOMSerializer.fromSchema(fluidSchema);
    /** Says which note a copy is from, by its session: only the page knows the note's folder, which its pictures' paths start at. */
    const sessionOf = () => this.session;
    /** Whether only a part of one block of text is selected. */
    const ofLine = () => {
      const { $from, $to } = this.view.state.selection;
      return $from.sameParent($to) && $from.parent.isTextblock && ($from.parentOffset > 0 || $to.parentOffset < $to.parent.content.size);
    };
    class CopySerializer extends DOMSerializer {
      override serializeFragment(...[fragment, options, target]: Parameters<DOMSerializer["serializeFragment"]>) {
        const copy = super.serializeFragment(fragment, options, target);
        if (target) return copy;
        copy.firstElementChild?.setAttribute("data-note", sessionOf());
        copy.firstElementChild?.toggleAttribute("data-words", ofLine());
        return copy;
      }
    }
    this.view = new EditorView(mount, {
      domParser: editorDOMParser,
      clipboardSerializer: new CopySerializer({ ...written, object: copied("div"), inline_object: copied("span") }, marks),
      clipboardTextSerializer: ({ content }) => copiedText(content, format(), sourceOf),
      state: EditorState.create({
        schema: fluidSchema,
        plugins: [
          commentMarksPlugin(),
          outsideChangesPlugin(),
          dropCursor({ color: false, width: 2, class: "document-drop-cursor" }),
          ...plugins,
          keymap({
            "Mod-z": requestHistory("undo"),
            "Mod-Shift-z": requestHistory("redo"),
            "Mod-y": requestHistory("redo"),
            "Mod-b": toggleMark(fluidSchema.marks.strong),
            "Mod-i": toggleMark(fluidSchema.marks.em),
            "Mod-`": toggleMark(fluidSchema.marks.code),
            Enter: keepingEmptyParagraphs(chainCommands(
              (state) => {
                const { $from, empty } = state.selection;
                if (
                  !codeFences ||
                  !empty ||
                  $from.depth !== 1 ||
                  $from.parentOffset !== $from.parent.content.size ||
                  !codeFenceOpener($from.parent)
                )
                  return false;
                this.asked = { pos: $from.before(), sent: false, typed: "" };
                this.group++;
                this.flush();
                return true;
              },
              (state, dispatch) => {
                const { $from, empty } = state.selection;
                if (
                  !empty ||
                  $from.parent.type !== nodes.paragraph ||
                  $from.parent.textContent !== "---"
                )
                  return false;
                if (dispatch) {
                  // An empty line already below is the one to go on in.
                  const next = state.doc.resolve($from.after()).nodeAfter;
                  const open = next?.type === nodes.paragraph && !next.content.size;
                  const from = $from.before(),
                    tr = state.tr.replaceWith(
                      from,
                      $from.after(),
                      Fragment.fromArray([
                        nodes.horizontal_rule.create(),
                        ...(open ? [] : [nodes.paragraph.create()]),
                      ]),
                    );
                  dispatch(
                    tr.setSelection(
                      TextSelection.near(tr.doc.resolve(from + 2)),
                    ),
                  );
                }
                return true;
              },
              enterOver(chainCommands(
                // Enter at the start of a heading puts an empty paragraph above
                // it and keeps the caret in the heading, as Enter at the start
                // of a paragraph does: one new block, written as blank lines,
                // where splitting would leave an empty heading to change back.
                (state, dispatch) => {
                  const { $from, empty } = state.selection;
                  if (
                    !empty ||
                    $from.depth !== 1 ||
                    $from.parentOffset !== 0 ||
                    $from.parent.type !== nodes.heading ||
                    !$from.parent.content.size
                  )
                    return false;
                  dispatch?.(state.tr.insert($from.before(), nodes.paragraph.create()).scrollIntoView());
                  return true;
                },
                quoteStartEnter,
                nestedStartEnter,
                emptyNestedItemEnter,
                lineBreakEnter(splitText),
                splitText,
              )),
            )),
            ArrowUp: lineBeyond(-1),
            ArrowDown: lineBeyond(1),
            Tab: indenting(sinkListItem(nodes.list_item)),
            "Shift-Tab": indenting(liftItem),
            "Shift-Enter": hardBreak,
            // Every key the base keymap binds to Backspace or Delete (with
            // Shift or Mod, and Ctrl+H or Ctrl+D on macOS) joins and lifts
            // list items as those keys do.
            ...Object.fromEntries(
              Object.entries(baseKeymap)
                .filter(([key]) => key !== "Enter")
                .map(([key, command]) => [key, command === baseKeymap.Backspace ? backspace : command === baseKeymap.Delete ? del : command]),
            ),
            "Mod-Enter": chainCommands(toggleTask, baseKeymap["Mod-Enter"]),
          }),
        ],
      }),
      // A read-only document (see readOnly.ts) is shown but cannot be edited.
      editable: () => !isReadOnly(),
      attributes: ({ doc }) => ({
        class: "reading-document preview-prose prose max-w-none",
        role: "textbox",
        "aria-label": "Rendered document",
        "aria-multiline": "true",
        ...(isReadOnly() ? { "aria-readonly": "true" } : {}),
        // A note with nothing in it says where to write (fluid.css).
        ...(!isReadOnly() && doc.childCount === 1 && doc.firstChild!.type === nodes.paragraph && !doc.firstChild!.content.size
          ? { "aria-placeholder": "Write something…" }
          : {}),
      }),
      nodeViews: {
        object: (node) => this.objectView(node, false),
        inline_object: (node) => this.objectView(node, true),
        list_item: (node, view, getPos) =>
          listItemView(node, view, getPos, (direction) => this.history({ direction }), sendField),
      },
      // The browser's caret is the person's when a key or a press in the text put
      // it there. Firefox also selects from an object that is pressed all the way
      // to the pointer. And Chromium has no place for a caret with an object on
      // either side of the selected one: it puts one at the start of the note each
      // time the window gets the keyboard. What is selected stays then, and
      // ProseMirror tells the browser so.
      createSelectionBetween: ({ state: { doc, selection } }, $anchor, $head) => {
        if (this.keyed || this.placed || $head.doc !== doc) return null;
        const atStart = $anchor.pos === $head.pos && $head.pos <= EditorSelection.near(doc.resolve(0)).from;
        return this.clicked || (atStart && selection instanceof NodeSelection) ? selection : null;
      },
      // Runs before the keymap, so every key command sees the real caret.
      // ProseMirror counts only time and position. A keypress or a trip
      // to Source between presses can make its third click a single one
      // for the browser. Never replace a whole paragraph on that click.
      handleTripleClick: (view, pos, event) => {
        if (event.detail !== 1 || event.shiftKey || !view.state.doc.resolve(pos).parent.inlineContent) return false;
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
        view.focus();
        return true;
      },
      handleKeyDown: (view, event) => {
        this.shift = event.shiftKey && event.key !== "Insert";
        if (this.asked) {
          // A new document is on its way: Enter and Backspace act on the
          // text kept for it, undo comes after that, and no other key edits.
          if (event.key === "Enter") this.keep((typed) => typed + "\n");
          else if (event.key === "Backspace")
            this.keep((typed) => typed.slice(0, -1));
          else if (!["Delete", "Tab"].includes(event.key) && ((!event.ctrlKey && !event.metaKey) || /^[yz]$/i.test(event.key)))
            return false;
          return true;
        }
        this.keysSinceFocus = this.keyed = true;
        // On a phone ProseMirror sends its own Enter once the browser has
        // split the text: the caret is then in a block the document lacks.
        if (event.isTrusted) adoptDOMCaret(view, this.placed);
        // A key held down too long selects a drawing or a table, and stops there.
        if (event.repeat && (event.key === "Backspace" || event.key === "Delete") && view.state.selection instanceof NodeSelection) return true;
        // A press that moved can leave the browser's caret in an object, where
        // nothing is typed. A letter goes after the object, as with it selected.
        // Not one for something in the object that has the keyboard itself.
        if (view.hasFocus() && ((event.key.length === 1 && !event.ctrlKey && !event.metaKey) || event.keyCode === 229)) {
          const around = objectAt(view, document.getSelection()?.focusNode);
          if (around) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, around.pos)));
        }
        // An input method composes where the caret is before its first letter.
        if (event.keyCode === 229) this.afterSelected();
        // A space typed first on the line is not on screen, but it is what
        // Backspace takes out and an arrow goes past, not the line's start.
        // With a modifier, all there are.
        const { leading } = this, { doc, selection: at } = view.state;
        if (leading?.doc === doc && at.empty && at.head === leading.pos && (event.key === "Backspace" || event.key === "ArrowLeft")) {
          const one = leading.count > 1 && !event.altKey && !event.ctrlKey && !event.metaKey;
          this.leading = one ? { ...leading, count: leading.count - 1 } : null;
          return true;
        }
        // On a Mac, Command and an arrow goes to the end or start of the line.
        // There already, it stays: ProseMirror would select the next object,
        // and what is typed next would not go in the line.
        if (
          event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey &&
          (event.key === "ArrowRight" || event.key === "ArrowLeft") &&
          view.state.selection instanceof TextSelection && view.state.selection.empty &&
          view.endOfTextblock(event.key === "ArrowRight" ? "right" : "left")
        )
          return true;
        if (event.key === "Escape") this.tabLeaves = performance.now() + 2000;
        else if (event.key !== "Tab" && !MODIFIER_KEYS.has(event.key)) this.tabLeaves = 0;
        const line = this.heldLine();
        if (line && (event.key === "Escape" || (event.key === "Backspace" && line.pos === 0))) {
          this.closeLine();
          return event.key === "Backspace";
        }
        const held = this.heldBreak();
        if (held) {
          const { selection } = view.state;
          const after = selection.empty && selection.head === afterBreak(held.step);
          // Backspace just after a held break takes it out, as it would a
          // sent one. Keys that move the caret or split text take it out,
          // then act as usual, except a move back: taking the break out has
          // already put the caret at the end of the line above.
          if (event.key === "Backspace" && after) {
            this.dropBreak();
            return true;
          }
          if (LEAVING_KEYS.has(event.key) && !(event.key === "Enter" && event.shiftKey)) {
            this.dropBreak();
            return after && BACK_KEYS.has(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey;
          }
        }
        const side = lineKey(event);
        return side !== null && toLineEdge(view, side, event.shiftKey);
      },
      handleDOMEvents: {
        focus: (view) => {
          this.keysSinceFocus = false;
          // Firefox can return focus to the frame before pointerdown.
          // Keep a caret placed by the press that gave focus or by one
          // that arrived while the focus check was waiting.
          const pressedAtFocus = this.clicked;
          beforeFocusCheck(() => {
            const clicked = pressedAtFocus || this.clicked;
            if (clicked || this.keysSinceFocus) adoptDOMCaret(view, this.placed);
            // What a press selects is reported by a `selectionchange` that can
            // still be on its way: a drag that reaches into a table or a drawing,
            // which `adoptDOMCaret` leaves alone. The check would mark it as
            // seen, and the pointer's release would then drop it.
            return !clicked;
          });
          return false;
        },
        pointerdown: (view, event) => {
          // A touch scroll start must not force focus. Completed taps get
          // the fallback below, after the browser places the DOM caret.
          // Firefox's first click in an opaque frame can set a DOM caret
          // while leaving BODY active. Focus the one host for non-touch
          // pointers, then let the trusted pointer default place/extend
          // the actual selection. Code has its own native selection inside
          // an object island; focusing prose would restore its old caret.
          // A click after Escape puts Tab back to moving items.
          this.tabLeaves = 0;
          this.keyed = false;
          this.pressedText = event.shiftKey || !(event.target instanceof Element && event.target.closest("div[data-fluid-object],hr"));
          this.press();
          const target = event.target instanceof Element ? event.target : null;
          // A press beside a component's text is one on that text (blankClick.ts).
          this.pressedOn = (view.editable && event.isPrimary && isPlainPress(event) && textBeside(target, event.clientX, event.clientY)) || target;
          if (event.pointerType !== "touch" && !this.pressedOn?.closest(OWN_PRESS)) view.focus();
          return false;
        },
        click: (view, event) => {
          // Firefox can place the tapped caret in an opaque frame while
          // leaving BODY active. Focus the DOM host only: view.focus()
          // would overwrite that caret with the previous PM selection.
          // A scroll does not produce this completed click. One of a drag, to
          // select words, is on what holds both its ends: what counts is
          // where it began. One that is made (keepClicks.ts) had no press.
          const target = (event.isTrusted && this.pressedOn) || (event.target instanceof Element ? event.target : null);
          this.pressedOn = null;
          // A field in an object, and code shown, take the keys typed there themselves.
          const own = target?.closest<HTMLElement>("[data-authoring-from],.document-code pre[tabindex]");
          if (own) {
            if (document.activeElement === document.body) own.focus({ preventScroll: true });
          } else if (!view.hasFocus() && !target?.closest(OWN_PRESS)) view.dom.focus({ preventScroll: true });
          return false;
        },
        // Text that comes without a key (an emoji, dictated words) goes where
        // typed text does with a block selected, not in the block's place. And
        // text over or right beside a picture or a value among words is the
        // editor's own to put in: a browser puts it on the wrong side of a line
        // break there, or takes the break along. Not what is written again, such
        // as a letter that gets an accent.
        beforeinput: (view, event) => {
          if (event.target === view.dom && view.editable && event.cancelable) {
            if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
              event.preventDefault();
              this.history({ direction: event.inputType === "historyUndo" ? "undo" : "redo" });
              return true;
            }
            if (this.asked?.history && event.inputType === "insertText" && event.data) {
              event.preventDefault();
              const text = event.data;
              this.keep((typed) => typed + text);
              return true;
            }
          }
          // What was pulled from the text and dropped on the page around it, where no
          // line shows a place: Firefox puts it in the text itself, an object as the
          // words it shows or as its source. It stays where it was, and selected.
          if (view.dragging && (event.inputType === "deleteByDrag" || event.inputType === "insertFromDrop")) {
            event.preventDefault();
            view.focus();
            return true;
          }
          const { selection } = view.state;
          const near = selection instanceof TextSelection && isNearObject(selection) && (!selection.empty || event.getTargetRanges().every((range) => range.collapsed));
          if (!(near || selection instanceof NodeSelection) || !event.cancelable || event.isComposing || !event.inputType.startsWith("insert")) return false;
          const text = event.data ?? event.dataTransfer?.getData("text/plain");
          if (!text || !(near || this.afterSelected())) return false;
          event.preventDefault();
          if (near) this.putIn(text);
          else view.dispatch(view.state.tr.insertText(text).scrollIntoView());
          return true;
        },
        // ProseMirror lets an object or a divider be pulled once a click selected it. A
        // press that moves is no click: the browser would select words in the object, or
        // all the way to the pointer. So any press on the object itself may pull it. Code
        // of the note's own can have something to pull in it, such as a knob: that one
        // still needs the click.
        mousedown: (view, event) => {
          const object = event.target instanceof Element ? objectAt(view, event.target)?.object : null;
          const id = object?.dataset.fluidObject;
          if (object && view.editable && event.button === 0 && !event.shiftKey && !(id && runsOwnCode(sourceOf(id)))) letPull(object);
          return false;
        },
        // An object that is pulled without a click first is what goes, not what was selected.
        dragstart: (view, event) => {
          const { doc, selection, tr } = view.state;
          const target = event.target instanceof Element ? event.target : null;
          const pulled = objectAt(view, target);
          if (!pulled || (selection.from <= pulled.pos && pulled.pos < selection.to)) return false;
          if (target === pulled.object || pictureOf(target, pulled.object)) view.dispatch(tr.setSelection(NodeSelection.create(doc, pulled.pos)));
          // Something in it that a browser lets be dragged, such as an image in a table: not all of the table.
          else event.preventDefault();
          return event.defaultPrevented;
        },
        // A drag that leaves the frame leaves for an element of the app, and
        // Firefox lets nothing be asked of it: the drop cursor would fail.
        dragleave: (view, event) => {
          if (isOfThisPage(event.relatedTarget)) return false;
          event.stopImmediatePropagation();
          view.dom.dispatchEvent(new DragEvent("dragleave"));
          return true;
        },
        keyup: (_view, event) => {
          if (event.key === "Shift") this.shift = false;
          return false;
        },
        // Firefox composes such text, with no key before it.
        compositionstart: (view) => {
          if (view.state.selection instanceof NodeSelection) this.afterSelected();
          return false;
        },
        blur: () => {
          this.group++;
          this.tabLeaves = 0;
          this.shift = false;
          this.dropBreak();
          return false;
        },
      },
      handlePaste: (view, event, slice) => {
        const clip = clipOf(event.clipboardData, this.shift);
        if (this.asked) {
          const { component, paste, history } = this.asked;
          if (clip && (component || paste || history)) this.later.push({ then: clip, typed: "" });
          else if (clip) this.asked.typed += clip.text.replace(/\r\n?/g, "\n");
          return true;
        }
        if (clip && this.links(clip)) return true;
        if (clip && !goesAsTyped(slice, clip, view.state.selection.$from.marks())) {
          this.paste(clip);
          return true;
        }
        if (slice.size) this.afterSelected();
        return false;
      },
      handleDrop: (_view, event, slice, moved) => this.drop(event, slice, moved),
      handleTextInput: (view, from, to, text) => {
        const underscored = this.underscored;
        this.underscored = null;
        if (this.asked) {
          this.keep((typed) => typed + text);
          return true;
        }
        if (this.afterSelected()) {
          view.dispatch(view.state.tr.insertText(text).scrollIntoView());
          return true;
        }
        // The finite structural Markdown shortcuts work through ordinary PM
        // transactions and the same checked source adapter, not a serializer.
        if (view.composing || from !== to) return false;
        const { returned } = this;
        if (text === " " && returned?.doc === view.state.doc && !returned.over && returned.pos === from) {
          const { tr, doc } = view.state, pos = from + returned.spaces.size;
          view.updateState(view.state.apply(tr.setSelection(TextSelection.create(doc, pos)).scrollIntoView()));
          this.returned = { ...returned, pos, over: true };
          return true;
        }
        // One more space at the start of a line, or one on a line that is not
        // in the note yet: Markdown has none there either.
        if (text === " " && this.takesNoSpace(from)) {
          this.countLeading(view.state.doc, view.state, 1);
          return true;
        }
        const at = view.state.doc.resolve(from);
        if (at.marks().some((mark) => mark.type === fluidSchema.marks.code))
          return false;
        // A letter right after `_private_` says it was a word with underscores
        // in it (`_private_name`), as Markdown reads it: they are back.
        if (underscored?.doc === view.state.doc && underscored.to === from && /^[\p{L}\p{N}]/u.test(text)) {
          const { from: start, mark } = underscored;
          const plain = view.state.tr.removeMark(start, from, fluidSchema.marks[mark.length === 1 ? "em" : "strong"]);
          plain.insertText(mark + text, from).insertText(mark, start);
          const tr = view.state.tr;
          for (const step of changeTo(view.state.doc, plain.doc).steps) tr.step(step);
          this.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 2 * mark.length + text.length)).scrollIntoView());
          return true;
        }
        // A line break or an inline island counts one character, as it takes one position.
        const prefix = at.parent.textBetween(0, at.parentOffset, undefined, "\n");
        const marked = prefix + text;
        for (const [delimiter, name] of [
          ["**", "strong"],
          ["__", "strong"],
          ["~~", "strike"],
          ["`", "code"],
          ["*", "em"],
          ["_", "em"],
        ]) {
          if (
            name !== "code" &&
            (prefix.match(/(?<!\\)`/g)?.length ?? 0) % 2 === 1
          )
            continue;
          if (!marked.endsWith(delimiter)) continue;
          const start = marked.lastIndexOf(
            delimiter,
            marked.length - delimiter.length - 1,
          );
          if (
            start < 0 ||
            (delimiter.length === 1 && marked[start - 1] === delimiter) ||
            !opensFormatting(marked, start, delimiter)
          )
            continue;
          const value = marked.slice(
            start + delimiter.length,
            -delimiter.length,
          );
          if (!value || /^\s|\s$|\n/.test(value) || value.includes(delimiter))
            continue;
          const begin = at.start() + start;
          const tr = view.state.tr.insertText(text, from, to);
          if (marked[start - 1] === "\\") {
            this.dispatch(tr.delete(begin - 1, begin));
            return true;
          }
          tr.delete(
            begin + delimiter.length + value.length,
            begin + 2 * delimiter.length + value.length,
          );
          tr.delete(begin, begin + delimiter.length);
          tr.addMark(
            begin,
            begin + value.length,
            fluidSchema.marks[name].create(),
          );
          if (name === "strong" || name === "em")
            tr.setMeta("fluidSyntax", { delimiter });
          tr.removeStoredMark(fluidSchema.marks[name]);
          this.dispatch(tr);
          if (delimiter[0] === "_" && view.state.doc === tr.doc)
            this.underscored = { doc: tr.doc, from: begin, to: begin + value.length, mark: delimiter };
          return true;
        }
        // `[ ]` or `[x]` typed at the start of a list item gives it a task
        // box: "]" in an empty item, or a space before the item's text. So
        // does `[]` and a space.
        const item = at.depth > 1 ? at.node(-1) : null;
        const box = /^\[([ xX]?)(\]?)$/.exec(prefix);
        if (
          box &&
          item?.type === nodes.list_item &&
          item.attrs.checked === null &&
          at.index(-1) === 0 &&
          at.parent.type === nodes.paragraph
        ) {
          const rest = at.parent.textBetween(at.parentOffset, at.parent.content.size);
          const closed = !box[2] && text === "]" && !!box[1] && !rest;
          const spaced = !!box[2] && text === " " && (!box[1] || !!rest.trim());
          if (closed || spaced) {
            const tr = view.state.tr.delete(from - prefix.length, from);
            tr.setNodeMarkup(at.before(-1), undefined, { ...item.attrs, checked: /x/i.test(box[1]) });
            this.dispatch(tr);
            return true;
          }
        }
        if (text !== " ") return false;
        // "##" in front of a heading's words sets its level.
        if (at.parent.type === nodes.heading && /^#{1,6}$/.test(prefix)) {
          const next = view.state.tr.delete(from - prefix.length, from);
          next.setNodeMarkup(at.before(), undefined, { ...at.parent.attrs, level: prefix.length });
          const tr = view.state.tr;
          for (const step of changeTo(view.state.doc, next.doc).steps) tr.step(step);
          this.dispatch(tr.setSelection(TextSelection.create(tr.doc, at.start())));
          return true;
        }
        if (at.parent.type !== nodes.paragraph) return false;
        // The space after "[ ]" is the box's own: "]" made it already.
        if (item?.type === nodes.list_item && item.attrs.checked !== null && at.index(-1) === 0 && !at.parent.content.size) return true;
        let command: Command | null = null;
        if (/^#{1,6}$/.test(prefix))
          command = headingFrom(prefix.length);
        else if (/^[-*+]$/.test(prefix))
          command = wrapInList(nodes.bullet_list);
        else if (/^\d+[.)]$/.test(prefix))
          command = wrapInList(nodes.ordered_list, {
            order: Number(prefix.slice(0, -1)),
          });
        else if (/^\[[ xX]?\]$/.test(prefix) && item?.type !== nodes.list_item) command = taskFrom(/x/i.test(prefix));
        else if (prefix === ">") command = wrapIn(nodes.blockquote);
        if (!command) return false;
        const interim = view.state.apply(view.state.tr.delete(from - prefix.length, from));
        return command(interim, (next) => {
          // A list made in the item above, right under one of its kind there,
          // goes on in that one. So does a numbered list between two others:
          // Markdown has two ways to write a number, so three lists run together.
          const { $head } = next.selection;
          if ($head.depth > 2 && $head.node(-1).type === nodes.list_item) {
            const list = $head.node(-2).type, $list = next.doc.resolve($head.before(-2));
            const between = list === nodes.ordered_list && next.doc.resolve($head.after(-2)).nodeAfter?.type === list;
            if ($list.nodeBefore?.type === list && ($list.parent.type === nodes.list_item || between)) next.join($list.pos);
          }
          // One step from the mark's line to the block: between the two is an
          // empty paragraph, which Markdown cannot always hold there.
          const tr = view.state.tr;
          for (const step of changeTo(view.state.doc, next.doc).steps) tr.step(step);
          tr.setSelection(TextSelection.near(tr.doc.resolve(next.selection.head)));
          if (/^[-*+]$|\)$/.test(prefix)) tr.setMeta("fluidSyntax", { marker: prefix.slice(-1) });
          this.dispatch(tr);
        });
      },
      dispatchTransaction: (tr) => this.dispatch(tr),
    });
    // In Firefox a frame its page hides (another tab, or Source) has no
    // selection: `getSelection()` is null there. ProseMirror writes its
    // selection to the page on every update while the editor has focus, and
    // would throw on null, which the frame reports as a failed preview. A
    // tab switch can hide the frame with the editor focused, and a newer
    // saved version (an agent's) can then arrive, keep the person's caret
    // and write in. Without a selection the editor counts as unfocused, so
    // an update leaves the page's selection alone until the frame shows.
    const hasFocus = this.view.hasFocus.bind(this.view);
    this.view.hasFocus = () => this.view.dom.ownerDocument.getSelection() !== null && hasFocus();
    window.addEventListener("keydown", this.keepKey, true);
    this.view.dom.addEventListener("mousedown", this.selectLine);
  }

  /**
   * ProseMirror selects a line for three clicks, each within half a second of
   * the last. The browser counts by the system's own setting, and goes on
   * after three. What it selects then ends at the start of the next line, and
   * a key would take that line in. So select this line's text here too.
   */
  private selectLine = (event: MouseEvent) => {
    const { view } = this;
    if (event.button || event.detail < 3 || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest(`[data-fluid-object],${OWN_PRESS}`)) return;
    const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
    const line = at && view.state.doc.resolve(at.pos);
    if (!line?.parent.inlineContent) return;
    event.preventDefault();
    const [from, to] = [view.domAtPos(line.start()), view.domAtPos(line.end())];
    // While the pointer is down ProseMirror takes the page's selection, not the other way round.
    view.dom.ownerDocument.getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  };

  /**
   * While a component or a code block is made the text may not be editable
   * for a moment (the note's code is checked again), and the browser then
   * types nowhere: the keys pressed are kept, as `asked` keeps those the text
   * still takes. Chromium also takes the focus from text that is not editable
   * when it draws, and leaves it on the page once the text is editable again.
   */
  private keepKey = (event: KeyboardEvent) => {
    if (!(this.asked || this.codeTyped !== null || this.kept !== null) || event.isComposing || event.ctrlKey || event.metaKey) return;
    const focused = document.activeElement;
    if (focused === this.view.dom ? this.view.editable : focused && focused !== document.body) return;
    const typed = event.key === "Enter" ? "\n" : event.key.length === 1 ? event.key : "";
    if (!typed && event.key !== "Backspace") return;
    event.preventDefault();
    this.keep((text) => (typed ? text + typed : text.slice(0, -1)));
  };

  /** Change what is kept of what was typed: after the last paste or undo that waits, if one does. */
  private keep(change: (typed: string) => string) {
    const last = this.later.at(-1) ?? this.asked;
    if (last) last.typed = change(last.typed);
    else if (this.codeTyped !== null) this.codeTyped = change(this.codeTyped);
    else this.kept = change(this.kept ?? "");
  }

  /**
   * Type what was kept, each key as it would have been: on the line after the
   * component, after what was pasted, where undo left the caret, or after the
   * typed text the parent left as it was. Then comes the paste or the undo
   * that waited.
   */
  private typeKept() {
    if (!this.view.editable) return;
    const keys = this.kept;
    this.kept = null;
    if (keys !== null) this.type(keys);
    const next = this.asked ? undefined : this.later.shift();
    if (!next) return;
    if ("direction" in next.then) this.history(next.then);
    else if (!this.links(next.then)) return this.paste(next.then, next.typed);
    if (this.asked) this.asked.typed = next.typed;
    else {
      this.kept = next.typed;
      this.typeKept();
    }
  }

  private type(keys: string) {
    const { view } = this;
    if (document.hasFocus() && document.activeElement === document.body) view.focus();
    // What was pasted could not be put in: what was typed after it goes after the text it was for.
    if (keys && !view.state.selection.empty && !(view.state.selection instanceof NodeSelection))
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.selection.$to, -1)));
    for (const key of keys) {
      if (key === "\n") {
        view.someProp("handleKeyDown", (handle) => handle(view, new KeyboardEvent("keydown", { key: "Enter", keyCode: 13 })));
        continue;
      }
      this.putIn(key);
    }
  }

  /** Text as if it was typed, put in by the editor and not the browser. */
  private putIn(text: string) {
    const { view } = this, { from, to } = view.state.selection;
    const plain = () => view.state.tr.insertText(text).scrollIntoView();
    if (!view.someProp("handleTextInput", (handle) => handle(view, from, to, text, plain))) view.dispatch(plain());
  }

  private post(message: object) {
    this.send({ session: this.session, revision: this.revision, ...message });
  }

  /** A selected drawing, table or component goes, and the caret is on an empty line in its place. Undo brings it back. */
  private removeSelected: Command = (state, dispatch) =>
    removeIsland(state, dispatch && ((tr) => {
      dispatch(tr);
      const at = tr.getMeta("removesIsland") as number;
      if (at >= 0 && this.view.state.doc === tr.doc) this.openLine(at);
    }));

  /**
   * A drawing or an image is pulled by its picture, selected or not. The picture
   * is a button that shows it whole, so its presses are not the editor's: the
   * browser makes the drag, when the object says at the press that it can be
   * dragged. A click during which the mouse slipped is a short drag to the
   * browser, and still a click, on whatever in the object it was.
   */
  private pullByPicture(dom: HTMLElement) {
    let press: { on: Element; x: number; y: number; at: number } | null = null;
    dom.addEventListener("mousedown", ({ target, button, clientX: x, clientY: y, timeStamp: at }) => {
      press = this.view.editable && button === 0 && target instanceof Element ? { on: target, x, y, at } : null;
      if (press && pictureOf(press.on, dom)) letPull(dom);
    }, true);
    dom.addEventListener("dragend", ({ clientX, clientY, timeStamp }) => {
      endPull(dom);
      if (press && timeStamp - press.at < 400 && Math.hypot(clientX - press.x, clientY - press.y) < 8)
        press.on.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: press.x, clientY: press.y }));
      press = null;
    });
  }

  private objectView(node: PMNode, inline: boolean): NodeView {
    let id: string = node.attrs.id;
    const dom = document.createElement(inline ? "span" : "div");
    dom.contentEditable = "false";
    dom.dataset.fluidObject = id;
    this.pullByPicture(dom);
    this.islands.set(id, dom);
    queueMicrotask(this.notifyIslands);
    return {
      dom,
      update: (next) => {
        const newId: string = next.attrs.id;
        if (next.type !== node.type || (newId !== id && this.renamed?.get(id) !== newId)) return false;
        if (newId === id) return true;
        // The same object, typed in: what shows it stays (islandKeys.ts).
        if (this.islands.get(id) === dom) this.islands.delete(id);
        id = newId;
        dom.dataset.fluidObject = id;
        this.islands.set(id, dom);
        return true;
      },
      stopEvent: (event) => {
        // A drag of selected words starts at their text node.
        const target = event.target instanceof Text ? event.target.parentElement : event.target;
        if (event.type === "dragstart") return ownDrag(target instanceof Element ? target : null, dom);
        // What is dragged from the note's text goes beside the object, where the
        // line under the pointer shows, wherever on the object it is dropped.
        if (event instanceof DragEvent && this.view.dragging) return false;
        return target instanceof Element &&
          (!!target.closest(
            // Code is displayed inside an opaque object, not ProseMirror text.
            // Keep its native mouse/keyboard selection out of atom selection.
            "button,input,select,textarea,[data-authoring-from],.document-code pre",
          ) ||
            // A click beside a component's text or in a table's cell is for that text.
            (event instanceof MouseEvent && !(event instanceof DragEvent) && event.button === 0 && textBeside(target, event.clientX, event.clientY) !== null));
      },
      // A caret pressed into an object is the object's own. One a key put there (in
      // Firefox, Home on a line that starts with an object) would type nothing:
      // ProseMirror takes it, and puts it beside the object.
      ignoreMutation: (mutation) => !(mutation.type === "selection" && this.keyed && document.getSelection()?.isCollapsed),
      destroy: () => {
        if (this.islands.get(id) === dom) this.islands.delete(id);
        queueMicrotask(this.notifyIslands);
      },
    };
  }

  private dispatch(tr: Transaction) {
    if (tr.docChanged || tr.selectionSet) this.stepping = false;
    if (!tr.docChanged) {
      if (tr.selectionSet) {
        this.group++;
        this.returned = this.leading = null;
      }
      this.view.updateState(this.view.state.apply(tr));
      // A caret moved away from a held break takes the break out.
      const held = this.heldBreak();
      const { selection } = this.view.state;
      if (held && tr.selectionSet && !(selection.empty && selection.head === afterBreak(held.step)))
        this.dropBreak();
      if (tr.selectionSet) this.leaveLine();
      return;
    }
    if (this.asked) {
      // Any other edit (an input method's) would be of a document that goes.
      this.view.updateState(this.view.state);
      return;
    }
    formatCode(tr);
    if (tr.getMeta("uiEvent") === "cut" && this.removeSelected(this.view.state, (removes) => this.dispatch(removes))) return;
    if (tr.getMeta("removesIsland") === undefined && !keepsObjects(tr, this.view.state)) {
      // DOMObserver may already have seen a native browser mutation. Re-read
      // the unchanged state to restore the rejected DOM, including islands.
      this.view.updateState(this.view.state);
      this.post({
        kind: "edit-rejected",
        message: SELECTION_REFUSED,
      });
      return;
    }
    if (this.queue.length >= 200) {
      this.view.updateState(this.view.state);
      this.post({
        kind: "edit-rejected",
        message:
          "Source is still accepting edits. Please wait before typing more.",
      });
      return;
    }
    const spaces = loneSpaces(tr.before, tr.doc);
    /** How many of them were typed just now, over the line's text. */
    const typed = spaces && tr.selection.empty && tr.selection.head <= spaces.to ? Math.max(0, tr.selection.head - spaces.from) : 0;
    if (spaces) tr.delete(spaces.from, spaces.to);
    const lists = listsJoined(tr.before, tr.doc);
    if (lists) tr = this.remade(tr, lists.doc, tr.selection.map(lists.doc, lists.mapping));
    tr = this.spaced(tr);
    this.countLeading(tr.before, tr, typed);
    if (!tr.docChanged) {
      // Only the caret goes: back over a space that was there (`spaced`).
      this.view.updateState(this.view.state.apply(tr));
      return;
    }
    let before = selectionOf(this.view.state);
    let steps: readonly Step[] = tr.steps;
    let line = this.heldLine();
    if (line && !this.touchesLine(line, tr)) {
      // An edit elsewhere (a task box ticked) is made without the line.
      const redone = this.without(line, tr);
      if (!redone) return;
      tr = redone;
      steps = tr.steps;
      before = selectionOf(this.view.state);
      line = null;
    }
    // What the parent has, or will once it has checked the edits waiting.
    const base = line?.base ?? this.view.state.doc;
    if (line && tr.doc.eq(base)) {
      // Backspace or Delete took the line out: the note never had it.
      this.view.updateState(this.view.state.apply(tr));
      this.line = null;
      return;
    }
    if (line && this.isBlankAt(tr.doc, tr.mapping.map(line.pos))) {
      // Markdown cannot write spaces or a line break alone on a line.
      this.view.updateState(this.view.state);
      return;
    }
    // An empty paragraph Markdown cannot write, where the edit leaves the
    // caret: the editor holds it, and the parent gets the rest of the edit.
    let rest: PMNode | null = null;
    if (!tr.doc.eq(base) && (awaitsText(tr) || (line?.clicked && addsOnlyEmptyLines(base, tr.doc)))) {
      // An empty bullet left for the line under its list is no part of the
      // line: it goes from the note at once, whatever becomes of the line.
      if (textOf(base) === textOf(tr.doc) && bullets(withoutLine(tr)) >= bullets(base)) {
        this.view.updateState(this.view.state.apply(tr));
        this.holdLine(base, line?.before ?? before, line?.clicked ?? false);
        return;
      }
      rest = withoutLine(tr);
    }
    // A sent line break the edit leaves at the end of its paragraph: the
    // parent gets the edit without it, and the editor holds it while the
    // caret is just after it (`holds`).
    let left: ReturnType<typeof leftBreak> = null;
    let holds = false;
    const held = this.heldBreak();
    if (line || rest) {
      // The line, with what was typed or pasted in it, or as Enter took it out of its quote.
      this.dropBreak();
      this.line = null;
      steps = changeTo(base, rest ?? tr.doc).steps;
      before = line?.before ?? before;
    } else if (held) {
      const next = afterHeldBreak(held.step, tr.steps);
      if (next === "spaces") {
        // Markdown cannot write spaces at the start of a line.
        this.view.updateState(this.view.state);
        return;
      }
      if (next && trailingBreak([next], tr.doc, held.base)) {
        this.view.updateState(this.view.state.apply(tr));
        // Another break typed after it: the note has neither.
        this.held = { ...held, step: next, doc: this.view.state.doc, sent: false };
        return;
      }
      // Where the held break is once the edit is made.
      const $break = tr.doc.resolve(tr.mapping.map(afterBreak(held.step), -1));
      if (next) {
        // The break and the text typed after it, as one step.
        this.held = null;
        steps = [next];
        before = held.before;
      } else if ($break.nodeBefore && endingBreak($break.parent.cut(0, $break.parentOffset)) && $break.parentOffset < $break.parent.content.size) {
        // Text the edit brought after the break (Delete joins the next
        // line's): the break can be written with it, as one step.
        this.held = null;
        steps = changeTo(held.base, tr.doc).steps;
        before = held.before;
      } else {
        // Any other edit takes the break out first, and is made without it.
        const redone = this.without(held, tr);
        if (!redone) return;
        tr = redone;
        steps = tr.steps;
        before = selectionOf(this.view.state);
      }
    } else {
      const step = trailingBreak(tr.steps, tr.doc, tr.before);
      if (step) {
        this.view.updateState(this.view.state.apply(tr));
        this.held = { step, base: tr.before, doc: this.view.state.doc, before, sent: false };
        return;
      }
      left = leftBreak(tr.before, tr.doc);
      holds = left !== null && tr.selection.empty && tr.selection.head === afterBreak(left.hold);
      if (left && !left.steps.length) {
        this.view.updateState(this.view.state.apply(tr));
        if (holds) this.held = { step: left.hold, base: left.base, doc: this.view.state.doc, before: atBreak(left.hold), sent: false };
        else this.showBase(left);
        return;
      }
      if (left) steps = left.steps;
    }
    // The note this edit is made on: what is only on screen is not in it.
    const made = line?.base ?? (held && steps !== tr.steps ? held.base : this.view.state.doc);
    const now = performance.now();
    const pasted = tr.getMeta("uiEvent") === "paste";
    if (now - this.lastInput > 750 || pasted) this.group++;
    this.lastInput = now;
    // Replacing a multi-paragraph selection starts a typing burst; its first
    // character must share the subsequent characters' one Monaco undo group.
    // Empty split/join and formatting commands remain explicit boundaries.
    const json = steps.map((step) => step.toJSON());
    // A space typed over a line's only word is typing, though it leaves with the line.
    const structural = !typed && isStructuralHistoryBoundary(
      shapeOf(this.view.state.doc),
      shapeOf(tr.doc),
      json,
      () => textOf(this.view.state.doc) !== textOf(tr.doc),
    );
    if (structural) this.group++;
    this.view.updateState(this.view.state.apply(tr));
    if (left && !holds) this.showBase(left);
    // What the parent will have once this edit is written.
    const doc = rest ?? (left ? left.base : this.view.state.doc);
    const beside = rest && EditorSelection.near(rest.resolve(Math.min(tr.selection.$from.before(), rest.content.size)), -1);
    const after = beside ? { anchor: beside.anchor, head: beside.head } : left && holds ? atBreak(left.hold) : selectionOf(this.view.state);
    if (rest) this.holdLine(rest, after, false, true);
    if (left && holds) this.held = { step: left.hold, base: left.base, doc: this.view.state.doc, before: after, sent: true };
    const group = `${this.groupEpoch}:${this.group}`;
    const syntax: FluidSyntaxHint | undefined = tr.getMeta("fluidSyntax");
    // Typing while an earlier edit is being checked waits as one edit, so
    // the parent checks a burst once, not once a key. An edit already sent
    // is never changed: only the last one waiting is.
    const last = this.queue.at(-1);
    const merged =
      last && last.group === group && !structural && !last.syntax && !syntax
        ? typedTogether(last.steps.map((step) => Step.fromJSON(fluidSchema, step)), steps)
        : null;
    if (last && merged) {
      last.steps = [merged.toJSON()];
      last.after = after;
      last.doc = doc;
    } else this.queue.push({ steps: json, before, after, group, syntax, doc });
    if (!this.inFlight && !last) {
      this.base = made;
      this.post({ kind: "fluid-pending", pending: true });
    }
    if (structural || pasted) this.group++;
    this.flush();
  }

  /** The line held back, while the document on screen still shows it. */
  private heldLine(): HeldLine | null {
    if (this.line && this.line.doc !== this.view.state.doc) this.line = null;
    return this.line;
  }

  /** The document on screen is `base` and an empty line at the caret: it waits for text. */
  private holdLine(base: PMNode, before: Selection, clicked: boolean, sent = false) {
    const { doc, selection } = this.view.state;
    const pos = selection.$from.before();
    // A diff may describe an empty paragraph as a split inside the next
    // paragraph. Keep the actual insertion boundary when it fits exactly.
    const inserted = new ReplaceStep(pos, pos, new Slice(Fragment.from(selection.$from.parent), 0, 0));
    const step = pos <= base.content.size && inserted.apply(base).doc?.eq(doc) ? inserted : changeTo(base, doc).steps[0];
    this.line = { step: step as ReplaceStep, base, doc, pos, before, clicked, sent };
  }

  /**
   * Open an empty line at `at`, a place between two blocks of the document
   * on screen, with the caret in it and the keyboard. The note does not
   * change until text is typed there (`HeldLine`), and leaving the line takes
   * it away. An empty line that is there already is used instead. False where
   * the document cannot be edited.
   */
  openLine(at: number): boolean {
    if (!this.view.editable || this.asked) return false;
    this.dropBreak();
    const { state } = this.view;
    const { nodeBefore, nodeAfter } = state.doc.resolve(at);
    const empty = (node: PMNode | null) => node?.type === fluidSchema.nodes.paragraph && !node.content.size;
    if (empty(nodeBefore) || empty(nodeAfter)) {
      this.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, empty(nodeBefore) ? at - 1 : at + 1)).scrollIntoView());
      this.view.focus();
      return true;
    }
    const line = this.heldLine();
    const base = line?.base ?? state.doc;
    const tr = state.tr;
    if (line) tr.step(line.step.invert(base));
    const place = tr.mapping.map(at);
    const near = EditorSelection.near(base.resolve(place), -1);
    tr.insert(place, fluidSchema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, place + 1)).scrollIntoView();
    this.group++;
    this.view.updateState(state.apply(tr));
    this.holdLine(base, { anchor: near.anchor, head: near.head }, true);
    this.view.focus();
    return true;
  }

  // Editing one of two identical objects moves its old ID to the
  // untouched copy. Acknowledgements identify which object changed.
  private renamedPosition(node: PMNode | null, doc: PMNode): number | undefined {
    if (!this.renamed || node?.type !== fluidSchema.nodes.object) return;
    const id = this.renamed.get(node.attrs.id);
    return id === undefined ? undefined : objects(doc).find(object => object.id === id)?.pos;
  }

  /**
   * A line open when a newer version of the note came: open under the same
   * block in it (over it, for a line at the very top), whatever changed around
   * that block. Where the note no longer has a place like it, on a line
   * between two blocks: what is typed next never joins other text.
   */
  private reopen({ base, step, clicked, sent, pos }: HeldLine) {
    const { doc } = this.view.state;
    const $line = base.resolve(step.from);
    const { depth, parent } = $line;
    const above = $line.nodeBefore !== null;
    // A place in that block, or beside one without text.
    const firstAtom = !above && $line.nodeAfter?.isAtom;
    const anchor = firstAtom ? step.from : step.from + (above ? -1 : 1);
    const object = this.renamedPosition(above ? $line.nodeBefore : $line.nodeAfter, doc);
    const $near = doc.resolve(object ?? mapReadingAnchor(readingAnchor(base, anchor), doc));
    const beside = (level: number) =>
      $near.depth > level ? (above ? $near.after(level + 1) : $near.before(level + 1))
      : firstAtom ? $near.pos
      : above ? $near.pos + ($near.nodeAfter?.nodeSize ?? 0) : $near.pos - ($near.nodeBefore?.nodeSize ?? 0);
    const open = (at: number, slice: Slice, line: number): boolean => {
      const { state } = this.view;
      const kept = new ReplaceStep(at, at, slice);
      if (!kept.apply(doc).doc) return false;
      const tr = state.tr.step(kept);
      const near = EditorSelection.near(doc.resolve(at), -1);
      this.view.updateState(state.apply(tr.setSelection(TextSelection.create(tr.doc, line + 1))));
      this.holdLine(doc, { anchor: near.anchor, head: near.head }, clicked, sent);
      return true;
    };
    if (step.from === step.to && !step.slice.openStart && !step.slice.openEnd && $near.depth >= depth) {
      const at = beside(depth);
      const $at = doc.resolve(at);
      const empty = (node: PMNode | null) => node?.type === fluidSchema.nodes.paragraph && !node.content.size;
      // The newer version has an empty line there: that one is the line.
      if (clicked && !depth && (empty($at.nodeBefore) || empty($at.nodeAfter))) {
        const { state } = this.view;
        this.view.updateState(state.apply(state.tr.setSelection(TextSelection.create(doc, empty($at.nodeBefore) ? at - 1 : at + 1))));
        return;
      }
      if ($at.parent.type === parent.type && open(at, step.slice, at + pos - step.from)) return;
    }
    const at = beside(0);
    open(at, new Slice(Fragment.from(fluidSchema.nodes.paragraph.create()), 0, 0), at);
  }

  /** What the document just taken has no more of the words the caret was in: said once. */
  takeLost(): LostWords | null {
    const { lost } = this;
    this.lost = null;
    return lost;
  }

  /** What `element`'s field is in, before a newer document takes this one's place. */
  fieldPlace(element: Element | null): Pick<LostWords, "doc" | "at"> | null {
    const holder = element?.closest("[data-fluid-object]");
    if (!holder || !this.view.dom.contains(holder)) return null;
    const { doc } = this.view.state;
    const found = objects(doc).find(({ id }) => id === (holder as HTMLElement).dataset.fluidObject);
    return found ? { doc, at: doc.resolve(found.pos).depth ? doc.resolve(found.pos).after(1) : found.pos + doc.nodeAt(found.pos)!.nodeSize } : null;
  }

  /**
   * Typing goes on where someone else's change of the note took its place:
   * in the paragraph that says what the field did (its component was taken
   * away around it), with `typed` in place of `text` there, or else on a
   * line of its own where it was. Whether `typed` went along.
   */
  typeOn({ text, start, doc, at }: LostWords, typed = text): boolean {
    const { state } = this.view;
    const place = betweenBlocks(doc, state.doc, at);
    const paragraph = this.view.editable && !this.asked ? paragraphOf(text, doc, state.doc, place) : null;
    if (paragraph === null) {
      this.openLine(place);
      return false;
    }
    let head = 0, tail = 0;
    while (head < text.length && text[head] === typed[head]) head++;
    while (tail < text.length - head && tail < typed.length - head && text.at(-1 - tail) === typed.at(-1 - tail)) tail++;
    const tr = state.tr;
    if (typed !== text) tr.insertText(typed.slice(head, typed.length - tail), paragraph + head, paragraph + text.length - tail);
    this.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, paragraph + Math.min(start, typed.length))));
    this.view.focus();
    return true;
  }

  /** Take a line the note does not have out of the document on screen. */
  closeLine() {
    const line = this.heldLine();
    if (!line) return;
    this.line = null;
    const { state } = this.view;
    this.view.updateState(state.apply(state.tr.step(line.step.invert(line.base))));
  }

  /** A line the caret left is taken out: once the pointer is up, or what is under it would move. */
  private leaveLine() {
    const line = this.heldLine();
    const { selection } = this.view.state;
    if (line && !this.pressed && !(selection.empty && selection.$from.depth && selection.$from.before() === line.pos)) this.closeLine();
  }

  /** The pointer is down, or was a moment ago: the browser's caret can be where it was, before ProseMirror hears of it. */
  private get clicked() {
    return this.pressed || performance.now() - this.released < 500;
  }

  /** That was in the text: the person put the caret there. A press on an object puts it nowhere, and one at the start of the note then is Chromium's own. */
  private get placed() {
    return this.clicked && this.pressedText;
  }

  private press() {
    if (this.pressed) return;
    this.pressed = true;
    const page = this.view.dom.ownerDocument;
    const up = () => {
      page.removeEventListener("pointerup", up, true);
      page.removeEventListener("pointercancel", up, true);
      this.released = performance.now();
      // After the click, which may use the line.
      window.setTimeout(() => {
        this.pressed = false;
        this.leaveLine();
      });
    };
    page.addEventListener("pointerup", up, true);
    page.addEventListener("pointercancel", up, true);
  }

  /** Whether a paragraph in `doc` holds only spaces and line breaks. */
  private isBlankAt(doc: PMNode, pos: number): boolean {
    const node = doc.nodeAt(pos);
    return node?.type === fluidSchema.nodes.paragraph && node.content.size > 0 && !/[^ \t\n]/.test(textOf(node));
  }

  private touchesLine(line: HeldLine, tr: Transaction): boolean {
    const end = line.pos + line.doc.nodeAt(line.pos)!.nodeSize;
    return tr.steps.some((step, index) => {
      let touches = false;
      const back = tr.mapping.slice(0, index).invert();
      step.getMap().forEach((from, to) => {
        touches ||= back.map(to) >= line.pos && back.map(from) <= end;
      });
      return touches;
    });
  }

  /**
   * Put the caret where text typed with a block selected goes: on a new line
   * after it (a drawing, a table, a divider), never in its place, and with a
   * picture selected among words, after the picture. False with no block selected.
   */
  private afterSelected(): boolean {
    const { selection, tr } = this.view.state;
    if (!(selection instanceof NodeSelection)) return false;
    const { node, $from, to } = selection;
    if (node.isBlock) return this.openLine(to);
    if ($from.parent.childCount === 1) return this.openLine($from.after());
    this.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, to)));
    return true;
  }

  /** `position` on screen as a position in the note the parent has, which an open line is not in. */
  inNote(position: number): number {
    const line = this.heldLine();
    return line ? line.step.getMap().invert().map(position, -1) : position;
  }

  /** A position in the note as one on screen: after an open line there with `assoc` 1, before it with -1. */
  onScreen(position: number, assoc: -1 | 1 = 1): number {
    return this.heldLine()?.step.getMap().map(position, assoc) ?? position;
  }

  /** The top-level block at `position` on screen, as a position in the note: for an open line the block above it, -1 when that is none. */
  blockInNote(position: number): number {
    const line = this.heldLine();
    if (!line) return position;
    const $at = line.base.resolve(this.inNote(position));
    if ($at.depth) return $at.before(1);
    if (position !== line.pos) return $at.pos;
    return $at.nodeBefore ? $at.pos - $at.nodeBefore.nodeSize : -1;
  }

  /** Whether a space typed at `pos` would start a line: one where one went already (`Leading`), or a line or a line break only shown, with nothing after it. */
  private takesNoSpace(pos: number): boolean {
    const held = this.heldBreak();
    return (this.leading?.doc === this.view.state.doc && this.leading.pos === pos) || this.heldLine()?.pos === pos - 1 || (held !== null && afterBreak(held.step) === pos);
  }

  /** `count` more spaces were typed that Markdown has not at the start of the line, by an edit that made `doc` of `before`, or by none. Those from before still count while it is the same line. */
  private countLeading(before: PMNode, { doc, selection }: Pick<Transaction, "doc" | "selection">, count: number) {
    const { leading } = this, pos = selection.empty ? lineBefore(doc, selection.head).start : -1;
    const all = count + (leading?.doc === before && leading.pos === pos ? leading.count : 0);
    this.leading = pos >= 0 && all > 0 ? { doc, pos, count: all } : null;
  }

  /**
   * `tr`, with the spaces Markdown dropped at the start of a line (`Dropped`)
   * back when it puts something before them there: a word, or by Backspace the
   * line above. The caret stays before them. A space typed next is theirs, and
   * a word typed after that has them after it again. Backspace over that space
   * only takes the caret back.
   */
  private spaced(tr: Transaction): Transaction {
    const { returned } = this, dropped = returned?.over ? returned : this.dropped;
    this.dropped = this.returned = null;
    const caret = tr.selection.empty ? tr.selection.head : null;
    const grown = tr.doc.content.size > tr.before.content.size ? caret : null;
    if (returned?.doc === tr.before && !returned.over && tr.mapping.map(returned.pos) === grown) this.returned = { ...returned, doc: tr.doc, pos: grown };
    if (dropped?.doc !== tr.before || this.view.composing) return tr;
    const at = tr.mapping.map(dropped.pos), $at = tr.doc.resolve(at);
    // Between two words.
    const after = $at.parentOffset < $at.parent.content.size ? textBefore(tr.doc, at + 1) : "";
    if (!/\S/.test(after)) return tr;
    if (!/\S/.test(textBefore(tr.doc, at))) {
      // Not yet: the caret is still before them, as after Enter or one more space.
      if (at === caret) this.dropped = { ...dropped, doc: tr.doc, pos: at };
      return tr;
    }
    const { doc } = new Transform(tr.doc).insert(at, dropped.spaces);
    const { anchor, head } = tr.selection, place = (position: number) => (position > at ? position + dropped.spaces.size : position);
    const next = this.remade(tr, doc, TextSelection.create(doc, place(anchor), place(head)));
    if (grown === at || !next.docChanged) this.returned = { doc: next.doc, pos: at, spaces: dropped.spaces, over: false };
    return next;
  }

  /** `tr` as one step to `doc` instead, with `selection` in it, and with all else `tr` says. */
  private remade(tr: Transaction, doc: PMNode, selection: Transaction["selection"]): Transaction {
    const next = asOneStep(this.view.state, doc, selection).setStoredMarks(tr.storedMarks);
    for (const key of ["uiEvent", "fluidSyntax"]) if (tr.getMeta(key) !== undefined) next.setMeta(key, tr.getMeta(key));
    return tr.scrolledIntoView ? next.scrollIntoView() : next;
  }

  /** The held line break, while the document on screen still shows it. */
  private heldBreak(): HeldBreak | null {
    if (this.held && this.held.doc !== this.view.state.doc) this.held = null;
    return this.held;
  }

  /** Take the held line break out of the document on screen, and the spaces it replaced back. */
  private dropBreak() {
    const held = this.heldBreak();
    if (!held) return;
    this.held = null;
    const { state } = this.view;
    this.view.updateState(state.apply(state.tr.step(held.step.invert(held.base))));
  }

  /** A held line break, at the end of the paragraph the caret is in now; gone when the caret is no longer at one. */
  private holdBreakAgain(held: HeldBreak) {
    const { state } = this.view;
    const { $from, empty } = state.selection;
    if (!empty || !$from.parent.isTextblock || $from.parentOffset !== $from.parent.content.size) return;
    const step = new ReplaceStep($from.pos, $from.pos, held.step.slice);
    const shown = step.apply(state.doc).doc;
    if (!shown || !trailingBreak([step], shown, state.doc)) return;
    this.view.updateState(state.apply(state.tr.step(step)));
    this.held = { ...held, step, base: state.doc, doc: this.view.state.doc, before: selectionOf(state) };
  }

  /**
   * Take out of the document on screen the line break an edit left at the
   * end of its paragraph (`leftBreak`) with the caret away from it, where no
   * text typed can follow it: the screen shows what the note will have.
   */
  private showBase(left: NonNullable<ReturnType<typeof leftBreak>>) {
    const { state } = this.view;
    this.view.updateState(state.apply(state.tr.step(left.hold.invert(left.base))));
  }

  /** `tr`, made on the document showing the held break or line, made again without it; null when it cannot be. */
  private without(held: HeldBreak | HeldLine, tr: Transaction): Transaction | null {
    this.dropBreak();
    this.closeLine();
    const { state } = this.view;
    const redone = rebaseSteps(tr.steps, held.doc, state.doc);
    if (!redone) {
      this.view.updateState(state);
      return null;
    }
    const next = state.tr;
    for (const step of redone.steps) next.step(step);
    next.setSelection(tr.selection.map(next.doc, redone.mapping(redone.steps.length)));
    for (const key of ["uiEvent", "fluidSyntax"])
      if (tr.getMeta(key) !== undefined) next.setMeta(key, tr.getMeta(key));
    return next;
  }

  private history(step: HistoryStep) {
    this.stepping = true;
    const { asked } = this;
    if (asked) {
      // A key held down asks faster than a long note can show each one.
      if (!asked.history || asked.typed || this.later.length) this.later.push({ then: step, typed: "" });
      else if (asked.sent) this.askHistory(step);
      else asked.history.push(step);
      return;
    }
    // Undo takes a held line break out. One typed with Shift+Enter is all it
    // takes back, as the parent never had it; one the edit just sent left on
    // screen goes with that edit, which the note's history takes back.
    // So does a line that edit emptied. One a click opened is no edit: undo
    // takes back the one before it.
    const held = this.heldBreak();
    const line = this.heldLine();
    if (held) this.dropBreak();
    if (line) this.closeLine();
    if (step.direction === "undo" && (held ? !held.sent : line && !line.clicked && !line.sent)) return;
    this.group++;
    this.asked = { pos: 0, sent: false, typed: "", history: [step] };
    this.flush();
  }

  /** `taken` reads where the field is from the page, so it waits until a version just taken is drawn, at the end of this task. */
  private askHistory = ({ direction, taken }: HistoryStep) => {
    const step = ++this.historySteps;
    queueMicrotask(() => this.post({ kind: "fluid-history", epoch: this.epoch, direction, step, taken: taken?.() ?? undefined }));
  };

  /** Undo in the note's history, as Ctrl+Z in the prose does. `taken`: what was typed in the field it was asked from, and taken back there. */
  undo(taken?: () => TakenText | null) {
    this.history({ direction: "undo", taken });
  }

  redo() {
    this.history({ direction: "redo" });
  }

  /**
   * Take the keyboard out of the text of the object shown in `element` (a code
   * block): with the object selected, or `below` it, on a new line or, by the
   * Down arrow (`next`), in the text there is.
   */
  leaveObject(element: Element, where: "object" | "below" | "next") {
    const { view } = this;
    const id = element.closest<HTMLElement>("[data-fluid-object]")?.dataset.fluidObject;
    const { doc, tr } = view.state;
    let pos: number | null = null;
    doc.descendants((node, at) => {
      if (id !== undefined && node.type === fluidSchema.nodes.object && node.attrs.id === id) pos = at;
      return pos === null;
    });
    if (pos === null) return;
    const after = doc.resolve(pos + 1);
    if (where === "object") view.dispatch(tr.setSelection(NodeSelection.create(doc, pos)));
    else if (after.nodeAfter && !after.nodeAfter.isAtom && (where === "next" || after.depth)) view.dispatch(tr.setSelection(TextSelection.near(after)).scrollIntoView());
    else this.openLine(after.depth ? after.after(1) : pos + 1);
    view.focus();
  }

  /** An edit is on its way to the page, or one the page was asked for: not undo, which in a live note waits for the texts in the note's objects. */
  get sending(): boolean { return this.inFlight || (!!this.asked?.sent && !this.asked.history); }

  /** What `busy` waited for is over: the edits held back go. */
  resume() {
    if (this.queue.length || this.asked) this.flush();
  }

  /**
   * The parent accepted the edit in flight in the nearest form Markdown can
   * store: `doc`, in place of `sent`, the document the edit made here
   * (src/features/rendered/nearestForm.ts). The editor takes it, with the
   * caret where it was, and redoes on it each edit made since, which the
   * parent has not been sent yet, so none is lost.
   */
  private takeNearest(doc: PMNode, sent: PMNode) {
    // The browser may have moved the caret before reporting selectionchange.
    // Map that position through the Markdown correction, as for the next key.
    if (!this.view.composing) adoptDOMCaret(this.view, this.placed);
    // The edits the parent has do not include a held line break: it goes on
    // the new document again, after the edits it has not been sent yet.
    const held = this.heldBreak();
    const line = this.heldLine();
    this.dropBreak();
    this.closeLine();
    this.base = doc;
    const { state } = this.view;
    // The separator belongs to the edit even if an arrow moved the caret
    // elsewhere before the reply. Save its position before remapping the queue.
    const last = this.queue.at(-1) ?? this.sent;
    const after = last?.doc === state.doc ? last.after : state.selection;
    const queued = this.queue.flatMap((op) => op.steps.map((json) => Step.fromJSON(fluidSchema, json)));
    const redone = rebaseSteps(queued, sent, doc);
    let next = doc;
    let mapping: Mapping;
    if (redone) {
      let at = 0;
      for (const op of this.queue) {
        const first = at;
        at += op.steps.length;
        op.steps = redone.steps.slice(first, at).map((step) => step.toJSON());
        op.before = mapSelection(op.before, redone.mapping(first));
        op.after = mapSelection(op.after, redone.mapping(at));
        op.doc = redone.docs[at];
      }
      next = redone.docs[at];
      mapping = redone.mapping(at);
    } else {
      // An edit made since has no place there, as a letter typed between two
      // spaces that went: what is on screen goes to the parent as one edit.
      const before = mapSelection(this.queue[0].before, changeTo(sent, doc).mapping);
      this.queue = [{ ...this.queue.at(-1)!, steps: changeTo(doc, state.doc).steps.map((step) => step.toJSON()), before, doc: state.doc }];
      next = state.doc;
      mapping = new Mapping();
    }
    const tr = state.tr.setMeta("nearest", true);
    for (const step of changeTo(state.doc, next).steps) tr.step(step);
    /** The spaces after `position` that the new document has not, or the one before already had not. */
    const dropped = (position: number) =>
      openingSpaces(tr.doc, mapping.map(position)) ? null
      : openingSpaces(state.doc, position) ?? (this.dropped?.doc === state.doc && this.dropped.pos === position ? this.dropped.spaces : null);
    if (this.asked) this.asked.pos = mapping.map(this.asked.pos);
    if (this.asked?.paste) {
      const { clip, from, to, cut, spaced, before } = this.asked.paste;
      this.asked.paste = {
        clip,
        from: mapping.map(from),
        to: mapping.map(to),
        ...(spaced || (from === to && dropped(to)) ? { spaced: true } : {}),
        ...(cut ? { cut: { from: mapping.map(cut.from), to: mapping.map(cut.to) } } : {}),
        before: mapSelection(before, mapping),
      };
    }
    tr.setSelection(state.selection.map(tr.doc, mapping));
    // A space typed first in bold went outside it: what is typed next is still
    // bold. A link is only what the new document says: an address half changed
    // may not be one for a moment.
    if (state.selection.empty) {
      const isLink = (mark: Mark) => mark.type === fluidSchema.marks.link;
      const shownMarks = tr.selection.$from.marks();
      const marks = Mark.setFrom([
        ...(state.storedMarks ?? state.selection.$from.marks()).filter((mark) => !isLink(mark)),
        ...shownMarks.filter(isLink),
      ]);
      if (!Mark.sameSet(marks, shownMarks)) tr.setStoredMarks(marks);
    }
    const kept = (held ?? line)?.step.map(mapping);
    const shown = kept?.apply(next).doc;
    if (line && kept instanceof ReplaceStep && shown) {
      tr.step(kept);
      tr.setSelection(TextSelection.create(tr.doc, kept.from + line.pos - line.step.from + 1));
      this.view.updateState(state.apply(tr));
      this.holdLine(next, mapSelection(line.before, mapping), line.clicked, line.sent);
      return;
    }
    if (held && kept instanceof ReplaceStep && shown && trailingBreak([kept], shown, next)) {
      tr.step(kept);
      this.view.updateState(state.apply(tr));
      this.held = { ...held, step: kept, base: next, doc: this.view.state.doc, before: mapSelection(held.before, mapping) };
      return;
    }
    // Both sides of removed whitespace map to the same place. A caret
    // already across it is now at the start of the following word.
    const at = mapping.map(state.selection.to) === mapping.map(after.head) ? state.selection.to : after.head;
    const spaces = after.anchor === after.head ? dropped(at) : null;
    this.view.updateState(state.apply(tr));
    const { doc: shownDoc, selection: caret } = this.view.state;
    this.countLeading(state.doc, this.view.state, caret.empty ? Math.max(0, lineBefore(state.doc, state.selection.head).spaces - lineBefore(shownDoc, caret.head).spaces) : 0);
    this.dropped = spaces && { doc: shownDoc, pos: mapping.map(at), spaces };
    const back = caret.empty ? redone?.spaces.find(({ pos }) => pos === caret.from) : undefined;
    this.returned = back ? { doc: shownDoc, pos: back.pos, spaces: back.spaces, over: false } : null;
  }

  /**
   * Ask the parent to put a component in place of the typed paragraph at
   * `pos` (componentPopup.ts). As for a typed code fence, every earlier edit
   * is checked first.
   */
  insertComponent(pos: number, element: string, path?: string) {
    if (this.asked) return;
    this.asked = { pos, sent: false, typed: "", component: path === undefined ? { element } : { element, path } };
    this.group++;
    this.flush();
  }

  /**
   * An address pasted over words makes them a link to it, also over all of a
   * note that is one paragraph. With Shift it takes their place, as it does when
   * they are an address too. True when it did.
   */
  private links({ text, plain }: Clip): boolean {
    const address = text.trim(), selected = textSelected(this.view.state);
    if (plain || !selected || !isAddress(address)) return false;
    const words = linkableWords(this.view.state.doc, selected.from, selected.to);
    return words !== null && !isAddress(words.text) && linkWords(this.view, words, address);
  }

  /**
   * Ask the parent to put a paste in place of the selection: Markdown, rich
   * text, code or several lines, which it reads into the note
   * (src/features/rendered/paste.ts). As for a typed code fence, every
   * earlier edit is checked first.
   */
  private paste(clip: Clip, typed = "") {
    this.afterSelected();
    const held = this.heldBreak(), line = this.heldLine();
    // The note has no empty line there, nor one after a held line break:
    // what is pasted goes where the line is, and under that paragraph.
    const before = held?.before ?? line?.before ?? selectionOf(this.view.state);
    if (held) this.dropBreak();
    const { $from, from, to } = this.view.state.selection;
    const at = held ? $from.after() : line?.pos;
    const spaced = from === to && this.dropped?.doc === this.view.state.doc && this.dropped.pos === from;
    this.asked = { pos: at ?? from, sent: false, typed, paste: { clip, from: at ?? from, to: at ?? to, ...(spaced ? { spaced } : {}), before } };
    this.group++;
    this.flush();
  }

  /**
   * What is dropped goes in where the line under the pointer shows
   * (`dropCursor`), as a paste does, and what was dragged here leaves its old
   * place in the same change. One line of text goes as ProseMirror puts it.
   * True when nothing is left to do.
   */
  private drop(event: DragEvent, slice: Slice, moved: boolean): boolean {
    const { doc, selection } = this.view.state;
    const clip = clipOf(event.dataTransfer, false);
    const pointer = this.view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (this.asked || !clip || !pointer) return true;
    // The note changed under the drag, and what is selected is not what was dragged.
    if (moved && !selection.content().content.eq(slice.content)) return true;
    if (goesAsTyped(slice, clip, doc.resolve(pointer.pos).marks())) return false;
    const at = dropPoint(doc, pointer.pos, slice) ?? pointer.pos;
    // A picture alone in its paragraph takes that along: an empty one would be
    // left, which Markdown does not have in a list or a quote.
    const { from, to } = (selection instanceof NodeSelection ? blockOf(selection) : null) ?? selection;
    if (moved && at >= from && at <= to) return true;
    const held = this.heldBreak() ?? this.heldLine();
    const back = held?.step.getMap().invert();
    const inNote = (position: number) => back?.map(position, -1) ?? position;
    this.dropBreak();
    this.closeLine();
    const place = inNote(at);
    this.asked = {
      pos: place,
      sent: false,
      typed: "",
      paste: { clip, from: place, to: place, before: held?.before ?? selectionOf(this.view.state), ...(moved ? { cut: { from: inNote(from), to: inNote(to) } } : {}) },
    };
    this.group++;
    this.flush();
    this.view.focus();
    return true;
  }

  /** What was typed while the code block now shown was being made, for its editor to take once it is open: given once. */
  takeTypedCode(): string {
    const typed = this.codeTyped ?? "";
    this.codeTyped = null;
    return typed;
  }

  /** No code block's editor opened to take what was typed (the parent made none): it goes where the caret is. */
  private typeUntakenCode() {
    if (this.codeTyped === null || !this.view.editable) return;
    this.kept = this.takeTypedCode();
    this.typeKept();
  }

  private flush() {
    const { asked } = this;
    if (this.inFlight || this.epoch < 0 || asked?.sent) return;
    if (this.busy() && (this.queue.length || asked)) return;
    const next = this.queue.shift();
    if (next) {
      const { steps, before, after, group, syntax, doc } = next;
      this.inFlight = true;
      this.sent = { ...next, on: this.base ?? this.view.state.doc };
      this.base = doc;
      this.post({
        kind: "fluid-transaction",
        epoch: this.epoch,
        operation: ++this.operation,
        steps,
        before,
        after,
        group,
        syntax,
      });
    } else if (asked) {
      // Every earlier edit is checked, so the parent has this document too.
      asked.sent = true;
      const { pos, component, paste, history } = asked;
      this.post({ kind: "fluid-pending", pending: true });
      if (paste) {
        const { clip, ...place } = paste;
        this.post({ kind: "fluid-paste", epoch: this.epoch, ...place, ...clip });
      } else if (history) history.forEach(this.askHistory);
      else this.post(component ? { kind: "fluid-component", epoch: this.epoch, pos, ...component } : { kind: "fluid-code-fence", epoch: this.epoch, pos });
    } else {
      this.post({ kind: "fluid-pending", pending: this.keepsKeys });
    }
  }

  /** Something is being made, or what came meanwhile waits its turn: what is saved now would be without it. */
  private get keepsKeys(): boolean {
    return this.asked !== null || this.later.length > 0 || this.codeTyped !== null || !!this.kept;
  }

  /**
   * A render from the parent: a whole one (with its document), or the ack of
   * an edit (`render-ack`), which has none and is never a reset: it answers
   * an edit made in the document on screen. `own`: the note changed only by
   * an edit made in the text of a table or a component here, so the edits
   * waiting go on in it. `renamed`: each object's new id by its id on
   * screen, when that edit was text typed in place. `preparing`: the note is
   * read-only just until a newer version of it shows.
   */
  receive(message: RenderMessage | { session: string; revision: number; fluid: RenderMessage["fluid"] | RenderAckMessage["fluid"]; own?: boolean; renamed?: ReadonlyMap<string, string>; preparing?: boolean }) {
    this.renamed = "renamed" in message ? message.renamed : undefined;
    this.take(message);
    this.renamed = undefined;
  }

  private take(message: Parameters<FluidEditor["receive"]>[0]) {
    const fluid = message.fluid;
    this.answersHistory = false;
    if (!fluid) return;
    const reset = "doc" in fluid && (fluid.reset || fluid.epoch !== this.epoch);
    const preserveSelection = this.epoch >= 0 && this.session === message.session;
    // A native arrow or click can move the caret just before another
    // writer's change arrives. Map that position through the new text,
    // even when selectionchange has yet to reach the editor.
    if (reset && preserveSelection && fluid.over && !fluid.selection && !this.view.composing)
      adoptDOMCaret(this.view, this.placed);
    this.session = message.session;
    this.revision = message.revision;
    // An answer to the frame's own edit has none new.
    if ("doc" in fluid) this.sources = new Map(fluid.islands.map(({ id, source }) => [contentOf(id), source ?? ""]));
    const preparing = "preparing" in message && message.preparing === true;
    // Undo or redo was asked for again since the parent made this version: one
    // with that step follows, and what is typed goes into that one.
    const early = reset && preserveSelection && !!this.asked?.sent && !!this.asked.history && fluid.history !== undefined && fluid.history !== this.historySteps;
    if (reset && "again" in fluid && fluid.again && preserveSelection && !fluid.selection && this.goOn(fluid)) {
      const { asked } = this;
      // The parent takes steps in the note's history whatever it prepares: there were none left.
      const made = asked?.sent && asked.history && !early ? asked : null;
      this.answersHistory = made !== null;
      if (made) this.asked = null;
      else if (asked && !early) asked.sent = false;
      this.settleRender(preparing, made);
      return;
    }
    const waiting = this.queue.length > 0 || (this.asked !== null && !this.asked.sent);
    if (reset && "own" in message && message.own && waiting && !this.inFlight && !fluid.selection) {
      // Typed while the text of a table or a component was on its way.
      this.epoch = fluid.epoch;
      this.operation = fluid.operation;
      this.group++;
      const shown = this.heldLine()?.base ?? this.heldBreak()?.base ?? this.view.state.doc;
      this.takeNearest(fluidSchema.nodeFromJSON(fluid.doc), (this.queue.length ? this.base : null) ?? shown);
      this.settleRender(preparing);
      return;
    }
    // The new document has what was asked for, if the parent made it.
    let made = reset && !early ? this.asked : null;
    if (reset) {
      this.answersHistory = !!this.asked?.history;
      if (!early) this.asked = null;
      if (made?.paste && !fluid.answersPaste) {
        // Another change came first: the paste goes into this document.
        this.later.unshift({ then: made.paste.clip, typed: made.typed });
        made = null;
      }
      const carried = fluid.over && this.queue.length ? this.carry(fluid) : null;
      this.epoch = fluid.epoch;
      this.operation = fluid.operation;
      this.inFlight = false;
      this.sent = null;
      this.queue = [];
      this.base = null;
      const { over } = fluid;
      if (!over) {
        this.group++;
        this.groupEpoch = fluid.epoch;
      }
      const now = fluidSchema.nodeFromJSON(fluid.doc);
      if (carried) {
        this.queue = [carried.edit];
        this.base = now;
      }
      const doc = carried?.shown ?? now;
      const line = fluid.selection ? null : this.heldLine();
      // A line break held at a paragraph's end goes on in someone else's version of it.
      const held = over && !fluid.selection ? this.heldBreak() : null;
      if (over) this.dropBreak();
      this.closeLine();
      const previous = this.view.state;
      let state = EditorState.create({ doc, plugins: this.view.state.plugins });
      // An unchanged selected paragraph can sit between separate edits.
      // Mapping the whole changed stretch would collapse that selection to
      // one end even though its text still exists unchanged.
      const map = carried?.place ?? ((position: number) =>
        (over && followWords(previous.doc, doc, over.moved, position)) ?? mapReadingAnchor(readingAnchor(previous.doc, position), doc));
      const { $from } = previous.selection;
      this.lost = over && !carried && !line && !held && !fluid.selection && previous.selection.empty && $from.parent.isTextblock && $from.parent.content.size > 0 &&
        this.view.hasFocus() && followWords(previous.doc, doc, over.moved, $from.pos) === null
        ? { text: textOf($from.parent), start: $from.parentOffset, doc: previous.doc, at: $from.after(1) } : null;
      const selection = fluid.selection ?? (preserveSelection ? mapRenderedSelection(previous.doc, doc, previous.selection, map) : undefined);
      if (selection) {
        const clamp = (value: number) =>
          Math.max(0, Math.min(value, doc.content.size));
        // A selected drawing or table stays selected: what is typed goes after it.
        const was = !fluid.selection && previous.selection instanceof NodeSelection ? previous.selection.node : null;
        const at = this.renamedPosition(was, doc) ??
          clamp(fluid.selection ? Math.min(selection.anchor, selection.head) : Math.min(selection.anchor, map(previous.selection.from)));
        const block = doc.nodeAt(at);
        // So is one the parent selects: what undo or redo put back or changed, or a drawing just pasted.
        const whole = fluid.selection && block?.isBlock && block.isAtom && Math.max(selection.anchor, selection.head) === at + block.nodeSize;
        state = state.apply(
          state.tr.setSelection(
            whole || (was && block?.type === was.type)
              ? NodeSelection.create(doc, at)
              : TextSelection.between(
                  doc.resolve(clamp(selection.anchor)),
                  doc.resolve(clamp(selection.head)),
                ),
          ),
        );
      }
      // Bold chosen for what is typed next stays chosen.
      if (over && previous.storedMarks && state.selection.empty) state = state.apply(state.tr.setStoredMarks(previous.storedMarks));
      this.view.updateState(state);
      if (held && !isReadOnly()) this.holdBreakAgain(held);
      if (line && !isReadOnly()) this.reopen(line);
      // Text came into an empty note while the person was about to write in it: theirs goes after it.
      else if (!isReadOnly() && !fluid.selection && preserveSelection && (this.keptPreparing || this.view.hasFocus()) && blank(previous.doc) && !blank(doc)) this.openLine(doc.content.size);
      if (fluid.selection) this.view.focus();
    } else if (fluid.operation === this.operation && fluid.epoch === this.epoch) {
      // The optimistic document and selection are already ahead during a
      // burst. An ack only advances authority; it never overwrites that view,
      // except with the nearest form Markdown can store of the edit in flight.
      if ("doc" in fluid && fluid.nearest && this.inFlight && this.sent)
        this.takeNearest(fluidSchema.nodeFromJSON(fluid.doc), this.sent.doc);
      this.inFlight = false;
      this.sent = null;
    }
    this.settleRender(preparing, made, preserveSelection);
  }

  /**
   * The note is the one here, with its components prepared again: what is on
   * screen stays, and the edit the parent left unanswered goes again, before
   * those made since. False when it is another document after all.
   */
  private goOn({ doc, epoch, operation }: NonNullable<RenderMessage["fluid"]>): boolean {
    const { sent } = this;
    const had = sent?.on ?? (this.queue.length ? this.base : null) ?? this.heldLine()?.base ?? this.heldBreak()?.base ?? this.view.state.doc;
    if (!fluidSchema.nodeFromJSON(doc).eq(had)) return false;
    this.epoch = epoch;
    this.operation = operation;
    this.inFlight = false;
    this.sent = null;
    if (sent) {
      this.queue.unshift(sent);
      this.base = sent.on;
    }
    return true;
  }

  /** The document is taken: the rest of the page follows it, and the edits waiting go on. */
  private settleRender(preparing: boolean, made: Asked | null = null, preserveSelection = true) {
    // The render may have changed whether the document is read-only. While a
    // newer version is prepared it is, for a moment: an open line stays, and
    // keys pressed meanwhile are kept (`keepKey`).
    if (isReadOnly() && !preparing) this.closeLine();
    if (isReadOnly() && preparing && this.kept === null && this.view.hasFocus()) {
      this.kept = "";
      this.keptPreparing = true;
    } else if (this.keptPreparing && !preparing) {
      this.keptPreparing = false;
      if (isReadOnly()) this.kept = null;
    }
    const boxes = this.view.editable === isReadOnly() ? [...this.view.dom.querySelectorAll<HTMLInputElement>(".task-list-check")] : [];
    if (this.view.editable === isReadOnly()) this.view.setProps({});
    for (const box of boxes) box.disabled = isShownOnly();
    this.post({ kind: "rendered" });
    // The ones ticked while this version was prepared.
    if (this.view.editable) for (const box of boxes) box.dispatchEvent(new Event("change"));
    if (!preserveSelection) {
      this.kept = this.codeTyped = null;
      this.later = [];
    } else if (made && (made.component || made.paste || made.history)) this.kept = made.typed;
    else if (made) this.codeTyped = made.typed;
    this.typeKept();
    // What was typed meanwhile is in its place before the parent hears that
    // nothing waits here. A new code block's editor takes it as the page
    // renders, which follows at once.
    if (this.codeTyped === null) this.flush();
    else window.setTimeout(() => {
      this.typeUntakenCode();
      this.flush();
    });
  }

  /** Scroll to the caret, or the selected drawing or table, if it is out of view. */
  showCaret() {
    this.view.updateState(this.view.state.apply(this.view.state.tr.scrollIntoView()));
  }

  /**
   * Whether a document offered for this one, after `operation` in `epoch`,
   * can take its place now, or `never`: an edit made since is about the text
   * before the offer. Nothing of the editor's own is under way then but a
   * line or a line break it holds, which go on in the new document. While an
   * undo is asked for, only what it did (`undone`) answers it.
   */
  takesOffer(fluid: NonNullable<RenderMessage["fluid"]>): "now" | "later" | "never" {
    const { epoch, operation, undone, answers } = fluid.over!;
    if (this.epoch !== epoch || this.operation !== operation) return this.epoch === epoch && this.operation < operation ? "later" : "never";
    const { asked } = this;
    const waits = asked ? !(undone && asked.sent && asked.history) : this.kept !== null || this.codeTyped !== null;
    if (waits || this.pressed || this.view.composing) return "later";
    if (!this.inFlight && !this.queue.length) return "now";
    // Typed without a pause: the offer answers the edit in flight, and the edits since go on in it.
    return answers && !this.heldLine() && !this.heldBreak() && (!this.queue.length || this.carry(fluid)) ? "now" : "later";
  }

  /**
   * The edits waiting here, made in the document offered instead: one change,
   * as typing is, at the same place in its text. Null when that place changed.
   */
  private carry(fluid: NonNullable<RenderMessage["fluid"]>): { shown: PMNode; place: (position: number) => number; edit: Operation } | null {
    const { base, queue } = this;
    const first = queue[0], last = queue.at(-1);
    if (!base || !fluid.over || !first || !last || queue.some((edit) => edit.syntax) || !this.view.state.doc.eq(last.doc)) return null;
    const { moved } = fluid.over;
    const doc = fluidSchema.nodeFromJSON(fluid.doc);
    const [step, ...more] = changeTo(base, last.doc).steps;
    if (!(step instanceof ReplaceStep) || more.length) return null;
    // Words that went elsewhere, or are gone: the edits go first.
    if (followWords(base, doc, moved, step.from) === null || followWords(base, doc, moved, step.to) === null) return null;
    const inDoc = (position: number) => followWords(base, doc, moved, position) ?? mapReadingAnchor(readingAnchor(base, position), doc);
    const from = inDoc(step.from), to = step.to === step.from ? from : inDoc(step.to);
    const $was = base.resolve(step.from), $now = doc.resolve(from);
    if (to < from || $was.depth !== $now.depth || $was.parent.type !== $now.parent.type || !base.slice(step.from, step.to).eq(doc.slice(from, to))) return null;
    const made = new ReplaceStep(from, to, step.slice);
    const shown = made.apply(doc).doc;
    if (!shown) return null;
    const place = (position: number) => position >= step.from && position <= step.from + step.slice.size
      ? from + position - step.from : made.getMap().map(inDoc(step.getMap().invert().map(position)));
    return { shown, place, edit: {
      steps: [made.toJSON()], group: last.group, doc: shown,
      before: { anchor: inDoc(first.before.anchor), head: inDoc(first.before.head) },
      after: { anchor: place(last.after.anchor), head: place(last.after.head) },
    } };
  }

  /** The caret goes where an undo asked for here put it: nothing else was done since. */
  get takesUndoSelection(): boolean {
    return this.stepping;
  }

  /** The note revision the document on screen was rendered from. */
  get shownRevision(): number {
    return this.revision;
  }

  /** Takes over a caret that the editor has not heard of yet, for a key that it does not get itself. */
  adoptCaret() {
    adoptDOMCaret(this.view, this.placed);
  }

  /** Puts the caret in the line of text at a point of the window, as a click on it does. Nothing happens beside the text. */
  caretAt(left: number, top: number) {
    const at = this.takesText ? this.view.posAtCoords({ left, top }) : null;
    if (!at || !this.view.state.doc.resolve(at.pos).parent.inlineContent) return;
    const line = this.view.coordsAtPos(at.pos);
    if (top < line.top || top > line.bottom) return;
    this.view.focus();
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, at.pos)));
  }

  /** Whether the person can write in the note: now, or once the newer version being prepared shows. */
  get takesText(): boolean {
    return this.view.editable || this.keptPreparing;
  }

  /** Source boundary metadata describes only edits the parent has confirmed. */
  get hasPendingEdits(): boolean {
    return this.inFlight || this.queue.length > 0 || this.asked !== null || this.heldBreak() !== null;
  }

  /** Mark commented text: every mark is replaced. */
  setCommentMarks(marks: CommentMarkRange[]) {
    if (this.heldLine()) marks = marks.map((mark) => ({ ...mark, from: this.onScreen(mark.from), to: this.onScreen(mark.to, -1) }));
    this.view.dispatch(this.view.state.tr.setMeta(commentMarksKey, { marks } satisfies CommentMarksMeta));
  }

  /**
   * Scroll commented text (a document range) into view and flash it;
   * `focus` puts the caret at its start and takes the keyboard.
   */
  revealCommentRange(from: number, to: number, focus: boolean) {
    this.closeLine();
    const { doc } = this.view.state;
    const start = Math.max(0, Math.min(from, doc.content.size));
    const end = Math.max(start, Math.min(to, doc.content.size));
    const tr = this.view.state.tr.setMeta(commentMarksKey, { flash: { from: start, to: end } } satisfies CommentMarksMeta);
    if (focus) tr.setSelection(TextSelection.near(doc.resolve(start)));
    this.view.dispatch(tr);
    if (focus) this.view.focus();
    const element = this.view.dom.querySelector(".comment-highlight-flash");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.view.dispatch(this.view.state.tr.setMeta(commentMarksKey, { flash: null } satisfies CommentMarksMeta));
    }, 1500);
  }

  /** Someone else just wrote these words (document ranges). Nothing scrolls, and the caret stays. */
  markOutside(ranges: readonly { from: number; to: number }[]) {
    if (this.view.composing) return;
    const { size } = this.view.state.doc.content;
    const add = ranges.map(({ from, to }) => ({ from: Math.min(from, size), to: Math.min(to, size) })).filter(({ from, to }) => to > from);
    if (!add.length) return;
    const batch = {};
    this.view.dispatch(this.view.state.tr.setMeta(outsideKey, { batch, add } satisfies OutsideMeta));
    const timer = window.setTimeout(() => {
      this.outsideTimers.delete(timer);
      this.view.dispatch(this.view.state.tr.setMeta(outsideKey, { batch } satisfies OutsideMeta));
    }, OUTSIDE_CHANGE_MS);
    this.outsideTimers.add(timer);
  }

  destroy() {
    window.clearTimeout(this.flashTimer);
    for (const timer of this.outsideTimers) window.clearTimeout(timer);
    window.removeEventListener("keydown", this.keepKey, true);
    this.queue = [];
    this.held = null;
    this.line = null;
    this.underscored = null;
    this.base = null;
    this.view.destroy();
  }
}
