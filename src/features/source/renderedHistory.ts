import type { Node as PMNode } from "prosemirror-model";

/** Source offsets, not a second editor's history or serialized document. */
export type SourceSelection = { anchor: number; head: number };
export type RenderedPatchOptions = {
  /** Edits in a row with the same group are one step to undo. */
  group?: string;
  before?: SourceSelection;
  after?: SourceSelection;
  /** The rendered view does not show the edit yet: code typed in a block's editor shows once it is projected. */
  unshown?: boolean;
  /** All of the text of a field: a table's cell, code, a component's text or a property. It belongs in that field and nowhere else. */
  field?: boolean;
  /** In live text: typed in a field and taken back there. Nothing changes, and Redo brings it back after the steps undone next. */
  taken?: boolean;
};
export type SourceHistoryResult = { text: string; selection: SourceSelection };
/**
 * Where the person is in a note, carried between Source and Rendered when the
 * view switches: what they selected (a caret when anchor = head), or, with
 * nothing selected, the text at the top of the view. Source offsets.
 */
export type NotePlace = { selection: SourceSelection } | { top: number };

/** The blocks of a rendered document and how they nest, in a form two can
 * be compared by: typing never changes it, and Enter, a join or a lift
 * always does, even a lift that leaves as many blocks of each kind
 * (Shift+Tab on a nested list's first item with items after it). */
export function blockShape(doc: PMNode): string {
  const shape = (node: PMNode): string => {
    const blocks: string[] = [];
    node.forEach((child) => {
      if (child.isInline) return;
      blocks.push(child.isTextblock || child.isLeaf ? child.type.name : `${child.type.name}(${shape(child)})`);
    });
    return blocks.join(" ");
  };
  return shape(doc);
}

type StepContent = { text?: string; content?: readonly StepContent[] };
const hasText = (content?: readonly StepContent[]): boolean =>
  !!content?.some((node) => !!node.text || hasText(node.content));

/** A text replacement can remove paragraph boundaries, but is still one
 * typing burst. Enter and joins (in a list too) and explicit mark commands
 * are separate actions: an edit that inserts no text and changes the
 * document's blocks (`blockShape`) is one. Text in a block of its own is typed
 * (over a whole note) when the edit changes the note's text, and otherwise
 * moved with its block (a lift): `changesText` is asked only then. */
export function isStructuralHistoryBoundary(
  beforeBlocks: string,
  afterBlocks: string,
  steps: readonly {
    stepType: string;
    slice?: { content?: readonly StepContent[] };
  }[],
  changesText: () => boolean = () => false,
): boolean {
  const insertsText =
    steps.some((step) => step.slice?.content?.some((node) => Boolean(node.text))) ||
    (steps.some((step) => hasText(step.slice?.content)) && changesText());
  return (
    (!insertsText && beforeBlocks !== afterBlocks) ||
    steps.some((step) => step.stepType !== "replace" && !(step.stepType === "replaceAround" && insertsText))
  );
}
