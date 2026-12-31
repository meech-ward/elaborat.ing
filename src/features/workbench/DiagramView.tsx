import { useWorkbenchPresentation } from "./WorkbenchPresentation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Banner, BannerAction, PhoneHeader, commandShortcut, confirmAction, isApplePlatform, type MenuEntry } from "@/features/design-system";
// Excalidraw's own layout, for the generated canvas.
import "@excalidraw/excalidraw/index.css";
import "./canvasOverrides.css";
import { DrawingCanvas, exportDrawingPng, exportDrawingSvg, scenesEqual, type DrawingCanvasApi, type DrawingScene } from "@/features/drawings/index.ts";
import { useCanvasComments } from "@/features/comments";
import { parseDrawingFile } from "@/features/drawings/parse.ts";
import { saveDrawingFile } from "@/features/drawings/serialize.ts";
import { LocalConflictError, type LocalChange } from "@/features/project-storage/fileStore";
import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import { SourceEditor, type SourceEditorApi } from "@/features/source";
import { d2ErrorLines } from "@/features/structured/d2ErrorLines";
import { compileD2Diagram } from "@/features/structured/compiler";
import { conflictNotes, diagramNotes, keptPlaces } from "@/features/structured/diagramNotes";
import { diagramSidecarText } from "@/features/structured/diagramPersistence";
import { changedGeneratedLabels, isNodeLabel, synchronizeLabels, type LabelEdit } from "@/features/structured/labelSync";
import {
  readSidecarFile,
  regenerateDiagram,
  resetOverrides,
  sidecarPathFor,
  toDrawingScene,
  toNativeScene,
  writeSidecarFile,
} from "@/features/structured/structuredClient";
import type { Diagnostic, GeneratedBaseline, MergeConflict } from "@/features/structured/types.ts";
import { finishCanvasText, settleChoice, type SavedVersion } from "./conflictChoice";
import type { DocumentConflict } from "./conflictWords";
import { ConflictBanner } from "./ConflictBanner";
import { nativePathFor, projectDiagramArtifact, readDiagramCompanion } from "./diagramArtifact";
import { downloadBlob, downloadText } from "./download";
import { EDITING_PAUSE_MS, type OperationSession } from "./operationSession";
import { readProjectView, writeProjectView } from "./projectViews";
import { baseRevisionOf, type TabFile } from "./tabs";
import { useCanvasPresentation, useCanvasTheme } from "./viewTheme";
import { FileHeader } from "./FileHeader";
import { recordFileSave } from "./nativeChrome";
import { isStaleCleanDraft } from "./draftPersistence";
import { useMobileSource } from "./useMobileSource";
import { useCanvasStage } from "./canvasStage";
import { canvasViewFrom, useCanvasViews, type CanvasView } from "./canvasViews";
import { useDesktopFrame } from "./tabline";
import type { WorkspaceStore } from "./workspaceStore";
import { useSettledError, useTyping } from "@/lib/settledError";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Compile for the planners that take a raw diagram, failing on a syntax error. */
async function compileOrThrow(source: string) {
  const compiled = await compileD2Diagram(source);
  if (!compiled.ok) throw new Error(compiled.error);
  return compiled.diagram;
}

/** How long a conflict choice waits for the canvas to follow the code. */
const REDRAW_WAIT_MS = 5000;

/**
 * One open D2 diagram: its code, and the canvas generated from it. A diagram
 * is three files saved together: the `.d2` source, the generated `.excalidraw`
 * canvas (where freehand additions and moved shapes live), and the `.d2.json`
 * sidecar with the generation baseline. They save on the device as one change,
 * so sync sends them as one `save_files` call. D2 compiles in the browser. A
 * compile error keeps the last valid canvas and never touches saved files.
 * On a desktop, Split shows the code over the left half of the canvas, and
 * code changes reach the canvas as they are typed (the canvas is view-only
 * while the code does not compile).
 */
export function DiagramView({
  localFileId,
  client,
  initial,
  active,
  onState,
  onOperationSession,
  blocked = false,
  navigation,
  savedRevision,
  syncConflict = null,
  onResolveConflict,
  onDeletedElsewhere,
  onDuplicate,
  readOnly = null,
}: {
  client: WorkspaceStore;
  localFileId?: string;
  initial: TabFile;
  active: boolean;
  onState: (path: string, dirty: boolean, notice: string | null) => void;
  onOperationSession?: (path: string, session: OperationSession | null) => void;
  blocked?: boolean;
  navigation?: ReactNode;
  /** The saved copy's revision in the latest file list; a change made elsewhere shows up here. */
  savedRevision?: string | null;
  /** What this diagram met on the server, when its sync stopped for a choice. */
  syncConflict?: DocumentConflict | null;
  onResolveConflict?: (choice: ConflictChoice) => Promise<ConflictResolution | void>;
  /** The version a choice took is a deletion: close this diagram. */
  onDeletedElsewhere?: () => void;
  /** Copies the file, as it is on screen, next to itself and opens the copy. Absent when read-only. */
  onDuplicate?: () => void;
  /** Why the project cannot be changed, or null. The code and canvas are then shown, never edited or kept as drafts. */
  readOnly?: string | null;
}) {
  const path = initial.path;
  const conflicted = syncConflict !== null;
  const theme = useCanvasTheme();
  const desktop = useDesktopFrame();
  const present = useCanvasPresentation("diagram");
  const nativePath = useMemo(() => nativePathFor(path), [path]);
  const sidecarPath = useMemo(() => sidecarPathFor(path), [path]);

  const [opened, setOpened] = useState(() => ({
    source: initial.content,
    saved: initial.savedContent !== undefined ? initial.savedContent ?? "" : initial.revision ? initial.content : "",
    revision: initial.revision,
  }));
  const [source, setSource] = useState(opened.source);
  const [savedSource, setSavedSource] = useState(opened.saved);
  const [baseRevision, setBaseRevision] = useState<string | null>(opened.revision);
  const [nativeRevision, setNativeRevision] = useState<string | null>(null);
  const [sidecarRevision, setSidecarRevision] = useState<string | null>(null);
  const [scene, setScene] = useState<DrawingScene | null>(null);
  const [savedScene, setSavedScene] = useState<DrawingScene | null>(null);
  const [savedSidecarText, setSavedSidecarText] = useState<string | null>(null);
  const [savedNativeBytes, setSavedNativeBytes] = useState<string | null>(null);
  const [savedSidecarBytes, setSavedSidecarBytes] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<GeneratedBaseline | null>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  // The code those were found in.
  const [diagnosed, setDiagnosed] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<MergeConflict[]>([]);
  // The notes about the drawing that were read and put away.
  const [notesRead, setNotesRead] = useState<string | null>(null);
  // What opening made of the saved code, and whether that compiled.
  const [atOpen, setAtOpen] = useState<{ scene: DrawingScene; ok: boolean } | null>(null);
  const [mode, setMode] = useState<CanvasView>(() => canvasViewFrom(readProjectView(client.persistenceKey, path)));
  useEffect(() => {
    writeProjectView(client.persistenceKey, path, mode);
  }, [client.persistenceKey, path, mode]);
  // The person's own edits in the code: while they type, an error in the
  // half-typed code waits until they pause, or until they act on the code (a
  // view switch, Regenerate, Reset layout, Save, an export) and it shows at
  // once (lib/settledError.ts).
  const { typing, typed, settle } = useTyping();
  const { view, header: viewHeader } = useCanvasViews(mode, active, (next) => {
    settle();
    setMode(next);
  }, "Diagram view");
  /** The code the canvas was last generated from. */
  const generatedFrom = useRef<string | null>(null);
  // Set at open when the canvas had to be generated (none saved, or the code changed since).
  const generatedAtOpen = useRef(false);
  // While that canvas is saved on its own, the header offers no Save: it would
  // show for a moment and go, moving the view switch under the pointer.
  const [savingAtOpen, setSavingAtOpen] = useState(false);
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [persistenceFailure, setPersistenceFailure] = useState<{ message: string; retry: "draft" | "save" } | null>(null);
  const [pendingLabels, setPendingLabels] = useState<LabelEdit[]>([]);
  const [labelError, setLabelError] = useState<string | null>(null);
  /** A save was refused because one of the three files changed after editing began. */
  const [conflict, setConflict] = useState<{ path: string; revision: string; content: string | null } | null>(null);
  const [changedElsewhere, setChangedElsewhere] = useState<string | null>(null);
  const frozen = useRef(false);
  const locked = blocked || Boolean(readOnly);
  useLayoutEffect(() => {
    frozen.current = locked;
  }, [locked]);
  const sourceApi = useRef<SourceEditorApi | null>(null);
  // The latest code and canvas, ahead of React's render: edits write it at
  // once, and a layout effect (which runs as a render commits, before any
  // later input) catches the other updates without undoing a newer edit.
  const latest = useRef({ source, scene, revision: 0 });
  useLayoutEffect(() => {
    latest.current = { source, scene, revision: latest.current.revision + Number(latest.current.source !== source) };
  }, [source, scene]);
  const codeErrors = useMemo(() => {
    const errors = diagnostics.filter((entry) => entry.severity === "error").flatMap((entry) =>
      (d2ErrorLines(path, entry.message) ?? [entry.message]).map((message) => ({ ...entry, message })),
    );
    return errors.length > 0 ? errors : null;
  }, [diagnostics, path]);
  const shownErrors = useSettledError(codeErrors, typing, diagnosed === source);

  const changeSource = useCallback((text: string) => {
    if (frozen.current) return;
    // Code that arrived is the source already (the layout effect above).
    if (text !== latest.current.source) typed();
    latest.current = { ...latest.current, source: text, revision: latest.current.revision + Number(latest.current.source !== text) };
    setLabelError(null);
    setSource(text);
  }, [typed]);

  const changeCanvas = useCallback((next: DrawingScene) => {
    if (frozen.current) return;
    const previous = latest.current.scene;
    latest.current = { ...latest.current, scene: next };
    setScene(next);
    if (!previous || !baseline) return;
    const changed = changedGeneratedLabels(toNativeScene(previous), toNativeScene(next), baseline);
    const edits = changed.filter((edit) => isNodeLabel(edit, baseline));
    if (changed.length !== edits.length) setNotice("This generated text stays a canvas-only change. Only node labels update the D2 code.");
    if (!edits.length) return;
    setLabelError(null);
    setPendingLabels((pending) => {
      const combined = new Map(pending.map((edit) => [edit.elementId, edit]));
      for (const edit of edits) {
        const original = combined.get(edit.elementId)?.before ?? edit.before;
        if (original === edit.after) combined.delete(edit.elementId);
        else combined.set(edit.elementId, { ...edit, before: original });
      }
      return [...combined.values()];
    });
  }, [baseline]);

  // A renamed node label on the canvas becomes a D2 edit, once D2 accepts it.
  useEffect(() => {
    if (!pendingLabels.length || !baseline || !scene) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        const result = await synchronizeLabels(source, baseline, pendingLabels, compileOrThrow);
        if (!alive || latest.current.source !== source || latest.current.scene !== scene) return;
        if (result.error) {
          setLabelError(result.error);
          return;
        }
        // The code editor records the change in its own undo history.
        generatedFrom.current = result.source;
        if (result.source !== source) {
          sourceApi.current?.applyExternalPatches([{ from: 0, to: source.length, expected: source, insert: result.source }]);
          changeSource(result.source);
        }
        setBaseline(result.baseline);
        setPendingLabels([]);
        setLabelError(null);
      })();
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [source, scene, baseline, pendingLabels, changeSource]);

  // Elements, image files and canvas preferences all count, as for drawings.
  const sceneDirty = useMemo(() => {
    if (!scene || !savedScene) return scene !== savedScene;
    return !scenesEqual(savedScene, scene);
  }, [scene, savedScene]);
  const sidecarText = useMemo(() => (scene ? diagramSidecarText(baseline, scene) : null), [baseline, scene]);
  // Without what was deleted on the canvas since: it is not there any more. A
  // viewer changed nothing.
  const kept = useMemo(() => {
    if (readOnly) return [];
    const there = new Set(scene?.elements.flatMap((element) => (element.isDeleted ? [] : [element.id])));
    return conflicts.filter((conflict) => there.has(conflict.elementId));
  }, [conflicts, readOnly, scene]);
  // A canvas made here from newer code than the saved one is no edit of
  // somebody who only reads, and neither is the empty one of code that does
  // not compile. (Anyone else's is saved at once, below.)
  const nobodys = useMemo(
    () => (Boolean(readOnly) || atOpen?.ok === false) && source === savedSource && atOpen !== null && scene !== null && scenesEqual(atOpen.scene, scene),
    [readOnly, atOpen, source, savedSource, scene],
  );
  const dirty = !nobodys && (source !== savedSource || sceneDirty || sidecarText !== savedSidecarText);

  // Unsaved edits to any of the three files are kept on the device.
  const persistDraft = useCallback(async () => {
    if (!booted || !scene || readOnly || isStaleCleanDraft(dirty, baseRevision, savedRevision)) return;
    await client.persistDrafts([
      { path, content: source, baseRevision },
      ...(dirty || savedNativeBytes !== null
        ? [{ path: nativePath, content: dirty ? saveDrawingFile(scene, null).text : savedNativeBytes!, baseRevision: nativeRevision }]
        : []),
      ...((dirty ? sidecarText : savedSidecarBytes) === null
        ? []
        : [{ path: sidecarPath, content: (dirty ? sidecarText : savedSidecarBytes)!, baseRevision: sidecarRevision }]),
    ]);
  }, [booted, scene, readOnly, client, path, source, baseRevision, savedRevision, dirty, savedNativeBytes, nativePath, nativeRevision, sidecarText, savedSidecarBytes, sidecarPath, sidecarRevision]);
  // A conflict choice is being stored (settleChoice): edits go on, and are kept once it is.
  const choosing = useRef(false);
  useEffect(() => {
    // While a choice is being stored, or something holds the file still (a move, say), that keeps the edits itself.
    if (choosing.current || frozen.current) return;
    void persistDraft().then(() => setPersistenceFailure(failure => failure?.retry === "draft" ? null : failure), (error: unknown) => setPersistenceFailure({ message: message(error), retry: "draft" }));
  }, [persistDraft]);

  useEffect(() => {
    onState(path, dirty, notice);
  }, [path, dirty, notice, onState]);

  const editedAt = useRef(0);
  useEffect(() => { editedAt.current = performance.now(); }, [source, scene, sidecarText]);
  const operation = useRef({ dirty, saving, pending: true, reconciled: false });
  useLayoutEffect(() => {
    operation.current = {
      dirty,
      saving,
      pending: !booted || regenerating || pendingLabels.length > 0,
      reconciled: booted && !bootError && baseRevision !== null && !conflict && !changedElsewhere && !conflicted && pendingLabels.length === 0,
    };
  }, [dirty, saving, booted, regenerating, pendingLabels.length, bootError, baseRevision, conflict, changedElsewhere, conflicted]);
  useLayoutEffect(() => {
    onOperationSession?.(path, {
      state: () => ({ ...operation.current, choosing: choosing.current, editing: performance.now() - editedAt.current < EDITING_PAUSE_MS }),
      freeze: () => {
        frozen.current = true;
      },
      release: () => {
        frozen.current = locked;
      },
      persistDraft,
    });
    return () => onOperationSession?.(path, null);
  }, [onOperationSession, path, persistDraft, locked]);

  // Reconnecting replaces the store, not the open document. Only a new
  // opening (including showSaved) should compile the original source again.
  const loaded = useRef<typeof opened | null>(null);
  useEffect(() => {
    if (loaded.current === opened) return;
    let alive = true;
    void (async () => {
      try {
        const [native, sidecar] = await Promise.all([readDiagramCompanion(client, nativePath), readDiagramCompanion(client, sidecarPath)]);
        if (!alive) return;
        setNativeRevision(native ? baseRevisionOf(native) : null);
        setSidecarRevision(sidecar ? baseRevisionOf(sidecar) : null);
        setSavedNativeBytes(native?.savedContent ?? null);
        setSavedSidecarBytes(sidecar?.savedContent ?? null);
        const result = await projectDiagramArtifact({
          source: opened.source,
          nativePath,
          nativeContent: native?.content ?? null,
          sidecarContent: sidecar?.content ?? null,
          compile: async () => {
            const compiled = await compileD2Diagram(opened.source);
            return compiled.ok ? { diagram: compiled.diagram, error: null } : { diagram: null, error: compiled.error };
          },
        });
        if (!alive) return;
        setScene(result.scene);
        setAtOpen(result.scene && { scene: result.scene, ok: result.ok });
        setBaseline(result.baseline);
        setDiagnostics(result.diagnostics);
        setDiagnosed(opened.source);
        setConflicts(result.conflicts);
        setSavedScene(native?.savedContent ? parseDrawingFile(native.savedContent, nativePath).scene : null);
        setSavedSidecarText(sidecar?.savedContent ? writeSidecarFile(readSidecarFile(sidecar.savedContent)) : null);
        setPendingLabels(result.pendingLabels);
        generatedFrom.current = opened.source;
        generatedAtOpen.current = result.ok && result.scene !== result.persistedScene && !result.conflicts.length;
        setSavingAtOpen(generatedAtOpen.current);
        if (!result.ok) setMode("source");
        loaded.current = opened;
        setBootError(null);
      } catch (error) {
        if (alive) setBootError(message(error));
      } finally {
        if (alive) setBooted(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, opened, nativePath, sidecarPath]);

  const regenerate = useCallback(async () => {
    settle();
    if (frozen.current || !scene || regenerating) return;
    if (pendingLabels.length) {
      setNotice("Wait for the canvas label to reach the code before regenerating.");
      return;
    }
    setRegenerating(true);
    setNotice(null);
    try {
      const compiled = await compileD2Diagram(source);
      const result = await regenerateDiagram(compiled.ok ? compiled.diagram : null, compiled.ok ? null : compiled.error, {
        source,
        prior: { baseline, scene },
        baseScene: scene,
      });
      if (latest.current.source !== source || latest.current.scene !== scene) {
        setNotice("Newer edits arrived while regenerating, so they were kept. Regenerate again.");
        return;
      }
      generatedFrom.current = source;
      setScene(result.scene);
      setBaseline(result.baseline);
      setDiagnostics(result.diagnostics);
      setDiagnosed(source);
      setConflicts(result.conflicts);
      const places = keptPlaces(result.conflicts);
      setNotice(
        result.ok
          ? places > 0
            ? `Regenerated, keeping your version in ${places} ${places === 1 ? "place" : "places"}.`
            : "Regenerated. Freehand additions and moved shapes were kept."
          : "The code does not compile, so the last valid canvas was kept.",
      );
    } finally {
      setRegenerating(false);
    }
  }, [scene, regenerating, pendingLabels.length, settle, source, baseline]);

  const resetLayout = useCallback(async () => {
    settle();
    if (frozen.current || !scene || regenerating) return;
    if (pendingLabels.length) {
      setNotice("Wait for the canvas label to reach the code before resetting.");
      return;
    }
    if (!(await confirmAction("Reset every moved or restyled shape to the generated layout? Freehand additions are kept.", { confirmLabel: "Reset layout" }))) return;
    if (frozen.current) return;
    setNotice(null);
    setRegenerating(true);
    try {
      const compiled = await compileD2Diagram(source);
      if (!compiled.ok) {
        setNotice(`Not reset: the code does not compile (${d2ErrorLines(path, compiled.error)?.join("; ") ?? compiled.error}).`);
        return;
      }
      const fresh = await regenerateDiagram(compiled.diagram, null, { source, prior: null, baseScene: null });
      if (latest.current.source !== source || latest.current.scene !== scene) {
        setNotice("Newer edits arrived while resetting, so they were kept. Reset again.");
        return;
      }
      generatedFrom.current = source;
      const merged = resetOverrides({
        currentScene: toNativeScene(scene),
        freshScene: toNativeScene(fresh.scene),
        freshBaseline: fresh.baseline ?? { language: "d2", sourceHash: "", elements: {} },
      });
      setScene(toDrawingScene(merged.scene, scene));
      setBaseline(merged.baseline);
      setDiagnostics(merged.diagnostics);
      setDiagnosed(source);
      setConflicts([]);
      setNotice("Reset to the generated layout, with freehand additions kept. Save to keep it.");
    } catch (error) {
      setNotice(`Reset failed: ${message(error)}`);
    } finally {
      setRegenerating(false);
    }
  }, [scene, regenerating, pendingLabels.length, settle, source, path]);

  // Split: code changes reach the canvas as they are typed, as Regenerate
  // does, without its notices.
  useEffect(() => {
    if (view !== "split" || !booted || !scene || regenerating || pendingLabels.length || source === generatedFrom.current) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        if (frozen.current) return;
        const compiled = await compileD2Diagram(source);
        const result = await regenerateDiagram(compiled.ok ? compiled.diagram : null, compiled.ok ? null : compiled.error, {
          source,
          prior: { baseline, scene },
          baseScene: scene,
        });
        if (!alive || latest.current.source !== source || latest.current.scene !== scene) return;
        generatedFrom.current = source;
        setScene(result.scene);
        setBaseline(result.baseline);
        setDiagnostics(result.diagnostics);
        setDiagnosed(source);
        setConflicts(result.conflicts);
      })();
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [view, booted, scene, regenerating, pendingLabels.length, source, baseline]);

  /** Save was pressed while a save was on its way: what that one left out goes after it. */
  const saveAgain = useRef(false);
  /** Save the source and both generated files as one change. `overwrite` saves over files that changed meanwhile. */
  const save = useCallback(async (overwrite = false) => {
    settle();
    if (saving) saveAgain.current = true;
    if (frozen.current || saving) return false;
    if (pendingLabels.length) {
      setNotice("Wait for the canvas label to reach the code before saving.");
      return false;
    }
    // Ctrl+S can arrive before React has rendered the last keystrokes, so
    // save the latest code and canvas rather than this render's.
    const { source, scene } = latest.current;
    if (!scene) {
      setNotice("Nothing to save yet: the diagram has not compiled.");
      return false;
    }
    const sidecar = diagramSidecarText(baseline, scene);
    const changed = source !== savedSource || !savedScene || !scenesEqual(savedScene, scene) || sidecar !== savedSidecarText;
    if (!changed && !overwrite && baseRevision !== null) {
      setNotice("No changes to save.");
      return true;
    }
    setSaving(true);
    setNotice(null);
    try {
      const current = async (file: string, known: string | null) => (overwrite ? (await readDiagramCompanion(client, file))?.revision ?? null : known);
      const nativeText = saveDrawingFile(scene, null).text;
      const changes: LocalChange[] = [
        { kind: "write", path, content: source, expectedRevision: await current(path, baseRevision) },
        { kind: "write", path: nativePath, content: nativeText, expectedRevision: await current(nativePath, nativeRevision) },
        ...(sidecar === null ? [] : [{ kind: "write" as const, path: sidecarPath, content: sidecar, expectedRevision: await current(sidecarPath, sidecarRevision) }]),
      ];
      const results = await client.save(changes);
      for (const result of results) {
        if (result.path === path) {
          setBaseRevision(result.revision);
          setSavedSource(source);
        } else if (result.path === nativePath) {
          setNativeRevision(result.revision);
          setSavedScene(scene);
          setSavedNativeBytes(nativeText);
        } else if (result.path === sidecarPath) {
          setSidecarRevision(result.revision);
          setSavedSidecarText(sidecar);
          setSavedSidecarBytes(sidecar);
        }
      }
      setConflict(null);
      setChangedElsewhere(null);
      setPersistenceFailure(null);
      // What was kept of the person's is what is saved now.
      setConflicts([]);
      recordFileSave(path)
      setNotice(`Saved ${path} and its generated files.`);
      return true;
    } catch (error) {
      if (error instanceof LocalConflictError) setConflict({ path: error.path, revision: error.currentRevision, content: error.currentContent });
      else { setPersistenceFailure({ message: message(error), retry: "save" }); setNotice(`Not saved: ${message(error)} Your edits are kept.`); }
      return false;
    } finally {
      setSaving(false);
    }
  }, [saving, pendingLabels.length, baseline, savedSource, savedScene, savedSidecarText, baseRevision, client, path, nativePath, nativeRevision, settle, sidecarPath, sidecarRevision]);

  useMobileSource(active, () => {
    const api = sourceApi.current;
    if (!booted || bootError || !api || !client.projectId || !localFileId) return null;
    const current = latest.current;
    return {
      text: current.source, revision: current.revision, dirty: current.source !== savedSource || sceneDirty || sidecarText !== savedSidecarText,
      projectId: client.projectId, recoveryKey: JSON.stringify([client.persistenceKey, localFileId]), path, identity: opened,
      editable: !frozen.current && !saving && !regenerating && !pendingLabels.length && !conflicted && !changedElsewhere && !conflict,
      place: () => api.place(),
      apply: edit => {
        api.applyExternalPatches([{ from: edit.from, to: edit.to, expected: current.source.slice(edit.from, edit.to), insert: edit.insert }], {
          before: { anchor: edit.before.start, head: edit.before.end }, after: { anchor: edit.after.start, head: edit.after.end },
        });
        return true;
      },
      history: direction => {
        const { anchor, head } = api.history(direction).selection;
        return { start: Math.min(anchor, head), end: Math.max(anchor, head) };
      },
      persist: () => client.persistDrafts([{ path, content: current.source, baseRevision }]),
      save: () => save(),
      complete: async at => (await import("../source/completions")).completeSource({ text: current.source, offset: at, language: "d2" }),
      advanced: () => setMode("source"),
    };
  });

  // A canvas generated at open follows from the saved code, so it is saved
  // straight away rather than shown as unsaved edits nobody made (a diagram an
  // agent wrote, for example). If that save fails, the diagram shows as unsaved.
  useEffect(() => {
    if (!generatedAtOpen.current || !booted || locked || saving || !scene) return;
    // With edits of the person's, or a file never saved, saving is theirs.
    const edited = source !== savedSource || baseRevision === null || pendingLabels.length > 0;
    const timer = window.setTimeout(() => {
      generatedAtOpen.current = false;
      if (edited) setSavingAtOpen(false);
      else void save().finally(() => setSavingAtOpen(false));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [booted, locked, saving, scene, source, savedSource, baseRevision, pendingLabels.length, save]);

  useEffect(() => {
    if (saving || !saveAgain.current) return;
    const timer = window.setTimeout(() => {
      saveAgain.current = false;
      if (dirty && !conflict && !persistenceFailure) void save();
    });
    return () => window.clearTimeout(timer);
  }, [saving, dirty, conflict, persistenceFailure, save]);

  // Ctrl or Cmd+S saves the active diagram (the code editor handles its own).
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
      if ((event.target as HTMLElement | null)?.closest(".monaco-editor")) return;
      event.preventDefault();
      void save();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, save]);

  const savedState = useRef({ baseRevision, dirty, saving });
  useLayoutEffect(() => { savedState.current = { baseRevision, dirty, saving }; }, [baseRevision, dirty, saving]);

  /** Show a saved version in place of what is here. */
  const showSaved = useCallback(async (saved: SavedVersion) => {
    setBooted(false);
    setConflict(null);
    setChangedElsewhere(null);
    setSource(saved.savedContent);
    setSavedSource(saved.savedContent);
    setBaseRevision(saved.revision);
    // Unsaved edits are replaced, so their drafts go too.
    await Promise.all([path, nativePath, sidecarPath].map((file) => client.discardLocalDraft(file).catch(() => {})));
    setOpened({ source: saved.savedContent, saved: saved.savedContent, revision: saved.revision });
  }, [client, path, nativePath, sidecarPath]);

  /** Start over from the saved files (after a change from elsewhere, or loading the saved version). */
  const reopen = useCallback(async (onlyIfChanged = false) => {
    const before = latest.current;
    const read = await client.read(path);
    if (read.revision === null || read.savedContent === null) return;
    if (onlyIfChanged) {
      // The file list may still show the revision preceding our own save.
      // Check the current bytes on disk before replacing this editor/undo history.
      const state = savedState.current;
      if (state.saving || read.revision === state.baseRevision) return;
      if (state.dirty || latest.current.revision !== before.revision || latest.current.scene !== before.scene) {
        setChangedElsewhere(read.revision);
        return;
      }
    }
    await showSaved({ ...read, revision: read.revision, savedContent: read.savedContent });
  }, [client, path, showSaved]);

  // A newer saved source (another tab, or sync): an untouched diagram reloads;
  // one with edits keeps them and offers the choice.
  const checking = useRef(false);
  useEffect(() => {
    if (!booted || savedRevision === undefined || savedRevision === null || savedRevision === baseRevision || saving) return;
    if ((dirty && changedElsewhere === savedRevision) || checking.current) return;
    checking.current = true;
    void (async () => {
      try {
        await reopen(true);
      } catch {
        // The next file-list refresh can check again.
      } finally {
        checking.current = false;
      }
    })();
  }, [booted, savedRevision, baseRevision, saving, dirty, changedElsewhere, reopen]);

  // `shown`: what the last render holds, as its `persistDraft` keeps it.
  const shown = useRef({ source, scene, dirty, persistDraft });
  useLayoutEffect(() => { shown.current = { source, scene, dirty, persistDraft }; }, [source, scene, dirty, persistDraft]);
  // A label renamed on the canvas reaches the code a moment later, and in
  // Split new code redraws the canvas: a choice waits for either.
  const settled = useRef({ settling: false, waiting: [] as Array<() => void> });
  useLayoutEffect(() => {
    settled.current.settling = !labelError && booted && !bootError && !frozen.current &&
      (pendingLabels.length > 0 || regenerating || (view === "split" && source !== generatedFrom.current));
    if (!settled.current.settling) for (const resolve of settled.current.waiting.splice(0)) resolve();
  });
  // Keep theirs and Keep both leave this device's version, unsaved edits
  // included, in the copy, so the editor then shows the version taken.
  const settleConflict = async (choice: ConflictChoice) => {
    checking.current = true;
    try {
      return await settleChoice<{ source: string; scene: DrawingScene | null }>({
        finishEdits: async () => {
          await finishCanvasText();
          // Let what that changed render, so `settled` knows of it.
          await new Promise((resolve) => setTimeout(resolve));
          if (!settled.current.settling) return;
          // The code has the edits already, so a canvas that cannot be redrawn is not waited for.
          await new Promise<void>((resolve) => {
            settled.current.waiting.push(resolve);
            setTimeout(resolve, REDRAW_WAIT_MS);
          });
        },
        hold: () => { choosing.current = true; },
        release: (replaced) => {
          choosing.current = false;
          if (!replaced && shown.current.dirty) void shown.current.persistDraft().catch((error: unknown) => setPersistenceFailure({ message: message(error), retry: "draft" }));
        },
        keep: async () => {
          const { source, scene, persistDraft } = shown.current;
          await persistDraft();
          return { source, scene };
        },
        holds: (held) => {
          const now = latest.current;
          return now.source === held.source && (now.scene === held.scene || Boolean(now.scene && held.scene && scenesEqual(held.scene, now.scene)));
        },
        show: (saved) => void showSaved(saved),
        keepEdits: (saved) => {
          if (saved) setChangedElsewhere(saved.revision);
          else {
            // The diagram is gone, so these edits are a new one's.
            setBaseRevision(null);
            setNativeRevision(null);
            setSidecarRevision(null);
            setSavedSource("");
            setSavedScene(null);
            setSavedNativeBytes(null);
            setSavedSidecarText(null);
            setSavedSidecarBytes(null);
          }
        },
        close: () => onDeletedElsewhere?.(),
      }, choice, client, path, async () => onResolveConflict?.(choice));
    } finally {
      checking.current = false;
    }
  };

  const baseName = path.split("/").pop()?.replace(/\.d2$/i, "") ?? "diagram";
  const exportSvg = useCallback(async () => {
    settle();
    if (!scene) return;
    try {
      downloadText(await exportDrawingSvg(scene), `${baseName}.svg`, "image/svg+xml");
      setNotice("Exported SVG.");
    } catch (error) {
      setNotice(`SVG export failed: ${message(error)}`);
    }
  }, [scene, baseName, settle]);
  const exportPng = useCallback(async () => {
    settle();
    if (!scene) return;
    try {
      downloadBlob(await exportDrawingPng(scene, { scale: 2 }), `${baseName}.png`);
      setNotice("Exported PNG.");
    } catch (error) {
      setNotice(`PNG export failed: ${message(error)}`);
    }
  }, [scene, baseName, settle]);

  const fullBleed = desktop && active && view !== "source" && booted && !bootError && scene !== null;
  const { focus } = useWorkbenchPresentation();
  const [stageRef, onStageScroll] = useCanvasStage(fullBleed);

  // Comments on the generated canvas's elements (they hang on its file, so a
  // node keeps its comments through Regenerate): pins, and Comment on the
  // selected element. The panel's Go to shows an element on the canvas.
  const canvasApi = useRef<DrawingCanvasApi | null>(null);
  // From Code, Go to shows the canvas first, then the element on it.
  const revealAfterShow = useRef<string | null>(null);
  const canvasComments = useCanvasComments({
    path,
    elements: scene?.elements ?? null,
    onReveal: (elementId, focus) => {
      if (view !== "source") {
        canvasApi.current?.revealElement(elementId, focus);
        return;
      }
      if (!focus) return;
      revealAfterShow.current = elementId;
      setMode("canvas");
    },
  });
  useEffect(() => {
    if (view === "source" || revealAfterShow.current === null) return;
    // After the canvas has placed its scene in the area it now shows in.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const elementId = revealAfterShow.current;
        revealAfterShow.current = null;
        if (elementId !== null) canvasApi.current?.revealElement(elementId);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [view]);

  if (!booted) {
    return (
      <div className="wb-native-view">
        {navigation && <PhoneHeader back={navigation} className="relative" />}
        <p role="status" aria-live="polite" className="mt-2 px-3 text-[13px] text-muted-foreground">
          Compiling diagram…
        </p>
      </div>
    );
  }

  if (bootError || !scene) {
    return (
      <div className="wb-native-view">
        {navigation && <PhoneHeader back={navigation} className="relative" />}
        <Banner tone="danger" className="mt-2">
          <p className="font-medium">This diagram could not be opened, and nothing was changed.</p>
          <p className="mt-1 font-mono text-xs">{bootError ?? "No scene."}</p>
        </Banner>
      </div>
    );
  }

  const duplicateKey = commandShortcut("D", isApplePlatform());
  const errors = diagnostics.filter((entry) => entry.severity === "error");
  // "flow.d2:3:8: …": the editor underlines the line and column a message begins with.
  const firstError = shownErrors?.[0]?.message ?? null;
  const notes = diagramNotes(diagnostics, !readOnly);
  // In Split the canvas is view-only while the code does not compile.
  const canvasViewOnly = Boolean(readOnly) || (view === "split" && errors.length > 0);

  return (
    <div className="wb-native-view" data-canvas-bleed={fullBleed || undefined} data-view={view}>
      <FileHeader
        path={path}
        active={active}
        navigation={navigation}
        view={viewHeader}
        fillsScreen={view !== "source"}
        status={readOnly ? "View only" : persistenceFailure ? "Not saved" : saving ? "Saving locally" : undefined}
        save={!readOnly && dirty && !savingAtOpen ? { disabled: saving, onSave: () => void save() } : null}
        actions={[
          ...(readOnly ? [] : [{ label: regenerating ? "Regenerating…" : "Regenerate", disabled: regenerating, onSelect: () => void regenerate() }]),
          ...(readOnly ? [] : [{ label: "Save", disabled: saving, onSelect: () => void save() }]),
          ...(onDuplicate ? [{ label: "Duplicate", shortcut: duplicateKey.label, keyShortcuts: duplicateKey.aria, onSelect: onDuplicate }] : []),
          ...(readOnly ? [] : [{ label: "Reset layout", onSelect: () => void resetLayout() }]),
          { label: "SVG", onSelect: () => void exportSvg() },
          { label: "PNG", onSelect: () => void exportPng() },
        ] satisfies MenuEntry[]}
      />

      {/* The saved state, the diagram's counts and the last notice, for
          screen readers: Save and the tab's unsaved dot show it on screen. */}
      <div aria-live="polite" className="sr-only">
        <span>{dirty ? "Unsaved changes. " : "Saved. "}</span>
        <span>
          {scene.elements.length} elements · {keptPlaces(kept)} conflicts.{" "}
        </span>
        {saving && <span>Saving…</span>}
        {notice && <span>{notice}</span>}
        {pendingLabels.length > 0 && <span role={labelError ? "alert" : "status"}>{labelError ?? "Updating the code with the canvas label…"}</span>}
      </div>

      {persistenceFailure && <Banner role="alert" tone="danger" className="mt-2 canvas-save-failure" action={<BannerAction onClick={() => {
        if (persistenceFailure.retry === "save") void save();
        else void persistDraft().then(() => setPersistenceFailure(null), error => setPersistenceFailure({ message: message(error), retry: "draft" }));
      }}>Retry local save</BannerAction>}>Your edits are still open. {persistenceFailure.message}</Banner>}

      {shownErrors && (
        <Banner tone="danger" className="mt-2">
          {shownErrors.map((entry, index) => (
            <p key={index} className="font-mono text-xs">
              [{entry.code}] {entry.message}
            </p>
          ))}
          {scene.elements.length > 0 && <p className="mt-1">The last valid canvas is kept, and saved files are untouched.</p>}
        </Banner>
      )}
      {notes.length > 0 && notes.join("\n") !== notesRead && (
        <Banner className="mt-2">
          {notes.map((note, index) => (
            <p key={note}>
              {note}
              {index === notes.length - 1 && <> <BannerAction onClick={() => setNotesRead(notes.join("\n"))}>Dismiss</BannerAction></>}
            </p>
          ))}
        </Banner>
      )}
      {/* Only somebody who can edit has changed anything, and can do something about it. */}
      {kept.length > 0 && (
        <Banner role="alert" className="mt-2">
          {conflictNotes(kept).map((note) => (
            <p key={note}>{note}</p>
          ))}
          <p className="mt-1">
            Reset layout takes the generated version instead. <BannerAction onClick={() => setConflicts([])}>Dismiss</BannerAction>
          </p>
        </Banner>
      )}

      {syncConflict && onResolveConflict && (
        <ConflictBanner
          name={path}
          path={path}
          conflict={syncConflict}
          client={client}
          compareAs={{ kind: "text", language: "d2" }}
          orCompare={{ path: nativePath, compareAs: { kind: "drawing" } }}
          noun="diagram"
          hasUnsavedEdits={() => dirty}
          onResolveConflict={settleConflict}
          onNotice={setNotice}
        />
      )}

      {(conflict || changedElsewhere) && (
        <Banner
          role="alert"
          className="mt-2"
          action={
            <span className="inline-flex flex-wrap gap-x-3">
              <BannerAction
                onClick={() => {
                  void (async () => {
                    if (!dirty || (await confirmAction("Load the saved version and discard your unsaved edits?", { confirmLabel: "Load it" }))) void reopen();
                  })();
                }}
              >
                Load the saved version
              </BannerAction>
              <BannerAction onClick={() => void save(true)}>Save mine over it</BannerAction>
            </span>
          }
        >
          {conflict ? conflict.path : path} changed after you started editing this diagram, so nothing was saved. Your edits are still here.
        </Banner>
      )}

      <div hidden={view === "canvas"} className="wb-native-stage wb-native-source">
        <SourceEditor
          initialText={opened.source}
          documentText={source}
          format="md"
          documentId={1}
          editorLanguage="d2"
          visible={active && view !== "canvas"}
          renderError={firstError?.startsWith(`${path}:`) ? firstError.slice(path.length + 1) : firstError}
          onChange={changeSource}
          onCursor={() => {}}
          onSave={() => (readOnly ? setNotice(readOnly) : void save())}
          apiRef={sourceApi}
          readOnly={readOnly}
        />
      </div>
      <div hidden={view === "source"} className="wb-native-stage" data-canvas-stage="" ref={stageRef}>
        <DrawingCanvas
          diagram
          immersive={focus}
          scene={scene}
          onChange={changeCanvas}
          theme={theme}
          present={present}
          onScrollChange={onStageScroll}
          compact={!desktop}
          active={active && view !== "source"}
          viewOnly={canvasViewOnly}
          comments={canvasComments}
          apiRef={canvasApi}
        />
      </div>
    </div>
  );
}
