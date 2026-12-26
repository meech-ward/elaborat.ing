import { useSyncExternalStore } from "react";

/**
 * Whether the parent's latest render said the document is read-only: the
 * person is a viewer, or the project is archived. Set before each render, so
 * everything rendered reads the same value; the parent refuses edits either
 * way. `preparing`: only until a newer version of the document shows (a
 * component's code is checked again after an edit).
 */
let readOnly = false;
let preparing = false;
const listeners = new Set<() => void>();

export function setReadOnly(value: boolean, untilNext = false): void {
  const next = value && untilNext;
  if (value === readOnly && next === preparing) return;
  readOnly = value;
  preparing = next;
  for (const listener of listeners) listener();
}

/** Whether the document can be changed at this moment. */
export function isReadOnly(): boolean {
  return readOnly;
}

/**
 * Whether its fields and buttons are away: not while it is only being
 * prepared, when an open field keeps the keyboard, and what is typed in it
 * waits (`holdSourceDrafts`).
 */
export function isShownOnly(): boolean {
  return readOnly && !preparing;
}

export function subscribeReadOnly(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * isShownOnly() for rendering. An island React does not render again on a
 * keystroke (preview-entry.tsx) still follows the document becoming
 * read-only, or editable again.
 */
export function useReadOnly(): boolean {
  return useSyncExternalStore(subscribeReadOnly, isShownOnly);
}
