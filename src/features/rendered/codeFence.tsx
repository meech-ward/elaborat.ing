import { isValidElement, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useModule } from '../../lib/moduleLoader';
import { FieldSteps, noteStep, typeText } from '../../preview/fieldHistory';
import { frameModules } from '../../preview/frameModules';
import { CodeCopyButton } from './CodeCopyButton';

/**
 * A code block's highlighted HTML (codeHighlight.ts), or null: plain text, or
 * until the highlighter has loaded. It loads in the preview frame the first
 * time a code block with a language shows. While the block's editor is `open`
 * nothing is highlighted: the editor shows the code plain, and what is typed
 * in it would wait for that on its way to the note.
 */
function useHighlightedCode(code: string, language: string, open = false): string | null {
  const { module } = useModule(frameModules.highlighter, language !== '');
  return module && language && !open ? module.highlightCode(code, language) : null;
}

/**
 * The highlighted HTML as React's markup. One object while the HTML stays the
 * same: React writes the markup again for a new object, which would replace
 * the block on every keystroke in the note and lose its scroll and selection.
 */
function useMarkup(highlighted: string | null): { __html: string } {
  return useMemo(() => ({ __html: highlighted ?? '' }), [highlighted]);
}

/** The editor has a row for each line, as the block it replaces shows them, so nothing below it moves. */
const codeRows = (code: string) => code.split('\n').length;

// Firefox can focus the pre in an isolated frame without placing a caret.
// Leave native word and drag selections alone.
function placeCodeClick(code: HTMLElement, x: number, y: number, clicks: number) {
  const selection = document.getSelection();
  if (!selection || (!selection.isCollapsed && selection.getRangeAt(0).intersectsNode(code))) return;
  const at = document.caretPositionFromPoint?.(x, y);
  if (!at || !code.contains(at.offsetNode)) return;
  const { offsetNode: node, offset } = at;
  if (clicks === 2 && node instanceof Text) {
    const word = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(node.data).containing(offset);
    if (word) {
      selection.setBaseAndExtent(node, word.index, node, word.index + word.segment.length);
      return;
    }
  }
  selection.collapse(node, offset);
}

/** The caret or the part of the selection in the shown `code`, as offsets in its text; its end when there is none in it. */
function codeSelection(code: HTMLElement, value: string): { start: number; end: number } {
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range?.intersectsNode(code)) return { start: value.length, end: value.length };
  const all = document.createRange();
  all.selectNodeContents(code);
  // Select all includes the hidden comments too. A partial selection
  // may instead start right after a hidden line.
  if (range.compareBoundaryPoints(Range.START_TO_START, all) <= 0 &&
      range.compareBoundaryPoints(Range.END_TO_END, all) >= 0) return { start: 0, end: value.length };
  const lines = code.querySelectorAll<HTMLElement>('[data-source-offset]');
  const offset = (node: Node, at: number) => {
    const before = all.cloneRange();
    before.setEnd(node, at);
    const text = before.toString();
    if (!lines.length) return Math.min(text.length, value.length);
    // Empty lines and the newlines between spans need not have a line
    // ancestor. Count displayed rows, then look up the original row.
    const rows = text.split('\n');
    const line = lines[rows.length - 1];
    if (!line) return value.length;
    const start = Number(line.dataset.sourceOffset);
    const column = rows[rows.length - 1].length;
    const shown = line.textContent ?? '';
    const end = value.indexOf('\n', start);
    const source = value.slice(start, end < 0 ? value.length : end);
    // An annotation can also sit inside a comment with visible words after it.
    const suffix = shown.slice(column);
    if (!source.startsWith(shown) && source.endsWith(suffix)) return start + source.length - suffix.length;
    return start + Math.min(column, source.length);
  };
  return {
    start: range.compareBoundaryPoints(Range.START_TO_START, all) < 0 ? 0 : offset(range.startContainer, range.startOffset),
    end: range.compareBoundaryPoints(Range.END_TO_END, all) > 0 ? value.length : offset(range.endContainer, range.endOffset),
  };
}

/** Two-space indent/outdent: what to write in place of `from` to `to`, and the selection after it. */
export function indentCode(value: string, start: number, end: number, outdent: boolean) {
  const from = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const lineEnd = value.indexOf('\n', last);
  const to = lineEnd < 0 ? value.length : lineEnd;
  let delta = 0;
  let firstDelta = 0;
  const lines = value.slice(from, to).split('\n').map((line, index) => {
    const removed = outdent ? /^(?:\t| {1,2})/.exec(line)?.[0].length ?? 0 : 0;
    const change = outdent ? -removed : 2;
    delta += change;
    if (index === 0) firstDelta = change;
    return outdent ? line.slice(removed) : `  ${line}`;
  });
  const selection = { start: Math.max(from, start + firstDelta), end: Math.max(from, end + delta) };
  // One line changes only at its start, and undo selects nothing more.
  return lines.length > 1
    ? { from, to, insert: lines.join('\n'), ...selection }
    : { from, to: from + Math.max(0, -firstDelta), insert: outdent ? '' : '  ', ...selection };
}

/** Fallback for generated/unmapped code. Parser-backed fences use EditableCodeFence. */
export function CodeFence({ children, ...props }: ComponentPropsWithoutRef<'pre'>): ReactNode {
  const fence = isValidElement<{ children?: unknown; className?: string }>(children)
    && typeof children.props.children === 'string' ? children.props : null;
  const code = typeof fence?.children === 'string' ? fence.children : '';
  const language = fence ? /(?:^|\s)language-([^\s]+)/.exec(fence.className ?? '')?.[1] ?? '' : '';
  const highlighted = useHighlightedCode(code, language);
  const markup = useMarkup(highlighted);
  if (!fence) return <pre {...props}>{children}</pre>;
  return (
    <div className="not-prose document-code" data-code-language={language || 'text'}>
      <div className="document-code-label">
        <span>{language || 'text'}</span>
        <span className="document-code-actions"><CodeCopyButton code={code} /></span>
      </div>
      {highlighted === null
        ? <pre {...props} tabIndex={0} aria-label={`${language || 'Plain text'} code`}><code>{code}</code></pre>
        // Only escaped HTML from the fixed Shiki pipeline (codeHighlight.ts), never raw MDX.
        : <div role="group" aria-label={`${language} code`} className="document-code-highlight" dangerouslySetInnerHTML={markup} />}
    </div>
  );
}

/** An uncontrolled textarea keeps rapid typing and multiline input in one draft. */
export function EditableCodeFence({ value, language, onCommit, onHistory, onLeave, sourceRegion, draft, onEditorInput, onEditorMount, readOnly = false }: {
  value: string;
  language: string;
  /** Show the code without an Edit code button (a read-only document). */
  readOnly?: boolean;
  /** The editor was left, or is taken out as the note is drawn again. */
  onCommit: (element: HTMLTextAreaElement) => void;
  /** Undo or redo past what was typed here since the editor opened: the note's. */
  onHistory: (direction: 'undo' | 'redo', element: HTMLElement, steps: FieldSteps) => void;
  /** Take the keyboard out of the editor, which commits: to the block itself (Escape), below it (Ctrl+Enter), or to what is below it (Down on the last line). */
  onLeave?: (element: HTMLElement, where: 'object' | 'below' | 'next') => void;
  sourceRegion?: { from: number; to: number; expected: string };
  /** Code being typed when the note was drawn again: its editor opens with it. */
  draft?: { value: string };
  /** The code was typed in; while `composing` it is not yet what is meant (an IME). */
  onEditorInput?: (element: HTMLTextAreaElement, composing?: boolean) => void;
  /** The editor opened. */
  onEditorMount?: (element: HTMLTextAreaElement) => void;
}): ReactNode {
  const [editing, setEditing] = useState(!!draft);
  // A late highlight replaces the plain <pre>. Keep it while it owns
  // the keyboard so the first key still opens the editor at the click.
  const [plainFocused, setPlainFocused] = useState(false);
  // What the editor starts with. The note gets the code while it is typed,
  // and `value` with it: the editor holds what the person typed.
  const [first, setFirst] = useState(draft?.value ?? value);
  const editor = useRef<HTMLTextAreaElement>(null);
  /** What there is to undo in the open editor. All that is typed in it is one step in the note's history. */
  const steps = useRef<FieldSteps | null>(null);
  /** Each Tab: the code before and after it, and the selection it was pressed with, which the browser's undo leaves at the line's start. */
  const tabs = useRef<{ before: string; after: string; start: number; end: number }[]>([]);
  const composing = useRef(false);
  // Where the code was clicked, for an editor that a key opened.
  const place = useRef<{ start: number; end: number } | null>(null);
  const open = () => {
    setPlainFocused(false);
    setFirst(value);
    setEditing(true);
  };
  /** A key typed on the code opens its editor there, and is typed in it. */
  const openAt = (code: HTMLElement) => {
    place.current = codeSelection(code, value);
    // At once: the browser types the key where the keyboard is after this.
    flushSync(open);
  };
  const opened = useEffectEvent((element: HTMLTextAreaElement) => {
    composing.current = false;
    onEditorMount?.(element);
    steps.current = new FieldSteps(element.value);
    tabs.current = [];
    element.rows = codeRows(element.value);
    if (place.current) {
      element.focus();
      element.setSelectionRange(place.current.start, place.current.end);
      place.current = null;
    }
  });
  const shown = editing && !readOnly;
  useLayoutEffect(() => {
    if (shown && editor.current) opened(editor.current);
  }, [shown]);
  const highlighted = useHighlightedCode(value, language, shown || plainFocused);
  const markup = useMarkup(highlighted);
  return (
    <div className="not-prose document-code" data-code-language={language || 'text'}>
      <div className="document-code-label">
        <span>{language || 'text'}</span>
        <span className="document-code-actions">
          {readOnly ? null : editing ? <span>Editing code</span> : <button type="button" onClick={open}>Edit code</button>}
          <CodeCopyButton code={() => editor.current?.value ?? value} />
        </span>
      </div>
      {shown ? (
        <textarea
          autoFocus
          className="document-code-editor"
          aria-label={`Edit ${language || 'plain text'} code`}
          data-authoring-from={sourceRegion?.from}
          data-authoring-to={sourceRegion?.to}
          data-authoring-expected={sourceRegion?.expected}
          data-authoring-value={value}
          defaultValue={first}
          ref={editor}
          onInput={event => {
            const input = event.currentTarget, tab = tabs.current.at(-1);
            // A line typed or removed grows or shrinks the editor with it.
            input.rows = codeRows(input.value);
            if (tab && (event.nativeEvent as InputEvent).inputType === 'historyUndo' && tab.before === input.value && tab.after === steps.current?.text) {
              tabs.current.pop();
              input.setSelectionRange(tab.start, tab.end);
            }
            steps.current?.heard(event.nativeEvent, input.value);
            onEditorInput?.(input, composing.current);
          }}
          onCompositionStart={event => {
            composing.current = true;
            onEditorInput?.(event.currentTarget, true);
          }}
          onCompositionEnd={event => {
            composing.current = false;
            onEditorInput?.(event.currentTarget);
          }}
          spellCheck={false}
          rows={codeRows(first)}
          onBlur={event => {
            // The window lost the keyboard, not the editor: typing goes on here when it is back.
            if (document.activeElement === event.currentTarget) return;
            onCommit(event.currentTarget);
            setEditing(false);
          }}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            const step = steps.current && noteStep(event, event.currentTarget, steps.current);
            if (step) {
              onHistory(step.direction, event.currentTarget, steps.current!);
              return;
            }
            const { selectionStart, selectionEnd, value: typed } = event.currentTarget;
            const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
            const down = event.key === 'ArrowDown' && plain && selectionStart === selectionEnd && !typed.slice(selectionEnd).includes('\n');
            const enter = event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
            if (onLeave && (down || enter)) {
              event.preventDefault();
              onLeave(event.currentTarget, down ? 'next' : 'below');
              return;
            }
            if (event.key === 'Tab') {
              event.preventDefault();
              const input = event.currentTarget;
              const next = indentCode(input.value, input.selectionStart, input.selectionEnd, event.shiftKey);
              if (next.to > next.from || next.insert) {
                input.setSelectionRange(next.from, next.to);
                typeText(next.insert);
                tabs.current = [...tabs.current.slice(-49), { before: typed, after: input.value, start: selectionStart, end: selectionEnd }];
              }
              input.setSelectionRange(next.start, next.end);
            }
            if (event.key === 'Escape') {
              // The code stays as typed: undo in the note takes it back.
              event.preventDefault();
              if (onLeave) onLeave(event.currentTarget, 'object');
              else event.currentTarget.blur();
            }
          }}
        />
      ) : (
        <div
          onClick={event => {
            if (!readOnly && event.detail) placeCodeClick(event.currentTarget, event.clientX, event.clientY, event.detail);
          }}
          onKeyDown={event => {
            const { key, ctrlKey, metaKey, keyCode } = event;
            // Select all is for this code, which the next key then changes, as in its editor.
            if (!readOnly && (ctrlKey || metaKey) && !event.shiftKey && !event.altKey && key.toLowerCase() === 'a') {
              event.preventDefault();
              document.getSelection()?.selectAllChildren(event.currentTarget);
              return;
            }
            const types = key.length === 1 || key === 'Dead' || key === 'Enter' || key === 'Backspace' || key === 'Delete' || keyCode === 229;
            if (!readOnly && types && !ctrlKey && !metaKey) openAt(event.currentTarget);
          }}
          onPaste={event => {
            const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
            if (readOnly || !text) return;
            event.preventDefault();
            openAt(event.currentTarget);
            typeText(text);
          }}
        >
          {highlighted === null
            ? <pre tabIndex={0} aria-label={`${language || 'Plain text'} code`}
                // Firefox can wait until after mouseup to focus the pressed block.
                onMouseDown={event => {
                  if (event.button === 0) event.currentTarget.focus({ preventScroll: true });
                }}
                onFocus={() => setPlainFocused(true)} onBlur={() => setPlainFocused(false)}><code>{value}</code></pre>
            : <div role="group" aria-label={`${language} code`} className="document-code-highlight" dangerouslySetInnerHTML={markup} />}
        </div>
      )}
    </div>
  );
}
