import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { mapThroughDoc } from '../features/document/writeIn';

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
  const mapped = mapThroughDoc(anchor.doc, doc)(anchor.position);
  let match: number | null = null;
  let context = -1;
  if (anchor.block) {
    const { node, position, before, after } = anchor.block;
    let repeated = false;
    anchor.doc.descendants((candidate, at) => {
      if (at !== position && candidate.eq(node)) repeated = true;
      return !repeated && !candidate.isLeaf;
    });
    doc.descendants((candidate, at, parent, index) => {
      if (candidate.eq(node)) {
        const next = at + anchor.position - position;
        const score = Number(Boolean(before && parent?.maybeChild(index - 1)?.eq(before))) +
          Number(Boolean(after && parent?.maybeChild(index + 1)?.eq(after)));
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
