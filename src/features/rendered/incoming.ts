import type { DocumentSnapshot } from "@/features/document";
import type { SourceSelection } from "@/features/source/renderedHistory";
import type { TextChange } from "../../../shared/text-merge";

/**
 * Newer text for a rendered view, to take the place of the text it shows: what
 * others changed, what this person did in another view, or the result of Undo.
 * The view takes it when nothing typed there is still on its way, and says so
 * through `onIncoming`. Until then its text stays, and can be edited.
 */
export type IncomingDocument = {
  /** Grows with every change it holds. A later one takes the place of an earlier one. */
  readonly id: number;
  /** Its revision is the one after that of the text shown. */
  readonly document: DocumentSnapshot;
  /** What turns the text shown into this one: exact, in order, with offsets into the text shown. */
  readonly changes: readonly TextChange[];
  /** Where words that someone else wrote are in this text, to be marked for a moment. */
  readonly theirs?: readonly { from: number; to: number }[];
  /** Where Undo or Redo puts the caret, in this text. */
  readonly selection?: SourceSelection;
  /** With `selection`, when it holds more than Undo or Redo did: that alone, for a view that cannot show the rest yet. */
  readonly undone?: IncomingDocument;
};
