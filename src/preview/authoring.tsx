import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { COMPONENT_CATALOG } from "../features/document/componentCatalog";
import { blockFiles, ordinary } from "../features/rendered/blockOptions";
import type { ParentMessage, RenderMessage } from "../features/rendered/protocol";
import { EditableCodeFence } from '../features/rendered/codeFence';
import { formattingAt, hasFormatting } from '../features/document/formattingMarks';
import { addCodeRegion, captureSourceDraft, cellCorrection, drawingOthersChange, drawingSourceDrafts, getSourceDraft, goingSourceDraft, onSendField, parkedCells, placeIn, queueRangeEdit, restoreSourceDraft, selectionOf, sendField, sendOpenField, startSourceDraft, writtenText } from './sourceDrafts';
import { useReadOnly } from './readOnly';
import { postToParent as post } from './parentPort';
import { FieldSteps, formattingKey, noteStep, typeLineBreak, typeText } from './fieldHistory';
import { imageFilePayloads } from '../features/images/transport';

let context: {
  session: string;
  revision: number;
  metadata: RenderMessage["authoring"];
} = { session: "", revision: 0, metadata: undefined };
let resourcePaths: readonly string[] = [];
let pathsLoading = false;
let pendingDraft: {
  element: HTMLElement;
  value: string;
  revision: number;
} | null = null;
let continuedText = "";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const getPaths = () => resourcePaths;
/** Whether more of the project's files are still to come. */
export const arePathsLoading = () => pathsLoading;
const getAuthoringContext = () => context;
export const noteFormat = () => context.metadata?.format ?? "md";
/** The components this note can hold, as Insert block lists them: none in plain Markdown. */
export const insertableComponents = () =>
  context.metadata?.format === "mdx" ? (context.metadata.components ?? COMPONENT_CATALOG) : [];
/**
 * What the rendered editor gives the texts inside its objects: `typed`, the
 * text typed while a code block was made from a typed fence; undo and redo in
 * the note's history, asked for from `field`, whose own steps to take back
 * are `steps` (fieldHistory.ts); and a way out of the object, with it
 * selected, or below it (`FluidEditor.leaveObject`).
 */
let objectHooks: {
  typed: () => string;
  history: (direction: "undo" | "redo", field: HTMLElement, steps: FieldSteps) => void;
  leave: (element: Element, where: "object" | "below" | "next") => void;
} = { typed: () => "", history: () => {}, leave: () => {} };
export function setObjectHooks(hooks: typeof objectHooks) {
  objectHooks = hooks;
}
/** Undo or redo an edit of the note, asked for from a field with no typing of its own to take back (`steps`). */
export const historyInNote = (direction: "undo" | "redo", field: HTMLElement, steps: FieldSteps) => objectHooks.history(direction, field, steps);
/** The page's answer to an edit a text sent itself (not through the draft store) that changed nothing or was refused. */
type DirectEditSettled = Extract<ParentMessage, { kind: "edit-settled" }>;
type DirectEditTarget = DirectEditSettled["target"];
const settledListeners = new Set<(settled: DirectEditSettled) => void>();
/** An edit a text in the note sent changed nothing or was refused: that text may send again. */
export function settleDirectEdit(settled: DirectEditSettled) {
  for (const listener of settledListeners) listener(settled);
}
const sameTarget = (a: DirectEditTarget, b: DirectEditTarget) =>
  "block" in a ? "block" in b && a.block === b.block : "from" in b && a.from === b.from && a.to === b.to;
export function setAuthoringPaths(paths: readonly string[], loading = false) {
  resourcePaths = paths;
  pathsLoading = loading;
  for (const listener of listeners) listener();
}
export function setAuthoringContext(
  session: string,
  revision: number,
  metadata: RenderMessage["authoring"],
) {
  // Compilation is asynchronous. Preserve characters typed after a submitted
  // shortcut instead of replacing the DOM draft with its older submitted value.
  continuedText = "";
  if (
    metadata?.focus != null &&
    pendingDraft &&
    revision === pendingDraft.revision + 1
  ) {
    const current = pendingDraft.element.textContent ?? "";
    if (current.startsWith(pendingDraft.value))
      continuedText = current.slice(pendingDraft.value.length);
  }
  pendingDraft = null;
  context = { session, revision, metadata };
  for (const listener of listeners) listener();
}

function caretOffset(element: HTMLElement): number {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !element.contains(selection.anchorNode))
    return element.textContent?.length ?? 0;
  const range = selection.getRangeAt(0).cloneRange();
  range.selectNodeContents(element);
  range.setEnd(selection.anchorNode!, selection.anchorOffset);
  return range.toString().length;
}

export function RestoreAuthoringFocus(): ReactNode {
  const focus = context.metadata?.focus;
  useLayoutEffect(() => {
    if (focus == null) return;
    const entries = [
      ...document.querySelectorAll<HTMLElement>("[data-authoring-from]"),
    ];
    const distance = (element: HTMLElement) => {
      const from = Number(element.dataset.authoringFrom);
      const to = from + (element.textContent?.length ?? 0);
      return focus >= from && focus <= to
        ? 0
        : Math.min(Math.abs(from - focus), Math.abs(to - focus));
    };
    const element = entries.sort(
      (a, b) =>
        distance(a) - distance(b) ||
        Number(b.dataset.authoringFrom) - Number(a.dataset.authoringFrom),
    )[0];
    if (!element) return;
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    const offset = Math.max(0, focus - Number(element.dataset.authoringFrom));
    if (element.firstChild?.nodeType === Node.TEXT_NODE)
      range.setStart(
        element.firstChild,
        Math.min(offset, element.firstChild.textContent?.length ?? 0),
      );
    else range.collapse(true);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (continuedText) {
      const text = document.createTextNode(continuedText);
      continuedText = "";
      range.insertNode(text);
      range.setStartAfter(text);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }, [focus]);
  return null;
}

/** Uncontrolled DOM draft. Only plain text and finite intents leave the frame. */
export function SourceBlock(props: {
  blockId: string;
  value: string;
  from: number;
}): ReactNode {
  return (
    <EditableText value={props.value} from={props.from} block={props.blockId} />
  );
}
export function SourceLeaf(props: {
  from: number;
  to: number;
  expected: string;
  children?: ReactNode;
  literal?: boolean;
}): ReactNode {
  return (
    <EditableText
      value={typeof props.children === "string" ? props.children : ""}
      from={props.from}
      leaf={{ to: props.to, expected: props.expected }}
      literal={props.literal}
    />
  );
}
/** How long a pause in the typing of code is before the note gets it. */
const CODE_PAUSE_MS = 350;
/** How many times a code block's editor was opened. */
let stays = 0;
/** Compiler-only component: source ownership is revalidated in the parent. */
export function SourceCode(props: { from: number; to: number; expected: string; value: string; language: string }): ReactNode {
  const { session, revision, metadata } = useSyncExternalStore(subscribe, getAuthoringContext);
  const readOnly = useReadOnly();
  // An empty code block the parent put the caret in was just made from a
  // typed fence: it opens for typing, with anything typed meanwhile
  // (`openMade`), and Ctrl+Z before anything else undoes making it.
  const [made] = useState(() => {
    const focus = metadata?.focus;
    if (props.value !== '' || focus == null || focus <= props.from || focus >= props.to) return false;
    startSourceDraft(props, "", props.value);
    return true;
  });
  const { from, to, expected, value } = props;
  useLayoutEffect(() => addCodeRegion({ from, to, expected, baseline: value }), [from, to, expected, value]);
  // The code's editor while it is open. It outlives the versions of the note
  // made with what is typed in it, which are one step to undo: its `stay`.
  const editor = useRef<{ element: HTMLTextAreaElement; stay: number; composing: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  /** The code goes to the note as it is now, unless it is there or on its way. */
  const send = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const open = editor.current;
    if (!open || open.composing) return;
    const typed = open.element.value;
    if (typed === (goingSourceDraft({ from, to, expected }) ?? value)) return;
    queueRangeEdit({ kind: "prose-edit", session, revision, from, to, expected, value: typed, stay: open.stay });
  };
  const sendSoon = (element: HTMLTextAreaElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => sendField(element), CODE_PAUSE_MS);
  };
  const typedIn = (element: HTMLTextAreaElement, composing = false) => {
    captureSourceDraft(element);
    if (editor.current) editor.current.composing = composing;
    if (composing) window.clearTimeout(timer.current);
    else sendSoon(element);
  };
  const opened = (element: HTMLTextAreaElement) => {
    editor.current = { element, stay: ++stays, composing: false };
    onSendField(element, send);
    restoreSourceDraft(element);
    const typed = made ? objectHooks.typed() : "";
    if (typed) element.setRangeText(typed, element.selectionStart, element.selectionEnd, "end");
    if (element.value !== value) typedIn(element);
  };
  useLayoutEffect(() => {
    if (editor.current) onSendField(editor.current.element, send);
  });
  // A new version of the note, by this editor's edit or another: what the
  // editor holds and the note has not goes next.
  useLayoutEffect(() => {
    const open = editor.current;
    if (open && !open.composing && open.element.value !== value && timer.current === undefined) sendSoon(open.element);
  }, [revision, value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const draft = getSourceDraft(props, value);
  return <EditableCodeFence value={value} language={props.language} sourceRegion={props} readOnly={readOnly}
    onHistory={(direction, element, steps) => {
      sendOpenField();
      objectHooks.history(direction, element, steps);
    }}
    onLeave={(element, where) => objectHooks.leave(element, where)}
    draft={draft?.focused ? draft : undefined} onEditorInput={typedIn} onEditorMount={opened}
    onCommit={element => {
      if (drawingSourceDrafts()) return;
      captureSourceDraft(element);
      if (editor.current) editor.current.composing = false;
      send();
      editor.current = null;
    }} />;
}
/** How long a pause in the typing in a table's cell is before the note gets it, and when a cell was last typed in: others' changes, which draw it again, are no typing. */
const CELL_PAUSE_MS = 350;
let cellTypedAt = -Infinity;
/** Compare actual formatting, ignoring literal punctuation in names and URLs. */
function typedMarks(value: string) {
  const marks: string[] = [];
  for (let at = 0; at < value.length;) {
    const formatting = formattingAt(value, at);
    if (formatting) {
      marks.push(formatting.mark);
      at = formatting.end + formatting.mark.length;
    } else at += value[at] === "\\" ? 2 : 1;
  }
  return marks.join(" ");
}

function EditableText(props: {
  value: string;
  from: number;
  block?: string;
  leaf?: { to: number; expected: string };
  literal?: boolean;
}): ReactNode {
  const ref = useRef<HTMLSpanElement>(null);
  const cell = !!props.leaf && !props.literal;
  /** A component's text, which the drafts send (sourceDrafts.ts). */
  const literal = props.leaf && props.literal ? { from: props.from, to: props.leaf.to, expected: props.leaf.expected } : null;
  const composing = useRef(false);
  /** The text was asked for while a word was being composed: it goes once the word is done. */
  const asked = useRef(false);
  const [steps] = useState(() => new FieldSteps(props.value));
  // While an edit this text sent waits for the page's answer, it sends no
  // other. The answer is a new revision, or (for an edit that changed
  // nothing or was refused) a message naming the edit.
  const waiting = useRef(false);
  // The edit this text sent last. Its refusal can come after a new revision
  // (another change of the note made it stale), and still finds it.
  const sent = useRef<{ revision: number; target: DirectEditTarget; value: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { session, revision } = useSyncExternalStore(subscribe, getAuthoringContext);
  const readOnly = useReadOnly();
  useEffect(() => { waiting.current = false; }, [revision, props.from, props.leaf?.expected]);
  useEffect(() => {
    const settled = (answer: DirectEditSettled) => {
      const edit = sent.current, element = ref.current;
      if (!edit || !element || answer.revision !== edit.revision || !sameTarget(answer.target, edit.target)) return;
      sent.current = null;
      waiting.current = false;
      // A refused edit is not in the note, as the page's notice says: the
      // text shows the note's own again, unless the person has typed on. A
      // component's text keeps what was typed, which its draft holds
      // (sourceDrafts.ts), to send again.
      if (answer.outcome === "rejected" && !props.literal && (element.textContent ?? "") === edit.value) element.textContent = props.value;
    };
    settledListeners.add(settled);
    return () => {
      settledListeners.delete(settled);
    };
  }, [props.value, props.literal, props.from, session]);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  /** Send what was typed; false when there is nothing to send, or an edit is still waiting. */
  const submit = (action: "commit" | "enter" | "shortcut") => {
    clear();
    const element = ref.current;
    if (!element || composing.current || waiting.current) return false;
    const value = element.textContent ?? "";
    const written = cell ? writtenText(element) : value;
    const corrected = cellCorrection(element);
    if (action === "commit" && written === (corrected?.baseline ?? props.value)) return false;
    const caret = caretOffset(element);
    waiting.current = true;
    steps.sent();
    const from = corrected?.from ?? props.from, to = corrected?.to ?? props.leaf?.to ?? from;
    sent.current = { revision, target: props.block ? { block: props.block } : { from, to }, value };
    pendingDraft = { element, value, revision };
    if (props.block)
      post({
        kind: "block-edit",
        session,
        revision,
        block: props.block,
        action,
        value,
        caret,
      });
    else if (props.leaf) {
      const message = {
        session,
        revision,
        from,
        to,
        expected: corrected?.expected ?? props.leaf.expected,
        value: written,
        shortcut: corrected ? typedMarks(corrected.baseline) === typedMarks(written) : action === "shortcut",
        caret,
      };
      queueRangeEdit({ kind: 'prose-edit', ...message }, value, true);
    }
    return true;
  };
  /** A component's text goes to the note as it is now, unless it is there or on its way: with Save's key, and when it is left. */
  const sendLiteral = () => {
    const element = ref.current;
    asked.current = composing.current;
    if (!element || !literal || composing.current) return;
    const value = element.textContent ?? "", written = writtenText(element), going = goingSourceDraft(literal);
    if (going === undefined ? written === props.value : value === going) return;
    captureSourceDraft(element);
    steps.sent();
    queueRangeEdit({ kind: "prose-edit", session, revision, ...literal, value: written, caret: caretOffset(element) }, value);
  };
  /** A cell's text is sent as typed, with its formatting when the person typed the marks of some. */
  const submitCell = () => submit(cell && hasFormatting(ref.current?.textContent ?? "") && !hasFormatting(props.value) ? "shortcut" : "commit");
  useLayoutEffect(() => {
    if (ref.current && (props.literal || cell)) onSendField(ref.current, props.literal ? sendLiteral : submitCell);
  });
  /**
   * Bold (`**`) or italics (`*`) from a key or the browser's menu, which
   * would be on screen only. In a cell the selected words get their marks, as
   * if typed. A component's text is plain, and has none.
   */
  const format = useEffectEvent((mark: string | undefined) => {
    const element = ref.current;
    if (!element || !cell || !mark || element.closest("strong,em,del,code,a")) return;
    const text = element.textContent ?? "", { start, end } = selectionOf(element);
    const from = Math.min(start, end), selected = text.slice(from, Math.max(start, end)), words = selected.trim();
    if (!words) return;
    const at = from + selected.indexOf(words);
    document.getSelection()?.setBaseAndExtent(...placeIn(element, at), ...placeIn(element, at + words.length));
    typeText(`${mark}${words}${mark}`);
  });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const formats = (event: Event) => {
      const mark = event instanceof KeyboardEvent ? formattingKey(event)
        : { formatBold: "**", formatItalic: "*" }[(event as InputEvent).inputType] ?? ((event as InputEvent).inputType.startsWith("format") ? "" : null);
      if (mark === null) return;
      event.preventDefault();
      format(mark);
    };
    element.addEventListener("beforeinput", formats);
    element.addEventListener("keydown", formats);
    return () => {
      element.removeEventListener("beforeinput", formats);
      element.removeEventListener("keydown", formats);
    };
  }, [readOnly]);
  const scheduleCell = () => {
    clear();
    if (!drawingOthersChange()) cellTypedAt = performance.now();
    if (!composing.current) timer.current = setTimeout(submitCell, Math.max(0, cellTypedAt + CELL_PAUSE_MS - performance.now()));
  };
  const resumeCell = useEffectEvent(() => {
    // Newer text in a cell the person has left goes at once.
    if (document.activeElement === ref.current) scheduleCell();
    else if (!timer.current) timer.current = setTimeout(submitCell);
  });
  // Acknowledged edits remount islands. Resume newer input against its fresh
  // compiled range, including text typed while a different cell was saving.
  useLayoutEffect(() => {
    if (!ref.current || (!props.literal && !cell)) return;
    const newerText = restoreSourceDraft(ref.current);
    if (cell && newerText) resumeCell();
    if (cell && newerText === undefined && ref.current.textContent !== props.value)
      ref.current.textContent = props.value;
    steps.shows(ref.current.textContent ?? "");
  }, [revision, props.from, props.leaf?.expected, props.literal, props.value, cell, steps]);
  /** What is pasted or dropped goes in as text alone. A cell is one line of the note: several join with a space, and the line break a spreadsheet puts after a copied cell goes. */
  const putText = (given = "") => {
    const lines = given.replace(/\r\n?/g, "\n");
    const text = cell ? lines.replace(/^\n+|\n+$/g, "").replace(/[ \t]*\n+[ \t]*/g, " ") : lines;
    if (text) typeText(text);
  };
  const drop = useEffectEvent((event: InputEvent) => {
    const at = event.getTargetRanges()[0];
    if (event.inputType !== "insertFromDrop" || !at) return;
    event.preventDefault();
    document.getSelection()?.collapse(at.startContainer, at.startOffset);
    putText(event.dataTransfer?.getData("text/plain"));
  });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const heard = (event: InputEvent) => drop(event);
    element.addEventListener("beforeinput", heard);
    return () => element.removeEventListener("beforeinput", heard);
  }, [readOnly]);
  // A link can be dragged, and in one Firefox puts the caret at the start of
  // its text wherever the click is, and selects nothing.
  useLayoutEffect(() => { ref.current?.closest('a')?.setAttribute('draggable', 'false'); });
  if (readOnly)
    return <span key="shown" data-source-text={`${props.from}:${props.leaf?.to ?? props.from + props.value.length}`}>{props.value}</span>;
  return (
    <span
      key="edited"
      ref={ref}
      data-source-text={`${props.from}:${props.leaf?.to ?? props.from + props.value.length}`}
      data-authoring-from={props.from}
      data-authoring-to={props.leaf?.to}
      data-authoring-expected={props.leaf?.expected}
      data-authoring-value={props.value}
      data-authoring-cell={cell ? '' : undefined}
      data-authoring-block={props.block}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={props.literal ? 'Edit component text' : 'Edit prose in source'}
      aria-multiline="true"
      data-placeholder={props.block ? "Write a paragraph…" : props.literal ? 'Write text…' : undefined}
      spellCheck={false}
      onFocus={event => {
        const range = parkedCells.get(event.currentTarget);
        if (!range) return;
        parkedCells.delete(event.currentTarget);
        const element = event.currentTarget;
        window.getSelection()?.setBaseAndExtent(...placeIn(element, range.start), ...placeIn(element, range.end));
      }}
      onPointerDown={(event) => {
        // Firefox can place a selection in a sandboxed editable without
        // activating it. Focus first, then let the native pointer default
        // place the caret; do not preventDefault or replace the selection.
        // A touch may become a scroll: a completed tap places the caret and
        // opens the keyboard by itself, as it does in the note's prose.
        if (event.pointerType !== 'touch') event.currentTarget.focus();
      }}
      onCompositionStart={() => {
        composing.current = true;
        clear();
      }}
      onCompositionEnd={event => {
        composing.current = false;
        if (cell || props.literal) captureSourceDraft(event.currentTarget);
        if (cell) scheduleCell();
        else if (asked.current) sendLiteral();
      }}
      onBlur={event => {
        // Replacing this island can blur the old DOM during the new render.
        // Its text was already captured and rebased before replacement.
        if (drawingSourceDrafts() || session !== context.session || revision !== context.revision) return;
        if (cell && !event.relatedTarget) parkedCells.set(event.currentTarget, selectionOf(event.currentTarget));
        // Losing window focus leaves the caret in this cell. Replacing
        // its text node now would send the next character to the start.
        if (cell && document.activeElement === event.currentTarget && !document.hasFocus()) return;
        // Spaces around a cell's words, and line breaks at the ends of a
        // component's text, are not in the note.
        const text = event.currentTarget.textContent ?? '';
        const kept = writtenText(event.currentTarget);
        if (kept !== text && (props.literal || kept === props.value)) {
          const element = event.currentTarget;
          const trim = () => {
            element.textContent = kept;
            steps.shows(kept);
          };
          if (!cell || event.relatedTarget) trim();
          else {
            // When focus crosses the frame boundary the blur event comes
            // before the document reports that it lost focus.
            setTimeout(() => {
              if (!element.isConnected || element.textContent !== text || element === document.activeElement || !document.hasFocus()) return;
              parkedCells.delete(element);
              trim();
            }, 0);
          }
        }
        if (props.literal || cell) captureSourceDraft(event.currentTarget);
        if (props.literal) sendLiteral();
        else submitCell();
      }}
      onInput={(event) => {
        steps.heard(event.nativeEvent, event.currentTarget.textContent ?? "");
        if (props.literal || cell) captureSourceDraft(event.currentTarget);
        if (composing.current) return;
        clear();
        if (props.literal) return;
        const input = event.nativeEvent as InputEvent;
        if (input.inputType !== "insertText") { if (cell) scheduleCell(); return; }
        const text = event.currentTarget.textContent ?? "";
        if (
          (props.block && /^(#{1,6} |[-+*] |1\. |> )/.test(text)) ||
          (hasFormatting(text) && !hasFormatting(props.value))
        )
          timer.current = setTimeout(() => submit("shortcut"), 250);
        else if (cell) scheduleCell();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || composing.current) return;
        // Select All is for this text: a browser would select the whole note around it.
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
          event.preventDefault();
          document.getSelection()?.selectAllChildren(event.currentTarget);
          return;
        }
        const step = props.block ? null : noteStep(event, event.currentTarget, steps);
        if (step) {
          // What is on its way is in the note by the time it takes the step.
          if (!step.send) clear();
          else if (props.literal) sendLiteral();
          else submitCell();
          objectHooks.history(step.direction, event.currentTarget, steps);
          return;
        }
        if (event.key === "Enter" && (!event.shiftKey || !props.block)) {
          event.preventDefault();
          // A line break at the very end shows no line of its own to write on:
          // with one more after it, which the browser adds, it does. Both go
          // when nothing is written there.
          if (props.literal) typeLineBreak();
          else if (props.block) submit("enter");
          // A leaf of an island, such as a table's cell, is one line of the
          // note, with no line of its own to make and no line break to hold:
          // Enter and Shift+Enter send what was typed in it, and the caret
          // stays in it.
          else submitCell();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          clear();
          // A cell and a component's text keep what was typed: undo takes it back.
          if (ref.current && props.block) ref.current.textContent = props.value;
          ref.current?.blur();
          // The keyboard goes to the note, with the table or component selected.
          objectHooks.leave(event.currentTarget, "object");
        }
      }}
      onPaste={(event) => {
        event.preventDefault();
        putText(event.clipboardData.getData("text/plain"));
      }}
      style={{
        cursor: "text",
        minHeight: "1.85em",
        display: props.block
          ? "block"
          : props.value === ""
            ? "inline-block"
            : undefined,
        minWidth: props.value === "" ? "1ch" : undefined,
        whiteSpace: "pre-wrap",
      }}
    >
      {props.value}
    </span>
  );
}

/** Whether HTML has words of its own, not only a picture. */
const hasText = (html = '') => !!new DOMParser().parseFromString(html,'text/html').body.textContent.trim();

/** The id of the place after the block at `position` in the note as it is now, or null when it has none. */
const boundaryAt = (position: number | null): string | null =>
  position === null ? null : position < 0 ? "start" : (context.metadata?.blockBoundaries?.find(entry => entry.position === position)?.boundary ?? null);

export function BlockPicker({ blockPositionAt, follow = (position) => () => position, insertionPosition, openLine }: {
  /** The clicked top-level editor block, or -1 for space before the note. */
  blockPositionAt?: (event: MouseEvent | ClipboardEvent | DragEvent) => number | null;
  /** Where the block at a position is from now on, while others write. */
  follow?: (position: number) => () => number | null;
  /** Selection when editing, otherwise the block in the middle of the viewport. */
  insertionPosition?: (native: boolean) => number | null;
  /** Put the caret on an empty line after the block at `position`, or above the note for -1. False when it cannot. */
  openLine?: (position: number) => boolean;
}): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const menuBoundary = useRef("start");
  const [element, setElement] = useState("Paragraph");
  const [path, setPath] = useState("");
  const [boundary, setBoundary] = useState(
    context.metadata?.boundaries.at(-1)?.id ?? "start",
  );
  // The dialog lists every position in the note only while it is open: the
  // positions change with every keystroke, and a closed dialog would make
  // them again each time.
  const [open, setOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState<{ session: string; revision: number } | null>(null);
  const paths = useSyncExternalStore(subscribe, getPaths);
  const { session, revision, metadata } = useSyncExternalStore(subscribe, getAuthoringContext);
  const readOnly = useReadOnly();
  // The panel cannot inspect either insertion control in the isolated frame.
  const [menuOpen, setMenuOpen] = useState(false);
  if (readOnly && (open || menuOpen)) {
    setOpen(false);
    setMenuOpen(false);
  }
  useEffect(() => {
    if (readOnly || (!open && !menuOpen) || !session) return;
    post({ kind: "activity", session, insertDialog: true });
    return () => { post({ kind: "activity", session, insertDialog: false }); };
  }, [open, menuOpen, session, readOnly]);
  const stale = open && openedAt !== null && (openedAt.session !== session || openedAt.revision !== revision);
  const capturePosition = (native = false) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
    const position = insertionPosition?.(native);
    const at = position == null ? null : position < 0 ? "start" : metadata?.blockBoundaries?.find(entry => entry.position === position)?.boundary;
    const boundary = at ?? metadata?.boundaries.at(-1)?.id ?? "start";
    setBoundary(boundary);
    return boundary;
  };
  useEffect(() => {
    const ingest = (event: ClipboardEvent | DragEvent) => {
      const files = [...(event instanceof ClipboardEvent ? event.clipboardData?.files ?? [] : event.dataTransfer?.files ?? [])];
      if (!files.length || !files.some(file => file.type.startsWith('image/'))) return;
      // A spreadsheet or Word copies a picture beside its text: the text is what to paste.
      if (event instanceof ClipboardEvent && hasText(event.clipboardData?.getData('text/html'))) return;
      event.preventDefault();
      event.stopPropagation();
      if (readOnly || !blockPositionAt) return;
      const position = blockPositionAt(event);
      if (position === null || boundaryAt(position) === null) return;
      // Others can write while a large picture is read: it goes where it was dropped, in the note as it is then.
      const { session } = context, place = follow(position);
      void imageFilePayloads(files).then(payloads => {
        const boundary = context.session === session ? boundaryAt(place()) : null;
        if (boundary === null) throw new Error('The place for the picture is gone. Put it in again.');
        post({kind:'insert-image',session,revision:context.revision,boundary,files:payloads});
      }).catch(error => post({kind:'edit-rejected',session:context.session,revision:context.revision,message:error instanceof Error ? error.message : String(error)}));
    };
    const drag = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    document.addEventListener('paste',ingest,true);
    document.addEventListener('drop',ingest,true);
    document.addEventListener('dragover',drag,true);
    return () => {
      document.removeEventListener('paste',ingest,true);
      document.removeEventListener('drop',ingest,true);
      document.removeEventListener('dragover',drag,true);
    };
  }, [blockPositionAt,follow,readOnly]);
  useEffect(() => {
    const popup = menu.current;
    if (readOnly || !popup || !blockPositionAt || !metadata?.blockBoundaries) return;
    const open = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("input,textarea,select,dialog,[role=menu]")) return;
      const position = blockPositionAt(event);
      if (position === null) return;
      const boundary = position < 0 ? "start" : metadata.blockBoundaries?.find(entry => entry.position === position)?.boundary;
      if (!boundary) return;
      event.preventDefault();
      menuBoundary.current = boundary;
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      popup.showPopover();
      const box = popup.getBoundingClientRect();
      const selection = window.getSelection();
      const caret = event.button !== 2 && selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
      popup.style.left = `${Math.max(10, Math.min(caret?.left ?? event.clientX, innerWidth - box.width - 10))}px`;
      popup.style.top = `${Math.max(10, Math.min(caret?.bottom ?? event.clientY, innerHeight - box.height - 10))}px`;
      popup.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus({ preventScroll: true });
    };
    const dismiss = () => {
      if (popup.matches(":popover-open")) popup.hidePopover();
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !popup.contains(event.target)) dismiss();
    };
    document.addEventListener("contextmenu", open);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("contextmenu", open);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", dismiss);
      // A newer render invalidates the menu's captured source boundary.
      dismiss();
    };
  }, [blockPositionAt, metadata, readOnly, revision, session]);
  useEffect(() => {
    if (readOnly) return;
    const show = (event: Event) => {
      const native = event instanceof CustomEvent && typeof event.detail === "string";
      const boundary = capturePosition(native);
      if (native) {
        post({ kind: "insert-position", session, revision, request: event.detail, boundary });
        return;
      }
      setOpenedAt({ session, revision });
      setOpen(true);
      // Older shells still invoke this dialog. Focusing the first select
      // automatically opens a second system menu in mobile WebKit.
      if (dialog.current) {
        dialog.current.autofocus = true;
        dialog.current.showModal();
        dialog.current.focus({ preventScroll: true });
        dialog.current.autofocus = false;
      }
    };
    window.addEventListener("elaborating:insert-block:v1", show);
    return () => window.removeEventListener("elaborating:insert-block:v1", show);
  });
  const selectedBoundary = metadata?.boundaries.some(
    (entry) => entry.id === boundary,
  )
    ? boundary
    : (metadata?.boundaries.at(-1)?.id ?? "start");
  if (readOnly) return null;
  const components = metadata?.components ?? COMPONENT_CATALOG;
  const names = [...ordinary, ...(metadata?.format === "mdx" ? components.map(entry => entry.name) : [])];
  const files = blockFiles(element, paths);
  const resource = files !== undefined;
  const choices = files ?? [];
  const insert = (name: string, at: string, resourcePath?: string) => {
    // A paragraph is a line to type in: the note has it once text is typed there.
    if (name === "Paragraph" && openLine) {
      const after = at === "start" ? -1 : metadata?.blockBoundaries?.find(entry => entry.boundary === at)?.position;
      if (after !== undefined && openLine(after)) return;
    }
    if (name === 'Image') post({kind:'insert-image',session,revision,boundary:at});
    else post({
      kind: "insert-block",
      session,
      revision,
      boundary: at,
      element: name,
      ...(resourcePath !== undefined ? { path: resourcePath } : {}),
    });
  };
  return (
    <div className="authoring-insert">
      <div
        ref={menu}
        // Auto popovers light-dismiss on the right-button release that opened
        // this menu. Manual mode keeps it open; the listeners above dismiss it.
        popover="manual"
        onToggle={event => setMenuOpen(event.currentTarget.matches(":popover-open"))}
        role="menu"
        aria-label="Insert block"
        className="authoring-block-menu"
        onFocusCapture={event => {
          const focused: HTMLElement = event.target;
          for (const item of event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]"))
            item.tabIndex = item === focused ? 0 : -1;
        }}
        onKeyDown={event => {
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          let next: number;
          if (event.key === "ArrowDown") next = (current + 1) % items.length;
          else if (event.key === "ArrowUp") next = (current + items.length - 1) % items.length;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = items.length - 1;
          else if (event.key === "Escape" || event.key === "Tab") {
            event.preventDefault();
            menu.current?.hidePopover();
            returnFocus.current?.focus({ preventScroll: true });
            return;
          } else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
            // Native buttons supply Enter/Space; menu items also support typeahead.
            next = items.findIndex((_, index) => index > current && names[index].toLowerCase().startsWith(event.key.toLowerCase()));
            if (next < 0) next = names.findIndex(name => name.toLowerCase().startsWith(event.key.toLowerCase()));
            if (next < 0) return;
          } else return;
          event.preventDefault();
          items[next]?.focus();
        }}
      >
        <div className="authoring-menu-label" aria-hidden="true">Insert block</div>
        {names.map((name, index) => (
          <button
            key={name}
            type="button"
            role="menuitem"
            tabIndex={index === 0 ? 0 : -1}
            className={index === ordinary.length ? "authoring-menu-components" : undefined}
            title={components.find(entry => entry.name === name)?.description}
            onPointerMove={event => event.currentTarget.focus({ preventScroll: true })}
            onClick={() => {
              menu.current?.hidePopover();
              if (blockFiles(name, paths)) {
                setElement(name);
                setPath("");
                setBoundary(menuBoundary.current);
                setOpenedAt({ session, revision });
                setOpen(true);
                dialog.current?.showModal();
              } else insert(name, menuBoundary.current);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <button
        ref={trigger}
        type="button"
        aria-label="+ Insert block"
        onPointerDown={() => capturePosition()}
        onKeyDown={event => { if (event.key === "Enter" || event.key === " ") capturePosition(); }}
        onClick={() => {
          setOpenedAt({ session, revision });
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <span aria-hidden="true" className="insert-block-icon">+</span><span className="insert-block-label"> Insert block</span>
      </button>
      <dialog
        ref={dialog}
        aria-label="Insert block"
        onClose={() => {
          setOpen(false);
          returnFocus.current?.focus({ preventScroll: true });
        }}
      >
        <div>
          <h2>Insert block</h2>
          {stale && <p role="alert">The document changed while this picker was open. Close it and choose the insertion position again.</p>}
          <label>
            Block type
            <select
              aria-label="Block type"
              value={element}
              onChange={(event) => {
                setElement(event.target.value);
                setPath("");
              }}
            >
              {ordinary.map((name) => (
                <option key={name}>{name}</option>
              ))}
              {metadata?.format === "mdx"
                ? (context.metadata?.components ?? COMPONENT_CATALOG).map((entry) => (
                    <option key={entry.name} value={entry.name}>
                      {entry.name}
                    </option>
                  ))
                : null}
            </select>
          </label>
          <p>
            {(context.metadata?.components ?? COMPONENT_CATALOG).find((entry) => entry.name === element)
              ?.description ?? "Add an ordinary document block."}
          </p>
          <label>
            Position
            <select
              aria-label="Insert position"
              value={selectedBoundary}
              onChange={(event) => setBoundary(event.target.value)}
            >
              {open
                ? metadata?.boundaries.map((entry, index) => (
                    <option key={entry.id} value={entry.id}>
                      {index === 0 ? "Document start" : `After block ${index}`}
                    </option>
                  ))
                : null}
            </select>
          </label>
          {resource ? (
            <label>
              Resource file
              <select
                aria-label="Resource file"
                value={path}
                onChange={(event) => setPath(event.target.value)}
              >
                <option value="">Choose an existing file</option>
                {choices.map((entry) => (
                  <option key={entry}>{entry}</option>
                ))}
              </select>
            </label>
          ) : null}
          {resource && !choices.length ? (
            <p role="status">
              No matching workspace files. Create one in the explorer first.
            </p>
          ) : null}
          <div className="authoring-actions">
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button
              type="button"
              disabled={stale || (resource && !choices.includes(path))}
              onClick={() => {
                // Forms are intentionally forbidden by the preview sandbox.
                // A native button still supports Enter/Space activation without
                // requiring a browser submission or expanding iframe authority.
                // The new line has the caret: closing must not take it back.
                if (element === "Paragraph") returnFocus.current = null;
                dialog.current?.close();
                insert(element, selectedBoundary, resource ? path : undefined);
              }}
            >
              Insert
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
