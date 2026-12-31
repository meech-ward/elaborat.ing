import { useCallback, useRef, useState, type RefObject } from "react";
import { LocalConflictError } from "@/features/project-storage/fileStore";
import type { DeletePlan, DeleteRequest } from "./deletePlan";
import { openFilesProblem } from "./moveSessions";
import { versionLiveNotes, type OperationSession } from "./operationSession";
import type { OpenTab } from "./tabs";
import { ChangedError, comparable, livePaths, projectFiles, whileOthersSave } from "./useFileMoves";
import type { WorkspaceStore } from "./workspaceStore";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the files looked like when the confirmation opened; a delete saves only if nothing it lists has changed. */
const planKey = (plan: DeletePlan, live: ReadonlySet<string>) =>
  JSON.stringify([plan.files, plan.folders, plan.references.map((reference) => (live.has(reference.path) ? reference.path : reference)), plan.blockers, plan.changes.map((change) => comparable(change, live))]);

/** One line for the notice after a delete. */
function summary(request: DeleteRequest, done: DeletePlan): string {
  const count = done.files.length;
  if ("folder" in request) {
    return `Deleted ${request.folder}${count ? ` with the ${count} ${count === 1 ? "file" : "files"} in it` : ""}.`;
  }
  const generated = count - 1;
  return `Deleted ${request.path}${generated ? ` with its ${generated} generated ${generated === 1 ? "file" : "files"}` : ""}.`;
}

class StalePlanError extends Error {
  constructor(readonly plan: DeletePlan) {
    super("Files changed since the confirmation opened. Check what goes now, then delete again.");
  }
}

/**
 * Deletes of files and folders. What goes is planned from the files on this
 * device when the confirmation opens, and planned again when the person
 * confirms; if that changed, the new plan is shown instead. The delete is
 * saved on this device as one change, which sync sends to the server as one
 * save, and the tabs of deleted files close.
 */
export function useFileDeletes({ client, tabs, sessions, busyRef, onBusy, notify, onDeleted }: {
  client: WorkspaceStore;
  tabs: RefObject<OpenTab[]>;
  sessions: RefObject<Map<string, OperationSession>>;
  /** One file operation at a time, shared with moves and with following what others do. */
  busyRef: RefObject<boolean>;
  /** Called as a delete starts, and as it ends with its tabs already told. */
  onBusy: (busy: boolean) => void;
  notify: (message: string) => void;
  /** Called with the deleted files once the delete is saved, to close their tabs. */
  onDeleted: (paths: string[], preserveLocation: boolean) => void;
}) {
  const [request, setRequest] = useState<DeleteRequest | null>(null);
  const [plan, setPlan] = useState<DeletePlan | null>(null);
  const [pending, setPending] = useState(false);
  /** The delete itself is saving; until then the confirmation can be cancelled. */
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const sequence = useRef(0);

  const planFor = useCallback(async (next: DeleteRequest) => {
    // An open editor's last draft write lands first, so the plan sees its unsaved edits.
    await client.flushLocalDrafts();
    await versionLiveNotes(sessions.current, client.sharedReviews && (() => client.sharedReviews!.refresh()));
    // The planner, with the MDX parser that finds references, loads with the first delete.
    const [{ files, folders, explicit }, { planDelete }] = await Promise.all([projectFiles(client, livePaths(sessions.current)), import("./deletePlan")]);
    return planDelete(files, folders, explicit, next);
  }, [client, sessions]);
  // The plan's own blockers already say what to do; the open tabs are checked when there are none.
  const sessionProblem = (next: DeletePlan) => (next.blockers.length ? null : openFilesProblem(next.files, tabs.current, sessions.current));

  const openFor = async (next: DeleteRequest) => {
    if (busyRef.current) return;
    const current = ++sequence.current;
    setRequest(next);
    setPlan(null);
    setError(null);
    setStale(false);
    setPending(true);
    try {
      const planned = await planFor(next);
      if (current !== sequence.current) return;
      setPlan(planned);
      setError(sessionProblem(planned));
    } catch (cause) {
      if (current === sequence.current) setError(message(cause));
    } finally {
      if (current === sequence.current) setPending(false);
    }
  };

  /** Plan again from the files as they are now, and delete if it is what the person confirmed. */
  const attempt = async (request: DeleteRequest, plan: DeletePlan): Promise<DeletePlan> => {
    const current = await planFor(request);
    const live = livePaths(sessions.current);
    if (planKey(current, live) !== planKey(plan, live)) throw new StalePlanError(current);
    const blocker = current.blockers[0];
    if (blocker) throw new Error(`${blocker.path}: ${blocker.reason}`);
    const problem = openFilesProblem(current.files, tabs.current, sessions.current);
    if (problem) throw new Error(problem);
    for (const path of current.files) sessions.current.get(path)?.freeze();
    try {
      await client.save(current.changes);
    } catch (cause) {
      if (cause instanceof LocalConflictError) throw new ChangedError(cause.path, live.has(cause.path), "deleted");
      throw cause;
    } finally {
      for (const path of current.files) sessions.current.get(path)?.release();
    }
    return current;
  };
  const apply = async (request: DeleteRequest, plan: DeletePlan, preserveLocation = false) => {
    if (busyRef.current) throw new Error("Another delete is in progress.");
    busyRef.current = true;
    onBusy(true);
    try {
      const current = await whileOthersSave(() => attempt(request, plan));
      onDeleted(current.files, preserveLocation);
      return current;
    } finally {
      busyRef.current = false;
      onBusy(false);
    }
  };

  // Only the reviewed plan can be committed. This closure stays in the
  // workbench and expires when the originating file inventory changes.
  const review = async (next: DeleteRequest) => {
    const planned = await planFor(next);
    const blocker = planned.blockers[0];
    if (blocker) throw new Error(`${blocker.path}: ${blocker.reason}`);
    const problem = sessionProblem(planned);
    if (problem) throw new Error(problem);
    return {
      files: planned.files.length, folders: planned.folders.length,
      references: planned.references.length,
      confirm: async () => { await apply(next, planned, true); },
    };
  };

  const commit = async () => {
    if (!request || !plan || busyRef.current || plan.blockers.length) return;
    setPending(true);
    setDeleting(true);
    setError(null);
    setStale(false);
    try {
      const current = await apply(request, plan);
      ++sequence.current;
      setRequest(null);
      setPlan(null);
      notify(summary(request, current));
    } catch (cause) {
      if (cause instanceof StalePlanError) {
        setPlan(cause.plan);
        setStale(true);
        setError(sessionProblem(cause.plan));
      } else {
        setError(message(cause));
      }
    } finally {
      setPending(false);
      setDeleting(false);
    }
  };

  return {
    request, plan, pending, deleting, error, stale, review,
    commit: () => void commit(),
    deleteFile: (path: string) => void openFor({ path }),
    deleteFolder: (folder: string) => void openFor({ folder }),
    close: () => {
      if (busyRef.current) return;
      ++sequence.current;
      setRequest(null);
      setPlan(null);
      setPending(false);
    },
  };
}
