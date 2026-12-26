/**
 * Undo and redo from the text of a table's cell or a component step through
 * the note's history. The note is then shown again, and the text the keyboard
 * was in is another element: when the step changed that very text the keyboard
 * goes back to it, and when it changed another place, that is where it goes,
 * as from the note's own text.
 */
let asked: { object: number; cell: number; field: number; text: string } | null = null;

const objects = () => [...document.querySelectorAll('.ProseMirror [data-fluid-object]')];
const cells = (object: Element) => [...object.querySelectorAll('td,th')];
const fields = (scope: Element) => [...scope.querySelectorAll<HTMLElement>('[data-authoring-from][contenteditable]')];

/** Note the place of `field`, whose undo or redo is about to be asked for. */
export function leaveFieldForHistory(field: HTMLElement) {
  const object = field.closest('[data-fluid-object]');
  if (!object) return;
  const cell = field.closest('td,th');
  const scope = cell ?? object;
  asked = { object: objects().indexOf(object), cell: cell ? cells(object).indexOf(cell) : -1, field: fields(scope).indexOf(field), text: scope.textContent ?? '' };
}

/**
 * The note that undo or redo made is on the page: `changed`, or as it was,
 * with nothing left to undo. Whether the keyboard went back to a field.
 */
export function returnToField(changed: boolean): boolean {
  const place = asked;
  asked = null;
  if (!place) return false;
  // In a live note the field kept the keyboard, wherever its row is now.
  const open = document.activeElement;
  if (open?.matches('[data-authoring-from][contenteditable]'))
    return !changed || (open.closest('td,th') ?? open.closest('[data-fluid-object]'))?.textContent !== place.text;
  const object = objects()[place.object];
  const scope = object && (place.cell < 0 ? object : cells(object)[place.cell]);
  if (!scope || (changed && scope.textContent === place.text)) return false;
  const within = fields(scope);
  const field = within[Math.min(Math.max(place.field, 0), within.length - 1)];
  if (!field) return false;
  field.focus();
  document.getSelection()?.selectAllChildren(field);
  document.getSelection()?.collapseToEnd();
  return true;
}
