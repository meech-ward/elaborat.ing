/**
 * What the note editor knows about live text. Types only: the editor loads
 * without Yjs, which comes with the live chunk when a live note opens.
 */
import type { DocumentSnapshot, SourcePatch } from "@/features/document";
import type { IncomingDocument } from "@/features/rendered/incoming";
import type { RenderedPatchOptions, SourceHistoryResult, SourceSelection } from "@/features/source/renderedHistory";
import type { DocumentStore, StoreState } from "@/lib/documentStore";
import type { Merge, TextChange } from "../../../shared/text-merge";
import type { Kept } from "./kept";
import type { SyncMode } from "./journal";
import type { Passage } from "./sinceLooked";
import type { SupabaseLiveRemote } from "./remote";
import type { LiveSession } from "./session";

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

/**
 * What the note says about its text, for a person. `saving` and `retrying` pass
 * by themselves. In the ones after `not-kept` nothing typed here arrives until
 * something changes: the note is full, only read here, not theirs any more, or
 * archived. `off`: live editing was switched off. `ended`: a reader's note has
 * no live text any more. In both the note goes back to the ordinary editor.
 */
export type LiveState = "saved" | "saving" | "private" | "offline" | "retrying" | "not-kept" | "refused" | "view-only" | "no-access" | "archived" | "off" | "ended";

/** Changes only when a person should see something else, so typing does not render the editor at every key. */
export type LiveShown = {
  readonly mode: SyncMode;
  readonly state: LiveState;
  /** There is no connection, also where `state` says that the person can only read. */
  readonly offline?: boolean;
  /** With `refused`: it is the project that has no room left, not the note. */
  readonly projectFull?: boolean;
  /** The dot on the tab: a private draft, or text that takes longer to arrive than it should. */
  readonly dirty: boolean;
  /** Something typed here is private: it waits for a Save. Any other text is on its way, whatever the mode is now. */
  readonly draft: boolean;
  /** That draft is from before this visit. */
  readonly fromBefore: boolean;
  /** With `fromBefore`: once it is saved, the note is saved as it is typed again. */
  readonly thenLive?: boolean;
  /** In Manual save, manual updates: others' changes wait to be taken in. */
  readonly waiting: boolean;
  /** This person's versions of passages that someone else changed too. The note has the other version. */
  readonly kept: readonly Kept[];
};

/** Someone else who has the note open, or an agent that wrote in it. */
export type LivePerson = {
  readonly key: string;
  /** The person, also for their agent. */
  readonly name: string;
  /** The agent's name, or null for a person themselves. */
  readonly agent: string | null;
  /** It is the reader's own agent. */
  readonly own: boolean;
  readonly writing: boolean;
  /** When something of theirs last arrived. */
  readonly wroteAt: number | null;
};

/** What others changed since the person last looked at the note on this device. */
export type LiveChanges = {
  readonly passages: readonly Passage[];
  /** Some of them are not on the screen yet: the person takes changes in by hand. */
  readonly waiting: boolean;
  readonly lookedAt: number;
};
/** `hidden`: the page is out of sight, perhaps for a moment. `left`: the person went to something else. */
export type LiveLooking = "here" | "hidden" | "left";
type Slice<T> = { snapshot(): T; subscribe(listener: () => void): () => void };

/**
 * One open live note, shared by everything on the page that shows it: its tab,
 * the notes that embed it, and the editor a rename mounts anew.
 */
export type LiveBinding = {
  readonly fileId: string;
  /** The journal it keeps its text in on this device. */
  readonly journal: string;
  /** What the suggestions on this note follow and are decided with (suggestions/openLiveReview.ts). */
  readonly parts: { session: Pick<LiveSession, "text" | "pull" | "onText">; remote: Pick<SupabaseLiveRemote, "decide" | "save" | "saved"> };
  readonly shown: Slice<LiveShown>;
  /** Null when it cannot be read who is here. Apart from `shown`, so somebody else's typing renders no editor. */
  readonly people: Slice<readonly LivePerson[] | null>;
  readonly changes: Slice<LiveChanges>;
  /** Where the person is, for what they have seen. */
  looking(place: LiveLooking): void;
  /** They have seen all of it. */
  seen(): void;
  /** Where a passage that others changed is in the text now, or null when it is not on the screen. */
  placeOf(passage: number): { from: number; to: number } | null;
  /** What others wrote and what waits comes in. A private draft stays private. */
  takeIn(): Promise<void>;
  /** A private draft goes, and what is on its way stays. Undo brings it back while the note is open. */
  discard(): Promise<void>;
  /** The store for the note's editors, going on from the text and revision they have. The one before it stops. */
  store(from: StoreState): LiveTextStore;
  /** This person's edits from `base` to `text`, put into the live text as one step. Under one `name` they are added once. */
  add(name: string, base: string, text: string): void;
  /** Save: everything typed here goes to the server and becomes a version. Rejects with a sentence for the person. */
  save(): Promise<void>;
  /** What the server has becomes a version, with what was typed in Live and without a private draft. For what works with saved files. */
  version(): Promise<void>;
  /** Resolves when everything typed here is on this device. */
  keep(): Promise<void>;
  /** Exact, for guards: something typed here is not on the server. */
  unsaved(): boolean;
  /** Leaving the page now could lose text that is not on this device yet, or leave text unsent that waits for the network or was refused. */
  atRisk(): boolean;
  /** The text as it is on screen here. */
  text(): string;
  /** The shared text as this person has it, without what only this device has. */
  takenText(): string;
  setMode(mode: SyncMode): Promise<void>;
  /** The way of saving for this note was chosen elsewhere: for all notes, or in another tab of the browser. It never shares a private draft. */
  follow(mode: SyncMode): void;
  holdIncoming(on: boolean): void;
  settle(passage: Kept): void;
  /** Everything typed here that the server does not have, placed in the saved file: live editing was switched off. */
  placedIn(content: string): Merge;
  /** The ordinary editor has the text now: this device forgets the live note's copy of it. */
  abandon(): Promise<void>;
  /** The window has focus, the network is back, or the person's role changed. */
  refresh(checkTabs?: boolean): void;
  /** The page is hidden: nothing waits for a pause any more. */
  flush(): void;
  /** Sends what is left and stops. What could not go stays on this device. */
  close(): Promise<void>;
};
