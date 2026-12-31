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
  /** Its text is live: kept on this device and sent by itself, wherever the file goes. */
  live?: boolean;
  /** Live, with text that only this device has until the person saves. */
  draft?: boolean;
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
  /** A live note: makes a version of what everyone typed so far, for what works with saved files. Rejects with a sentence for the person. */
  version?: () => Promise<void>;
  /** Resolves once no rendered edit is still finishing, so the text read next has it. */
  whenEditFinished?: () => Promise<void>;
  /** A live note: its text as it is on screen, which the saved copy follows. */
  text?: () => string;
  /** A live note: links to moved files in text that only this device has go along. The move rewrites the shared ones. */
  followMove?: (moves: Array<{ from: string; to: string }>) => Promise<void>;
  /** Where the person is in it, to open it again there: with their selection only while it has the keyboard. */
  place?: () => Promise<ViewPlace | null>;
  /** Its saved copy is gone: go on with the text as a file not saved yet, without opening it again. */
  becomeUnsaved?: () => void;
}

/**
 * Makes versions of the live notes among `paths` (all of them without it) and
 * brings them to this device, for what works with saved files. Refuses, with a
 * sentence, only when one has text typed here that did not reach the server.
 */
export async function versionLiveNotes(sessions: ReadonlyMap<string, OperationSession>, refresh: (() => Promise<void>) | undefined, paths?: readonly string[]): Promise<void> {
  const live = [...sessions].filter(([path, session]) => session.version && (!paths || paths.includes(path)));
  if (!live.length) return;
  await Promise.all(live.map(async ([path, session]) => {
    await session.whenEditFinished?.();
    try {
      await session.version!();
    } catch (error) {
      if (session.state().dirty) throw new Error(`${path} is not saved yet. ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }));
  await refresh?.();
}
