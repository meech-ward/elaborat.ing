import { emptyTabs, tabTransition, type TabAction, type TabState } from "./tabs";

export type NavigationTabAction =
  | (TabAction & { fromLocation?: boolean; preserveLocation?: boolean; replaceFile?: boolean })
  | { type: "show-files"; sequence: number };
export interface NavigationTabState extends TabState {
  locationVersion: number;
  locationCommand: { version: number; path: string | null; replace: boolean } | null;
}
export const emptyNavigationTabs: NavigationTabState = { ...emptyTabs, locationVersion: 0, locationCommand: null };

/**
 * User/automatic tab transitions emit one URL command. URL reads emit none.
 * An action that changes nothing returns `state` itself, so React renders
 * nothing for it.
 */
export function navigationTabTransition(state: NavigationTabState, action: NavigationTabAction): NavigationTabState {
  // Keep each editor mounted with its edits. The next selection opens a
  // new history entry, even if the reader chooses the same file again.
  if (action.type === "show-files") return { ...state, active: null, sequence: action.sequence, locationCommand: null };
  const next = tabTransition(state, action);
  // A folder command can rename or close a parked tab without opening its editor.
  if (action.fromLocation || action.preserveLocation) return next === state && state.locationCommand === null ? state : { ...state, ...next, locationCommand: null };
  if (next === state) return state;
  if (next.active === state.active && action.type !== "select" && action.type !== "opened") return { ...state, ...next };
  const version = state.locationVersion + 1;
  return { ...state, ...next, locationVersion: version, locationCommand: {
    version, path: next.active,
    // A file picker replaces an open detail. Following a link still pushes
    // its destination, so Back can return to the passage containing it.
    replace: (action.replaceFile === true && state.active !== null) || (action.type !== "opened" && action.type !== "select"),
  } };
}
