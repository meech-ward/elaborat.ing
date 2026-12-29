import { flushSync } from 'react-dom';
import { ownsFieldUndo, placeIn, selectionOf, stepField, textNow, textPlace, type TextPlace } from './sourceDrafts';

/**
 * Whose undo is next in a field (a table cell's text, a component's text or
 * property, a code block's editor): the browser's, while it holds typing of
 * this field to take back, or the note's. The browser has one history for the
 * whole page and does not say whose step is next: past the field's own, its
 * undo would change text somewhere else, unseen by the note.
 */
export class FieldSteps {
  /** What the browser did last in the field, since its text was the note's. */
  private last: 'none' | 'typed' | 'undone' = 'none';
  /** The texts the field began with or sent to the note: once undone to one of them, what came before is in the note's history. */
  private noted: Set<string>;
  /** The field's text with all that was typed, which the browser's redo leads back to. */
  private typed: string;
  /** The field's text, as last heard or shown. */
  text: string;

  constructor(text: string) {
    this.text = text;
    this.typed = text;
    this.noted = new Set([text]);
  }

  /** The browser changed the field's text to `text`, by typing, a paste, undo or redo. */
  heard(event: Event, text: string) {
    const { inputType } = event as InputEvent;
    this.last = inputType === 'historyUndo' ? 'undone' : 'typed';
    if (inputType !== 'historyUndo' && inputType !== 'historyRedo') this.typed = text;
    this.text = text;
  }

  /** The field's text went to the note. */
  sent() {
    this.last = 'none';
    this.typed = this.text;
    this.noted.add(this.text);
  }

  /** The app put `text` in the field: when that is another text, the browser's steps in it no longer fit. */
  shows(text: string) {
    if (text === this.text) return;
    this.last = 'none';
    this.text = text;
    this.typed = text;
    this.noted = new Set([text]);
  }

  /** Whose step undo or redo is now. `send`: the note's, once it has the field's text, if it has not. */
  next(direction: 'undo' | 'redo'): 'browser' | 'note' | 'send' {
    if (this.last === 'none') return 'send';
    return direction === 'undo' && this.last === 'undone' && this.noted.has(this.text) ? 'note' : 'browser';
  }

  /**
   * Undo goes on to the note's steps, and the keyboard with it. What was
   * typed here and taken back, or null, is for the note's history to bring
   * back now (takenText.ts): the browser's redo is out of reach.
   */
  leave(): string | null {
    const { typed } = this;
    this.sent();
    return typed === this.text ? null : typed;
  }
}

/** Undo or redo, when `event` is the key for one. */
export function historyKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): 'undo' | 'redo' | null {
  const key = event.key.toLowerCase();
  if (!(event.metaKey || event.ctrlKey) || event.altKey || (key !== 'z' && key !== 'y')) return null;
  return key === 'z' && !event.shiftKey ? 'undo' : 'redo';
}

/**
 * Undo or redo pressed in `field`, when the step is the note's: which, and
 * whether the note has to get the field's text first, if it has not. Null when
 * it is the field's own step, or another key. The field's steps are its
 * draft's in a live note (`ownsFieldUndo`), and the browser's otherwise.
 */
export function noteStep(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'preventDefault'>, field: HTMLElement, steps: FieldSteps,
): { direction: 'undo' | 'redo'; send: boolean } | null {
  const direction = historyKey(event);
  if (!direction) return null;
  if (ownsFieldUndo()) {
    event.preventDefault();
    return stepField(field, direction) ? null : { direction, send: true };
  }
  const whose = steps.next(direction);
  if (whose === 'browser') return null;
  event.preventDefault();
  return { direction, send: whose === 'send' };
}

const mac = typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform);
/** The marks of bold or italics when `event` is the key for one, nothing for underline's, which Markdown has none for, or null for another key. */
export function formattingKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): string | null {
  if (!(mac ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return null;
  return { b: '**', i: '*', u: '' }[event.key.toLowerCase()] ?? null;
}

/**
 * Put `text` in the field with the keyboard, in place of what is selected
 * there, as the browser's own typing does: its undo then takes that back too,
 * and an `input` event says so. Setting the text would leave its history behind.
 */
export const typeText = (text: string): boolean => text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
/** The same for a line break, in text that shows its line breaks. */
export const typeLineBreak = (): boolean => document.execCommand('insertLineBreak');

/**
 * A place for the keyboard in one of the note's objects, which can be another
 * element once the note is shown again. It is known by its number among those
 * of its kind: a text; a one-line field, or the button that shows its text
 * until it is opened; a block of code, open in its editor or not; any other
 * control.
 */
const KINDS = [
  '[data-authoring-from][contenteditable]',
  'input[data-authoring-from],.source-literal-trigger',
  '.document-code-editor,.document-code pre',
  'button,input,select,textarea,a,[tabindex]',
];
const [TEXT, FIELD, CODE, CONTROL] = KINDS;
type Place = {
  /** How many objects the note has, which one this is, and which cell of it when it is a table. */
  objects: number; object: number; cell: number;
  /** A text's place in the note, which stays its own while others add rows or objects before it. */
  at: TextPlace | null;
  kind: string; index: number; name: string;
  /** What the object, or the table's cell, holds. */
  holds: string;
  /** A field that is open; its text, and where the caret, or each end of the selection, is in it. */
  open: boolean; text: string; start: number; end: number;
};

const objects = () => [...document.querySelectorAll('.ProseMirror [data-fluid-object]')];
const cells = (object: Element) => [...object.querySelectorAll('td,th')];
const all = (scope: Element, kind: string) => [...scope.querySelectorAll<HTMLElement>(kind)];
const isField = (element: Element): element is HTMLInputElement | HTMLTextAreaElement => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
/** The text of one: an empty one-line field's button shows a space, and shown code can lack the line break at its end. */
const textOf = (element: HTMLElement) => (isField(element) ? element.value : element.textContent ?? '').replace(/^\u00a0$|\n$/, '');
const nameOf = (element: HTMLElement) => (element.getAttribute('aria-label') ?? '').replace(/^Edit /, '').toLowerCase();
/** The object's source, by the hash in its id (blocks.ts), and its texts as they are on the page now. */
const holdsNow = (scope: Element) => JSON.stringify([
  scope.getAttribute('data-fluid-object')?.split(':')[1], ...[TEXT, FIELD, CODE].flatMap(kind => all(scope, kind).map(textOf)),
]);

function placeOf(element: Element | null): Place | null {
  const object = element instanceof HTMLElement ? element.closest('[data-fluid-object]') : null;
  const kind = object && KINDS.find(each => element!.matches(each));
  if (!object || !kind) return null;
  const target = element as HTMLElement, cell = target.closest('td,th'), shown = objects();
  const scope = cell && object.contains(cell) ? cell : object;
  return {
    objects: shown.length, object: shown.indexOf(object), cell: scope === object ? -1 : cells(object).indexOf(scope),
    at: kind === TEXT ? textPlace(target) : null,
    kind, index: all(scope, kind).indexOf(target), name: nameOf(target), holds: holdsNow(scope),
    open: isField(target), text: textOf(target), ...(kind === CONTROL ? { start: 0, end: 0 } : selectionOf(target)),
  };
}

/** The object, or the table's cell, `place` is in, on the page now: null when its text is gone, or the note has more or fewer objects. */
function scopeOf(place: Place): Element | null {
  const text = place.at ? textNow(place.at) : undefined;
  if (text !== undefined) return text?.closest(place.cell < 0 ? '[data-fluid-object]' : 'td,th') ?? null;
  const shown = objects(), object = shown.length === place.objects ? shown[place.object] : undefined;
  return (object && (place.cell < 0 ? object : cells(object)[place.cell])) ?? null;
}

/** The same place in the text `now`: as far from its start or, after what changed, from its end. */
function carried(at: number, before: string, now: string): number {
  let same = 0;
  while (same < before.length && before[same] === now[same]) same++;
  return at <= same ? at : Math.max(same, now.length - (before.length - at));
}

/** What is at `place` in `scope` now, if it is there: a field that was open is opened again. */
function elementAt(place: Place, scope: Element): HTMLElement | null {
  const there = () => {
    const same = all(scope, place.kind), element = same[Math.min(place.index, same.length - 1)] as HTMLElement | undefined;
    return element && (place.kind === TEXT || place.kind === CODE || nameOf(element) === place.name) ? element : null;
  };
  const closed = place.kind === FIELD && place.open ? there() : null;
  if (closed instanceof HTMLButtonElement) flushSync(() => closed.click());
  return there();
}

/** Give the keyboard to what is at `place` in `scope` now, if it is there, with the caret at the text's `end`, or where it was. */
function focusPlace(place: Place, scope: Element, end: boolean): boolean {
  const element = elementAt(place, scope);
  if (!element) return false;
  element.focus({ preventScroll: true });
  if (element instanceof HTMLButtonElement || place.kind === CONTROL) return true;
  const text = textOf(element);
  const [from, to] = end ? [text.length, text.length] : [carried(place.start, place.text, text), carried(place.end, place.text, text)];
  if (isField(element)) element.setSelectionRange(from, to);
  else document.getSelection()?.setBaseAndExtent(...placeIn(element, from), ...placeIn(element, to));
  return true;
}

/**
 * Undo and redo from an object step through the note's history. The note is
 * then shown again: when the step changed the object the keyboard was in, or
 * the table's cell, it goes back there, and when it changed another place,
 * that is where it goes, as from the note's own text.
 */
let asked: Place | null = null;
/** Where the keyboard was when the note was last about to be drawn. */
let had: Place | null = null;

/** Note the place of what has the keyboard: undo or redo is asked for from there. */
export function leaveForHistory(element: Element | null) {
  asked = placeOf(element);
}

/**
 * The note that undo or redo made is on the page: `changed`, or as it was,
 * with nothing left to undo. Whether the keyboard went back to an object. Of
 * two quick presses the first one's note has used the place they left. In a
 * `live` note a text typed in meanwhile kept it, wherever its row is now.
 */
export function returnFromHistory(changed: boolean, live = false): boolean {
  const place = asked ?? had;
  asked = null;
  const open = place && live ? placeOf(document.activeElement) : null;
  if (open?.kind === TEXT) return !changed || open.holds !== place!.holds;
  const scope = place && scopeOf(place);
  return !!scope && !(changed && holdsNow(scope) === place.holds) && focusPlace(place, scope, changed);
}

/**
 * The note is about to be drawn. What this returns gives the keyboard, once
 * it is, back to what had it in one of the note's objects, if that object was
 * made anew and left it nowhere: an edit of a component does that, when the
 * keyboard is already on its next control, and so does someone else's edit.
 */
export function holdKeyboard(): () => void {
  const place = had = document.hasFocus() ? placeOf(document.activeElement) : null;
  return () => {
    const scope = place && (!document.activeElement || document.activeElement === document.body) ? scopeOf(place) : null;
    if (place && scope) focusPlace(place, scope, false);
  };
}

/** Finds `element`, a text or a control in one of the note's objects, on the page as it is then: once the object is made anew, another is in its place. */
export function samePlace(element: HTMLElement): () => HTMLElement | null {
  const place = placeOf(element);
  const controls = () => (place && scopeOf(place)?.querySelectorAll(CONTROL).length) ?? 0, before = controls();
  return () => {
    if (element.isConnected) return element;
    const scope = place && scopeOf(place);
    // Among more or fewer controls than there were, it cannot be told which one it is.
    return scope && (place.kind !== CONTROL || controls() === before) ? elementAt(place, scope) : null;
  };
}
