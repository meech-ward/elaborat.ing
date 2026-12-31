import type { WorkspaceFileRef } from "./workspaceStore";

/** What became of the open files, from the project's latest file list. */
export interface FollowPlan {
  /** Open files whose saved file is at another path now. */
  moved: Array<{ from: string; to: string }>;
  /** Open files whose saved file is not in the project any more. */
  gone: string[];
}

/**
 * Where each open file is now. `known` holds each one's identity on this
 * device, which a move keeps (FileRef.localId); it learns the files seen at
 * their own path. A file that was never saved is on this device only, so
 * nobody else can have moved it.
 */
export function followPlan(
  open: readonly { path: string; saved: boolean }[],
  known: Map<string, string>,
  files: readonly Pick<WorkspaceFileRef, "path" | "localId" | "revision">[],
): FollowPlan {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const pathOf = new Map(files.flatMap((file) => (file.localId ? [[file.localId, file.path] as const] : [])));
  const paths = new Set(open.map((file) => file.path));
  for (const path of [...known.keys()]) if (!paths.has(path)) known.delete(path);
  const plan: FollowPlan = { moved: [], gone: [] };
  for (const { path, saved } of open) {
    const here = byPath.get(path);
    const id = known.get(path);
    const now = id === undefined ? undefined : pathOf.get(id);
    if (saved && now !== undefined && now !== path) plan.moved.push({ from: path, to: now });
    // Its record goes, or stays with only the unsaved edits kept here.
    else if (saved && (here ? here.revision === null : id !== undefined)) plan.gone.push(path);
    else if (here?.localId) known.set(path, here.localId);
  }
  return plan;
}

/**
 * One line for the notice: what moved or went, and that unsaved edits are kept.
 * `apart` are files whose edits stayed under the old path, because another tab
 * already had the new one.
 */
export function followNotice(plan: FollowPlan, unsaved: ReadonlySet<string>, apart: FollowPlan["moved"] = []): string | null {
  const parts: string[] = [];
  if (plan.moved.length === 1) {
    const [{ from, to }] = plan.moved;
    parts.push(`${from} was moved to ${to}.${unsaved.has(from) ? " Your unsaved edits moved with it." : ""}`);
  } else if (plan.moved.length) {
    parts.push(`${plan.moved.length} open files were moved.${plan.moved.some(({ from }) => unsaved.has(from)) ? " Your unsaved edits moved with them." : ""}`);
  }
  for (const { from, to } of apart) parts.push(`${from} was moved to ${to}. Your unsaved edits are kept here. Save to create ${from} again.`);
  for (const path of plan.gone)
    parts.push(unsaved.has(path) ? `${path} was deleted. Your unsaved edits are kept here. Save to create it again.` : `${path} was deleted, so its tab closed.`);
  return parts.length ? parts.join(" ") : null;
}
