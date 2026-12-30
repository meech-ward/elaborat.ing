import { useEffect, useRef, useState } from "react";
import * as monaco from "monaco-editor";
import { applyMonacoTheme, setupMonaco } from "./monacoSetup";
import { getAppearanceTokens, useAppearance } from "@/features/appearance";
import { completeSource } from "./completions";
import { formatMarkdown } from "./formatMarkdown";
import { DRAFT_MARK, isHeadingLine, type CommentMark, type NoteCommentRequest } from "@/features/comments";
import { CommentActionButton, CommentMarker, commentHighlightClass, isApplePlatform, OUTSIDE_CHANGE, OUTSIDE_CHANGE_MS } from "@/features/design-system";
import { parseErrorPosition, type SourceEditorProps } from "./SourceEditor";
import type { SourceEditorApi, SourceHandoff } from "./sourceBuffer";
import type { RenderedPatchOptions, SourceSelection } from "./renderedHistory";
import type { SourcePatch } from "@/features/document";
import { onPressed, type Point } from "@/lib/typedIn";
import { MonacoFile } from "./monacoFile";
import { languageForFormat } from "./modelSync";
import { appendedFrom, mapThroughText } from "../document/writeIn";
import { typeInSource, type SourceTypeIn } from "./sourceTypeIn";
import { sourceChangePatches } from "./sourceChangePatches";
import { mapReadingOffset } from "./readingOffset";
import { changesFrom, formatPatches } from "./sourceBuffer";
import { movedOffset, movedSelection } from "./movedOffset";
import { createTypingSteps } from "./typingSteps";
import { watchComposition } from "./composition";

/**
 * VS Code-like Markdown/MDX source editor (Monaco, workers bundled locally).
 * It loads in its own chunk when a Source, Split or Code view first shows
 * (see `SourceEditor`), and takes over the text and undo history the
 * shell kept until then.
 *
 * - One Monaco model per mount. The parent keeps this component mounted and
 *   hides it in rendered mode, so undo history survives mode switches.
 * - Rendered-view patches arrive via `applyExternalPatches` as a single
 *   undoable edit, so Ctrl+Z after a mode switch restores the source.
 * - No implicit formatting: formatOnType/formatOnPaste stay off and the only
 *   formatter is the explicit Format action (button or Shift+Alt+F).
 * - Multi-cursor via Alt+Click (Monaco default), next occurrence via
 *   Ctrl/Cmd+D (Monaco default), all occurrences via Ctrl/Cmd+Shift+L
 *   (bound explicitly below so it holds on every platform).
 */

/** The comment markers beside the lines, one per line with commented text. */
type RailMarker = { line: number; top: number; ids: string[]; active: boolean; label: string };

const LINE_HEIGHT = 22;
/** A key pressed in the editor this recently counts as typing: the view does not follow what a newer saved version added. */
const TYPING_MS = 3000;

// A model keeps a file's byte order mark out of its text and offsets
// (`getValue()` leaves it off) and gives it back when asked. The app's text
// and offsets are the file's, mark included, so every exchange converts.
const files = new WeakMap<monaco.editor.ITextModel, MonacoFile>();
const fileModel = (model: monaco.editor.ITextModel) => files.get(model)!;
const fileText = (model: monaco.editor.ITextModel) => fileModel(model).getValue();
const positionAt = (model: monaco.editor.ITextModel, offset: number) => fileModel(model).positionAt(offset);
const offsetAt = (model: monaco.editor.ITextModel, position: monaco.IPosition) => fileModel(model).offsetAt(position);

/**
 * Whether the person follows the end of the text: it is in view, or within
 * about a line (as it always is when all of it fits), and they have nothing
 * selected and typed nothing here in the last few seconds.
 */
function followingEnd(editor: monaco.editor.IStandaloneCodeEditor, typedAt: number): boolean {
  if (editor.getSelections()?.some((selection) => !selection.isEmpty())) return false;
  if (editor.hasTextFocus() && performance.now() - typedAt < TYPING_MS) return false;
  return editor.getScrollTop() + editor.getLayoutInfo().height >= editor.getScrollHeight() - LINE_HEIGHT;
}

/**
 * Scroll a line near the top of the view, as far as the text goes (Monaco's
 * reveal near top). Monaco animates a scroll only while smoothScrolling is
 * on, which would also animate the person's own scrolling, so it is on for
 * this one scroll; at once with reduced motion.
 */
function revealNearTop(editor: monaco.editor.IStandaloneCodeEditor, lineNumber: number, reduce: boolean): void {
  if (reduce) {
    editor.revealLineNearTop(lineNumber, monaco.editor.ScrollType.Immediate);
    return;
  }
  editor.updateOptions({ smoothScrolling: true });
  editor.revealLineNearTop(lineNumber, monaco.editor.ScrollType.Smooth);
  editor.updateOptions({ smoothScrolling: false });
}

/** The parts of Monaco's suggestion list that its public API leaves out. */
type SuggestController = monaco.editor.IEditorContribution & {
  model: {
    /** 0 while there is no list and none is being made. */
    state: number;
    onDidSuggest: monaco.IEvent<{ completionModel: { items: readonly { completion: monaco.languages.CompletionItem }[] } }>;
    onDidCancel: monaco.IEvent<{ retrigger: boolean }>;
  };
  widget: { value: { getFocusedItem(): { item: { completion: monaco.languages.CompletionItem } } | undefined; selectNext(): boolean } };
  cancelSuggestWidget(): void;
};
const suggestions = (editor: monaco.editor.IStandaloneCodeEditor) => editor.getContribution<SuggestController>("editor.contrib.suggestController");

/** An open suggestion list counts as composing. One that closes ends nothing while text is still `composed`. */
function suggesting(editor: monaco.editor.IStandaloneCodeEditor, composition: ReturnType<typeof watchComposition>, composed: () => boolean): monaco.IDisposable {
  const model = suggestions(editor)?.model;
  const listeners = model && [
    model.onDidSuggest(({ completionModel }) => {
      if (completionModel.items.some(({ completion }) => completion.kind !== monaco.languages.CompletionItemKind.Text)) composition.active();
    }),
    model.onDidCancel(({ retrigger }) => {
      if (!retrigger && !composed()) composition.ended();
    }),
  ];
  return { dispose: () => listeners?.forEach((listener) => listener.dispose()) };
}

/**
 * Text that moves the caret closes an open suggestion list. When someone else's
 * change did that, the returned function opens it again, with the same entry chosen.
 */
function keepSuggestions(editor: monaco.editor.IStandaloneCodeEditor): () => void {
  const controller = suggestions(editor);
  if (!controller?.model.state) return () => {};
  const chosen = () => {
    const label = controller.widget.value.getFocusedItem()?.item.completion.label;
    return typeof label === "string" ? label : label?.label;
  };
  const before = chosen();
  return () => {
    if (controller.model.state) return;
    const once = [
      controller.model.onDidSuggest(() => {
        for (const listener of once) listener.dispose();
        const first = chosen();
        while (before !== undefined && chosen() !== before && controller.widget.value.selectNext() && chosen() !== first);
      }),
      controller.model.onDidCancel(({ retrigger }) => {
        if (!retrigger) for (const listener of once) listener.dispose();
      }),
    ];
    editor.trigger("elaborating.outside", "editor.action.triggerSuggest", { auto: true });
  };
}

export type MonacoSourceEditorProps = Omit<SourceEditorProps, "apiRef" | "initialText"> & { handoff: SourceHandoff };

export function MonacoSourceEditor(props: MonacoSourceEditorProps) {
  const { appearance } = useAppearance();
  const { visible, readOnly } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);
  const documentSyncRef = useRef<SourceHandoff["documentSync"] | null>(null);
  // Comments: the markers beside the lines and the Comment button under a
  // selection, placed from the editor's own positions as it scrolls.
  const [rail, setRail] = useState<{ shown: boolean; markers: RailMarker[] }>({ shown: false, markers: [] });
  const [commentButton, setCommentButton] = useState<{ top: number; left: number } | null>(null);
  /** What was set last. Setting the same again would still leave React something to do after every key. */
  const beside = useRef({ rail, commentButton });
  const commentMarksRef = useRef<((marks: readonly CommentMark[], source: string) => void) | null>(null);
  // What a newer saved version added, writing in (sourceTypeIn.ts).
  const typingRef = useRef<SourceTypeIn | null>(null);
  // Whether the person used the editor since it last showed, for its place
  // when the view switches to Rendered (SourceEditorApi.place): its text took
  // the keyboard, or they scrolled it (the wheel, a touch, the scroll bar).
  const usedRef = useRef({ text: false, scroll: false });
  // When a key was last pressed in the editor (see TYPING_MS).
  const typedAtRef = useRef(-Infinity);
  // Latest callbacks without rebinding the mount-once editor. Assigned in
  // an effect (never during render) so memoization stays valid.
  const live = useRef(props);
  useEffect(() => {
    live.current = props;
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    setupMonaco();

    // The text the shell's buffer started from; its steps are replayed below.
    const { handoff } = live.current;
    const model = monaco.editor.createModel(
      handoff.buffer.base(),
      "mdx",
      monaco.Uri.parse(
        `inmemory://elaborating/${crypto.randomUUID()}.mdx`,
      ),
    );
    const file = new MonacoFile(model, handoff.buffer.base());
    files.set(model, file);
    modelRef.current = model;
    // The shell's sync, which already knows the text the parent has heard.
    const documentSync = handoff.documentSync;
    documentSyncRef.current = documentSync;

    const editor = monaco.editor.create(container, {
      model,
      // C5's source pane: 13/22 code, the line numbers in a 22px column
      // at the pane's edge and the text 16px after them (the fold arrows
      // show in that gap on hover), 14px above the first line and below
      // the last, no line along the scroll bar.
      // The palette's code font replaces this at once (see the appearance effect).
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 13,
      lineHeight: 22,
      glyphMargin: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 0,
      minimap: { enabled: false },
      wordWrap: "on",
      padding: { top: 14, bottom: 14 },
      overviewRulerBorder: false,
      // No overview ruler: C5's source pane has no marks along the scroll bar.
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollBeyondLastLine: false,
      automaticLayout: true,
      renderWhitespace: "selection",
      stickyScroll: { enabled: false },
      fixedOverflowWidgets: true,
      // Keep word suggestions local to this model, like our own providers.
      wordBasedSuggestions: "currentDocument",
      quickSuggestions: { other: true, comments: false, strings: true },
      // A completed word still starts a new line when its automatic
      // suggestion would only replace it with the same text.
      acceptSuggestionOnEnter: "smart",
      // The suggestions list reads as the library's menus: rows of names
      // (no kind icons) at a menu row's height and size (index.css draws
      // the rest).
      suggest: { showIcons: false },
      suggestLineHeight: 30,
      suggestFontSize: 13,
      // Explicit formatting only: never format on type, paste, or save.
      formatOnType: false,
      formatOnPaste: false,
      // Monaco's optional paste providers wait on the clipboard and cancel
      // on any model change. A shared edit can arrive during that wait.
      // Keep ordinary paste synchronous in the shared editor.
      pasteAs: { enabled: !live.current.historyOwner },
      // This is prose: curly quotes and other look-alike letters are
      // ordinary text here, not boxed as suspicious. Invisible characters
      // still show.
      unicodeHighlight: { ambiguousCharacters: false },
    });
    editorRef.current = editor;
    let renderedGroup: string | undefined;
    let applyingRendered = false;
    // Where each rendered edit's group of patches started and ended (their
    // RenderedPatchOptions), by the model's alternative version id after it,
    // which undo and redo return to. Undo from Rendered puts the caret where
    // the undone group started, and redo where it ended, as the source
    // buffer does: Monaco restores an edit's cursor only with focus.
    const recorded = new Map<number, { before?: SourceSelection; after?: SourceSelection }>();
    // Replaying the shell's steps: the parent already has their text.
    let replaying = false;
    // Always advance these on model events, including replay and outside
    // flushes. The next edit's ranges belong to the model just shown.
    let previousFileText = fileText(model);
    let previousBomLength = Number(fileText(model).startsWith("\ufeff"));
    // For text whose history is kept elsewhere: the steps of Undo typing
    // makes, and where the caret was before an edit. The caret moves after the
    // model has said what changed.
    const steps = createTypingSteps();
    let placing = false;
    let composing = false;
    const caret = (): SourceSelection => {
      const selection = editor.getSelection();
      return selection
        ? { anchor: offsetAt(model, selection.getSelectionStart()), head: offsetAt(model, selection.getPosition()) }
        : { anchor: 0, head: 0 };
    };
    let caretBefore: SourceSelection = { anchor: 0, head: 0 };
    const composition = watchComposition((on) => live.current.onComposing?.(on));
    const selectionAt = (selection: SourceSelection) => {
      const anchor = positionAt(model, selection.anchor);
      const head = positionAt(model, selection.head);
      return new monaco.Selection(
        anchor.lineNumber,
        anchor.column,
        head.lineNumber,
        head.column,
      );
    };

    // Global language registration must be torn down on unmount, and so
    // must the keybindings of the editor's actions below.
    const disposables: monaco.IDisposable[] = ["mdx", "d2"].map((language) =>
      monaco.languages.registerCompletionItemProvider(language, {
        triggerCharacters: ["<", " ", '"', "'", ":", ".", ">"],
        provideCompletionItems(completionModel, position, context) {
          if (completionModel !== model || !live.current.visible)
            return { suggestions: [] };
          // A space opens suggestions inside a tag or after a key, not at
          // the start of a line (an indent, or a space on an empty line).
          if (
            context.triggerKind ===
              monaco.languages.CompletionTriggerKind.TriggerCharacter &&
            context.triggerCharacter === " " &&
            model
              .getLineContent(position.lineNumber)
              .slice(0, position.column - 1)
              .trim() === ""
          )
            return { suggestions: [] };
          const suggestions = completeSource({
            text: model.getValue(),
            offset: model.getOffsetAt(position),
            language: model.getLanguageId(),
            workspacePaths: live.current.workspacePaths,
            componentCatalog: live.current.componentCatalog,
            offersNext: true,
          });
          return {
            suggestions: suggestions.map((item) => ({
              label: item.label,
              filterText:
                item.kind === "component" &&
                model
                  .getValueInRange(
                    monaco.Range.fromPositions(
                      model.getPositionAt(item.from),
                      model.getPositionAt(item.to),
                    ),
                  )
                  .startsWith("<")
                  ? "<" + item.label
                  : item.label,
              kind:
                item.kind === "file"
                  ? monaco.languages.CompletionItemKind.File
                  : item.kind === "property"
                    ? monaco.languages.CompletionItemKind.Property
                    : item.kind === "value"
                      ? monaco.languages.CompletionItemKind.EnumMember
                      : item.kind === "node"
                        ? monaco.languages.CompletionItemKind.Reference
                        : monaco.languages.CompletionItemKind.Snippet,
              detail: item.detail,
              insertText: item.insertText,
              insertTextRules: item.snippet
                ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                : undefined,
              range: monaco.Range.fromPositions(
                model.getPositionAt(item.from),
                model.getPositionAt(item.to),
              ),
              // Accepting a component that embeds a file lists the project's
              // files at once, and choosing one moves on past its quotes.
              command: item.choosesFile
                ? { id: "editor.action.triggerSuggest", title: "Choose a file" }
                : item.kind === "file"
                  ? { id: "jumpToNextSnippetPlaceholder", title: "Continue" }
                  : undefined,
            })),
          };
        },
      }),
    );

    // Keys bound as actions run only in the editor that has focus. (Monaco's
    // addCommand binds a key for every editor on the page, and the last
    // editor created would take it.)
    // Explicit format (Shift+Alt+F), undoable, Prettier.
    disposables.push(
      editor.addAction({
        id: "elaborating.format-source",
        label: "Format Source (Prettier)",
        keybindings: [
          monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF,
        ],
        run() {
          void api.formatSource().catch(() => undefined);
        },
      }),
      // All occurrences of the selection (Shift+Cmd/Ctrl+L), guaranteed bound.
      editor.addAction({
        id: "elaborating.select-all-occurrences",
        label: "Select All Occurrences",
        keybindings: [
          monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyL,
        ],
        run() {
          void editor.getAction("editor.action.selectHighlights")?.run();
        },
      }),
      // Save from inside the editor (Ctrl/Cmd+S).
      editor.addAction({
        id: "elaborating.save",
        label: "Save",
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
        run() {
          live.current.onSave();
        },
      }),
    );
    // Undo and Redo of text whose history is kept elsewhere. Only in the text:
    // in the Find box they undo what was typed there. When the owner has no
    // answer, the key does what Monaco's own binding does.
    if (live.current.historyOwner) {
      const { KeyMod, KeyCode } = monaco;
      const history = (direction: "undo" | "redo") => {
        if (!handoff.owned(direction)) editor.trigger("keyboard", direction, null);
      };
      const inText = { keybindingContext: "editorTextFocus" };
      disposables.push(
        editor.addAction({ id: "elaborating.undo", label: "Undo", keybindings: [KeyMod.CtrlCmd | KeyCode.KeyZ], ...inText, run: () => history("undo") }),
        editor.addAction({
          id: "elaborating.redo",
          label: "Redo",
          keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ, ...(isApplePlatform() ? [] : [KeyMod.CtrlCmd | KeyCode.KeyY])],
          ...inText,
          run: () => history("redo"),
        }),
      );
    }
    // Comments: commented text as decorations, which move with edits until
    // the next marks arrive; markers and the Comment button follow them.
    const markDecorations = editor.createDecorationsCollection();
    const flashDecorations = editor.createDecorationsCollection();
    let marked: { decoration: string; mark: CommentMark }[] = [];
    let flashTimer = 0;
    const outsideTimers = new Set<number>();
    const canCommentKey = editor.createContextKey<boolean>("elaboratingCanComment", false);
    const onHeadingKey = editor.createContextKey<boolean>("elaboratingOnHeading", false);
    const attachingKey = editor.createContextKey<boolean>("elaboratingAttaching", false);
    const headingAt = (lineNumber: number) => {
      // Undo can take the last lines away before the cursor leaves them.
      if (lineNumber > model.getLineCount()) return false;
      // Only a line that looks like a heading, or sits over an underline, is checked in full.
      const line = model.getLineContent(lineNumber);
      const next = lineNumber < model.getLineCount() ? model.getLineContent(lineNumber + 1) : "";
      if (!/^ {0,3}#/.test(line) && !/^ {0,3}(?:=+|-+)[ \t]*$/.test(next)) return false;
      return isHeadingLine(model.getValue(), model.getOffsetAt({ lineNumber, column: 1 }));
    };
    const updateComments = () => {
      const comments = live.current.comments;
      const layout = editor.getLayoutInfo();
      const scrollTop = editor.getScrollTop();
      const lines = new Map<number, { ids: string[]; active: boolean }>();
      for (const { decoration, mark } of marked) {
        const range = model.getDecorationRange(decoration);
        if (!range || range.isEmpty() || mark.id === DRAFT_MARK || mark.suggestion) continue;
        const group = lines.get(range.startLineNumber) ?? { ids: [], active: false };
        group.ids.push(mark.id);
        group.active ||= mark.active;
        lines.set(range.startLineNumber, group);
      }
      const markers: RailMarker[] = [];
      for (const [line, group] of lines) {
        const top = editor.getTopForLineNumber(line) - scrollTop + (LINE_HEIGHT - 18) / 2;
        if (top < -LINE_HEIGHT || top > layout.height) continue;
        const count = group.ids.length;
        markers.push({ line, top, ids: group.ids, active: group.active, label: `${count} ${count === 1 ? "thread" : "threads"} on line ${line}` });
      }
      const nextRail = { shown: lines.size > 0, markers };
      if (JSON.stringify(beside.current.rail) !== JSON.stringify(nextRail)) {
        beside.current.rail = nextRail;
        setRail(nextRail);
      }
      const selection = editor.getSelection();
      let button: { top: number; left: number } | null = null;
      if ((comments?.canComment || comments?.offline) && selection && !selection.isEmpty() && editor.hasTextFocus()) {
        // Beside the selection's end, on its line, where there is room for
        // it; else over the selection, at its start, so the lines after it
        // stay in view; else under it, when it starts at the top.
        const start = editor.getScrolledVisiblePosition(selection.getStartPosition());
        const end = editor.getScrolledVisiblePosition(selection.getEndPosition());
        const left = (at: { left: number }) => Math.max(layout.contentLeft, Math.min(at.left, layout.width - 200));
        const shown = (at: { top: number; height: number } | null) => at !== null && at.top >= 0 && at.top <= layout.height - at.height;
        if (end && shown(end) && end.left + 12 + 180 <= layout.width - layout.verticalScrollbarWidth) {
          button = { top: Math.max(0, Math.min(end.top + end.height / 2 - 16, layout.height - 40)), left: end.left + 12 };
        } else if (start && shown(start) && start.top - 44 >= 0) {
          button = { top: start.top - 44, left: left(start) };
        } else if (end && shown(end)) {
          button = { top: Math.min(end.top + end.height + 4, layout.height - 40), left: left({ left: end.left - 48 }) };
        }
      }
      const was = beside.current.commentButton;
      if (was?.top !== button?.top || was?.left !== button?.left) {
        beside.current.commentButton = button;
        setCommentButton(button);
      }
      canCommentKey.set(Boolean(comments?.canComment));
      onHeadingKey.set(Boolean(comments?.canComment && comments.sections && selection?.isEmpty() && headingAt(selection.startLineNumber)));
      attachingKey.set(Boolean(comments?.attaching));
    };
    commentMarksRef.current = (marks, source) => {
      // Marks placed in other text (typing ran ahead) wait for the next set.
      if (source === fileText(model)) {
        const ids = markDecorations.set(
          marks.map((mark) => ({
            range: monaco.Range.fromPositions(positionAt(model, mark.from), positionAt(model, mark.to)),
            options: {
              inlineClassName: mark.suggestion ? "suggestion-highlight" : commentHighlightClass({ active: mark.active }),
              hoverMessage: mark.suggestion ? { value: "```text\n" + mark.suggestion + "\n```" } : undefined,
              stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            },
          })),
        );
        marked = ids.map((decoration, index) => ({ decoration, mark: marks[index] }));
      }
      updateComments();
    };
    const commentOn = (request: NoteCommentRequest) => live.current.comments?.onComment(request, fileText(model));
    disposables.push(
      // The comment key comments on the selection, or on the heading the
      // cursor is on. Elsewhere it is left to the page (it shows or hides
      // the comments). While a detached thread is attached again, the key
      // and the menu attach it there instead (Attach here).
      editor.addAction({
        id: "elaborating.comment",
        label: "Comment",
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM],
        precondition: "elaboratingCanComment && !elaboratingAttaching && editorHasSelection",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 0,
        run() {
          const selection = editor.getSelection();
          if (!selection || selection.isEmpty()) return;
          commentOn({ kind: "text", from: offsetAt(model, selection.getStartPosition()), to: offsetAt(model, selection.getEndPosition()) });
        },
      }),
      editor.addAction({
        id: "elaborating.comment-section",
        label: "Comment on section",
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM],
        precondition: "elaboratingCanComment && !elaboratingAttaching && !editorHasSelection && elaboratingOnHeading",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 0,
        run() {
          const position = editor.getPosition();
          if (position) commentOn({ kind: "section", offset: offsetAt(model, position) });
        },
      }),
      editor.addAction({
        id: "elaborating.attach",
        label: "Attach here",
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM],
        precondition: "elaboratingCanComment && elaboratingAttaching && editorHasSelection || elaboratingCanComment && elaboratingAttaching && elaboratingOnHeading",
        contextMenuGroupId: "navigation",
        contextMenuOrder: 0,
        run() {
          const selection = editor.getSelection();
          const position = editor.getPosition();
          if (selection && !selection.isEmpty()) commentOn({ kind: "text", from: offsetAt(model, selection.getStartPosition()), to: offsetAt(model, selection.getEndPosition()) });
          else if (position) commentOn({ kind: "section", offset: offsetAt(model, position) });
        },
      }),
      editor.onDidScrollChange(updateComments),
      editor.onDidLayoutChange(updateComments),
      editor.onDidChangeCursorSelection(updateComments),
      editor.onDidFocusEditorText(updateComments),
      editor.onDidBlurEditorText(updateComments),
      // Commented text opens its thread when clicked (not when a selection ends on it).
      editor.onMouseUp((event) => {
        const comments = live.current.comments;
        const position = event.target.position;
        if (!event.event.leftButton || !comments || !position || event.target.type !== monaco.editor.MouseTargetType.CONTENT_TEXT) return;
        if (!editor.getSelection()?.isEmpty()) return;
        const hit = marked
          .filter(({ decoration, mark }) => mark.id !== DRAFT_MARK && model.getDecorationRange(decoration)?.containsPosition(position))
          .sort((a, b) => a.mark.to - a.mark.from - (b.mark.to - b.mark.from))[0];
        if (hit) comments.onOpen(hit.mark.id, false);
      }),
      { dispose: () => { window.clearTimeout(flashTimer); outsideTimers.forEach(timer => window.clearTimeout(timer)); } },
    );

    disposables.push(
      model.onDidChangeContent((event) => {
        // Another text in place of this one (`setValue`): a new history.
        if (event.isFlush) recorded.clear();
        // The editor's view event can precede the model's public event. Publish
        // here, after MonacoFile has applied that same change to the raw source.
        if (!applyingRendered) renderedGroup = undefined;
        const text = fileText(model);
        const owned = Boolean(live.current.historyOwner);
        const patches = live.current.captureChanges || owned ? sourceChangePatches(previousFileText, text, previousBomLength, event) : undefined;
        previousFileText = text;
        previousBomLength = Number(fileText(model).startsWith("\ufeff"));
        if (replaying) return;
        documentSync.emitted(text);
        if (composing) composition.active();
        const before = caretBefore;
        if (owned && patches?.length && !placing) live.current.onChange(text, patches, { group: steps.next(patches, before.head, composing), before });
        else live.current.onChange(text, patches);
        // A caret can keep its line and column while the text before it changes.
        if (owned) queueMicrotask(() => {
          if (!model.isDisposed()) caretBefore = caret();
        });
        updateComments();
      }),
      editor.onDidChangeCursorSelection((event) => {
        caretBefore = caret();
        // Typing moves the caret too. Anything else ends the step.
        if (!placing && (event.reason === monaco.editor.CursorChangeReason.Explicit || event.source === "api")) steps.stop();
      }),
      editor.onDidCompositionStart(() => {
        composing = true;
        composition.active();
      }),
      editor.onDidCompositionEnd(() => {
        composing = false;
        composition.ended();
      }),
      editor.onDidBlurEditorText(composition.ended),
      composition,
      // A list to choose from is no moment for others' changes either: they
      // would close it, or move what is chosen under the person's hand.
      ...(live.current.onComposing ? [suggesting(editor, composition, () => composing)] : []),
      editor.onDidFocusEditorText(() => {
        renderedGroup = undefined;
        editor.pushUndoStop();
        steps.stop();
      }),
      editor.onDidChangeCursorPosition((event) => {
        live.current.onCursor(event.position.lineNumber, event.position.column);
      }),
      editor.onKeyDown(() => {
        typedAtRef.current = performance.now();
      }),
      editor.onDidFocusEditorText(() => {
        usedRef.current.text = true;
      }),
    );
    // Monaco's smart Enter compares only the text before the caret. In
    // "pastel|wood", completing "pastelwood" would insert "wood" twice.
    // Dismiss that completion before the editor handles Enter normally.
    const keepEnding = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const controller = suggestions(editor);
      if (!controller?.model.state) return;
      const item = controller.widget.value.getFocusedItem()?.item.completion;
      if (item?.kind !== monaco.languages.CompletionItemKind.Text) return;
      const at = editor.getPosition();
      const word = at && model.getWordAtPosition(at);
      if (at && word && at.column < word.endColumn && word.word === item.insertText) controller.cancelSuggestWidget();
    };
    container.addEventListener("keydown", keepEnding, true);
    disposables.push({ dispose: () => container.removeEventListener("keydown", keepEnding, true) });
    const scrolled = () => {
      usedRef.current.scroll = true;
    };
    const scrolls = ["wheel", "touchstart", "pointerdown"] as const;
    for (const type of scrolls) container.addEventListener(type, scrolled, { capture: true, passive: true });
    disposables.push({ dispose: () => scrolls.forEach((type) => container.removeEventListener(type, scrolled, { capture: true })) });
    // A press on the text that closed a menu of the app puts the caret there too.
    const pressed = ({ x, y }: Point) => {
      const target = editor.getTargetAtClientPoint(x, y);
      if (target?.position && (target.type === monaco.editor.MouseTargetType.CONTENT_TEXT || target.type === monaco.editor.MouseTargetType.CONTENT_EMPTY)) editor.setPosition(target.position);
    };
    disposables.push({ dispose: onPressed(container, pressed) });

    // The formatted text as one undo step of its own.
    const applyFormatted = (formatted: string) => {
      const selections = editor.getSelections() ?? [];
      editor.pushUndoStop();
      editor.executeEdits("elaborating.format", [
        {
          range: model.getFullModelRange(),
          text: formatted,
          forceMoveMarkers: true,
        },
      ]);
      editor.pushUndoStop();
      if (selections.length > 0) editor.setSelections(selections);
    };
    const api: SourceEditorApi = {
      async formatSource() {
        const bom = file.getValue().startsWith("\uFEFF") ? "\uFEFF" : "";
        const current = file.getValue().slice(bom.length);
        // Prettier loads on the first Format.
        const formatted = await formatMarkdown(current);
        if (model.isDisposed()) return false;
        if (formatted === current) return false;
        // Others may write all the time. One step for Undo, beside whatever came in.
        if (live.current.historyOwner) {
          steps.stop();
          api.applyExternalPatches(formatPatches(bom + current, bom + formatted, file.getValue()));
          steps.stop();
          return true;
        }
        if (file.getValue() !== bom + current) throw new Error("Format failed: the text changed while formatting. Try again.");
        file.withText(bom + formatted, () => applyFormatted(formatted));
        return true;
      },
      applyExternalPatches(
        patches: SourcePatch[],
        options?: RenderedPatchOptions,
      ) {
        if (patches.length === 0) return;
        const projected = file.projectPatches(patches);
        const edits = projected.edits.map((patch) => ({
          range: monaco.Range.fromPositions(
            positionAt(model, patch.from),
            positionAt(model, patch.to),
          ),
          text: patch.insert,
          forceMoveMarkers: true,
        }));
        // Natural undo boundaries: each rendered commit is its own undo
        // stop, so one Ctrl+Z reverts exactly that commit and typing stays
        // in separate stops. onDidChangeModelContent notifies the parent,
        // whose store already holds the same text, so it stays in sync.
        const continued = Boolean(options?.group) && options?.group === renderedGroup;
        if (!continued) editor.pushUndoStop();
        if (options?.before) editor.setSelection(selectionAt(options.before));
        const start = model.getAlternativeVersionId();
        applyingRendered = true;
        try {
          file.withText(projected.next, () => editor.executeEdits(
            "elaborating.rendered-patch",
            edits,
            options?.after ? () => [selectionAt(options.after!)] : undefined,
          ));
        } finally {
          applyingRendered = false;
        }
        // A group's later patches join its undo step: it ends here now.
        const group = continued ? recorded.get(start) : undefined;
        if (continued) recorded.delete(start);
        recorded.set(model.getAlternativeVersionId(), {
          before: continued ? group?.before : options?.before,
          after: options?.after,
        });
        renderedGroup = options?.group;
        if (!renderedGroup) editor.pushUndoStop();
      },
      history(direction) {
        renderedGroup = undefined;
        editor.pushUndoStop();
        // This model's own history. Monaco's "undo" command would instead
        // focus and undo whichever editor was last focused, which steals the
        // keyboard in Split and can reach another open file's editor.
        let changes: monaco.editor.IModelContentChange[] = [];
        const heard = model.onDidChangeContent((event) => {
          changes = event.changes;
        });
        // The edit undone is the one that ended at this version; the one
        // redone ends at the version redo returns to.
        let from = model.getAlternativeVersionId();
        try {
          // A step that ended where it started (code typed and taken back in
          // its block) shows nothing: the one before it goes, as in the buffer.
          while (changes.length === 0 && !editor.getOption(monaco.editor.EditorOption.readOnly) && (direction === "undo" ? model.canUndo() : model.canRedo())) {
            from = model.getAlternativeVersionId();
            void (direction === "undo" ? model.undo() : model.redo());
            if (model.getAlternativeVersionId() === from) break;
          }
        } finally {
          heard.dispose();
        }
        // The editor moves its cursor to the undone edit only when it has
        // focus. Without it (undo from Rendered), the cursor goes where a
        // rendered edit recorded it was before it (or after it, for redo);
        // else after the first changed text, where the edit was.
        if (changes.length > 0 && !editor.hasTextFocus()) {
          const place = direction === "undo" ? recorded.get(from)?.before : recorded.get(model.getAlternativeVersionId())?.after;
          if (place) editor.setSelection(selectionAt(place));
          else {
            const first = changes.reduce((a, b) => (b.rangeOffset < a.rangeOffset ? b : a));
            editor.setPosition(model.getPositionAt(first.rangeOffset + first.text.length));
          }
        }
        const selection = editor.getSelection();
        return {
          text: fileText(model),
          selection: {
            anchor: selection
              ? offsetAt(model, selection.getSelectionStart())
              : 0,
            head: selection ? offsetAt(model, selection.getPosition()) : 0,
          },
        };
      },
      applyOutside(changes, before, text, selection, theirs) {
        const shown = fileText(model);
        const unwritten = typingRef.current?.offset ?? null;
        const writing = unwritten === null ? null : offsetAt(model, model.getPositionAt(unwritten));
        const following = live.current.visible && (Boolean(typingRef.current?.following) || followingEnd(editor, typedAtRef.current));
        const exact = changesFrom(shown, changes, before, text);
        const kept = (editor.getSelections() ?? []).map((value) =>
          movedSelection(shown, exact, { anchor: offsetAt(model, value.getSelectionStart()), head: offsetAt(model, value.getPosition()) }),
        );
        // The line being typed in stays where it is on screen; without one, the first line in view.
        const visible = editor.getVisibleRanges();
        const position = editor.getPosition();
        const line = editor.hasTextFocus() && position && visible.some((range) => range.containsPosition(position)) ? position : visible[0]?.getStartPosition();
        const held = line && { offset: movedOffset(shown, exact, offsetAt(model, line)), inset: editor.getTopForPosition(line.lineNumber, line.column) - editor.getScrollTop() };
        const reopenSuggestions = keepSuggestions(editor);
        placing = applyingRendered = true;
        try {
          if (shown !== text) {
            const projected = file.projectPatches(exact.map((change) => ({ ...change, expected: shown.slice(change.from, change.to) })));
            const edits = projected.edits.map(({ from, to, insert }) => ({ range: monaco.Range.fromPositions(positionAt(model, from), positionAt(model, to)), text: insert }));
            // `applyEdits` leaves the editor's own undo history alone.
            file.withText(projected.next, () => model.applyEdits(edits));
          }
          const next = (selection ? [selection] : kept).map(selectionAt);
          const current = editor.getSelections() ?? [];
          if (next.length !== current.length || next.some((value, index) => !value.equalsSelection(current[index]))) editor.setSelections(next, "elaborating.outside");
        } finally {
          placing = applyingRendered = false;
        }
        if (selection) editor.revealRangeInCenterIfOutsideViewport(selectionAt(selection), monaco.editor.ScrollType.Immediate);
        else if (held) {
          const now = positionAt(model, held.offset);
          editor.setScrollTop(editor.getTopForPosition(now.lineNumber, now.column) - held.inset, monaco.editor.ScrollType.Immediate);
        }
        // What someone else added at the end writes in for a reader, as a newer saved version does.
        const added = theirs && live.current.visible && performance.now() - typedAtRef.current > TYPING_MS ? appendedFrom(shown, text) : null;
        const still = writing === null ? null : movedOffset(shown, exact, writing);
        if (added !== null) {
          const start = positionAt(model, Math.min(added, still ?? added));
          typingRef.current = typeInSource(editor, model.getOffsetAt(start), following);
          if (following && !typingRef.current) revealNearTop(editor, start.lineNumber, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
        }
        if (theirs && live.current.visible) {
          let shift = 0;
          const marks = editor.createDecorationsCollection(exact.flatMap(({ from, to, insert }) => {
            const start = from + shift;
            shift += insert.length - (to - from);
            return insert ? [{ range: monaco.Range.fromPositions(positionAt(model, start), positionAt(model, start + insert.length)), options: { inlineClassName: OUTSIDE_CHANGE } }] : [];
          }));
          const timer = window.setTimeout(() => { outsideTimers.delete(timer); marks.clear(); }, OUTSIDE_CHANGE_MS);
          outsideTimers.add(timer);
        }
        reopenSuggestions();
      },
      focus() {
        editor.focus();
      },
      revealRange(from, to, focus) {
        const range = monaco.Range.fromPositions(positionAt(model, from), positionAt(model, to));
        editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth);
        flashDecorations.set([
          { range, options: { inlineClassName: commentHighlightClass({ active: true, flash: true }) } },
        ]);
        window.clearTimeout(flashTimer);
        flashTimer = window.setTimeout(() => flashDecorations.clear(), 1500);
        if (focus) {
          editor.setPosition(range.getStartPosition());
          editor.focus();
        }
      },
      place() {
        const selection = editor.getSelection();
        // Once the writer has scrolled away from the caret, follow what they are reading.
        const ranges = editor.getVisibleRanges();
        if (usedRef.current.text && selection && ranges.some((range) => range.containsPosition(selection.getPosition())))
          return { selection: { anchor: offsetAt(model, selection.getSelectionStart()), head: offsetAt(model, selection.getPosition()) } };
        // The first line wholly in view.
        const shown = ranges[0];
        return usedRef.current.scroll && shown ? { top: offsetAt(model, shown.getStartPosition()) } : null;
      },
      showPlace(place) {
        // The editor may only now be coming out of hiding.
        editor.layout();
        if ("selection" in place) {
          const selection = selectionAt(place.selection);
          editor.setSelection(selection);
          editor.revealRangeInCenterIfOutsideViewport(selection, monaco.editor.ScrollType.Immediate);
          editor.focus();
          usedRef.current.text = true;
          return;
        }
        const at = positionAt(model, place.top);
        const top = editor.getTopForPosition(at.lineNumber, at.column);
        // The first line keeps the space above it.
        editor.setScrollTop(top > editor.getTopForLineNumber(1) ? top : 0);
      },
    };

    // The shell's steps, so this model's undo history is the file's.
    replaying = true;
    try {
      for (const step of handoff.buffer.steps()) {
        if (step.kind === "patches") api.applyExternalPatches([...step.patches], step.options);
        else if (step.kind === "history") api.history(step.direction);
        // The step is the whole file; the model keeps its byte order mark apart.
        else file.withText(step.text, () => applyFormatted(step.text.replace(/^\uFEFF/,"")));
      }
    } finally {
      replaying = false;
    }
    if (file.getValue() !== handoff.buffer.getValue()) file.setValue(handoff.buffer.getValue());
    handoff.attach(api);
    live.current.onShown?.();

    return () => {
      handoff.detach();
      commentMarksRef.current = null;
      typingRef.current?.finish();
      typingRef.current = null;
      for (const item of disposables) item.dispose();
      editorRef.current = null;
      modelRef.current = null;
      documentSyncRef.current = null;
      editor.dispose();
      file.dispose();
      files.delete(model);
      model.dispose();
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current, model = modelRef.current;
    if (!props.componentCatalog || !visible || readOnly || !editor?.hasTextFocus() || !model || model.getLanguageId() !== 'mdx') return;
    const position = editor.getPosition();
    if (!position || !/<[A-Z][\w.]*$/.test(model.getLineContent(position.lineNumber).slice(0,position.column - 1))) return;
    // Imported metadata can arrive after the person starts an incomplete
    // tag. Refresh that focused completion request without changing source.
    editor.trigger('component-catalog','editor.action.triggerSuggest',{});
  },[props.componentCatalog,visible,readOnly]);

  useEffect(() => {
    const tokens = getAppearanceTokens(appearance);
    applyMonacoTheme(appearance);
    editorRef.current?.updateOptions({ fontFamily: tokens.codeFont });
    // The code font is a web font: measure again once it has loaded, so the
    // cursor lines up with the text.
    void document.fonts?.ready.then(() => monaco.editor.remeasureFonts());
  }, [appearance]);

  // Render-error diagnostics as editor markers (best effort on position).
  const { renderError } = props;
  useEffect(() => {
    const model = modelRef.current;
    if (!model) return;
    if (!renderError) {
      monaco.editor.setModelMarkers(model, "elaborating-mdx", []);
      return;
    }
    const position = parseErrorPosition(renderError) ?? { line: 1, column: 1 };
    const clampedLine = Math.min(position.line, model.getLineCount());
    const maxColumn = model.getLineMaxColumn(clampedLine);
    const clampedColumn = Math.min(position.column, maxColumn);
    monaco.editor.setModelMarkers(model, "elaborating-mdx", [
      {
        severity: monaco.MarkerSeverity.Error,
        message: renderError,
        startLineNumber: clampedLine,
        startColumn: clampedColumn,
        endLineNumber: clampedLine,
        endColumn: Math.min(clampedColumn + 1, maxColumn),
      },
    ]);
  }, [renderError]);

  // Outside-model document changes (file open): replace the displayed text
  // and match the model language. The sync is keyed on document identity,
  // not only text: reopening the same bytes still resets the model, which
  // isolates the old document's undo history. Typing and rendered patches
  // emit acknowledgements which may lag newer model events. The per-model
  // synchronizer distinguishes those echoes from outside replacements.
  const { documentText, format: docFormat, documentId, editorLanguage, writeIn } = props;
  useEffect(() => {
    const model = modelRef.current;
    if (!model) return;
    const language = editorLanguage ?? languageForFormat(docFormat);
    monaco.editor.setModelLanguage(model, language);
    // Markdown and MDX: a typed backtick stays one character, as in a code
    // editor's Markdown, so typing `code` or a ``` fence never leaves a
    // stray closing one. Monaco counts the backtick as a quote, so quotes
    // stop pairing too; selected text is still wrapped. Other languages
    // keep their own pairs.
    editorRef.current?.updateOptions({
      autoClosingQuotes: language === "markdown" || language === "mdx" ? "never" : "languageDefined",
    });
    // Whether the person follows the end of the text shown, or what is still
    // writing in (a model offset, which the new text replaces), before it is replaced.
    const editor = editorRef.current;
    const writing = typingRef.current?.offset ?? null;
    const following = Boolean(editor && live.current.visible && (typingRef.current?.following || followingEnd(editor, typedAtRef.current)));
    // A newer saved version the note took (src/features/document/writeIn.ts).
    const arrived = writeIn?.documentId === documentId && writeIn.text === documentText;
    const visibleRange = arrived && live.current.visible ? editor?.getVisibleRanges()[0] : undefined;
    let readingPosition = visibleRange?.getStartPosition();
    // Prefer a real line over an empty separator whose text is ambiguous.
    if (readingPosition && visibleRange) {
      while (readingPosition.lineNumber < visibleRange.endLineNumber && !model.getLineContent(readingPosition.lineNumber).trim())
        readingPosition = new monaco.Position(readingPosition.lineNumber + 1, 1);
    }
    // The text shown and the person's selections in it (file offsets), before it is replaced.
    const shown =
      arrived && editor
        ? {
            text: fileText(model),
            selections: (editor.getSelections() ?? []).map((selection) => ({
              anchor: offsetAt(model, selection.getSelectionStart()),
              head: offsetAt(model, selection.getPosition()),
            })),
            viewport: readingPosition ? {
              offset: offsetAt(model, readingPosition),
              inset: editor.getTopForPosition(readingPosition.lineNumber, readingPosition.column) - editor.getScrollTop(),
              left: editor.getScrollLeft(),
            } : null,
          }
        : null;
    const writtenOffset = writing === null ? null : offsetAt(model,model.getPositionAt(writing));
    const replaced = documentSyncRef.current?.receive(fileModel(model), { text: documentText, docId: documentId });
    // Writing in stops with the text it was writing into.
    if (replaced) typingRef.current = null;
    // Replacing the model's value cleared its undo history, as when a file
    // opens, and put the cursor at the top: the person's caret and selections
    // go back where they were, mapped through what changed. What the new
    // version added to the end writes in (sourceTypeIn.ts), from where the
    // one before was still writing, if it was, unless the person prefers
    // reduced motion. Decorations only, outside undo. If the person was
    // following the end or the writing, the line it starts on comes into
    // view.
    if (replaced && arrived) {
      if (editor && shown && shown.selections.length > 0) {
        // A save can edit both ends around a selected, unchanged line.
        // Preserve that line before falling back to the changed range.
        const place = (offset: number) => mapReadingOffset(shown.text, documentText, offset);
        editor.setSelections(
          shown.selections.map(({ anchor, head }) => {
            const start = positionAt(model, place(anchor));
            const end = positionAt(model, place(head));
            return new monaco.Selection(start.lineNumber, start.column, end.lineNumber, end.column);
          }),
        );
      }
      const from = appendedFrom(writeIn.before, writeIn.text);
      // Model replacement and selection rebasing must not turn a passive
      // reader's old caret into a navigation request. Keep the visible text
      // at the same height even when a save inserts or removes lines above it.
      if (editor && shown?.viewport && !(following && from !== null)) {
        const at = positionAt(model, mapReadingOffset(shown.text, documentText, shown.viewport.offset));
        editor.setScrollPosition({
          scrollTop: editor.getTopForPosition(at.lineNumber, at.column) - shown.viewport.inset,
          scrollLeft: shown.viewport.left,
        }, monaco.editor.ScrollType.Immediate);
      }
      if (from !== null && editor && shown) {
        const start = writtenOffset === null ? from : Math.min(from, mapThroughText(shown.text, documentText)(writtenOffset));
        typingRef.current = live.current.visible ? typeInSource(editor, model.getOffsetAt(positionAt(model,start)), following) : null;
        // Writing in brings it into view itself.
        if (following && !typingRef.current) revealNearTop(editor, positionAt(model, start).lineNumber, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      }
    }
  }, [documentText, docFormat, documentId, editorLanguage, writeIn]);

  useEffect(() => {
    editorRef.current?.updateOptions({
      readOnly: Boolean(readOnly),
      readOnlyMessage: readOnly ? { value: readOnly } : undefined,
    });
  }, [readOnly]);

  // The commented text, and whether the Comment actions are offered (and attach).
  const commentMarks = props.comments?.marks;
  const commentSource = props.comments?.source;
  const canComment = props.comments?.canComment ?? false;
  const commentsOffline = props.comments?.offline ?? false;
  const commentsAttaching = props.comments?.attaching ?? false;
  useEffect(() => {
    // Replacing even identical text clears Monaco's decorations.
    commentMarksRef.current?.(commentMarks ?? [], commentSource ?? "");
  }, [canComment, commentsOffline, commentsAttaching, commentMarks, commentSource, documentId]);

  // The component stays mounted in rendered mode (history preserved);
  // relayout when it becomes visible again.
  useEffect(() => {
    if (!visible) {
      usedRef.current = { text: false, scroll: false };
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      editorRef.current?.layout();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [visible]);

  const comments = props.comments;
  return (
    <div hidden={!visible} className="relative flex h-full w-full">
      <div ref={containerRef} className="h-full min-w-0 flex-1" />
      {rail.shown && (
        // A column at the right of the pane, beside the lines it marks.
        <div className="relative h-full w-12 shrink-0 overflow-hidden">
          {rail.markers.map((marker) => (
            <CommentMarker
              key={marker.line}
              count={marker.ids.length}
              label={marker.label}
              active={marker.active}
              className="absolute left-1"
              style={{ top: marker.top }}
              onClick={() => {
                // A line with more than one thread opens the next each time.
                const current = marker.ids.findIndex((id) => id === props.comments?.marks.find((mark) => mark.active && mark.id !== DRAFT_MARK)?.id);
                props.comments?.onOpen(marker.ids[(current + 1) % marker.ids.length], true);
              }}
            />
          ))}
        </div>
      )}
      {comments?.offline && !comments.canComment && commentButton && (
        <CommentActionButton
          disabled
          className="absolute z-10 pointer-coarse:h-10 pointer-coarse:px-3.5 disabled:text-dim disabled:opacity-100"
          style={{ top: commentButton.top, left: commentButton.left }}
        >
          Comments need a connection
        </CommentActionButton>
      )}
      {comments?.canComment && commentButton && (
        <CommentActionButton
          shortcut={comments.shortcut}
          attach={comments.attaching}
          className="absolute z-10 pointer-coarse:h-10 pointer-coarse:px-3.5"
          style={{ top: commentButton.top, left: commentButton.left }}
          // Keep the keyboard in the editor, so the selection stays.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const editor = editorRef.current;
            const model = modelRef.current;
            const selection = editor?.getSelection();
            if (!editor || !model || !selection || selection.isEmpty()) return;
            comments.onComment(
              { kind: "text", from: offsetAt(model, selection.getStartPosition()), to: offsetAt(model, selection.getEndPosition()) },
              fileText(model),
            );
          }}
        />
      )}
    </div>
  );
}

