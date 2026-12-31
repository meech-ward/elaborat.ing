import { ARRIVING_REVISION } from "./tabs";

/**
 * A clean session cannot recreate a saved file which moved or disappeared,
 * or copy an older saved version over the current one. Dirty edits remain
 * recovery drafts; a never-saved file can still keep its first local draft.
 */
export function isStaleCleanDraft(dirty: boolean, baseRevision: string | null, savedRevision: string | null | undefined): boolean {
  if (dirty) return false;
  // A followed file briefly shows an empty placeholder while its views load.
  if (baseRevision === ARRIVING_REVISION) return true;
  return (baseRevision !== null || savedRevision != null) && savedRevision !== baseRevision;
}
