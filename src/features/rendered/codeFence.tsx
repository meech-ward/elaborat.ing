import { isValidElement, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useModule } from '../../lib/moduleLoader';
import { frameModules } from '../../preview/frameModules';
import { CodeCopyButton } from './CodeCopyButton';

/**
 * A code block's highlighted HTML (codeHighlight.ts), or null: plain text, or
 * until the highlighter has loaded. It loads in the preview frame the first
 * time a code block with a language shows.
 */
function useHighlightedCode(code: string, language: string): string | null {
  const { module } = useModule(frameModules.highlighter, language !== '');
  return module && language ? module.highlightCode(code, language) : null;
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

/** The caret or selection in the shown `code`, as offsets in its text; its end when there is none in it. */
function codeSelection(code: HTMLElement, value: string): { start: number; end: number } {
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !code.contains(range.startContainer) || !code.contains(range.endContainer)) return { start: value.length, end: value.length };
  const before = document.createRange();
  const offset = (node: Node, at: number) => {
    before.selectNodeContents(code);
    before.setEnd(node, at);
    return Math.min(before.toString().length, value.length);
  };
  return { start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset) };
}

/** Two-space indent/outdent, with selection offsets retained for native input. */
export function indentCode(value: string, start: number, end: number, outdent: boolean) {
  const from = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const lineEnd = value.indexOf('\n', last);
  const to = lineEnd < 0 ? value.length : lineEnd;
  let delta = 0;
  let firstDelta = 0;
  const insert = value.slice(from, to).split('\n').map((line, index) => {
    const removed = outdent ? /^(?:\t| {1,2})/.exec(line)?.[0].length ?? 0 : 0;
    const change = outdent ? -removed : 2;
    delta += change;
    if (index === 0) firstDelta = change;
    return outdent ? line.slice(removed) : `  ${line}`;
  }).join('\n');
  return {
    value: value.slice(0, from) + insert + value.slice(to),
    start: Math.max(from, start + firstDelta), end: Math.max(from, end + delta),
  };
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
export function EditableCodeFence({ value, language, onCommit, onUndo, onLeave, sourceRegion, draft, onEditorInput, onEditorMount, readOnly = false }: {
  value: string;
  language: string;
  /** Show the code without an Edit code button (a read-only document). */
  readOnly?: boolean;
  onCommit: (value: string) => void;
  /** Ctrl+Z (Cmd+Z) while the code is unchanged: undo in the note instead. */
  onUndo?: () => void;
  /** Take the keyboard out of the editor, which commits: to the block itself (Escape), below it (Ctrl+Enter), or to what is below it (Down on the last line). */
  onLeave?: (element: HTMLElement, where: 'object' | 'below' | 'next') => void;
  sourceRegion?: { from: number; to: number; expected: string };
  draft?: { value: string; focused: boolean };
  onEditorInput?: (element: HTMLTextAreaElement) => void;
  onEditorMount?: (element: HTMLTextAreaElement) => void;
}): ReactNode {
  const [editing, setEditing] = useState(!!draft);
  const editor = useRef<HTMLTextAreaElement>(null);
  // Where the code was clicked, for an editor that a key opened.
  const opened = useRef<{ start: number; end: number } | null>(null);
  /** A key typed on the code opens its editor there, and is typed in it. */
  const openAt = (code: HTMLElement) => {
    opened.current = codeSelection(code, value);
    // At once: the browser types the key where the keyboard is after this.
    flushSync(() => setEditing(true));
  };
  const highlighted = useHighlightedCode(value, language);
  const markup = useMarkup(highlighted);
  return (
    <div className="not-prose document-code" data-code-language={language || 'text'}>
      <div className="document-code-label">
        <span>{language || 'text'}</span>
        <span className="document-code-actions">
          {readOnly ? null : editing ? <span>Editing code</span> : <button type="button" onClick={() => setEditing(true)}>Edit code</button>}
          <CodeCopyButton code={() => editor.current?.value ?? value} />
        </span>
      </div>
      {editing && !readOnly ? (
        <textarea
          autoFocus={!draft || draft.focused}
          className="document-code-editor"
          aria-label={`Edit ${language || 'plain text'} code`}
          data-authoring-from={sourceRegion?.from}
          data-authoring-to={sourceRegion?.to}
          data-authoring-expected={sourceRegion?.expected}
          data-authoring-value={value}
          defaultValue={draft?.value ?? value}
          ref={element => {
            editor.current = element;
            if (!element) return;
            onEditorMount?.(element);
            element.rows = codeRows(element.value);
            if (opened.current) {
              element.focus();
              element.setSelectionRange(opened.current.start, opened.current.end);
              opened.current = null;
            }
          }}
          onInput={event => {
            // A line typed or removed grows or shrinks the editor with it.
            event.currentTarget.rows = codeRows(event.currentTarget.value);
            onEditorInput?.(event.currentTarget);
          }}
          spellCheck={false}
          rows={codeRows(value)}
          onBlur={event => {
            onEditorInput?.(event.currentTarget);
            onCommit(event.currentTarget.value);
            setEditing(false);
          }}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (onUndo && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
              && event.key.toLowerCase() === 'z' && event.currentTarget.value === value) {
              event.preventDefault();
              onUndo();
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
              input.value = next.value;
              input.setSelectionRange(next.start, next.end);
              input.rows = codeRows(input.value);
              onEditorInput?.(input);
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
          data-code-from={sourceRegion?.from}
          data-code-to={sourceRegion?.to}
          data-code-expected={sourceRegion?.expected}
          onKeyDown={event => {
            const { key, ctrlKey, metaKey, keyCode } = event;
            const types = key.length === 1 || key === 'Dead' || key === 'Enter' || key === 'Backspace' || key === 'Delete' || keyCode === 229;
            if (!readOnly && types && !ctrlKey && !metaKey) openAt(event.currentTarget);
          }}
          onPaste={event => {
            const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
            if (readOnly || !text) return;
            event.preventDefault();
            openAt(event.currentTarget);
            const input = editor.current;
            if (!input) return;
            input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
            input.rows = codeRows(input.value);
            onEditorInput?.(input);
          }}
        >
          {highlighted === null
            ? <pre tabIndex={0} aria-label={`${language || 'Plain text'} code`}><code>{value}</code></pre>
            : <div role="group" aria-label={`${language} code`} className="document-code-highlight" dangerouslySetInnerHTML={markup} />}
        </div>
      )}
    </div>
  );
}
