import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { undoInNote } from './authoring';
import { captureSourceDraft, drawingSourceDrafts, getSourceDraft, goingSourceDraft, onSendField, ownsFieldUndo, restoreSourceDraft, stepField, typedNumber, type DraftRegion } from './sourceDrafts';

/**
 * A one-line field for a property of a component. What is typed in it counts
 * as unsaved at once, and goes to the note with Save's key, on Enter, and
 * when the field is left. The component is then made anew, and its new field
 * takes over the text and the keyboard (sourceDrafts.ts).
 */
export function LiteralField({ value, label, region, number = false, onCommit, onClose }: {
  value: string;
  label: string;
  region?: DraftRegion;
  /** Only a number is written: until what is typed is one, the note keeps its own. */
  number?: boolean;
  onCommit: (text: string) => void;
  /** The field shows in place of its text until it is left: Enter leaves it, and Escape puts the note's text back first. */
  onClose?: () => void;
}) {
  const kept = region && getSourceDraft(region, value);
  const [text, setText] = useState(kept?.value ?? value);
  const input = useRef<HTMLInputElement>(null);
  const typed = useRef(false);
  const written = (now: string) => number ? String(typedNumber(now) ?? value) : now;
  /** The text the note has, or gets from here next. */
  const noted = () => (region && goingSourceDraft(region)) ?? value;
  const send = (now: string) => {
    const next = written(now);
    if (next !== noted()) onCommit(next);
  };
  const restore = useEffectEvent(() => { if (input.current && region) restoreSourceDraft(input.current); });
  useLayoutEffect(() => restore(), []);
  useLayoutEffect(() => {
    const field = input.current;
    if (field) onSendField(field, () => send(field.value));
  });
  return <input
    ref={input}
    className={onClose && 'source-literal-input'}
    aria-label={label}
    data-authoring-from={region?.from}
    data-authoring-to={region?.to}
    data-authoring-expected={region?.expected}
    data-authoring-value={value}
    data-authoring-number={number ? '' : undefined}
    inputMode={number ? 'numeric' : undefined}
    size={onClose ? Math.min(60, Math.max(4, text.length)) : number ? 4 : undefined}
    autoFocus={onClose && !kept}
    value={text}
    onChange={event => {
      typed.current = true;
      setText(event.currentTarget.value);
      captureSourceDraft(event.currentTarget);
    }}
    onBlur={event => {
      if (drawingSourceDrafts()) return;
      const now = event.currentTarget.value;
      captureSourceDraft(event.currentTarget);
      send(now);
      if (onClose) onClose();
      else if (written(now) === value) setText(value);
    }}
    onKeyDown={event => {
      if (onClose) event.stopPropagation();
      if (event.nativeEvent.isComposing) return;
      const field = event.currentTarget;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (onClose) field.blur();
        else send(field.value);
      }
      if (event.key === 'Escape' && onClose) {
        event.preventDefault();
        field.value = noted();
        field.blur();
      }
      const key = event.key.toLowerCase();
      if (ownsFieldUndo() && (event.metaKey || event.ctrlKey) && !event.altKey && (key === 'z' || key === 'y')) {
        event.preventDefault();
        const direction = key === 'z' && !event.shiftKey ? 'undo' : 'redo';
        if (!stepField(field, direction) && direction === 'undo') undoInNote();
        return;
      }
      // With nothing typed here since it opened or was saved, undo is the note's.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === 'z' && !typed.current) {
        event.preventDefault();
        undoInNote();
      }
    }}
  />;
}
