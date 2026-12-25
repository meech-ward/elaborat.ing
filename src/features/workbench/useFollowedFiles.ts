import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject } from "react";
import { companionPaths } from "@/features/project-storage/model";
import type { DocumentEmbedSessions } from "./documentEmbeds";
import { followNotice, followPlan } from "./followFiles";
import type { OperationSession } from "./operationSession";
import { moveProjectView } from "./projectViews";
import { kindForPath } from "./session";
import { fileToOpen, type OpenTab, type TabAction, type TabFile } from "./tabs";
import type { WorkspaceFileRef, WorkspaceStore } from "./workspaceStore";

/** A file with the files made from it, which hold unsaved edits of their own. */
const withGenerated = (path: string) => (kindForPath(path) === "diagram" ? [path, ...companionPaths(path)] : [path]);

/**
 * Open files follow what other people, agents and devices do to them. A moved
 * file's tab goes to its new path with its unsaved edits. A deleted file's tab
 * closes, or stays as a file not saved yet when it has unsaved edits.
 * The moves and deletes made here settle their own tabs, so nothing is
 * followed while one runs (`busyRef`) or until its tabs show (`settling`).
 */
export function useFollowedFiles({ client, files, open, tabsRef, sessionsRef, savedRef, embeds, busyRef, settling, dispatch, notify }: {
  client: WorkspaceStore;
  files: readonly WorkspaceFileRef[];
  /** The tabs, and the embedded files open without one. */
  tabsRef: RefObject<OpenTab[]>;
  /** The tabs themselves: a change in them is checked too. */
  open: readonly OpenTab[];
  sessionsRef: RefObject<Map<string, OperationSession>>;
  /** Files whose session has a saved copy, also when their tab was opened without one. */
  savedRef: RefObject<Set<string>>;
  embeds: DocumentEmbedSessions;
  busyRef: RefObject<boolean>;
  settling: boolean;
  dispatch: Dispatch<TabAction>;
  notify: (message: string) => void;
}): (session: OperationSession) => void {
  const known = useRef(new Map<string, string>());
  const missed = useRef(false);
  const waiting = useRef(false);
  const [round, setRound] = useState(0);
  const follow = useCallback(async (listed: readonly WorkspaceFileRef[], shown: readonly OpenTab[]) => {
    // The pool of open notes can still hold a path a move or delete made here
    // has left, so a file without a tab counts only while a note shows it or
    // it has unsaved edits.
    const all = tabsRef.current
      .filter(({ path }) => shown.some((tab) => tab.path === path) || embeds.isEmbedded(path) || embeds.dirty(path))
      .map((tab) => ({ path: tab.path, saved: tab.revision !== null || savedRef.current.has(tab.path) }));
    const found = followPlan(all, known.current, listed);
    // A note with suggestions the project does not have yet stays open as it
    // is: its review says the file moved, and offers them as a file.
    const free = (path: string) => !sessionsRef.current.get(path)?.state().suggesting;
    const plan = { moved: found.moved.filter((move) => free(move.from)), gone: found.gone.filter(free) };
    waiting.current = plan.moved.length < found.moved.length || plan.gone.length < found.gone.length;
    if (!plan.moved.length && !plan.gone.length) return;
    busyRef.current = true;
    const frozen: OperationSession[] = [];
    const unsaved = new Set<string>();
    try {
      for (const path of [...plan.moved.map((move) => move.from), ...plan.gone]) {
        const session = sessionsRef.current.get(path);
        await session?.whenEditFinished?.();
        if (!session) continue;
        session.freeze();
        frozen.push(session);
        if (!session.state().dirty) continue;
        unsaved.add(path);
        await session.persistDraft?.();
      }
      await client.flushLocalDrafts();
      const leaving = new Set([...plan.moved.map((move) => move.from), ...plan.gone]);
      const occupied = new Set(tabsRef.current.filter((tab) => !leaving.has(tab.path)).map((tab) => tab.path));
      // A tab already at the new path keeps its own text, so this one's edits stay a file of their own.
      const apart = plan.moved.filter((move) => occupied.has(move.to) && unsaved.has(move.from));
      const moving = plan.moved.filter((move) => !apart.includes(move));
      await client.moveDrafts(moving.filter((move) => unsaved.has(move.from)).flatMap((move) => {
        const to = withGenerated(move.to);
        return withGenerated(move.from).map((from, index) => ({ from, to: to[index] }));
      }));
      const moved: Array<TabFile & { from: string }> = [];
      for (const { from, to } of moving) {
        moved.push({ from, ...fileToOpen(to, await client.read(to)) });
        moveProjectView(client.persistenceKey, from, to);
      }
      const kept: TabFile[] = [];
      const closed: string[] = [];
      for (const path of [...plan.gone, ...apart.map((move) => move.from)]) {
        if (unsaved.has(path)) kept.push({ path, content: (await client.read(path)).content, revision: null, savedContent: null });
        else closed.push(path);
      }
      dispatch({ type: "followed", moved, kept, closed });
      for (const path of [...moved.map((file) => file.from), ...closed]) embeds.forget(path);
      const message = followNotice({ moved: moving, gone: plan.gone }, unsaved, apart);
      if (message) notify(message);
    } catch {
      // The next file list tries again: nothing here loses the edits, which are kept on this device.
    } finally {
      for (const session of frozen) session.release();
      busyRef.current = false;
      // What changed meanwhile is looked at once the tabs show this pass.
      if (missed.current) setRound((count) => count + 1);
      missed.current = false;
    }
  }, [busyRef, client, dispatch, embeds, notify, savedRef, sessionsRef, tabsRef]);
  useEffect(() => {
    if (settling) return;
    if (busyRef.current) missed.current = true;
    else void follow(files, open);
  }, [busyRef, files, follow, open, round, settling]);
  // An open note tells the workbench when its suggestions are saved, or its review ends.
  return useCallback((session) => {
    if (!waiting.current || session.state().suggesting) return;
    waiting.current = false;
    setRound((count) => count + 1);
  }, []);
}
