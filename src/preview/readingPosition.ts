import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { mapSelection, mapThroughDoc } from '../features/document/writeIn';

type ReadingAnchor = {
  doc: PMNode;
  position: number;
  block: { node: PMNode; position: number; before: PMNode | null; after: PMNode | null } | null;
};

type ReadingPosition = ReadingAnchor & { top: number; scrollTop: number };

/** Keep the visible text, rather than a stale caret or an absolute scroll offset. */
export function readingAnchor(doc: PMNode, position: number): ReadingAnchor {
  const at = doc.resolve(Math.max(0, Math.min(position, doc.content.size)));
  for (let depth = at.depth; depth > 0; depth--) {
    const node = at.node(depth);
    if (node.isBlock) {
      const parent = at.node(depth - 1);
      const index = at.index(depth - 1);
      return { doc, position: at.pos, block: {
        node, position: at.before(depth),
        before: parent.maybeChild(index - 1), after: parent.maybeChild(index + 1),
      } };
    }
  }
  // Coordinates inside an atomic chart/component resolve to the boundary
  // beside it, outside any block ancestor. Keep that block's identity too.
  const index = at.index();
  const after = at.nodeAfter;
  const before = at.nodeBefore;
  const block = after?.isBlock ? { node: after, position: at.pos, index }
    : before?.isBlock ? { node: before, position: at.pos - before.nodeSize, index: index - 1 } : null;
  if (block) return { doc, position: at.pos, block: {
    node: block.node, position: block.position,
    before: at.parent.maybeChild(block.index - 1), after: at.parent.maybeChild(block.index + 1),
  } };
  return { doc, position: at.pos, block: null };
}

/**
 * A save may change both ends of a long note. The unchanged block being read
 * then sits inside the overall changed range, so mapping only that range
 * would move it to one end. Prefer the matching block and its neighbors,
 * then the mapped position when identical paragraphs occur more than once.
 */
export function mapReadingAnchor(anchor: ReadingAnchor, doc: PMNode): number {
  const map = mapThroughDoc(anchor.doc, doc);
  const mapped = map(anchor.position);
  let match: number | null = null;
  let context = -1;
  if (anchor.block) {
    const { node, position, before, after } = anchor.block;
    let repeated = false;
    anchor.doc.descendants((candidate, at) => {
      if (at !== position && candidate.eq(node)) repeated = true;
      return !repeated && !candidate.isLeaf;
    });
    // When both edges of the edited block still map to one block, its
    // neighbours cannot distinguish it from a different, unchanged copy.
    const start = map(position), end = map(position + node.nodeSize);
    const target = repeated && start < end ? doc.nodeAt(start) : null;
    const mappedBlock = target?.type === node.type && start + target.nodeSize === end;
    doc.descendants((candidate, at, parent, index) => {
      if (candidate.eq(node)) {
        const next = at + anchor.position - position;
        if (next === mapped && map(position) === at && map(position + node.nodeSize) === at + node.nodeSize) {
          match = next;
          context = Infinity;
          return false;
        }
        let score = Number(Boolean(before && parent?.maybeChild(index - 1)?.eq(before))) +
          Number(Boolean(after && parent?.maybeChild(index + 1)?.eq(after)));
        // A paragraph alone in a list item has no siblings of its own.
        // Its neighbouring items can still identify which copy survived.
        if (repeated && !mappedBlock && !before && !after && parent?.childCount === 1) {
          const from = anchor.doc.resolve(position), to = doc.resolve(at);
          if (from.depth && to.depth && from.parent.type === to.parent.type) {
            for (const side of [-1, 1]) {
              const neighbour = from.node(-1).maybeChild(from.index(-1) + side);
              if (neighbour && to.node(-1).maybeChild(to.index(-1) + side)?.eq(neighbour)) score++;
            }
          }
        }
        // If this occurrence was edited, another equal paragraph elsewhere
        // must not steal its selection or reading position. Repeated blocks
        // need surviving context unless the ordinary map already reaches it.
        if (repeated && score === 0 && (mapped < at || mapped > at + candidate.nodeSize)) return false;
        if (match === null || score > context || score === context && Math.abs(next - mapped) < Math.abs(match - mapped)) {
          match = next;
          context = score;
        }
        return false;
      }
      return !candidate.isLeaf;
    });
  }
  return Math.max(0, Math.min(match ?? mapped, doc.content.size));
}

export function mapRenderedSelection(before: PMNode, after: PMNode, selection: { anchor: number; head: number },
  map = (at: number) => mapReadingAnchor(readingAnchor(before, at), after)) {
  return mapSelection(selection, map,
    (from, to, at) => at + to - from <= after.content.size && before.slice(from, to).eq(after.slice(at, at + to - from)));
}

/** Captured immediately before a checked external projection replaces the DOM. */
export function captureReadingPosition(view: EditorView): ReadingPosition | null {
  const document = view.dom.ownerDocument;
  const scroller = document.scrollingElement;
  if (!scroller || scroller.scrollTop <= 0) return null;
  const box = view.dom.getBoundingClientRect();
  const height = document.documentElement.clientHeight;
  if (box.width <= 0 || box.height <= 0 || box.bottom <= 0 || box.top >= height) return null;
  const found = view.posAtCoords({ left: (box.left + box.right) / 2, top: Math.max(0, box.top) + 1 });
  if (!found) return null;
  return {
    ...readingAnchor(view.state.doc, found.pos),
    top: view.coordsAtPos(found.pos).top,
    scrollTop: scroller.scrollTop,
  };
}

/** Run before paint, after prose and component portals have both committed. */
export function restoreReadingPosition(view: EditorView, reading: ReadingPosition | null): void {
  if (!reading) return;
  const scroller = view.dom.ownerDocument.scrollingElement;
  if (!scroller || view.dom.getBoundingClientRect().height <= 0) return;
  // An unchanged projection can still replace component portals. Its original
  // position remains a valid anchor, and the DOM decides the actual height.
  const position = mapReadingAnchor(reading, view.state.doc);
  const difference = view.coordsAtPos(position).top - reading.top;
  if (Number.isFinite(difference)) scroller.scrollTop += difference;
  else scroller.scrollTop = reading.scrollTop;
}

/** Where the line with the caret is on screen: in the editor, or in a field in it. Null with the keyboard elsewhere. */
function caretLine(view: EditorView): number | null {
  const element = view.dom.ownerDocument.activeElement;
  if (element === view.dom) return view.coordsAtPos(view.state.selection.head).top;
  if (!element || !view.dom.contains(element)) return null;
  const { top } = element.getBoundingClientRect();
  if (element instanceof HTMLTextAreaElement) {
    const line = parseFloat(getComputedStyle(element).lineHeight) || 0;
    return top + line * (element.value.slice(0, element.selectionStart).split('\n').length - 1) - element.scrollTop;
  }
  const selection = view.dom.ownerDocument.getSelection();
  if (!selection?.focusNode || !element.contains(selection.focusNode)) return top;
  const range = view.dom.ownerDocument.createRange();
  range.setStart(selection.focusNode, selection.focusOffset);
  // An empty field's caret has no box of its own.
  return range.getClientRects()[0]?.top ?? top;
}

/** What scrolling to a whole pixel left over, until the person scrolls: many small changes above a line never add up to a move of it. */
let owed = { scrollTop: NaN, by: 0 };

/**
 * Hold the line the person writes in where it is, or else what they read,
 * while someone else's version of the note takes the place of the one on
 * screen. Call it before the change, and what it returns after. A line being
 * written in is held at the top of the note too.
 */
export function holdPlace(view: EditorView): () => void {
  const scroller = view.dom.ownerDocument.scrollingElement;
  if (!scroller) return () => {};
  const line = caretLine(view);
  const written = line !== null && line >= 0 && line < view.dom.ownerDocument.documentElement.clientHeight ? line : null;
  const reading = written === null ? captureReadingPosition(view) : null;
  if (written === null && !reading) return () => {};
  const top = (written ?? reading!.top) - (scroller.scrollTop === owed.scrollTop ? owed.by : 0);
  return () => {
    if (view.dom.getBoundingClientRect().height <= 0) return;
    const now = () => written === null ? view.coordsAtPos(mapReadingAnchor(reading!, view.state.doc)).top : caretLine(view);
    const moved = now();
    if (moved === null || !Number.isFinite(moved - top)) return;
    if (Math.abs(moved - top) >= 0.5) scroller.scrollTop += moved - top;
    const left = (now() ?? top) - top;
    // At an end of the note there is no more to scroll, and nothing is owed.
    owed = { scrollTop: scroller.scrollTop, by: Math.abs(left) < 1 ? left : 0 };
  };
}

/** The first block in `parent` that reaches below `top`: the one there, or the next after a gap. */
function blockAt(parent: Element, top: number): Element | null {
  for (const child of parent.children) {
    const { display } = getComputedStyle(child);
    if (display === 'contents') {
      const inner = blockAt(child, top);
      if (inner) return inner;
    } else if (display !== 'none' && !display.startsWith('inline')) {
      const box = child.getBoundingClientRect();
      if (box.height > 0 && box.bottom > top) return child;
    }
  }
  return null;
}

/**
 * The row, paragraph or picture being read, when it is inside a table,
 * component or drawing, or when `position` is beside one and not in text.
 */
function objectBlockAt(view: EditorView, position: number, top: number): Element | null {
  let inObject = !view.state.doc.resolve(position).parent.inlineContent;
  let block: Element = view.dom;
  while (!block.matches('tr, [data-resource-pixels]')) {
    const next = blockAt(block, top);
    if (!next) break;
    block = next;
    inObject ||= block.hasAttribute('data-fluid-object');
  }
  return inObject && block !== view.dom ? block : null;
}

/**
 * Keep what is being read where it is while the page's settings change the
 * size of things around it. Call it before the change, and what it returns
 * after. The document stays, and so do its elements: inside an object, where
 * the document has no positions, the element at the top of the window is held.
 */
export function holdReadingPlace(view: EditorView): () => void {
  const reading = captureReadingPosition(view);
  if (!reading) return () => {};
  const block = objectBlockAt(view, reading.position, Math.max(0, view.dom.getBoundingClientRect().top) + 1);
  if (!block) return () => restoreReadingPosition(view, reading);
  const { top, bottom, height } = block.getBoundingClientRect();
  // With most of a row or paragraph above the window, what follows it is being
  // read. So it is when a drawing, however tall, no longer fills half the window.
  const all = block.hasAttribute('data-resource-pixels') ? view.dom.ownerDocument.documentElement.clientHeight : height;
  const past = top < 0 && bottom < all / 2;
  return () => {
    const box = block.getBoundingClientRect();
    const scroller = view.dom.ownerDocument.scrollingElement;
    // Gone: the browser's own scroll anchoring is the better guess.
    if (!scroller || !block.isConnected || box.height <= 0) return;
    // A drawing that is cut off again may be shorter than what was scrolled past: show its end.
    scroller.scrollTop += past ? box.bottom - bottom : box.top - Math.max(top, 1 - box.height);
  };
}
