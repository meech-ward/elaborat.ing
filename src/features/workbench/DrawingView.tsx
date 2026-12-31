import { useWorkbenchPresentation } from "./WorkbenchPresentation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
// Excalidraw's own layout. Without it the canvas sizes itself to its content,
// which grows without limit.
import "@excalidraw/excalidraw/index.css";
import "./canvasOverrides.css";
import { Banner, BannerAction, commandShortcut, confirmAction, isApplePlatform, type MenuEntry } from "@/features/design-system";
import {
  DrawingCanvas,
  exportDrawingPng,
  exportDrawingSvg,
  parseDrawingFile,
  saveDrawingFile,
  serializeDrawing,
  scenesEqual,
  summarizeDrawing,
  type DrawingCanvasApi,
  type DrawingScene,
  type ParsedDrawing,
} from "@/features/drawings/index.ts";
import { useCanvasComments } from "@/features/comments";
import { LocalConflictError } from "@/features/project-storage/fileStore";
import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import { SourceEditor, type SourceEditorApi } from "@/features/source";
import type { SourcePatch } from "@/features/document";
import { finishCanvasText, settleChoice } from "./conflictChoice";
import type { DocumentConflict } from "./conflictWords";
import { ConflictBanner } from "./ConflictBanner";
import { downloadBlob, downloadText } from "./download";
import { buildNativeDownload } from "./nativeDownload";
import { EDITING_PAUSE_MS, type OperationSession } from "./operationSession";
import { readProjectView, writeProjectView } from "./projectViews";
import { ARRIVAL_WAIT_MS, ARRIVING_REVISION, type TabFile } from "./tabs";
import { useCanvasPresentation, useCanvasTheme } from "./viewTheme";
import { FileHeader } from "./FileHeader";
import { recordFileSave } from "./nativeChrome";
import { isStaleCleanDraft } from "./draftPersistence";
import { useCanvasStage } from "./canvasStage";
import { canvasViewFrom, useCanvasViews, type CanvasView } from "./canvasViews";
import { useDesktopFrame } from "./tabline";
import { embedded } from "@/features/embed/mode";
import type { WorkspaceStore } from "./workspaceStore";
import { useSettledError, useTyping } from "@/lib/settledError";
import { LazyImagePicker } from "@/features/images/LazyImages";
import type { ImageChoice } from "@/features/images/ImagePicker";
import type { WorkspaceFileRef } from "./workspaceStore";
import { LOCAL_PROJECT_ID } from "@/features/project-storage/localProject";
import { MAX_FILE_BYTES, byteLength } from "@/features/project-storage/model";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What a drawing opened to follow an agent shows at first: no elements. */
const EMPTY_DRAWING = '{"type":"excalidraw","version":2,"elements":[]}';

function tryParse(content: string, path: string): { parsed: ParsedDrawing | null; error: string | null } {
  try {
    return { parsed: parseDrawingFile(content, path), error: null };
  } catch (error) {
    return { parsed: null, error: message(error) };
  }
}

/** One edit that turns `before` into `after`: the changed middle, with the shared start and end kept. */
function patchBetween(before: string, after: string): SourcePatch {
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < shortest - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  return { from: start, to: before.length - end, expected: before.slice(start, before.length - end), insert: after.slice(start, after.length - end) };
}

/** The offset of a line and column in `text`, each clamped to what the text has. */
function offsetAt(text: string, line: number, column: number): number {
  const lines = text.split("\n");
  const row = Math.min(Math.max(line, 1), lines.length);
  let offset = 0;
  for (let index = 0; index < row - 1; index += 1) offset += lines[index].length + 1;
  return offset + Math.min(Math.max(column, 1), lines[row - 1].length + 1) - 1;
}

/**
 * One open drawing (`.excalidraw`, or Obsidian's `.excalidraw.md`): the
 * Excalidraw canvas, its file as text, or on a desktop both (Split: the text
 * over the left half of the canvas, each following the other's edits while
 * the text parses; while it does not, the canvas is view-only and keeps the
 * last valid scene). Saving writes the file on this
 * device, checked against the saved copy the edits started from. An
 * untouched drawing is never rewritten, and a file that does not parse opens
 * as text with the error shown, so it can be fixed here.
 */
export function DrawingView({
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
  initial: TabFile;
  active: boolean;
  onState: (path: string, dirty: boolean, notice: string | null) => void;
  onOperationSession?: (path: string, session: OperationSession | null) => void;
  blocked?: boolean;
  navigation?: ReactNode;
  /** The saved copy's revision in the latest file list; a change made elsewhere shows up here. */
  savedRevision?: string | null;
  /** What this file met on the server, when its sync stopped for a choice. */
  syncConflict?: DocumentConflict | null;
  onResolveConflict?: (choice: ConflictChoice) => Promise<ConflictResolution | void>;
  /** The version a choice took is a deletion: close this file. */
  onDeletedElsewhere?: () => void;
  /** Copies the file, as it is on screen, next to itself and opens the copy. Absent when read-only. */
  onDuplicate?: () => void;
  /** Why the project cannot be changed, or null. The drawing is then shown in view mode, never edited or kept as a draft. */
  readOnly?: string | null;
}) {
  const path = initial.path;
  const conflicted = syncConflict !== null;
  const theme = useCanvasTheme();
  const desktop = useDesktopFrame();
  const present = useCanvasPresentation("drawing");
  // A drawing opened to follow an agent starts empty (TabFile.arriving), and
  // takes its saved version once its canvas shows that (below).
  const [opening] = useState<TabFile>(() =>
    initial.arriving ? { path, content: EMPTY_DRAWING, revision: ARRIVING_REVISION, savedContent: EMPTY_DRAWING } : initial,
  );
  const [opened] = useState(() => tryParse(opening.content, path));
  const [original, setOriginal] = useState<ParsedDrawing | null>(opened.parsed);
  const [scene, setScene] = useState<DrawingScene | null>(opened.parsed?.scene ?? null);
  const [baseRevision, setBaseRevision] = useState<string | null>(opening.revision);
  // The saved copy that "unsaved" compares against: it moves on every save and adopted change.
  const [savedText, setSavedText] = useState(opening.savedContent !== undefined ? opening.savedContent ?? "" : opening.revision ? opening.content : "");
  const [mode, setMode] = useState<CanvasView>(() => {
    const stored = canvasViewFrom(readProjectView(client.persistenceKey, path));
    return !opened.parsed && stored === "canvas" ? "source" : stored;
  });
  useEffect(() => {
    writeProjectView(client.persistenceKey, path, mode);
  }, [client.persistenceKey, path, mode]);
  const selectRef = useRef<(next: CanvasView) => void>(() => {});
  const { view, header: viewHeader } = useCanvasViews(mode, active, (next) => selectRef.current(next), "Drawing view");
  const [sourceDraft, setSourceDraft] = useState(opening.content);
  const [sourceError, setSourceError] = useState<string | null>(opened.error);
  // The person's own edits in the source: while they type, the error in
  // half-typed JSON waits until they pause, or until they act on the source
  // (a view switch, Save, an export) and it shows at once (lib/settledError.ts).
  const { typing, typed, settle } = useTyping();
  const shownError = useSettledError(sourceError, typing);
  const [notice, setNotice] = useState<string | null>(null);
  const [persistenceFailure, setPersistenceFailure] = useState<{ message: string; retry: "draft" | "save" } | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{ revision: string; content: string | null } | null>(null);
  const [changedElsewhere, setChangedElsewhere] = useState<{ revision: string; content: string } | null>(null);
  // The newer saved version this drawing last took while open (an agent's
  // save, say): the canvas draws in the elements new in it.
  const [arrived, setArrived] = useState<DrawingScene | null>(null);
  const frozen = useRef(false);
  const locked = blocked || Boolean(readOnly);
  useLayoutEffect(() => {
    frozen.current = locked;
  }, [locked]);

  const dirty = useMemo(() => {
    const canvasDirty = original && scene ? !scenesEqual(original.scene, scene) : false;
    return canvasDirty || sourceDraft !== savedText;
  }, [original, scene, sourceDraft, savedText]);

  /** The file's text as it stands: the canvas serialized, or the source being edited (Split keeps them the same). */
  const currentText = useCallback(() => {
    if (!dirty) return savedText;
    return view === "canvas" && scene && original ? saveDrawingFile(scene, original).text : sourceDraft;
  }, [dirty, savedText, view, scene, original, sourceDraft]);

  // Unsaved edits are kept on the device (a draft equal to the saved copy is
  // dropped). What is not an edit never is: an arriving drawing's empty
  // start, or an untouched saved copy while a newer one waits to be taken
  // (below; in a chat's panel, while the drawing is not on screen), which as
  // a draft would undo that newer copy.
  const persistDraft = useCallback(async () => {
    if (readOnly || baseRevision === ARRIVING_REVISION || isStaleCleanDraft(dirty, baseRevision, savedRevision)) return;
    await client.persistDrafts([{ path, content: currentText(), baseRevision }]);
  }, [client, path, currentText, baseRevision, readOnly, dirty, savedRevision]);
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
  useEffect(() => { editedAt.current = performance.now(); }, [scene, sourceDraft]);
  const operation = useRef({ dirty, saving, reconciled: false });
  useLayoutEffect(() => {
    operation.current = { dirty, saving, reconciled: baseRevision !== null && !conflict && !changedElsewhere && !conflicted };
  }, [dirty, saving, baseRevision, conflict, changedElsewhere, conflicted]);
  useLayoutEffect(() => {
    onOperationSession?.(path, {
      state: () => ({ ...operation.current, pending: false, choosing: choosing.current, editing: performance.now() - editedAt.current < EDITING_PAUSE_MS }),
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

  const summary = useMemo(() => (scene ? summarizeDrawing(scene) : null), [scene]);
  const sourceApi = useRef<SourceEditorApi | null>(null);
  const latest = useRef({ scene, sourceDraft, original });
  useEffect(() => {
    latest.current = { scene, sourceDraft, original };
  }, [scene, sourceDraft, original]);

  // Split: canvas edits rewrite the source a moment later, as one undo step
  // that keeps the cursor on its line. The text written is remembered so it
  // is not read back into the canvas.
  const cursor = useRef({ line: 1, column: 1 });
  const fromCanvas = useRef<string | null>(opened.parsed ? opening.content : null);
  const canvasTimer = useRef<number | null>(null);
  const writeCanvasToSource = useCallback((): string => {
    const { scene: current, original: base, sourceDraft: before } = latest.current;
    // Only a canvas edit still waiting to be written; otherwise the source
    // is current (and may be text being fixed, which is never overwritten).
    if (canvasTimer.current === null) return before;
    window.clearTimeout(canvasTimer.current);
    canvasTimer.current = null;
    if (!current || !base || frozen.current) return before;
    const saved = saveDrawingFile(current, base);
    const text = saved.noop ? base.originalSource : saved.text;
    if (text === before) return before;
    fromCanvas.current = text;
    latest.current = { ...latest.current, sourceDraft: text };
    sourceApi.current?.applyExternalPatches([patchBetween(before, text)], {
      after: { anchor: offsetAt(text, cursor.current.line, cursor.current.column), head: offsetAt(text, cursor.current.line, cursor.current.column) },
    });
    setSourceDraft(text);
    return text;
  }, []);
  useEffect(() => () => {
    if (canvasTimer.current !== null) window.clearTimeout(canvasTimer.current);
  }, []);
  // Split: source edits reach the canvas while the source parses.
  const readSource = useCallback((text: string) => {
    if (text === fromCanvas.current) {
      // Text the canvas wrote is the canvas already.
      setSourceError(null);
      return;
    }
    const { parsed, error } = tryParse(text, path);
    setSourceError(error);
    if (!parsed) return;
    setOriginal(parsed);
    setScene(parsed.scene);
  }, [path]);

  const adopt = useCallback((content: string, revision: string): DrawingScene | null => {
    const { parsed, error } = tryParse(content, path);
    setOriginal(parsed);
    if (parsed) setScene(parsed.scene);
    setSourceError(error);
    if (!parsed) setMode("source");
    latest.current = { ...latest.current, sourceDraft: content };
    setSourceDraft(content);
    setSavedText(content);
    setBaseRevision(revision);
    setConflict(null);
    setChangedElsewhere(null);
    return parsed?.scene ?? null;
  }, [path]);

  const selectView = useCallback((next: CanvasView) => {
    if (next === view) return;
    settle();
    if (view === "canvas") {
      // The source takes the canvas as it stands.
      if (original && scene) {
        const saved = saveDrawingFile(scene, original);
        const text = saved.noop ? original.originalSource : saved.text;
        fromCanvas.current = text;
        setSourceDraft(text);
      }
      setSourceError(null);
      setMode(next);
      return;
    }
    if (view === "split") {
      // Split keeps the canvas and a source that parses the same; one that
      // does not parse stays in place, with the canvas on its last valid scene.
      writeCanvasToSource();
      if (next === "canvas" && sourceError !== null) return;
      setMode(next);
      return;
    }
    if (next === "split") {
      // The canvas takes the source when it parses.
      readSource(sourceDraft);
    } else {
      const { parsed, error } = tryParse(sourceDraft, path);
      if (!parsed) {
        // The canvas keeps its last valid scene; the text is fixed in place.
        setSourceError(error);
        return;
      }
      setOriginal(parsed);
      setScene(parsed.scene);
      setSourceError(null);
    }
    setMode(next);
  }, [view, original, scene, sourceDraft, sourceError, path, settle, writeCanvasToSource, readSource]);
  useEffect(() => {
    selectRef.current = selectView;
  }, [selectView]);

  /** Save was pressed while a save was on its way: what that one left out goes after it. */
  const saveAgain = useRef(false);
  const save = useCallback(async (overwrite?: string) => {
    settle();
    if (saving) saveAgain.current = true;
    if (frozen.current || saving) return;
    const text = view === "split" ? writeCanvasToSource() : view === "source" ? sourceDraft : scene && original ? saveDrawingFile(scene, original).text : null;
    if (text === null) return;
    const { parsed, error } = tryParse(text, path);
    if (!parsed) {
      setSourceError(error);
      setNotice("Not saved: the file is not a valid drawing.");
      return;
    }
    if (text === savedText && baseRevision !== null && overwrite === undefined) {
      setNotice("No changes to save.");
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const saved = await client.write(path, { content: text, expectedRevision: overwrite ?? baseRevision });
      setOriginal(parsed);
      setSourceError(null);
      // Keep edits made while the save was in flight.
      if (latest.current.scene === scene && latest.current.sourceDraft === sourceDraft) {
        setScene(parsed.scene);
        setSourceDraft(text);
      }
      setSavedText(text);
      setBaseRevision(saved.revision);
      setConflict(null);
      setChangedElsewhere(null);
      setPersistenceFailure(null);
      recordFileSave(path)
      setNotice(`Saved ${path}.`);
    } catch (error) {
      if (error instanceof LocalConflictError) {
        setConflict({ revision: error.currentRevision, content: error.currentContent });
        setNotice(null);
      } else {
        setPersistenceFailure({ message: message(error), retry: "save" });
        setNotice(`Save failed: ${message(error)}`);
      }
    } finally {
      setSaving(false);
    }
  }, [view, sourceDraft, scene, original, path, savedText, baseRevision, client, saving, settle, writeCanvasToSource]);

  useEffect(() => {
    if (saving || !saveAgain.current) return;
    const timer = window.setTimeout(() => {
      saveAgain.current = false;
      if (dirty && !conflict && !persistenceFailure) void save();
    });
    return () => window.clearTimeout(timer);
  }, [saving, dirty, conflict, persistenceFailure, save]);

  // Ctrl or Cmd+S saves the active drawing (the source editor handles its own).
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

  // In a chat's panel a drawing takes a newer saved version (an agent's,
  // say) only while it is on screen and its canvas there has shown the scene
  // it holds, so the canvas sketches in the elements that version added: a
  // drawing behind another tab takes it when it comes forward, and one opened
  // to follow an agent (TabFile.arriving) once its canvas has shown it empty
  // (it loads on first use). Its text alone needs no wait, and a canvas not
  // shown ARRIVAL_WAIT_MS after the drawing came on screen is not waited for.
  const [canvasShown, setCanvasShown] = useState(false);
  const [waited, setWaited] = useState(false);
  const canvasReady = canvasShown || view === "source";
  useEffect(() => {
    if (!embedded || !active || canvasReady) return;
    const timer = window.setTimeout(() => setWaited(true), ARRIVAL_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [active, canvasReady]);
  const showCanvas = useCallback(() => setCanvasShown(true), []);
  const holdBack = embedded && (!active || (!canvasReady && !waited));

  // A newer saved copy (from another tab, or brought in by sync): an untouched
  // drawing takes it; one with edits keeps them and offers the choice.
  const checking = useRef(false);
  useEffect(() => {
    if (savedRevision === undefined || savedRevision === null || savedRevision === baseRevision || saving || holdBack) return;
    if (changedElsewhere?.revision === savedRevision || checking.current) return;
    checking.current = true;
    void client
      .read(path)
      .then((read) => {
        if (read.revision === null || read.savedContent === null || read.revision === baseRevision) return;
        if (dirty) setChangedElsewhere({ revision: read.revision, content: read.savedContent });
        else setArrived(adopt(read.savedContent, read.revision));
      })
      .catch(() => {
        // The next list refresh tries again.
      })
      .finally(() => {
        checking.current = false;
      });
  }, [savedRevision, baseRevision, saving, changedElsewhere, client, path, dirty, adopt, holdBack]);

  // `shown`: what the last render holds, as its `persistDraft` keeps it.
  const shown = useRef({ scene, sourceDraft, dirty, persistDraft });
  useLayoutEffect(() => {
    shown.current = { scene, sourceDraft, dirty, persistDraft };
  }, [scene, sourceDraft, dirty, persistDraft]);
  // Keep theirs and Keep both leave this device's version, unsaved edits
  // included, in the copy, so the editor then shows the version taken.
  const settleConflict = async (choice: ConflictChoice) => {
    checking.current = true;
    try {
      return await settleChoice<{ scene: DrawingScene | null; sourceDraft: string }>({
        finishEdits: async () => {
          await finishCanvasText();
          writeCanvasToSource();
          // Let what these changed render.
          await new Promise((resolve) => setTimeout(resolve));
        },
        hold: () => { choosing.current = true; },
        release: (replaced) => {
          choosing.current = false;
          if (!replaced && shown.current.dirty) void shown.current.persistDraft().catch((error: unknown) => setPersistenceFailure({ message: message(error), retry: "draft" }));
        },
        keep: async () => {
          const { scene, sourceDraft, persistDraft } = shown.current;
          await persistDraft();
          return { scene, sourceDraft };
        },
        holds: (held) => {
          const now = latest.current;
          return now.sourceDraft === held.sourceDraft && (now.scene === held.scene || Boolean(now.scene && held.scene && scenesEqual(held.scene, now.scene)));
        },
        show: (saved) => adopt(saved.savedContent, saved.revision),
        keepEdits: (saved) => {
          if (saved) setChangedElsewhere({ revision: saved.revision, content: saved.savedContent });
          else {
            // The file is gone, so these edits are a new one's.
            setSavedText("");
            setBaseRevision(null);
          }
        },
        close: () => onDeletedElsewhere?.(),
      }, choice, client, path, async () => onResolveConflict?.(choice));
    } finally {
      checking.current = false;
    }
  };

  const baseName = path.split("/").pop()?.replace(/\.md$/, "") ?? "drawing";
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
  const exportNative = useCallback(() => {
    settle();
    const result = buildNativeDownload({ view: view === "canvas" ? "canvas" : "source", scene, sourceDraft, path });
    if (!result.ok) {
      setNotice(`Excalidraw export failed: ${result.error}`);
      return;
    }
    downloadText(result.text, result.filename, "application/json");
    setNotice(`Exported ${result.filename}.`);
  }, [view, scene, sourceDraft, path, settle]);

  // Comments on the drawing's elements: pins on the canvas, and Comment on
  // the selected element. The panel's Go to shows an element on the canvas.
  const canvasApi = useRef<DrawingCanvasApi | null>(null);
  const [imagePicker, setImagePicker] = useState(false);
  const [projectImages, setProjectImages] = useState<WorkspaceFileRef[]>([]);
  const imageTarget = useRef<DrawingScene | null>(null);
  const imageImport = useRef<AbortController | null>(null);
  const [preparingImages, setPreparingImages] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  useEffect(() => () => imageImport.current?.abort(), [active, view, locked]);
  const chooseImage = () => {
    if (frozen.current || !active || view === "source" || !scene || !client.projectId) return;
    imageTarget.current = latest.current.scene;
    void client.listEntries().then((entries) => {
      if (frozen.current) return;
      setProjectImages(entries.files.filter((file) => file.kind === "image"));
      setImagePicker(true);
    }).catch((error: unknown) => setNotice(message(error)));
  };
  const prepareAndInsertImages = async (sources: Array<() => Promise<{ bytes: Blob; alt: string }>>, target: DrawingScene | null, at?: { x: number; y: number }) => {
    if (frozen.current || !active || view === "source" || !target || latest.current.scene !== target) throw new Error("The drawing changed while the images were chosen. Choose them again.");
    if (imageImport.current) throw new Error("Wait for the current images to finish preparing.");
    const controller = new AbortController();
    imageImport.current = controller;
    setPreparingImages(true);
    try {
      const { optimizeDrawingImage } = await import("@/features/images/drawingImage");
      const { MAX_IMAGE_INTENT_FILES, MAX_IMAGE_INTENT_BYTES } = await import("@/features/images/transport");
      if (!sources.length || sources.length > MAX_IMAGE_INTENT_FILES) throw new Error("Choose up to eight images at a time.");
      // Include base64 expansion and reserve native element/file metadata and
      // room for later edits. The exact saved format is checked before mutation.
      const original = latest.current.original;
      if (!original) throw new Error("Wait for the drawing to finish loading.");
      const currentBytes = Math.max(byteLength(serializeDrawing(target)), byteLength(saveDrawingFile(target, original).text));
      const maxBytes = Math.min(256 * 1024, Math.floor((MAX_FILE_BYTES - currentBytes - 16 * 1024 - sources.length * 4096) * 3 / 4 / sources.length));
      if (maxBytes < 1024) throw new Error("This drawing has no room for more images. Add them to another drawing or a note.");
      const images: Parameters<DrawingCanvasApi['insertImages']>[0] = [];
      let totalBytes = 0;
      // Decode one at a time to bound memory, retaining the user's file order.
      for (const source of sources) {
        controller.signal.throwIfAborted();
        const { bytes, alt } = await source();
        totalBytes += bytes.size;
        if (totalBytes > MAX_IMAGE_INTENT_BYTES) throw new Error("Choose up to 20 MiB of images at a time.");
        images.push({ ...await optimizeDrawingImage(bytes, maxBytes, controller.signal), alt });
      }
      controller.signal.throwIfAborted();
      if (frozen.current || latest.current.scene !== target) throw new Error("The drawing changed while the images were prepared. Choose them again.");
      const applied = canvasApi.current?.insertImages(images, (next) => {
        const base = latest.current.original;
        if (!base || byteLength(saveDrawingFile(next, base).text) > MAX_FILE_BYTES) throw new Error("This drawing has no room for more images. Add them to another drawing or a note.");
      }, at);
      if (!applied) throw new Error("Wait for the drawing canvas, then choose the images again.");
    } finally {
      if (imageImport.current === controller) imageImport.current = null;
      setPreparingImages(false);
    }
  };
  const insertImages = async (choices: ImageChoice[]) => prepareAndInsertImages(choices.map((choice) => async () => {
    const bytes = choice.prepared?.bytes ?? (choice.existing && client.readImage ? await client.readImage(choice.existing.path, false, undefined, choice.existing.assetId) : null);
    if (!bytes) throw new Error("Choose an image from this project, or upload one.");
    return { bytes, alt: choice.alt };
  }), imageTarget.current);
  const uploadImages = (files: File[], at?: { x: number; y: number }) => {
    setImageError(null);
    void prepareAndInsertImages(files.map((bytes) => async () => ({ bytes, alt: '' })), latest.current.scene, at)
      .catch((error: unknown) => { if (!(error instanceof DOMException && error.name === "AbortError")) setImageError(message(error)); });
  };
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
      selectRef.current("canvas");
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

  const duplicateKey = commandShortcut("D", isApplePlatform());
  const fullBleed = desktop && active && view !== "source" && scene !== null;
  const { focus } = useWorkbenchPresentation();
  const [stageRef, onStageScroll] = useCanvasStage(fullBleed);
  // In Split the canvas is view-only while the source does not parse.
  const canvasViewOnly = Boolean(readOnly) || (view === "split" && sourceError !== null);

  return (
    <div className="wb-native-view" data-canvas-bleed={fullBleed || undefined} data-view={view}>
      <FileHeader
        path={path}
        active={active}
        navigation={navigation}
        view={viewHeader}
        fillsScreen={view !== "source"}
        status={readOnly ? "View only" : persistenceFailure ? "Not saved" : saving ? "Saving locally" : undefined}
        save={!readOnly && dirty ? { disabled: saving, onSave: () => void save() } : null}
        actions={[
          ...(readOnly ? [] : [{ label: "Save", disabled: saving, onSelect: () => void save() }]),
          ...(!readOnly && client.projectId ? [{ label: "Insert image", disabled: locked || view === "source" || !scene, onSelect: chooseImage }] : []),
          ...(onDuplicate ? [{ label: "Duplicate", shortcut: duplicateKey.label, keyShortcuts: duplicateKey.aria, onSelect: onDuplicate }] : []),
          { label: "SVG", disabled: !scene, onSelect: () => void exportSvg() },
          { label: "PNG", disabled: !scene, onSelect: () => void exportPng() },
          { label: "Excalidraw", onSelect: exportNative },
        ] satisfies MenuEntry[]}
      />
      {persistenceFailure && <Banner role="alert" tone="danger" className="canvas-save-failure" action={<BannerAction onClick={() => {
        if (persistenceFailure.retry === "save") void save();
        else void persistDraft().then(() => setPersistenceFailure(null), error => setPersistenceFailure({ message: message(error), retry: "draft" }));
      }}>Retry local save</BannerAction>}>Your edits are still open. {persistenceFailure.message}</Banner>}

      {imagePicker && client.projectId && <LazyImagePicker
        open={imagePicker} onOpenChange={setImagePicker} projectId={client.projectId} target="drawing"
        images={projectImages} readImage={client.readImage} onChooseMany={insertImages}
        importFromURL={client.projectId === LOCAL_PROJECT_ID ? undefined : async (url,signal) => {
          const { importProjectImageURL } = await import("@/features/images/importURL");
          return importProjectImageURL(client.projectId!, url,signal);
        }}
      />}
      {preparingImages && <p role="status" className="px-3 text-sm text-muted-foreground">Preparing images…</p>}
      {imageError && <Banner tone="danger" role="alert" className="mt-2" action={<BannerAction onClick={() => setImageError(null)}>Dismiss</BannerAction>}>{imageError}</Banner>}

      {/* The saved state, the drawing's counts and the last notice, for
          screen readers: Save and the tab's unsaved dot show it on screen. */}
      <div aria-live="polite" className="sr-only">
        <span>{dirty ? "Unsaved changes" : "Saved"}</span>
        {summary && (
          <span>
            {summary.activeCount} elements · {summary.texts.length} text · {summary.looseArrows.length} loose arrows
          </span>
        )}
        {saving && <span>Saving…</span>}
        {notice && <span>{notice}</span>}
      </div>

      {persistenceFailure && <Banner role="alert" tone="danger" className="mt-2" action={<BannerAction onClick={() => {
        if (persistenceFailure.retry === "save") void save();
        else void persistDraft().then(() => setPersistenceFailure(null), error => setPersistenceFailure({ message: message(error), retry: "draft" }));
      }}>Retry local save</BannerAction>}>Your edits are still open. {persistenceFailure.message}</Banner>}

      {shownError && (
        <Banner tone="danger" className="mt-2">
          {original
            ? `This is not a valid drawing: ${shownError} The canvas keeps the last valid scene.`
            : `This file is not a valid drawing, so it opened as text: ${shownError} Nothing was changed.`}
        </Banner>
      )}

      {syncConflict && onResolveConflict && (
        <ConflictBanner
          name={path}
          path={path}
          conflict={syncConflict}
          client={client}
          compareAs={{ kind: "drawing" }}
          noun="drawing"
          hasUnsavedEdits={() => dirty}
          onResolveConflict={settleConflict}
          onNotice={setNotice}
        />
      )}

      {conflict && (
        <Banner
          role="alert"
          className="mt-2"
          action={
            <span className="inline-flex flex-wrap gap-x-3">
              {conflict.content !== null && (
                <BannerAction onClick={() => adopt(conflict.content!, conflict.revision)}>Load the saved version</BannerAction>
              )}
              <BannerAction onClick={() => void save(conflict.revision)}>Save mine over it</BannerAction>
            </span>
          }
        >
          {path} changed after you started editing it, so nothing was saved. Your edits are still here.
        </Banner>
      )}

      {changedElsewhere && (
        <Banner
          role="alert"
          className="mt-2"
          action={
            <span className="inline-flex flex-wrap gap-x-3">
              <BannerAction
                onClick={() => {
                  const { content, revision } = changedElsewhere;
                  void confirmAction("Load the saved version and discard your unsaved edits?", { confirmLabel: "Load it" }).then((confirmed) => {
                    if (confirmed) adopt(content, revision);
                  });
                }}
              >
                Load the saved version
              </BannerAction>
              <BannerAction onClick={() => void save(changedElsewhere.revision)}>Save mine over it</BannerAction>
            </span>
          }
        >
          {path} was saved somewhere else while you were editing it. Your edits are still here.
        </Banner>
      )}

      {scene && (
        <div hidden={view === "source"} className="wb-native-stage" data-canvas-stage="" ref={stageRef}>
          <DrawingCanvas
          immersive={focus}
            scene={scene}
            onChange={(next) => {
              if (frozen.current || canvasViewOnly) return;
              latest.current = { ...latest.current, scene: next };
              setScene(next);
              if (view !== "split") return;
              if (canvasTimer.current !== null) window.clearTimeout(canvasTimer.current);
              canvasTimer.current = window.setTimeout(writeCanvasToSource, 150);
            }}
            theme={theme}
            present={present}
            drawIn={arrived}
            onShown={embedded ? showCanvas : undefined}
            onScrollChange={onStageScroll}
            compact={!desktop}
            active={active && view !== "source"}
            viewOnly={canvasViewOnly}
            comments={canvasComments}
            apiRef={canvasApi}
            onImageFiles={uploadImages}
          />
        </div>
      )}
      <div hidden={view === "canvas"} className="wb-native-stage wb-native-source">
        <SourceEditor
          initialText={opening.content}
          documentText={sourceDraft}
          format="md"
          documentId={1}
          editorLanguage="json"
          visible={active && view !== "canvas"}
          renderError={shownError}
          onChange={(text) => {
            if (frozen.current) return;
            // Text the canvas wrote, or that arrived, is the source already.
            if (text !== latest.current.sourceDraft && text !== fromCanvas.current) typed();
            latest.current = { ...latest.current, sourceDraft: text };
            setSourceDraft(text);
            if (view === "split") readSource(text);
          }}
          onCursor={(line, column) => {
            cursor.current = { line, column };
          }}
          onSave={() => (readOnly ? setNotice(readOnly) : void save())}
          apiRef={sourceApi}
          readOnly={readOnly}
        />
      </div>
    </div>
  );
}
