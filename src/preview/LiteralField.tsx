import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { historyInNote } from './authoring';
import { FieldSteps, historyKey } from './fieldHistory';
import { captureSourceDraft, drawingSourceDrafts, getSourceDraft, goingSourceDraft, onSendField, restoreSourceDraft, typedNumber, type DraftRegion } from './sourceDrafts';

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
  const [steps] = useState(() => new FieldSteps(text));
  /** A word is being composed (an IME): not text yet. `send`: the text is asked for, and goes once the word is done. */
  const composing = useRef<'no' | 'yes' | 'send'>('no');
  const written = (now: string) => number ? String(typedNumber(now) ?? value) : now;
  /** The text the note has, or gets from here next. */
  const noted = () => (region && goingSourceDraft(region)) ?? value;
  const send = (now: string) => {
    if (composing.current !== 'no') {
      composing.current = 'send';
      return;
    }
    const next = written(now);
    if (next === noted()) return;
    onCommit(next);
    steps.sent();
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
      steps.heard(event.nativeEvent, event.currentTarget.value);
      setText(event.currentTarget.value);
      captureSourceDraft(event.currentTarget);
    }}
    onCompositionStart={() => { composing.current = 'yes'; }}
    onCompositionEnd={event => {
      const asked = composing.current === 'send';
      composing.current = 'no';
      if (!asked) return;
      captureSourceDraft(event.currentTarget);
      send(event.currentTarget.value);
    }}
    onBlur={event => {
      if (drawingSourceDrafts()) return;
      composing.current = 'no';
      const now = event.currentTarget.value;
      captureSourceDraft(event.currentTarget);
      send(now);
      // Still the field in use: the window lost the keyboard, and typing goes on here when it is back.
      if (document.activeElement === event.currentTarget) return;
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
      const step = historyKey(event), whose = step && steps.next(step);
      if (step && whose !== 'browser') {
        event.preventDefault();
        if (whose === 'send') send(field.value);
        historyInNote(step, field, steps);
      }
    }}
  />;
}
