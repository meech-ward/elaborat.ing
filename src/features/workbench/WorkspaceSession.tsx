import {LazyComponentTargetNotice} from '../component-links/LazyComponentTargetNotice';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type ComponentProps } from "react";
import type { OperationSession } from "./operationSession";
import type { DocumentEmbedSessions, EmbeddedDocumentView } from "./documentEmbeds";
import { Banner, BannerAction, EDITOR_VIEWS, SplitPanes, commandShortcut, confirmAction, isApplePlatform, type EditorView, type MenuEntry } from "@/features/design-system";
import { FileHeader } from "./FileHeader";
import { isStaleCleanDraft } from "./draftPersistence";
import { useMobileSource } from "./useMobileSource";
import { useCompactWorkbench } from "./compactWorkbench";
import { embedded, openInNewTab } from "@/features/embed/mode";
import { ARRIVAL_WAIT_MS, ARRIVING_REVISION, type TabFile } from "./tabs";
import { SourceEditor, preloadSourceEditor, type SourceEditorApi } from "@/features/source";
import type { ImageChoice } from "../images/ImagePicker";
import { LazyImagePicker } from "../images/LazyImages";
import type { ImagePreview } from "../images/transport";
import type { RenderedEditorApi } from "@/features/rendered";
import type { SourcePatch } from "@/features/document";
import { isDocumentPath } from "../document/documentPaths";
import type { WriteIn } from "@/features/document/writeIn";
import { LazyRenderedEditor, preloadRenderedEditor } from "./LazyRenderedEditor";
import type { NotePlace, RenderedPatchOptions } from "../source/renderedHistory";
import { LocalConflictError } from "@/features/project-storage/fileStore";
import type { ConflictChoice } from "@/features/project-storage/sync";
import { ConflictBanner } from "./ConflictBanner";
import type { WorkspaceStore } from "./workspaceStore";
import { createDocumentStore, type StoreState } from "@/lib/documentStore";
import { formatForFilename, saveSourceText } from "@/lib/fileAdapter";
import { diagnoseSource } from "@/lib/sourceDiagnostics";
import { parseSourceRefs } from "./refs";
import { prepareVisibleAssets } from "./progressiveAssets";
import { diagramSvgForWorkspace, drawingSvgForContent } from "./resources";
import { useCanvasPresentation } from "./viewTheme";
import { readProjectView, writeProjectView } from "./projectViews";
import { viewShortcutDigit } from "./viewShortcuts";
import { useComponentEnvironment } from '../document/useComponentEnvironment';
import { useNoteComments, type NoteCommentRequest } from "@/features/comments";
import { savedComponentSource } from '../document/componentSource';
import { CustomCodeNotice, useCustomCodeGate, useCustomCodePolicy } from "@/features/custom-code";
import {
  applyReload,
  clearSave,
  editorLanguageForPath,
  kindForPath,
  markConflict,
  markSaved,
  markSaving,
  newUntitledNote,
  openWorkspaceFile,
  resolveSaveCompletion,
  saveTarget,
  type OpenFile,
} from "./session";
import { linkedFile, resolveNoteLink } from "./noteLinks";
import { useSettledError, useTyping } from "@/lib/settledError";
import { LazyNotionExportDialog } from "@/features/exports/LazyNotionExportDialog";
import type { DocumentExportFormat } from "@/features/exports/NotionExportDialog";

type Mode = EditorView;

/** Each view's code loads when it first shows; the pointer on the view switch starts both. */
function preloadViews() {
  preloadSourceEditor();
  preloadRenderedEditor();
}

/**
 * How long a rendered edit waits before it shows as finishing (the status a
 * screen reader hears, the menus that wait for it): an ordinary keystroke's
 * edit finishes well within it, and so shows nothing.
 */
const PENDING_SHOWN_MS = 300;
const NO_IMAGES: Record<string, ImagePreview> = {};
const noSubscription = () => () => {};
const noCursor = () => {};

/**
 * Whether text can reference an image: every image reference needs "![" or
 * an img tag. Typing into a note with neither parses nothing for images.
 */
const mayReferenceImages = (text: string) => /!\[|img/i.test(text);

/** The same images under the same keys: nothing for the note frame to load again. */
function sameImages(a: Record<string, ImagePreview>, b: Record<string, ImagePreview>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * One open file: its document, undo history and the revision its edits are
 * based on. Drawings open in `DrawingView` and D2 diagrams in `DiagramView`
 * instead; other files open here as text.
 */
export function WorkspaceSession({
  client,
  localFileId,
  initial,
  componentHash,
  active,
  workspacePaths,
  onOpen,
  refreshList,
  onState,
  onOperationSession,
  blocked = false,
  navigation,
  savedRevision,
  server = null,
  conflicted = false,
  onResolveConflict,
  onDuplicate,
  readOnly = null,
  onActivity,
  documentEmbeds,
  embeddedViews = [],
  replacementEpoch = 0,
}: {
  client: WorkspaceStore;
  localFileId?: string;
  initial: TabFile;
  componentHash?: string;
  active: boolean;
  workspacePaths: readonly string[];
  onOpen: (path: string) => void;
  refreshList: () => Promise<void>;
  onState: (path: string, dirty: boolean, notice: string | null) => void;
  onOperationSession?: (path: string, session: OperationSession | null) => void;
  blocked?: boolean;
  navigation?: ReactNode;
  /** The saved copy's revision in the latest file list; a change made elsewhere shows up here. */
  savedRevision?: string | null;
  /** The server's id and version for the file (comments hang off the id), or null before it is on the server. */
  server?: { id: string; version: number } | null;
  /** Sync found this file changed in two places. */
  conflicted?: boolean;
  onResolveConflict?: (choice: ConflictChoice) => Promise<void>;
  /** Copies the file, as it is on screen, next to itself and opens the copy. Absent when read-only. */
  onDuplicate?: () => void;
  /** Why the project cannot be changed (a viewer, or an archived project), or null. The file is then shown, never edited or kept as a draft. */
  readOnly?: string | null;
  /** The person used the rendered note's frame (a key, a press, the wheel), which the page cannot see itself. */
  onActivity?: () => void;
  documentEmbeds?: DocumentEmbedSessions;
  embeddedViews?: readonly EmbeddedDocumentView[];
  /** Intentional source replacement, independent of which views are open. */
  replacementEpoch?: number;
}) {
  // A note opened to follow an agent starts empty (TabFile.arriving), and
  // takes its saved version once its views show that (below).
  const [opening, setOpening] = useState<TabFile>(() =>
    initial.arriving ? { path: initial.path, content: "", revision: ARRIVING_REVISION, savedContent: "" } : initial,
  );
  const [store] = useState(() => {
    const store = createDocumentStore(
      opening.savedContent !== undefined ? opening.savedContent ?? "" : opening.revision ? opening.content : "",
      formatForFilename(initial.path),
    );
    if ((!opening.revision && opening.content) || opening.savedContent !== undefined) store.setText(opening.content);
    return store;
  });
  const [snapshot, setSnapshot] = useState<StoreState>(() => store.snapshot());
  // The document as the rendered view's last typing left it: that view shows
  // it already, without a new component environment.
  const [renderedEdit, setRenderedEdit] = useState<StoreState | null>(null);
  const [openFile, setOpenFile] = useState<OpenFile>(() =>
    opening.revision
      ? openWorkspaceFile(initial.path, opening.revision)
      : { ...newUntitledNote(initial.path), kind: kindForPath(initial.path) },
  );
  // Split is desktop only: at compact widths a stored Split shows Rendered.
  const compact = useCompactWorkbench();
  const [mode, setMode] = useState<Mode>(() => {
    const stored = readProjectView(client.persistenceKey, initial.path);
    if (stored === "rendered" || stored === "split" || stored === "source") return stored;
    // A note not opened before reads rendered on a phone, and opens its source on a desktop.
    return compact && kindForPath(initial.path) === "note" ? "rendered" : "source";
  });
  useEffect(() => {
    if (componentHash) setMode('rendered');
  }, [componentHash]);
  const view: Mode = mode === "split" && compact ? "rendered" : mode;
  const [renderedEver, setRenderedEver] = useState(active && view !== "source");
  // A pooled note has source/history state but no standalone preview until
  // its own tab is actually shown. In particular, a phone's Rendered default
  // must not invisibly expand a second tree of nested references.
  if (active && view !== "source" && !renderedEver) setRenderedEver(true);
  useEffect(() => { writeProjectView(client.persistenceKey, initial.path, mode); }, [client.persistenceKey, initial.path, mode]);
  // Each error with the text it was found in, as the checks run after the text changes.
  const [renderError, setRenderError] = useState<{ text: string; message: string } | null>(null);
  const [sourceError, setSourceError] = useState<{ text: string; message: string } | null>(null);
  // The person's own edits in the source: while they type, an error in the
  // half-typed text waits until they pause, or until they act on the text (a
  // view switch, Save, Export, Format) and it shows at once (lib/settledError.ts).
  const { typing, typed, settle } = useTyping();
  const shownRenderError = useSettledError(renderError?.message ?? null, typing, renderError?.text === snapshot.text);
  const shownSourceError = useSettledError(sourceError?.message ?? null, typing, sourceError?.text === snapshot.text);
  const [patchError, setPatchError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [documentExportFormat, setDocumentExportFormat] = useState<DocumentExportFormat | null>(null);
  const previewActive = (active && view !== "source") || embeddedViews.some(embed => embed.active !== false) || documentExportFormat !== null;
  const [componentGeneration, setComponentGeneration] = useState(0);
  const loadComponentSource = useCallback(async (path: string) => {
    const file = await client.read(path);
    return savedComponentSource({ ...file, revision: file.revision ?? "" });
  }, [client]);
  // A module saved in another tab, or brought in by sync, rebuilds the components.
  // Unsaved edits (a draft's text, or a draft that starts or ends) never change a saved module.
  const subscribeToStore = useCallback((listener: () => void) => client.subscribe((change) => { if (change === "files") listener(); }), [client]);
  // Typing in the rendered view compiles the note's components once it
  // pauses. An embedded copy of the note would wait for them to show the edit.
  const shownByRendered = renderedEdit === snapshot && !embeddedViews.some(embed => embed.active !== false);
  const componentState = useComponentEnvironment(snapshot.text, snapshot.format === 'mdx' && (active || previewActive), loadComponentSource, componentGeneration, subscribeToStore, snapshot.docId, shownByRendered);
  // In a project shared with the person, custom components run only once they choose to.
  const customCode = useCustomCodePolicy();
  const componentGate = useCustomCodeGate(customCode, openFile.path ?? initial.path, componentState, snapshot.dirty, snapshot.docId);
  const shownComponents = componentGate.kind === "open" ? componentGate.components : null;
  const [imageRequest, setImageRequest] = useState<{ files?: readonly File[]; initialAlt?: string; commit: (images: readonly { path: string; alt: string }[]) => Promise<boolean> } | null>(null);
  const requestedImageFiles = useMemo(() => imageRequest?.files ? [...imageRequest.files] : undefined, [imageRequest]);
  const [imageEntries, setImageEntries] = useState<Awaited<ReturnType<WorkspaceStore["listEntries"]>>["files"]>([]);
  const [imageResources, setImageResources] = useState<Record<string, ImagePreview>>(NO_IMAGES);
  const [imageDimensions,setImageDimensions] = useState<Record<string,{width:number;height:number}>>({});
  const shownImageDimensions = useRef(imageDimensions);
  // Assets are immutable. Reuse their pixels while typing instead of decoding
  // and base64-encoding every full-size image for each source revision.
  const documentImageCache = useRef(new Map<string, ImagePreview>());
  const imageAssetIds = useRef(new Map<string, string>());
  const imageOwner = useRef({client, identity: snapshot.docId});
  // The images last shown, and the references and store change they were
  // read for: typing that keeps the note's references reads nothing again,
  // and the same pixels are not handed to the note again.
  const shownImages = useRef(NO_IMAGES);
  const imagesRead = useRef<{ client: WorkspaceStore; key: string; generation: number } | null>(null);
  const [imageGeneration, setImageGeneration] = useState(0);
  // Unsaved edits change no image: not a draft's text, nor a draft that starts or ends.
  useEffect(() => client.subscribe((change) => { if (change === "files") setImageGeneration(value => value + 1); }), [client]);
  useEffect(() => {
    if (!imageRequest) return;
    let live = true;
    void client.listEntries().then(entries => { if (live) setImageEntries(entries.files.filter(file => file.kind === "image")); });
    return () => { live = false; };
  }, [client, imageRequest, imageGeneration]);
  const imageModuleSources = JSON.stringify(shownComponents?.environment?.code.filter(module => module.path !== null) ?? []);
  useEffect(() => {
    if (!previewActive || !client.readImage || kindForPath(initial.path) !== "note") return;
    let live = true;
    const controller = new AbortController();
    const show = (pixels: Record<string, ImagePreview>) => {
      if (sameImages(shownImages.current, pixels)) return;
      shownImages.current = pixels;
      setImageResources(pixels);
    };
    void (async () => {
      const [{ parseImageReferences }, { documentImage }] = await Promise.all([import("../images/references"), import("../images/documentImage")]);
      const own = mayReferenceImages(snapshot.text) ? snapshot.text : "";
      const refs = await parseImageReferences(own, snapshot.format, initial.path, JSON.parse(imageModuleSources));
      const key = JSON.stringify(refs.map((ref) => [ref.key, ref.path]));
      const read = imagesRead.current;
      if (!live || (read?.client === client && read.key === key && read.generation === imageGeneration)) return;
      const sameOwner = imageOwner.current.client === client && imageOwner.current.identity === snapshot.docId;
      if (!sameOwner) {
        documentImageCache.current.clear();
        imageAssetIds.current.clear();
        imageOwner.current = {client, identity:snapshot.docId};
      }
      const pixels: Record<string, ImagePreview> = sameOwner
        ? Object.fromEntries(refs.flatMap(ref => shownImages.current[ref.key] ? [[ref.key, shownImages.current[ref.key]]] : [])) : {};
      const dimensions: typeof imageDimensions = sameOwner ? Object.fromEntries(refs.flatMap(ref => shownImageDimensions.current[ref.key] ? [[ref.key,shownImageDimensions.current[ref.key]]] : [])) : {};
      const showDimensions = () => {
        const previous = shownImageDimensions.current;
        const keys = Object.keys(dimensions);
        if (keys.length === Object.keys(previous).length && keys.every(key => dimensions[key].width === previous[key]?.width && dimensions[key].height === previous[key]?.height)) return;
        shownImageDimensions.current = {...dimensions};
        setImageDimensions(shownImageDimensions.current);
      };
      showDimensions();
      const assetIds = new Map([...imageAssetIds.current].filter(([key]) => refs.some(ref => ref.key === key)));
      const rememberAssetIds = () => {
        if (live && imageOwner.current.client === client && imageOwner.current.identity === snapshot.docId) {
          imageAssetIds.current = new Map(assetIds);
        }
      };
      // A ready sibling remains validated even while another decode waits.
      // A later files event can then reuse it without briefly clearing pixels.
      rememberAssetIds();
      const loaded = new Map<string, Promise<ImagePreview>>();
      let total = Object.values(pixels).reduce((sum, image) => sum + image.dataURL.length, 0);
      const remove = (key: string) => {
        if (pixels[key]) total -= pixels[key].dataURL.length;
        delete pixels[key];
        assetIds.delete(key);
        rememberAssetIds();
        show({ ...pixels });
      };
      show({ ...pixels });
      await prepareVisibleAssets(refs, controller.signal, async ref => {
        try {
          const file = await client.read(ref.path);
          if (!live) return;
          if (file.kind !== "image" || !file.asset) {delete dimensions[ref.key];showDimensions();remove(ref.key);return;}
          dimensions[ref.key] = {width:file.asset.width,height:file.asset.height};
          showDimensions();
          // An immutable identity change removes the old pixels before waiting
          // for its replacement; other validated, ready images stay in place.
          if (assetIds.get(ref.key) !== file.asset.id) remove(ref.key);
          if (pixels[ref.key]) return;
          let pending = loaded.get(file.asset.id);
          if (!pending) {
            const cached = documentImageCache.current.get(file.asset.id);
            pending = cached ? Promise.resolve(cached) : (async () => {
              try { return await documentImage(await client.readImage!(ref.path), controller.signal); }
              catch {
                controller.signal.throwIfAborted();
                return documentImage(await client.readImage!(ref.path, true), controller.signal);
              }
            })();
            loaded.set(file.asset.id, pending);
          }
          let image = await pending;
          if (!live || pixels[ref.key]) return;
          if (total + image.dataURL.length > 20 * 1024 * 1024) {
            image = await documentImage(await client.readImage!(ref.path, true), controller.signal);
          }
          if (!live || pixels[ref.key] || total + image.dataURL.length > 20 * 1024 * 1024) return;
          total += image.dataURL.length;
          documentImageCache.current.set(file.asset.id, image);
          assetIds.set(ref.key, file.asset.id);
          rememberAssetIds();
          pixels[ref.key] = image;
          show({ ...pixels });
        } catch {
          if (live) remove(ref.key);
        }
      });
      if (live) {
        const retained = new Set(assetIds.values());
        documentImageCache.current = new Map([...documentImageCache.current].filter(([id]) => retained.has(id)));
        rememberAssetIds();
        imagesRead.current = { client, key, generation: imageGeneration };
        show({ ...pixels });
      }
    })().catch(() => {
      if (!live) return;
      imagesRead.current = null;
      show(NO_IMAGES);
    });
    return () => { live = false; controller.abort(); };
  }, [previewActive, client, initial.path, snapshot.docId, snapshot.text, snapshot.format, imageModuleSources, imageGeneration]);
  const readImageOriginal = useCallback(async (key: string): Promise<ImagePreview> => {
    if (!client.readImage) throw new Error("Image viewing is unavailable.");
    const [{ parseImageReferences }, { imageDataURL }] = await Promise.all([import("../images/references"), import("../images/types")]);
    const refs = await parseImageReferences(store.snapshot().text, store.snapshot().format, initial.path, JSON.parse(imageModuleSources));
    const ref = refs.find(ref => ref.key === key);
    if (!ref) throw new Error("This image is no longer in the document.");
    const file = await client.read(ref.path);
    if (file.kind !== "image" || !file.asset) throw new Error("The image is unavailable.");
    const blob = await client.readImage(ref.path);
    return { dataURL: imageDataURL(new Uint8Array(await blob.arrayBuffer()), file.asset.media_type), width: file.asset.width, height: file.asset.height };
  }, [client, initial.path, imageModuleSources, store]);
  const chooseImages = async (choices: ImageChoice[]) => {
    if (!imageRequest || readOnly || frozen.current || !client.stageImage) throw new Error("This document cannot be changed right now.");
    const { imageExtension } = await import("../images/types");
    const entries = await client.listEntries();
    const taken = new Set(entries.files.map(file => file.path));
    const staged: string[] = [];
    let committed = false;
    const selected: { path: string; alt: string; caption?: string }[] = [];
    try {
      for (const choice of choices) {
        if (choice.prepared) {
          const image = choice.prepared;
          const stem = image.name.normalize("NFC").replace(/\.[^.]+$/, "").replace(/[\\/:\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").slice(0, 100) || "image";
          const extension = imageExtension(image.asset.media_type);
          let path = `images/${stem}.${extension}`, number = 2;
          while (taken.has(path)) path = `images/${stem}-${number++}.${extension}`;
          taken.add(path);
          let originalPath = image.originalPath;
          if (image.original && !originalPath) {
            const original = image.original;
            const originalStem = original.name.normalize("NFC").replace(/\.[^.]+$/, "").replace(/[\\/:\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").slice(0, 100) || "original";
            const originalExtension = imageExtension(original.asset.media_type);
            originalPath = `images/${originalStem}.${originalExtension}`;
            let number = 2;
            while (taken.has(originalPath)) originalPath = `images/${originalStem}-original-${number++}.${originalExtension}`;
            taken.add(originalPath);
            await client.stageImage(originalPath, original.bytes, { ...original.asset, draft_note: initial.path }, [], original.preview);
            staged.push(originalPath);
          }
          await client.stageImage(path, image.bytes, { ...image.asset, draft_note: initial.path, ...(originalPath ? { original_path: originalPath } : {}) }, [], image.preview);
          staged.push(path);
          selected.push({ path, alt: choice.alt, ...(choice.caption ? { caption: choice.caption } : {}) });
        } else if (choice.existingPath) {
          const file = await client.read(choice.existingPath);
          if (file.kind !== "image" || !file.asset) throw new Error("Choose an image from this project.");
          selected.push({ path: choice.existingPath, alt: choice.alt, ...(choice.caption ? { caption: choice.caption } : {}) });
        }
      }
      if (!selected.length || !await imageRequest.commit(selected)) throw new Error("The document changed while choosing images. Insert them again at the new position.");
      committed = true;
      await client.persistDrafts([{ path: initial.path, content: store.snapshot().text, baseRevision: openFile.baseRevision }]);
      await refreshList();
    } catch (error) {
      // A rejected insertion never leaves new image files in the explorer.
      if (!committed) for (const path of staged) await client.discardLocalDraft(path);
      throw error;
    }
  };

  const frozen = useRef(false);
  // Text that is not an edit is never kept as a draft: an arriving note's
  // empty start, or a clean saved copy while a newer one waits to be taken
  // (below; in a chat's panel, while the note is not on screen). As a draft
  // it would undo that newer copy.
  const notAnEdit = useCallback(
    (dirty: boolean) => openFile.baseRevision === ARRIVING_REVISION || isStaleCleanDraft(dirty, openFile.baseRevision, savedRevision),
    [openFile.baseRevision, savedRevision],
  );
  useEffect(() => {
    if (frozen.current || readOnly || notAnEdit(snapshot.dirty)) return;
    let alive = true;
    void client.persistDrafts([{ path: initial.path, content: snapshot.text, baseRevision: openFile.baseRevision }]).catch((error: unknown) => {
      if (alive) setNotice(`Local draft could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    });
    return () => { alive = false; };
  }, [client, initial.path, notAnEdit, openFile.baseRevision, readOnly, snapshot.dirty, snapshot.text]);
  const editorApi = useRef<SourceEditorApi | null>(null);
  const renderedApi = useRef<RenderedEditorApi | null>(null);
  // Whether a rendered edit is on its way to the source: at once, for every
  // guard (Save, Duplicate, Reload, Export, a view switch, operations).
  const renderedPendingRef = useRef(false);
  // What shows of it (the menus, the status a screen reader hears, embedded
  // copies): only an edit still waiting after PENDING_SHOWN_MS, so typing
  // sets no state here.
  const [pendingShown, setPendingShown] = useState(false);
  const pendingShownTimer = useRef({ timer: 0, shown: false });
  // Leaving the page asks first from the moment an edit is on its way: until
  // it lands it is neither in the source nor in the draft, and the shown
  // state (with the unsaved guard below) comes later. No state is set.
  const holdUnload = useCallback((event: BeforeUnloadEvent) => event.preventDefault(), []);
  const unloadHeld = useRef(false);
  useEffect(() => {
    const shown = pendingShownTimer.current;
    return () => {
      window.clearTimeout(shown.timer);
      shown.timer = 0;
      window.removeEventListener("beforeunload", holdUnload);
    };
  }, [holdUnload]);
  const pendingViews = useRef(new Set<string>());
  // Whatever waits for a rendered edit to finish (a duplicate), let go once it has.
  const editWaiters = useRef<Array<() => void>>([]);
  const pendingMode = useRef<Mode | null>(null);
  // Switching between Source and Rendered keeps the person's place: the view
  // shown takes the caret or selection from the other, or the text at its top
  // (NotePlace). Source shows once Rendered has said where it is; Rendered
  // shows Source's place once it has the note's current text.
  const [renderedPlace, setRenderedPlace] = useState<NotePlace | null>(null);
  const renderedPlaceShown = useCallback(() => setRenderedPlace(null), []);
  const sourcePlace = useRef<NotePlace | null>(null);
  const shownView = useRef(view);
  useLayoutEffect(() => {
    shownView.current = view;
  }, [view]);
  const placeAsked = useRef(0);
  const showMode = useCallback((next: Mode) => {
    const asked = ++placeAsked.current;
    const from = shownView.current;
    setRenderedPlace(from === "source" && next === "rendered" ? (editorApi.current?.place() ?? null) : null);
    const show = (place: NotePlace | null) => {
      sourcePlace.current = place;
      setMode(next);
    };
    const rendered = renderedApi.current;
    if (from !== "rendered" || next !== "source" || !rendered) {
      show(null);
      return;
    }
    void rendered.place().then((place) => {
      if (asked !== placeAsked.current) return;
      // An edit begun meanwhile finishes first; the switch asks again then.
      if (renderedPendingRef.current) {
        pendingMode.current = next;
        setNotice("Finishing edit…");
        return;
      }
      show(place);
    });
  }, []);
  // Source takes the place from Rendered once it shows.
  useEffect(() => {
    const place = sourcePlace.current;
    sourcePlace.current = null;
    if (place && view === "source") editorApi.current?.showPlace(place);
  }, [view]);
  const handleViewPending = useCallback((id: string, value: boolean) => {
    if (value) pendingViews.current.add(id); else pendingViews.current.delete(id);
    const pending = pendingViews.current.size > 0;
    renderedPendingRef.current = pending;
    if (pending !== unloadHeld.current) {
      unloadHeld.current = pending;
      if (pending) window.addEventListener("beforeunload", holdUnload);
      else window.removeEventListener("beforeunload", holdUnload);
    }
    const shown = pendingShownTimer.current;
    if (pending && !shown.shown && !shown.timer) {
      shown.timer = window.setTimeout(() => {
        shown.timer = 0;
        shown.shown = true;
        setPendingShown(true);
      }, PENDING_SHOWN_MS);
    } else if (!pending) {
      window.clearTimeout(shown.timer);
      shown.timer = 0;
      if (shown.shown) {
        shown.shown = false;
        setPendingShown(false);
      }
    }
    if (!pending) for (const resolve of editWaiters.current.splice(0)) resolve();
    if (!pending && pendingMode.current !== null) {
      const next = pendingMode.current;
      pendingMode.current = null;
      showMode(next);
      setNotice(current => current === 'Finishing edit…' ? null : current);
    }
  }, [holdUnload, showMode]);
  const handleRenderedPending = useCallback((pending: boolean) => handleViewPending("standalone", pending), [handleViewPending]);
  const savingRef = useRef(false);
  const pendingOperation = useRef(0);
  const locked = blocked || Boolean(readOnly);
  useLayoutEffect(() => { frozen.current = locked; }, [locked]);
  useLayoutEffect(() => {
    onOperationSession?.(initial.path, {
      state: () => ({dirty:store.snapshot().dirty, pending:renderedPendingRef.current || pendingOperation.current > 0,
          saving:savingRef.current || openFile.save.stage === "saving",
          reconciled:openFile.baseRevision !== null && openFile.save.stage !== "conflict" && openFile.serverChanged === null}),
      freeze: () => { frozen.current = true; },
      release: () => { frozen.current = locked; },
      persistDraft: async () => {
        if (readOnly || notAnEdit(store.snapshot().dirty)) return;
        await client.persistDrafts([{ path: initial.path, content: store.snapshot().text, baseRevision: openFile.baseRevision }]);
      },
      whenEditFinished: () =>
        renderedPendingRef.current ? new Promise<void>((resolve) => { editWaiters.current.push(resolve); }) : Promise.resolve(),
    });
    return () => onOperationSession?.(initial.path,null);
  }, [client,initial.path,locked,notAnEdit,onOperationSession,openFile,readOnly,store]);

  const displayName = openFile.path ?? openFile.pendingName ?? "No file open";
  const isNote = openFile.kind === "note";
  const hasFile = saveTarget(openFile) !== null;
  const refs = useMemo(() => parseSourceRefs(snapshot.text), [snapshot.text]);
  const visibleRefs = useMemo(
    () => refs.filter((ref) => ref.path !== openFile.path),
    [refs, openFile.path],
  );
  // The paths the rendered views offer and allow, the same arrays while the
  // paths are the same: a new array posts them to the note frame again.
  const allowedPathsKey = JSON.stringify(refs.map((ref) => ref.path));
  const allowedResourcePaths = useMemo<readonly string[]>(() => JSON.parse(allowedPathsKey), [allowedPathsKey]);
  const availableResourcePaths = useMemo(
    () => workspacePaths.filter((path) => /\.(?:excalidraw(?:\.md)?|d2)$/.test(path) || (path !== initial.path && isDocumentPath(path))),
    [initial.path, workspacePaths],
  );
  const otherPaths = useMemo(() => workspacePaths.filter((path) => path !== initial.path), [initial.path, workspacePaths]);
  const ownDirty = snapshot.dirty || pendingShown;
  // Embedded documents publish their state without rendering the workbench:
  // this renders again only when the answer changes.
  const descendantsDirty = useSyncExternalStore(
    documentEmbeds?.subscribeStates ?? noSubscription,
    () => Boolean(documentEmbeds?.descendantsDirty(initial.path)),
  );
  const overallDirty = ownDirty || descendantsDirty;

  useEffect(() => {
    if (!active) return;
    document.title = `${overallDirty ? "• " : ""}${displayName} · elaborat.ing`;
  }, [active, displayName, overallDirty]);

  useEffect(() => {
    if (!overallDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [overallDirty]);

  const resetEditorMessages = useCallback(() => {
    setRenderError(null);
    setSourceError(null);
    setPatchError(null);
    setNotice(null);
  }, []);

  const openPath = useCallback(
    (path: string) => {
      onOpen(path);
    },
    [onOpen],
  );
  useEffect(() => {
    onState(initial.path, overallDirty, notice);
  }, [initial.path, overallDirty, notice, onState]);

  // Pictures of the drawings and diagrams the note embeds (at most eight),
  // made from their saved files here; only the SVG reaches the note frame.
  // Prose edits do not change them; returning to the note refreshes them.
  const resourceTargetsKey = JSON.stringify(
    refs
      .filter((ref) => (ref.kind === "drawing" || ref.kind === "diagram") && ref.path !== openFile.path)
      .slice(0, 8)
      .map(({ kind, path }) => ({ kind, path })),
  );
  const [resourcePixels, setResourcePixels] = useState<Record<string, string>>({});
  const readyResources = useRef<{client:WorkspaceStore; identity:number; presentation:unknown; pixels:Record<string,string>; sources:Map<string,string>} | null>(null);
  // A diagram shows in the palette's diagram fills, as on its canvas (the
  // note frame's dark filter turns them into the dark ones).
  const presentDiagram = useCanvasPresentation("diagram");
  useEffect(() => {
    if (!previewActive || !isNote) return;
    const targets: Array<{ kind: string; path: string }> = JSON.parse(resourceTargetsKey);
    const controller = new AbortController();
    const previous = readyResources.current;
    const reusable = previous?.client === client && previous.identity === snapshot.docId && previous.presentation === presentDiagram ? previous : null;
    const paths = new Set(targets.map(target => target.path));
    const pixels: Record<string, string> = reusable ? Object.fromEntries(Object.entries(reusable.pixels).filter(([path]) => paths.has(path))) : {};
    const sources = new Map(reusable ? [...reusable.sources].filter(([path]) => paths.has(path)) : []);
    const publish = () => {
      if (controller.signal.aborted) return;
      readyResources.current = {client,identity:snapshot.docId,presentation:presentDiagram,pixels:{...pixels},sources:new Map(sources)};
      setResourcePixels({ ...pixels });
    };
    publish();
    void prepareVisibleAssets(targets, controller.signal, async target => {
      try {
        const read = await client.read(target.path);
        if (controller.signal.aborted) return;
        if (read.savedContent === null) throw new Error('No saved resource.');
        let sourceIdentity = read.savedContent;
        if (target.kind === 'diagram') {
          const [{nativePathFor,readDiagramCompanion},{sidecarPathFor}] = await Promise.all([import('./diagramArtifact'),import('../structured/structuredClient')]);
          const [native,sidecar] = await Promise.all([readDiagramCompanion(client,nativePathFor(target.path)),readDiagramCompanion(client,sidecarPathFor(target.path))]);
          if (controller.signal.aborted) return;
          sourceIdentity = JSON.stringify([read.savedContent,native?.savedContent,sidecar?.savedContent]);
        }
        if (sources.get(target.path) === sourceIdentity && pixels[target.path]) return;
        delete pixels[target.path];
        sources.delete(target.path);
        publish();
        const svg = target.kind === "drawing"
          ? await drawingSvgForContent(read.savedContent, target.path)
          : await diagramSvgForWorkspace(read.savedContent, target.path, client, presentDiagram);
        if (controller.signal.aborted) return;
        pixels[target.path] = svg;
        sources.set(target.path, sourceIdentity);
        publish();
      } catch {
        if (controller.signal.aborted) return;
        delete pixels[target.path];
        sources.delete(target.path);
        publish();
      }
    });
    return () => controller.abort();
  }, [previewActive, client, isNote, presentDiagram, resourceTargetsKey, snapshot.docId, imageGeneration]);

  const handleSourceChange = useCallback(
    (text: string) => {
      if (frozen.current) return;
      // Text that arrived (a rendered edit, an agent's save, a reload) is in the store already.
      if (text === store.snapshot().text) return;
      typed();
      setPatchError(null);
      setSnapshot(store.setText(text));
    },
    [store, typed],
  );

  const handlePatch = useCallback(
    (
      revision: number,
      patches: SourcePatch[],
      options?: RenderedPatchOptions,
    ) => {
      if (frozen.current) return false;
      try {
        if (!editorApi.current) throw new Error("Source editor is not ready.");
        const next = store.applyPatches(revision, patches);
        editorApi.current.applyExternalPatches(patches, options);
        setPatchError(null);
        setSnapshot(next);
        // Typing in the rendered view (a transaction, in an undo group) is
        // shown by that view already; its other edits show once projected.
        if (options?.group !== undefined) setRenderedEdit(next);
        return true;
      } catch (error) {
        setPatchError(error instanceof Error ? error.message : String(error));
        return false;
      }
    },
    [store],
  );

  const handleHistory = useCallback((direction: "undo" | "redo") => {
    if (frozen.current) throw new Error("This session is waiting for move recovery.");
    if (!editorApi.current) throw new Error("Source editor is not ready.");
    return editorApi.current.history(direction);
  }, []);

  const handleRenderError = useCallback((message: string | null) => {
    setRenderError(message === null ? null : { text: store.snapshot().text, message });
  }, [store]);

  const handleEditResource = useCallback(
    (path: string) => {
      void openPath(path);
    },
    [openPath],
  );

  // A link clicked in the rendered note: a project file opens in a tab, a web
  // page in a new browser tab, which in a chat's panel the chat opens.
  const handleOpenLink = useCallback(
    (href: string) => {
      const link = resolveNoteLink(href, initial.path);
      if (link.kind === "web") {
        if (embedded) openInNewTab(link.url);
        else window.open(link.url, "_blank", "noopener,noreferrer");
        return;
      }
      if (link.kind !== "file") return;
      const file = linkedFile(link.path, workspacePaths);
      if (file) openPath(file);
      else setNotice(`There's no ${link.path} in this project.`);
    },
    [initial.path, workspacePaths, openPath],
  );

  // Notes compile-check while Source shows (same pipeline as Rendered): its
  // banner and marks are all that show the result, and Rendered reports its
  // own errors. Hidden, nothing is compiled here. The result Source showed
  // stays until the text changes while it is hidden, so a tab comes back
  // with its banner instead of being pushed down by it a moment later.
  const checkedSource = isNote && active && view !== "rendered" ? snapshot.text : null;
  // The text and format the last check finished for (null once its result
  // is dropped), and the text Source hid with.
  const sourceCheck = useRef<{ text: string | null; format: string; hidden: string | null }>({ text: null, format: "", hidden: null });
  useEffect(() => {
    const check = sourceCheck.current;
    if (!isNote) {
      check.text = check.hidden = null;
      setSourceError(null);
      return;
    }
    if (checkedSource === null) {
      if (check.hidden === null) check.hidden = snapshot.text;
      else if (check.text !== null && check.hidden !== snapshot.text) {
        check.text = null;
        setSourceError(null);
      }
      return;
    }
    check.hidden = null;
    if (check.text === checkedSource && check.format === snapshot.format) return;
    const format = snapshot.format;
    let alive = true;
    const timer = window.setTimeout(() => {
      void diagnoseSource(checkedSource, format).then((message) => {
        if (!alive) return;
        check.text = checkedSource;
        check.format = format;
        setSourceError(message === null ? null : { text: checkedSource, message });
      });
    }, 400);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [checkedSource, isNote, snapshot.format, snapshot.text]);

  const switchMode = useCallback((next: Mode) => {
    settle();
    // Blurring the iframe can start an edit between pointerdown and click.
    // Keep that one click as an intent, but do not hide the editor mid-commit.
    if (renderedPendingRef.current) {
      pendingMode.current = next;
      setNotice('Finishing edit…');
      return;
    }
    pendingMode.current = null;
    showMode(next);
  }, [settle, showMode]);

  // A note that asks again (a component file changed) stops its rendered
  // view, so an edit it had under way is let go.
  const asking = componentGate.kind === "ask";
  useEffect(() => {
    if (asking) {
      pendingViews.current.clear();
      handleRenderedPending(false);
    }
  }, [asking, handleRenderedPending]);

  const apple = useMemo(() => isApplePlatform(), []);

  // The note's comments: the panel's file while it is on screen, and the
  // commented text both views mark. The panel shows a thread's text in the
  // views on screen; the source takes the keyboard, or the note on its own.
  const noteComments = useNoteComments({
    path: initial.path,
    server,
    active,
    text: snapshot.text,
    onReveal: (mark, focus) => {
      const sourceShown = view !== "rendered" || !isNote;
      if (sourceShown) editorApi.current?.revealRange(mark.from, mark.to, focus);
      if (isNote && view !== "source") renderedApi.current?.revealRange(mark.from, mark.to, focus && !sourceShown);
    },
  });
  const { marks: commentMarks, marksSource: commentSource, canComment, offline: commentsOffline, attaching: commentAttaching, open: openComment, comment } = noteComments;
  const onComment = useCallback((request: NoteCommentRequest, source: string) => {
    const problem = comment(request, source);
    if (problem) setNotice(problem);
  }, [comment]);
  const commentProps = useMemo(() => ({
    marks: commentMarks,
    source: commentSource,
    canComment,
    offline: commentsOffline,
    attaching: commentAttaching,
    shortcut: apple ? { label: "⌘⌥M", aria: "Meta+Alt+M" } : { label: "Ctrl+Alt+M", aria: "Control+Alt+M" },
    onOpen: openComment,
    onComment,
  }), [apple, canComment, commentAttaching, commentMarks, commentSource, commentsOffline, onComment, openComment]);
  const sourceComments = useMemo(() => ({ ...commentProps, sections: isNote }), [commentProps, isNote]);
  // A phone has no room to split.
  const views = useMemo<EditorView[]>(() => (compact ? ["source", "rendered"] : ["source", "split", "rendered"]), [compact]);
  useEffect(() => {
    if (!active || !isNote) return;
    const onKey = (event: KeyboardEvent) => {
      const digit = viewShortcutDigit(event, apple);
      if (digit === null) return;
      const next = EDITOR_VIEWS[digit - 1].value;
      if (!views.includes(next)) return;
      event.preventDefault();
      event.stopPropagation();
      switchMode(next);
    };
    // Capture, so a focused source editor cannot keep the keys for itself.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, apple, isNote, switchMode, views]);

  const doWrite = useCallback(
    async (target: string, expectedRevision: string | null, verb: string): Promise<boolean> => {
      settle();
      const identity = store.snapshot().docId;
      if (frozen.current) return false;
      if (renderedPendingRef.current) {
        setNotice("Finishing edit…");
        await new Promise<void>(resolve => editWaiters.current.push(resolve));
        if (frozen.current || store.snapshot().docId !== identity) return false;
      }
      if (savingRef.current) return false;
      savingRef.current = true;
      // Capture the document identity with the text: completion below must
      // settle against THIS document, not whatever is open when the write
      // lands (the user may have opened a different file mid-save).
      const captured = {
        docId: store.snapshot().docId,
        path: target,
        text: store.snapshot().text,
      };
      setOpenFile((f) => markSaving(f));
      setNotice(null);
      try {
        const imagePaths: string[] = [];
        const pendingImages: string[] = [];
        if (kindForPath(target) === "note" && client.saveImages) {
          try {
            const { parseImageReferences } = await import("../images/references");
            const refs = await parseImageReferences(captured.text, store.snapshot().format, target);
            pendingImages.push(...new Set(refs.map(ref => ref.path)));
          } catch {
            // Source can be saved while incomplete. Its own durable image
            // drafts still travel with it, without treating broken syntax as authority.
            const entries = await client.listEntries();
            pendingImages.push(...entries.files.filter(file => file.draft && file.asset?.draft_note === target).map(file => file.path));
          }
        }
        const visitedImages = new Set<string>();
        for (let index = 0; index < pendingImages.length; index++) {
          const path = pendingImages[index];
          if (visitedImages.has(path)) continue;
          visitedImages.add(path);
          const asset = await client.draftImageAsset?.(path);
          if (asset) { imagePaths.push(path); if (asset.original_path) pendingImages.push(asset.original_path); }
        }
        const ok = client.saveImages && imagePaths.length
          ? (await client.saveImages(imagePaths, [{ path: target, content: captured.text, expectedRevision }])).find(file => file.path === target)!
          : await client.write(target, { content: captured.text, expectedRevision });
        await refreshList();
        const completion = resolveSaveCompletion(captured, store.snapshot());
        if (completion.outcome === "saved-other-file") {
          // Another document is open now: report the save truthfully and
          // leave the current buffer (and its file row) exactly alone.
          setNotice(
            `${verb} ${ok.path}, then you moved on: the current file is untouched.`,
          );
          return true;
        }
        if (completion.outcome === "saved-current") {
          setSnapshot(store.markSaved());
          setNotice(`${verb} ${ok.path}.`);
        } else {
          // The newer edits now compare against what was just saved.
          setSnapshot(store.markSaved(captured.text));
          setNotice(`${verb} ${ok.path}, but newer edits are still unsaved.`);
        }
        setOpenFile((f) => markSaved(f, ok.path, ok.revision));
        return !store.snapshot().dirty;
      } catch (error) {
        if (store.snapshot().docId !== captured.docId) return false;
        if (error instanceof LocalConflictError) {
          setOpenFile((f) =>
            markConflict(f, {
              currentRevision: error.currentRevision,
              currentContent: error.currentContent ?? "",
            }),
          );
          setNotice(
            `Save conflict: ${target} was saved elsewhere since you opened it. Load that version or overwrite it with yours.`,
          );
        } else {
          setOpenFile((f) => clearSave(f));
          setNotice(
            `Save failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return false;
      } finally {
        savingRef.current = false;
      }
    },
    [client, refreshList, settle, store],
  );
  const saveDocument = useCallback(async (): Promise<boolean> => {
    if (readOnly) return false;
    const identity = store.snapshot().docId;
    if (renderedPendingRef.current) {
      setNotice("Finishing edit…");
      await new Promise<void>(resolve => editWaiters.current.push(resolve));
    }
    if (store.snapshot().docId !== identity) return false;
    const failures = await documentEmbeds?.saveTree(initial.path, false) ?? [];
    if (store.snapshot().docId !== identity) return false;
    const target = saveTarget(openFile);
    const ownSaved = !store.snapshot().dirty && openFile.baseRevision !== null ? true
      : target ? await doWrite(target, openFile.baseRevision, openFile.path ? "Saved" : "Created") : false;
    if (failures.length) setNotice(failures.join(" "));
    return ownSaved && failures.length === 0;
  }, [documentEmbeds, initial.path, openFile, doWrite, readOnly, store]);
  // A registry save calls this file's own writer. Descendants are traversed
  // once by the registry, so repeated embeds never write the same file twice.
  useLayoutEffect(() => documentEmbeds?.register(initial.path, {
    save: async () => {
      const target = saveTarget(openFile);
      return !readOnly && target !== null && await doWrite(target, openFile.baseRevision, openFile.path ? "Saved" : "Created");
    },
    run: () => { if (componentGate.kind === "ask") componentGate.run(); },
    sourceSnapshot: () => ({text: store.snapshot().text, pending: renderedPendingRef.current}),
    exportSnapshot: () => renderedApi.current?.exportSnapshot() ?? null,
  }), [documentEmbeds, initial.path, openFile, readOnly, doWrite, componentGate, store]);
  // What embedded copies show. A save of the tree also asks each session
  // whether an edit has just begun (sourceSnapshot), so none is skipped.
  useEffect(() => {
    documentEmbeds?.publish(initial.path, {
      dirty: ownDirty,
      pending: pendingShown || openFile.save.stage === "saving",
      readOnly: Boolean(readOnly) || blocked,
      needsCodeConsent: asking,
      error: shownRenderError ?? patchError ?? (conflictMessage(openFile, notice)),
    });
  }, [documentEmbeds, initial.path, ownDirty, pendingShown, openFile, readOnly, blocked, asking, shownRenderError, patchError, notice]);

  // An action chosen while a rendered edit is on its way waits for the edit,
  // as Save does, then runs with it: the menu offers the action in an edit's
  // first moments. False when another document was opened meanwhile.
  const editLanded = useCallback(async (identity: number): Promise<boolean> => {
    if (renderedPendingRef.current) {
      setNotice("Finishing edit…");
      while (renderedPendingRef.current) await new Promise<void>((resolve) => editWaiters.current.push(resolve));
      setNotice((current) => (current === "Finishing edit…" ? null : current));
    }
    return store.snapshot().docId === identity;
  }, [store]);

  const doReload = useCallback(
    async (file: OpenFile) => {
      const identity = store.snapshot().docId;
      if (frozen.current) return;
      if (!(await editLanded(identity)) || frozen.current) return;
      if (!file.path) return;
      if (
        store.snapshot().dirty &&
        !(await confirmAction(
          "Reload this file? Unsaved changes will be lost if you load the saved version.",
          { confirmLabel: "Reload" },
        ))
      )
        return;
      if (frozen.current || store.snapshot().docId !== identity) return;
      setNotice(null);
      pendingOperation.current++;
      try {
        const read = await client.read(file.path);
        if (store.snapshot().docId !== identity) return;
        if (read.revision === null || read.savedContent === null) throw new Error("This file has no saved version yet.");
        const saved = read.savedContent;
        const { file: next, adopt } = applyReload(
          file,
          { revision: read.revision, content: saved },
          store.snapshot().dirty,
        );
        setOpenFile(next);
        if (adopt) {
          setComponentGeneration(value => value + 1);
          setSnapshot(
            store.replaceDocument(saved, formatForFilename(file.path)),
          );
          resetEditorMessages();
          setNotice(
            next.baseRevision === file.baseRevision
              ? "Already up to date."
              : "Reloaded the saved version.",
          );
        } else {
          setNotice(
            "A newer version was saved. Load it or keep editing yours.",
          );
        }
      } catch (error) {
        if (store.snapshot().docId !== identity) return;
        setNotice(
          `Reload failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        pendingOperation.current--;
      }
    },
    [client, editLanded, resetEditorMessages, store],
  );

  const adoptServerText = useCallback(
    async (content: string, revision: string, label: string) => {
      const identity = store.snapshot().docId;
      if (frozen.current) return;
      if (
        store.snapshot().dirty &&
        !(await confirmAction("Load the saved version and discard your unsaved changes?", { confirmLabel: "Load it" }))
      )
        return;
      if (frozen.current || store.snapshot().docId !== identity) return;
      const target =
        openFile.path ?? openFile.pendingName ?? "notes/untitled.md";
      setSnapshot(store.replaceDocument(content, formatForFilename(target)));
      setOpenFile((f) => markSaved(f, target, revision));
      resetEditorMessages();
      setNotice(label);
    },
    [openFile.path, openFile.pendingName, resetEditorMessages, store],
  );

  // In a chat's panel a note takes a newer saved version (an agent's, say)
  // only while it is on screen and each view there has shown the text it
  // holds, so the views write in what that version added: a note behind
  // another tab takes it when it comes forward, and one opened to follow an
  // agent (TabFile.arriving) once its views have shown it empty (the editors
  // load on first use). A view not shown ARRIVAL_WAIT_MS after the note came
  // on screen is not waited for.
  const [shownViews, setShownViews] = useState({ source: false, rendered: false, waited: false });
  const viewsShown =
    (shownViews.source || (isNote && view === "rendered")) && (shownViews.rendered || !isNote || view === "source");
  useEffect(() => {
    if (!embedded || !active || viewsShown) return;
    const timer = window.setTimeout(() => setShownViews((shown) => ({ ...shown, waited: true })), ARRIVAL_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [active, viewsShown]);
  const sourceShown = useCallback(() => setShownViews((shown) => (shown.source ? shown : { ...shown, source: true })), []);
  const renderedShown = useCallback(() => setShownViews((shown) => (shown.rendered ? shown : { ...shown, rendered: true })), []);
  const holdBack = embedded && (!active || (!viewsShown && !shownViews.waited));

  // A newer saved copy (from another tab, or brought in by sync): a clean
  // buffer takes it; a buffer with edits keeps them and offers the choice.
  // The copy the note last took this way (an agent's section, say), with the
  // text it showed before: the views write in what it added.
  const [arrived, setArrived] = useState<WriteIn | null>(null);
  const adoptedReplacement = useRef(replacementEpoch);
  useLayoutEffect(() => {
    if (adoptedReplacement.current === replacementEpoch) return;
    adoptedReplacement.current = replacementEpoch;
    // Keep the view engines and their one-time private ports alive. A new
    // document identity resets Source's handoff/history and invalidates old
    // rendered patches without replacing the shared editing session itself.
    const nextOpening = initial.arriving ? { path: initial.path, content: "", revision: ARRIVING_REVISION, savedContent: "" } : initial;
    setOpening(nextOpening);
    const saved = nextOpening.savedContent !== undefined ? nextOpening.savedContent ?? "" : nextOpening.revision ? nextOpening.content : "";
    setSnapshot(store.restoreUnsaved(nextOpening.content, formatForFilename(initial.path), saved));
    setOpenFile(nextOpening.revision ? openWorkspaceFile(initial.path, nextOpening.revision)
      : { ...newUntitledNote(initial.path), kind: kindForPath(initial.path) });
    resetEditorMessages();
    sourcePlace.current = null;
    setRenderedPlace(null);
    ++placeAsked.current;
    pendingMode.current = null;
    pendingViews.current.clear();
    handleRenderedPending(false);
    setArrived(null);
    setComponentGeneration(value => value + 1);
  }, [replacementEpoch, initial, store, resetEditorMessages, handleRenderedPending]);
  const checkingSaved = useRef(false);
  useEffect(() => {
    if (savedRevision === undefined || savedRevision === null || !openFile.path || holdBack) return;
    if (savedRevision === openFile.baseRevision || openFile.save.stage === "saving" || savingRef.current) return;
    if (openFile.serverChanged?.currentRevision === savedRevision || checkingSaved.current) return;
    const path = openFile.path;
    const identity = store.snapshot().docId;
    checkingSaved.current = true;
    void client
      .read(path)
      .then((read) => {
        if (store.snapshot().docId !== identity) return;
        if (read.revision === null || read.savedContent === null) return;
        const current = store.snapshot();
        const { file: next, adopt } = applyReload(openFile, { revision: read.revision, content: read.savedContent }, current.dirty || renderedPendingRef.current);
        setOpenFile(next);
        if (adopt && read.savedContent !== current.text) {
          setComponentGeneration((value) => value + 1);
          const taken = store.replaceDocument(read.savedContent, formatForFilename(path));
          setArrived({ documentId: taken.docId, text: taken.text, before: current.text });
          setSnapshot(taken);
        }
      })
      .catch(() => {
        // The next list refresh tries again.
      })
      .finally(() => {
        checkingSaved.current = false;
      });
  }, [client, holdBack, openFile, savedRevision, store]);

  const handleExport = useCallback(async () => {
    settle();
    if (!(await editLanded(store.snapshot().docId))) return;
    const text = store.snapshot().text;
    setNotice(null);
    try {
      const outcome = await saveSourceText(displayName, text);
      if (outcome.status !== "cancelled") {
        setNotice(
          outcome.method === "file-picker"
            ? `Exported ${outcome.name}.`
            : `Downloaded ${outcome.name}.`,
        );
      }
    } catch (error) {
      setNotice(
        `Export failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }, [displayName, editLanded, settle, store]);

  const captureNotionSources = useCallback(async () => {
    settle();
    if (renderedPendingRef.current) throw new Error("Finish the current edit before exporting.");
    await client.flushLocalDrafts();
    const sources = documentEmbeds?.exportSources() ?? new Map<string, string>();
    const source = store.snapshot().text;
    sources.set(displayName, source);
    return {source, sources};
  }, [client, displayName, documentEmbeds, settle, store]);
  const existingNotionSnapshot = useCallback((path: string, source: string) => {
    const registered = documentEmbeds?.exportSnapshot(path, source);
    if (registered) return registered;
    return path === displayName && source === store.snapshot().text ? renderedApi.current?.exportSnapshot() ?? null : null;
  }, [displayName, documentEmbeds, store]);
  const notionProjectFileUrl = useCallback((path: string) => client.projectId
    ? `${location.origin}/projects/${encodeURIComponent(client.projectId)}/${path.split('/').map(encodeURIComponent).join('/')}` : null,
  [client.projectId]);

  const handleFormat = useCallback(async () => {
    settle();
    if (frozen.current) return;
    // Formatting rewrites the source, which an edit still on its way would not fit.
    if (!(await editLanded(store.snapshot().docId)) || frozen.current) return;
    pendingOperation.current++;
    setNotice(null);
    try {
      const changed = await editorApi.current?.formatSource();
      setNotice(changed ? "Formatted with Prettier." : "Already formatted.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      pendingOperation.current--;
    }
  }, [editLanded, settle, store]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s")
        return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".monaco-editor")) return;
      event.preventDefault();
      void saveDocument();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, saveDocument]);

  const inSource = view !== "rendered" || !isNote;
  const inRendered = isNote && view !== "source";
  const conflict = openFile.save.stage === "conflict" ? openFile.save : null;

  useMobileSource(active, () => {
    if (!client.projectId || !localFileId || !editorApi.current || openFile.baseRevision === ARRIVING_REVISION) return null;
    const current = store.snapshot();
    return {
      ...current, projectId: client.projectId, path: initial.path, identity: current.docId,
      recoveryKey: JSON.stringify([client.persistenceKey, localFileId]),
      editable: !frozen.current && !renderedPendingRef.current && !savingRef.current && !conflict && !conflicted && !openFile.serverChanged,
      place: () => editorApi.current?.place() ?? null,
      apply: edit => handlePatch(edit.revision, [{
        from: edit.from, to: edit.to, insert: edit.insert, expected: current.text.slice(edit.from, edit.to),
      }], { before: { anchor: edit.before.start, head: edit.before.end }, after: { anchor: edit.after.start, head: edit.after.end } }),
      history: direction => {
        const { anchor, head } = handleHistory(direction).selection;
        return { start: Math.min(anchor, head), end: Math.max(anchor, head) };
      },
      persist: () => client.persistDrafts([{ path: initial.path, content: current.text, baseRevision: openFile.baseRevision }]),
      save: saveDocument,
      complete: async at => {
        const { completeSource } = await import("../source/completions");
        return completeSource({ text: current.text, offset: at, language: editorLanguageForPath(initial.path),
          workspacePaths: otherPaths, componentCatalog: componentState.environment?.catalog });
      },
      advanced: () => switchMode("source"),
    };
  });

  const save = useCallback(() => { void saveDocument(); }, [saveDocument]);
  const sourceSave = useCallback(() => {
    if (readOnly) {
      setNotice(readOnly);
      return;
    }
    void saveDocument();
  }, [readOnly, saveDocument]);
  const openDocumentExport = async (format: DocumentExportFormat) => {
    settle();
    // Its capture refuses an edit still on its way: it opens once that has landed.
    if (await editLanded(store.snapshot().docId)) setDocumentExportFormat(format);
  };
  const saveDisabled = pendingShown || !hasFile || openFile.save.stage === "saving";
  // The header's Save stays on while a rendered edit finishes, so it doesn't
  // blink at each keystroke; a save pressed then waits for the edit (doWrite).
  const headerSaveDisabled = !hasFile || openFile.save.stage === "saving";
  const duplicateKey = commandShortcut("D", apple);
  // The file's actions: its tab's menu on a desktop, "..." on a phone.
  // A menu opened in an edit's first moments shows them on: each action that
  // needs the edit waits for it when chosen (editLanded, doWrite).
  const fileActions: MenuEntry[] = [
    ...(readOnly ? [] : [{ label: "Save", disabled: saveDisabled, onSelect: save }]),
    // Off while a rendered edit is finishing, as Save is, so the copy has it.
    ...(onDuplicate ? [{ label: "Duplicate", shortcut: duplicateKey.label, keyShortcuts: duplicateKey.aria, disabled: pendingShown, onSelect: onDuplicate }] : []),
    // Read-only, the file follows its saved copy by itself.
    ...(readOnly ? [] : [{ label: "Reload", disabled: pendingShown || !openFile.path, onSelect: () => void doReload(openFile) }]),
    { label: "Export", disabled: pendingShown, onSelect: () => void handleExport() },
    ...(isNote ? [
      { label: "Export to Notion", disabled: pendingShown, onSelect: () => void openDocumentExport('notion') },
      { label: "Export to Google Docs", disabled: pendingShown, onSelect: () => void openDocumentExport('google-docs') },
    ] : []),
    ...(isNote && !readOnly ? [{ label: "Format", disabled: pendingShown, onSelect: () => void handleFormat() }] : []),
    ...visibleRefs.map((ref) => ({ label: `${ref.label} → ${ref.path}`, onSelect: () => openPath(ref.path) })),
  ];

  return (
    <>
    <div className="wb-session">
      {componentHash && <LazyComponentTargetNotice key={componentHash + ':' + openFile.baseRevision} hash={componentHash} revision={openFile.baseRevision ?? ''} api={renderedApi} />}
      <FileHeader
        path={initial.path}
        active={active}
        navigation={navigation}
        view={isNote ? { value: view, views, names: "note", label: "Editor mode", onChange: switchMode, preload: preloadViews } : undefined}
        save={!readOnly && overallDirty ? { disabled: headerSaveDisabled, onSave: save } : null}
        actions={fileActions}
      />
      {/* The saved state and the last notice, for screen readers: Save and
          the tab's unsaved dot show it on screen. Each says only its own
          changes: the state when it changes, a notice once. */}
      {active && (
        <>
          <div className="sr-only" aria-live="polite">
            <span>{pendingShown ? "Finishing edit…" : overallDirty ? "Unsaved changes" : "Saved"}</span>
          </div>
          <div className="sr-only" aria-live="polite">
            {notice && <span>{notice}</span>}
          </div>
        </>
      )}
      {/* The note's error, in every view. The rendered view reports its errors
          here instead of in a banner of its own (errorBanner), so each shows once. */}
      {shownRenderError && (
        <Banner tone="danger" className="mt-2">
          Render error: {shownRenderError} Source is unchanged and remains editable.
        </Banner>
      )}
      {inSource && isNote && shownSourceError && !shownRenderError && (
        <Banner tone="danger" className="mt-2">
          Source check: {shownSourceError} Source is unchanged and remains editable.
        </Banner>
      )}
      {patchError && (
        <Banner
          role="alert"
          className="mt-2"
          action={<BannerAction onClick={() => setPatchError(null)}>Dismiss</BannerAction>}
        >
          Patch rejected: {patchError}
        </Banner>
      )}
      {conflict && (
        <Banner
          role="alert"
          className="mt-2"
          action={
            <span className="inline-flex flex-wrap gap-x-3">
              <BannerAction
                onClick={() =>
                  void adoptServerText(
                    conflict.currentContent,
                    conflict.currentRevision,
                    `Loaded the saved version of ${displayName}.`,
                  )
                }
              >
                Load the saved version
              </BannerAction>
              <BannerAction
                onClick={() => {
                  const t = saveTarget(openFile);
                  if (t) void doWrite(t, conflict.currentRevision, "Overwrote");
                }}
              >
                Overwrite with my version
              </BannerAction>
              <BannerAction onClick={() => setOpenFile((f) => clearSave(f))}>Keep editing</BannerAction>
            </span>
          }
        >
          Save conflict on {displayName}: it was saved elsewhere since you
          opened it. Your edits are intact; nothing was overwritten.
        </Banner>
      )}
      {openFile.serverChanged && (
        <Banner
          role="alert"
          className="mt-2"
          action={
            <span className="inline-flex flex-wrap gap-x-3">
              <BannerAction
                onClick={() =>
                  void adoptServerText(
                    openFile.serverChanged?.currentContent ?? "",
                    openFile.serverChanged?.currentRevision ?? "",
                    `Loaded the saved version of ${displayName}.`,
                  )
                }
              >
                Load the saved version
              </BannerAction>
              <BannerAction onClick={() => setOpenFile((f) => ({ ...f, serverChanged: null }))}>Keep editing mine</BannerAction>
            </span>
          }
        >
          {displayName} was changed elsewhere while you were editing. Your
          edits are intact.
        </Banner>
      )}

      {conflicted && onResolveConflict && (
        <ConflictBanner
          name={displayName}
          path={openFile.path ?? initial.path}
          client={client}
          compareAs={{ kind: "text", language: editorLanguageForPath(openFile.path ?? initial.path) }}
          noun="file"
          hasUnsavedEdits={() => store.snapshot().dirty}
          onResolveConflict={onResolveConflict}
          onNotice={setNotice}
        />
      )}

        {/* Source, Split or Rendered: both panes stay mounted, so the editor
        and the note keep their state when the view changes. */}
        <SplitPanes
          className="min-h-0 flex-1"
          show={!inRendered ? "start" : !inSource ? "end" : "both"}
          startSize="46.45%"
          aria-label="Resize the source and the rendered note"
          start={
          <div hidden={!inSource} className="wb-source-stage">
            <SourceEditor
              initialText={opening.content}
              documentText={snapshot.text}
              format={snapshot.format}
              documentId={snapshot.docId}
              workspacePaths={otherPaths}
              componentCatalog={componentState.catalog}
              editorLanguage={
                isNote ? undefined : editorLanguageForPath(displayName)
              }
              visible={active && inSource}
              renderError={shownRenderError ?? shownSourceError}
              onChange={handleSourceChange}
              onCursor={noCursor}
              readOnly={readOnly}
              comments={sourceComments}
              writeIn={isNote ? arrived : null}
              onShown={embedded ? sourceShown : undefined}
              onSave={sourceSave}
              apiRef={editorApi}
            />
          </div>
          }
          end={isNote && renderedEver && (
            <div hidden={!inRendered} className="wb-rendered-stage">
              {componentGate.kind === "ask" ? (
                <CustomCodeNotice files={componentGate.files} onRun={componentGate.run} onShowSource={() => switchMode("source")} />
              ) : null}
              <LazyRenderedEditor
                document={snapshot}
                active={active && inRendered}
                documentId={snapshot.docId}
                documentPath={initial.path} componentFileId={server?.id}
                documentEmbedHost={documentEmbeds?.host(initial.path)}
                onSave={save}
                imageResources={imageResources}
                imageDimensions={imageDimensions}
                onReadImage={readImageOriginal}
                onInsertImage={!readOnly && client.stageImage && client.projectId ? setImageRequest : undefined}
                componentEnvironment={shownComponents?.environment}
                componentError={shownComponents?.error}
                componentPending={asking || shownComponents?.pending}
                onHistory={handleHistory}
                onPendingChange={handleRenderedPending}
                onPatch={handlePatch}
                onError={handleRenderError}
                // Its errors show in the Render error banner above the views.
                errorBanner={false}
                typing={typing}
                resources={resourcePixels}
                allowedResourcePaths={allowedResourcePaths}
                availableResourcePaths={availableResourcePaths}
                onEditResource={handleEditResource}
                onOpenLink={handleOpenLink}
                readOnly={Boolean(readOnly)}
                comments={commentProps}
                writeIn={arrived}
                onShown={embedded ? renderedShown : undefined}
                onActivity={onActivity}
                place={renderedPlace}
                onPlaceShown={renderedPlaceShown}
                apiRef={renderedApi}
              />
            </div>
          )}
        />
      {client.projectId && <LazyImagePicker open={Boolean(imageRequest)} onOpenChange={open => { if (!open) setImageRequest(null); }}
        projectId={client.projectId} initialAlt={imageRequest?.initialAlt} images={imageEntries} files={requestedImageFiles}
        readImage={client.readImage} onChoose={choice => chooseImages([choice])} onChooseMany={chooseImages}
        importFromURL={client.persistenceKey.startsWith('["local"') ? undefined : async (url, signal) => {
          const { importProjectImageURL } = await import("../images/importURL");
          return importProjectImageURL(client.projectId!, url, signal);
        }} />}
    </div>
    {documentExportFormat && <LazyNotionExportDialog key={documentExportFormat} path={displayName} client={client} format={documentExportFormat} componentLinkRoot={client.persistenceKey.startsWith('["local"') ? null : notionProjectFileUrl(displayName)}
      capture={captureNotionSources} existingSnapshot={existingNotionSnapshot} projectFileUrl={notionProjectFileUrl}
      onClose={() => setDocumentExportFormat(null)} />}
    {/* A nested engine accepts its private port once. Keep that connection
        across the consent prompt; pending stops projection and clears edit
        authority until the checked environment is allowed to run. */}
    {embeddedViews.map(embed => <EmbeddedDocumentEditor
      key={embed.id}
      embed={embed}
      onViewPending={handleViewPending}
      document={snapshot}
      active={embed.active !== false}
      externalFrame={embed.frame}
      externalFrameScriptUrl={embed.frameScriptUrl}
      embeddedAncestors={embed.ancestors}
      documentEmbedHost={documentEmbeds?.host(initial.path)}
      documentId={snapshot.docId}
      documentPath={initial.path} componentFileId={server?.id}
      imageResources={imageResources}
      imageDimensions={imageDimensions}
      onReadImage={readImageOriginal}
      onInsertImage={!readOnly && client.stageImage && client.projectId ? setImageRequest : undefined}
      componentEnvironment={shownComponents?.environment}
      componentError={shownComponents?.error}
      componentPending={asking || shownComponents?.pending}
      onHistory={handleHistory}
      onPatch={handlePatch}
      onError={handleRenderError}
      errorBanner={false}
      typing={typing}
      resources={resourcePixels}
      allowedResourcePaths={allowedResourcePaths}
      availableResourcePaths={availableResourcePaths}
      onEditResource={handleEditResource}
      onOpenLink={handleOpenLink}
      readOnly={Boolean(readOnly) || blocked}
      onSave={save}
      onActivity={onActivity}
    />)}
    </>
  );
}

function conflictMessage(file: OpenFile, notice: string | null): string | null {
  if (file.save.stage === "conflict" || file.serverChanged) return `${file.path ?? "This document"} changed elsewhere. Open it separately to review the conflict.`;
  return notice && /^(?:Save failed:|Save conflict:|Could not save )/.test(notice) ? notice : null;
}

/** A mounted view shares its file's source buffer and undo history. */
function EmbeddedDocumentEditor({ embed, onViewPending, ...props }: Omit<ComponentProps<typeof LazyRenderedEditor>, "onPendingChange" | "onContentHeight"> & {
  embed: EmbeddedDocumentView;
  onViewPending: (id: string, pending: boolean) => void;
}) {
  const pending = useCallback((value: boolean) => onViewPending(embed.id, value), [embed.id, onViewPending]);
  const height = useCallback((value: number) => embed.onState({ height: value }), [embed]);
  useEffect(() => () => onViewPending(embed.id, false), [embed.id, onViewPending]);
  return <LazyRenderedEditor {...props} onPendingChange={pending} onContentHeight={height} />;
}
