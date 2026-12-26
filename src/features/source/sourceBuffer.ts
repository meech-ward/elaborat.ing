import type { SourcePatch } from "@/features/document";
import { formatMarkdown } from "./formatMarkdown";
import { createModelDocumentSync, type TextModelLike } from "./modelSync";
import type { NotePlace, RenderedPatchOptions, SourceHistoryResult, SourceSelection } from "./renderedHistory";

/**
 * The code editor (Monaco) loads when Source, Split or Code first shows. Until
 * then the note's text and undo history live here: rendered edits, canvas
 * writes, undo, redo and Format keep their history, grouped as the editor
 * groups them (see `SourceEditorApi.applyExternalPatches`). When the editor
 * mounts, it replays `steps` onto a model made from `base`, so its undo
 * history is the one the file would have had with the editor there from the
 * start.
 */
export type BufferStep =
  | { kind: "patches"; patches: readonly SourcePatch[]; options?: RenderedPatchOptions }
  | { kind: "history"; direction: "undo" | "redo" }
  | { kind: "format"; text: string };

/** Keep edit ranges, so typing in a multi-megabyte file does not retain a copy per keystroke. */
type UndoStep = {
  edits: Array<{ forward: readonly SourcePatch[]; backward: SourcePatch[] }>;
  /** Where the person was before and after it, when its edits say so. */
  before?: SourceSelection;
  after?: SourceSelection;
};
/** The step edits still join, and the text it started from. */
type OpenStep = UndoStep & { from: string };

export type SourceBuffer = TextModelLike & {
  /** The text the steps start from: the file as opened, or its last outside replacement. */
  base(): string;
  steps(): readonly BufferStep[];
  /** Patches against the current text, in one undo step with the ones before them in the same `group`. */
  applyPatches(patches: readonly SourcePatch[], options?: RenderedPatchOptions): void;
  history(direction: "undo" | "redo", readOnly: boolean): SourceHistoryResult;
  /** The whole text, formatted, as one undo step. */
  replaceAll(text: string): void;
};

/** `onChange` hears every change of the text, as the editor reports its model's. */
export function createSourceBuffer(initial: string, onChange: (text: string) => void): SourceBuffer {
  let base = initial;
  let text = initial;
  let steps: BufferStep[] = [];
  let done: UndoStep[] = [];
  let undone: UndoStep[] = [];
  let open: OpenStep | null = null;
  let group: string | undefined;
  let selection: SourceSelection = { anchor: 0, head: 0 };

  // Monaco's undo stop: the open step is finished. One that ended where it
  // started (code typed and taken back in its block) is nothing to undo.
  const stop = () => {
    if (open && open.from !== text) done.push({ edits: open.edits, before: open.before, after: open.after });
    open = null;
  };
  // Monaco's edit: it joins the open step or starts one, which drops the redo steps.
  const edit = (patches: readonly SourcePatch[], options?: RenderedPatchOptions) => {
    if (!open) {
      open = { edits: [], before: options?.before, from: text };
      undone = [];
    }
    let delta = 0;
    const forward = [...patches].sort((a, b) => a.from - b.from || a.to - b.to);
    const backward = forward.map(patch => {
      const from = patch.from + delta;
      delta += patch.insert.length - (patch.to - patch.from);
      return { from, to: from + patch.insert.length, insert: text.slice(patch.from, patch.to), expected: patch.insert };
    });
    open.edits.push({ forward, backward });
    text = applyPatches(text, forward);
    open.after = options?.after;
    if (options?.after) selection = options.after;
    onChange(text);
  };

  return {
    getValue: () => text,
    // An outside replacement (a file opened or reloaded): a new history.
    setValue(value) {
      base = value;
      text = value;
      steps = [];
      done = [];
      undone = [];
      open = null;
      group = undefined;
      selection = { anchor: 0, head: 0 };
      onChange(text);
    },
    base: () => base,
    steps: () => steps,
    applyPatches(patches, options) {
      if (patches.length === 0) return;
      if (!options?.group || options.group !== group) stop();
      steps.push({ kind: "patches", patches: [...patches], options });
      group = options?.group;
      edit(patches, options);
      if (!group) stop();
    },
    history(direction, readOnly) {
      group = undefined;
      stop();
      const step = readOnly ? undefined : (direction === "undo" ? done : undone).pop();
      if (step) {
        (direction === "undo" ? undone : done).push(step);
        steps.push({ kind: "history", direction });
        const undoes = direction === "undo";
        const changes = undoes ? step.edits.map(({ backward }) => backward).reverse() : step.edits.map(({ forward }) => forward);
        for (const patches of changes) text = applyPatches(text, patches);
        // Without a place the person was at, after the first changed text, as the editor does.
        const [first] = changes.at(-1)!;
        const edge = first.from + first.insert.length;
        selection = (undoes ? step.before : step.after) ?? { anchor: edge, head: edge };
        onChange(text);
      }
      return { text, selection };
    },
    replaceAll(next) {
      group = undefined;
      stop();
      steps.push({ kind: "format", text: next });
      edit([{ from: 0, to: text.length, expected: text, insert: next }]);
      stop();
    },
  };
}

/** Patch offsets are into `text` as it was before any of them, as the editor applies an edit. */
function applyPatches(text: string, patches: readonly SourcePatch[]): string {
  let result = "";
  let cursor = 0;
  for (const patch of patches) {
    result += text.slice(cursor, patch.from) + patch.insert;
    cursor = patch.to;
  }
  return result + text.slice(cursor);
}

export type SourceEditorApi = {
  /** Explicit Prettier format as one undoable edit. Throws on failure. */
  formatSource(): Promise<boolean>;
  /** Checked rendered-view patches as one undoable edit. */
  applyExternalPatches(patches: SourcePatch[], options?: RenderedPatchOptions): void;
  history(direction: "undo" | "redo"): SourceHistoryResult;
  focus(): void;
  /** Scroll source[from, to) into view and flash it; `focus` puts the cursor at its start. */
  revealRange(from: number, to: number, focus: boolean): void;
  /**
   * Where the person is, if they used the editor since it last showed: its
   * selection once its text took the keyboard, else the line at the top once
   * they scrolled it. Null when they did neither.
   */
  place(): NotePlace | null;
  /** Show a place from Rendered: select it, scroll it into view and take the keyboard, or bring `top`'s line to the top. */
  showPlace(place: NotePlace): void;
};

/**
 * What the source editor's shell hands the code editor when it loads: the
 * buffer to replay, the sync that tells outside replacements from the
 * editor's own echoes, and the one API the parent holds, which sends each
 * call to the buffer until the code editor attaches and to the editor after.
 */
export type SourceSurface = Pick<SourceEditorApi, "focus" | "revealRange" | "place" | "showPlace">;
export type SourceHandoff = {
  /** The parent's latest callback for changed text, and whether the file cannot be changed now (undo and redo do nothing then, as in the editor). */
  connect(parent: { onChange: (text: string) => void; readOnly: boolean }): void;
  buffer: SourceBuffer;
  documentSync: ReturnType<typeof createModelDocumentSync>;
  api: SourceEditorApi;
  attached(): boolean;
  attach(editor: SourceEditorApi): void;
  /** A touch input can display the buffer while the buffer continues to own editing and history. */
  attachSurface(surface: SourceSurface): () => void;
  detach(): void;
};

export function createSourceHandoff(text: string, docId: number): SourceHandoff {
  let parent: { onChange: (text: string) => void; readOnly: boolean } = { onChange: () => {}, readOnly: false };
  const documentSync = createModelDocumentSync({ text, docId });
  const buffer = createSourceBuffer(text, (next) => {
    documentSync.emitted(next);
    parent.onChange(next);
  });
  let editor: SourceEditorApi | null = null;
  // Asked for before the editor showed: done when it attaches.
  let surface: SourceSurface | null = null;
  let pendingFocus = false;
  let pendingReveal: { from: number; to: number; focus: boolean } | null = null;
  let pendingPlace: NotePlace | null = null;
  function attachSurface(next: SourceSurface) {
    surface = next;
    if (pendingPlace) next.showPlace(pendingPlace);
    if (pendingReveal) next.revealRange(pendingReveal.from, pendingReveal.to, pendingReveal.focus);
    else if (pendingFocus) next.focus();
    pendingPlace = null;
    pendingReveal = null;
    pendingFocus = false;
    return () => { if (surface === next) surface = null; };
  }
  return {
    connect(next) {
      parent = next;
    },
    buffer,
    documentSync,
    attached: () => editor !== null,
    attach(next) {
      editor = next;
      attachSurface(next);
    },
    attachSurface,
    detach() {
      if (surface === editor) surface = null;
      editor = null;
    },
    api: {
      async formatSource() {
        if (editor) return editor.formatSource();
        const current = buffer.getValue();
        const formatted = await formatMarkdown(current);
        // The editor may have loaded meanwhile; it formats its own text.
        if (editor) return (editor as SourceEditorApi).formatSource();
        if (buffer.getValue() !== current) throw new Error("Format failed: the text changed while formatting. Try again.");
        if (formatted === current) return false;
        buffer.replaceAll(formatted);
        return true;
      },
      applyExternalPatches(patches, options) {
        if (editor) editor.applyExternalPatches(patches, options);
        else buffer.applyPatches(patches, options);
      },
      history(direction) {
        return editor ? editor.history(direction) : buffer.history(direction, parent.readOnly);
      },
      focus() {
        if (surface) surface.focus();
        else pendingFocus = true;
      },
      revealRange(from, to, focus) {
        if (surface) surface.revealRange(from, to, focus);
        else pendingReveal = { from, to, focus };
      },
      // The person has not used an editor that has not shown.
      place: () => surface?.place() ?? null,
      showPlace(place) {
        if (surface) surface.showPlace(place);
        else pendingPlace = place;
      },
    },
  };
}
