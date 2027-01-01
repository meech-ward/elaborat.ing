import { FileStatusContext, hasUnsaved } from "./fileStatus";
import { documentConflict, nowAtWords, NO_ROOM, TYPING_STOPPED } from "./conflictWords";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type CSSProperties,
} from "react";
import { usePanelRef } from "react-resizable-panels";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useTabReorder } from "./useTabReorder";
import { TabStrip } from "./TabStrip";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  ChevronLeft,
  Diamond,
  House,
  Maximize2,
  Minimize2,
  Search,
  Share2,
  X,
} from "lucide-react";
import { Banner, BannerAction, FloatingPanel, PanelMessage, QuickOpen, confirmAction, type ActionMenuProps, type MenuEntry, type PanelRowSize, type QuickOpenCommand, type QuickOpenMode } from "@/features/design-system";
import { DottedPage } from "@/components/panel";
import { useOpenSettings } from "@/features/settings/SettingsDialog";
import { embedded } from "@/features/embed/mode";
import { fileSharingProblem, supportsFileSharing } from "@/features/file-sharing/ownerEligibility";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { accountName, personName, signOut, useAuth } from "@/features/auth";
import { LocalConflictError } from "@/features/project-storage/fileStore";
import { companionPaths } from "@/features/project-storage/model";
import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import { kindForPath } from "./session";
import { documentTopInset } from "./mobileGeometry";
import { LazyWorkspaceImageSession } from "./LazyWorkspaceImageSession";
import { LazyWorkspaceSession } from "./LazyWorkspaceSession";
import type { LinkedPlace } from "./WorkspaceSession";
import { DocumentEmbedSessions } from "./documentEmbeds";
import { TablineProvider } from "./tabline";
import { EditorHeader, EmptyState, IconButton, PhoneHeader, RoundIconButton, commandShortcut, commentsShortcut, isApplePlatform } from "@/features/design-system";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { WorkbenchPresentation, useWorkbenchGeometry } from "./WorkbenchPresentation";
import { nativeChrome } from "./nativeChrome";
import { isCompactWorkbench, useCompactWorkbench } from "./compactWorkbench";
import { ExplorerTree } from "./ExplorerTree";
import { FileSearch } from "./FileSearch";
import { AccountPanel, FilesPanel, NewButtons, ProjectPanel, TreeScroller, type PanelPerson, type PanelSync } from "./SidePanels";
import { AccountRequiredLink } from "@/features/projects/LocalProject";
import { signUpsEnabled } from "@/features/auth/signupPolicy";
import type { FileSearchHit } from "./contentSearch";
import { useConnectedAgentCount } from "@/features/agents/useConnectedAgentCount";
import { CommentsGuestProvider, CommentsSurface, CommentsToggle, useCommentsUi, useProjectComments } from "@/features/comments";
import { AgentChangesEntry, AgentChangesSurface, type AgentFollow, type AgentSave } from "@/features/agent-changes";
import { AssistantToggle, AssistantUiProvider, LazyAssistant, type AssistantHost } from "@/features/assistant";
import { makeAssistantHost, type AssistantHostState } from "./assistantHost";
import { NewEntryField } from "./NewEntryField";
import { NewFileCards } from "./NewFileCards";
import { duplicatePath, importNameTaken, nameStemLength, newEntryNoun, newFilePath, newFolderError, proposedName, type NewEntryKind } from "./newEntries";
import { nativePathFor, readDiagramCompanion } from "./diagramFiles";
import { RenameDialog } from "./RenameDialog";
import { prepareProjectLeave, type PrepareProjectLeave } from "./projectLeave";
import type { OperationSession } from "./operationSession";
import { openedFile } from "@/features/collaboration/openAgain";
import { newestWorkspace, type WorkspaceFileRef, type WorkspaceStore } from "./workspaceStore";
import {
  ancestorsOf,
  buildFolderTree,
  hideGeneratedFiles,
  joinFolder,
  parentDirOf,
  revealAncestors,
} from "./folderTree";
import {
  MAX_EXPANDED_FOLDERS,
  defaultFolderPreferences,
  followFolderMove,
  pruneFolderPreferences,
  readFolderPreferences,
  writeFolderPreferences,
  type FolderPreferences,
} from "./folderPreferences";
import { fileToOpen, type TabFile } from "./tabs";
import { LazyMoveDialog } from "./LazyMoveDialog";
import { LazyDeleteDialog } from "./LazyDeleteDialog";
import { LazyDiagramView as DiagramView, LazyDrawingView as DrawingView } from "./LazyCanvasViews";
import { FLOW_D2_EXAMPLE } from "@/features/structured/examples";
import { useFileMoves } from "./useFileMoves";
import { useFollowedFiles } from "./useFollowedFiles";
import { useFileDeletes } from "./useFileDeletes";
import { emptyNavigationTabs, navigationTabTransition } from "./navigationTabs";
import { moveProjectView } from "./projectViews";
import { useFileLocation } from "../navigation/useFileLocation";
import { parseProjectLocation } from "../navigation/location";
import {
  isMissingFileError,
  readPersistedTabs,
  retainUnrestoredTabs,
  toPersistedTabs,
  writePersistedTabs,
  type PersistedTabs,
} from "./tabPersistence";
import { FileHistoryProvider } from "../file-history/context";
import "./workbench.css";

/** How long after the person last used a chat's panel (a key, a press, the wheel) it does not follow the agent to another file. */
const MobileFiles = lazy(() => import("./mobileFiles"));

/** Let a native navigation stack capture the note after its link menu closes. */
function prepareFileVisit() {
  let ready: Promise<void> | undefined
  window.dispatchEvent(new CustomEvent("elaborating:file-visit:v1", {
    detail: { waitFor(preview: Promise<void>) { ready = preview } },
  }))
  return ready
}

const FOLLOW_QUIET_MS = 3_000;
/** How long an agent's save may take to sync here and still be followed. */
const FOLLOW_WITHIN_MS = 15_000;
const noSubscription = () => () => {};
const noSave = (): AgentSave | null => null;

/**
 * Something open that following the agent would close, or take its file
 * from: a menu, a dialog (the command palette, a question, a name to give),
 * or a comment, reply or edit being written in the comments panel.
 */
function menuOrDialogOpen(): boolean {
  // Embedded documents render into a frame owned by the outer note.
  if (document.querySelector("[data-embedded-insertion]")) return true;
  const surfaces = document.querySelectorAll('[role="menu"], .excalidraw .context-menu, iframe[data-insert-dialog], [role="dialog"], [role="alertdialog"], [data-comments-surface] textarea');
  return Array.from(surfaces).some((surface) =>
    !surface.closest('[aria-hidden="true"], [hidden], [inert]') && surface.getClientRects().length > 0 && getComputedStyle(surface).visibility === "visible"
  );
}

/**
 * The editor for one project: an explorer, tabs of open files, each a
 * source and rendered editor, saves to this device (sync sends them), and a
 * command palette. On a desktop it sits in floating panels on a dotted
 * background: the project (its menu, share and notices), the files and the
 * account with the sync state (`sync`) down the side (SidePanels), and
 * the editor. On a phone the same panels are a files screen of their own,
 * and an open file fills the screen with a floating Back button that
 * returns to it.
 */
export function WorkspaceWorkbench({
  client,
  onLeaveGuard,
  projectId,
  projectName = "Project",
  projectServices,
  projectMenu = [],
  onShare,
  onShareFile,
  projectNotices,
  accountEmail,
  sync = null,
  onSyncNow,
  syncNowDisabled = false,
  searchFiles = null,
  onResolveConflict,
  readOnly = null,
  filesLoading = false,
  local = false,
  follow = null,
}: {
  client: WorkspaceStore;
  onLeaveGuard?: (guard: PrepareProjectLeave | null) => void;
  projectId: string;
  /** The project's name, at the top of the side panels. */
  projectName?: string;
  projectServices?: import("./mobileProject").ProjectServices;
  /** The other projects and the way home: the start of the project menu, before its actions. */
  projectMenu?: readonly MenuEntry[];
  /** Opens sharing; without it (a viewer, or offline) there is no share button. */
  onShare?: () => void;
  /** Owner-only file-link controls; absent offline, locally and in a chat's panel. */
  onShareFile?: (file: WorkspaceFileRef) => void;
  /** What the project needs to say (read-only, errors), under the project panel. */
  projectNotices?: ReactNode;
  /** The email of the account whose projects these are, known also when the sign-in service does not answer. */
  accountEmail?: string | null;
  /** The sync state, shown with the person. */
  sync?: PanelSync | null;
  /** Sync now, in the person's menu. */
  onSyncNow?: () => void;
  syncNowDisabled?: boolean;
  /** Finds this project's files by their text (the files panel's search); null when offline or signed out. */
  searchFiles?: ((query: string) => Promise<FileSearchHit[]>) | null;
  onResolveConflict?: (path: string, choice: ConflictChoice) => Promise<ConflictResolution | void>;
  /**
   * Why the project cannot be changed (the person is a viewer, or it is
   * archived), or null. Files are then shown read-only, and nothing offers to
   * create, import, rename, move or delete them; the project header says why.
   */
  readOnly?: string | null;
  /** More of the project's files are still to come, on its first download. */
  filesLoading?: boolean;
  /** The local project of someone without an account: what needs one is shown locked, linking to sign-up. */
  local?: boolean;
  /** In a chat's panel: the agent's saves to follow (see the effect that follows them). */
  follow?: AgentFollow | null;
}) {
  const { href, target, navigate } = useFileLocation();
  const locationRef = useRef({ href, target, navigate });
  useLayoutEffect(() => { locationRef.current = { href, target, navigate }; }, [href, target, navigate]);
  const hashIndex = href.indexOf('#');
  const componentHash = hashIndex >= 0 && href.startsWith('#component=', hashIndex) ? href.slice(hashIndex) : '';
  const [componentRoot, setComponentRoot] = useState<{hash: string; id?: string} | null>(null);
  useEffect(() => {
    if (!componentHash) return;
    let live = true;
    void import('../component-links/target').then(({parseComponentFragment}) => {
      if (live) setComponentRoot({hash:componentHash, id:parseComponentFragment(componentHash)?.[0][0]});
    });
    return () => {live = false;};
  }, [componentHash]);
  const [initialTarget] = useState(target);
  const [locationProblem, setLocationProblem] = useState<{ href: string; message: string; missingPath?: string } | null>(null);
  const [retryLocation, setRetryLocation] = useState(0);
  const leaveSessions = useRef(new Map<string, OperationSession>());
  const savedSessions = useRef(new Set<string>());
  const documentEmbeds = useMemo(() => new DocumentEmbedSessions(
    async path => openedFile(client, path, await client.read(path)),
  ), [client]);
  const embedSnapshot = useSyncExternalStore(documentEmbeds.subscribe, documentEmbeds.snapshot);
  const preferenceStorage = useMemo(() => ({
    getItem: (key: string) => window.localStorage.getItem(`${client.persistenceKey}:${key}`),
    setItem: (key: string, value: string) => window.localStorage.setItem(`${client.persistenceKey}:${key}`, value),
  }), [client.persistenceKey]);
  const tabListId = useId();
  const explorerSeparatorId = useId();
  const tabId = (path: string) => `${tabListId}-${encodeURIComponent(path)}`;
  const [state, dispatch] = useReducer(navigationTabTransition, emptyNavigationTabs);
  // Latest committed tabs for async completions (rename): the callback
  // closure is stale by the time a request settles, and only current
  // dirty/presence state may gate a tab relabel. Synced in an effect so
  // the render body never mutates a ref.
  const tabsRef = useRef(state.tabs);
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    tabsRef.current = documentEmbeds.operationTabs(state.tabs);
    documentEmbeds.retainTabs(state.tabs);
    for (const tab of state.tabs) {
      const dirty = documentEmbeds.dirty(tab.path);
      if (dirty !== undefined && dirty !== tab.dirty) dispatch({ type: "dirty", path: tab.path, dirty });
    }
    stateRef.current = state;
  });
  const [files, setFiles] = useState<WorkspaceFileRef[]>([]);
  // Every session takes the project's paths: the same array while they are
  // the same, so a list refresh that only changes a file's state changes none.
  const workspacePathsKey = JSON.stringify(files.map((file) => file.path));
  const workspacePaths = useMemo<readonly string[]>(() => JSON.parse(workspacePathsKey), [workspacePathsKey]);
  const [directories, setDirectories] = useState<string[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [deletedHistory, setDeletedHistory] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The version a conflict choice did not take: where its copy is.
  const [conflictCopy, setConflictCopy] = useState<{ path: string | null; text: string } | null>(null);
  const narrow = useCompactWorkbench();
  // Remembered tabs can be restored in the background. Entering a project
  // on a phone must still land on its file list, even after a previous visit.
  const installed = document.documentElement.dataset.mobileWorkbench === "1";
  const [startInFiles] = useState(installed && narrow && !embedded && initialTarget.kind === "workspace" && !initialTarget.path);
  const { geometry, folds, style: geometryStyle, sideControls } = useWorkbenchGeometry();
  // A wide explorer and a compact Files destination are independent choices.
  // Folding a window must not turn the visible sidebar into a screen that
  // covers the document. Explicitly opened Files still survives a resize.
  const [expandedSidebar, setExpandedSidebar] = useState(true);
  const [compactFiles, setCompactFiles] = useState(false);
  const [fileQuery, setFileQuery] = useState("");
  const filesTop = useRef(0);
  const rememberFiles = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const top = filesTop.current;
    node.scrollTop = top;
    // A reopened search has only its loading message until the results arrive.
    // Try again when the list grows, unless the reader has already moved.
    const observer = new ResizeObserver(() => {
      node.scrollTop = top;
      if (node.scrollTop >= top) observer.disconnect();
    });
    if (node.scrollTop < top && node.firstElementChild) observer.observe(node.firstElementChild);
    const stop = () => observer.disconnect();
    node.addEventListener("pointerdown", stop);
    node.addEventListener("wheel", stop);
    node.addEventListener("keydown", stop);
    return () => {
      stop();
      node.removeEventListener("pointerdown", stop);
      node.removeEventListener("wheel", stop);
      node.removeEventListener("keydown", stop);
      filesTop.current = node.scrollTop;
    };
  }, []);
  const sidebar = narrow ? compactFiles : expandedSidebar;
  const setSidebar = narrow ? setCompactFiles : setExpandedSidebar;
  useEffect(() => {
    // A native command can arrive after the viewport changes and before
    // React installs effects for the new layout.
    const showFiles = () => {
      if (isCompactWorkbench()) setCompactFiles(true);
      else setExpandedSidebar(true);
    };
    window.addEventListener("elaborating:show-files:v1", showFiles);
    return () => window.removeEventListener("elaborating:show-files:v1", showFiles);
  }, []);
  const [panel, setPanel] = useState(false);
  // The comments of the file on screen (from the project page), and their
  // panel; without an account the panel only links to sign-up.
  const comments = useProjectComments();
  const commentsUi = useCommentsUi();
  const [guestComments, setGuestComments] = useState(false);
  // The assistant (VITE_CHATGPT_PLAN, not in a chat's panel): it sits where the
  // comments do, and only one of the two is open at a time. Opening the
  // comments closes it.
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantBusy, setAssistantBusy] = useState(false);
  const commentsOpen = local ? guestComments : commentsUi.panelOpen;
  const [seenCommentsOpen, setSeenCommentsOpen] = useState(commentsOpen);
  if (commentsOpen !== seenCommentsOpen) {
    setSeenCommentsOpen(commentsOpen);
    if (commentsOpen) setAssistantOpen(false);
  }
  const openAssistant = (open: boolean) => {
    setAssistantOpen(open);
    if (!open) return;
    if (comments) comments.controller.setPanelOpen(false);
    else setGuestComments(false);
  };
  // The editor area, which the assistant's live view covers while it writes a file.
  const sessionsArea = useRef<HTMLDivElement>(null);
  // Element that opened the command palette; Escape/focus return goes here.
  const paletteInvoker = useRef<HTMLElement | null>(null);
  // A command already moved focus (a new file's name field): the palette gives none back.
  const keepPaletteFocus = useRef(false);
  // The project panel, whose menu button the palette returns focus to when the menu opened it.
  const projectPanel = useRef<HTMLElement>(null);
  const openPalette = (invoker: HTMLElement | null) => {
    paletteInvoker.current = invoker;
    setPaletteMode("commands");
    setPalette(true);
  };
  const explorerPanel = usePanelRef();
  const bottomPanel = usePanelRef();
  const [explorerWidth, setExplorerWidth] = useState(264);
  // A phone keeps its exit button at the same coordinate as entry.
  const [focus, setFocus] = useState(false);
  const phone = narrow && !installed;
  const [readingDown, setReadingDown] = useState(false);
  const [topHidden, setTopHidden] = useState(false);
  const [readingFile, setReadingFile] = useState(state.active);
  if (readingFile !== state.active) {
    setReadingFile(state.active);
    setReadingDown(false);
    setTopHidden(false);
    if (phone || installed) setFocus(false);
  }
  const reading = (action: "up" | "down" | "edit") => {
    if (!phone) return;
    if (action === "edit") setFocus(false);
    setReadingDown(!focus && action === "down");
  };
  useLayoutEffect(() => {
    if (!narrow || (!focus && !readingDown)) return;
    const leave = (event: Event) => {
      event.preventDefault();
      setFocus(false);
    };
    const key = (event: KeyboardEvent) => {
      // A keyboard user can reach the view switch without scrolling away
      // from a passage. Tab still moves focus by the normal browser order.
      if (event.key === "Escape" && focus) leave(event);
      else if (event.key === "Escape" || event.key === "Tab") setReadingDown(false);
    };
    if (focus) window.addEventListener("elaborating:back-from-focus", leave);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("elaborating:back-from-focus", leave);
      window.removeEventListener("keydown", key);
    };
  }, [narrow, focus, readingDown]);
  const [restingTop, setRestingTop] = useState(geometry?.top ?? 64);
  const [headerSize, setHeaderSize] = useState<{ path: string; height: number } | null>(null);
  useLayoutEffect(() => {
    const measure = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail?.path === "string" && Number.isFinite(event.detail.height))
        setHeaderSize(current => current && current.path === event.detail.path && current.height === event.detail.height ? current : event.detail);
    };
    window.addEventListener("elaborating:header-size:v1", measure);
    return () => window.removeEventListener("elaborating:header-size:v1", measure);
  }, []);
  // Older shells report only the current bar inset.
  if (!topHidden && !focus && geometry && geometry.restingTop === undefined && geometry.top !== restingTop) setRestingTop(geometry.top);
  // Rotation can move the caret before UIKit reports the final keyboard
  // frame. Don't leave that temporary scroll queued for keyboard dismissal.
  if (topHidden && geometry?.renderedKeyboard) setTopHidden(false);
  const exitFocus = useCallback(() => { setFocus(false); setTopHidden(false); }, [setFocus, setTopHidden]);
  useEffect(() => {
    const toggle = () => { setFocus(value => !value); setTopHidden(false); };
    const exit = () => { setFocus(false); setTopHidden(false); };
    let last = 0;
    const interaction = (event: Event) => {
      if (!installed || !(event instanceof CustomEvent)) return;
      // Phone fullscreen gives way to the editing controls. On desktop
      // Focus remains a writing surface regardless of where focus began.
      if (event.detail.insertDialog !== undefined) setTopHidden(false);
      if (event.detail.editing && narrow) {
        setFocus(false);
        if (!event.detail.preserveTop) setTopHidden(false);
      }
      if (typeof event.detail.scroll === "number") {
        const next = event.detail.scroll;
        if (next < 12 || next < last - 8) setTopHidden(false);
        else if (next > last + 8) setTopHidden(true);
        if (Math.abs(next - last) > 8 || next < 12) last = next;
      }
    };
    window.addEventListener("elaborating:toggle-focus:v1", toggle);
    window.addEventListener("elaborating:exit-focus:v1", exit);
    window.addEventListener("elaborating:document-interaction:v1", interaction);
    return () => {
      window.removeEventListener("elaborating:toggle-focus:v1", toggle);
      window.removeEventListener("elaborating:exit-focus:v1", exit);
      window.removeEventListener("elaborating:document-interaction:v1", interaction);
    };
  }, [state.active, narrow, installed]);
  useLayoutEffect(() => {
    window.dispatchEvent(new CustomEvent("elaborating:chrome-focus:v1", { detail: focus }));

  }, [focus]);
  useLayoutEffect(() => {
    window.dispatchEvent(new CustomEvent("elaborating:chrome-scroll:v1", { detail: topHidden && !focus }));

  }, [topHidden, focus]);
  useLayoutEffect(() => () => {
    window.dispatchEvent(new CustomEvent("elaborating:chrome-focus:v1", { detail: false }));
    window.dispatchEvent(new CustomEvent("elaborating:chrome-scroll:v1", { detail: false }));
  }, []);
  // A visible banner already clears the bar. Do not reserve that space
  // a second time between the banner and the first line of the file.
  const immersive = installed && focus;
  const showAccessNotice = narrow && !focus && Boolean(sync?.accessNotice);
  const hasBanner = narrow && !focus && Boolean(showAccessNotice || notice || conflictCopy
    || (onResolveConflict && files.some(file => file.path === state.active && file.conflict)));
  const presentation = useMemo(() => ({ installed, focus: installed && focus, exitFocus, folds,
    textScale: Math.max(0.5, Math.min(4, geometry?.textScale ?? 1)),
    topInset: !installed ? 0 : hasBanner ? 12 : documentTopInset(geometry, narrow, focus, nativeChrome()
      ? (geometry?.restingTop ?? restingTop) + (geometry?.height && geometry.height <= 500 ? (geometry.renderedKeyboard ? (geometry.restingTop === 0 ? 0 : 26) : 30) : 16)
      : headerSize?.path === state.active ? headerSize.height : undefined),
    bottomInset: !installed || focus ? 0 : Math.max(geometry?.bottom ?? 0, narrow ? 76 : 0),
  }), [focus, exitFocus, folds, installed, geometry, restingTop, narrow, headerSize, state.active, hasBanner]);
  // Where the active file's controls go in the editor's top line (desktop).
  const [tablineSlot, setTablineSlot] = useState<HTMLElement | null>(null);
  const [sideSlot, setSideSlot] = useState<HTMLElement | null>(null);
  const [bottomHeight, setBottomHeight] = useState(190);
  const [palette, setPalette] = useState(false);
  // Cmd+P finds a file; Cmd+K (and the project menu's Command palette) runs a command.
  const [paletteMode, setPaletteMode] = useState<QuickOpenMode>("files");
  const [messages, setMessages] = useState<Record<string, string | null>>({});
  const openSettings = useOpenSettings();
  const auth = useAuth();
  const routerNavigate = useNavigate();
  const router = useRouter();
  const sequence = useRef(0);
  const foregroundRead = useRef<{ controller: AbortController; nativeRequest?: string } | null>(null);
  const restoreDone = useRef(false);
  const interacted = useRef(false);
  const closedDuringRestore = useRef(new Set<string>());
  const unresolvedRestore = useRef<string[]>([]);
  const [stored] = useState<PersistedTabs | null>(() => {
    try {
      if (typeof window === "undefined") return null;
      return readPersistedTabs(preferenceStorage);
    } catch {
      return null;
    }
  });
  const [folderPrefs, setFolderPrefs] = useState<FolderPreferences>(() => {
    try {
      if (typeof window === "undefined") return defaultFolderPreferences();
      return readFolderPreferences(preferenceStorage);
    } catch {
      return defaultFolderPreferences();
    }
  });
  // A new file or folder being named: in the explorer, or in a dialog on a phone.
  const [creating, setCreating] = useState<{ kind: NewEntryKind; dir: string; initial: string; key: number } | null>(null);
  // A new key for each name field, so each one starts from its proposed name.
  const creatingKey = useRef(0);
  // Runs once the workbench menu or the palette has closed, such as a new
  // file's name field, which then keeps the focus they would give back.
  const afterClose = useRef<(() => void) | null>(null);
  const runAfterClose = () => {
    const run = afterClose.current;
    afterClose.current = null;
    run?.();
  };
  // The menu gives focus back after it finishes closing, so its own flag says not to.
  const keepMenuFocus = useRef(false);
  const afterMenu = (run: () => void) => {
    afterClose.current = run;
    keepMenuFocus.current = true;
  };
  // Last active file whose ancestors were revealed: reveal runs once per
  // actual file change, never reopening a folder the user just collapsed.
  const revealedFor = useRef<string | null>(null);
  const [listed, setListed] = useState(false);
  // Whether the files listed so far are only some of the project's: those
  // that came last are listed a moment after the project says it has them.
  const stillLoading = useRef(filesLoading);
  useLayoutEffect(() => { stillLoading.current = filesLoading; });
  const [partlyListed, setPartlyListed] = useState(filesLoading);
  const [persistReady, setPersistReady] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const refreshList = useCallback(async () => {
    try {
      const partly = stillLoading.current;
      const entries = await client.listEntries();
      setFiles(entries.files);
      setPartlyListed(partly);
      documentEmbeds.reconcilePaths(entries.files.map(file => file.path));
      setDirectories(entries.directories);
      setListed(true);
      setListError(null);
      // Prune only after a SUCCESSFUL authoritative list: vanished
      // directories leave expansion/selection, while folders backing open
      // unsaved drafts and the explicit root selection are kept. A failed
      // list never prunes: it is an error with retry, not an empty tree.
      const keep = new Set(entries.directories);
      for (const file of entries.files)
        for (const ancestor of ancestorsOf(file.path)) keep.add(ancestor);
      for (const tab of tabsRef.current) {
        if (tab.revision !== null) continue;
        for (const ancestor of ancestorsOf(tab.path)) keep.add(ancestor);
      }
      setFolderPrefs((prev) => pruneFolderPreferences(prev, [...keep]));
      return entries;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setListError(message);
      setNotice(`File list failed: ${message}`);
      return null;
    }
  }, [client, documentEmbeds]);
  // Saves on this device and changes sync brings in both refresh the list.
  // Typing into a file that already has a draft changes nothing it shows.
  useEffect(() => client.subscribe((change) => { if (change !== "drafts") void refreshList(); }), [client, refreshList]);
  useEffect(() => { if (partlyListed && !filesLoading) queueMicrotask(() => void refreshList()); }, [filesLoading, partlyListed, refreshList]);
  useEffect(() => {
    try {
      if (typeof window === "undefined") return;
      writeFolderPreferences(preferenceStorage, folderPrefs);
    } catch {
      // Storage unavailable: keep in-memory state.
    }
  }, [folderPrefs, preferenceStorage]);
  // Reveal the active file's ancestors once per actual file change
  // (opening, tab switch, or restore), without disturbing folders the
  // user collapsed afterward and without changing the active editor.
  useEffect(() => {
    const activePath = state.active;
    if (!activePath || revealedFor.current === activePath) return;
    revealedFor.current = activePath;
    setFolderPrefs((prev) => {
      if (
        ancestorsOf(activePath).every((ancestor) =>
          prev.expanded.includes(ancestor),
        )
      )
        return prev;
      return {
        ...prev,
        expanded: revealAncestors(prev.expanded, activePath),
      };
    });
  }, [state.active]);
  const toggleFolder = useCallback((path: string) => {
    setFolderPrefs((prev) => ({
      ...prev,
      expanded: prev.expanded.includes(path)
        ? prev.expanded.filter((entry) => entry !== path)
        : [...prev.expanded, path].slice(-MAX_EXPANDED_FOLDERS),
    }));
  }, []);
  // null: use the selected file's parent, or the project root without a file.
  const folderChoice = useRef(0);
  const selectFolder = useCallback((path: string | null) => {
    folderChoice.current++;
    setFolderPrefs((prev) =>
      prev.selectedFolder === path ? prev : { ...prev, selectedFolder: path },
    );
  }, []);
  const refreshFiles = useCallback(async () => { await refreshList(); }, [refreshList]);
  // The folder's expanded state goes with it (see followFolderMove).
  const followFolder = useCallback((from: string, to: string) => {
    setFolderPrefs((prev) => followFolderMove(prev, from, to));
  }, []);
  // One move, delete or following pass at a time. `settling` is part of the
  // same renders as the tabs: false again only once they show what it did.
  const fileOperation = useRef(false);
  const [settling, setSettling] = useState(false);
  const moves = useFileMoves({ client, tabs: tabsRef, sessions: leaveSessions, busyRef: fileOperation, onBusy: setSettling, dispatch, notify: setNotice, onFolderMove: followFolder });
  // Tabs of deleted files close, as a close does; their edits were settled before the delete.
  const closeDeleted = useCallback((paths: string[], preserveLocation: boolean) => {
    const gone = new Set(paths);
    for (const path of paths) documentEmbeds.forget(path);
    for (const path of paths) closedDuringRestore.current.add(path);
    const open = stateRef.current.tabs.filter((tab) => gone.has(tab.path));
    if (open.length === 0) return;
    interacted.current = true;
    if (stateRef.current.active !== null && gone.has(stateRef.current.active)) dispatch({ type: "request", sequence: ++sequence.current });
    for (const tab of open) dispatch({ type: "close", path: tab.path, discard: true, preserveLocation });
    if (restoreDone.current) setPersistReady(true);
  }, [documentEmbeds]);
  const deletes = useFileDeletes({ client, tabs: tabsRef, sessions: leaveSessions, busyRef: fileOperation, onBusy: setSettling, notify: setNotice, onDeleted: closeDeleted });
  const isActive = useCallback((path: string) => stateRef.current.active === path, []);
  const sessionSettled = useFollowedFiles({ client, files, open: state.tabs, tabsRef, isActive, sessionsRef: leaveSessions, savedRef: savedSessions, embeds: documentEmbeds, busyRef: fileOperation, settling, dispatch, notify: setNotice });
  const registerSession = useCallback((path: string, session: OperationSession | null) => {
    if (session) leaveSessions.current.set(path, session); else leaveSessions.current.delete(path);
    if (session) sessionSettled(session);
    if (session?.state().reconciled) {
      savedSessions.current.add(path);
      const location = locationRef.current;
      // The native project route is a destination in its own right. A
      // reconnecting tab behind it must never take over the user's Back.
      if (document.documentElement.dataset.nativeProjectBrowser !== "1" && stateRef.current.active === path &&
          location.target.kind === "workspace" && location.target.projectId === projectId && location.target.path === null) {
        // A local picker/new note becomes linkable only once its live session
        // confirms a saved base. A same-named server list entry is insufficient.
        void location.navigate(projectId, path, true);
      }
    } else savedSessions.current.delete(path);
  }, [projectId, sessionSettled]);
  // Drafts on this device are durable, so leaving keeps them rather than refusing.
  useLayoutEffect(() => {
    onLeaveGuard?.(() => prepareProjectLeave(leaveSessions.current, true, () => client.flushLocalDrafts()));
    return () => onLeaveGuard?.(null);
  }, [client, onLeaveGuard]);
  // `arriving`: a note or drawing opened to follow an agent shows empty at
  // first and fills in (TabFile.arriving), unless it has edits kept here.
  const openPath = useCallback(
    async (path: string, options: { nativeRequest?: string; fromLocation?: boolean; componentId?: string; arriving?: boolean; replaceFile?: boolean } = {}): Promise<boolean> => {
      const { nativeRequest, fromLocation, arriving, replaceFile } = options;
      setLocationProblem(null);
      if (!fromLocation) interacted.current = true;
      foregroundRead.current?.controller.abort();
      const controller = new AbortController();
      foregroundRead.current = { controller, nativeRequest };
      const request = ++sequence.current;
      const choice = folderChoice.current;
      dispatch({ type: "request", sequence: request, fromLocation });
      const preview = !fromLocation && !replaceFile && prepareFileVisit();
      if (preview) {
        await preview;
        if (sequence.current !== request) return false;
      }
      if (stateRef.current.tabs.some((tab) => tab.path === path)) {
        if (fromLocation && !savedSessions.current.has(path) && !stateRef.current.tabs.find(tab => tab.path === path)?.revision) {
          setLocationProblem({ href: locationRef.current.href, message: `${path} is an unsaved local file. Save it before using a file link.` });
          return false;
        }
        dispatch({ type: "select", path, fromLocation, replaceFile });
        // A tab close echoes the already selected file in the URL. A
        // different file chosen by Back or search is a fresh selection.
        if (!fromLocation || stateRef.current.active !== path) selectFolder(null);
        if (restoreDone.current && stateRef.current.active !== path)
          setPersistReady(true);
        return true;
      }
      setNotice(`Opening ${path}…`);
      try {
        const read = await client.read(path, controller.signal);
        const opened = arriving ? fileToOpen(path, read) : await openedFile(client, path, read);
        if (sequence.current !== request) return false;
        if (fromLocation && read.savedContent === null) throw new Error("This file exists only as an unsaved local draft. Save it before using a file link.");
        unresolvedRestore.current = unresolvedRestore.current.filter(
          rememberedPath => rememberedPath !== path,
        );
        dispatch({
          type: "opened",
          sequence: request,
          fromLocation,
          replaceFile,
          file: {
            ...opened,
            ...(arriving && read.revision !== null && read.content === read.savedContent ? { arriving } : {}),
          },
        });
        if (choice === folderChoice.current) selectFolder(null);
        if (sequence.current === request) setNotice(null);
        if (restoreDone.current) setPersistReady(true);
        return true;
      } catch (error) {
        // A component link names a saved file by ID. The read of its old
        // path can finish before the file list reflects a rename. Let the
        // location effect follow that ID before reporting a broken link.
        if (sequence.current === request && options.componentId) {
          const entries = await refreshList();
          const moved = entries?.files.find(file => file.server?.id === options.componentId);
          if (moved && moved.path !== path) return false;
        }
        if (sequence.current === request) {
          if (nativeRequest) {
            setNotice(null);
            throw error;
          }
          setNotice(
            `Open failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          if (fromLocation) setLocationProblem({
            href: locationRef.current.href,
            message: `Cannot open ${path}: ${error instanceof Error ? error.message : String(error)}`,
            missingPath: isMissingFileError(error) ? path : undefined,
          });
        }
        return false;
      }
    },
    [client, selectFolder, refreshList],
  );
  // A link in a note can name a place in the file it opens, where that file's editor then goes.
  const [linked, setLinked] = useState<LinkedPlace | null>(null);
  const openLinked = useCallback(async (path: string, id: string | null = null) => {
    if ((await openPath(path)) && id !== null) setLinked({ path, id });
  }, [openPath]);
  // A choice can give a file another name, as when the one it was given here is taken. It is opened again under that.
  const renamedTo = useRef(new Map<string, string>());
  const closeSettled = async (path: string) => {
    const now = renamedTo.current.get(path);
    renamedTo.current.delete(path);
    // Opened first: closing the last tab changes the location, which stops a file being opened.
    if (now) await openPath(now);
    closeDeleted([path], false);
  };
  const onDevice = async (path: string) => (await client.listEntries()).files.some((file) => file.path === path);
  const resolveConflict = async (path: string, choice: ConflictChoice, typingStopped = false) => {
    // The editor has finished and stored its edits (settleChoice), and goes on taking new ones.
    await client.flushLocalDrafts();
    const resolution = await onResolveConflict?.(path, choice);
    const copy = resolution?.retainedPaths[0];
    const words = [
      copy ? `${choice === "mine" ? "The other" : "Your"} version is in ${copy}.` : resolution?.inHistory ? NO_ROOM : resolution?.nowAt ? nowAtWords(resolution.nowAt) : "",
      typingStopped ? TYPING_STOPPED : "",
    ].filter(Boolean).join(" ");
    setConflictCopy(words ? { path: copy ?? null, text: words } : null);
    renamedTo.current.delete(path);
    if (resolution?.nowAt) {
      renamedTo.current.set(path, resolution.nowAt);
      // "Renamed a.md to b.md." is no longer so.
      setNotice(null);
    }
    // The choice is made, whatever becomes of the list.
    await refreshFiles().catch(() => {});
    // What was left of a diagram whose code went meanwhile is settled, so its tab has nothing to show: its canvas opens as the drawing it is now.
    if (choice === "mine" && !(await onDevice(path))) {
      const canvas = companionPaths(path)[0];
      if (canvas && (await onDevice(canvas))) renamedTo.current.set(path, canvas);
      await closeSettled(path);
    }
    return resolution;
  };
  const resolveImageConflict = async (path: string, choice: ConflictChoice) => {
    const resolution = await resolveConflict(path, choice);
    if (!(await onDevice(path))) await closeSettled(path);
    return resolution;
  };
  useLayoutEffect(() => { documentEmbeds.setOpen(path => { void openPath(path); }); }, [documentEmbeds, openPath]);
  const componentId = componentRoot?.hash === componentHash ? componentRoot.id : undefined;
  const canonicalComponentPath = componentId && files.find(file => file.server?.id === componentId)?.path;
  const conflictingIdentity = Boolean(componentId && target.kind === 'workspace' && files.some(file =>
    file.path === target.path && file.server && file.server.id !== componentId));
  // Back and Forward keep this workbench mounted. Returning to the
  // project's entry must reveal Files without closing the parked editors.
  // An unsaved new file can also have a project URL, so ignore URL writes.
  useLayoutEffect(() => {
    if (!installed || !narrow || embedded || document.documentElement.dataset.nativeProjectBrowser === "1") return;
    return router.history.subscribe(({ location, action }) => {
      if (action.type === "PUSH" || action.type === "REPLACE") return;
      const next = parseProjectLocation(location.href);
      if (next.kind !== "project" || next.projectId !== projectId) return;
      setCompactFiles(false);
      if (!next.path) dispatch({ type: "show-files", sequence: ++sequence.current });
    });
  }, [router, narrow, projectId, installed]);
  // Consume location changes once. Every new target invalidates outstanding reads,
  // including invalid links and a move back to a workspace with no file target.
  useLayoutEffect(() => {
    foregroundRead.current?.controller.abort();
    ++sequence.current;
    dispatch({ type: "request", sequence: sequence.current, fromLocation: true });
    if (target.kind === "workspace" && target.projectId === projectId && target.path) {
      if (componentHash && componentRoot?.hash !== componentHash) return;
      if (canonicalComponentPath && canonicalComponentPath !== target.path) {
        void navigate(projectId, canonicalComponentPath, true, false, componentHash);
        return;
      }
      if (conflictingIdentity) return;
      // Synchronize the external router location with its file read/session.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void openPath(target.path, { fromLocation: true, componentId });
    }
  }, [href, target, projectId, openPath, retryLocation, componentHash, componentRoot, componentId, canonicalComponentPath, conflictingIdentity, navigate]);
  // A deep link can arrive before sync brings its file to this device.
  // Retry when that exact path appears; other list refreshes leave it alone.
  const listedTarget = target.kind === "workspace" && target.projectId === projectId
    && target.path && workspacePaths.includes(target.path) ? target.path : null;
  const retriedTarget = useRef<string | null>(null);
  useEffect(() => {
    if (retriedTarget.current !== listedTarget) retriedTarget.current = null;
    if (conflictingIdentity || !listedTarget || retriedTarget.current === listedTarget || locationProblem?.href !== href
      || locationProblem.missingPath !== listedTarget) return;
    retriedTarget.current = listedTarget;
    void openPath(listedTarget, { fromLocation: true, componentId });
  }, [listedTarget, locationProblem, href, openPath, conflictingIdentity, componentId]);
  useEffect(() => {
    const requests = sequence;
    return () => { foregroundRead.current?.controller.abort(); ++requests.current; };
  }, []);

  const appliedCommand = useRef(0);
  useLayoutEffect(() => {
    const command = state.locationCommand;
    if (!command || command.version === appliedCommand.current) return;
    appliedCommand.current = command.version;
    const tab = state.tabs.find(tab => tab.path === command.path);
    const saved = tab && (savedSessions.current.has(tab.path) || Boolean(tab.revision) && tab.savedContent !== null);
    // The file a component's link is to, under its new name.
    const hash = saved && tab.path === canonicalComponentPath ? componentHash : undefined;
    void navigate(projectId, (saved || nativeChrome()) && tab ? tab.path : null, command.replace, false, hash);
  }, [state.locationCommand, state.tabs, navigate, projectId, canonicalComponentPath, componentHash]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const entries = await refreshList();
      if (cancelled) return;
      const defaultFile = entries?.files.find(file => file.path === "notes/notebook.mdx")
        ?? entries?.files.find(file => kindForPath(file.path) === "note");
      const paths = stored?.openPaths ?? (initialTarget.kind === "workspace" && initialTarget.path === null
        ? defaultFile ? [defaultFile.path] : [] : []);
      const shownFirst = (initialTarget.kind === "workspace" && initialTarget.path) || (stored?.activePath ?? defaultFile?.path);
      const results = await Promise.all(paths.map(async path => {
        try {
          const read = await client.read(path);
          // The others go live once they are on screen.
          return { ...(path === shownFirst ? await openedFile(client, path, read) : fileToOpen(path, read)), ok: true as const };
        }
        catch (error) { return { path, ok: false as const, error }; }
      }));
      if (cancelled) return;
      const successes: TabFile[] = [];
      const transient: string[] = [];
      for (const result of results) {
        if (closedDuringRestore.current.has(result.path)) continue;
        if (result.ok) successes.push(result);
        else if (isMissingFileError(result.error)) continue;
        else transient.push(result.path);
      }
      unresolvedRestore.current = transient;
      const current = locationRef.current.target;
      dispatch({ type: "restored", files: successes, order: stored?.openPaths, activePath: stored?.activePath ?? defaultFile?.path ?? null,
        activate: !startInFiles && document.documentElement.dataset.nativeProjectBrowser !== "1" && !interacted.current && current.kind === "workspace" && current.path === null });
      restoreDone.current = true;
      setPersistReady(true);
      // A remembered tab whose file is gone (deleted or renamed elsewhere, for
      // example by an agent) had nothing unsaved, since a draft would still
      // read: it just closes, without a warning.
      if (transient.length) setNotice(`Could not restore ${transient.length} tab(s) due to a temporary error; remembered tabs kept. Refresh to retry.`);
    })();
    return () => { cancelled = true; };
  }, [client, stored, initialTarget, refreshList, startInFiles]);
  useEffect(() => {
    if (!persistReady) return;
    try {
      writePersistedTabs(
        preferenceStorage,
        retainUnrestoredTabs(
          toPersistedTabs(
            state.tabs,
            state.active,
            state.tabs.map((tab) => tab.path),
          ),
          stored,
          unresolvedRestore.current,
        ),
      );
    } catch {
      // Storage unavailable: keep in-memory tabs.
    }
  }, [state.tabs, state.active, persistReady, stored, preferenceStorage]);
  const addDraft = useCallback((file: TabFile) => {
    selectFolder(null);
    interacted.current = true;
    const request = ++sequence.current;
    dispatch({ type: "request", sequence: request });
    dispatch({ type: "opened", sequence: request, file });
    setCompactFiles(false);
    if (restoreDone.current) setPersistReady(true);
  }, [selectFolder]);
  /** Names new files and folders must not take: every file, open unsaved tab and folder. */
  const takenNames = useCallback(
    () => ({ files: [...files.map((file) => file.path), ...stateRef.current.tabs.map((tab) => tab.path)], dirs: directories }),
    [directories, files],
  );
  /**
   * Ask for a new file or folder's name in the selected folder, the selected
   * file's parent, or the root. Show an inline field in the explorer, opening
   * it if hidden, or a dialog on a phone.
   */
  const startCreate = useCallback(
    (kind: NewEntryKind) => {
      const selected = folderPrefs.selectedFolder ?? parentDirOf(stateRef.current.active ?? "");
      const dir = selected === "" || directories.includes(selected) ? selected : "";
      const taken = takenNames();
      setCreating({ kind, dir, initial: proposedName(kind, dir, [...taken.files, ...taken.dirs]), key: ++creatingKey.current });
      if (narrow) return;
      setSidebar(true);
      // Open the folder the field shows in.
      if (dir !== "") setFolderPrefs((prev) => ({ ...prev, expanded: revealAncestors(prev.expanded, joinFolder(dir, "untitled")) }));
    },
    [directories, folderPrefs.selectedFolder, narrow, takenNames, setSidebar],
  );
  /** Create what `creating` names, saved at once, and open a file in its tab. A refusal is thrown for the field to show. */
  const createEntry = useCallback(
    async (target: { kind: NewEntryKind; dir: string }, name: string, announceFolder = true) => {
      const taken = takenNames();
      if (target.kind === "folder") {
        const problem = newFolderError(target.dir, name, taken);
        if (problem) throw new Error(problem);
        const created = await client.createDirectory(joinFolder(target.dir, name));
        await refreshList();
        setFolderPrefs((prev) => ({
          selectedFolder: created.path,
          // Reveal the new folder itself by revealing a file inside it.
          expanded: revealAncestors(prev.expanded, joinFolder(created.path, "untitled")),
        }));
        setCreating(null);
        if (announceFolder) setNotice(`Created folder ${created.path}.`);
        return;
      }
      const checked = newFilePath(target.kind, target.dir, name, taken);
      if ("error" in checked) throw new Error(checked.error);
      // A drawing starts as an empty scene, a diagram as a small example
      // whose generated files appear on its first save, and a note empty.
      const content = target.kind === "drawing" ? '{"type":"excalidraw","version":2,"elements":[]}' : target.kind === "diagram" ? FLOW_D2_EXAMPLE : "";
      let saved;
      try {
        saved = await client.write(checked.path, { content, expectedRevision: null });
      } catch (cause) {
        if (cause instanceof LocalConflictError) throw new Error(`${checked.path} already exists. Choose another name.`);
        throw cause;
      }
      await refreshList();
      setCreating(null);
      addDraft({ path: checked.path, content, revision: saved.revision });
    },
    [addDraft, client, refreshList, takenNames],
  );
  // What the assistant's host reads when the assistant asks: the latest of each.
  const assistantState = useRef<AssistantHostState | null>(null);
  useLayoutEffect(() => {
    if (!import.meta.env.VITE_CHATGPT_PLAN) return;
    assistantState.current = {
      files,
      readOnly,
      comments,
      takenNames,
      openPath,
      refreshList,
      tabs: () => stateRef.current.tabs,
      sessions: () => leaveSessions.current,
      land: (file) => {
        interacted.current = true;
        dispatch({ type: "assistant-edit", file });
        if (restoreDone.current) setPersistReady(true);
      },
      liveContainer: () => sessionsArea.current,
      reveal: () => {
        setCompactFiles(false);
      },
    };
  });
  const [assistantHost, setAssistantHost] = useState<AssistantHost | null>(null);
  useEffect(() => {
    // Made once the workbench has rendered: the host reads its latest state through the ref above.
    if (import.meta.env.VITE_CHATGPT_PLAN && !embedded) setAssistantHost(makeAssistantHost(projectId, client, () => assistantState.current!));
  }, [projectId, client]);
  const validateNew = (target: { kind: NewEntryKind; dir: string }) => (name: string) => {
    if (target.kind === "folder") return newFolderError(target.dir, name, takenNames());
    const checked = newFilePath(target.kind, target.dir, name, takenNames());
    return "error" in checked ? checked.error : null;
  };
  /**
   * Rename a new file that was never saved: its draft takes the new name,
   * with the latest text in its editor, and its tab follows. It is saved
   * under that name when it is saved.
   */
  const renameNewFile = useCallback(
    async (path: string, name: string, interactive = true) => {
      const slash = path.lastIndexOf("/");
      const to = slash === -1 ? name : `${path.slice(0, slash)}/${name}`;
      const session = leaveSessions.current.get(path);
      session?.freeze();
      try {
        await session?.persistDraft?.();
        await client.flushLocalDrafts();
        await client.renameDraft(path, to);
        const renamed = await client.read(to);
        moveProjectView(client.persistenceKey, path, to);
        dispatch({ type: "draft-renamed", from: path, to, content: renamed.content, preserveLocation: !interactive });
        await refreshList();
        if (interactive) setNotice(`Renamed ${path} to ${to}. It is not saved yet.`);
      } catch (error) {
        if (!interactive) throw error;
        setNotice(`Rename refused: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        session?.release();
      }
    },
    [client, refreshList],
  );
  /**
   * Copy a file to "<name> copy" in its folder as it is on screen, unsaved
   * edits included, saved at once and opened in a new tab. The original is
   * not changed. A diagram's generated canvas and sidecar are copied with it,
   * so the copy keeps its layout and canvas edits. Every way to duplicate (a
   * menu, ⌘D / Ctrl+D, the command palette) comes here, and waits here for a
   * rendered edit that is still finishing, so the copy has it.
   */
  const duplicateFile = useCallback(
    async (path: string, interactive = true) => {
      try {
        await leaveSessions.current.get(path)?.whenEditFinished?.();
        await leaveSessions.current.get(path)?.persistDraft?.();
        await client.flushLocalDrafts();
        const taken = takenNames();
        const to = duplicatePath(path, [...taken.files, ...taken.dirs]);
        // A live note is copied as it is on screen.
        const content = leaveSessions.current.get(path)?.text?.() ?? (await newestWorkspace(client).read(path)).content;
        const generated = kindForPath(path) === "diagram" ? companionPaths(path) : [];
        const copies = await Promise.all(generated.map(async (from, index) => ({ path: companionPaths(to)[index], file: await readDiagramCompanion(client, from) })));
        const saved = await client.save([
          { kind: "write", path: to, content, expectedRevision: null, reserveCompanions: true },
          ...copies.flatMap((copy) => (copy.file ? [{ kind: "write" as const, path: copy.path, content: copy.file.content, expectedRevision: null }] : [])),
        ]);
        await refreshList();
        addDraft({ path: to, content, revision: saved.find((file) => file.path === to)?.revision ?? saved[0].revision });
        if (interactive) setNotice(`Duplicated ${path} as ${to}.`);
      } catch (error) {
        if (!interactive) throw error;
        setNotice(`Duplicate failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [addDraft, client, refreshList, takenNames],
  );
  const importFile = useCallback(
    async (file: File) => {
      try {
        const { readProjectFile } = await import("./projectImport");
        const opened = await readProjectFile(file, state.tabs);
        if (importNameTaken(opened.name, takenNames()))
          throw new Error("A drawing or diagram already uses this name. Choose another name.");
        const kind = kindForPath(opened.name);
        if (kind === "drawing" || kind === "diagram") {
          const saved = await client.write(opened.name, {
            content: opened.text,
            expectedRevision: null,
          });
          await refreshList();
          addDraft({
            path: opened.name,
            content: opened.text,
            revision: saved.revision,
          });
        } else
          addDraft({ path: opened.name, content: opened.text, revision: null });
      } catch (error) {
        setNotice(
          `Import failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    [addDraft, client, refreshList, state.tabs, takenNames],
  );
  const onState = useCallback(
    (path: string, dirty: boolean, message: string | null) => {
      dispatch({ type: "dirty", path, dirty });
      setMessages((prev) =>
        prev[path] === message ? prev : { ...prev, [path]: message },
      );
    },
    [],
  );
  const tabReorder = useTabReorder(state.tabs.map(tab => tab.path), drop => {
    interacted.current = true;
    dispatch({ type: "reorder", ...drop });
    if (restoreDone.current) setPersistReady(true);
  });
  const selectTab = (path: string) => {
    selectFolder(null);
    interacted.current = true;
    dispatch({ type: "request", sequence: ++sequence.current });
    dispatch({ type: "select", path, replaceFile: true });
    if (
      restoreDone.current &&
      state.active !== path &&
      state.tabs.some((tab) => tab.path === path)
    )
      setPersistReady(true);
  };
  const closingTab = useRef(false);
  const closeTab = async (path: string) => {
    if (closingTab.current) return;
    closingTab.current = true;
    const frozen = new Map<string, OperationSession>();
    let discarded = false;
    try {
      // Even when a shared session stays mounted, its closing iframe can
      // have accepted keys that have yet to reach the source buffer.
      const finishEdits = async () => {
        const paths = documentEmbeds.treePaths(path);
        await Promise.all(paths.map(current => leaveSessions.current.get(current)?.whenEditFinished?.()));
        return paths;
      };
      await finishEdits();
      const tab = stateRef.current.tabs.find(tab => tab.path === path);
      if (!tab) return;
      const retained = documentEmbeds.isEmbedded(path);
      const ownState = leaveSessions.current.get(path)?.state();
      // Live text is kept on this device and sent, whether its tab is open or not.
      if (!retained && !ownState?.live && (ownState ? ownState.dirty || ownState.pending : tab.dirty) &&
          !await confirmAction(
            `Close ${path} and discard unsaved changes? Cancel to keep editing or save first.`,
            { confirmLabel: "Discard" },
          )) return;
      // Re-read sessions and dependencies after the dialog. A subsequent
      // edit must settle before freezing, otherwise the freeze rejects it.
      const currentPaths = await finishEdits();
      for (const current of currentPaths) {
        const session = leaveSessions.current.get(current);
        if (!session) continue;
        const state = session.state();
        if (state.pending || state.saving) throw new Error(`${current} still has an operation in progress. Try closing the tab again when it finishes.`);
        session.freeze();
        frozen.set(current, session);
      }
      // Discard belongs only to the closing file. Descendants keep their
      // local drafts even when this was their last visible editing frame.
      for (const current of currentPaths) {
        if (current !== path || retained) await leaveSessions.current.get(current)?.persistDraft?.();
      }
      await client.flushLocalDrafts();
      if (!retained) {
        if (!ownState?.live) await client.discardLocalDraft(path);
        discarded = true;
        documentEmbeds.forget(path);
        if (stateRef.current.active === path) dispatch({ type: "request", sequence: ++sequence.current });
        closedDuringRestore.current.add(path);
      }
      interacted.current = true;
      dispatch({ type: "close", path, discard: true });
      if (ownState?.draft && !retained) setNotice("Your draft is kept on this device.");
      if (restoreDone.current) setPersistReady(true);
    } catch (error) {
      setNotice(`Close stopped: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      for (const [current, session] of frozen) if (!discarded || current !== path) session.release();
      closingTab.current = false;
    }
  };
  // In a chat's panel the workbench follows the agent (`follow`): once a
  // save one of the person's agents made to a note, drawing or diagram has
  // synced here, that file opens, or its tab comes forward, unless it is the
  // one on screen (which takes the save itself). A note or drawing that
  // opens this way fills in as if the agent were making it now
  // (TabFile.arriving). Several saves in a row: the latest. Nothing happens
  // while the person is in the middle of something: unsaved edits (or an
  // edit finishing) in the file on screen, a key, press or wheel in the
  // panel in the last FOLLOW_QUIET_MS (the note's frame reports its own), a
  // menu or dialog open, a comment being written or attached, or a new
  // file being named. The Agent changes count and the files panel show the
  // save anyway.
  const agentSave = useSyncExternalStore(follow?.subscribe ?? noSubscription, follow?.getState ?? noSave);
  const usedAt = useRef(-Infinity);
  const markUsed = useCallback(() => {
    usedAt.current = performance.now();
  }, []);
  useEffect(() => {
    if (!follow) return;
    const inputs = ["keydown", "pointerdown", "wheel", "touchstart"];
    for (const type of inputs) window.addEventListener(type, markUsed, { capture: true, passive: true });
    return () => {
      for (const type of inputs) window.removeEventListener(type, markUsed, { capture: true });
    };
  }, [follow, markUsed]);
  // The latest save, when it was first seen, and whether it was dealt with.
  const following = useRef<{ save: AgentSave; at: number; done: boolean } | null>(null);
  const [followAttempt, retryFollow] = useReducer((attempt: number) => attempt + 1, 0);
  const commentDraft = commentsUi.request !== null || commentsUi.attaching !== null;
  useEffect(() => {
    if (agentSave && following.current?.save !== agentSave) following.current = { save: agentSave, at: performance.now(), done: false };
    const current = following.current;
    if (!current || current.done) return;
    const { save, at } = current;
    const now = performance.now();
    if (now - at > FOLLOW_WITHIN_MS || usedAt.current >= at || now - usedAt.current < FOLLOW_QUIET_MS) {
      current.done = true;
      return;
    }
    const listed = files.find((file) => file.path === save.path);
    if (!listed?.server || listed.server.version < save.version) return;
    const active = stateRef.current.active;
    if ((save.path === active && !compactFiles) || creating !== null || commentDraft || menuOrDialogOpen()) {
      current.done = true;
      return;
    }
    const open = active === null ? null : leaveSessions.current.get(active)?.state();
    const busy = open?.dirty || open?.pending || open?.saving || stateRef.current.tabs.some((tab) => tab.path === active && tab.dirty);
    // A diagram generates and saves its canvas on first open. It can settle
    // without another file-list notification. Only the latest save can wait.
    if (active && kindForPath(active) === "diagram" && (!open || busy)) {
      const timer = setTimeout(retryFollow, 200);
      return () => clearTimeout(timer);
    }
    current.done = true;
    if (busy) return;
    interacted.current = true;
    // Synchronize the agent's saves (an outside store) with the tabs, and on a phone show the file.
    setCompactFiles(false);
    if (save.path === active) return;
    if (stateRef.current.tabs.some((tab) => tab.path === save.path)) {
      dispatch({ type: "request", sequence: ++sequence.current });
      dispatch({ type: "select", path: save.path, replaceFile: true });
      if (restoreDone.current) setPersistReady(true);
      return;
    }
    // A file with edits kept on this device, or a conflict to resolve, opens as it is.
    void openPath(save.path, { arriving: kindForPath(save.path) !== "diagram" && !listed.draft && !listed.conflict, replaceFile: true });
  }, [agentSave, commentDraft, compactFiles, creating, files, followAttempt, openPath]);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "." && !narrow) {
        event.preventDefault();
        setFocus((v) => !v);
        return;
      }
      // Capture runs before CodeMirror. Let touch Source handle formatting
      // without opening the explorer or diagnostics over the selection.
      if ((key === "b" || key === "`") && event.target instanceof Element && event.target.closest(".touch-source")) return;
      if (key === "b" || key === "j" || key === "`" || key === "k" || key === "p") {
        event.preventDefault();
        event.stopPropagation();
        if (key === "b") setSidebar((v) => !v);
        else if (key === "k" || key === "p") {
          // Opens that list; switches to it from the other one; closes it when it shows.
          const mode = key === "p" ? "files" : "commands";
          if (!palette && document.activeElement instanceof HTMLElement)
            paletteInvoker.current = document.activeElement;
          setPalette(!palette || paletteMode !== mode);
          setPaletteMode(mode);
        }
        else { setPanel((v) => !v); if (narrow) setSidebar(true); }
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [narrow, palette, paletteMode, setSidebar]);
  // ⌘D / Ctrl+D duplicates the active file, in place of the browser's
  // bookmark shortcut. The code editor and the canvases keep their own ⌘D
  // (select the next match, duplicate the selection), and text fields and
  // dialogs are left alone.
  useEffect(() => {
    if (readOnly) return;
    const apple = isApplePlatform();
    function key(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "d" || event.altKey || event.shiftKey) return;
      if (apple ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
      const path = stateRef.current.active;
      const target = event.target instanceof Element ? event.target : null;
      if (!path || target?.closest('.monaco-editor, .excalidraw, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      void duplicateFile(path);
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [duplicateFile, readOnly]);
  // Open unsaved tabs that are not server files appear in the visual
  // tree marked as drafts, without posing as saved files.
  const targetPath = target.kind === "workspace" && target.projectId === projectId ? target.path : null;
  const invalidLink = target.kind === "invalid" ? target.message
    : target.projectId !== projectId ? "That link is for another project." : null;
  const linkProblem = invalidLink ?? (conflictingIdentity ? "The linked document no longer exists at this location." : locationProblem?.href === href ? locationProblem.message : null);
  // An explicit tab selection has already opened the new file. While its
  // URL catches up, treating the old URL as an incoming link would hide the
  // editor and its actions for a frame. Incoming navigation clears the
  // outbound command in navigationTabTransition before the next paint.
  const awaitingTarget = Boolean(targetPath && targetPath !== state.active && !state.locationCommand);
  const hideSessions = Boolean(linkProblem || awaitingTarget);
  const navigationOutsideSession = hideSessions;
  // A drawing or a diagram on screen is the comments panel's file (a note's
  // session says so itself, as it also places the threads in its text).
  // A diagram's element comments hang on its generated canvas file.
  const commentsPath = !hideSessions && state.active && kindForPath(state.active) !== "note" && kindForPath(state.active) !== "text" && kindForPath(state.active) !== "image" ? state.active : null;
  const commentsServer = commentsPath ? (files.find((file) => file.path === commentsPath)?.server ?? null) : null;
  const commentsFileId = commentsServer?.id ?? null;
  const commentsVersion = commentsServer?.version ?? null;
  const canvasPath = commentsPath && kindForPath(commentsPath) === "diagram" ? nativePathFor(commentsPath) : null;
  const canvasServer = canvasPath ? (files.find((file) => file.path === canvasPath)?.server ?? null) : null;
  const canvasFileId = canvasServer?.id ?? null;
  const canvasVersion = canvasServer?.version ?? null;
  const commentsController = comments?.controller ?? null;
  useEffect(() => {
    if (!commentsController || !commentsPath) return;
    const file = commentsFileId !== null && commentsVersion !== null ? { path: commentsPath, fileId: commentsFileId, fileVersion: commentsVersion } : null;
    const elements = canvasPath === null ? undefined : canvasFileId !== null && canvasVersion !== null ? { path: canvasPath, fileId: canvasFileId, fileVersion: canvasVersion } : null;
    commentsController.show({ path: commentsPath, file, ...(elements === undefined ? {} : { elements }) });
    return () => commentsController.leave(commentsPath);
  }, [commentsController, commentsPath, commentsFileId, commentsVersion, canvasPath, canvasFileId, canvasVersion]);
  const openFromNavigation = async (path: string) => {
    if (await openPath(path, { replaceFile: true })) { setCompactFiles(false); }
  };
  const serverPaths = new Set(files.map((file) => file.path));
  const draftPaths = state.tabs
    .filter((tab) => tab.revision === null && !serverPaths.has(tab.path))
    .map((tab) => tab.path);
  // A D2 diagram's generated canvas and layout files stay out of the tree.
  const visiblePaths = hideGeneratedFiles(files.map((file) => file.path));
  const tree = buildFolderTree(visiblePaths, directories, draftPaths);
  // A file with no saved copy: renaming it only changes the name it will be saved under.
  const neverSaved = (path: string) => draftPaths.includes(path) || files.some((file) => file.path === path && file.revision === null);
  const writableFolder = !readOnly && !embedded && !targetPath;
  const mobileFiles = installed && <MobileFiles {...{
    enabled: listed && !listError && !invalidLink,
    projectId, href, title: projectName, directories,
    visible: visiblePaths, drafts: draftPaths, problem: listError ?? invalidLink,
    failedPath: linkProblem && targetPath ? targetPath : undefined,
    failedAttempt: locationProblem?.href === href ? locationProblem : undefined,
    // The native alert already says the file couldn't open. The web banner
    // includes the path in its heading as well as in the missing-file error.
    openError: !conflictingIdentity && locationProblem?.href === href && locationProblem.missingPath === targetPath
      ? "This file isn’t in the project. Check the link or choose another file."
      : linkProblem?.slice(0, 2000),
    retryLink: () => setRetryLocation(n => n + 1),
    project: projectServices && { ...projectServices, client, readOnly,
      dirty: path => {
        const edit = leaveSessions.current.get(path)?.state();
        return Boolean(edit?.dirty || edit?.pending || edit?.saving || stateRef.current.tabs.some(tab => tab.path === path && tab.dirty));
      },
      refresh: refreshList,
    },
    open: openFromNavigation,
    trackedOpen: {
      start: async (path, request) => {
        const opened = await openPath(path, { replaceFile: true, nativeRequest: request });
        if (opened) setCompactFiles(false);
        return opened;
      },
      cancel: request => {
        if (foregroundRead.current?.nativeRequest !== request) return;
        foregroundRead.current.controller.abort();
        foregroundRead.current = null;
        dispatch({ type: "request", sequence: ++sequence.current });
        setNotice(null);
      },
    },
    keepDraft: readOnly || hideSessions ? undefined : async path => {
      const session = leaveSessions.current.get(path);
      const current = () => stateRef.current.active === path && session === leaveSessions.current.get(path);
      const changed = "The open file changed. Check your draft before leaving.";
      if (!current()) throw new Error(changed);
      if (!session) {
        // Standalone images are staged in durable storage before the editor opens.
        if (kindForPath(path) !== "image" || !await client.draftImageAsset?.(path)) throw new Error(changed);
        await client.flushLocalDrafts();
        if (!current()) throw new Error(changed);
        return;
      }
      const release = await prepareProjectLeave(new Map([[path, session]]), true, () => client.flushLocalDrafts());
      release();
      if (!current()) throw new Error(changed);
    },
    // The native list displays the new folder immediately. A workbench
    // notice here would surface later, on the next document.
    create: writableFolder ? (entry, name) => createEntry(entry, name, false) : undefined,
    manage: writableFolder ? {
      duplicate: path => duplicateFile(path, false),
      isDraft: neverSaved,
      renameDraft: (path, name) => renameNewFile(path, name, false),
      organize: async request => { await moves.organize(request); await refreshList(); },
      review: deletes.review,
      importText: async (path, content) => {
        const { validateProjectImport } = await import("./projectImport");
        validateProjectImport(path, content, stateRef.current.tabs);
        if (importNameTaken(path, takenNames())) throw new Error("A drawing or diagram already uses this name. Choose another name.");
        const saved = await client.write(path, { content, expectedRevision: null });
        await refreshList();
        addDraft({ path, content, revision: saved.revision });
      },
    } : undefined,
  }} />;
  const unsaved = new Set(files.filter(hasUnsaved).map((file) => file.path));
  // A live note's private draft shows on its tab before the note is on screen too.
  const drafted = new Set(files.filter((file) => file.unsent === "private").map((file) => file.path));
  const shownTabs = drafted.size ? state.tabs.map((tab) => (drafted.has(tab.path) && !tab.dirty ? { ...tab, dirty: true } : tab)) : state.tabs;
  const treeIsEmpty =
    tree.folders.length === 0 && tree.rootFiles.length === 0;
  const requestShareFile = async (path: string) => {
    if (!onShareFile) return;
    try {
      const entries = await client.listEntries();
      const file = entries.files.find(candidate => candidate.path === path);
      const session = leaveSessions.current.get(path)?.state();
      const dirty = !session?.live && (session?.dirty || stateRef.current.tabs.some(tab => tab.path === path && tab.dirty));
      const problem = fileSharingProblem(file, dirty);
      if (problem) { setNotice(problem); return; }
      if (file) onShareFile(file);
    } catch {
      setNotice("Could not check this file's saved copy. Try sharing it again.");
    }
  };
  // The side panels' size: the desktop's, or the phone's larger rows (the
  // two never show at once).
  const panelSize: PanelRowSize = narrow ? "touch" : "default";
  // One explorer implementation for the desktop sidebar and the 390px
  // phone files screen: loading, error-with-retry, tree, and empty states.
  const explorerBody = (
    <>
      {!listed && !listError && <PanelMessage role="status" size={narrow ? "touch" : "default"} className="px-2 py-1.5">Loading files…</PanelMessage>}
      {listError && (
        <Banner tone="danger" className="mb-2" action={<BannerAction onClick={() => void refreshList()}>Retry</BannerAction>}>
          File list failed: {listError}
        </Banner>
      )}
      {(listed || !listError) && (
        <ExplorerTree
          tree={tree}
          size={panelSize}
          expanded={folderPrefs.expanded}
          selectedFolder={folderPrefs.selectedFolder}
          activeFile={state.active}
          tabs={shownTabs}
          onCloseFile={narrow ? closeTab : undefined}
          onToggleFolder={toggleFolder}
          onSelectFolder={selectFolder}
          onOpenFile={(path) => {
            void openFromNavigation(path);
          }}
          onFeedback={setNotice}
          onRenameFile={readOnly ? undefined : (path, name) => (neverSaved(path) ? renameNewFile(path, name) : moves.rename(path, name))}
          isNeverSaved={neverSaved}
          isUnsaved={(path) => unsaved.has(path)}
          isLive={(path) => Boolean(leaveSessions.current.get(path)?.state().live) || files.some((file) => file.path === path && file.unsent)}
          onMoveFile={readOnly ? undefined : moves.open}
          onDropFile={readOnly ? undefined : (path, folder) => {
            void moves.moveFile(path, folder).then((moved) => {
              if (!moved) return;
              setFolderPrefs((prev) => ({
                selectedFolder: folder,
                expanded: revealAncestors(prev.expanded, joinFolder(folder, "untitled")),
              }));
            });
          }}
          onDuplicateFile={readOnly ? undefined : (path) => void duplicateFile(path)}
          onShareFile={onShareFile ? path => void requestShareFile(path) : undefined}
          onRenameFolder={readOnly ? undefined : moves.renameFolder}
          onMoveFolder={readOnly ? undefined : moves.openFolder}
          onDeleteFile={readOnly ? undefined : deletes.deleteFile}
          onDeleteFolder={readOnly ? undefined : deletes.deleteFolder}
          newEntry={creating && !narrow ? {
            dir: creating.dir,
            field: (
              <NewEntryField
                key={creating.key}
                kind={creating.kind}
                dir={creating.dir}
                initial={creating.initial}
                validate={validateNew(creating)}
                onCreate={(name) => createEntry(creating, name)}
                onCancel={() => setCreating(null)}
              />
            ),
          } : null}
        />
      )}
      {listed && !listError && treeIsEmpty && (
        <PanelMessage size={narrow ? "touch" : "default"} className="px-2 py-1.5">{readOnly ? "No files yet." : "No files yet. Create one to start."}</PanelMessage>
      )}
      {/* On a computer the same cards are where a file opens. */}
      {listed && !listError && treeIsEmpty && narrow && !readOnly && (
        <NewFileCards onChoose={startCreate} className="px-1 pt-1" />
      )}
    </>
  );
  // As from the New file menu: on a desktop the name field opens and takes
  // the keyboard at once, while the palette is still closing, so letters
  // typed straight away reach it. A phone's name dialog waits for it to close.
  const newFromPalette = (kind: NewEntryKind) => {
    if (narrow) {
      afterClose.current = () => startCreate(kind);
      return;
    }
    keepPaletteFocus.current = true;
    startCreate(kind);
  };
  // Cmd+K's commands, with the shortcuts that also run them. Files open from Cmd+P.
  const apple = isApplePlatform();
  const commands: QuickOpenCommand[] = [
    { label: "Toggle explorer", shortcut: commandShortcut("b", apple), run: () => setSidebar((v) => !v) },
    { label: "Toggle bottom panel", shortcut: commandShortcut("j", apple), run: () => setPanel((v) => !v) },
    ...((comments || local) && state.active
      ? [{ label: "Toggle comments", shortcut: commentsShortcut(apple), run: () => (comments ? comments.controller.setPanelOpen(!commentsUi.panelOpen) : setGuestComments((v) => !v)) }]
      : []),
    ...(embedded ? [] : [{ label: "Settings", run: () => { afterClose.current = openSettings; } }]),
    ...(onShareFile && state.active && supportsFileSharing(state.active)
      ? [{ label: "Share file", run: () => { const path = state.active; if (path) afterClose.current = () => void requestShareFile(path); } }]
      : []),
    ...(narrow ? [] : [{ label: focus ? "Exit full screen" : "Focus", shortcut: commandShortcut(".", apple), run: () => setFocus((v) => !v) }]),
    ...(readOnly
      ? []
      : [
          { label: "New note", run: () => newFromPalette("mdx") },
          { label: "New drawing", run: () => newFromPalette("drawing") },
          { label: "New diagram", run: () => newFromPalette("diagram") },
          { label: "New folder", run: () => newFromPalette("folder") },
          ...(state.active ? [{ label: "Duplicate", shortcut: commandShortcut("d", apple), run: () => { if (state.active) void duplicateFile(state.active); } }] : []),
        ]),
  ];
  // Cmd+P's files: those in the tree, so a diagram's generated files stay out.
  const paletteFiles = visiblePaths.map((path) => ({ path, kind: kindForPath(path) }));
  // The menus below close before what they chose moves focus (a name
  // field, a dialog): it runs from afterClose, and keepMenuFocus stops the
  // menu taking focus back to its button.
  const closingMenu: ActionMenuProps = {
    onOpenChangeComplete: (open) => {
      if (!open) runAfterClose();
    },
    contentProps: {
      finalFocus: () => {
        const keep = keepMenuFocus.current;
        keepMenuFocus.current = false;
        return !keep;
      },
    },
  };
  // The project menu: the other projects and the way home (projectMenu), then this project's actions.
  // In a chat's panel, importing is on the site.
  const projectActions: MenuEntry[] = [
    ...(readOnly || embedded ? [] : [{ label: "Import a file", group: "actions", onSelect: () => fileInput.current?.click() }]),
    ...(!local && client.projectId ? [{ label: "Deleted files", group: "actions", onSelect: () => setDeletedHistory(true) }] : []),
    { label: "Refresh file list", group: "actions", onSelect: () => void refreshList() },
    {
      label: "Command palette",
      group: "actions",
      // Closing, the palette gives focus back to the project menu's button.
      onSelect: () => openPalette(projectPanel.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null),
    },
    ...(narrow ? [{ label: "Diagnostics", group: "actions", onSelect: () => setPanel((v) => !v) }] : []),
  ];
  const importInput = (
    <input
      ref={fileInput}
      type="file"
      className="sr-only"
      accept=".md,.mdx,.json,.excalidraw,.d2"
      aria-label="Import a file from this computer into the project"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void importFile(file);
      }}
    />
  );
  // On a desktop the name field opens and takes the keyboard at once, while
  // the menu is still closing, so letters typed straight away reach it. A
  // phone's name dialog waits for the menu to close.
  const newFromMenu = (kind: NewEntryKind) => {
    if (narrow) {
      afterMenu(() => startCreate(kind));
      return;
    }
    keepMenuFocus.current = true;
    startCreate(kind);
  };
  const newFileEntries: MenuEntry[] = [
    { label: "New note", onSelect: () => newFromMenu("mdx") },
    { label: "New drawing", onSelect: () => newFromMenu("drawing") },
    { label: "New diagram", onSelect: () => newFromMenu("diagram") },
  ];
  const agentCount = useConnectedAgentCount(!local && !embedded && auth.status === "ready");
  // Known on this device while the sign-in service does not answer: the sync status sits with them.
  const person: PanelPerson | null = auth.status === "ready" ? personOf(auth.user, auth.email)
    : auth.status === "error" && sync ? personOf({}, accountEmail ?? null) : null;
  // In a chat's panel there is no Settings, and Connected agents are on the site.
  const personMenu: MenuEntry[] = [
    ...(embedded ? [] : [{ label: "Settings", onSelect: () => afterMenu(openSettings) }]),
    // On a phone the account panel has no Connected agents row.
    ...(narrow && !embedded ? [{ label: agentCount ? `Connected agents (${agentCount})` : "Connected agents", onSelect: () => void routerNavigate({ to: "/agents" }) }] : []),
    ...(onSyncNow ? [{ label: "Sync now", disabled: syncNowDisabled, onSelect: onSyncNow }] : []),
    {
      label: "Sign out",
      onSelect: () => void signOut().catch((reason: unknown) => setNotice(`Not signed out: ${reason instanceof Error ? reason.message : String(reason)}`)),
    },
  ];
  // The project, the files and the account: down the side on a desktop, the files screen on a phone.
  const sidePanels = (
    <>
      {narrow && !embedded && <nav aria-label="Workspace navigation" className="flex items-center gap-2">
        <Link to="/" aria-label="Home" className={cn(buttonVariants({ variant: "ghost", size: "icon-lg" }), "size-12")}><House /></Link>
        <Link to="/search" aria-label="Search everything" className={cn(buttonVariants({ variant: "ghost", size: "icon-lg" }), "ml-auto size-12")}><Search /></Link>
        {state.active && !hideSessions && (
          <Button variant="ghost" size="icon-lg" className="size-12" aria-label="Back to document" onClick={() => setSidebar(false)}><X /></Button>
        )}
      </nav>}
      <ProjectPanel
        ref={projectPanel}
        size={panelSize}
        name={projectName}
        menu={[...(narrow ? projectMenu.filter(entry => entry.group !== "projects") : projectMenu), ...projectActions]}
        menuProps={closingMenu}
        onShare={onShare}
        actions={<AgentChangesEntry size={panelSize} />}
        local={local}
        notices={projectNotices}
      >
        {importInput}
      </ProjectPanel>
      <FilesPanel size={panelSize} resizeHandleId={sidebar && !narrow && !focus ? explorerSeparatorId : undefined}>
        <FileSearch
          query={fileQuery}
          setQuery={setFileQuery}
          size={panelSize}
          search={local ? null : searchFiles}
          unavailable={local ? <AccountRequiredLink action="search" /> : undefined}
          onOpen={(path) => void openFromNavigation(path)}
          actions={!readOnly && <NewButtons size={panelSize} newFile={newFileEntries} menuProps={closingMenu} onNewFolder={() => startCreate("folder")} />}
        >
          <TreeScroller>{explorerBody}</TreeScroller>
        </FileSearch>
      </FilesPanel>
      <AccountPanel
        size={panelSize}
        local={local}
        agentCount={agentCount ?? undefined}
        onLookAndTheme={openSettings}
        person={person}
        menu={personMenu}
        menuProps={closingMenu}
        sync={sync}
      />
    </>
  );
  // On a phone: the open file's floating Back button, and the files screen,
  // which shows when it is asked for or when no file is open.
  const backToOpener = () => {
    const opener = router.latestLocation.state.fileOpener;
    if (installed && (opener === "document" || opener === "search" || opener === "files") && router.history.canGoBack()) router.history.back();
    else setCompactFiles(true);
  };
  const navigation = narrow ? <RoundIconButton label="Back to files and projects" onClick={backToOpener}><ChevronLeft /></RoundIconButton> : null;
  // The bottom panel's lines (Ctrl+J): the project's files, the active file's state and its last message.
  const diagnostics = (
    <div className="flex flex-col gap-1.5 text-[13px] leading-normal text-muted-foreground">
      <p>Project files · {files.length} files · {state.tabs.length} open</p>
      <p>{state.active ? `${state.active}: ${state.tabs.find((tab) => tab.path === state.active)?.dirty ? "unsaved changes" : "saved"}` : "No active file"}</p>
      {state.active && messages[state.active] && <p>{messages[state.active]}</p>}
      <p>File saves use revision checks. This panel does not execute commands.</p>
    </div>
  );
  const told = Boolean(sync?.accessNotice) && !focus && (narrow || sidebar);
  const accessHandler = useRef(requestShareFile)
  useLayoutEffect(() => { accessHandler.current = requestShareFile })
  const hasSharing = Boolean(onShareFile)
  const fileStatusContext = useMemo(() => ({
    files, sync, told, local: Boolean(local), retrySync: syncNowDisabled ? undefined : onSyncNow,
    manageAccess: hasSharing ? (path: string) => void accessHandler.current(path) : undefined,
  }), [files, sync, told, local, onSyncNow, syncNowDisabled, hasSharing]);
  const focusKey = commandShortcut(".", isApplePlatform());
  const filesScreen = narrow && (sidebar || ((installed ? !state.active : !state.tabs.length) && !hideSessions));
  const focusControl = installed && state.active && !hideSessions && !filesScreen && (
    <div className="wb-focus-control">
      <RoundIconButton label={focus ? "Exit full screen" : "Full screen"} aria-pressed={focus} aria-keyshortcuts={focusKey.aria}
        onClick={() => { setFocus(value => !value); setTopHidden(false); }}>{focus ? <Minimize2 /> : <Maximize2 />}</RoundIconButton>
    </div>
  );
  return (
    <FileHistoryProvider workspace={client} enabled={!local} compact={narrow} readOnly={readOnly} deletedOpen={deletedHistory} onCloseDeleted={() => setDeletedHistory(false)}
      isDirty={path => {
        const session = leaveSessions.current.get(path)?.state();
        // A version restored over live text comes in as an edit.
        return !session?.live && Boolean(session?.dirty || session?.pending || session?.saving || stateRef.current.tabs.some(tab => tab.path === path && tab.dirty));
      }}>
    <CommentsGuestProvider
      value={
        local
          ? {
              open: guestComments,
              onOpenChange: setGuestComments,
              signUp: (
                <Link to={signUpsEnabled ? "/sign-up" : "/sign-in"} className={buttonVariants({ variant: "secondary", size: narrow ? "touch" : "default" })}>
                  {signUpsEnabled ? "Sign up to comment" : "Sign in to comment"}
                </Link>
              ),
            }
          : null
      }
    >
    <AssistantUiProvider value={import.meta.env.VITE_CHATGPT_PLAN && assistantHost ? { open: assistantOpen, busy: assistantBusy, setOpen: openAssistant } : null}>
    <FileStatusContext value={fileStatusContext}>
    <WorkbenchPresentation value={presentation}>
    <Suspense fallback={null}>{mobileFiles}</Suspense>
    <SidebarProvider open={sidebar} onOpenChange={setSidebar} className="wb-sidebar-provider">
    <div
      className="wb-app"
      data-compact={narrow}
      data-side-controls={sideControls || undefined}
      data-focus={focus}
      data-phone={phone || undefined}
      data-reading-down={(phone && readingDown && !focus) || undefined}
      onScrollCapture={event => {
        const target = event.target;
        if (!phone || !(target instanceof HTMLElement) || !target.matches(".cm-scroller,.monaco-scrollable-element")) return;
        const top = target.scrollTop;
        const previous = Number(target.dataset.readingTop ?? 0);
        if (top > 0 && Math.abs(top - previous) < 8) return;
        target.dataset.readingTop = String(top);
        // A caret jump or an undo in the touch editor must leave Save reachable.
        const editing = target.closest('.touch-source[data-editing="true"]');
        reading(!editing && top > 64 && top > previous ? "down" : "up");
      }}
      onFocusCapture={event => {
        if (phone && event.target.matches(".cm-content[contenteditable=true],.monaco-editor textarea")) reading("edit");
      }}
      data-rendered-keyboard={geometry?.renderedKeyboard || undefined}
      data-top-hidden={topHidden}
      style={{ ...geometryStyle, "--document-top-inset": `${presentation.topInset}px` } as CSSProperties}
      data-comment-draft={(narrow && commentsUi.panelOpen && commentsUi.request !== null) || undefined}
      data-comment-attach={(narrow && commentsUi.panelOpen && commentsUi.attaching !== null) || undefined}
      ref={shell}
    >
      <div className="wb-body" inert={filesScreen}>
        <ResizablePanelGroup
          orientation="horizontal"
          className="wb-horizontal-panels"
          resizeTargetMinimumSize={{ fine: 8, coarse: 40 }}
          onLayoutChanged={(_layout, meta) => {
            if (meta.isUserInteraction && explorerPanel.current)
              setExplorerWidth(explorerPanel.current.getSize().inPixels);
          }}
        >
          {sidebar && !narrow && !focus && (
            <ResizablePanel
              id="explorer"
              panelRef={explorerPanel}
              defaultSize={`${explorerWidth}px`}
              minSize="180px"
              maxSize="520px"
              groupResizeBehavior="preserve-pixel-size"
              className="wb-explorer-panel"
            >
              <div className="flex h-full min-h-0 flex-col gap-3">{sidePanels}</div>
            </ResizablePanel>
          )}
          {sidebar && !narrow && !focus && (
            <ResizableHandle id={explorerSeparatorId} aria-label="Resize explorer" />
          )}
          <ResizablePanel
            id="workbench-editor"
            minSize={narrow ? "0%" : "320px"}
            className="wb-main-panel"
          >
            <main className="wb-main">
              {narrow && navigationOutsideSession && <PhoneHeader back={navigation} className="relative" />}
              {/* One Tabs root for the tab line and the files' panels; sessions
              stay mounted in keepMounted panels. */}
              <TablineProvider slot={narrow ? null : tablineSlot} panel={sideSlot}
                share={narrow && onShareFile && state.active && supportsFileSharing(state.active)
                  ? () => { if (state.active) void requestShareFile(state.active); } : undefined}>
              <Tabs
                value={hideSessions ? "" : (state.active ?? "")}
                onValueChange={(value) => {
                  if (typeof value === "string" && value) selectTab(value);
                }}
              >
              {/* The top line: the open files, then the open file's view
              switch and Save (its view puts them in the slot), then Focus.
              In focus mode it floats at the top right with only the file's
              controls and the way out. (wb-tabline: the full-bleed canvas
              rules float it as a panel of its own.) */}
              <EditorHeader
                variant={focus && !narrow ? "floating" : "line"}
                className={narrow || (installed && focus) ? "hidden" : focus ? "fixed top-4 right-4 z-30" : "wb-tabline @container/header"}
              >
              <TabStrip
                tabs={shownTabs}
                active={state.active}
                tabId={tabId}
                reorder={tabReorder}
                onSelect={selectTab}
                onClose={closeTab}
                className={focus ? "hidden" : undefined}
              />
              {!narrow && <div className="contents" ref={setTablineSlot} />}
              {!narrow && state.active && !hideSessions && <CommentsToggle />}
              {!narrow && state.active && !hideSessions && onShareFile && supportsFileSharing(state.active) && <IconButton data-in-commands="" label="Share file" onClick={() => { if (state.active) void requestShareFile(state.active); }}><Share2 /></IconButton>}
              {import.meta.env.VITE_CHATGPT_PLAN && assistantHost && !narrow && !hideSessions && <AssistantToggle />}
              {!narrow && !installed && (
                <IconButton data-in-commands="" label={focus ? "Exit full screen" : "Focus"} shortcut={focusKey.label} keyShortcuts={focusKey.aria} onClick={() => setFocus((v) => !v)}>
                  {focus ? <Minimize2 /> : <Maximize2 />}
                </IconButton>
              )}
              </EditorHeader>
              {showAccessNotice && <Banner className="wb-notice">{sync?.accessNotice}</Banner>}
              {notice && <Banner tone="info" className="wb-notice">{notice}</Banner>}
              {/* A copy that found no room in the project, or was moved or deleted since, is not there to open. */}
              {conflictCopy && (!conflictCopy.path || workspacePaths.includes(conflictCopy.path)) && <Banner tone="info" className="wb-notice" role="status" action={<span className="wb-retained-actions inline-flex flex-wrap gap-x-3">
                {conflictCopy.path && <BannerAction onClick={async () => {
                  if (conflictCopy.path && await openPath(conflictCopy.path)) setConflictCopy(null);
                }}>{narrow ? "Open retained copy" : "Open the copy"}</BannerAction>}
                <BannerAction onClick={() => setConflictCopy(null)}>Dismiss</BannerAction>
              </span>}>{conflictCopy.text}</Banner>}
              {(linkProblem || awaitingTarget) && (
                <Banner
                  tone={linkProblem ? "warn" : "info"}
                  role={linkProblem ? "alert" : "status"}
                  className="wb-notice"
                  action={
                    <span className="inline-flex flex-wrap gap-x-3">
                      {linkProblem && !invalidLink && <BannerAction onClick={() => setRetryLocation(n => n + 1)}>Retry file</BannerAction>}
                      <BannerAction onClick={() => setSidebar(true)}>Open explorer</BannerAction>
                      {state.active && <BannerAction onClick={() => void navigate(projectId, state.tabs.find(tab => tab.path === state.active)?.revision ? state.active : null, true)}>Return to current file</BannerAction>}
                    </span>
                  }
                >
                  {linkProblem ?? `Opening ${targetPath}…`}
                </Banner>
              )}
              <ResizablePanelGroup
                orientation="vertical"
                className="wb-vertical-panels"
                resizeTargetMinimumSize={{ fine: 8, coarse: 40 }}
                onLayoutChanged={(_layout, meta) => {
                  if (meta.isUserInteraction && bottomPanel.current)
                    setBottomHeight(bottomPanel.current.getSize().inPixels);
                }}
              >
                <ResizablePanel
                  id="editor-sessions"
                  minSize="35%"
                  className="wb-sessions-panel"
                >
                  <div className={import.meta.env.VITE_CHATGPT_PLAN ? "wb-sessions relative" : "wb-sessions"} ref={sessionsArea}>
                    {[...state.tabs, ...embedSnapshot.files.filter(file => !state.tabs.some(tab => tab.path === file.path))].map((tab) => (
                      <TabsContent
                        key={kindForPath(tab.path) === "note" ? tab.path : `${tab.path}:${tab.generation ?? 0}`}
                        value={tab.path}
                        keepMounted
                        aria-label={tab.path}
                        className="wb-session-host"
                      >
                        {kindForPath(tab.path) === "diagram" ? (
                          <DiagramView
                            localFileId={files.find(file => file.path === tab.path)?.localId}
                            navigation={!navigationOutsideSession && state.active === tab.path ? navigation : null}
                            client={client}
                            initial={tab}
                            active={!hideSessions && state.active === tab.path}
                            onState={onState}
                            onOperationSession={registerSession}
                            savedRevision={files.find((file) => file.path === tab.path)?.revision}
                            syncConflict={documentConflict(files, tab.path)}
                            onResolveConflict={onResolveConflict ? (choice) => resolveConflict(tab.path, choice) : undefined}
                            onDeletedElsewhere={() => void closeSettled(tab.path)}
                            onDuplicate={readOnly ? undefined : () => void duplicateFile(tab.path)}
                            readOnly={readOnly}
                          />
                        ) : kindForPath(tab.path) === "drawing" ? (
                          <DrawingView
                            navigation={!navigationOutsideSession && state.active === tab.path ? navigation : null}
                            client={client}
                            initial={tab}
                            active={!hideSessions && state.active === tab.path}
                            onState={onState}
                            onOperationSession={registerSession}
                            savedFile={files.find((file) => file.path === tab.path)}
                            syncConflict={documentConflict(files, tab.path)}
                            onResolveConflict={onResolveConflict ? (choice) => resolveConflict(tab.path, choice) : undefined}
                            onDeletedElsewhere={() => void closeSettled(tab.path)}
                            onDuplicate={readOnly ? undefined : () => void duplicateFile(tab.path)}
                            readOnly={readOnly}
                          />
                        ) : files.find(file => file.path === tab.path)?.kind === "image" ? (
                          <LazyWorkspaceImageSession onOperationSession={registerSession} path={tab.path} file={files.find(file => file.path === tab.path)} client={client}
                            active={!hideSessions && state.active === tab.path} navigation={!navigationOutsideSession && state.active === tab.path ? navigation : null}
                            readOnly={readOnly} onState={onState} refreshList={refreshFiles}
                            onResolveConflict={onResolveConflict ? (choice) => resolveImageConflict(tab.path, choice) : undefined} />
                        ) : (
                          <LazyWorkspaceSession
                            componentHash={componentHash && target.kind === "workspace" && target.path === tab.path && state.active === tab.path && !conflictingIdentity ? componentHash : undefined}
                            localFileId={files.find(file => file.path === tab.path)?.localId}
                            navigation={!navigationOutsideSession && state.active === tab.path ? navigation : null}
                            client={client}
                            initial={embedSnapshot.files.find(file => file.path === tab.path) ?? tab}
                            replacementEpoch={documentEmbeds.replacementEpoch(tab.path)}
                            workspacePaths={workspacePaths}
                            filesLoading={partlyListed}
                            active={!hideSessions && state.active === tab.path}
                            hasOpenFile={path => stateRef.current.tabs.some(tab => tab.path === path)}
                            onOpen={openLinked}
                            linked={linked?.path === tab.path ? linked : null}
                            refreshList={refreshFiles}
                            onState={onState}
                            onNotice={setNotice}
                            onOperationSession={registerSession}
                            savedFile={files.find((file) => file.path === tab.path)}
                            server={files.find((file) => file.path === tab.path)?.server ?? null}
                            syncConflict={documentConflict(files, tab.path)}
                            onResolveConflict={onResolveConflict ? (choice, typingStopped) => resolveConflict(tab.path, choice, typingStopped) : undefined}
                            onDeletedElsewhere={() => void closeSettled(tab.path)}
                            onDuplicate={readOnly ? undefined : () => void duplicateFile(tab.path)}
                            readOnly={readOnly}
                            onActivity={follow ? markUsed : undefined}
                            phone={phone ? (focus ? "focus" : "reading") : undefined}
                            onReading={reading}
                            documentEmbeds={documentEmbeds}
                            embeddedViews={embedSnapshot.views.filter(view => view.path === tab.path)}
                          />
                        )}
                      </TabsContent>
                    ))}
                    {!state.tabs.length && !hideSessions && (
                      <EmptyState
                        // Zoomed in, or over the bottom panel, it is taller than its space and scrolls from its top.
                        className="min-h-0 justify-center-safe overflow-y-auto"
                        icon={<Diamond />}
                        title="A place for connected ideas."
                        description={readOnly ? "Open a file to read it." : treeIsEmpty ? "Create a note, a drawing or a diagram to begin." : "Open a file, or create one to begin."}
                        actions={!sidebar && <Button variant="secondary" onClick={() => setSidebar(true)}>Open explorer</Button>}
                      >
                        {!readOnly && <NewFileCards onChoose={startCreate} />}
                      </EmptyState>
                    )}
                  </div>
                </ResizablePanel>
                {panel && !narrow && !immersive && <ResizableHandle aria-label="Resize bottom panel" />}
                {panel && !narrow && !immersive && (
                  <ResizablePanel
                    id="diagnostics"
                    panelRef={bottomPanel}
                    defaultSize={`${bottomHeight}px`}
                    minSize="100px"
                    maxSize="60%"
                    groupResizeBehavior="preserve-pixel-size"
                    className="wb-diagnostics-panel"
                  >
                    <section aria-labelledby={`${tabListId}-diagnostics`} className="h-full overflow-auto border-t border-border bg-panel px-4 pb-3 [overflow-wrap:anywhere]">
                      <div className="flex h-10 items-center justify-between">
                        <h2 id={`${tabListId}-diagnostics`} className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Diagnostics</h2>
                        <IconButton label="Close bottom panel" tooltipSide="top" onClick={() => setPanel(false)}>
                          <X />
                        </IconButton>
                      </div>
                      {diagnostics}
                    </section>
                  </ResizablePanel>
                )}
              </ResizablePanelGroup>
              </Tabs>
              </TablineProvider>
              {focusControl}
            </main>
          </ResizablePanel>
        </ResizablePanelGroup>
        {/* A panel of the open file, such as what others changed in it. */}
        {!narrow && !hideSessions && <div ref={setSideSlot} className={cn("relative z-[1] ml-4 empty:hidden", focus && "mt-[60px] h-[calc(100%-60px)]")} />}
        {/* The comments float beside the editor, 16 from it; in focus mode below its floating controls. */}
        {!immersive && !narrow && !hideSessions && state.active && (
          <CommentsSurface compact={false} className={cn("relative z-[1] ml-4", focus && "mt-[60px] h-[calc(100%-60px)]")} />
        )}
        {import.meta.env.VITE_CHATGPT_PLAN && assistantHost && !narrow && (
          <LazyAssistant
            host={assistantHost}
            compact={false}
            open={assistantOpen && !hideSessions && !immersive}
            onOpenChange={openAssistant}
            onBusyChange={setAssistantBusy}
            className={cn("relative z-[1] ml-4", focus && "mt-[60px] h-[calc(100%-60px)]")}
          />
        )}
      </div>
      {!immersive && narrow && !hideSessions && state.active && <CommentsSurface compact />}
      {phone && state.active && !hideSessions && !filesScreen && (
        <div className="wb-phone-focus">
          <RoundIconButton label={focus ? "Exit full screen" : "Full screen"} onClick={() => setFocus(value => !value)}>
            {focus ? <Minimize2 /> : <Maximize2 />}
          </RoundIconButton>
        </div>
      )}
      {import.meta.env.VITE_CHATGPT_PLAN && assistantHost && narrow && (
        <LazyAssistant host={assistantHost} compact open={assistantOpen && !hideSessions && !immersive} onOpenChange={openAssistant} onBusyChange={setAssistantBusy} />
      )}
      {filesScreen && (
        <section ref={rememberFiles} aria-label="Files and projects" data-files-screen="" className="absolute inset-0 z-40 overflow-y-auto overscroll-contain">
        <DottedPage className="flex min-h-full flex-col gap-2.5 pt-[calc(12px+env(safe-area-inset-top))] pr-[calc(12px+env(safe-area-inset-right))] pb-[calc(12px+env(safe-area-inset-bottom))] pl-[calc(12px+env(safe-area-inset-left))]">
          {sidePanels}
          {panel && (
            <FloatingPanel variant="flat" render={<section aria-label="Diagnostics" />} className="shrink-0 px-3 py-2 [overflow-wrap:anywhere]">
              {diagnostics}
            </FloatingPanel>
          )}
          {notice && <Banner tone="info">{notice}</Banner>}
        </DottedPage>
        </section>
      )}
      <AgentChangesSurface compact={narrow} workspace={client} readOnly={readOnly} onOpenFile={(path) => void openFromNavigation(path)} />
      <QuickOpen
        open={palette}
        onOpenChange={setPalette}
        onOpenChangeComplete={(open) => { if (!open) runAfterClose(); }}
        mode={paletteMode}
        onModeChange={setPaletteMode}
        files={paletteFiles}
        onOpen={(path) => void openFromNavigation(path)}
        commands={commands}
        finalFocus={() => {
          const keep = keepPaletteFocus.current;
          keepPaletteFocus.current = false;
          if (afterClose.current === null && !keep) paletteInvoker.current?.focus({ preventScroll: true });
          return false;
        }}
        // Beside the side panels, it sits a little right of centre, over the editor.
        className={sidebar && !focus && !narrow ? "sm:-translate-x-[40%]" : undefined}
      />
      {creating && narrow && (
        <RenameDialog
          key={creating.key}
          open
          title={`New ${newEntryNoun(creating.kind)} in ${creating.dir === "" ? "Workspace root" : creating.dir}`}
          description={creating.kind === "folder" ? "Choose a name for the new folder." : `Choose a name for the new ${newEntryNoun(creating.kind)}. It is saved at once.`}
          label="Name"
          initial={creating.initial}
          selectLength={nameStemLength(creating.kind, creating.initial)}
          validate={validateNew(creating)}
          onRename={(name) => createEntry(creating, name)}
          onOpenChange={(open) => {
            if (!open) setCreating(null);
          }}
          submitLabel="Create"
          pendingLabel="Creating…"
        />
      )}
      {moves.target && <LazyMoveDialog path={moves.target} kind={moves.kind} folders={directories} folder={moves.folder}
        plan={moves.plan} pending={moves.pending} error={moves.error} stale={moves.stale}
        onFolder={moves.changeFolder} onPreview={() => void moves.preview()}
        onCommit={() => void moves.commit()} onClose={moves.close} />}
      {deletes.request && <LazyDeleteDialog request={deletes.request} plan={deletes.plan} pending={deletes.pending} deleting={deletes.deleting}
        error={deletes.error} stale={deletes.stale} onCommit={deletes.commit} onClose={deletes.close} />}

    </div>
    </SidebarProvider>
    </WorkbenchPresentation>
    </FileStatusContext>
    </AssistantUiProvider>
    </CommentsGuestProvider>
    </FileHistoryProvider>
  );
}

/** The signed-in person as the account panel shows them, by the name comments and members show (personName). */
function personOf(user: { user_metadata?: Record<string, unknown> }, email: string | null): PanelPerson {
  const meta = user.user_metadata ?? {};
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  return {
    name: personName(accountName(meta), email) ?? "Signed in",
    email: email ?? "",
    image: text(meta.avatar_url),
  };
}
