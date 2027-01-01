import {LazyComponentTargetNotice} from '../component-links/LazyComponentTargetNotice';
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { EDITING_PAUSE_MS, type OperationSession, type ViewPlace } from "./operationSession";
import type { DocumentEmbedSessions, EmbeddedDocumentView } from "./documentEmbeds";
import { Banner, BannerAction, EDITOR_VIEWS, SplitPanes, commandShortcut, confirmAction, isApplePlatform, type EditorView, type MenuEntry } from "@/features/design-system";
import { FileHeader } from "./FileHeader";
import { recordFileSave } from "./nativeChrome";
import { FileStatusContext } from "./fileStatus";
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
import { hideGeneratedFiles } from "./folderTree";
import type { WriteIn } from "@/features/document/writeIn";
import { preloadRenderedEditor } from "./LazyRenderedEditor";
import { EmbeddedNoteView, NoteView, type LiveNoteProps } from "./NoteView";
import { embeddedStatus, LiveNotice, liveReadOnly, liveStatus } from "./LiveNotice";
import type { LiveHeaderNote } from "@/features/collaboration/ui/header";
import { placeKept } from "@/features/collaboration/kept";
import { useComponentText, useLiveComponents } from "./liveComponents";
import { useLiveNote } from "@/features/collaboration/useLiveNote";
import { liveImageName, useLiveImages } from "./useLiveImages";
import { liveKnown } from "@/features/collaboration/enabled";
import { useStays } from "@/lib/useStays";
import { useLiveReview } from "../suggestions/useLiveReview";
import { unsentHere } from "../suggestions/unsentHere";
import type { LiveTextView } from "@/features/collaboration/binding";
import type { TypedEdit } from "@/lib/documentStore";
import { codeOf } from "@/features/rendered/offer";
import { mergeText } from "../../../shared/text-merge";
import { sourceReplacement } from "../../../shared/sourceText";
import { createNoteStore } from "./noteStore";
import type { NotePlace, RenderedPatchOptions } from "../source/renderedHistory";
import type { headingOffset } from "../workspace/noteHeadings";
import { LocalConflictError } from "@/features/project-storage/fileStore";
import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import { settleChoice } from "./conflictChoice";
import type { DocumentConflict } from "./conflictWords";
import { ConflictBanner } from "./ConflictBanner";
import { newestWorkspace, type WorkspaceFileRef, type WorkspaceStore } from "./workspaceStore";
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
  keepEditing,
  kindForPath,
  markConflict,
  markSaved,
  withoutSavedCopy,
  markSaving,
  newUntitledNote,
  openWorkspaceFile,
  resolveSaveCompletion,
  saveTarget,
  type OpenFile,
} from "./session";
import { openedFile, resolveNoteLink } from "./noteLinks";
import { linkedId } from "../workspace/headingNames";
import { useSettledError, useTyping } from "@/lib/settledError";
import { LazyNotionExportDialog } from "@/features/exports/LazyNotionExportDialog";
import type { DocumentExportFormat } from "@/features/exports/NotionExportDialog";
import type { LocalReviewSession, LocalReviewSnapshot } from "../suggestions/session";
import type { SharedReviewPersistence } from "../suggestions/remote";
import { moduleLoader, useModule } from "@/lib/moduleLoader";
import type { StoredReviewDraft } from "../suggestions/storage";
import { LocalSuggestionsPanel, OriginalReviewDetails } from "../suggestions/LocalSuggestionsPanel";
import { downloadText } from "./download";
import { loadedClient } from "@/lib/supabase/client";

const reviewSessions = moduleLoader(() => import("../suggestions/session"));
const reviewRemotes = moduleLoader(() => import("../suggestions/remote"));

type Mode = EditorView;
const NO_REVIEW: LocalReviewSnapshot = { review: null, document: null, baseRevision: null, busy: false, keeping: false, kept: true, error: null, readUnavailable: false, durability: "browser", ready: true, loading: false, completedReview: null, sharedReview: null, displaced: [] };
const noReview = () => NO_REVIEW;
const noReviewSubscription = () => () => {};
const noProposal = () => null;
const KEPT_HERE = "Your suggestions that were not sent yet are kept in this browser. They come back as soon as the note is live again.";
/** A comment quotes the words it is about. */
const QUOTED = "These words are private until you save. In your comment others see them right away.";
/** A note goes live within this long after someone else wrote in it. */
const GOES_LIVE = 6_000;
/** Suggestions can arrive this long before the version of the file they were made on. */
const COMES_AFTER = 1_000;
/** Where the person was in a note opened again (TabFile.place), if that was in this view. */
const placeIn = (file: TabFile, view: ViewPlace["view"]) => (file.place?.view === view ? file.place.at : null);
/** What the link that opened a file names in it, such as a heading ("plan.md#goals"). */
export type LinkedPlace = { path: string; id: string };
/** Those already gone to: a note shown or opened again stays where the person is. */
const goneTo = new WeakSet<LinkedPlace>();
/** Suggestions only this editor has: the project does not have them yet, or there is no project to keep them. */
const heldSuggestions = (state: LocalReviewSnapshot | undefined): boolean =>
  Boolean(state?.review && (state.durability === "server" ? !state.kept : state.review.suggestions.length));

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
  linked = null,
  active,
  workspacePaths,
  hasOpenFile,
  filesLoading = false,
  onOpen,
  refreshList,
  onState,
  onNotice,
  onOperationSession,
  blocked = false,
  navigation,
  savedFile,
  server = null,
  syncConflict = null,
  onResolveConflict,
  onDeletedElsewhere,
  onDuplicate,
  readOnly: projectReadOnly = null,
  onActivity,
  phone,
  onReading,
  documentEmbeds,
  embeddedViews = [],
  replacementEpoch = 0,
}: {
  client: WorkspaceStore;
  localFileId?: string;
  initial: TabFile;
  componentHash?: string;
  /** The link last opened, when it was to a place in this file. */
  linked?: LinkedPlace | null;
  active: boolean;
  workspacePaths: readonly string[];
  hasOpenFile?: (path: string) => boolean;
  /** More of the project's files are still to come. */
  filesLoading?: boolean;
  /** `id`: what a link names in that file, such as a heading. */
  onOpen: (path: string, id?: string | null) => void;
  refreshList: () => Promise<void>;
  onState: (path: string, dirty: boolean, notice: string | null) => void;
  /** Says something above the open file, for a note shown inside it. */
  onNotice?: (notice: string) => void;
  onOperationSession?: (path: string, session: OperationSession | null) => void;
  blocked?: boolean;
  navigation?: ReactNode;
  /** A fresh listing retries a failed read even if the saved revision is unchanged. */
  savedFile?: WorkspaceFileRef;
  /** The server's id and version for the file (comments hang off the id), or null before it is on the server. */
  server?: { id: string; version: number } | null;
  /** What this file met on the server, when its sync stopped for a choice. */
  syncConflict?: DocumentConflict | null;
  /** `typingStopped`: the choice closed a field of the rendered note that was being typed in, which the person is told. */
  onResolveConflict?: (choice: ConflictChoice, typingStopped?: boolean) => Promise<ConflictResolution | void>;
  /** The version a choice took is a deletion: close this file. */
  onDeletedElsewhere?: () => void;
  /** Copies the file, as it is on screen, next to itself and opens the copy. Absent when read-only. */
  onDuplicate?: () => void;
  /** Why the project cannot be changed (a viewer, or an archived project), or null. The file is then shown, never edited or kept as a draft. */
  readOnly?: string | null;
  /** The person used the rendered note's frame (a key, a press, the wheel), which the page cannot see itself. */
  onActivity?: () => void;
  phone?: "reading" | "focus";
  onReading?: (action: "down" | "up" | "edit") => void;
  documentEmbeds?: DocumentEmbedSessions;
  embeddedViews?: readonly EmbeddedDocumentView[];
  /** Intentional source replacement, independent of which views are open. */
  replacementEpoch?: number;
}) {
  const savedRevision = savedFile?.revision;
  const conflicted = syncConflict !== null;
  const note = kindForPath(initial.path) === "note";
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
    return createNoteStore(store);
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
  // The ordinary store remains the sole authority for saves, drafts and exports.
  // Review source gets a separate identity and never enters that store on typing.
  const [ordinaryReview, setLocalReview] = useState<LocalReviewSession | null>(null);
  // Suggestions on live text have a session of their own (useLiveReview): the ordinary one is for the ordinary editor.
  const [isLive, setIsLive] = useState(false);
  const loadedReview = isLive ? null : ordinaryReview;
  /** This person suggests in the ordinary review: when the note goes live under them, that goes on. */
  const [suggests, setSuggests] = useState(false);
  /** Going live was tried and did not work, or not yet: the ordinary editor goes on. */
  const [stays, setStays] = useState(false);
  const [resume, setResume] = useState(false);
  const reviewFileIdentity = localFileId ?? null;
  const reviewImportInput = useRef<HTMLInputElement>(null);
  const [reviewTransferError, setReviewTransferError] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<{scope: string; fileId: string; path: string; draft: StoredReviewDraft} | null>(null);
  const transferred = transfer?.scope === client.persistenceKey && transfer.fileId === localFileId ? transfer : null;
  useEffect(() => {
    if (!active || !client.sharedReviews || !localFileId || kindForPath(initial.path) !== "note") return;
    let live = true;
    const scope = client.persistenceKey;
    void import("../suggestions/transfer").then(({loadTransferredReview}) => {
      const recovery = loadTransferredReview(scope, localFileId);
      if (live) setTransfer(recovery ? {scope, fileId: localFileId, ...recovery} : null);
    }).catch(() => { /* Browser storage can be unavailable while the shared review remains usable. */ });
    return () => { live = false; };
  }, [active, client, initial.path, localFileId]);
  const [showCompletedReview, setShowCompletedReview] = useState(false);
  const loadedSnapshot = useSyncExternalStore(loadedReview?.subscribe ?? noReviewSubscription, loadedReview?.snapshot ?? noReview);
  // In a note that is about to go live, someone who can write in it writes, although others suggest:
  // the ordinary review would make a suggestion of their first words, and leave them suggesting.
  const withheld = Boolean(loadedSnapshot.review) && !suggests && !projectReadOnly && (!stays || snapshot.dirty) && liveKnown(client.persistenceKey) === true;
  const localReview = withheld ? null : loadedReview;
  const reviewSnapshot = useMemo(() => withheld ? { ...loadedSnapshot, review: null, document: null } : loadedSnapshot, [loadedSnapshot, withheld]);
  const review = reviewSnapshot.review;
  // Review identities are separate from the canonical store's positive IDs.
  // Ordinary editing keeps its exact snapshot and identity.
  // Keeping a sidecar changes status, never the document sent to the renderer.
  const reviewDocument = useMemo(() => reviewSnapshot.document
    ? { ...reviewSnapshot.document, docId: -reviewSnapshot.document.docId } : null, [reviewSnapshot.document]);
  const reviewStale = Boolean(review?.suggestions.length && (localReview?.path !== initial.path || localReview?.scope !== client.persistenceKey ||
    localReview?.fileKey !== reviewFileIdentity || review.base !== store.snapshot().text || conflicted || openFile.serverChanged || blocked ||
    (reviewSnapshot.sharedReview && (reviewSnapshot.sharedReview.path !== initial.path || reviewSnapshot.sharedReview.file_id !== server?.id || reviewSnapshot.sharedReview.base_version !== server?.version))));
  // Where live editing is on, a note that others began to write in goes live in a moment, and its suggestions follow it.
  const staleShown = useStays(reviewStale, liveKnown(client.persistenceKey) ? GOES_LIVE : COMES_AFTER);
  const commenter = Boolean(client.sharedReviews?.commenter);
  const accessNotice = useContext(FileStatusContext).sync?.accessNotice;
  const reviewing = Boolean(review);
  const suggesting = heldSuggestions(reviewSnapshot);
  const savedReviewTarget = Boolean(savedRevision && savedRevision !== ARRIVING_REVISION);
  const reviewServerId = server?.id;
  const reviewServerVersion = server?.version;
  const supportsReview = savedReviewTarget && Boolean(localFileId && client.fileIdentity) && kindForPath(initial.path) === "note" &&
    (!client.sharedReviews || Boolean(client.projectId && reviewServerId && reviewServerVersion));
  // Load both independent chunks together. As with the source and rendered
  // editors, an import canceled by a full-page navigation retries on return.
  // Once requested by a visible note, finish the shared code load even if
  // another tab opens first. Its right-click actions still need to update.
  // Review data reads remain scoped to the active note below.
  const [reviewRequested, setReviewRequested] = useState(active && supportsReview);
  if (active && supportsReview && !reviewRequested) setReviewRequested(true);
  const sessionCode = useModule(reviewSessions, reviewRequested && supportsReview, active);
  const remoteCode = useModule(reviewRemotes, reviewRequested && supportsReview && Boolean(client.sharedReviews), active);
  const sessionModule = sessionCode.module, remoteModule = remoteCode.module;
  const reviewLoadError = active && supportsReview && (sessionCode.error || (client.sharedReviews && remoteCode.error));
  useEffect(() => {
    if (!supportsReview || !sessionModule || !localFileId || isLive) return;
    let remote: SharedReviewPersistence | undefined;
    if (client.sharedReviews) {
      if (!remoteModule || !client.projectId || !reviewServerId || !reviewServerVersion) return;
      remote = new remoteModule.SupabaseReviewRemote(loadedClient(), {
        projectId: client.projectId, fileId: reviewServerId, baseVersion: reviewServerVersion, userId: client.sharedReviews.userId,
      });
    }
    setLocalReview(current => {
      if (current?.scope === client.persistenceKey && current.path === initial.path && current.fileKey === localFileId && current.snapshot().review) return current;
      return new sessionModule.LocalReviewSession(client.persistenceKey, localFileId, initial.path, formatForFilename(initial.path), remote,
        () => store.snapshot().dirty || renderedPendingRef.current);
    });
  }, [supportsReview, sessionModule, remoteModule, client, initial.path, localFileId, reviewServerId, reviewServerVersion, isLive, store]);
  useEffect(() => () => ordinaryReview?.dispose(), [ordinaryReview]);
  const deferSharedReview = Boolean(client.sharedReviews && snapshot.dirty && !review);
  useEffect(() => {
    if (!active || !loadedReview || kindForPath(initial.path) !== "note") return;
    if (!client.sharedReviews) {
      if (!projectReadOnly) void loadedReview.restore();
      return;
    }
    if (deferSharedReview) return;
    // A review read belongs to the visible note. WebKit can refuse a new
    // cross-origin fetch after navigation begins, even while auth is resolving.
    let reads = new AbortController();
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const pause = () => {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
      reads.abort();
    };
    const reload = () => {
      if (!reads.signal.aborted && document.visibilityState !== "hidden") void loadedReview.refresh(reads.signal);
    };
    const resume = () => {
      if (reads.signal.aborted) reads = new AbortController();
      reload();
    };
    const visibility = () => { if (document.visibilityState === "hidden") pause(); else resume(); };
    reload();
    // A save publishes draft, file and sync notifications for the same change.
    // One refresh serves the burst while an explicit focus/online read stays immediate.
    const reloadSoon = () => {
      if (refreshTimer !== undefined || reads.signal.aborted) return;
      refreshTimer = setTimeout(() => { refreshTimer = undefined; reload(); }, 150);
    };
    const unsubscribe = client.subscribe(change => { if (change === "files") reloadSoon(); });
    // Suggestions can come with a new version of the note, and are about that one.
    const stopReviews = client.sharedReviews.subscribe?.(files => { void files.then(reloadSoon); });
    window.addEventListener("beforeunload", pause);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", resume);
    window.addEventListener("online", reload);
    window.addEventListener("focus", resume);
    return () => {
      pause();
      unsubscribe();
      stopReviews?.();
      window.removeEventListener("beforeunload", pause);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("online", reload);
      window.removeEventListener("focus", resume);
    };
  }, [active, client, initial.path, loadedReview, projectReadOnly, deferSharedReview]);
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
  const [patchError, setPatchError] = useState<string | null>(null);
  const [commentProblem, setCommentProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftFailure, setDraftFailure] = useState<string | null>(null);
  /** What a live note says above its text until it is put away. */
  const [fact, setFact] = useState<string | null>(null);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  const [documentExportFormat, setDocumentExportFormat] = useState<DocumentExportFormat | null>(null);
  const previewActive = (active && view !== "source") || embeddedViews.some(embed => embed.active !== false) || documentExportFormat !== null;
  // In a chat's panel a note takes a newer saved version (an agent's, say)
  // only while it is on screen and each view there has shown the text it
  // holds, so the views write in what that version added: a note behind
  // another tab takes it when it comes forward, and one opened to follow an
  // agent (TabFile.arriving) once its views have shown it empty (the editors
  // load on first use). A view not shown ARRIVAL_WAIT_MS after the note came
  // on screen is not waited for.
  const [shownViews, setShownViews] = useState({ source: false, rendered: false, waited: false });
  const viewsShown =
    (shownViews.source || (note && view === "rendered")) && (shownViews.rendered || !note || view === "source");
  useEffect(() => {
    if (!embedded || !active || viewsShown) return;
    const timer = window.setTimeout(() => setShownViews((shown) => ({ ...shown, waited: true })), ARRIVAL_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [active, viewsShown]);
  const sourceShown = useCallback(() => setShownViews((shown) => (shown.source ? shown : { ...shown, source: true })), []);
  const renderedShown = useCallback(() => setShownViews((shown) => (shown.rendered ? shown : { ...shown, rendered: true })), []);
  const holdBack = embedded && (!active || (!viewsShown && !shownViews.waited));

  const editorApi = useRef<SourceEditorApi | null>(null);
  const frozen = useRef(false);
  /** Live text the person could write in. What a rendered view sent before it heard that this ended is theirs, and goes in. */
  const takesLate = useRef(false);
  // A conflict choice is being stored (settleChoice): edits go on, and are kept once it is.
  const choosing = useRef(false);
  /** The save on its way, which tells whether it stored the file. */
  const savingRef = useRef<Promise<boolean> | null>(null);
  const pendingOperation = useRef(0);
  const storeSuggestions = useRef(async () => {});
  const checkingSaved = useRef(false);
  const composing = useRef(false);

  // A hosted note goes on to live text under its editors, once live editing is
  // on for its project (docs/live-notes.md). Until then `live.binding` and
  // `live.view` are null, and everything here is the ordinary editor.
  const hosted = note && Boolean(client.sharedReviews && client.projectId);
  const live = useLiveNote({
    client,
    path: initial.path,
    server,
    wanted: hosted && !holdBack && openFile.path !== null && openFile.baseRevision !== null && openFile.baseRevision !== ARRIVING_REVISION &&
      (active || embeddedViews.some(embed => embed.active !== false)),
    reads: Boolean(projectReadOnly),
    store,
    opening,
    base: openFile.baseRevision,
    busy: () => blocked || savingRef.current !== null || checkingSaved.current || choosing.current || composing.current || pendingOperation.current > 0 || (Boolean(localReview?.snapshot().review) && !localReview?.snapshot().kept),
    onSwitch: (to, revision) => {
      setOpenFile((file) => markSaved(file, initial.path, revision));
      setSnapshot(store.snapshot());
      setIsLive(to === "live");
      if (to === "live") {
        setResume(suggests && Boolean(localReview?.snapshot().review));
        setSuggests(false);
        setLocalReview(null);
        setFact(before => before === KEPT_HERE ? null : before);
      }
      else if (unsentSuggestions.current) setFact(liveKnown(client.persistenceKey) ? KEPT_HERE : "Live editing was turned off. Suggestions that were not sent yet are kept in this browser. They come back when it is on again.");
      setSaveFailure(null);
      setDraftFailure(null);
    },
    onStay: () => {
      setStays(true);
      if (!stays && server && unsentHere(client.persistenceKey, server.id)) setFact(before => before ?? KEPT_HERE);
    },
    storeSuggestions: () => storeSuggestions.current(),
  });
  const { binding, shown: liveShown } = live;
  /** Its text tells its changes: live text, or what was live until live editing was switched off. */
  const told = live.view !== null;
  const readOnly = projectReadOnly ?? liveReadOnly(liveShown);
  const canPropose = !accessNotice && (!readOnly || commenter);
  // The suggestions on live text. While this person suggests, `proposal` is the
  // text in their editors, and the note goes on in `store` with everyone's writing.
  const liveReview = useLiveReview({ active, binding, client, fileId: binding?.fileId, format: snapshot.format, canDecide: !projectReadOnly, resume,
    showUnsent: liveShown?.state === "no-access",
    canPropose: canPropose && liveShown?.state !== "no-access" && liveShown?.state !== "archived" });
  // A role change can arrive mid-word. End the edit before the next keys
  // would be published as a suggestion. A new press in the note starts one.
  const sessionElement = useRef<HTMLDivElement>(null);
  const wasCommenter = useRef(commenter);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (binding && active && commenter && !wasCommenter.current && focused instanceof HTMLElement && sessionElement.current?.contains(focused)) {
      focused.blur();
    }
    wasCommenter.current = commenter;
  }, [active, binding, commenter]);
  const proposal = liveReview?.proposal ?? null;
  const liveReviewOpen = liveReview?.open;
  if (resume && proposal) setResume(false);
  const proposed = useSyncExternalStore(proposal?.subscribe ?? noReviewSubscription, proposal ? liveReview!.open.document : noProposal);
  const viewDocument = proposed ?? reviewDocument ?? snapshot;
  const shownRenderError = useSettledError(renderError?.message ?? null, typing, renderError?.text === viewDocument.text);
  const shownSourceError = useSettledError(sourceError?.message ?? null, typing, sourceError?.text === viewDocument.text);
  const editorReadOnly = ((review || proposal) && commenter && liveShown?.state !== "no-access" && liveShown?.state !== "archived" ? null : readOnly) ?? (reviewSnapshot.busy ? "Finishing the suggestion decision." : resume && binding && !liveReview ? "Opening your suggestions." : null);
  const dirty = liveShown ? liveShown.dirty : snapshot.dirty;
  // Someone else changed the note's code since this person last allowed it to
  // run: from then on it is not theirs to run without a question.
  const [othersCode, setOthersCode] = useState(false);
  const editedAt = useRef(0);
  const proposalRef = useRef(proposal);
  const unsentSuggestions = useRef(false);
  const suggestionsKept = liveReview?.shown.kept ?? true;
  // Read once the note is the ordinary editor's again, and before this says that nothing waits.
  useLayoutEffect(() => { if (liveReview) unsentSuggestions.current = !suggestionsKept; }, [liveReview, suggestionsKept]);
  useLayoutEffect(() => { storeSuggestions.current = async () => liveReviewOpen?.flush(); }, [liveReviewOpen]);
  useLayoutEffect(() => store.subscribe((change) => {
    const { origin, before, state } = change;
    // While this person suggests, the editors show the text with suggestions, which takes the note's changes in by itself.
    if (origin !== "source" && !proposalRef.current) editorApi.current?.applyOutside(change.changes, before, state.text, change.selection, origin === "remote");
    if (origin === "remote" || origin === "replace") {
      if (codeOf(before) !== codeOf(state.text)) setOthersCode(true);
      // Half a word of theirs is no error to show yet.
      typed();
    } else editedAt.current = performance.now();
    setSnapshot(state);
  }), [store, typed]);
  useLayoutEffect(() => {
    proposalRef.current = proposal;
    // Suggested code asks before it runs, as someone else's does in the note.
    if (proposal && codeOf(proposal.snapshot().text) !== codeOf(store.snapshot().text)) setOthersCode(true);
    return proposal?.subscribe(({ origin, before, changes, state, selection }) => {
      if (origin !== "source") editorApi.current?.applyOutside(changes, before, state.text, selection, origin === "remote");
      if (origin !== "remote") return;
      if (codeOf(before) !== codeOf(state.text)) setOthersCode(true);
      typed();
    });
  }, [proposal, store, typed]);

  const [componentGeneration, setComponentGeneration] = useState(0);
  const loadComponentSource = useCallback(async (path: string) => {
    const file = await client.read(path);
    return savedComponentSource({ ...file, revision: file.revision ?? "" });
  }, [client]);
  // A module saved in another tab, or brought in by sync, rebuilds the components.
  // Unsaved edits (a draft's text, or a draft that starts or ends) never change a saved module.
  const subscribeToStore = useCallback((listener: () => void) => client.subscribe((change) => { if (change === "files") listener(); }), [client]);
  // Typing in the rendered view, here or where the note is embedded, compiles
  // its components once it pauses, whether or not a save came between: a save
  // leaves the text as it is. Another copy on screen would wait for them to
  // show the edit.
  const renderedViews = (active && view !== "source" ? 1 : 0) + embeddedViews.filter(embed => embed.active !== false).length;
  const shownByRendered = renderedEdit !== null && renderedEdit.docId === viewDocument.docId && renderedEdit.revision === viewDocument.revision &&
    renderedEdit.text === viewDocument.text && renderedViews < 2;
  const [componentsFailed, setComponentsFailed] = useState(false);
  const componentText = useComponentText(viewDocument.text, told && !reviewing && viewDocument.format === 'mdx', componentsFailed);
  const componentState = useComponentEnvironment(componentText, viewDocument.format === 'mdx' && (active || previewActive), loadComponentSource, componentGeneration, subscribeToStore, viewDocument.docId, shownByRendered || told);
  if (componentsFailed !== (componentState.error !== undefined)) setComponentsFailed(componentState.error !== undefined);
  // In a project shared with the person, custom components run only once they choose to.
  const customCode = useCustomCodePolicy();
  const componentGate = useCustomCodeGate(customCode, openFile.path ?? initial.path, componentState, !review && (told ? !othersCode : snapshot.dirty), viewDocument.docId);
  const shownComponents = componentGate.kind === "open" ? componentGate.components : null;
  const checkedComponents = shownComponents && !shownComponents.pending && !shownComponents.error && componentState.environment === shownComponents.environment
    ? shownComponents.environment ?? null : null;
  const liveComponents = useLiveComponents(told && !reviewing, `${viewDocument.docId}:${componentGeneration}`, componentText, checkedComponents, componentState.error,
    componentGate.kind === "ask" || Boolean(componentState.pending));
  if (othersCode && checkedComponents && codeOf(checkedComponents.source) === codeOf(viewDocument.text)) setOthersCode(false);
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
      const own = mayReferenceImages(viewDocument.text) ? viewDocument.text : "";
      const refs = await parseImageReferences(own, viewDocument.format, initial.path, JSON.parse(imageModuleSources));
      const key = JSON.stringify(refs.map((ref) => [ref.key, ref.path]));
      const read = imagesRead.current;
      if (!live || (read?.client === client && read.key === key && read.generation === imageGeneration)) return;
      const sameOwner = imageOwner.current.client === client && imageOwner.current.identity === viewDocument.docId;
      if (!sameOwner) {
        documentImageCache.current.clear();
        imageAssetIds.current.clear();
        imageOwner.current = {client, identity:viewDocument.docId};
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
        if (live && imageOwner.current.client === client && imageOwner.current.identity === viewDocument.docId) {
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
          const assetId = file.asset.id;
          dimensions[ref.key] = {width:file.asset.width,height:file.asset.height};
          showDimensions();
          // An immutable identity change removes the old pixels before waiting
          // for its replacement; other validated, ready images stay in place.
          if (assetIds.get(ref.key) !== assetId) remove(ref.key);
          if (pixels[ref.key]) return;
          let pending = loaded.get(assetId);
          if (!pending) {
            const cached = documentImageCache.current.get(assetId);
            pending = cached ? Promise.resolve(cached) : (async () => {
              try { return await documentImage(await client.readImage!(ref.path, false, controller.signal, assetId), controller.signal); }
              catch {
                controller.signal.throwIfAborted();
                return documentImage(await client.readImage!(ref.path, true, controller.signal, assetId), controller.signal);
              }
            })();
            loaded.set(assetId, pending);
          }
          let image = await pending;
          if (!live || pixels[ref.key]) return;
          if (total + image.dataURL.length > 20 * 1024 * 1024) {
            image = await documentImage(await client.readImage!(ref.path, true, controller.signal, assetId), controller.signal);
          }
          if (!live || pixels[ref.key] || total + image.dataURL.length > 20 * 1024 * 1024) return;
          total += image.dataURL.length;
          documentImageCache.current.set(assetId, image);
          assetIds.set(ref.key, assetId);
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
      // Source that does not parse yet says nothing about its pictures: the
      // note's last ones stay, and only another note's go.
      if (imageOwner.current.client !== client || imageOwner.current.identity !== viewDocument.docId) show(NO_IMAGES);
    });
    return () => { live = false; controller.abort(); };
  }, [previewActive, client, initial.path, viewDocument.docId, viewDocument.text, viewDocument.format, imageModuleSources, imageGeneration]);
  const readImageOriginal = useCallback(async (key: string): Promise<ImagePreview> => {
    if (!client.readImage) throw new Error("Image viewing is unavailable.");
    const shownAssetId = imageAssetIds.current.get(key);
    if (!shownAssetId) throw new Error("The image is unavailable.");
    const [{ parseImageReferences }, { imageDataURL }] = await Promise.all([import("../images/references"), import("../images/types")]);
    const current = localReview?.snapshot().document ?? store.snapshot();
    const refs = await parseImageReferences(current.text, current.format, initial.path, JSON.parse(imageModuleSources));
    const ref = refs.find(ref => ref.key === key);
    if (!ref) throw new Error("This image is no longer in the document.");
    const file = await client.read(ref.path);
    if (file.kind !== "image" || !file.asset) throw new Error("The image is unavailable.");
    if (file.asset.id !== shownAssetId) throw new Error("The image changed. Open it again.");
    const blob = await client.readImage(ref.path, false, undefined, shownAssetId);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if ((await client.read(ref.path)).asset?.id !== shownAssetId || imageAssetIds.current.get(key) !== shownAssetId)
      throw new Error("The image changed. Open it again.");
    return { dataURL: imageDataURL(bytes, file.asset.media_type), width: file.asset.width, height: file.asset.height };
  }, [client, initial.path, imageModuleSources, localReview, store]);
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
          const named = image.name.normalize("NFC").replace(/\.[^.]+$/, "").replace(/[\\/:\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").slice(0, 100) || "image";
          const stem = binding ? liveImageName(named, image.asset.id) : named;
          const extension = imageExtension(image.asset.media_type);
          let path = `images/${stem}.${extension}`, number = 2;
          while (taken.has(path)) path = `images/${stem}-${number++}.${extension}`;
          taken.add(path);
          let originalPath = image.originalPath;
          if (image.original && !originalPath) {
            const original = image.original;
            const originalNamed = original.name.normalize("NFC").replace(/\.[^.]+$/, "").replace(/[\\/:\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").slice(0, 100) || "original";
            const originalStem = binding ? liveImageName(originalNamed, original.asset.id) : originalNamed;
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
        } else {
          const file = await client.read(choice.existing.path);
          if (file.kind !== "image" || !file.asset) throw new Error("Choose an image from this project.");
          if (file.asset.id !== choice.existing.assetId) throw new Error("The selected image changed. Choose it again.");
          selected.push({ path: choice.existing.path, alt: choice.alt, ...(choice.caption ? { caption: choice.caption } : {}) });
        }
      }
      if (!selected.length || !await imageRequest.commit(selected)) throw new Error("The document changed while choosing images. Insert them again at the new position.");
      committed = true;
      await persistDraft();
      await storeLiveImages();
      await refreshList();
    } catch (error) {
      // A rejected insertion never leaves new image files in the explorer.
      if (!committed) for (const path of staged) await client.discardLocalDraft(path);
      throw error;
    }
  };

  // Text that is not an edit is never kept as a draft: an arriving note's
  // empty start, or a clean saved copy while a newer one waits to be taken
  // (below; in a chat's panel, while the note is not on screen). As a draft
  // it would undo that newer copy.
  const notAnEdit = useCallback(
    (dirty: boolean) => isStaleCleanDraft(dirty, openFile.baseRevision, savedRevision),
    [openFile.baseRevision, savedRevision],
  );
  useEffect(() => { if (!told) editedAt.current = performance.now(); }, [snapshot.text, told]);
  useEffect(() => {
    // Live text is kept on this device by itself, also while the note is not on it yet.
    if (binding || (initial.live && snapshot.text === initial.content) || frozen.current || choosing.current || readOnly || notAnEdit(snapshot.dirty)) return;
    let alive = true;
    void client.persistDrafts([{ path: initial.path, content: snapshot.text, baseRevision: openFile.baseRevision }]).then(() => {
      if (alive) setDraftFailure(null);
    }, (error: unknown) => {
      if (alive) setDraftFailure(error instanceof Error ? error.message : String(error));
    });
    return () => { alive = false; };
  }, [binding, client, initial.content, initial.live, initial.path, notAnEdit, openFile.baseRevision, readOnly, snapshot.dirty, snapshot.text]);
  const renderedApi = useRef<RenderedEditorApi | null>(null);
  const renderedText = useRef<LiveTextView | null>(null);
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
  // (NotePlace). The view Split adds only comes to the same text: the keyboard
  // stays in the one already there. Source shows once Rendered has said where it is; Rendered
  // shows Source's place once it has the note's current text.
  // A note that followed a move made elsewhere opens where they were.
  const [renderedPlace, setRenderedPlace] = useState<NotePlace | null>(() => placeIn(opening, "rendered"));
  const renderedPlaceShown = useCallback(() => setRenderedPlace(null), []);
  const sourcePlace = useRef<NotePlace | null>(placeIn(opening, "source"));
  const shownView = useRef(view);
  useLayoutEffect(() => {
    shownView.current = view;
  }, [view]);
  const placeAsked = useRef(0);
  const showMode = useCallback((next: Mode) => {
    const asked = ++placeAsked.current;
    const from = shownView.current;
    const beside = (place: NotePlace | null): NotePlace | null =>
      next === "split" && place && "selection" in place ? { top: Math.min(place.selection.anchor, place.selection.head) } : place;
    const inSource = from === "source" && next !== "source" ? beside(editorApi.current?.place() ?? null) : null;
    // Source not used since a link opened the note at a heading: Rendered opens there too.
    setRenderedPlace((linked) => (from === "source" ? inSource ?? linked : null));
    const show = (place: NotePlace | null) => {
      sourcePlace.current = beside(place);
      setMode(next);
    };
    const rendered = renderedApi.current;
    if (from !== "rendered" || next === "rendered" || !rendered) {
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
  // Source takes the place from Rendered once it shows, and a note opened again its own.
  useEffect(() => {
    const place = sourcePlace.current;
    sourcePlace.current = null;
    if (place && view !== "rendered") editorApi.current?.showPlace(place);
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
  const handleDiagramPending = useCallback((pending: boolean) => handleViewPending("diagram", pending), [handleViewPending]);
  const handleRenderedPending = useCallback((pending: boolean) => handleViewPending("standalone", pending), [handleViewPending]);
  /** The open file as of the latest render or save: a save that waited for another goes on from the version that one made. */
  const fileNow = useRef(openFile);
  useLayoutEffect(() => { fileNow.current = openFile; }, [openFile]);
  // Live text is not a file being moved or saved: what is typed meanwhile goes in like any other edit.
  const locked = (blocked && !binding) || (proposal ? editorReadOnly !== null : Boolean(readOnly && !(review && commenter)));
  useLayoutEffect(() => {
    frozen.current = locked;
    takesLate.current = binding !== null && (!locked || takesLate.current);
  }, [binding, locked]);
  const persistDraft = useCallback(async () => {
    if (binding) return binding.keep();
    if (readOnly || notAnEdit(store.snapshot().dirty)) return;
    await client.persistDrafts([{ path: initial.path, content: store.snapshot().text, baseRevision: openFile.baseRevision }]);
  }, [binding, client, initial.path, notAnEdit, openFile.baseRevision, readOnly, store]);
  // As of the latest render, for a choice that outlives the render it began in.
  const keepDraft = useRef(persistDraft);
  useLayoutEffect(() => { keepDraft.current = persistDraft; }, [persistDraft]);
  /** Suggestions that are nowhere but on this page: the browser could not keep them. */
  const heldLive = useCallback(() => {
    const now = liveReviewOpen?.review.snapshot();
    return Boolean(now && !now.kept && !now.safe);
  }, [liveReviewOpen]);
  useLayoutEffect(() => {
    onOperationSession?.(initial.path, {
      state: () => ({live:binding !== null, draft:binding !== null && binding.shown.snapshot().draft, dirty:store.snapshot().dirty || heldSuggestions(localReview?.snapshot()), suggesting:heldSuggestions(localReview?.snapshot()) || heldLive(), pending:renderedPendingRef.current || pendingOperation.current > 0 || Boolean(localReview?.snapshot().busy),
          choosing:choosing.current, editing:performance.now() - editedAt.current < EDITING_PAUSE_MS, saving:savingRef.current !== null || openFile.save.stage === "saving",
          reconciled:binding !== null || openFile.baseRevision !== null && openFile.save.stage !== "conflict" && openFile.serverChanged === null}),
      freeze: () => { if (!binding) frozen.current = true; },
      release: () => { frozen.current = locked; },
      persistDraft,
      version: binding ? () => binding.version() : undefined,
      text: binding ? () => store.snapshot().text : undefined,
      followMove: binding ? async (moves) => (await import("./privateLinks")).followMoveInPrivateText(binding, store, initial.path, moves) : undefined,
      whenEditFinished: () =>
        renderedPendingRef.current ? new Promise<void>((resolve) => { editWaiters.current.push(resolve); }) : Promise.resolve(),
      place: async () => {
        const keyboard = document.activeElement?.closest(".wb-rendered-stage") ? "rendered" : document.activeElement?.closest(".wb-source-stage") ? "source" : null;
        const shown = keyboard ?? (shownView.current === "source" ? "source" : "rendered");
        const at = shown === "rendered" ? await renderedApi.current?.place() : editorApi.current?.place();
        if (!at) return null;
        return { view: shown, at: keyboard || "top" in at ? at : { top: at.selection.head } };
      },
      becomeUnsaved: () => {
        setOpenFile((file) => withoutSavedCopy(file, initial.path));
        setSnapshot(store.markSaved(""));
      },
    });
    return () => onOperationSession?.(initial.path,null);
  }, [binding,heldLive,initial.path,localReview,locked,onOperationSession,openFile,persistDraft,store,suggesting]);

  const displayName = openFile.path ?? openFile.pendingName ?? "No file open";
  const isNote = openFile.kind === "note";
  const hasFile = saveTarget(openFile) !== null;
  const refs = useMemo(() => parseSourceRefs(viewDocument.text), [viewDocument.text]);
  const visibleRefs = useMemo(
    () => refs.filter((ref) => ref.path !== openFile.path),
    [refs, openFile.path],
  );
  // The paths the rendered views offer and allow, the same arrays while the
  // paths are the same: a new array posts them to the note frame again.
  const allowedPathsKey = JSON.stringify(refs.map((ref) => ref.path));
  const allowedResourcePaths = useMemo<readonly string[]>(() => JSON.parse(allowedPathsKey), [allowedPathsKey]);
  const availableResourcePaths = useMemo(
    // As the file tree shows them: a diagram's generated drawing belongs to the diagram.
    () => hideGeneratedFiles(workspacePaths).filter((path) => /\.(?:excalidraw(?:\.md)?|d2)$/.test(path) || (path !== initial.path && isDocumentPath(path))),
    [initial.path, workspacePaths],
  );
  const otherPaths = useMemo(() => workspacePaths.filter((path) => path !== initial.path), [initial.path, workspacePaths]);
  const ownDirty = dirty || pendingShown || Boolean(review && !reviewSnapshot.kept);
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

  // Live text is on this device and on its way: leaving asks only when it is not.
  const holdsPage = binding ? pendingShown || Boolean(liveReview && !liveReview.shown.kept && !liveReview.shown.safe) : overallDirty;
  useEffect(() => {
    if (!binding) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => { if (binding.atRisk()) event.preventDefault(); };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [binding]);
  useEffect(() => {
    if (!holdsPage) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [holdsPage]);

  const resetEditorMessages = useCallback(() => {
    setRenderError(null);
    setSourceError(null);
    setPatchError(null);
    setCommentProblem(null);
    setNotice(null);
    setReviewTransferError(null);
  }, []);

  const openPath = useCallback(
    (path: string, id?: string | null) => {
      onOpen(path, id);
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
    const reusable = previous?.client === client && previous.identity === viewDocument.docId && previous.presentation === presentDiagram ? previous : null;
    const paths = new Set(targets.map(target => target.path));
    const pixels: Record<string, string> = reusable ? Object.fromEntries(Object.entries(reusable.pixels).filter(([path]) => paths.has(path))) : {};
    const sources = new Map(reusable ? [...reusable.sources].filter(([path]) => paths.has(path)) : []);
    const publish = () => {
      if (controller.signal.aborted) return;
      readyResources.current = {client,identity:viewDocument.docId,presentation:presentDiagram,pixels:{...pixels},sources:new Map(sources)};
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
  }, [previewActive, client, isNote, presentDiagram, resourceTargetsKey, viewDocument.docId, imageGeneration]);

  const handleSourceChange = useCallback(
    (text: string, patches?: SourcePatch[], edit?: TypedEdit) => {
      if (frozen.current || localReview?.snapshot().busy) return;
      // Text that arrived (a rendered edit, an agent's save, a reload) is in the store already.
      const target = proposal ?? store;
      if (text === (localReview?.snapshot().document?.text ?? target.snapshot().text)) return;
      // What was typed is kept before anything on screen hears of it.
      let problem: string | null = null;
      try {
        if (localReview?.snapshot().review) {
          localReview.changeSource(text, patches);
          setSuggests(true);
        } else {
          const next = target.setText(text, patches, edit);
          if (!store.tells()) setSnapshot(next);
        }
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
        // The editor is in the middle of telling: it takes the text back in a moment.
        if (store.tells()) queueMicrotask(() => {
          const now = target.snapshot().text;
          editorApi.current?.applyOutside([sourceReplacement(text, now)], text, now, edit?.before);
        });
      }
      typed();
      setPatchError(problem);
    },
    [localReview, proposal, store, typed],
  );

  const handlePatch = useCallback(
    (
      revision: number,
      patches: SourcePatch[],
      options?: RenderedPatchOptions,
    ) => {
      if (frozen.current || localReview?.snapshot().busy) return false;
      try {
        if (!editorApi.current) throw new Error("Source editor is not ready.");
        let next: StoreState | null = null;
        if (localReview?.snapshot().review) {
          localReview.applyPatches(revision, patches);
          setSuggests(true);
        } else next = (proposal ?? store).applyPatches(revision, patches);
        // Text that tells its changes has shown this one in Source already.
        if (next && store.tells()) return true;
        editorApi.current.applyExternalPatches(patches, options);
        setPatchError(null);
        if (next) setSnapshot(next);
        // Typing in the rendered view (a transaction, in an undo group) is
        // shown by that view already; its other edits show once projected.
        if (options?.group !== undefined && !options.unshown) setRenderedEdit(localReview?.snapshot().document ?? next);
        return true;
      } catch (error) {
        setPatchError(error instanceof Error ? error.message : String(error));
        return false;
      }
    },
    [localReview, proposal, store],
  );

  /** An edit made in a rendered view of text that others change too: the view knows where it belongs in the text now. */
  const handleViewPatch = useCallback((view: LiveTextView, revision: number, patches: SourcePatch[], options?: RenderedPatchOptions) => {
    if (frozen.current && !takesLate.current) return false;
    try {
      view.patch(revision, patches, options);
      setPatchError(null);
      return true;
    } catch (error) {
      setPatchError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, []);
  const historyOwner = useCallback((direction: "undo" | "redo") =>
    frozen.current || localReview?.snapshot().review ? null : proposal ? proposal.history(direction) : store.history(direction), [localReview, proposal, store]);
  const handleComposing = useCallback((on: boolean) => {
    composing.current = on;
    binding?.holdIncoming(on);
    liveReviewOpen?.composing(on);
  }, [binding, liveReviewOpen]);

  const handleHistory = useCallback((direction: "undo" | "redo") => {
    if (frozen.current || localReview?.snapshot().busy) throw new Error("This session is waiting for an operation to finish.");
    if (!editorApi.current) throw new Error("Source editor is not ready.");
    return editorApi.current.history(direction);
  }, [localReview]);

  const handleRenderError = useCallback((message: string | null) => {
    setRenderError(message === null ? null : { text: localReview?.snapshot().document?.text ?? (proposal ?? store).snapshot().text, message });
  }, [localReview, proposal, store]);

  const editDiagram = !active || locked || review || !hasOpenFile || !client.keepDiagramDraft ||
    window.document.documentElement.dataset.nativeCanvas !== "1" ? undefined : async (path: string) => {
    if (!path.endsWith(".d2") || !workspacePaths.includes(path) || hasOpenFile(path)) {
      throw new Error("Open this diagram separately to continue an existing session.")
    }
    const file = await client.read(path)
    if (file.conflict || !file.revision || !file.localId || file.savedContent === null) {
      throw new Error("Open the diagram separately to review its source.")
    }
    const before = { ...file, revision: file.revision }
    return { text: before.content, finish: async (content: string) => {
      const preview = await diagramSvgForWorkspace(content, path, client, presentDiagram)
      if (hasOpenFile(path) || !client.keepDiagramDraft) throw new Error("This diagram is already open.")
      await client.keepDiagramDraft(before, content)
      return preview
    } }
  }

  const handleEditResource = useCallback(
    (path: string) => {
      void openPath(path);
    },
    [openPath],
  );

  // A link clicked in the rendered note: a project file opens in a tab, a web
  // page in a new browser tab, which in a chat's panel the chat opens.
  const returningFromLink = useRef(false);
  const handleOpenLink = useCallback(
    (href: string) => {
      const link = resolveNoteLink(href, initial.path);
      if (link.kind === "web") {
        if (embedded) openInNewTab(link.url);
        else window.open(link.url, "_blank", "noopener,noreferrer");
        return;
      }
      const say = active || !onNotice ? setNotice : onNotice;
      // The note goes to its own headings itself, and asks only for one it does not have.
      if (href.startsWith("#")) say(`There's no heading ${href} in this note.`);
      if (link.kind !== "file") return;
      const file = openedFile(href, initial.path, (path) => workspacePaths.includes(path));
      if (file) {
        returningFromLink.current = active && file.path !== initial.path && shownView.current !== "source";
        openPath(file.path, linkedId(href));
      } else say(`There's no ${link.path} in this project.`);
    },
    [initial.path, workspacePaths, openPath, active, onNotice],
  );

  // When returning from an internal link, ask the visible editor for its
  // current caret. Its positions may have moved while the tab was hidden.
  useEffect(() => {
    if (!active || !returningFromLink.current) return;
    returningFromLink.current = false;
    if (view === "source" || (linked && !goneTo.has(linked))) return;
    let cancelled = false;
    const cancel = () => { cancelled = true; };
    window.addEventListener("pointerdown", cancel, true);
    window.addEventListener("keydown", cancel, true);
    void renderedApi.current?.place().then((place) => {
      if (!cancelled && place && "selection" in place) setRenderedPlace(place);
    });
    return () => {
      cancel();
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("keydown", cancel, true);
    };
  }, [active, linked, view]);

  // A link to a heading of this note goes there in each view, as a view switch goes to the person's place.
  const goToHeading = useEffectEvent((offsetOf: typeof headingOffset, id: string) => {
    const top = offsetOf(viewDocument.text, viewDocument.format, id);
    if (top === null) {
      setNotice(`There's no heading #${id} in this note.`);
      return;
    }
    setRenderedPlace({ top });
    if (view !== "rendered") editorApi.current?.showPlace({ top });
  });
  useEffect(() => {
    if (!linked || !active || !isNote || goneTo.has(linked)) return;
    goneTo.add(linked);
    void import("../workspace/noteHeadings").then(
      (headings) => goToHeading(headings.headingOffset, linked.id),
      () => {}, // Not downloaded, and offline: the note stays at its top.
    );
  }, [linked, active, isNote]);

  // Notes compile-check while Source shows (same pipeline as Rendered): its
  // banner and marks are all that show the result, and Rendered reports its
  // own errors. Hidden, nothing is compiled here. The result Source showed
  // stays until the text changes while it is hidden, so a tab comes back
  // with its banner instead of being pushed down by it a moment later.
  const checkedSource = isNote && active && view !== "rendered" ? viewDocument.text : null;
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
      if (check.hidden === null) check.hidden = viewDocument.text;
      else if (check.text !== null && check.hidden !== viewDocument.text) {
        check.text = null;
        setSourceError(null);
      }
      return;
    }
    check.hidden = null;
    if (check.text === checkedSource && check.format === viewDocument.format) return;
    const format = viewDocument.format;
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
  }, [checkedSource, isNote, viewDocument.format, viewDocument.text]);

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
    // A live note's view goes on with the code it had.
    if (asking && !told) {
      pendingViews.current.clear();
      handleRenderedPending(false);
    }
  }, [asking, handleRenderedPending, told]);

  const apple = useMemo(() => isApplePlatform(), []);

  /** Shows a passage of the text on screen in the views that have it, marked for a moment. */
  const revealShown = (mark: { from: number; to: number }, focus: boolean) => {
    const sourceShown = view !== "rendered" || !isNote;
    if (sourceShown) editorApi.current?.revealRange(mark.from, mark.to, focus);
    // The rendered view of a live note can be a moment behind the text the mark is in.
    const inView = (offset: number) => renderedText.current?.toShown(offset) ?? offset;
    if (isNote && view !== "source") renderedApi.current?.revealRange(inView(mark.from), inView(mark.to), focus && !sourceShown);
  };
  /** The same for a passage of the note itself, also while the text on screen has suggestions in it. */
  const revealPassage = (mark: { from: number; to: number }, focus: boolean) =>
    revealShown(proposal && liveReview ? { from: liveReview.onScreen(mark.from, "start"), to: liveReview.onScreen(mark.to, "end") } : mark, focus);

  // The note's comments: the panel's file while it is on screen, and the
  // commented text both views mark. The panel shows a thread's text in the
  // views on screen; the source takes the keyboard, or the note on its own.
  const noteComments = useNoteComments({
    path: initial.path,
    server,
    active,
    text: snapshot.text,
    live: binding !== null,
    onReveal: (mark, focus) => {
      if (review) { setNotice("Return to editing to locate comments in accepted text."); return; }
      revealPassage(mark, focus);
    },
  });
  const { marks: commentMarks, marksSource: commentSource, canComment, offline: commentsOffline, attaching: commentAttaching, open: openComment, comment } = noteComments;
  const onComment = useCallback((request: NoteCommentRequest, source: string) => {
    let asked = request, text = source;
    if (proposal && liveReview) {
      const place = liveReview.inNote(request.kind === "text" ? request : { from: request.offset, to: request.offset }, source);
      if (!place) {
        setCommentProblem(null);
        setFact("Some of this text is only a suggestion, so a comment cannot stay with it yet. Select words that are in the note, or comment once the suggestion is accepted.");
        return;
      }
      text = place.source;
      asked = request.kind === "text" ? { ...request, from: place.from, to: place.to } : { ...request, offset: place.from };
    }
    const problem = comment(asked, text);
    setCommentProblem(problem);
    if (!problem && liveShown?.draft && asked.kind === "text") {
      const words = text.slice(asked.from, asked.to).trim();
      void client.read(initial.path).then(({ savedContent }) => {
        if (!savedContent?.includes(words)) setFact(QUOTED);
      }).catch(() => {});
    }
  }, [client, comment, initial.path, liveReview, liveShown?.draft, proposal]);
  if (fact === QUOTED && !liveShown?.draft) setFact(null);
  const { marks: textMarks, source: textSource } = useMemo(
    () => liveReview?.marks(commentMarks, commentSource) ?? { marks: commentMarks, source: commentSource }, [commentMarks, commentSource, liveReview]);
  const chooseSuggestion = liveReview?.choose;
  const openMark = useCallback((id: string, focus?: boolean) => { if (!chooseSuggestion?.(id, focus)) openComment(id, focus); }, [chooseSuggestion, openComment]);
  const commentProps = useMemo(() => ({
    marks: textMarks,
    source: textSource,
    canComment,
    offline: commentsOffline,
    attaching: commentAttaching,
    shortcut: apple ? { label: "⌘⌥M", aria: "Meta+Alt+M" } : { label: "Ctrl+Alt+M", aria: "Control+Alt+M" },
    onOpen: openMark,
    onComment,
  }), [apple, canComment, commentAttaching, commentsOffline, onComment, openMark, textMarks, textSource]);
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

  const keepReview = useCallback(async (): Promise<boolean> => {
    try {
      if (localReview && !localReview.snapshot().ready) await localReview.restore();
      else await localReview?.keep();
      if (localReview && !localReview.snapshot().ready) return false;
      setNotice(client.sharedReviews ? "Suggestions saved to the project. The file has not changed." : "Review kept in this browser. The file has not changed.");
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [client.sharedReviews, localReview]);

  const reloadReview = useCallback(async () => {
    if (!localReview || !client.sharedReviews) return;
    if (!localReview.snapshot().kept && !await confirmAction("Reload the shared review? Unsaved suggestions in this tab will be replaced. Export them first to keep a copy.", { confirmLabel: "Reload review" })) return;
    try {
      await client.sharedReviews.refresh();
      await localReview.reloadShared();
    } catch (error) { setReviewTransferError(error instanceof Error ? error.message : String(error)); }
  }, [client.sharedReviews, localReview]);

  /** Save while suggesting: a private draft of the note first, since suggestions on its words wait for it. */
  const saveProposal = useCallback(async (): Promise<boolean> => {
    if (!liveReview) return false;
    try {
      if (!projectReadOnly && binding?.unsaved()) await binding.save();
      await liveReview.open.save();
      setNotice("Suggestions saved to the project. The note has not changed.");
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [binding, liveReview, projectReadOnly]);

  const startReview = useCallback(async () => {
    if (liveReview) {
      if (renderedPendingRef.current) await new Promise<void>((resolve) => { editWaiters.current.push(resolve); });
      if (canPropose && isNote) liveReview.open.start();
      return;
    }
    if (!loadedReview || !loadedReview.snapshot().ready || !canPropose || blocked || (frozen.current && !commenter) || !isNote) return;
    if (store.snapshot().dirty || renderedPendingRef.current || pendingOperation.current || savingRef.current ||
      !openFile.baseRevision || conflicted || openFile.serverChanged || openFile.save.stage === "conflict") {
      setNotice("Save your edits and finish resolving this file before suggesting changes.");
      return;
    }
    try {
      setImageRequest(null);
      // A review that others began is there already.
      if (!loadedReview.snapshot().review) loadedReview.start(store.snapshot().text, openFile.baseRevision);
      setSuggests(true);
      resetEditorMessages();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }, [blocked, canPropose, commenter, conflicted, isNote, liveReview, loadedReview, openFile, resetEditorMessages, store]);

  const importSuggestions = useCallback(async (file: File, onSaved?: () => void) => {
    if (liveReview) {
      if (!isNote || readOnly) return;
      setReviewTransferError(null);
      pendingOperation.current++;
      try {
        const { MAX_REVIEW_BUNDLE_BYTES, parseReviewBundle } = await import("../suggestions/portable");
        if (file.size > MAX_REVIEW_BUNDLE_BYTES) throw new Error("The review bundle is larger than 4 MiB.");
        await liveReview.open.bring(parseReviewBundle(await file.text()), initial.path);
        onSaved?.();
        setNotice("Suggestions imported and saved to the project. The note has not changed.");
        return true;
      } catch (error) {
        setReviewTransferError(error instanceof Error ? error.message : String(error));
        return;
      } finally {
        pendingOperation.current--;
      }
    }
    if (!localReview || !localReview.snapshot().ready || !isNote || readOnly || frozen.current) return;
    if (store.snapshot().dirty || renderedPendingRef.current || pendingOperation.current || savingRef.current ||
      !openFile.baseRevision || conflicted || openFile.serverChanged || openFile.save.stage === "conflict" || localReview.snapshot().review) {
      setReviewTransferError("Save your edits and finish the current review before importing suggestions.");
      return;
    }
    setReviewTransferError(null);
    const captured = store.snapshot();
    const revision = openFile.baseRevision;
    pendingOperation.current++;
    try {
      const { MAX_REVIEW_BUNDLE_BYTES, parseReviewBundle } = await import("../suggestions/portable");
      if (file.size > MAX_REVIEW_BUNDLE_BYTES) throw new Error("The review bundle is larger than 4 MiB.");
      const bundle = parseReviewBundle(await file.text());
      await client.flushLocalDrafts();
      const current = await client.read(initial.path);
      const identity = await client.fileIdentity?.(initial.path);
      const conflict = await client.readConflict(initial.path);
      const now = store.snapshot();
      if (frozen.current || renderedPendingRef.current || savingRef.current || now.docId !== captured.docId || now.dirty ||
        now.text !== captured.text || current.revision !== revision || current.savedContent !== captured.text ||
        current.content !== captured.text || current.draft || conflict || identity !== localReview.fileKey ||
        initial.path !== localReview.path || client.persistenceKey !== localReview.scope) {
        throw new Error("The saved file changed or moved. Reopen it before importing these suggestions.");
      }
      setImageRequest(null);
      resetEditorMessages();
      await localReview.importBundle(bundle, current.content, current.revision, onSaved);
      setNotice(client.sharedReviews ? "Suggestions imported and saved to the project. The saved file has not changed." : "Suggestions imported and kept in this browser. The saved file has not changed.");
      return true;
    } catch (error) {
      setReviewTransferError(error instanceof Error ? error.message : String(error));
    } finally {
      pendingOperation.current--;
    }
  }, [client, conflicted, initial.path, isNote, liveReview, localReview, openFile, readOnly, resetEditorMessages, store]);

  const recoverTransferredReview = async (restore: boolean) => {
    if (!transferred || !localFileId) return;
    const filename = transferred.path.split("/").pop()!.replace(/\.mdx?$/i, ".review.json");
    let text: string;
    let finish: typeof import("../suggestions/transfer").finishTransferredReview;
    // The note does not go live meanwhile: that would close the review they go into.
    pendingOperation.current++;
    try {
      const {serializeReviewBundle} = await import("../suggestions/portable");
      text = serializeReviewBundle(transferred.path, transferred.draft);
      if (!restore) { downloadText(text, filename, "application/json"); return; }
      finish = (await import("../suggestions/transfer")).finishTransferredReview;
    } catch (error) {
      setReviewTransferError(error instanceof Error ? error.message : String(error));
      return;
    } finally {
      pendingOperation.current--;
    }
    try {
      await importSuggestions(new File([text], filename, {type:"application/json"}), () => {
        void finish(transferred.scope, transferred.fileId, transferred.draft.token).then(() => {
          setTransfer(current => current?.draft.token === transferred.draft.token ? null : current);
          setReviewTransferError(null);
        }).catch(error => setReviewTransferError(error instanceof Error ? error.message : String(error)));
      });
    } catch (error) { setReviewTransferError(error instanceof Error ? error.message : String(error)); }
  };

  const acceptSuggestion = useCallback(async (id: string | null) => {
    if (!localReview || reviewStale || readOnly || frozen.current || renderedPendingRef.current) return;
    settle();
    try {
      const beforeCommit = async (next: string, base: string, revision: string): Promise<boolean> => {
        if (await diagnoseSource(next, formatForFilename(initial.path)) &&
          !await confirmAction("The proposed source has a preview error. Accept this source change anyway?", { confirmLabel: "Accept source" })) return false;
        if (frozen.current || readOnly || initial.path !== localReview.path || store.snapshot().text !== base || store.snapshot().dirty)
          throw new Error("The accepted file changed. Export the proposed source and start a new review.");
        await client.flushLocalDrafts();
        const current = await client.read(initial.path);
        if (current.revision !== revision || current.savedContent !== base || current.content !== base || current.draft ||
          await client.fileIdentity?.(initial.path) !== localReview.fileKey || await client.readConflict(initial.path))
          throw new Error("The accepted file changed or moved. Export the proposed source and start a new review.");
        return true;
      };
      if (reviewSnapshot.durability === "server") {
        await localReview.acceptShared(id, beforeCommit, async accepted => {
          if (!client.sharedReviews) throw new Error("The shared project is no longer open.");
          await client.sharedReviews.refresh();
          const current = await client.read(initial.path);
          if (current.server?.id !== accepted.id || current.server.version !== accepted.version || current.savedContent !== accepted.content ||
            current.content !== accepted.content || current.draft || await client.readConflict(initial.path) ||
            await client.fileIdentity?.(initial.path) !== localReview.fileKey || store.snapshot().dirty) {
            throw new Error("The suggestion was accepted on the server. Reload the project to see its saved version.");
          }
          setSnapshot(store.replaceDocument(current.content, formatForFilename(initial.path)));
          setOpenFile(file => markSaved(file, current.path, current.revision!));
          await refreshList();
        });
      } else await localReview.accept(id, async (next, base, revision) => {
        if (!await beforeCommit(next, base, revision)) return null;
        setOpenFile(file => markSaving(file));
        try {
          const saved = await client.write(initial.path, { content: next, expectedRevision: revision, expectedIdentity: localReview.fileKey });
          setSnapshot(store.replaceDocument(next, formatForFilename(initial.path)));
          setOpenFile(file => markSaved(file, saved.path, saved.revision));
          void refreshList().catch(() => setNotice("Accepted the change. Refresh the file list to see its latest status."));
          return saved.revision;
        } catch (error) {
          setOpenFile(file => clearSave(file));
          throw error;
        }
      });
      resetEditorMessages();
      setNotice(client.sharedReviews ? "The shared review is up to date." : "The local review is up to date.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }, [client, initial.path, localReview, readOnly, refreshList, resetEditorMessages, reviewSnapshot.durability, reviewStale, settle, store]);

  const rejectSuggestion = useCallback(async (id: string | null) => {
    if (!localReview || readOnly || frozen.current || renderedPendingRef.current || localReview.snapshot().busy) return;
    try { await localReview.reject(id); resetEditorMessages(); }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
  }, [localReview, readOnly, resetEditorMessages]);

  const stopReview = useCallback(async () => {
    if (!localReview || readOnly || frozen.current || renderedPendingRef.current) return;
    try { await localReview.stop(); resetEditorMessages(); }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
  }, [localReview, readOnly, resetEditorMessages]);

  const exportProposedSource = useCallback(async () => {
    if (!(proposal || localReview?.snapshot().document) || renderedPendingRef.current) return;
    try {
      const { text } = proposal?.snapshot() ?? localReview!.snapshot().document!;
      await saveSourceText(displayName.replace(/(\.mdx?)$/i, ".proposed$1"), text);
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
  }, [displayName, localReview, proposal]);

  const exportSuggestions = useCallback(async () => {
    const current = liveReview?.open.portable() ?? localReview?.snapshot().review;
    if (!current || renderedPendingRef.current) return;
    setReviewTransferError(null);
    try {
      const { serializeReviewBundle } = await import("../suggestions/portable");
      const filename = displayName.split("/").pop()!.replace(/\.mdx?$/i, ".review.json");
      downloadText(serializeReviewBundle(localReview?.path ?? initial.path, current), filename, "application/json");
    } catch (error) { setReviewTransferError(error instanceof Error ? error.message : String(error)); }
  }, [displayName, initial.path, liveReview, localReview]);

  const completedReview = reviewSnapshot.completedReview ?? liveReview?.shown.completed ?? null;
  const exportPreviousReview = useCallback(async () => {
    const completed = completedReview;
    if (!completed) return;
    try {
      const { serializeReviewBundle } = await import("../suggestions/portable");
      const filename = displayName.split("/").pop()!.replace(/\.mdx?$/i, ".original-review.json");
      downloadText(serializeReviewBundle(completed.path, completed.original_bundle), filename, "application/json");
    } catch (error) { setReviewTransferError(error instanceof Error ? error.message : String(error)); }
  }, [completedReview, displayName]);

  const copySuggestion = (text: string) => navigator.clipboard.writeText(text).then(() => true, () => {
    setFact("The text could not be copied. Select it and copy it yourself.");
    return false;
  });
  /** Back to the note itself. What is still being typed in the text with suggestions is in it first. */
  const stopSuggesting = async () => {
    if (await renderedApi.current?.finishEdits()) setNotice("Finishing edit…");
    if (renderedPendingRef.current) await new Promise<void>((resolve) => { editWaiters.current.push(resolve); });
    await liveReviewOpen?.stop();
    setNotice(null);
  };
  const revealLive = (id: string) => {
    const place = liveReview?.placeOf(id);
    // Words that are only taken out have no place of their own: what is beside them shows where.
    if (place) revealShown(place.from < place.to ? place : { from: Math.max(0, place.from - 1), to: Math.min(viewDocument.text.length, place.to + 1) }, false);
  };
  const revealSuggestion = useCallback((id: string) => {
    const current = localReview?.snapshot().review;
    if (!current) return;
    let shift = 0;
    for (const suggestion of current.suggestions) {
      if (suggestion.id === id) {
        switchMode("source");
        editorApi.current?.revealRange(suggestion.from + shift, suggestion.from + shift + suggestion.insert.length, true);
        return;
      }
      shift += suggestion.insert.length - (suggestion.to - suggestion.from);
    }
  }, [localReview, switchMode]);

  /** The images only this device has that the note's text shows: its save brings them along. */
  const newImages = useCallback(async (target: string, text: string): Promise<string[]> => {
    const imagePaths: string[] = [];
    const pendingImages: string[] = [];
    if (kindForPath(target) === "note" && client.saveImages) {
      try {
        const { parseImageReferences } = await import("../images/references");
        const refs = await parseImageReferences(text, store.snapshot().format, target);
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
    return imagePaths;
  }, [client, store]);

  const storeLiveImages = useLiveImages({ live, client, images: useCallback(() => newImages(initial.path, store.snapshot().text), [initial.path, newImages, store]), stored: setSaveFailure });

  /** Save the open file as its next version, or over the version `overwrite` someone else saved. */
  const doWrite = useCallback(
    async (overwrite?: string): Promise<boolean> => {
      settle();
      const identity = store.snapshot().docId;
      if (frozen.current) return false;
      if (renderedPendingRef.current) {
        setNotice("Finishing edit…");
        await new Promise<void>(resolve => editWaiters.current.push(resolve));
        if (frozen.current || store.snapshot().docId !== identity) return false;
      }
      if (localReview?.snapshot().review) return keepReview();
      if (proposal) return saveProposal();
      for (;;) {
        // Text on its way to live text is no draft to write any more.
        await live.settled();
        if (frozen.current || store.snapshot().docId !== identity) return false;
        if (!savingRef.current) break;
        // Pressed while a save is on its way: what that one left out goes next,
        // for which the one of a live note says that not everything is saved.
        if (!(await savingRef.current) && !saveLive.current) return false;
        if (!saveLive.current && !store.snapshot().dirty) return true;
      }
      let stored = false;
      let settled: (stored: boolean) => void = () => {};
      const saving = () => { savingRef.current = new Promise((resolve) => { settled = resolve; }); };
      if (saveLive.current) {
        saving();
        try {
          return stored = await saveLive.current();
        } finally {
          savingRef.current = null;
          settled(stored);
        }
      }
      const target = saveTarget(fileNow.current);
      if (target === null) return false;
      const expectedRevision = overwrite ?? fileNow.current.baseRevision;
      const verb = overwrite !== undefined ? "Overwrote" : fileNow.current.path ? "Saved" : "Created";
      saving();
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
        const imagePaths = await newImages(target, captured.text);
        const ok = client.saveImages && imagePaths.length
          ? (await client.saveImages(imagePaths, [{ path: target, content: captured.text, expectedRevision }])).find(file => file.path === target)!
          : await client.write(target, { content: captured.text, expectedRevision });
        await refreshList();
        setSaveFailure(null);
        setDraftFailure(null);
        recordFileSave(ok.path)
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
        fileNow.current = markSaved(fileNow.current, ok.path, ok.revision);
        setOpenFile((f) => markSaved(f, ok.path, ok.revision));
        stored = true;
        return !store.snapshot().dirty;
      } catch (error) {
        if (store.snapshot().docId !== captured.docId) return false;
        if (error instanceof LocalConflictError && error.currentRevision === "") {
          // Moved or deleted elsewhere a moment ago: there is no saved version
          // to load or replace, so the text stays here as a file not saved yet.
          setOpenFile((f) => withoutSavedCopy(f, target));
          setSnapshot(store.markSaved(""));
          setNotice(`${target} was moved or deleted elsewhere. Your edits are kept here. Save again to create it.`);
        } else if (error instanceof LocalConflictError) {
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
          setSaveFailure(error instanceof Error ? error.message : String(error));
          setNotice(
            `Save failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return false;
      } finally {
        savingRef.current = null;
        settled(stored);
      }
    },
    [client, keepReview, live, localReview, newImages, proposal, refreshList, saveProposal, settle, store],
  );
  // Save in a live note: what was typed goes to the server, and becomes a version in the history also when it is there already.
  const saveLive = useRef<(() => Promise<boolean>) | null>(null);
  useLayoutEffect(() => {
    saveLive.current = !binding ? null : async () => {
      setNotice(null);
      try {
        const images = client.saveImages ? await newImages(initial.path, store.snapshot().text) : [];
        if (images.length) await client.saveImages!(images);
        await binding.save();
        // The version just made is this device's saved copy now, not once in a while.
        void client.sharedReviews?.refresh().catch(() => {});
        setSaveFailure(null);
        setNotice(`Saved ${initial.path}.`);
        return !binding.unsaved();
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // It goes out by itself.
        setNotice(binding.shown.snapshot().state === "offline" ? why : `Save failed: ${why}`);
        return false;
      }
    };
    return () => { saveLive.current = null; };
  }, [binding, client, initial.path, newImages, store]);
  const saveDocument = useCallback(async (): Promise<boolean> => {
    if (readOnly && !(commenter && (proposal || localReview?.snapshot().review))) return false;
    if (localReview?.snapshot().review) {
      if (renderedPendingRef.current) await new Promise<void>(resolve => editWaiters.current.push(resolve));
      return keepReview();
    }
    if (proposal) {
      if (renderedPendingRef.current) await new Promise<void>(resolve => editWaiters.current.push(resolve));
      return saveProposal();
    }
    const identity = store.snapshot().docId;
    if (renderedPendingRef.current) {
      setNotice("Finishing edit…");
      await new Promise<void>(resolve => editWaiters.current.push(resolve));
    }
    if (store.snapshot().docId !== identity) return false;
    const failures = await documentEmbeds?.saveTree(initial.path, false) ?? [];
    if (store.snapshot().docId !== identity) return false;
    const ownSaved = (!binding && !store.snapshot().dirty && !savingRef.current && fileNow.current.baseRevision !== null) || await doWrite();
    if (failures.length) setNotice(failures.join(" "));
    return ownSaved && failures.length === 0;
  }, [binding, commenter, documentEmbeds, initial.path, keepReview, localReview, doWrite, proposal, readOnly, saveProposal, store]);
  // A registry save calls this file's own writer. Descendants are traversed
  // once by the registry, so repeated embeds never write the same file twice.
  useLayoutEffect(() => documentEmbeds?.register(initial.path, {
    save: async () => !readOnly && await doWrite(),
    run: () => { if (componentGate.kind === "ask") componentGate.run(); },
    sourceSnapshot: () => ({text: store.snapshot().text, pending: renderedPendingRef.current}),
    live: binding && !readOnly ? () => ({ unsaved: binding.unsaved() }) : undefined,
    exportSnapshot: signal => localReview?.snapshot().review || proposal ? null : renderedApi.current?.exportSnapshot(signal) ?? null,
  }), [binding, documentEmbeds, initial.path, localReview, proposal, readOnly, doWrite, componentGate, store]);
  // What embedded copies show. A save of the tree also asks each session
  // whether an edit has just begun (sourceSnapshot), so none is skipped.
  useEffect(() => {
    documentEmbeds?.publish(initial.path, {
      dirty: ownDirty,
      pending: pendingShown || openFile.save.stage === "saving",
      readOnly: Boolean(readOnly) || blocked,
      needsCodeConsent: asking,
      error: shownRenderError ?? patchError ?? (conflictMessage(openFile, notice)),
      ...(binding && liveShown && { live: embeddedStatus(liveShown), savesItself: liveShown.mode === "live" && !liveShown.fromBefore }),
    });
  }, [binding, liveShown, documentEmbeds, initial.path, ownDirty, pendingShown, openFile, readOnly, blocked, asking, shownRenderError, patchError, notice]);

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

  /** Show a saved version in place of the text here. */
  const takeSaved = useCallback((content: string, revision: string) => {
    const target = openFile.path ?? openFile.pendingName ?? "notes/untitled.md";
    setSnapshot(store.replaceDocument(content, formatForFilename(target)));
    setOpenFile((f) => markSaved(f, target, revision));
    resetEditorMessages();
  }, [openFile.path, openFile.pendingName, resetEditorMessages, store]);

  const adoptServerText = useCallback(
    async (content: string, revision: string, label: string) => {
      const identity = store.snapshot().docId;
      if (frozen.current || !(await editLanded(identity)) || frozen.current) return;
      if (
        store.snapshot().dirty &&
        !(await confirmAction("Load the saved version and discard your unsaved changes?", { confirmLabel: "Load it" }))
      )
        return;
      if (frozen.current || store.snapshot().docId !== identity) return;
      takeSaved(content, revision);
      setNotice(label);
    },
    [editLanded, store, takeSaved],
  );

  // A newer saved copy (from another tab, or brought in by sync): a clean
  // buffer takes it; a buffer with edits keeps them and offers the choice.
  // The copy the note last took this way (an agent's section, say), with the
  // text it showed before: the views write in what it added.
  const [arrived, setArrived] = useState<WriteIn | null>(null);
  const adoptedReplacement = useRef(replacementEpoch);
  const nowLive = useEffectEvent(() => binding !== null);
  useLayoutEffect(() => {
    if (adoptedReplacement.current === replacementEpoch) return;
    adoptedReplacement.current = replacementEpoch;
    if (told) {
      // Only what the replacement changes in its own saved version: what was typed since, here or elsewhere, stays.
      const now = store.snapshot();
      const { changes } = mergeText(initial.savedContent ?? now.text, initial.content, now.text);
      if (changes.length) store.text().edit(changes, { origin: "replace" });
      return;
    }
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
  }, [replacementEpoch, initial, store, resetEditorMessages, handleRenderedPending, told]);
  useEffect(() => {
    if (savedRevision === undefined || savedRevision === null || !openFile.path || holdBack) return;
    if (binding) {
      // A version of the live text, or one made outside that comes in as an edit: never a file to load over it.
      if (savedRevision !== openFile.baseRevision) setOpenFile((file) => markSaved(file, initial.path, savedRevision));
      return;
    }
    if (savedRevision === openFile.baseRevision || openFile.save.stage === "saving" || savingRef.current) return;
    // The version they are asked about, or work on beside. A refused save waits for their choice. Otherwise,
    // undoing the last edit releases the waiting version: there is nothing of theirs left to keep beside it.
    // Taking it also clears the draft without writing the stale clean text over that save.
    const refused = openFile.save.stage === "conflict" ? openFile.save : null;
    const asked = refused ?? openFile.serverChanged;
    if (checkingSaved.current || (asked?.currentRevision === savedRevision && (refused || snapshot.dirty || renderedPendingRef.current))) return;
    const path = openFile.path;
    const identity = store.snapshot().docId;
    checkingSaved.current = true;
    void client
      .read(path)
      .then((read) => {
        // Attaching a live note keeps its docId. A file read started before
        // that switch must not turn the older file into a new shared edit.
        if (nowLive() || store.snapshot().docId !== identity) return;
        if (read.revision === null || read.savedContent === null) return;
        // The list can lag behind a save or the switch out of live editing.
        // Reading the version this draft is already based on is no reason
        // to replace it. Only an explicit Reload can discard those edits.
        if (read.revision === fileNow.current.baseRevision) return;
        const current = store.snapshot();
        const { file: next, adopt } = applyReload(fileNow.current, { revision: read.revision, content: read.savedContent }, current.dirty || renderedPendingRef.current);
        setOpenFile(next);
        if (adopt && read.savedContent !== current.text) {
          setComponentGeneration((value) => value + 1);
          const taken = store.replaceDocument(read.savedContent, formatForFilename(path));
          if (taken.docId !== current.docId) setArrived({ documentId: taken.docId, text: taken.text, before: current.text });
          setSnapshot(taken);
        }
      })
      .catch(() => {
        // The next list refresh tries again.
      })
      .finally(() => {
        checkingSaved.current = false;
      });
  }, [binding, client, holdBack, initial.path, openFile, savedFile, savedRevision, snapshot.dirty, store]);

  // Keep theirs and Keep both leave this device's version, unsaved edits
  // included, in the copy, so the editor then shows the version taken.
  const settleConflict = async (choice: ConflictChoice) => {
    // The choice closed a field of the rendered note that was being typed in.
    let typingStopped = false;
    checkingSaved.current = true;
    try {
      return await settleChoice<string>({
        finishEdits: async () => {
          // Keep mine makes no copy of this text and leaves the editor as it is, so typing goes on in an open field.
          if (choice === "mine") return;
          if (await renderedApi.current?.finishEdits()) typingStopped = true;
          await editLanded(store.snapshot().docId);
        },
        hold: () => { choosing.current = true; },
        release: (shown) => {
          choosing.current = false;
          if (!shown && store.snapshot().dirty) void keepDraft.current().catch((error: unknown) => setDraftFailure(error instanceof Error ? error.message : String(error)));
        },
        keep: async () => {
          const { text } = store.snapshot();
          await keepDraft.current();
          return text;
        },
        holds: (held) => store.snapshot().text === held,
        show: (saved) => takeSaved(saved.savedContent, saved.revision),
        keepEdits: (saved) => {
          if (saved) setOpenFile((file) => applyReload(file, { revision: saved.revision, content: saved.savedContent }, true).file);
          else {
            // The file is gone, so these edits are a new one's.
            setSnapshot(store.restoreUnsaved(store.snapshot().text, formatForFilename(initial.path), ""));
            setOpenFile({ ...newUntitledNote(initial.path), kind: kindForPath(initial.path) });
          }
        },
        close: () => onDeletedElsewhere?.(),
      }, choice, client, initial.path, async () => onResolveConflict?.(choice, typingStopped));
    } finally {
      checkingSaved.current = false;
    }
  };

  const handleExport = useCallback(async () => {
    settle();
    if (!(await editLanded(store.snapshot().docId))) return;
    const text = store.snapshot().text;
    setNotice(null);
    try {
      const outcome = await saveSourceText(displayName, text);
      // WebKit hands the download to a system share sheet. The user may
      // cancel it after the anchor click, so the web layer can't report success.
      if (outcome.status === "saved" && outcome.method === "download" && document.documentElement.dataset.nativeExport === "1") return;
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

  /** The project's files as their notes show them, live text included. */
  const shownFiles = useMemo(() => newestWorkspace(client), [client]);
  const captureNotionSources = useCallback(async () => {
    settle();
    if (renderedPendingRef.current) throw new Error("Finish the current edit before exporting.");
    await client.flushLocalDrafts();
    const sources = documentEmbeds?.exportSources() ?? new Map<string, string>();
    const source = store.snapshot().text;
    sources.set(displayName, source);
    return {source, sources};
  }, [client, displayName, documentEmbeds, settle, store]);
  const existingNotionSnapshot = useCallback((path: string, source: string, signal?: AbortSignal) => {
    const registered = documentEmbeds?.exportSnapshot(path, source, signal);
    if (registered) return registered;
    return !localReview?.snapshot().review && !proposal && path === displayName && source === store.snapshot().text ? renderedApi.current?.exportSnapshot(signal) ?? null : null;
  }, [displayName, documentEmbeds, localReview, proposal, store]);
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
  const changedElsewhere = openFile.serverChanged?.aside ? null : openFile.serverChanged;

  useMobileSource(active, () => {
    if (review || proposal || !client.projectId || !localFileId || !editorApi.current || openFile.baseRevision === ARRIVING_REVISION) return null;
    const current = store.snapshot();
    // The phone sends separate edit, undo and redo commands. Do not let
    // those first commands straddle the handoff to a different history.
    // A failed or offline lookup leaves this note with its local history.
    const choosingHistory = hosted && server && openFile.baseRevision !== null && !holdBack && !binding && !stays;
    return {
      ...current, live: binding !== null, projectId: client.projectId, path: initial.path, identity: current.docId,
      recoveryKey: JSON.stringify([client.persistenceKey, localFileId]),
      editable: !choosingHistory && !frozen.current && !renderedPendingRef.current && !savingRef.current && !conflict && !conflicted && !changedElsewhere,
      place: () => editorApi.current?.place() ?? null,
      apply: edit => handlePatch(edit.revision, [{
        from: edit.from, to: edit.to, insert: edit.insert, expected: current.text.slice(edit.from, edit.to),
      }], { before: { anchor: edit.before.start, head: edit.before.end }, after: { anchor: edit.after.start, head: edit.after.end } }),
      history: direction => {
        const { anchor, head } = handleHistory(direction).selection;
        return { start: Math.min(anchor, head), end: Math.max(anchor, head) };
      },
      persist: () => binding ? binding.keep() : client.persistDrafts([{ path: initial.path, content: current.text, baseRevision: openFile.baseRevision }]),
      save: async () => {
        if (await saveDocument()) return true;
        // Offline, a live note's Save is on this device and goes out by itself.
        if (binding?.shown.snapshot().state !== "offline") return false;
        await binding.keep();
        return true;
      },
      complete: async at => {
        const { completeSource } = await import("../source/completions");
        return completeSource({ text: current.text, offset: at, language: editorLanguageForPath(initial.path),
          workspacePaths: otherPaths, componentCatalog: componentState.environment?.catalog });
      },
      advanced: () => switchMode("source"),
    };
  });

  const save = useCallback(() => { void saveDocument(); }, [saveDocument]);
  const showSource = useCallback(() => switchMode("source"), [switchMode]);
  const { view: liveView, from: liveFrom } = live;
  const liveNote = useMemo<LiveNoteProps | null>(() => liveView && liveFrom && {
    view: liveView, from: liveFrom, text: store.snapshot, onPatch: handleViewPatch, components: liveComponents,
  }, [handleViewPatch, liveComponents, liveFrom, liveView, store]);
  const proposalNote = useMemo<LiveNoteProps | null>(() => liveNote && proposal && liveReviewOpen ? {
    ...liveNote, view: liveReviewOpen.view, from: liveReviewOpen.document(), text: liveReviewOpen.document,
  } : null, [liveNote, liveReviewOpen, proposal]);
  const standaloneLive = useMemo(() => liveNote && { ...(proposalNote ?? liveNote), onView: (view: LiveTextView | null) => { renderedText.current = view; }, onShowSource: showSource }, [liveNote, proposalNote, showSource]);
  const sourceSave = useCallback(() => {
    if (editorReadOnly) {
      setNotice(editorReadOnly);
      return;
    }
    void saveDocument();
  }, [editorReadOnly, saveDocument]);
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
  // Background reads also run for ordinary notes with no review. Keep
  // transient failures out of the document and retry the read from its menu.
  const retrySuggestions = !review && !accessNotice && reviewSnapshot.readUnavailable;
  // The file's actions: its tab's menu on a desktop, "..." on a phone.
  // A menu opened in an edit's first moments shows them on: each action that
  // needs the edit waits for it when chosen (editLanded, doWrite).
  // An ordinary note too, where a passage from when it was live waits for a choice. Its panel does not close by itself once that is made.
  const [waited, setWaited] = useState(false);
  if (live.kept.length && !waited) setWaited(true);
  const liveHeader: LiveHeaderNote | null = told || waited ? {
    live, scope: client.persistenceKey, path: initial.path, reads: projectReadOnly, commenter: Boolean(commenter), suggesting: proposal !== null, onScreen: active || previewActive,
    text: () => store.snapshot().text, onSave: save, onNotice: setNotice, onGone: async () => client.sharedReviews?.refresh(),
    onShow: (place) => review ? setNotice("Return to editing to see the passage in the note.") : revealPassage(place, false),
    onUse: (passage) => {
      const { text, revision } = store.snapshot();
      const changes = placeKept(text, passage, "mine");
      try {
        if (changes && !told) return handlePatch(revision, changes.map((change) => ({ ...change, expected: text.slice(change.from, change.to) })));
        if (changes) store.text().edit(changes, { origin: "replace" });
        return changes !== null;
      } catch (error) {
        setNotice(error instanceof Error ? error.message : String(error));
        return false;
      }
    },
  } : null;
  // What is typed in Live is saved by itself. Drawings and other files embedded in the note are not.
  // In a live note Save is for a private draft: what was saved offline goes out by itself.
  const savesItself = !descendantsDirty && liveShown !== null && (liveShown.mode === "live" ? !liveShown.fromBefore : liveShown.state === "offline" && !liveShown.draft);
  const fileActions: MenuEntry[] = [
    ...(editorReadOnly ? [] : [{ label: proposal ? "Save suggestions" : review ? (client.sharedReviews ? "Save suggestions" : "Keep review locally") : "Save", disabled: saveDisabled || reviewSnapshot.busy, onSelect: save }]),
    ...(retrySuggestions ? [{ id: "suggest", label: "Retry loading suggestions", disabled: reviewSnapshot.loading, onSelect: () => void localReview?.refresh() }] : []),
    ...(loadedReview && isNote && canPropose && !review && !retrySuggestions ? [{ id: "suggest", label: !reviewSnapshot.ready && reviewSnapshot.loading ? "Loading suggestions…" : client.sharedReviews ? "Suggest changes" : "Suggest changes locally", disabled: !reviewSnapshot.ready || reviewSnapshot.loading || pendingShown || !hasFile, onSelect: () => void startReview() }] : []),
    ...(liveReview && isNote && canPropose && !proposal ? [{ id: "suggest", label: "Suggest changes", onSelect: () => void startReview() }] : []),
    ...(liveReview && isNote && !readOnly ? [{ label: "Import suggestions", disabled: pendingShown, onSelect: () => reviewImportInput.current?.click() }] : []),
    ...(localReview && isNote && !readOnly && !review ? [{ label: "Import suggestions", disabled: !reviewSnapshot.ready || reviewSnapshot.loading || pendingShown || !hasFile || dirty || conflicted || blocked, onSelect: () => reviewImportInput.current?.click() }] : []),
    ...(!review && completedReview ? [{ label: "Previous review", onSelect: () => setShowCompletedReview(true) }, { label: "Export previous review", onSelect: () => void exportPreviousReview() }] : []),
    ...(review || proposal ? [{ label: "Export proposed source", disabled: pendingShown, onSelect: () => void exportProposedSource() }] : []),
    ...(review || liveReview?.shown.suggestions.length ? [{ label: "Export suggestions", disabled: pendingShown || reviewSnapshot.busy, onSelect: () => void exportSuggestions() }] : []),
    // Off while a rendered edit is finishing, as Save is, so the copy has it.
    ...(onDuplicate ? [{ label: "Duplicate", shortcut: duplicateKey.label, keyShortcuts: duplicateKey.aria, disabled: pendingShown || Boolean(review || proposal), onSelect: onDuplicate }] : []),
    // Read-only, the file follows its saved copy by itself.
    ...(readOnly || binding ? [] : [{ label: "Reload", disabled: pendingShown || Boolean(review) || !openFile.path, onSelect: () => void doReload(openFile) }]),
    { id: "export-document", label: "Export", disabled: pendingShown, onSelect: () => void handleExport() },
    ...(isNote ? [
      { label: "Export to Notion", disabled: pendingShown, onSelect: () => void openDocumentExport('notion') },
      { label: "Export to Google Docs", disabled: pendingShown, onSelect: () => void openDocumentExport('google-docs') },
    ] : []),
    ...(isNote && !readOnly ? [{ label: "Format", disabled: pendingShown || Boolean(review || proposal), onSelect: () => void handleFormat() }] : []),
    ...visibleRefs.map((ref) => ({ label: `${ref.label} → ${ref.path}`, onSelect: () => openPath(ref.path) })),
  ];

  return (
    <>
    {(localReview || liveReview) && isNote && <input
      ref={reviewImportInput}
      type="file"
      className="sr-only"
      tabIndex={-1}
      accept=".review.json,.json,application/json"
      aria-label="Import suggestions from a review bundle"
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void importSuggestions(file);
      }}
    />}
    <div ref={sessionElement} className="wb-session" data-reading={phone && inRendered ? true : undefined}>
      {componentHash && <LazyComponentTargetNotice key={componentHash + ':' + openFile.baseRevision} hash={componentHash} revision={openFile.baseRevision ?? ''} api={renderedApi} />}
      <FileHeader
        canInsert={isNote && !editorReadOnly}
        path={initial.path}
        active={active}
        navigation={navigation}
        view={isNote ? { value: view, views, names: "note", label: "Editor mode", onChange: switchMode, preload: preloadViews } : undefined}
        save={!readOnly && !review && overallDirty && !savesItself ? { disabled: headerSaveDisabled, onSave: save } : null}
        actions={embedded && savedRevision != null && !openFile.serverChanged && notAnEdit(snapshot.dirty)
          ? fileActions.map(action => ({ ...action, disabled: true }))
          : fileActions}
        live={liveHeader}
        statusDetail={draftFailure ?? saveFailure}
        status={liveShown && !projectReadOnly ? liveStatus(liveShown) : readOnly ? (commenter ? undefined : "View only") : draftFailure || saveFailure ? "Not saved" : conflicted || conflict || openFile.serverChanged ? "Conflict" : openFile.save.stage === "saving" ? "Saving locally" : pendingShown ? "Finishing edit" : undefined}
      />
      {(draftFailure || saveFailure) && <Banner role="alert" tone="danger" action={<BannerAction disabled={Boolean(readOnly)} onClick={() => {
        if (saveFailure) { void save(); return; }
        void client.persistDrafts([{ path: initial.path, content: store.snapshot().text, baseRevision: openFile.baseRevision }])
          .then(() => setDraftFailure(null), error => setDraftFailure(error instanceof Error ? error.message : String(error)));
      }}>Retry local save</BannerAction>}>
        Your latest edits are still open, but could not be saved on this device. {draftFailure ?? saveFailure}
      </Banner>}
      {transferred && <section className="local-suggestions" aria-label="Transferred suggestions">
        <h2>Suggestions from your local project</h2>
        <p>Your proposed changes moved with this note. Restore them to a shared review or export a copy from this device.</p>
        <BannerAction disabled={Boolean(readOnly || review || !liveReview && (!localReview || !reviewSnapshot.ready || dirty) || blocked)}
          onClick={() => void recoverTransferredReview(true)}>Restore transferred suggestions</BannerAction>
        <BannerAction onClick={() => void recoverTransferredReview(false)}>Export transferred suggestions</BannerAction>
      </section>}
      {fact && <Banner role="status" tone="info" className="w-auto" action={<BannerAction onClick={() => setFact(null)}>Dismiss</BannerAction>}>{fact}</Banner>}
      {liveReview && <liveReview.Panel shown={liveReview.shown} canDecide={!projectReadOnly} chosen={liveReview.chosen}
        readOnly={!canPropose || liveShown?.state === "archived" || liveShown?.state === "no-access" ? "This note cannot be changed now." : null}
        onAccept={id => void liveReview.open.accept(id)} onDecline={id => void liveReview.open.decline(id)} onRestore={id => liveReview.open.restore(id)} onReveal={revealLive}
        onStop={() => void stopSuggesting()} onDismiss={() => liveReview.open.dismiss()} onCopy={copySuggestion} />}
      {liveHeader && <LiveNotice note={liveHeader} />}
      {review && <LocalSuggestionsPanel snapshot={reviewSnapshot} stale={reviewStale} staleShown={staleShown}
        disabled={pendingShown || blocked || openFile.save.stage === "saving"} readOnly={Boolean(readOnly)} canPropose={canPropose}
        onAccept={id => void acceptSuggestion(id)} onReject={id => void rejectSuggestion(id)} onStop={() => void stopReview()}
        onKeep={() => void keepReview()} onRefresh={() => void localReview?.refresh()} onReload={() => void reloadReview()} onReveal={revealSuggestion} />}
      {!review && !reviewSnapshot.ready && reviewSnapshot.loading && <p role="status" className="sr-only">Loading suggestions…</p>}
      {!review && !accessNotice && !retrySuggestions && reviewSnapshot.error && <Banner role={client.sharedReviews ? "status" : "alert"}
        action={<BannerAction disabled={reviewSnapshot.loading} onClick={() => void localReview?.restore()}>Try loading suggestions again</BannerAction>}>{reviewSnapshot.error}</Banner>}
      {!review && showCompletedReview && completedReview && <section aria-label="Previous review" className="local-suggestions">
        <div className="local-suggestion-heading"><h2>Previous review</h2><BannerAction onClick={() => setShowCompletedReview(false)}>Close previous review</BannerAction></div>
        <p>This completed review and its original details are retained with the project.</p>
        <OriginalReviewDetails review={completedReview.original_bundle} completed />
        <BannerAction onClick={() => void exportPreviousReview()}>Export original review</BannerAction>
      </section>}
      {reviewLoadError && <Banner tone="danger" action={<BannerAction onClick={() => window.location.reload()}>Reload page</BannerAction>}>
        Suggestions could not load. {reviewLoadError}
      </Banner>}
      {reviewTransferError && !reviewSnapshot.error && <Banner tone="danger"
        action={<BannerAction onClick={() => setReviewTransferError(null)}>Dismiss</BannerAction>}>
        {reviewTransferError}
      </Banner>}
      {/* The saved state and the last notice, for screen readers: Save and
          the tab's unsaved dot show it on screen. Each says only its own
          changes: the state when it changes, a notice once. */}
      {active && (
        <>
          <div className="sr-only" aria-live="polite">
            <span>{pendingShown ? "Finishing edit…" : overallDirty ? "Unsaved changes" : liveShown?.state === "saving" ? "Saving" : "Saved"}</span>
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
      {commentProblem && (
        <Banner
          role="alert"
          className="mt-2"
          action={<BannerAction onClick={() => setCommentProblem(null)}>Dismiss</BannerAction>}
        >
          {commentProblem}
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
              <BannerAction onClick={() => void doWrite(conflict.currentRevision)}>
                Overwrite with my version
              </BannerAction>
              <BannerAction onClick={() => setOpenFile(keepEditing)}>Keep editing</BannerAction>
            </span>
          }
        >
          Save conflict on {displayName}: it was saved elsewhere since you
          opened it. Your edits are intact; nothing was overwritten.
        </Banner>
      )}
      {changedElsewhere && (
        <Banner
          role="alert"
          className="mt-2"
          action={
            <span className="inline-flex flex-wrap gap-x-3">
              <BannerAction
                onClick={() =>
                  void adoptServerText(
                    changedElsewhere.currentContent,
                    changedElsewhere.currentRevision,
                    `Loaded the saved version of ${displayName}.`,
                  )
                }
              >
                Load the saved version
              </BannerAction>
              <BannerAction onClick={() => setOpenFile(keepEditing)}>Keep editing mine</BannerAction>
            </span>
          }
        >
          {displayName} was changed elsewhere while you were editing. Your
          edits are intact.
        </Banner>
      )}

      {syncConflict && onResolveConflict && (
        <ConflictBanner
          name={displayName}
          path={openFile.path ?? initial.path}
          conflict={syncConflict}
          client={client}
          compareAs={{ kind: "text", language: editorLanguageForPath(openFile.path ?? initial.path) }}
          noun="file"
          hasUnsavedEdits={() => store.snapshot().dirty}
          onResolveConflict={settleConflict}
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
              initialText={proposed?.text ?? reviewDocument?.text ?? opening.content}
              documentText={viewDocument.text}
              format={viewDocument.format}
              documentId={viewDocument.docId}
              workspacePaths={otherPaths}
              componentCatalog={componentState.catalog}
              editorLanguage={
                isNote ? undefined : editorLanguageForPath(displayName)
              }
              visible={active && inSource}
              renderError={shownRenderError ?? shownSourceError}
              onChange={handleSourceChange}
              captureChanges={reviewing}
              historyOwner={hosted ? historyOwner : undefined}
              onComposing={hosted ? handleComposing : undefined}
              onCursor={noCursor}
              readOnly={editorReadOnly}
              comments={review ? undefined : sourceComments}
              writeIn={isNote && !review && !proposal ? arrived : null}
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
              <NoteView
                live={review ? null : standaloneLive}
                document={viewDocument}
                active={active && inRendered}
                phone={phone}
                onReading={active && inRendered ? onReading : undefined}
                documentId={viewDocument.docId}
                documentPath={initial.path}
                componentFileId={server?.id}
                documentEmbedHost={review || proposal ? undefined : documentEmbeds?.host(initial.path)}
                documentEmbedsOff={review || proposal ? "Embedded documents are not shown while you suggest changes." : undefined}
                onSave={save}
                imageResources={imageResources}
                imageDimensions={imageDimensions}
                onReadImage={readImageOriginal}
                onInsertImage={!review && !proposal && !readOnly && client.stageImage && client.projectId ? setImageRequest : undefined}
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
                availableResourcePaths={review || proposal ? [] : availableResourcePaths}
                editDiagram={editDiagram}
                onDiagramPending={handleDiagramPending}
                resourcePathsLoading={!review && !proposal && filesLoading}
                onEditResource={handleEditResource}
                onOpenLink={handleOpenLink}
                readOnly={Boolean(editorReadOnly)}
                comments={review ? undefined : commentProps}
                writeIn={review || proposal ? null : arrived}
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
          return importProjectImageURL(client, url, signal);
        }} />}
    </div>
    {documentExportFormat && <LazyNotionExportDialog key={documentExportFormat} path={displayName} client={shownFiles} format={documentExportFormat} componentLinkRoot={client.persistenceKey.startsWith('["local"') ? null : notionProjectFileUrl(displayName)}
      capture={captureNotionSources} existingSnapshot={existingNotionSnapshot} projectFileUrl={notionProjectFileUrl}
      onClose={() => setDocumentExportFormat(null)} />}
    {/* A nested engine accepts its private port once. Keep that connection
        across the consent prompt; pending stops projection and clears edit
        authority until the checked environment is allowed to run. */}
    {embeddedViews.map(embed => <EmbeddedNoteView
      key={embed.id}
      embed={embed}
      onViewPending={handleViewPending}
      live={liveNote}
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
      onInsertImage={!review && !readOnly && client.stageImage && client.projectId ? setImageRequest : undefined}
      componentEnvironment={review ? undefined : shownComponents?.environment}
      componentError={shownComponents?.error}
      componentPending={Boolean(review) || asking || shownComponents?.pending}
      onHistory={handleHistory}
      onPatch={handlePatch}
      onError={handleRenderError}
      errorBanner={false}
      typing={typing}
      resources={resourcePixels}
      allowedResourcePaths={allowedResourcePaths}
      availableResourcePaths={availableResourcePaths}
      resourcePathsLoading={filesLoading}
      onEditResource={handleEditResource}
      onOpenLink={handleOpenLink}
      readOnly={Boolean(readOnly) || blocked || Boolean(review || proposal)}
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
