import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject } from "react";
import { companionPaths } from "@/features/project-storage/model";
import type { DocumentEmbedSessions } from "./documentEmbeds";
import { followNotice, followPlan } from "./followFiles";
import { EDITING_PAUSE_MS, type OperationSession, type ViewPlace } from "./operationSession";
import { moveProjectView } from "./projectViews";
import { kindForPath } from "./session";
import { fileToOpen, type OpenTab, type TabAction, type TabFile } from "./tabs";
import type { WorkspaceFileRef, WorkspaceStore } from "./workspaceStore";

/** A file with the files made from it, which hold unsaved edits of their own. */
const withGenerated = (path: string) => (kindForPath(path) === "diagram" ? [path, ...companionPaths(path)] : [path]);

/**
 * A file that stays open as it is: a note with suggestions the project does
 * not have yet (its review says the file moved, and offers them as a file),
 * and one whose conflict is being settled, which can close it.
 */
function held(session: OperationSession | undefined): boolean {
  const state = session?.state();
  return Boolean(state?.suggesting || state?.choosing);
}

/**
 * Open files follow what other people, agents and devices do to them. A moved
 * file's tab goes to its new path with its unsaved edits. A deleted file's tab
 * closes, or stays as a file not saved yet when it has unsaved edits.
 * A moved file opens again, so the one on screen waits for a pause in the
 * person's typing first, and then gives them their place back.
 * The moves and deletes made here settle their own tabs, so nothing is
 * followed while one runs (`busyRef`) or until its tabs show (`settling`).
 */
export function useFollowedFiles({ client, files, open, tabsRef, isActive, sessionsRef, savedRef, embeds, busyRef, settling, dispatch, notify }: {
  client: WorkspaceStore;
  files: readonly WorkspaceFileRef[];
  /** The tabs, and the embedded files open without one. */
  tabsRef: RefObject<OpenTab[]>;
  /** The tabs themselves: a change in them is checked too. */
  open: readonly OpenTab[];
  /** Whether this is the file on screen. */
  isActive: (path: string) => boolean;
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
  const pause = useRef(0);
  const [round, setRound] = useState(0);
  useEffect(() => () => window.clearTimeout(pause.current), []);
  // A pass ends only once the tabs show it (`round` is part of the same
  // render): until then the files as they were are still open. Another pass
  // over them, or one of their drafts written late, would leave the edits at
  // the old path again.
  const shown = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    shown.current?.();
    shown.current = null;
  }, [round]);
  const follow = useCallback(async (listed: readonly WorkspaceFileRef[], inTabs: readonly OpenTab[]) => {
    // The pool of open notes can still hold a path a move or delete made here
    // has left, so a file without a tab counts only while a note shows it or
    // it has unsaved edits.
    const all = tabsRef.current
      .filter(({ path }) => inTabs.some((tab) => tab.path === path) || embeds.isEmbedded(path) || embeds.dirty(path))
      .map((tab) => ({ path: tab.path, saved: tab.revision !== null || savedRef.current.has(tab.path) }));
    const found = followPlan(all, known.current, listed);
    // A diagram renamed elsewhere after its canvas or layout changed here left
    // those under the old name, for its tab to settle (or for sync to send).
    const free = (path: string) => !held(sessionsRef.current.get(path)) && !withGenerated(path).some((name) =>
      name !== path && listed.some((file) => file.path === name && (file.conflict || file.unsynced)));
    // What is typed meanwhile is kept at the old path and goes along later,
    // unless another saved file has that path now.
    const editing = (path: string) => isActive(path) && Boolean(sessionsRef.current.get(path)?.state().editing) &&
      !listed.some((file) => file.path === path && file.revision !== null);
    const later = () => {
      window.clearTimeout(pause.current);
      pause.current = window.setTimeout(() => setRound((count) => count + 1), EDITING_PAUSE_MS);
    };
    // A live note that was deleted stays open with its text, to copy or export (LiveNotice.tsx).
    const live = (path: string) => Boolean(sessionsRef.current.get(path)?.state().live);
    const plan = { moved: found.moved.filter((move) => free(move.from) && !editing(move.from)), gone: found.gone.filter((path) => free(path) && !live(path)) };
    waiting.current = [...found.moved.map((move) => move.from), ...found.gone].some((path) => held(sessionsRef.current.get(path)));
    if (found.moved.some((move) => editing(move.from))) later();
    if (!plan.moved.length && !plan.gone.length) return;
    busyRef.current = true;
    const frozen: OperationSession[] = [];
    const unsaved = new Set<string>();
    const along = new Set<string>();
    const places = new Map<string, ViewPlace | null>();
    const end = () => {
      for (const session of frozen) session.release();
      busyRef.current = false;
    };
    try {
      for (const path of [...plan.moved.map((move) => move.from), ...plan.gone]) {
        const session = sessionsRef.current.get(path);
        await session?.whenEditFinished?.();
        if (!session) continue;
        if (plan.gone.includes(path) && session.becomeUnsaved && session.state().dirty) {
          // Nothing of it changes place, so the person can go on typing.
          unsaved.add(path);
          continue;
        }
        if (isActive(path)) {
          places.set(path, (await session.place?.()) ?? null);
          // They went on typing before it could be held still.
          if (editing(path)) return later();
        }
        session.freeze();
        frozen.push(session);
        // What is typed in a live note belongs to the file, whatever its name is.
        if (live(path)) {
          const to = plan.moved.find((move) => move.from === path)?.to;
          if (listed.some((file) => file.path === to && file.unsent === "private")) along.add(path);
          continue;
        }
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
        const file = await client.read(to);
        const text = live(from) ? sessionsRef.current.get(from)?.text : undefined;
        moved.push(text ? { from, path: to, content: text(), revision: file.revision, live: true, place: places.get(from) } : { from, ...fileToOpen(to, file), place: places.get(from) });
        moveProjectView(client.persistenceKey, from, to);
      }
      const kept: Array<{ path: string; reopen: TabFile | null }> = [];
      const closed: string[] = [];
      for (const path of [...plan.gone, ...apart.map((move) => move.from)]) {
        if (!unsaved.has(path)) closed.push(path);
        else if (sessionsRef.current.get(path)?.becomeUnsaved) kept.push({ path, reopen: null });
        else kept.push({ path, reopen: { path, content: (await client.read(path)).content, revision: null, savedContent: null } });
      }
      for (const { path } of kept.filter((file) => !file.reopen)) {
        sessionsRef.current.get(path)?.becomeUnsaved?.();
        embeds.becomeUnsaved(path);
      }
      dispatch({ type: "followed", moved, kept, closed });
      for (const path of [...moved.map((file) => file.from), ...closed]) embeds.forget(path);
      const message = followNotice({ moved: moving, gone: plan.gone }, new Set([...unsaved, ...along]), apart);
      if (message) notify(message);
      shown.current = end;
    } catch {
      // The next file list tries again: nothing here loses the edits, which are kept on this device.
    } finally {
      // What changed meanwhile is looked at once the tabs show this pass.
      if (shown.current === end || missed.current) setRound((count) => count + 1);
      if (shown.current !== end) end();
      missed.current = false;
    }
  }, [busyRef, client, dispatch, embeds, isActive, notify, savedRef, sessionsRef, tabsRef]);
  useEffect(() => {
    if (settling) return;
    if (busyRef.current) missed.current = true;
    else void follow(files, open);
  }, [busyRef, files, follow, open, round, settling]);
  // An open file tells the workbench when what held it is over.
  return useCallback((session) => {
    if (!waiting.current || held(session)) return;
    waiting.current = false;
    setRound((count) => count + 1);
  }, []);
}
