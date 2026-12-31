import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Undo2, Redo2, Keyboard } from "lucide-react";
import { useWorkbenchPresentation } from "../workbench/WorkbenchPresentation";
import type { DocumentSnapshot, SourcePatch } from "@/features/document";
import type { CommentMark, NoteCommentRequest } from "@/features/comments";
import { Banner, BannerAction, LoadingLine, type Shortcut } from "@/features/design-system";
import { moduleLoader, useModule } from "@/lib/moduleLoader";
import type { ComponentDefinition } from "../document/componentCatalog";
import type { NotePlace } from "./renderedHistory";
import type { TypedEdit } from "@/lib/documentStore";
import type { WriteIn } from "../document/writeIn";
import { createSourceHandoff, type HistoryOwner, type SourceEditorApi } from "./sourceBuffer";

export { parseErrorPosition } from "@/lib/sourceDiagnostics";

export type { SourceEditorApi };

/** The note's commented text, and the Comment actions when the person may comment. */
export type SourceComments = {
  /** Where the commented text is in `source`. Marks placed in other text wait for the next. */
  marks: readonly CommentMark[];
  source: string;
  /** Offer Comment on a selection (and Comment on section on a heading, with `sections`). */
  canComment: boolean;
  /** Only the connection keeps the person from commenting: Comment shows over a selection, off, saying so. */
  offline?: boolean;
  /** A detached thread is being attached again: Comment reads Attach here, and attaches it to the selection. */
  attaching?: boolean;
  /** Headings take section comments (notes). */
  sections: boolean;
  /** The key that comments, shown on the Comment button. */
  shortcut?: Shortcut;
  /** A marker (`focus`: the keyboard goes to the thread) or commented text was chosen. */
  onOpen: (threadId: string, focus: boolean) => void;
  /** Comment on part of `source`, the editor's text. */
  onComment: (request: NoteCommentRequest, source: string) => void;
};

export interface SourceEditorProps {
  initialText: string;
  /**
   * Authoritative document text/format from the workbench. Typing flows
   * model -> store; older acknowledgements may briefly lag the model. Only
   * a genuine outside replacement resets the model and its undo history.
   */
  documentText: string;
  format: DocumentSnapshot["format"];
  /**
   * Store-side document identity (bumps on every file open, even when the
   * new bytes equal the old ones). A change forces a model reset so the
   * previous document's undo history never leaks into the new one.
   */
  documentId: number;
  /**
   * Explicit Monaco language for non-note workspace files: `json` for
   * native scenes/sidecars, `d2` for diagram sources (small local Monarch
   * grammar, never parsed as MDX), `plaintext` otherwise. Defaults to the
   * document format's Markdown/MDX language.
   */
  editorLanguage?: "markdown" | "mdx" | "json" | "plaintext" | "d2";
  /** Current workspace listing for contextual resource-path suggestions. */
  workspacePaths?: readonly string[];
  componentCatalog?: readonly ComponentDefinition[];
  visible: boolean;
  /** Latest render error message, if any; parsed for line info into markers. */
  renderError: string | null;
  /** Exact old-source patches when the editor can faithfully describe its transaction. */
  captureChanges?: boolean;
  /**
   * Whose Undo and Redo these are. Given from the start or not at all; what it
   * answers may change. With it, `onChange` says exactly what was typed.
   */
  historyOwner?: HistoryOwner;
  /**
   * Someone composes text here (Japanese, a phone keyboard's word), or has
   * finished: others' changes must wait, because one under a composition
   * scrambles it.
   */
  onComposing?: (on: boolean) => void;
  onChange: (text: string, patches?: SourcePatch[], typed?: TypedEdit) => void;
  onCursor: (line: number, column: number) => void;
  onSave: () => void;
  /** Set while mounted: calls reach the code editor once it has loaded, and the text kept without it before. */
  apiRef: React.RefObject<SourceEditorApi | null>;
  /** Why the text cannot be changed here, or null (the default) when it can. Monaco shows it when someone tries to type. */
  readOnly?: string | null;
  comments?: SourceComments | null;
  /**
   * A newer saved version the note took while open, such as an agent's
   * section (src/features/document/writeIn.ts). When the editor shows that
   * version and it added to the end of the text shown before, the added
   * text types in (sourceTypeIn.ts). Display only.
   */
  writeIn?: WriteIn | null;
  /** Called once the code editor, which loads on first use, shows the text. */
  onShown?: () => void;
}


// Monaco and the editor around it are about half of the project page's
// code, so they load in their own chunk the first time a Source, Split or
// Code view shows (the service worker has them cached for offline use).
const touchEditor = moduleLoader(() => import("./TouchSourceEditor"));
const codeEditor = moduleLoader(() => import("./MonacoSourceEditor"));

/** Start loading the code editor, for example when the pointer reaches the view switch. */
export function preloadSourceEditor(): void {
  (window.matchMedia("(pointer: coarse)").matches ? touchEditor : codeEditor).preload();
}

/**
 * A file's source: the code editor (Monaco) once it has shown. Until then
 * the text and its undo history are kept here without it (see
 * `createSourceBuffer`), so a note read and edited only in Rendered, or a
 * drawing only on its canvas, never loads Monaco.
 */
export function SourceEditor(props: SourceEditorProps) {
  const presentation = useWorkbenchPresentation();
  const { visible, apiRef, documentText, documentId, onChange: changed, readOnly, historyOwner } = props;
  const [handoff] = useState(() => createSourceHandoff(props.initialText, props.documentId));
  // Setting the model from props also emits a change. A shared review can
  // arrive meanwhile, and must never interpret that echo as a suggestion.
  const onChange = useMemo<SourceEditorProps["onChange"]>(() => handoff.documentSync.editsOnly(changed), [changed, handoff]);
  useEffect(() => {
    handoff.connect({ onChange, readOnly: Boolean(readOnly), historyOwner });
  }, [handoff, onChange, readOnly, historyOwner]);
  useEffect(() => {
    apiRef.current = handoff.api;
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, handoff]);
  // Until the code editor has loaded, outside replacements (a reload, a
  // copy saved elsewhere) reset the buffer; after, the editor does it.
  useEffect(() => {
    if (!handoff.attached()) handoff.documentSync.receive(handoff.buffer, { text: documentText, docId: documentId });
  }, [documentId, documentText, handoff]);

  // Choose the input on first display. Keeping that choice preserves focus,
  // composition and history if later typing crosses the native bridge's limit.
  const [mode, setMode] = useState<"touch" | "code" | "code-with-touch-controls" | null>(null);
  if (visible && !mode) {
    setMode(window.matchMedia("(pointer: coarse)").matches ? "touch" : "code");
  }
  const pendingPlace = useRef<NotePlace | null>(null);
  const originalShown = props.onShown;
  const fullShown = useCallback(() => {
    if (pendingPlace.current) {
      handoff.api.showPlace(pendingPlace.current);
      pendingPlace.current = null;
    }
    originalShown?.();
  }, [handoff, originalShown]);
  const touch = useModule(touchEditor, mode === "touch");
  const showCode = mode === "code" || mode === "code-with-touch-controls";
  const code = useModule(codeEditor, showCode);
  const { module, error, retry } = code;
  const shown = mode !== null;
  if (mode === "touch" && touch.module) {
    const { TouchSourceEditor } = touch.module;
    return <TouchSourceEditor {...props} onChange={onChange} handoff={handoff} onFull={() => { pendingPlace.current = handoff.api.place(); setMode("code-with-touch-controls"); }} />;
  }
  if (mode === "touch" && touch.error) {
    return <Banner tone="danger" action={<BannerAction onClick={touch.retry}>Try again</BannerAction>}>The source editor could not load.</Banner>;
  }
  if (showCode && module) {
    const { MonacoSourceEditor } = module;
    const editor = <MonacoSourceEditor {...props} onChange={onChange} handoff={handoff} onShown={fullShown} />;
    if (mode === "code") return editor;
    // iOS can send Undo to Monaco's input textarea without undoing the document.
    return <div hidden={!visible} className="relative flex h-full min-h-0 flex-col" style={{ paddingTop: presentation.topInset }}>
      <div role="group" aria-label="Source history" className="touch-source-tools" hidden={presentation.focus} onMouseDown={event => event.preventDefault()}>
        <button type="button" aria-label="Undo" disabled={Boolean(readOnly)} onClick={() => handoff.api.history("undo")}><Undo2 /></button>
        <button type="button" aria-label="Redo" disabled={Boolean(readOnly)} onClick={() => handoff.api.history("redo")}><Redo2 /></button>
        <button type="button" aria-label="Hide keyboard" onClick={() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }}><Keyboard /></button>
      </div>
      <div className="min-h-0 flex-1">{editor}</div>
    </div>;
  }
  return (
    <div hidden={!visible} className="relative flex h-full w-full flex-col">
      {error ? (
        <Banner tone="danger" action={<BannerAction onClick={retry}>Try again</BannerAction>}>
          The code editor could not load.
        </Banner>
      ) : (
        shown && <LoadingLine label="Loading the code editor" />
      )}
    </div>
  );
}
