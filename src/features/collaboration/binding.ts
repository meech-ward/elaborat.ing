/**
 * What the note editor knows about live text. Types only: the editor loads
 * without Yjs, which comes with the live chunk when a live note opens.
 */
import type { DocumentSnapshot, SourcePatch } from "@/features/document";
import type { IncomingDocument } from "@/features/rendered/incoming";
import type { RenderedPatchOptions, SourceHistoryResult, SourceSelection } from "@/features/source/renderedHistory";
import type { DocumentStore, StoreState } from "@/lib/documentStore";
import type { TextChange } from "../../../shared/text-merge";

/** `remote` is anything this person did not just do here; `replace` is a whole new text, such as a restored version. */
export type LiveOrigin = "remote" | "source" | "rendered" | "history" | "replace";

/** One change of the live text, told when it has happened and before React renders. */
export type LiveChange = {
  readonly state: StoreState;
  /** The text before it. */
  readonly before: string;
  /** Exact, in order, with offsets into `before`. */
  readonly changes: readonly TextChange[];
  readonly origin: LiveOrigin;
  /** The rendered view it was typed in, which shows it already. */
  readonly view?: LiveTextView;
  /** Where Undo or Redo puts the caret. */
  readonly selection?: SourceSelection;
};

export type LiveEditOptions = Pick<RenderedPatchOptions, "group" | "before" | "after"> & {
  origin: Exclude<LiveOrigin, "remote" | "history">;
  view?: LiveTextView;
};

/**
 * The document store of a live note. Its text changes at any moment, so whoever
 * shows it subscribes. Every change is one revision, and `docId` never changes
 * while the note is open: nothing resets an editor.
 */
export interface LiveTextStore extends DocumentStore {
  subscribe(listener: (change: LiveChange) => void): () => void;
  /** This person's edit, in the text as it is now. Edits in a row with one `group` are one step of Undo. */
  edit(changes: readonly TextChange[], options: LiveEditOptions): StoreState;
  /** Only this person's own edits. */
  history(direction: "undo" | "redo"): SourceHistoryResult;
  /** A place that stays beside the same text while others type. */
  anchor(offset: number): { offset(): number };
}

export type LiveViewState = { readonly document: DocumentSnapshot; readonly incoming: IncomingDocument | null };

/**
 * The text one rendered view has on screen, which may be behind the live text.
 * An edit made there is checked against exactly the text it was made in and
 * then moved through what changed since, so someone else's edit never refuses it.
 */
export interface LiveTextView {
  snapshot(): LiveViewState;
  subscribe(listener: () => void): () => void;
  /** The view's own edit. Throws when `revision` or an `expected` text is not of the text the view shows. */
  patch(revision: number, patches: readonly SourcePatch[], options?: RenderedPatchOptions): void;
  /** The view shows `incoming` now. */
  taken(incoming: IncomingDocument): void;
  /** Where an offset of the live text is in the text shown. */
  toShown(offset: number): number;
  dispose(): void;
}
