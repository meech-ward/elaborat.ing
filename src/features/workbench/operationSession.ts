import type { NotePlace } from "../source/renderedHistory";

/** How long a file's text stays the same before its editor counts as at rest: longer than the gap between keystrokes. */
export const EDITING_PAUSE_MS = 1000;

/** Where the person is in a note, in the view that shows it. */
export interface ViewPlace {
  view: "source" | "rendered";
  at: NotePlace;
}

/** What the workbench asks of each open file before leaving the project or signing out. */
export interface OperationState {
  dirty: boolean;
  pending: boolean;
  saving: boolean;
  reconciled: boolean;
  /** It holds suggestions that are not saved to the project: opening the note again would lose them. */
  suggesting?: boolean;
  /** A choice between its two versions is being stored, which settles its unsaved edits and what becomes of the file. */
  choosing?: boolean;
  /** The person changed it in the last EDITING_PAUSE_MS: opening it again now would interrupt them. */
  editing?: boolean;
}

export interface OperationSession {
  state: () => OperationState;
  freeze: () => void;
  release: () => void;
  /** The image view has no private edits. Even a conflicted draft already lives in the file store. */
  storedImage?: true;
  persistDraft?: () => Promise<void>;
  /** Resolves once no rendered edit is still finishing, so the text read next has it. */
  whenEditFinished?: () => Promise<void>;
  /** Where the person is in it, to open it again there: with their selection only while it has the keyboard. */
  place?: () => Promise<ViewPlace | null>;
  /** Its saved copy is gone: go on with the text as a file not saved yet, without opening it again. */
  becomeUnsaved?: () => void;
}
