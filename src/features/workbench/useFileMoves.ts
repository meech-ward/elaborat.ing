import { useCallback, useRef, useState, type Dispatch, type RefObject } from "react";
import { LocalConflictError, type LocalChange } from "@/features/project-storage/fileStore";
import type { FolderMoveRequest, MovePlan, MoveRequest, MoveSourceFile } from "./movePlan";
import { holdsReferences } from "./moveRules";
import { affectedMovePaths, moveSessionProblem } from "./moveSessions";
import { versionLiveNotes, type OperationSession, type ViewPlace } from "./operationSession";
import { moveProjectView } from "./projectViews";
import type { OpenTab } from "./tabs";
import type { NavigationTabAction } from "./navigationTabs";
import type { WorkspaceStore } from "./workspaceStore";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * What the files looked like when the plan was made; a move saves only if
 * nothing it touches has changed. In a note that is live here others may write
 * all the time: only what the preview says of it counts, not its text.
 */
const planKey = (plan: MovePlan, live: ReadonlySet<string>) =>
  JSON.stringify([plan.moves, plan.updates.map(update => live.has(update.path) ? { ...update, references: update.references.map(({ from, to }) => ({ from, to })) } : update), plan.blockers, plan.changes.map(change => comparable(change, live))]);
/** A change of a file as a plan is compared: for a live note without its text and version. */
export const comparable = (change: LocalChange, live: ReadonlySet<string>) =>
  live.has(change.kind === "move" ? change.from : change.path) ? { ...change, content: "content" in change && change.content !== undefined, expectedRevision: null } : change;
export const livePaths = (sessions: ReadonlyMap<string, OperationSession>) => new Set([...sessions].filter(([, session]) => session.version).map(([path]) => path));
/** A file changed between the plan and its save, so nothing was. */
export class ChangedError extends Error {
  constructor(path: string, readonly live: boolean, what = "moved") {
    super(`${path} changed just now, so nothing was ${what}. Try again.`);
  }
}
/** Others can save a live note at any moment, which is no reason to ask the person to try again. */
export async function whileOthersSave<T>(attempt: () => Promise<T>): Promise<T> {
  for (let left = 3; ; left--) {
    try {
      return await attempt();
    } catch (cause) {
      if (!(cause instanceof ChangedError) || !cause.live || !left) throw cause;
    }
  }
}

/** Every file with the contents the planner needs, and every folder (`explicit`: the stored ones), read from this device. */
export async function projectFiles(client: WorkspaceStore, open: ReadonlySet<string>): Promise<{ files: MoveSourceFile[]; folders: string[]; explicit: string[] }> {
  await client.catchUp?.();
  const { files, directories, folders } = await client.listEntries();
  const loaded = await Promise.all(
    files.map(async (ref): Promise<MoveSourceFile> => {
      if (!holdsReferences(ref.path)) {
        return { path: ref.path, revision: ref.revision ?? "", saved: null, draft: ref.draft ? "" : null, conflict: ref.conflict };
      }
      const file = await client.read(ref.path);
      return { path: file.path, revision: file.revision ?? "", saved: file.savedContent, draft: file.draft ? file.content : null, conflict: file.conflict,
        ...(ref.typing && !open.has(ref.path) ? { typing: true } : {}),
        ...(ref.unsent && !open.has(ref.path) && client.readNewest ? { unsent: (await client.readNewest(ref.path)).content } : {}) };
    }),
  );
  return { files: loaded, folders: directories, explicit: folders };
}

/** One line for the notice after a rename or move. */
function summary(verb: string, done: MovePlan): string {
  const count = done.updates.filter(update => !done.moves.some(entry => entry.from === update.path)).length;
  const references = count ? ` Updated references in ${count} ${count === 1 ? "file" : "files"}.` : "";
  if (done.folder) {
    const files = done.moves.length ? ` with the ${done.moves.length} ${done.moves.length === 1 ? "file" : "files"} in it` : "";
    return `${verb} ${done.folder.from} to ${done.folder.to}${files}.${references}`;
  }
  const also = done.moves.length > 1 ? ` with its ${done.moves.length - 1} generated ${done.moves.length === 2 ? "file" : "files"}` : "";
  return `${verb} ${done.moves[0].from} to ${done.moves[0].to}${also}.${references}`;
}

class StalePlanError extends Error {
  constructor(readonly plan: MovePlan) {
    super("Files changed since the preview. Check the new preview, then move again.");
  }
}

/**
 * Renames and moves of files and folders. A move is planned from the files
 * on this device, then saved there as one change (the moves, every rewritten
 * reference, and a folder's explicit folders), which sync sends to the
 * server as one save. Open tabs follow their files.
 */
export function useFileMoves({ client, tabs, sessions, busyRef, onBusy, dispatch, notify, onFolderMove }: {
  client: WorkspaceStore;
  tabs: RefObject<OpenTab[]>;
  sessions: RefObject<Map<string, OperationSession>>;
  /** One file operation at a time, shared with deletes and with following what others do. */
  busyRef: RefObject<boolean>;
  /** Called as one of these moves starts, and as it ends with its tabs already told. */
  onBusy: (busy: boolean) => void;
  dispatch: Dispatch<NavigationTabAction>;
  notify: (message: string) => void;
  /** Called just before a folder move is saved, so the explorer's folder state can go with it. */
  onFolderMove?: (from: string, to: string) => void;
}) {
  const [target, setTarget] = useState<string | null>(null);
  /** Whether `target` is a file or a folder. */
  const [kind, setKind] = useState<"file" | "folder">("file");
  const [folder, setFolder] = useState("");
  const [plan, setPlan] = useState<MovePlan | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const request = useRef(0);

  const planFor = useCallback(async (move: MoveRequest | FolderMoveRequest) => {
    // The planner, with the MDX parser that finds references, loads with the first move.
    const [{ files, folders, explicit }, { planMove, planFolderMove }] = await Promise.all([projectFiles(client, livePaths(sessions.current)), import("./movePlan")]);
    return "path" in move ? planMove(files, folders, move) : planFolderMove(files, folders, explicit, move);
  }, [client, sessions]);

  /** Plan again from the files as they are now, and save it if it matches what the person saw. */
  const attempt = useCallback(async (move: MoveRequest | FolderMoveRequest, previewed: MovePlan | null, preserveLocation = false): Promise<MovePlan> => {
    // References are rewritten in saved files, so what was typed in live notes is there first.
    await versionLiveNotes(sessions.current, client.sharedReviews && (() => client.sharedReviews!.refresh()));
    const current = await planFor(move);
    const live = livePaths(sessions.current);
    if (previewed && planKey(previewed, live) !== planKey(current, live)) throw new StalePlanError(current);
    const blocker = current.blockers[0];
    if (blocker) throw new Error(`${blocker.path}: ${blocker.reason}`);
    const problem = moveSessionProblem(current, tabs.current, sessions.current);
    if (problem) throw new Error(problem);
    const paths = affectedMovePaths(current);
    for (const path of paths) sessions.current.get(path)?.freeze();
    try {
      if (current.folder) onFolderMove?.(current.folder.from, current.folder.to);
      try {
        await client.save(current.changes);
      } catch (cause) {
        if (cause instanceof LocalConflictError) throw new ChangedError(cause.path, live.has(cause.path));
        throw cause;
      }
      // The move is made: a link in a private draft that cannot follow it is left as it was typed.
      await Promise.all([...sessions.current.values()].map(session => session.followMove?.(current.moves).catch(() => {})));
      const moved = new Map(current.moves.map(entry => [entry.from, entry.to]));
      const updated = new Set(current.updates.map(update => update.path));
      const open = tabs.current.filter(tab => moved.has(tab.path) || updated.has(tab.path));
      // A live note takes rewritten references in place, as any version saved outside.
      const files = (await Promise.all(open.map(async tab => {
        const path = moved.get(tab.path) ?? tab.path;
        const live = sessions.current.get(tab.path)?.state().live;
        if (live && path === tab.path) return [];
        const read = await client.read(path);
        const place: ViewPlace | null = live ? (await sessions.current.get(tab.path)?.place?.()) ?? null : null;
        if (path !== tab.path) moveProjectView(client.persistenceKey, tab.path, path);
        return [{ from: tab.path, path, content: read.content, revision: read.revision, ...(live ? { live, place } : {}) }];
      }))).flat();
      for (const file of files) if (file.live) await sessions.current.get(file.from)?.whenEditFinished?.();
      for (const file of files) if (file.live) file.content = sessions.current.get(file.from)?.text?.() ?? file.content;
      dispatch({ type: "move-reconciled", files, preserveLocation });
    } finally {
      for (const path of paths) sessions.current.get(path)?.release();
    }
    return current;
  }, [client, dispatch, onFolderMove, planFor, sessions, tabs]);
  const apply = useCallback((move: MoveRequest | FolderMoveRequest, previewed: MovePlan | null, preserveLocation = false) => whileOthersSave(() => attempt(move, previewed, preserveLocation)), [attempt]);

  // Native folder actions use the same current plan, session freeze and atomic save
  // as a direct explorer drop. Report failures to the presenting controller.
  const organize = async (move: MoveRequest | FolderMoveRequest) => {
    if (busyRef.current) throw new Error("Another file operation is in progress.");
    busyRef.current = true;
    onBusy(true);
    try {
      await apply(move, null, true);
    } finally {
      busyRef.current = false;
      onBusy(false);
    }
  };

  const renameWith = useCallback(async (move: MoveRequest | FolderMoveRequest) => {
    if (busyRef.current) return;
    busyRef.current = true;
    onBusy(true);
    try {
      notify(summary("Renamed", await apply(move, null)));
    } catch (cause) {
      notify(`Rename refused: ${message(cause)}`);
    } finally {
      busyRef.current = false;
      onBusy(false);
    }
  }, [apply, busyRef, notify, onBusy]);
  const rename = useCallback((path: string, name: string) => renameWith({ path, name }), [renameWith]);
  const renameFolder = useCallback((folder: string, name: string) => renameWith({ folder, name }), [renameWith]);
  /** Direct explorer drop: the same freshly planned atomic move and editor guards as the dialog. */
  const moveFile = useCallback(async (path: string, folder: string): Promise<boolean> => {
    if (busyRef.current) {
      notify("Move refused: Another file operation is in progress. Wait for it to finish.");
      return false;
    }
    busyRef.current = true;
    onBusy(true);
    try {
      notify(summary("Moved", await apply({ path, folder }, null)));
      return true;
    } catch (cause) {
      notify(`Move refused: ${message(cause)}`);
      return false;
    } finally {
      busyRef.current = false;
      onBusy(false);
    }
  }, [apply, busyRef, notify, onBusy]);
  const requestFor = (destination: string): MoveRequest | FolderMoveRequest | null =>
    target === null ? null : kind === "folder" ? { folder: target, into: destination } : { path: target, folder: destination };

  const preview = async () => {
    const move = requestFor(folder);
    if (!move || busyRef.current) return;
    const sequence = ++request.current;
    setPending(true);
    setError(null);
    setStale(false);
    setPlan(null);
    try {
      const next = await planFor(move);
      if (sequence !== request.current) return;
      setPlan(next);
      // The plan's own blockers already say what to do; the open tabs are checked when there are none.
      setError(next.blockers.length ? null : moveSessionProblem(next, tabs.current, sessions.current));
    } catch (cause) {
      if (sequence === request.current) setError(message(cause));
    } finally {
      if (sequence === request.current) setPending(false);
    }
  };

  const commit = async () => {
    const move = requestFor(folder);
    if (!move || !plan || busyRef.current || plan.blockers.length) return;
    busyRef.current = true;
    onBusy(true);
    setPending(true);
    setError(null);
    try {
      const done = await apply(move, plan);
      setTarget(null);
      setPlan(null);
      notify(summary("Moved", done));
    } catch (cause) {
      if (cause instanceof StalePlanError) {
        setPlan(cause.plan);
        setStale(true);
        setError(cause.plan.blockers.length ? null : moveSessionProblem(cause.plan, tabs.current, sessions.current));
      } else {
        setError(message(cause));
      }
    } finally {
      busyRef.current = false;
      onBusy(false);
      setPending(false);
    }
  };

  const openFor = (path: string, what: "file" | "folder") => {
    if (busyRef.current) return;
    ++request.current;
    setTarget(path);
    setKind(what);
    setFolder("");
    setPlan(null);
    setError(null);
    setStale(false);
  };

  return {
    target, kind, folder, plan, pending, error, stale, rename, renameFolder, moveFile, preview, commit, organize,
    open: (path: string) => openFor(path, "file"),
    openFolder: (path: string) => openFor(path, "folder"),
    changeFolder: (path: string) => {
      ++request.current;
      setFolder(path);
      setPlan(null);
      setError(null);
      setStale(false);
    },
    close: () => {
      if (busyRef.current) return;
      ++request.current;
      setTarget(null);
      setPlan(null);
      setPending(false);
    },
  };
}
