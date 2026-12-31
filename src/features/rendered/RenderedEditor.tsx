import { useWorkbenchPresentation } from "../workbench/WorkbenchPresentation";
import { pickBlock, type BlockRequest } from "./nativeBlockPicker";
import { projectForEditor } from './backgroundProjection';
import {registerComponentSurface, surfaceFor, type ComponentSurface} from '../component-links/reveal';
/**
 * RenderedEditor: the editable rendered view of a note.
 *
 * Contract (`src/features/rendered/index.ts`):
 *
 * ```ts
 * function RenderedEditor(props: {
 *   document: DocumentSnapshot;
 *   onPatch: (revision: number, patches: SourcePatch[]) => void;
 *   onError?: (message: string | null) => void;
 * }): React.ReactNode;
 * ```
 *
 * Rules this component follows:
 * - Both `.md` and `.mdx` render through one pipeline: the official
 *   compiler (with `format: 'md'` for plain markdown, so braces never
 *   evaluate as expressions) runs in the parent, and the emitted code is
 *   evaluated exclusively inside an opaque-origin iframe
 *   (`sandbox="allow-scripts allow-forms"`, with form-action 'none'): the frame's page on the sandbox domain when
 *   the build has one, else (and when that page cannot load) a
 *   self-contained `srcdoc` document. The parent never calls `eval`/`run`
 *   on document code. After the frame says ready, document messages go over
 *   a MessagePort given to the frame's first document, so a page
 *   the frame navigates to hears and says nothing; a frame that navigates
 *   itself away is replaced. Clicked links and code copies use validated
 *   window posts to preserve the initiating click's activation.
 * - Ordinary prose uses one persistent source-derived ProseMirror view.
 *   Vendor transactions are proposals, validated against parent-owned source
 *   mappings in full before one exact source/Monaco commit. Monaco owns undo.
 *   Literal controls inside protected MDX islands keep the finite
 *   range-patch protocol. No evaluated code supplies authoritative mappings.
 * - Child edit messages are validated against the parent's own
 *   instrumentation for the shown revision (exact range plus `expected`
 *   slice, same literal kind in the same quoted/braced context), never
 *   trusted on the evaluated document's word.
 * - Syntax or runtime errors leave the source recoverable: the message goes
 *   to `onError` and the note is hidden until its text works again. While
 *   the person types, the last good render stays until the error shows
 *   (useSettledError).
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { FRAME_PAGE_PATH } from "virtual:preview-frame/page";
import { moduleLoader, useModule } from "@/lib/moduleLoader";
import { useSettledError } from "@/lib/settledError";
import { onPressed } from "@/lib/typedIn";
import { SANDBOX_ORIGIN, sandboxFrameUrl } from "./sandboxFrame";
import { handleCodeCopyRequest } from '../../preview/codeClipboard';
import {
  codeFenceFromParagraph,
  componentFromParagraph,
  prepareFluidTransaction,
  fluidBlockPositionFrom,
  fluidPositionForSourceOffset,
  fluidSelectionForSourceOffset,
  fluidSourceSelection,
  islandSources,
  type FluidProjection,
} from "./fluidProjection";
import type {
  NotePlace,
  RenderedPatchOptions,
  SourceHistoryResult,
} from "../source/renderedHistory";
import { acceptSourceTransaction } from "./sourceTransaction";
import { pasteClip, rememberCode } from "./paste";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Banner, BannerAction, CommentActionButton, CommentMarker, LoadingLine, isApplePlatform, type Shortcut } from "@/features/design-system";
import type { CommentMark, NoteCommentRequest } from "@/features/comments";
import { fluidRangeForSource, headingCaret, sectionCaret, sourceRangeForFluid } from "./commentMarks";
import {
  blockBoundariesFor,
  checkChildMessage,
  comesAgain,
  childMessageSchema,
  checkEditResource,
  checkPropEdit,
  checkProseEdit,
  checkViewResource,
  PREVIEW_SANDBOX,
  MAX_NOTION_SNAPSHOT_ENTRIES,
  type SnapshotEntry, type StaticIsland, matchNotionSnapshotEntries,
  staleChildMessage,
  type ChildMessage,
  type CommentMarksMessage,
  type ConnectMessage,
  type FrameRect,
  type RenderAckMessage,
  type RenderMessage,
  type ResourcesMessage,
  type ImagesMessage,
} from "./protocol";
import { ResourceViewer, type DiagramEdit } from "./ResourceViewer.tsx";
import {getComponentDefinition} from '../document/componentCatalog';
import type { DocumentSnapshot, SourcePatch } from "./types";
import type { IncomingDocument } from "./incoming";
import { codeOf, fewerChanges, followPatch, movedPlaces } from "./offer";
import { useAppearance } from "../appearance";
import {
  editBlock,
  splitRichLeaf,
} from "../document/structural";
import { componentMarkup, insertBlock, insertImages } from "./insertBlock";
import { imageFilesFromPayloads, type ImagePreview } from '../images/transport';
import { MAX_IMAGE_PIXELS } from '../images/types';
import type { ComponentEnvironment } from '../document/componentModules';
import { CLOSES_TIGHTLY, encodeTextLeaf, type TextLeaf } from './instrumentation';
import { onOwnLines, takenPatch } from './takenText';
import { componentValuePatch } from './componentValueEdit';
import { applySourcePatches } from '../document';
import { appendedFrom, type WriteIn } from '../document/writeIn';
import { REFUSAL, refusalNotice } from './refusal';
import { DocumentEmbedController } from './documentEmbedController';
import type { DocumentEmbedHost } from './documentEmbeds';
import { canRetainPreparingPresentation, canRetainSavedBuiltinPresentation, matchesApprovedPresentation, matchesPresentationScope, takePendingFocus, type PendingFocus, type PresentationScope } from './retainedPresentation';

export type RenderedEditorProps = {
  document: DocumentSnapshot;
  /** A nested preview created by a validated Document shell. No second iframe is mounted. */
  externalFrame?: Window;
  externalFrameScriptUrl?: string;
  documentEmbedHost?: DocumentEmbedHost;
  /** Said in place of an embedded document while there is no `documentEmbedHost`. */
  documentEmbedsOff?: string;
  /** Root-to-current file chain, used to stop cycles before any file is read. */
  embeddedAncestors?: readonly string[];
  onContentHeight?: (height: number) => void;
  /** Space to scroll past floating controls without reducing the viewport. */
  bottomInset?: number;
  phone?: "reading" | "focus";
  onReading?: (action: "down" | "up" | "edit") => void;
  /** Small dialogs can allocate less than the editor's usual 320px minimum. */
  minViewportHeight?: number;
  onSave?: () => void;
  /** Mounted frames in hidden tabs/Source mode cannot own a viewer portal. */
  active?: boolean;
  documentId?: number;
  /** Raw project identity, used to resolve ordinary relative Markdown image URLs. */
  documentPath?: string;
  componentFileId?: string;
  componentEnvironment?: ComponentEnvironment;
  componentError?: string;
  componentPending?: boolean;
  onPatch: (
    revision: number,
    patches: SourcePatch[],
    options?: RenderedPatchOptions,
  ) => boolean | void;
  onHistory?: (direction: "undo" | "redo") => SourceHistoryResult;
  /**
   * Newer text to show in place of `document`, once nothing typed in the
   * frame is under way (live notes). `document` and its projection stay
   * until then, and can be edited. With `onIncoming`, the result of
   * `onHistory` comes as one of these too.
   */
  incoming?: IncomingDocument | null;
  /** The view shows `incoming` now, or will: `document` becomes its document, in the same update. */
  onIncoming?: (incoming: IncomingDocument) => void;
  /**
   * The checked environment for `incoming`'s text, once there is one. Without
   * it the text waits when it brings other code than `document` has: code is
   * never run on another text's approval.
   */
  incomingEnvironment?: ComponentEnvironment;
  /** Show the note's source, where newer text that cannot be shown is put right. */
  onShowSource?: () => void;
  onPendingChange?: (pending: boolean) => void;
  onError?: (message: string | null) => void;
  /**
   * Whether the view shows its error in a banner of its own, as it does by
   * default. The workbench shows `onError`'s message above every view of the
   * note instead, so the error shows once.
   */
  errorBanner?: boolean;
  /**
   * Whether the person is typing in the note's source (WorkspaceSession's
   * useTyping). While they type, a new error in the half-typed note waits,
   * and the frame keeps its last good render (lib/settledError.ts).
   */
  typing?: boolean;
  /**
   * Generated pixels for Drawing/Diagram embeds (path -> SVG), produced by
   * the parent from workspace files. The frame receives pixels only.
   */
  resources?: Record<string, string>;
  /** Validated local raster pixels, keyed by the parser's image-reference key. */
  imageResources?: Record<string, ImagePreview>;
  /** Validated metadata reserves pending image boxes before pixels are ready. */
  imageDimensions?: Record<string, {width:number;height:number}>;
  /** Read an original only after the parent has matched its key to the current parsed source. */
  onReadImage?: (key: string) => Promise<ImagePreview>;
  onInsertImage?: (request: {
    files?: readonly File[];
    initialAlt?: string;
    commit: (images: readonly {path:string;alt:string;caption?:string}[]) => Promise<boolean>;
  }) => void;
  /**
   * Source-parsed reference paths the child may request to edit. Requests
   * for anything else are rejected visibly.
   */
  allowedResourcePaths?: readonly string[];
  /** Listing metadata for insertion, not authority to open/edit a resource. */
  availableResourcePaths?: readonly string[];
  editDiagram?: (path: string) => Promise<DiagramEdit>;
  onDiagramPending?: (pending: boolean) => void;
  /** More of the project's files are still to come. */
  resourcePathsLoading?: boolean;
  onEditResource?: (path: string) => void;
  /** A link in the note was clicked (its href as written), while the click is still active. */
  onOpenLink?: (href: string) => void;
  /**
   * The sandbox domain whose page the frame loads (docs/architecture.md,
   * Component isolation). Defaults to the build's VITE_SANDBOX_ORIGIN (none
   * in a chat's panel, see sandboxFrame.ts); none keeps the `srcdoc` frame.
   */
  sandboxOrigin?: string | null;
  /** Show the note without editing in the frame; `onPatch` should refuse edits too. */
  readOnly?: boolean;
  /** The note's commented text, and the Comment actions when the person may comment. */
  comments?: RenderedComments | null;
  /**
   * A newer saved version the note took while open, such as an agent's
   * section (src/features/document/writeIn.ts). When `document` is that
   * version and it added to the end of the text shown before, the frame
   * writes the added blocks in, once. Display only.
   */
  writeIn?: WriteIn | null;
  /** Called each time the frame has shown the note as it stands. */
  onShown?: () => void;
  /** The person used the frame: a key, a press (`press`: a click or a tap) or the wheel there, which the page around it cannot see. */
  onActivity?: (press?: boolean) => void;
  /**
   * Where the person was in Source when the view switched here: shown once
   * the note shows its current text (selected, in view and with the
   * keyboard, or its text at the top), and then `onPlaceShown` is called.
   */
  place?: NotePlace | null;
  onPlaceShown?: () => void;
  apiRef?: React.RefObject<RenderedEditorApi | null>;
};

/** Commented text in the rendered note, and what choosing it or commenting does. */
export type RenderedComments = {
  /** Where the commented text is in `source`. Marks for other text wait for the next. */
  marks: readonly CommentMark[];
  source: string;
  /** Offer Comment on a selection and Comment on section on a heading. */
  canComment: boolean;
  /** Only the connection keeps the person from commenting: Comment shows by a selection or heading, off, saying so. */
  offline?: boolean;
  /** A detached thread is being attached again: the Comment actions read Attach here, and attach it to their text. */
  attaching?: boolean;
  /** The key that comments, shown on the Comment button. */
  shortcut?: Shortcut;
  /** Commented text was clicked (`focus` false: the keyboard stays in the note). */
  onOpen: (threadId: string, focus: boolean) => void;
  /** Comment on part of `source`, the text the rendered note shows. */
  onComment: (request: NoteCommentRequest, source: string) => void;
};

export type RenderedEditorApi = {
  componentSurface?: () => ComponentSurface | null | undefined;
  /** Static, untrusted HTML for source-owned outermost islands. No edits or file access. */
  exportSnapshot(signal?: AbortSignal): Promise<StaticIsland[]>;
  /** Scroll the rendered text of source[from, to) into view and flash it; `focus` moves the keyboard to its start. */
  revealRange(from: number, to: number, focus: boolean): void;
  /**
   * Where the person is, as the frame says when asked: the caret or
   * selection once they have put one in the note's text, else the text at
   * the top. Null when the frame cannot say in time.
   */
  place(): Promise<NotePlace | null>;
  /**
   * Has the frame send what is typed in an open code block, table cell or
   * component text. Resolves once those edits are here, or announced as
   * pending (`onPendingChange`), with whether that closed a text someone was
   * typing in.
   */
  finishEdits(): Promise<boolean>;
};

/** What may run in the notes the person has edited in this tab, for a paste of it (`rememberCode`). */
const ownCode = new Set<string>();
/** Where the notes shown in this tab are, by session, for the pictures in a copy from one of them (`Place`). */
const notePaths = new Map<string, string>();

/** How long `place` waits for the frame's answer. */
const PLACE_WAIT_MS = 250;
/** How long `finishEdits` waits: long, since without an answer the text may lack an edit. */
const FINISH_WAIT_MS = 2000;

/** The frame's answer to a place request, in document positions. */
type FramePlace = { selection: { anchor: number; head: number } | null; top: number | null };

/** The source place for the frame's answer, through the parent's own projection. */
function sourcePlace(projection: Pick<FluidProjection, "mapping">, found: FramePlace): NotePlace | null {
  if (found.selection) {
    const { anchor, head } = found.selection;
    const range =
      sourceRangeForFluid(projection, Math.min(anchor, head), Math.max(anchor, head)) ?? sourceRangeForFluid(projection, head, head);
    if (range) return { selection: anchor <= head ? { anchor: range.from, head: range.to } : { anchor: range.to, head: range.from } };
  }
  const top = found.top === null ? null : sourceRangeForFluid(projection, found.top, found.top);
  return top ? { top: top.from } : null;
}

/** The document selection for a source selection: its rendered text, or the caret nearest its head. */
function fluidSelectionFor(projection: FluidProjection, { anchor, head }: { anchor: number; head: number }) {
  const range = anchor === head ? null : fluidRangeForSource(projection, Math.min(anchor, head), Math.max(anchor, head));
  if (range) return anchor < head ? { anchor: range.from, head: range.to } : { anchor: range.to, head: range.from };
  const caret = fluidPositionForSourceOffset(projection, head);
  return caret === null ? null : { anchor: caret, head: caret };
}

/** A comment action floating over the frame, at a place in the editor's box. */
type CommentAction = { top: number; left: number; width?: number; compact: boolean; request: NoteCommentRequest; source: string };

/**
 * The plain notice shown after "Edit not applied:" for an edit refused for
 * `reason`, the check's own message, which goes to the console for debugging.
 */
function notApplied(reason: string): string {
  console.warn(`Rendered edit not applied: ${reason}`);
  return refusalNotice(reason);
}

/**
 * The `srcdoc` frame (src/preview/frame.ts): the frame without a sandbox
 * domain, and when its page cannot load (offline, or blocked). It also holds
 * the charts and highlighter a `srcdoc` frame asks for.
 */
const srcdocFrame = moduleLoader(() => import("../../preview/frame"));
// Without a sandbox domain every frame is a `srcdoc`: load it with this view.
if (!SANDBOX_ORIGIN) srcdocFrame.preload();
/** The sandbox domain's page could not load in this tab: later notes start with the `srcdoc`. */
let sandboxFailed = false;

/** How long the sandbox domain's page may take to say it is ready, and how long after its load event. */
const FRAME_READY_TIMEOUT = 10_000;
const FRAME_READY_AFTER_LOAD = 2_000;
/** A frame that navigates away again this soon after being replaced is stopped, not replaced again. */
const FRAME_RESET_WINDOW = 5_000;

/** Session token binding one mounted editor to its frame. Never the source. */
function newSessionToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * Everything the frame was told, kept atomic: compiled code plus the exact
 * revision, leaves and slots it describes. Child messages validate against
 * this object, so a newer document can never be patched with an older
 * frame's ranges.
 */
type ComponentRuntimeFailure = {
  identity?: number;
  path: string;
  text: string;
  revision: number;
  environmentKey: string;
  message: string;
};

type Exposed = FluidProjection & {
  identity?: number;
  path: string;
  /** Validated prose with static islands; never grants editing or export authority. */
  provisional?: boolean;
  revision: number;
  epoch: number;
  operation: number;
  reset: boolean;
  focus?: number;
  selection?: { anchor: number; head: number };
  /** The frame's edit in flight was accepted in the nearest form Markdown can store: this document, which it takes. */
  nearest?: boolean;
  /** This is in answer to the frame's paste. */
  answersPaste?: boolean;
  /** The last step in the note's history the frame asked for, which this has. */
  history?: number;
  /** The note as the frame has it, with its components prepared again: an edit left unanswered meanwhile comes again. */
  again?: boolean;
  editAck?: NonNullable<RenderMessage['authoring']>['editAck'];
};

/** What the frame is told of a projection besides its document and code, in a render and in an ack. */
function describe(exposed: Exposed) {
  const slots: RenderMessage["slots"] = exposed.slots.map((slot) => ({
    index: slot.index,
    element: slot.element,
    supported: slot.supported,
    reason: slot.reason,
    titleInsertion: slot.supported && ['Note', 'Warning', 'Important', 'ExampleCard'].includes(slot.element) && !slot.props.some(prop => prop.name === 'title')
      ? { from: slot.from + slot.element.length + 1, to: slot.from + slot.element.length + 1, expected: '' as const } : undefined,
    props: slot.props.map((prop) => ({
      name: prop.name,
      kind: prop.kind,
      syntax: prop.syntax,
      from: prop.from,
      to: prop.to,
      expected: prop.expected,
      value: prop.value,
      choices: exposed.components.catalog.find(c => c.name === slot.element)?.props.find(p => p.name === prop.name)?.choices?.slice(),
    })),
  }));
  const islands = exposed.islands.map(({ id, from }) => ({ id, from }));
  const authoring = {
    format: exposed.format,
    boundaries: exposed.instrumentation.boundaries,
    blockBoundaries: blockBoundariesFor(exposed.mapping.roots, exposed.instrumentation.boundaries),
    availableResourcePaths: [],
    focus: exposed.focus,
    editAck: exposed.editAck,
  };
  return { slots, islands, authoring };
}

/** A whole render of `exposed`. */
function renderOf(
  exposed: Exposed,
  session: string,
  { slots, islands, authoring }: ReturnType<typeof describe>,
  fluid: Pick<NonNullable<RenderMessage["fluid"]>, "writeIn" | "over">,
  rest: Pick<RenderMessage, "readOnly" | "preparing" | "focusHandoff">,
): RenderMessage {
  const sources = islandSources(exposed);
  return {
    kind: "render",
    session,
    revision: exposed.revision,
    code: exposed.code,
    modules: exposed.components.modules,
    fluid: {
      epoch: exposed.epoch,
      operation: exposed.operation,
      reset: exposed.reset,
      runtimeKey: exposed.runtimeKey,
      scopeKey: exposed.scopeKey,
      doc: exposed.doc.toJSON(),
      selection: exposed.selection,
      nearest: !exposed.reset && exposed.nearest ? true : undefined,
      answersPaste: exposed.answersPaste,
      history: exposed.history,
      again: exposed.again,
      islands: islands.map((island) => ({ ...island, source: sources.get(island.id) })),
      ...fluid,
    },
    ...rest,
    slots,
    authoring: {
      ...authoring,
      components: exposed.components.catalog.map(({name,description}) => ({name,description})),
    },
  };
}

/** Newer text the frame was sent (`fluid.over`): what it is of, and the projection the frame shows if it takes it. */
type Offer = { incoming: IncomingDocument; base: Exposed; projection: Exposed; port: MessagePort; readOnly: boolean };
/** How long newer text that cannot be shown waits before the view says so: most is put right by its next letters. */
const NEWER_TEXT_WAITS_MS = 3000;
/**
 * How long newer text waits for a pause in the typing. In a long note the
 * next letter comes before the text is ready to show, each time: after this,
 * the answer to a letter waits for the text, and goes with it.
 */
const OFFER_WAITS_MS = 2000;
/** A projection that takes longer is made in a pause, so it does not hold up the answers to what is typed. */
const SLOW_PROJECTION_MS = 40;
const PAUSE_MS = 250;

export function RenderedEditor(props: RenderedEditorProps): React.ReactNode {
  const { appearance, reading } = useAppearance();
  const {
    document,
    externalFrame,
    externalFrameScriptUrl,
    documentEmbedHost,
    documentEmbedsOff,
    embeddedAncestors,
    onContentHeight,
    bottomInset: suppliedBottomInset = 0,
    phone,
    onReading,
    minViewportHeight = 320,
    onSave,
    active = true,
    documentId,
    componentFileId, documentPath = 'note.mdx',
    componentEnvironment: givenEnvironment,
    componentError,
    componentPending: givenPending,
    onHistory,
    incoming = null,
    onIncoming,
    incomingEnvironment,
    onShowSource,
    onPendingChange: onPendingChangeProp,
    onPatch,
    onError,
    errorBanner = true,
    typing = false,
    resources,
    imageResources,
    imageDimensions,
    onReadImage,
    onInsertImage,
    allowedResourcePaths,
    availableResourcePaths: availableResourcePathsProp,
    resourcePathsLoading = false,
    onEditResource,
    editDiagram,
    onOpenLink,
    sandboxOrigin = SANDBOX_ORIGIN,
    readOnly: noMoreEdits = false,
    comments = null,
    writeIn = null,
    onShown,
    onActivity,
    place = null,
    onPlaceShown,
    apiRef,
  } = props;
  const live = onIncoming !== undefined;
  // A live note that becomes read only has what is typed until then first: its
  // view does once an open cell or code block has handed over all it has (below).
  const [writes, setWrites] = useState(!noMoreEdits);
  if (!noMoreEdits && !writes) setWrites(true);
  const readOnly = noMoreEdits && !(live && writes);
  const handedOver = useRef<(() => void) | null>(null);
  // Newer text the frame took came with its environment, which is the
  // document's until the app has another one: it is not checked again.
  const [offered, setOffered] = useState<{ environment: ComponentEnvironment; given: ComponentEnvironment | undefined } | null>(null);
  const ownEnvironment = offered?.given === givenEnvironment ? offered?.environment : undefined;
  const componentEnvironment = ownEnvironment ?? givenEnvironment;
  const componentPending = ownEnvironment ? false : givenPending;
  // The paths by what they are: a host can pass a new array of the same
  // paths on every render, and the frame is sent them only when they change.
  const availablePathsKey = availableResourcePathsProp ? JSON.stringify(availableResourcePathsProp.filter(path => path !== documentPath)) : null;
  const availableResourcePaths = useMemo(() => availablePathsKey === null ? undefined : JSON.parse(availablePathsKey) as string[], [availablePathsKey]);
  const pendingOwners = useRef({ fluid: false, draft: false });
  const pendingChangeListener = useRef(onPendingChangeProp);
  useLayoutEffect(() => {pendingChangeListener.current = onPendingChangeProp;});
  // Edits that landed while the view was hidden: it moves on to newer text after them.
  const [landed, setLanded] = useState(0);
  const hidden = useRef(!active);
  useLayoutEffect(() => { hidden.current = !active; });
  const setPending = useCallback((owner: 'fluid' | 'draft', pending: boolean) => {
    const owners = pendingOwners.current, was = owners.fluid || owners.draft;
    owners[owner] = pending;
    if (!owners.draft) handedOver.current?.();
    const now = owners.fluid || owners.draft;
    if (was && !now && hidden.current) setLanded((count) => count + 1);
    onPendingChangeProp?.(now);
  }, [onPendingChangeProp]);
  const onPendingChange = useCallback((pending: boolean) => setPending('fluid', pending), [setPending]);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [insertingBlock, setInsertingBlock] = useState(false);
  // The port given to the frame's document when it said ready: every message
  // to the frame goes on it, and only messages on it are the frame's.
  const portRef = useRef<MessagePort | null>(null);
  const snapshotAcknowledged = useRef<{port: MessagePort; projection: Exposed} | null>(null);
  const onPortMessage = useRef<((event: MessageEvent) => void) | null>(null);
  const session = useMemo(() => newSessionToken(), []);
  // The frame's palette and reading preferences, as of the latest render,
  // and what the frame on a port was last sent of them. A frame gets them
  // the moment it has its port, before anything about the note, so the
  // note's first paint is in them whenever its render comes.
  const workbenchPresentation = useWorkbenchPresentation();
  const topInset = externalFrame ? 0 : workbenchPresentation.topInset;
  const immersive = workbenchPresentation.focus;
  const textScale = workbenchPresentation.textScale;
  const bottomInset = Math.max(suppliedBottomInset, workbenchPresentation.bottomInset);
  const presentation = useRef({ appearance, reading, bottomInset, topInset, immersive, textScale, phone });
  useLayoutEffect(() => {
    presentation.current = { appearance, reading, bottomInset, topInset, immersive, textScale, phone };
  });
  const presented = useRef<{ port: MessagePort } & typeof presentation.current | null>(null);
  const present = useCallback((port: MessagePort) => {
    const { appearance, reading, bottomInset, topInset, immersive, textScale, phone } = presentation.current;
    const sent = presented.current?.port === port ? presented.current : null;
    if (sent?.appearance !== appearance) port.postMessage({ kind: "appearance", session, ...appearance });
    if (sent?.reading !== reading || sent.bottomInset !== bottomInset || sent.topInset !== topInset || sent.immersive !== immersive || sent.textScale !== textScale || sent.phone !== phone)
      port.postMessage({ kind: "reading-preferences", session, installed: workbenchPresentation.installed, nativeControls: window.document.documentElement.dataset.nativeEdgeControls === "1", preferences: reading, bottomInset, topInset, immersive, textScale, phone });
    presented.current = { port, appearance, reading, bottomInset, topInset, immersive, textScale, phone };
  }, [session, workbenchPresentation.installed]);
  // The frame's document: the sandbox domain's page, or the `srcdoc`. Each
  // loads once and every render arrives on its port (sent again when the
  // frame says ready and gets one). A new key is a new iframe.
  const pageUrl = useMemo(() => sandboxFrameUrl(sandboxOrigin, FRAME_PAGE_PATH), [sandboxOrigin]);
  const [frameDoc, setFrameDoc] = useState(() => ({ key: 0, hosted: !externalFrame && pageUrl !== null && !sandboxFailed && navigator.onLine !== false, ready: false, stopped: false }));
  const srcdocModule = useModule(srcdocFrame, !externalFrame && !frameDoc.hosted);
  const srcdoc = useMemo(() => srcdocModule.module?.buildPreviewSrcdoc() ?? null, [srcdocModule.module]);
  const frameLoads = useRef(0);
  const frameReady = useRef(false);
  const readyAfterLoad = useRef(0);
  const lastReplaced = useRef(-Infinity);
  // A new frame in place of the current one: messages stop going to the old
  // one at once (every post goes on its port), and the new one gets the
  // current render when it says ready.
  const replaceFrame = useCallback((next: { hosted?: boolean; stopped?: boolean }) => {
    snapshotAcknowledged.current = null;
    frameRef.current = null;
    portRef.current?.close();
    portRef.current = null;
    frameLoads.current = 0;
    frameReady.current = false;
    window.clearTimeout(readyAfterLoad.current);
    pendingOwners.current = { fluid: false, draft: false };
    onPendingChangeProp?.(false);
    if (next.hosted === false) sandboxFailed = true;
    setFrameDoc((current) => ({ key: current.key + 1, hosted: next.hosted ?? current.hosted, ready: false, stopped: next.stopped ?? current.stopped }));
  }, [onPendingChangeProp]);
  // The sandbox domain's page says ready, or the `srcdoc` frame takes its place.
  useEffect(() => {
    if (!frameDoc.hosted || frameDoc.stopped) return;
    const timer = window.setTimeout(() => {
      if (!frameReady.current) replaceFrame({ hosted: false });
    }, FRAME_READY_TIMEOUT);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(readyAfterLoad.current);
    };
  }, [frameDoc.hosted, frameDoc.key, frameDoc.stopped, replaceFrame]);
  const onFrameLoad = () => {
    frameLoads.current += 1;
    if (frameLoads.current > 1) {
      // The frame navigated itself (a note's code, or a link): what it shows
      // now is not the frame this editor made.
      const now = performance.now();
      const again = now - lastReplaced.current < FRAME_RESET_WINDOW;
      lastReplaced.current = now;
      replaceFrame(again ? { stopped: true } : {});
      return;
    }
    if (!frameDoc.hosted || frameReady.current) return;
    // Loaded but not ready: an error page (offline, or not found).
    readyAfterLoad.current = window.setTimeout(() => {
      if (!frameReady.current) replaceFrame({ hosted: false });
    }, FRAME_READY_AFTER_LOAD);
  };
  const [exposed, setExposed] = useState<Exposed | null>(null);
  // Preparation revoked this projection's epoch. Even an unchanged module
  // key must receive a fresh full projection before writes resume.
  const [preparationInvalidated, setPreparationInvalidated] = useState<Exposed | null>(null);
  // The error the note's text gave, with the text it was found in.
  const [compileError, setCompileError] = useState<{ text: string; message: string } | null>(null);
  const [runtimeFailure, setRuntimeFailure] = useState<ComponentRuntimeFailure | null>(null);
  // A failed module cannot poison another source, document or approved code
  // version. A changed environment retries its full projection normally.
  const componentRuntimeFailure = runtimeFailure && document.format === 'mdx' &&
    runtimeFailure.identity === documentId && runtimeFailure.path === documentPath &&
    runtimeFailure.text === document.text && runtimeFailure.revision === document.revision &&
    runtimeFailure.environmentKey === (componentEnvironment?.key ?? runtimeFailure.environmentKey) ? runtimeFailure : null;
  const componentFailure = componentError ?? componentRuntimeFailure?.message;
  if (componentPending || componentFailure) {
    if (exposed !== preparationInvalidated) setPreparationInvalidated(exposed);
  } else if (preparationInvalidated && exposed !== preparationInvalidated) setPreparationInvalidated(null);
  const retainedSavedBuiltinPresentation = !componentFailure &&
    canRetainSavedBuiltinPresentation(exposed,document,documentId,documentPath,writeIn);
  const presentationScope = useMemo(() => ({identity:documentId,path:documentPath,text:document.text,format:document.format,revision:document.revision}),
    [documentId,documentPath,document.text,document.format,document.revision]);
  const exactCurrentPresentation = matchesPresentationScope(exposed,presentationScope);
  const approvedEnvironmentKey = componentEnvironment?.key;
  const approvedPreparingPresentation = canRetainPreparingPresentation(exposed,presentationScope,approvedEnvironmentKey);
  const currentProjectionReady = !componentPending && !componentFailure && exposed !== preparationInvalidated &&
    matchesApprovedPresentation(exposed,presentationScope,approvedEnvironmentKey);
  // An ordinary Source change keeps the existing controls and their local
  // drafts mounted. Its stale mapping still has no parent write authority.
  // Preparation separately freezes the retained display until its approved
  // current projection is ready.
  const displayReadOnly = Boolean(readOnly || componentPending || componentFailure || exposed?.provisional || retainedSavedBuiltinPresentation ||
    exactCurrentPresentation && !currentProjectionReady || exposed && exposed.components.key !== (approvedEnvironmentKey ?? ''));
  // Read-only just until the next projection: the note's fields stay open.
  const preparing = displayReadOnly && !readOnly && !componentFailure;
  const currentPresentationRevision = exactCurrentPresentation && exposed !== null &&
    (exposed.provisional || !componentFailure && (document.format === 'md' || componentEnvironment !== undefined)) ? exposed.revision : undefined;
  const [editNotice, setEditNotice] = useState<string | null>(null);
  // An edit was lost to a change of the note whose projection is still on its
  // way: when that lands, the notice saying so stays.
  const keepNotice = useRef(false);
  // An edit came while the note's components were prepared again: the frame
  // sends it again then, unless the note has changed by that time.
  const leftUnanswered = useRef(false);
  // An edit of a field that came just then. The page hears it once the same
  // note shows again: only for a newer one does the frame see to it itself.
  const leftField = useRef<{ port: MessagePort; edit: Extract<ChildMessage, { draftId?: number }> } | null>(null);
  const [readyTick, setReadyTick] = useState(0);
  // Frame modules sent to the frame since it last said ready: it asks for
  // each once, and again only after a failed load.
  const sentModules = useRef(new Set<string>());
  // What the frame was last told (Exposed above).
  const authority = useRef<Exposed | null>(null);
  const epoch = useRef(0);
  // Epochs given out. An offer has one before the frame takes it, while the document on screen keeps its own.
  const issued = useRef(0);
  const nextEpoch = useCallback(() => (epoch.current = ++issued.current), []);
  const snapshotAlive = useRef(true);
  const snapshotPreparing = useRef(false);
  const [snapshotRequested,setSnapshotRequested] = useState(false);
  const renderingNeeded = active || snapshotRequested;
  const snapshotProblem = useRef<string | null>(null);
  const snapshotPending = useRef<{
    request: string; projection: Exposed;
    answer: (result: {entries?: SnapshotEntry[]; error?:string}) => void;
  } | null>(null);
  useEffect(() => {
    snapshotAlive.current = true;
    return () => {snapshotAlive.current = false; snapshotPending.current = null;};
  }, []);
  useLayoutEffect(() => {
    snapshotProblem.current = componentFailure ?? (componentPending ? 'Component preparation must finish before exporting.' : null) ?? (compileError?.text === document.text ? compileError.message : null);
  }, [componentFailure, componentPending, compileError, document.text]);
  const latestDocument = useRef(document);
  const embedContext = useRef({session,revision:document.revision,text:document.text,format:document.format,active:renderingNeeded,
    owner:externalFrame ?? null as Window | null,path:documentPath,ancestors:embeddedAncestors ?? [documentPath],
    host:documentEmbedHost,noHost:documentEmbedsOff,frameScriptUrl:externalFrameScriptUrl,referencesKey:undefined as string | undefined});
  useLayoutEffect(() => {
    embedContext.current = {session,revision:document.revision,text:document.text,format:document.format,active:renderingNeeded,
      owner:externalFrame ?? frameRef.current?.contentWindow ?? null,path:documentPath,ancestors:embeddedAncestors ?? [documentPath],
      host:documentEmbedHost,noHost:documentEmbedsOff,frameScriptUrl:externalFrame ? externalFrameScriptUrl : frameDoc.hosted && pageUrl ? new URL('frame.js',pageUrl).href : undefined,
      referencesKey:exposed?.text === document.text ? exposed.runtimeKey : undefined};
  });
  useLayoutEffect(() => {
    documentEmbedHost?.setActive?.(session,renderingNeeded);
    return () => documentEmbedHost?.setActive?.(session,false);
  },[documentEmbedHost,session,renderingNeeded]);
  const embedController = useRef<DocumentEmbedController | null>(null);
  useEffect(() => {
    const controller = new DocumentEmbedController({
      context:() => embedContext.current,
      send:message => portRef.current?.postMessage(message),
      nonce:newSessionToken,
      bootstrap:config => srcdocFrame.load().then(module => module.buildPreviewSrcdoc(config,embedContext.current.frameScriptUrl)),
    });
    embedController.current = controller;
    return () => { controller.dispose(); embedController.current = null; };
  }, []);
  useEffect(() => { embedController.current?.reconcile(); }, [document.text,document.format,documentEmbedHost]);
  useEffect(() => () => embedController.current?.dispose(), [frameDoc.key]);
  // A link in the note was clicked, said in a window post from the frame
  // (the handshake effect below). Only a person's click opens anything: the
  // frame's own code cannot, since a click in the frame is what activates this
  // page too.
  const openLink = useEffectEvent((data: unknown, frame: Window) => {
    const checked = checkChildMessage({ data, source: frame, expectedSource: frame, session, revision: authority.current?.revision ?? -1 });
    if (!checked.ok || checked.message.kind !== "open-link") return;
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (activation && !activation.isActive) return;
    onOpenLink?.(checked.message.href);
  });
  const copyCode = useEffectEvent((event: MessageEvent, frame: Window) => {
    const port = portRef.current;
    if (!port) return;
    handleCodeCopyRequest({
      data: event.data,
      source: event.source,
      expectedSource: frame,
      session,
      port,
      currentPort: () => portRef.current,
      activation: (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation,
      writeText: text => navigator.clipboard.writeText(text),
    });
  });
  // Save's key comes twice, in either order: as a window post, which alone
  // may save, and on the port, after everything typed before it. Saving at
  // the post alone could leave out the last letters typed. The app then saves
  // the note's source, as for the key pressed outside the frame: once the
  // edits on their way to it are in (`onPendingChange`).
  const saveKey = useRef<{ reached: number; waiting: { press: number; meta: boolean; ctrl: boolean } | null }>({ reached: 0, waiting: null });
  const save = useEffectEvent(({ meta, ctrl }: { meta: boolean; ctrl: boolean }) => {
    if (!active) return;
    if (externalFrame) onSave?.();
    else frameRef.current?.dispatchEvent(new KeyboardEvent('keydown', {
      key:'s',code:'KeyS',metaKey:meta,ctrlKey:ctrl,
      bubbles:true,cancelable:true,
    }));
  });
  const saveKeyReached = useEffectEvent((press: unknown) => {
    const key = saveKey.current;
    if (typeof press !== 'number' || press <= key.reached) return;
    key.reached = press;
    const { waiting } = key;
    if (!waiting || waiting.press > press) return;
    key.waiting = null;
    save(waiting);
  });
  // A press still waiting is for the document it was made in.
  useLayoutEffect(() => () => { saveKey.current.waiting = null; }, [documentId, documentPath]);
  const pendingLocalEdit = useRef<{
    identity?: number; revision: number; text: string;
    ack: NonNullable<NonNullable<RenderMessage['authoring']>['editAck']>;
  } | null>(null);
  const activatedDocumentAction = useEffectEvent((event: MessageEvent, frame: Window) => {
    const checked = checkChildMessage({data:event.data,source:event.source,expectedSource:frame,session,revision:authority.current?.revision ?? -1});
    if (!checked.ok) return;
    const message = checked.message;
    const activation = (navigator as Navigator & {userActivation?:{isActive:boolean}}).userActivation;
    if (activation?.isActive !== true) return;
    if (message.kind === 'document-embed-action') {
      embedController.current?.handle(message, true);
      return;
    }
    if (message.kind !== 'shortcut' || message.key !== 's' || (!message.meta && !message.ctrl) || message.alt) return;
    const press = message.press ?? 0;
    if (saveKey.current.reached >= press) save(message);
    else saveKey.current.waiting = { press, meta: message.meta, ctrl: message.ctrl };
  });
  // The handshake (docs/architecture.md, Component isolation): the frame's
  // first `ready`, a window post, is answered with one port of a new channel,
  // and every message after it, both ways, goes on that channel. A port stays
  // with the document it was given to, so a page the frame navigates to,
  // which has the same window, can neither hear the editor nor speak to it.
  // A frame gets one port: a later `ready` from its window is not answered.
  // The frame gets the current render on its port as soon as it has one.
  // After that clicked links and code copies come as window posts, with this
  // editor's session, which only the
  // frame's first document was sent. Listen during the DOM commit so a
  // cached srcdoc cannot announce itself before the parent is listening.
  useLayoutEffect(() => {
    let connected = true;
    const connectFrame = (frame: Window) => {
      if (portRef.current) return;
      const channel = new MessageChannel();
      channel.port1.onmessage = (portEvent) => onPortMessage.current?.(portEvent);
      portRef.current = channel.port1;
      saveKey.current = { reached: 0, waiting: null };
      // First on the port, before a render can go on it: the port is made
      // here, outside React, and a render committed earlier can post on it
      // before the next commit's effects run.
      present(channel.port1);
      const connect: ConnectMessage = { kind: "connect" };
      frame.postMessage(connect, "*", [channel.port2]);
      frameReady.current = true;
      setFrameDoc((current) => (current.ready ? current : { ...current, ready: true }));
      sentModules.current.clear();
      setReadyTick((tick) => tick + 1);
    };
    const onWindowMessage = (event: MessageEvent) => {
      embedController.current?.ready(event);
      const frame = externalFrame ?? frameRef.current?.contentWindow;
      if (event.source !== frame || frame == null) return;
      if (portRef.current) {
        if ((event.data as { kind?: unknown } | null)?.kind === 'copy-code') copyCode(event, frame);
        else if (['document-embed-action','shortcut'].includes(String((event.data as {kind?:unknown}|null)?.kind))) activatedDocumentAction(event,frame);
        else openLink(event.data, frame);
        return;
      }
      const checked = checkChildMessage({ data: event.data, source: event.source, expectedSource: frame, session, revision: -1 });
      if (!checked.ok || checked.message.kind !== "ready") return;
      connectFrame(frame);
    };
    window.addEventListener("message", onWindowMessage);
    // The app mounted this editor only after the known nested engine's ready.
    // StrictMode replays effects in development. Wait until its throwaway
    // setup has cleaned up before transferring the engine's one allowed port.
    if (externalFrame) queueMicrotask(() => { if (connected) connectFrame(externalFrame); });
    return () => {
      connected = false;
      window.removeEventListener("message", onWindowMessage);
      portRef.current?.close();
      portRef.current = null;
    };
  }, [session,externalFrame,present]);
  // Reading-only viewer: a snapshot of parent-generated pixels. Opening or
  // closing it never touches the projection, draft, or history above.
  const [viewer, setViewer] = useState<{ path: string; svg: string } | null>(
    null,
  );
  const [diagramPending, setDiagramPending] = useState(false)
  const reportDiagramPending = props.onDiagramPending
  const editingDiagram = useCallback((pending: boolean) => {
    setDiagramPending(pending)
    reportDiagramPending?.(pending)
  }, [reportDiagramPending])
  // Only a passive inspection can be dismissed without an explicit choice.
  if (!active && viewer !== null && !diagramPending) setViewer(null);
  // The Comment action by the selection, and Comment on section by the heading under the pointer.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [selectionAction, setSelectionAction] = useState<CommentAction | null>(null);
  const [headingAction, setHeadingAction] = useState<CommentAction | null>(null);
  // The marker column: one marker per line where commented text starts, at the line's middle in the frame.
  const [commentMarkers, setCommentMarkers] = useState<readonly { ids: string[]; top: number; active: boolean }[]>([]);
  const headingHold = useRef({ hovered: false, timer: 0 });
  const commentsRef = useRef(comments);
  useLayoutEffect(() => {
    commentsRef.current = comments;
  }, [comments]);
  const viewerActive = useRef(active);
  useLayoutEffect(() => {
    viewerActive.current = active;
  }, [active]);
  // A press on the note that closed one of the app's menus never reached the frame.
  useEffect(() => rootRef.current ? onPressed(rootRef.current, ({ x, y }) => {
    const box = frameRef.current?.getBoundingClientRect();
    if (box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) portRef.current?.postMessage({ kind: "pressed", session, x: x - box.left, y: y - box.top });
  }) : undefined, [session]);
  const closeViewer = useCallback(
    (path: string) => {
      setViewer(null);
      // The parent cannot read the opaque frame DOM, so it asks the frame
      // to return focus to the exact originating View action.
      if (viewerActive.current) {
        portRef.current?.postMessage({ kind: "resource-focus", session, path });
      }
    },
    [session],
  );
  const errorId = useId();
  /** Where the caret goes in the note's next revision; `undone`: undo or redo made that, and a drawing or table there can be selected instead. */
  const pendingFocus = useRef<PendingFocus | null>(null);
  // The note the last undo or redo from the frame made, until the app renders it.
  const stepped = useRef<{ revision: number; text: string } | null>(null);
  /** Which of those the frame asked for it was. */
  const historyStep = useRef<number | undefined>(0);
  const hasExposed = exposed !== null;
  const imageTarget = useRef({documentId,documentPath,active,onPatch});
  const imageReadInFlight = useRef<{key:string;preview?:ImagePreview;identity?:number;path:string;text:string;revision:number;format:DocumentSnapshot['format'];port:MessagePort;reader:NonNullable<RenderedEditorProps['onReadImage']>} | null>(null);
  useLayoutEffect(() => {
    imageTarget.current = {documentId,documentPath,active,onPatch};
  }, [documentId,documentPath,active,onPatch]);
  // The newer saved version the note last took, for the projection below,
  // which writes each one in once; and the render that does, with the
  // position where the blocks it added start.
  const arrival = useRef(writeIn);
  const writtenIn = useRef<WriteIn | null>(null);
  const writingIn = useRef<{ exposed: Exposed; position: number } | null>(null);
  useLayoutEffect(() => {
    arrival.current = writeIn;
  }, [writeIn]);
  const rejectPendingDraft = useCallback((reason: string) => {
    const draftId = pendingLocalEdit.current?.ack.draftId;
    if (draftId !== undefined)
      portRef.current?.postMessage({ kind: 'source-draft-settled', session, revision: latestDocument.current.revision, draftId, outcome: 'rejected', reason: reason.slice(0, 2000) });
    pendingLocalEdit.current = null;
    setPending('draft', false);
  }, [setPending, session]);
  // A new callback is not a new document. Canceling here on callback
  // identity changes would invalidate the layout effect's new projection
  // after it starts, leaving a pending Source edit permanently undisplayed.
  useEffect(() => () => {
    nextEpoch();
    authority.current = null;
    pendingOwners.current = { fluid: false, draft: false };
    pendingChangeListener.current?.(false);
  }, [nextEpoch]);
  useLayoutEffect(() => {
    latestDocument.current = document;
  }, [document]);
  useLayoutEffect(() => {
    if (componentPending || componentFailure) {
      authority.current = null;
      nextEpoch();
      return;
    }
    const current = authority.current;
    if (current && (current.identity !== documentId || current.path !== documentPath || current.format !== document.format)) {
      authority.current = null;
      nextEpoch();
      return;
    }
    if (
      current &&
      (current.identity !== documentId ||
        current.text !== document.text ||
        current.revision !== document.revision ||
        current.format !== document.format ||
        current.components.key !== (componentEnvironment?.key ?? ''))
    ) {
      authority.current = null;
      nextEpoch();
    }
  }, [document.text, document.revision, document.format, documentId, documentPath, componentEnvironment, componentPending, componentFailure, nextEpoch]);

  // Decide whether source needs a new projection in the same commit phase as
  // latestDocument above. A passive effect for revision N can run after the
  // next frame transaction has committed authority N+1, mistake it for an
  // external change, and reset the live caret/queued input to old source N.
  useLayoutEffect(() => {
    if (!renderingNeeded) return;
    const provisional = document.format === 'mdx' && Boolean(componentPending || componentFailure);
    // Preserve an approved healthy tree while the next complete source is
    // checked: an intermediate static tree would reset unchanged components.
    // Initial/provisional documents still publish each checked prose revision.
    const deferredLabel = componentFailure ? 'Component unavailable. Edit Source to review its code.' : 'Loading component. Rendered editing waits for preparation.';
    if (provisional && retainedSavedBuiltinPresentation) return;
    if (provisional && exposed && exposed.identity === documentId && exposed.path === documentPath && exposed.format === document.format) {
      if (!componentFailure && !exposed.provisional && componentEnvironment !== undefined && exposed.components.key === componentEnvironment.key) return;
      if (exposed.provisional && exposed.text === document.text && exposed.revision === document.revision && exposed.components.key === `deferred:${deferredLabel}`) return;
    }
    if (!provisional && componentEnvironment && componentEnvironment.source !== document.text) return;
    const own = authority.current;
    if (
      own &&
      own.identity === documentId &&
      own.path === documentPath &&
      own.text === document.text &&
      own.revision === document.revision &&
      own.format === document.format &&
      own.components.key === (componentEnvironment?.key ?? '')
    )
      return;
    let cancelled = false;
    const generation = nextEpoch();
    projectForEditor(document.text, document.format, componentEnvironment,
      provisional ? {label: deferredLabel} : undefined).then(
      (projection) => {
        if (cancelled) return;
        try {
          if (generation !== epoch.current) return;
          const place = takePendingFocus(pendingFocus, document.revision, provisional);
          const focus = place?.offset;
          const position = !place || place.undone ? null : fluidPositionForSourceOffset(projection, place.offset);
          const next: Exposed = {
            ...projection,
            provisional,
            identity: documentId,
            path: documentPath,
            revision: document.revision,
            epoch: generation,
            operation: 0,
            reset: true,
            history: historyStep.current,
            again: !provisional && exposed !== null && !exposed.provisional && matchesPresentationScope(exposed, presentationScope) || undefined,
            focus,
            selection: place?.undone
              ? fluidSelectionForSourceOffset(projection, place.offset) ?? undefined
              : position == null
                ? undefined
                : { anchor: position, head: position },
            editAck: pendingLocalEdit.current?.identity === documentId &&
              pendingLocalEdit.current?.revision === document.revision &&
              pendingLocalEdit.current?.text === document.text
              ? pendingLocalEdit.current.ack : undefined,
          };
          // The version the note took, as it arrived: its added blocks write in.
          const arrived = arrival.current;
          let writeInAt: number | null = null;
          if (arrived && arrived !== writtenIn.current && arrived.documentId === documentId && arrived.text === document.text) {
            writtenIn.current = arrived;
            const from = appendedFrom(arrived.before, arrived.text);
            writeInAt = from === null ? null : fluidBlockPositionFrom(projection, from);
          }
          writingIn.current = writeInAt === null ? null : { exposed: next, position: writeInAt };
          pendingLocalEdit.current = null;
          authority.current = provisional ? null : next;
          setExposed(next);
          setCompileError(null);
          if (leftUnanswered.current && !provisional && !next.again) setEditNotice(REFUSAL.stale);
          else if (!keepNotice.current) setEditNotice(null);
          if (!provisional) leftUnanswered.current = false;
          keepNotice.current = false;
          // A module failure is local to static islands, not a fatal
          // document error that would hide an embedded readable document.
          onError?.(null);
        } catch (error: unknown) {
          if (cancelled) return;
          const message =
            error instanceof Error ? error.message : String(error);
          setCompileError({ text: document.text, message });
          rejectPendingDraft(message);
          onPendingChange?.(false);
          onError?.(message);
        }
      },
      (error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setCompileError({ text: document.text, message });
        rejectPendingDraft(message);
        onPendingChange?.(false);
        onError?.(message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [document.text, document.revision, document.format, documentId, documentPath, componentEnvironment, componentFailure, componentPending, exposed, renderingNeeded, onError, onPendingChange, rejectPendingDraft, retainedSavedBuiltinPresentation, presentationScope, nextEpoch]);

  // Presentation updates do not re-evaluate MDX or replace in-progress edits.
  // Each goes to a frame as soon as it has its port, and again only when it
  // changes.
  useEffect(() => {
    const port = portRef.current;
    if (port) present(port);
  }, [appearance, reading, bottomInset, topInset, immersive, textScale, phone, readyTick, present]);

  const blockRequest = useRef<BlockRequest | null>(null);
  useEffect(() => {
    if (!active || externalFrame || displayReadOnly) return;
    const insert = (event: Event) => {
      const port = portRef.current;
      if (!port) return;
      const pick = event instanceof CustomEvent ? event.detail : null;
      blockRequest.current = typeof pick === "function" ? { port, pick, request: crypto.randomUUID() } : null;
      port.postMessage({ kind: "insert-menu", session, request: blockRequest.current?.request });
    };
    const historyCommand = (event: Event) => {
      if (!(event instanceof CustomEvent) || (event.detail !== "undo" && event.detail !== "redo")) return;
      portRef.current?.postMessage({ kind: "editing-history", session, direction: event.detail });
    };
    window.addEventListener("elaborating:editing-history:v1", historyCommand);
    window.addEventListener("elaborating:insert-block:v1", insert);
    return () => {
      blockRequest.current = null;
      window.removeEventListener("elaborating:editing-history:v1", historyCommand);
      window.removeEventListener("elaborating:insert-block:v1", insert);
    };
  }, [active, externalFrame, displayReadOnly, session]);

  // The note's image pixels as of the latest render, whose sizes a whole
  // render carries (below).
  const latestImages = useRef(imageResources);
  const latestImageDimensions = useRef(imageDimensions);
  useLayoutEffect(() => {
    latestImages.current = imageResources;
    latestImageDimensions.current = imageDimensions;
  });

  // What the frame has of the note: the last whole render posted on its
  // port. While that render's epoch, code and components hold, the answer to
  // an edit goes as a `render-ack`, without what the frame keeps from it.
  const frameHas = useRef<{ port: MessagePort; readyTick: number; epoch: number; runtimeKey: string; components: Exposed["components"]; exposed: Exposed } | null>(null);
  /**
   * The offers the frame may still take, by epoch: it can take an older one
   * just before a newer one reaches it.
   */
  const offers = useRef(new Map<number, Offer>());
  const newestOffer = useRef<Pick<Offer, "incoming" | "base" | "port"> | null>(null);
  const finishAnswers = useRef<Array<(closed?: boolean) => void>>([]);
  const finishEdits = useCallback(() => {
    const port = portRef.current;
    if (!port || !authority.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const answer = (closed = false) => {
        window.clearTimeout(timer);
        finishAnswers.current = finishAnswers.current.filter((waiting) => waiting !== answer);
        resolve(closed);
      };
      const timer = window.setTimeout(() => answer(), FINISH_WAIT_MS);
      finishAnswers.current.push(answer);
      port.postMessage({ kind: "finish-edits", session });
    });
  }, [session]);
  // The projection the frame took from an offer: it has it, so it is not sent.
  const takenByFrame = useRef<Offer | null>(null);
  // What took a projection's place, for a picture chosen for the text before it.
  const tookPlace = useRef(new WeakMap<Exposed, Offer>());
  // Newer text that does not compile or run waits, and after a while the view says so.
  const [newerTextWaits, setNewerTextWaits] = useState(false);
  const newerTextTimer = useRef(0);
  const newerTextFails = useCallback((fails: boolean) => {
    if (!fails) {
      window.clearTimeout(newerTextTimer.current);
      newerTextTimer.current = 0;
      setNewerTextWaits(false);
    } else if (!newerTextTimer.current) newerTextTimer.current = window.setTimeout(() => setNewerTextWaits(true), NEWER_TEXT_WAITS_MS);
  }, []);
  if (!incoming && newerTextWaits) setNewerTextWaits(false);
  const newerText = incoming !== null;
  useEffect(() => () => {
    window.clearTimeout(newerTextTimer.current);
    newerTextTimer.current = 0;
  }, [newerText]);
  // Text without a view to type in (it does not compile, or its code failed)
  // gives way at once, and so does a hidden view with no edit on its way: it
  // is drawn when it shows again, and what it embeds is what the note embeds
  // now. A text whose first view is still being made stays, or edits coming
  // faster than a view is made would leave the note blank.
  const nothingToType = compileError?.text === document.text || componentFailure !== undefined;
  // What was typed just before the view was hidden can still be on its way
  // here, unannounced: the frame answers after it.
  const [hiddenIsIdle, setHiddenIsIdle] = useState(false);
  useEffect(() => {
    if (!live || renderingNeeded) return;
    let current = true;
    void finishEdits().then(() => { if (current) setHiddenIsIdle(true); });
    return () => {
      current = false;
      setHiddenIsIdle(false);
    };
  }, [live, renderingNeeded, finishEdits]);
  useEffect(() => {
    if (incoming && (nothingToType || hiddenIsIdle && !renderingNeeded && !pendingOwners.current.fluid && !pendingOwners.current.draft)) onIncoming?.(incoming);
  }, [incoming, nothingToType, hiddenIsIdle, renderingNeeded, landed, onIncoming]);
  useEffect(() => {
    if (!live || !noMoreEdits || !writes) return;
    let waiting = true;
    const done = () => {
      if (waiting) setWrites(false);
    };
    const late = window.setTimeout(done, FINISH_WAIT_MS);
    void finishEdits().then(() => {
      // What was typed while the edit before it was on its way goes after the answer to that one.
      handedOver.current = done;
      if (!pendingOwners.current.draft) done();
    });
    return () => {
      waiting = false;
      window.clearTimeout(late);
    };
  }, [live, noMoreEdits, writes, finishEdits]);
  // One offer is projected at a time, and only the newest waits its turn.
  const projecting = useRef<{ next: (() => Promise<void>) | null } | null>(null);
  // Since when newer text waits, or since the last that was taken.
  const waitingSince = useRef<number | null>(null);
  const waitsTooLong = () => waitingSince.current !== null && performance.now() - waitingSince.current > OFFER_WAITS_MS;
  /** The answer to an edit, held until the newer text it goes with is ready, or cannot be. */
  const heldAck = useRef<(() => void) | null>(null);
  const releaseAck = useCallback(() => {
    heldAck.current?.();
    heldAck.current = null;
  }, []);
  const projectionTook = useRef(0);
  /** The frame asked for Undo or Redo, and holds what is typed until newer text or its own document answers it. */
  const historyAsked = useRef(false);
  const resetFrame = useRef<(() => void) | null>(null);
  const baseSeen = useRef<{ base: Exposed; at: number } | null>(null);
  useEffect(() => {
    if (incoming) waitingSince.current ??= performance.now();
    else waitingSince.current = null;
    const port = portRef.current;
    const base = authority.current;
    if (!live || !incoming || !base || !port || !renderingNeeded || snapshotRequested || !currentProjectionReady ||
      base.revision !== document.revision || base.text !== document.text) return;
    const newest = newestOffer.current;
    if (newest?.incoming === incoming && newest.base === base && newest.port === port) return;
    const { text, format, revision } = incoming.document;
    // Capture the request before projecting. Another undo or redo can arrive
    // while this version is being made, with keys waiting for that later one.
    const history = historyStep.current;
    const checked = incomingEnvironment?.source === text ? incomingEnvironment : undefined;
    const mayRun = !componentEnvironment || checked !== undefined || codeOf(text) === codeOf(base.text);
    const current = () => authority.current === base && portRef.current === port;
    const make = async () => {
      if (!current()) return;
      const project = (text: string) => projectForEditor(text, format, componentEnvironment && { ...componentEnvironment, source: text }).catch(() => null);
      let given = incoming;
      let projection: FluidProjection | null = null;
      if (mayRun) {
        const began = performance.now();
        projection = await (checked ? projectForEditor(text, format, checked).catch(() => null) : project(text));
        projectionTook.current = performance.now() - began;
        if (!current()) return;
      }
      newerTextFails(!projection);
      if (!projection) {
        // The text on screen stays, and can be edited. What Undo did shows in it, alone.
        const { undone } = incoming;
        if (undone && (!componentEnvironment || codeOf(undone.document.text) === codeOf(base.text))) {
          given = undone;
          projection = await project(undone.document.text);
          if (!current()) return;
        }
        if (!projection) {
          if (historyAsked.current) resetFrame.current?.();
          return;
        }
      }
      const changes = fewerChanges(base.text, given.changes);
      const added = appendedFrom(base.text, given.document.text);
      const next: Exposed = {
        ...projection,
        identity: documentId,
        path: documentPath,
        revision,
        epoch: ++issued.current,
        operation: 0,
        reset: true,
        history: given.selection ? history : undefined,
        selection: given.selection && (fluidSelectionForSourceOffset(projection, given.selection.head) ?? undefined),
        editAck: { fromRevision: base.revision, patches: changes.map(({ from, to, insert }) => ({ from, to, insertLength: insert.length })), others: true },
      };
      if (newestOffer.current?.base !== base) offers.current.clear();
      newestOffer.current = { incoming, base, port };
      offers.current.set(next.epoch, { incoming: given, base, projection: next, port, readOnly });
      port.postMessage(renderOf(next, session, describe(next), {
        writeIn: added === null ? undefined : fluidBlockPositionFrom(projection, added) ?? undefined,
        over: { epoch: base.epoch, operation: base.operation, moved: movedPlaces(base, projection, changes), undone: given.selection ? true : undefined, answers: heldAck.current ? true : undefined },
      }, { readOnly: readOnly || undefined }));
      releaseAck();
    };
    const start = (job: () => Promise<void>) => {
      const turn: NonNullable<typeof projecting.current> = projecting.current = { next: null };
      void job().finally(() => {
        projecting.current = null;
        if (turn.next) start(turn.next);
        else releaseAck();
      });
    };
    const go = () => {
      if (projecting.current) projecting.current.next = make;
      else start(make);
    };
    if (baseSeen.current?.base !== base) baseSeen.current = { base, at: performance.now() };
    const pause = base.operation > 0 && projectionTook.current > SLOW_PROJECTION_MS && !waitsTooLong()
      ? baseSeen.current.at + PAUSE_MS - performance.now() : 0;
    if (pause <= 0) return go();
    const timer = window.setTimeout(go, pause);
    return () => window.clearTimeout(timer);
  }, [releaseAck, live, incoming, incomingEnvironment, document, exposed, readyTick, renderingNeeded, snapshotRequested, currentProjectionReady, componentEnvironment, documentId, documentPath, readOnly, newerTextFails, session]);
  /** The code of the note that was last kept for a copy of it (`rememberCode`). */
  const rememberedCode = useRef<string | null>(null);
  const preparationFocus = useRef<(PresentationScope & {port:MessagePort;id:number;kind:'saved' | 'module'}) | null>(null);
  const preparationFocusSequence = useRef(0);
  // The frame asked for the whole render again (`render-request`).
  const [renderRequests, setRenderRequests] = useState(0);
  // Post compiled code to the child frame. The render message carries the
  // revision it was built from; the child echoes it back so stale output
  // can never overwrite a newer document. Reposted whenever the frame
  // announces readiness, so a post that raced frame load is never lost.
  useEffect(() => {
    if (!exposed) return;
    const port = portRef.current;
    if (!port) return;
    let focusTarget = preparationFocus.current;
    if (focusTarget && (focusTarget.port !== port || !matchesPresentationScope(focusTarget,presentationScope) || readOnly || componentFailure ||
      focusTarget.kind === 'module' && approvedEnvironmentKey === undefined)) focusTarget = null;
    if (!focusTarget && !readOnly && !componentFailure &&
      (retainedSavedBuiltinPresentation || componentPending && approvedPreparingPresentation))
      focusTarget = {...presentationScope,port,id:++preparationFocusSequence.current,kind:retainedSavedBuiltinPresentation ? 'saved' : 'module'};
    const focusHandoff = focusTarget ? {id:focusTarget.id,capture:!currentProjectionReady} : undefined;
    preparationFocus.current = currentProjectionReady ? null : focusTarget;
    const described = describe(exposed);
    const { slots, islands, authoring } = described;
    // What this tab showed in a note the person can edit comes back from a copy of it.
    if (!readOnly && rememberedCode.current !== exposed.runtimeKey) {
      rememberCode(ownCode, exposed);
      rememberedCode.current = exposed.runtimeKey;
    }
    const has = frameHas.current;
    const taken = takenByFrame.current;
    if (taken?.projection === exposed) {
      takenByFrame.current = null;
      if (has?.exposed === exposed && has.port === port && has.readyTick === readyTick && !focusHandoff && taken.readOnly === displayReadOnly) return;
    }
    // Only an edit's own answer waits, and only while newer text is made for it (above).
    const waits = has !== null && has.exposed !== exposed && !exposed.reset && !exposed.nearest && has.port === port && has.readyTick === readyTick &&
      has.epoch === exposed.epoch && !focusHandoff && projecting.current !== null && waitsTooLong();
    const send = (answer: () => void) => {
      heldAck.current = null;
      if (!waits) return answer();
      heldAck.current = () => {
        if (portRef.current === port && authority.current === exposed) answer();
      };
    };
    if (
      (has?.exposed === exposed || (!exposed.reset && !exposed.nearest)) &&
      has?.port === port && has.readyTick === readyTick && has.epoch === exposed.epoch &&
      has.runtimeKey === exposed.runtimeKey && has.components === exposed.components
    ) {
      const ack: RenderAckMessage = {
        kind: "render-ack",
        session,
        revision: exposed.revision,
        slots,
        readOnly: displayReadOnly || undefined,
        preparing: preparing || undefined,
        ...(focusHandoff ? {focusHandoff} : {}),
        fluid: { epoch: exposed.epoch, operation: exposed.operation, runtimeKey: exposed.runtimeKey, islands },
        authoring,
      };
      send(() => port.postMessage(ack));
      return;
    }
    notePaths.set(session, exposed.path);
    const message = renderOf(exposed, session, described, {
      writeIn: writingIn.current?.exposed === exposed ? writingIn.current.position : undefined,
    }, {
      readOnly: displayReadOnly || undefined,
      preparing: preparing || undefined,
      ...(focusHandoff ? {focusHandoff} : {}),
    });
    // The size of each picture the workbench has pixels for (it read them for
    // this note's images): a frame takes pixels only after a render, so its
    // first paint keeps each picture's box from these, and nothing below a
    // picture moves when its pixels come. The pixels themselves go only for
    // the images the parser finds in the note (below).
    const imageSizes = Object.entries({...latestImages.current,...latestImageDimensions.current}).flatMap(([key, image]) =>
      key.length > 0 && key.length <= 2048 && Number.isSafeInteger(image.width) && Number.isSafeInteger(image.height) &&
      image.width > 0 && image.height > 0 && image.width <= MAX_IMAGE_PIXELS && image.height <= MAX_IMAGE_PIXELS
        ? [{ key, width: image.width, height: image.height }] : []).slice(0, 1024);
    send(() => {
      port.postMessage(imageSizes.length ? { ...message, imageSizes } : message);
      frameHas.current = { port, readyTick, epoch: exposed.epoch, runtimeKey: exposed.runtimeKey, components: exposed.components, exposed };
    });
  }, [exposed, readOnly, componentPending, componentFailure, approvedEnvironmentKey, readyTick, renderRequests, session, retainedSavedBuiltinPresentation, presentationScope, approvedPreparingPresentation, currentProjectionReady, displayReadOnly, preparing]);

  // After the frame was given the note with its components made again, or when
  // they cannot be made, where the edit is refused as any other.
  useEffect(() => {
    const left = leftField.current, shown = authority.current;
    if (!left || !(shown || componentFailure)) return;
    leftField.current = null;
    if (left.port === portRef.current && (!shown || shown.revision === left.edit.revision))
      left.port.dispatchEvent(new MessageEvent("message", { data: left.edit }));
  }, [exposed, componentFailure]);

  // The paths the note may embed, once the frame has a render (it takes
  // them only after one), and again only when they change.
  useEffect(() => {
    if (hasExposed)
      portRef.current?.postMessage({
        kind: "authoring-paths",
        session,
        paths: availableResourcePaths ?? [],
        loading: resourcePathsLoading || undefined,
      });
  }, [availableResourcePaths, resourcePathsLoading, hasExposed, readyTick, session]);

  // Resources follow the render (and every repost): the child keeps the
  // latest pixels for the current session/revision. The parent passes a
  // stable table identity (state, not a fresh literal per render), so this
  // posts when the pixels change or a new projection can receive them.
  // Typing updates the revision but keeps the current projection's epoch.
  const resourceEpoch = exposed?.provisional ? undefined : exposed?.epoch;
  useEffect(() => {
    if (!renderingNeeded || !resources || !authority.current || authority.current.epoch !== resourceEpoch) return;
    const port = portRef.current;
    if (!port) return;
    const message: ResourcesMessage = {
      kind: "resources",
      session,
      revision: authority.current.revision,
      resources: Object.entries(resources).map(([path, svg]) => ({
        path,
        svg,
      })),
    };
    port.postMessage(message);
  }, [renderingNeeded, resourceEpoch, readyTick, session, resources]);

  // The image keys the note references, as the parser reads them: only these
  // get pixels. They are kept by runtimeKey and path. Every image syntax (an
  // image, an image reference and its definition, an HTML or JSX image) is
  // an island or a block the projection keeps aside, whose source the
  // runtimeKey hashes, and the modules' code is in its environment key, so
  // the keys change only with it: typing prose parses nothing.
  const imageKeys = useRef<{ runtimeKey: string; path: string; keys: Promise<ReadonlySet<string>> } | null>(null);
  // The pixels the frame was last sent, and on which port: they go again
  // only when a key or its pixels change.
  const imageDimensionsSent = useRef<{port:MessagePort;readyTick:number;key:string} | null>(null);
  const imagesSent = useRef<{ port: MessagePort; readyTick: number; images: ReadonlyMap<string, ImagePreview> } | null>(null);
  useEffect(() => {
    if (!renderingNeeded || !exposed) return;
    let cancelled = false;
    let known = imageKeys.current;
    if (known?.runtimeKey !== exposed.runtimeKey || known.path !== documentPath) {
      const modules = exposed.components.code.flatMap(entry => entry.path === null ? [] : [{path:entry.path,esm:entry.esm}]);
      known = {
        runtimeKey: exposed.runtimeKey,
        path: documentPath,
        keys: import('../images/references')
          .then(({parseImageReferences}) => parseImageReferences(exposed.text,exposed.format,documentPath,modules))
          .then(refs => new Set(refs.map(ref => ref.key))),
      };
      imageKeys.current = known;
    }
    const keys = known.keys;
    keys.then(allowed => {
      const port = portRef.current;
      const currentDisplay = exposed.identity === documentId && exposed.path === documentPath && exposed.text === document.text && exposed.revision === document.revision && exposed.format === document.format;
      if (cancelled || !port || !currentDisplay || (currentPresentationRevision !== exposed.revision && authority.current !== exposed)) return;
      const referencedKeys = [...allowed].sort().slice(0,1024);
      const sizes = referencedKeys.flatMap(key => {
        const size = imageDimensions?.[key] ?? imageResources?.[key];
        return size && Number.isSafeInteger(size.width) && Number.isSafeInteger(size.height) &&
          size.width > 0 && size.height > 0 && size.width * size.height <= MAX_IMAGE_PIXELS
            ? [{key,width:size.width,height:size.height}] : [];
      });
      const dimensionsKey = JSON.stringify([referencedKeys,sizes]);
      const dimensionsSent = imageDimensionsSent.current;
      // Source revisions alone do not change metadata. Keep the last known
      // box for still-referenced images whose pixels are temporarily absent.
      if ((referencedKeys.length > 0 || dimensionsSent !== null) && (dimensionsSent?.port !== port || dimensionsSent.readyTick !== readyTick || dimensionsSent.key !== dimensionsKey)) {
        port.postMessage({kind:'image-dimensions',session,revision:exposed.revision,keys:referencedKeys,sizes});
        imageDimensionsSent.current = {port,readyTick,key:dimensionsKey};
      }
      const images = new Map(Object.entries(imageResources ?? {}).filter(([key,image]) => allowed.has(key) && image.dataURL.length <= 8 * 1024 * 1024));
      const sent = imagesSent.current;
      if (sent?.port === port && sent.readyTick === readyTick && sent.images.size === images.size &&
        [...images].every(([key,image]) => sent.images.get(key) === image)) return;
      imagesSent.current = {port,readyTick,images};
      let message:ImagesMessage = {kind:'images',session,revision:exposed.revision,reset:true,images:[]};
      let bytes = 0;
      for (const [key,image] of images) {
        if (message.images.length && (bytes + image.dataURL.length > 8 * 1024 * 1024 || message.images.length >= 32)) {
          port.postMessage(message);
          message = {...message,reset:false,images:[]};
          bytes = 0;
        }
        message.images.push({key,...image});
        bytes += image.dataURL.length;
      }
      port.postMessage(message);
    }, error => {
      // A note the parser could not read is read again next time.
      if (imageKeys.current?.keys === keys) imageKeys.current = null;
      if (!cancelled) console.warn('Image references could not be resolved:',error);
    });
    return () => { cancelled = true; };
  }, [renderingNeeded,exposed,documentId,documentPath,document.text,document.revision,document.format,imageResources,imageDimensions,readyTick,session,currentPresentationRevision]);

  // The commented text, as ranges of the document on screen. Marks placed in
  // other text wait for the next; meanwhile the frame's marks move with edits.
  const commentMarks = comments?.marks;
  const commentSource = comments?.source;
  // The frame reports selections and headings while Comment shows, on or off.
  const commentReports = Boolean(comments?.canComment || comments?.offline);
  // The marks the frame was last sent, on which port and in which epoch. The
  // frame moves its marks with its own edits, so the same marks go again only
  // to a new document there: a reset (a new epoch), the nearest form of an
  // edit (which it takes in place of its own), or a new frame.
  const marksSent = useRef<{ port: MessagePort; readyTick: number; epoch: number; marks: string } | null>(null);
  useEffect(() => {
    if (!exposed || commentMarks === undefined || commentSource !== exposed.text) return;
    const port = portRef.current;
    if (!port) return;
    const marks = commentMarks.flatMap((mark) => {
      const range = fluidRangeForSource(exposed, mark.from, mark.to);
      return range ? [{ id: mark.id, from: range.from, to: range.to, active: mark.active, ...(mark.suggestion && { suggestion: mark.suggestion.slice(0, 400) }) }] : [];
    }).slice(0, 1000);
    const key = JSON.stringify([commentReports, marks]);
    const sent = marksSent.current;
    if (!exposed.nearest && sent?.port === port && sent.readyTick === readyTick && sent.epoch === exposed.epoch && sent.marks === key) return;
    marksSent.current = { port, readyTick, epoch: exposed.epoch, marks: key };
    const message: CommentMarksMessage = { kind: "comments", session, revision: exposed.revision, canComment: commentReports, marks };
    port.postMessage(message);
  }, [commentReports, commentMarks, commentSource, exposed, readyTick, session]);

  // Where the person was in Source (`place`): sent after the render of the
  // note's current text, and shown by the frame once it shows it.
  useEffect(() => {
    const port = portRef.current;
    const frame = frameRef.current;
    if (!place || !active || !exposed || !port || !frame || exposed.identity !== documentId || exposed.text !== document.text) return;
    const selection = "selection" in place ? fluidSelectionFor(exposed, place.selection) : null;
    const top = "top" in place ? fluidPositionForSourceOffset(exposed, place.top) : null;
    if (selection) {
      // The frame can take the keyboard only once the page gives it to the frame.
      frame.focus();
      port.postMessage({ kind: "place-show", session, revision: exposed.revision, selection });
    } else if (top !== null) port.postMessage({ kind: "place-show", session, revision: exposed.revision, top });
    onPlaceShown?.();
  }, [active, document.text, documentId, exposed, onPlaceShown, place, readyTick, session]);

  // Expose only the acknowledged projection and its authenticated frame port.
  useEffect(() => {
    const frame = externalFrame ?? frameRef.current?.contentWindow;
    if (!frame || !componentFileId || !active) return;
    let live = true;
    const unregister = registerComponentSurface(frame, () => {
      const projection = authority.current, port = portRef.current;
      if (!projection || !port || snapshotAcknowledged.current?.projection !== projection) return null;
      const current = () => live && projection === authority.current && port === portRef.current &&
        projection.text === latestDocument.current.text && projection.epoch === epoch.current;
      if (!current()) return null;
      return {fileId: componentFileId, text: projection.text, format: projection.format, islands: projection.islands, current,
        child: id => embedController.current?.childFrame(id),
        reveal: (island, from, expand, focus, signal, inside) => new Promise((resolve, reject) => {
          if (!current()) {reject(new Error('The document changed.')); return;}
          signal.throwIfAborted();
          // Firefox requires the owning page to give keyboard focus to its iframe.
          if (focus && !externalFrame) frameRef.current?.focus({preventScroll:true});
          const request = newSessionToken();
          let retry: number | undefined;
          const send = () => {
            if (!current() || signal.aborted) {cancel(); return;}
            port.postMessage({kind:'component-reveal', session, revision:projection.revision, epoch:projection.epoch, island:island.id, from, expand, focus, request, inside});
          };
          const cancel = () => {cleanup(); reject(new Error('Component navigation expired.'));};
          const receive = (event: MessageEvent) => {
            if (event.data?.kind !== 'component-reveal-result' || event.data?.request !== request) return;
            const result = childMessageSchema.safeParse(event.data);
            if (!result.success || result.data.kind !== 'component-reveal-result' || !current() ||
                result.data.session !== session || result.data.revision !== projection.revision || result.data.epoch !== projection.epoch) {cancel(); return;}
            if (result.data.pendingLayout) {retry = window.setTimeout(send, 45); return;}
            cleanup(); resolve(result.data);
          };
          const cleanup = () => {window.clearTimeout(retry); port.removeEventListener('message', receive); signal.removeEventListener('abort', cancel);};
          port.addEventListener('message', receive);
          signal.addEventListener('abort', cancel, {once:true});
          send();
        })};
    });
    return () => {live = false; unregister();};
  }, [componentFileId, externalFrame, readyTick, session, active]);
  // The frame's answer to the place request being waited for.
  const placeAnswer = useRef<((found: FramePlace | null) => void) | null>(null);
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      componentSurface: () => surfaceFor(externalFrame ?? frameRef.current?.contentWindow),
      async exportSnapshot(signal) {
        if (snapshotPreparing.current) throw new Error('Another component export is already running.');
        snapshotPreparing.current = true;
        setSnapshotRequested(true);
        const frozen = {...latestDocument.current};
        const identity = imageTarget.current.documentId;
        const deadline = performance.now() + 20_000;
        let cancel: (() => void) | undefined;
        const currentDocument = () => {
          signal?.throwIfAborted();
          const next = latestDocument.current;
          if (!snapshotAlive.current) throw new Error('The preview closed while preparing the export.');
          if (next.text !== frozen.text || next.revision !== frozen.revision || next.format !== frozen.format || imageTarget.current.documentId !== identity)
            throw new Error('The document changed while preparing the export.');
          if (pendingOwners.current.fluid || pendingOwners.current.draft) throw new Error('Finish the current edit before exporting.');
          if (snapshotProblem.current) throw new Error(snapshotProblem.current);
          if (performance.now() >= deadline) throw new Error('The component preview did not finish rendering in time.');
        };
        try {
          let projection: Exposed;
          let port: MessagePort;
          while (true) {
            currentDocument();
            const candidate = authority.current, channel = portRef.current;
            if (candidate && channel && candidate.text === frozen.text && candidate.revision === frozen.revision &&
              candidate.format === frozen.format && candidate.identity === identity && candidate.epoch === epoch.current &&
              snapshotAcknowledged.current?.port === channel && snapshotAcknowledged.current.projection === candidate) {
              projection = candidate; port = channel; break;
            }
            await new Promise(resolve => window.setTimeout(resolve, 25));
          }
          const expected: typeof projection.islands = [];
          for (const island of [...projection.islands].sort((a,b) => a.from - b.from || b.to - a.to)) {
            if (!expected.some(parent => parent.from <= island.from && parent.to >= island.to)) expected.push(island);
          }
          if (expected.length > MAX_NOTION_SNAPSHOT_ENTRIES) throw new Error('A document can export at most 128 component snapshots.');
          if (!expected.length) return [];
          const request = newSessionToken();
          const answer: {value?: {entries?: SnapshotEntry[]; error?:string}} = {};
          snapshotPending.current = {request, projection, answer: value => {answer.value = value;}};
          const token = {session, revision:projection.revision, epoch:projection.epoch, request};
          const visualIds = expected.filter(island => projection.slots.some(slot => slot.from === island.from && slot.to === island.to &&
            /^[A-Z]/.test(slot.element) && !getComponentDefinition(slot.element))).map(entry => entry.id);
          cancel = () => port.postMessage({kind:'export-snapshot-cancel', ...token});
          port.postMessage({kind:'export-snapshot', ...token, ids:expected.map(entry => entry.id), visualIds});
          while (!answer.value) {
            currentDocument();
            if (authority.current !== projection || epoch.current !== projection.epoch || portRef.current !== port)
              throw new Error('The document changed while preparing the export.');
            await new Promise(resolve => window.setTimeout(resolve, 25));
          }
          currentDocument();
          if (authority.current !== projection || epoch.current !== projection.epoch || portRef.current !== port)
            throw new Error('The document changed while preparing the export.');
          if (answer.value.error) throw new Error(answer.value.error);
          cancel = undefined;
          return matchNotionSnapshotEntries(expected, answer.value.entries ?? []);
        } finally {cancel?.(); snapshotPending.current = null; snapshotPreparing.current = false;setSnapshotRequested(false);}
      },
      revealRange(from, to, focus) {
        const frame = frameRef.current;
        const port = portRef.current;
        const current = authority.current;
        if (!frame || !port || !current) return;
        let range = fluidRangeForSource(current, from, to);
        if (!range) {
          // A table or code fence is one object in the rendered document.
          const block = current.mapping.nodes.find(item => item.node.isAtom && item.node.isBlock && item.from <= from && to <= item.to);
          if (!block) return;
          range = { from: block.pos, to: block.end };
        }
        // The frame can take the keyboard only once the page gives it to the frame.
        if (focus) frame.focus();
        port.postMessage({ kind: "comment-reveal", session, revision: current.revision, from: range.from, to: range.to, focus });
      },
      place() {
        const port = portRef.current;
        if (!port || !authority.current) return Promise.resolve(null);
        placeAnswer.current?.(null);
        return new Promise((resolve) => {
          const answer = (found: FramePlace | null) => {
            window.clearTimeout(timer);
            if (placeAnswer.current === answer) placeAnswer.current = null;
            // A checked answer is about the revision on screen, as the projection is.
            const current = authority.current;
            resolve(found && current ? sourcePlace(current, found) : null);
          };
          const timer = window.setTimeout(() => answer(null), PLACE_WAIT_MS);
          placeAnswer.current = answer;
          port.postMessage({ kind: "place-request", session });
        });
      },
      finishEdits,
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, session, externalFrame, finishEdits]);

  // What the port handler below checks the frame's messages against and acts
  // with, as of the latest render: the document with the projection on screen
  // for it, and the props. One object, written in one layout effect, so a
  // message never meets a document from one render and a projection from
  // another, and the handler stays the same across renders.
  const handlerProps = {
    document, exposed, componentEnvironment, allowedResourcePaths, availableResourcePaths, documentId, documentPath, externalFrame,
    onActivity, onReading, onContentHeight, onEditResource, onError, onHistory, onInsertImage, onPatch, onPendingChange,
    onReadImage, onShown, rejectPendingDraft, readOnly: readOnly || !currentProjectionReady, currentPresentationRevision, resources,
    incoming, onIncoming, readyTick, viewOnly: readOnly, givenEnvironment,
  };
  const latest = useRef(handlerProps);
  const historyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(historyTimer.current), []);
  useLayoutEffect(() => {
    latest.current = handlerProps;
  });
  useEffect(() => {
    // Two port messages can arrive before React paints the first action.
    // Clear it on the next edit without scheduling a render on every key.
    let commentOffered = false;
    const onMessage = (event: Pick<MessageEvent, "currentTarget" | "data">) => {
      const {
        document, exposed, componentEnvironment, allowedResourcePaths, availableResourcePaths, documentId, documentPath, externalFrame,
        onActivity, onReading, onContentHeight, onEditResource, onError, onHistory, onInsertImage, onPatch, onPendingChange,
        onReadImage, onShown, rejectPendingDraft, currentPresentationRevision, resources, onIncoming, readyTick, givenEnvironment,
      } = latest.current;
      // Undo and redo step through Source's own history, not a place in the
      // frame's document, so each one counts: also while the note the last
      // one made is still being projected (a held Ctrl+Z asks faster than a
      // long note projects), and while the note does not compile.
      const stepHistory = ({ direction, step, taken }: Extract<ChildMessage, { kind: 'fluid-history' }>) => {
        historyStep.current = step;
        try {
          if (!onHistory) throw new Error('Source history is unavailable.');
          if (onIncoming) {
            // What it did comes as newer text, with a selection. When none
            // does, nothing was left to undo or redo: the frame, which keeps
            // what is typed until it hears back, gets its document again.
            historyAsked.current = true;
            const shown = authority.current;
            // Typed in a field and taken back there: a step already undone.
            const patch = taken && shown && takenPatch(shown.text, shown.format, shown.instrumentation.leaves, shown.slots, taken);
            if (patch) onPatch(shown.revision, [patch], { taken: true });
            resetFrame.current = () => {
              historyAsked.current = false;
              const current = authority.current;
              if (!current) return;
              authority.current = { ...current, epoch: nextEpoch(), operation: 0, reset: true, selection: undefined, history: step, editAck: undefined };
              setExposed(authority.current);
            };
            onHistory(direction);
            setEditNotice(null);
            window.clearTimeout(historyTimer.current);
            historyTimer.current = window.setTimeout(() => {
              if (!latest.current.incoming?.selection) resetFrame.current?.();
            });
            return;
          }
          const known = stepped.current && stepped.current.revision > latestDocument.current.revision ? stepped.current : latestDocument.current;
          let { revision } = known;
          // Typed in a field and taken back there: a step already undone.
          const patch = taken && exposed && known.text === exposed.text && known.revision === exposed.revision
            ? takenPatch(exposed.text, exposed.format, exposed.instrumentation.leaves, exposed.slots, taken) : null;
          if (patch && onPatch(revision, [patch]) !== false) {
            onHistory('undo');
            revision += 2;
          }
          const result = onHistory(direction);
          setEditNotice(null);
          const before = authority.current;
          if (result.text !== known.text) {
            stepped.current = { revision: revision + 1, text: result.text };
            nextEpoch();
            pendingFocus.current = { revision: revision + 1, offset: result.selection.head, undone: true };
          } else if (before && before.epoch === epoch.current && before.text === result.text) {
            // Nothing left to undo or redo: the caret stays where it is.
            const reset = { ...before, epoch: nextEpoch(), operation: 0, reset: true, selection: undefined, history: step };
            authority.current = reset;
            setExposed(reset);
          }
        } catch (error) {
          onError?.(error instanceof Error ? error.message : String(error));
          const current = authority.current;
          if (!current) return;
          // The frame keeps what is typed until it hears back.
          authority.current = { ...current, epoch: nextEpoch(), operation: 0, reset: true, selection: undefined, history: step };
          setExposed(authority.current);
        }
      };
      const commitLocalEdit = (revision: number, patches: SourcePatch[], draftId?: number, options?: RenderedPatchOptions, around?: [number, number], cellText?: string) => {
        // Keep a rebase lease only for the exact source result of this local
        // rendered edit. External Source/Undo/Reload receives no such lease.
        const next = applySourcePatches(document, revision, patches);
        pendingLocalEdit.current = {
          identity: documentId, revision: next.revision, text: next.text,
          ack: { fromRevision: revision, draftId, cellText, patches: patches.map(({ from, to, insert }) => ({ from, to, insertLength: insert.length, around })) },
        };
        if (onPatch(revision, patches, options) === false) {
          pendingLocalEdit.current = null;
          throw new Error('Source rejected the rendered edit.');
        }
      };
      // Only the current frame's port: anything still arriving on a replaced
      // frame's port is dropped silently. Forged edits from the KNOWN frame
      // still fail the checks below and are rejected visibly.
      const port = portRef.current;
      if (event.currentTarget !== port || port == null) return;
      // Clipboard writes, document actions and Save need an activated window
      // post. The port cannot grant authority to persist or open a document.
      if ((event.data as { kind?: unknown } | null)?.kind === 'copy-code') return;
      if ((event.data as {kind?:unknown}|null)?.kind === 'document-embed-action') return;
      if ((event.data as {kind?:unknown;key?:unknown}|null)?.kind === 'shortcut' && (event.data as {key?:unknown}).key === 's') {
        saveKeyReached((event.data as {press?:unknown}).press);
        return;
      }
      // Comment on section stays a while once the pointer leaves its heading,
      // to be reached from the heading's far end: in the margin it is in nobody's way.
      const leaveHeading = () => {
        window.clearTimeout(headingHold.current.timer);
        headingHold.current.timer = window.setTimeout(() => {
          if (!headingHold.current.hovered) setHeadingAction(null);
        }, HEADING_HOLD);
      };
      // The answer to an edit that changed nothing or was refused: a draft
      // hears of it by its id, and a text that sent its edit itself (a leaf
      // or a block of the note) by the range or block the edit named, so it
      // can send again. An accepted edit is answered by the next render.
      const settle = (edit: ChildMessage, outcome: 'noop' | 'rejected', reason?: string) => {
        if ('draftId' in edit && edit.draftId !== undefined) {
          port.postMessage({ kind: 'source-draft-settled', session, revision: document.revision, draftId: edit.draftId, outcome, reason });
          return;
        }
        if (edit.kind === 'prose-edit' || edit.kind === 'prose-enter')
          port.postMessage({ kind: 'edit-settled', session, revision: edit.revision, target: { from: edit.from, to: edit.to }, outcome });
        else if (edit.kind === 'block-edit')
          port.postMessage({ kind: 'edit-settled', session, revision: edit.revision, target: { block: edit.block }, outcome });
      };
      // The frame took newer text. All it says after this is about that text,
      // and all it said before was about the one this takes the place of.
      const shown = event.data as { kind?: unknown; session?: unknown; epoch?: unknown } | null;
      const offer = shown?.kind === 'rendered' && shown.session === session && typeof shown.epoch === 'number' ? offers.current.get(shown.epoch) : undefined;
      if (offer) {
        const { projection, base, incoming } = offer;
        offers.current.clear();
        newestOffer.current = null;
        if (offer.port !== port) return;
        if (authority.current !== base) {
          // The note changed here at the same moment, by no message of the
          // frame's (a picture chosen in the page): what it shows now goes to it.
          frameHas.current = null;
          setRenderRequests((count) => count + 1);
          return;
        }
        tookPlace.current.set(base, offer);
        // This projection may have left before a later Undo or Redo.
        // Acknowledge only the step the frame is actually waiting for.
        if (incoming.selection && projection.history === historyStep.current) historyAsked.current = false;
        waitingSince.current = null;
        authority.current = projection;
        epoch.current = projection.epoch;
        latestDocument.current = incoming.document;
        snapshotAcknowledged.current = { port, projection };
        frameHas.current = { port, readyTick, epoch: projection.epoch, runtimeKey: projection.runtimeKey, components: projection.components, exposed: projection };
        takenByFrame.current = offer;
        flushSync(() => {
          setExposed(projection);
          setOffered(givenEnvironment ? { environment: projection.components, given: givenEnvironment } : null);
          onIncoming?.(incoming);
        });
        // The last request can be a no-op. Its timer saw the earlier
        // selection still in transit. Now that the frame took that change,
        // answer the request so typing held behind it can go through.
        if (incoming.selection && historyAsked.current && !latest.current.incoming?.selection) {
          window.clearTimeout(historyTimer.current);
          resetFrame.current?.();
        }
        const theirs = incoming.theirs?.flatMap(({ from, to }) => fluidRangeForSource(projection, from, to) ?? []);
        if (theirs?.length) port.postMessage({ kind: "outside-changes", session, revision: projection.revision, ranges: theirs.map(({ from, to }) => ({ from, to })) });
        latest.current.onShown?.();
        return;
      }
      const checked = checkChildMessage({
        data: event.data,
        source: event.currentTarget,
        expectedSource: port,
        session,
        revision: authority.current?.revision ?? -1,
        presentationRevision: currentPresentationRevision,
      });
      if (!checked.ok) {
        if ((event.data as {kind?:unknown}|null)?.kind === 'export-snapshot-result') {
          if ((event.data as {request?:unknown}|null)?.request === snapshotPending.current?.request)
            snapshotPending.current?.answer({error:'The component export returned an invalid or stale snapshot.'});
          return;
        }
        const parsed = childMessageSchema.safeParse(event.data);
        const stale = checked.error.startsWith("Rejected stale frame message");
        if (stale && parsed.success && parsed.data.session === session && "draftId" in parsed.data) {
          const edit = parsed.data, again = comesAgain(edit);
          const waits = !authority.current && (again || currentPresentationRevision === edit.revision);
          if (waits) leftField.current = { port, edit };
          if (waits || again) return;
        }
        // A rejected rendered transaction resets the frame to the current document.
        const resetFrame = (answersPaste?: boolean) => {
          const current = authority.current;
          if (!current) return;
          const reset = { ...current, epoch: nextEpoch(), operation: 0, reset: true, answersPaste };
          authority.current = reset;
          setExposed(reset);
          onPendingChange?.(false);
        };
        // Queue status is informational, not write authority. Old-revision
        // settlement can clear it before the next compiled render arrives.
        if (parsed.success && parsed.data.session === session && parsed.data.kind === 'source-draft-pending') {
          setPending('draft', parsed.data.pending);
          return;
        }
        if (parsed.success && parsed.data.session === session && 'draftId' in parsed.data) {
          const notice = notApplied(checked.error);
          settle(parsed.data, 'rejected', notice);
          if (!authority.current) keepNotice.current = true;
          setEditNotice(notice);
          return;
        }
        // The frame spoke about an older revision of the note, which is
        // routine while the source changes under it: never a render error.
        if (parsed.success && parsed.data.session === session && stale) {
          const message = parsed.data;
          // Where the person is in an older revision says nothing about this one.
          if (message.kind === "place") placeAnswer.current?.(null);
          // But nothing selected or pointed at holds in any, and the frame says it once.
          if (message.kind === "comment-selection" && !message.range) setSelectionAction(null);
          if (message.kind === "comment-heading" && message.pos === null) leaveHeading();
          const outcome = staleChildMessage(message.kind);
          if (outcome === "status" && message.kind === "fluid-pending") onPendingChange?.(message.pending);
          if (outcome === "refusal" && message.kind === "edit-rejected") setEditNotice(message.message);
          if (outcome === "history" && message.kind === "fluid-history") stepHistory({ ...message, taken: undefined });
          if (["fluid-transaction", "fluid-code-fence", "fluid-component"].includes(message.kind) && !authority.current &&
            currentPresentationRevision === ("revision" in message ? message.revision : undefined)) {
            leftUnanswered.current = true;
            return;
          }
          if (outcome === "lost-edit") {
            // Source invalidates authority before its replacement projection
            // arrives. That projection must not erase this rejected edit's
            // notice merely because there was no old tree left to reset.
            if (message.kind === "fluid-paste") return resetFrame(); // It pastes again.
            if (!authority.current) keepNotice.current = true;
            setEditNotice(REFUSAL.stale);
            if (message.kind === "fluid-transaction") resetFrame();
            else settle(message, "rejected", REFUSAL.stale);
          }
          return;
        }
        // An edit that fails the check (such as one with more steps than a
        // message may carry) is refused in plain words, as every edit is.
        const refused = (event.data as { kind?: unknown } | null)?.kind;
        if (refused === "fluid-transaction" || refused === "fluid-paste") {
          setEditNotice(notApplied(checked.error));
          resetFrame(refused === "fluid-paste");
          return;
        }
        onError?.(checked.error);
        return;
      }
      const message = checked.message;
      if (message.kind === 'export-snapshot-result') {
        const pending = snapshotPending.current;
        if (pending?.request === message.request) pending.answer(
          message.epoch === pending.projection.epoch && authority.current === pending.projection
            ? {entries:message.entries, error:message.error}
            : {error:'The document changed while preparing the export.'});
        return;
      }
      if (message.kind === 'component-reveal-result') return; // Answered by the active navigation request.
      if (message.kind === 'document-embed-open' || message.kind === 'document-embed-release' || message.kind === 'document-embed-action' || message.kind === 'document-embed-visibility') {
        const current = authority.current;
        const snapshot = latestDocument.current;
        if (current && current.text === snapshot.text && current.revision === snapshot.revision) embedController.current?.handle(message);
        return;
      }
      if (message.kind === 'document-height') {
        if (externalFrame) onContentHeight?.(message.height);
        return;
      }
      // Ready is the handshake, a window post answered with this port (above).
      if (message.kind === "ready") return;
      // Charts or code highlighting, the first time the note shows them.
      if (message.kind === "load-module") {
        const name = message.name;
        if (sentModules.current.has(name)) return;
        sentModules.current.add(name);
        void srcdocFrame.load().then((module) => module.frameModuleCode(name)).then(
          (code) => ({ code }),
          (error: unknown) => {
            sentModules.current.delete(name);
            return { error: `This part of the preview could not load: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000) };
          },
        ).then((answer) => {
          if (portRef.current === port) port.postMessage({ kind: "module", session, name, ...answer });
        });
        return;
      }
      if (message.kind === "rendered") {
        const current = authority.current;
        if (current && message.epoch === current.epoch && message.revision === current.revision)
          snapshotAcknowledged.current = {port, projection:current};
        onShown?.();
        return;
      }
      if (message.kind === "render-request") {
        // The frame could not place an ack: it is sent the whole render again.
        frameHas.current = null;
        setRenderRequests((count) => count + 1);
        return;
      }
      if (message.kind === "activity") {
        if (message.insertDialog !== undefined) setInsertingBlock(message.insertDialog);
        if (message.reading) onReading?.(message.reading);
        else if (message.scroll === undefined) {
          // Scroll positions also change when the agent writes or a view is restored.
          // Only user input should pause following the agent in the chat panel.
          frameRef.current?.dispatchEvent(new Event("input", { bubbles: true }));
          onActivity?.(message.press);
        }
        if (!externalFrame && frameRef.current && !frameRef.current.closest("[hidden], [inert]"))
          window.dispatchEvent(new CustomEvent("elaborating:document-interaction:v1", { detail: message }));
        return;
      }
      if (message.kind === "place") {
        placeAnswer.current?.(message);
        return;
      }
      if (message.kind === "edits-finished") {
        finishAnswers.current[0]?.(message.closed);
        return;
      }
      if (message.kind === "shortcut") {
        // Replay it as a key press on the frame, where the app's own
        // listeners pick it up as if it had been pressed outside.
        (frameRef.current ?? rootRef.current)?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: message.key,
            code: message.key === "Escape" ? "Escape" : /^[123]$/.test(message.key) ? `Digit${message.key}` : message.key === "." ? "Period" : `Key${message.key.toUpperCase()}`,
            metaKey: message.meta,
            ctrlKey: message.ctrl,
            altKey: message.alt,
            bubbles: true,
            cancelable: true,
          }),
        );
        return;
      }
      if (
        message.kind === "comment-selection" ||
        message.kind === "comment-heading" ||
        message.kind === "comment-open" ||
        message.kind === "comment-markers" ||
        message.kind === "comment-shortcut"
      ) {
        // Positions come from the frame: they are mapped through this
        // editor's own projection, and ids must be threads it marked.
        const current = authority.current;
        const frame = frameRef.current;
        const commenting = commentsRef.current;
        if (message.kind === "comment-open") {
          if (commenting?.marks.some((mark) => mark.id === message.id)) commenting.onOpen(message.id, false);
          return;
        }
        if (message.kind === "comment-markers") {
          const known = new Set(commenting?.marks.map((mark) => mark.id));
          const markers = message.markers.flatMap((marker) => {
            const ids = marker.ids.filter((id) => known.has(id));
            return ids.length > 0 ? [{ ...marker, ids }] : [];
          });
          // The frame says where the markers are for each revision of the
          // note: while typing moves none of them, nothing here renders again.
          setCommentMarkers((shown) => (JSON.stringify(shown) === JSON.stringify(markers) ? shown : markers));
          return;
        }
        if (message.kind === "comment-shortcut") {
          if (!commenting?.canComment) {
            // Offline the key does what it does outside the note: it shows or hides the comments.
            const apple = isApplePlatform();
            frameRef.current?.dispatchEvent(
              new KeyboardEvent("keydown", { key: "m", code: "KeyM", metaKey: apple, ctrlKey: !apple, altKey: true, bubbles: true, cancelable: true }),
            );
            return;
          }
          if (!current) return;
          const range = message.from === message.to
            ? headingCaret(current, message.from)
            : sourceRangeForFluid(current, message.from, message.to);
          if (!commenting || !range) return;
          commenting.onComment(
            message.from === message.to ? { kind: "section", offset: range.from } : { kind: "text", from: range.from, to: range.to },
            current.text,
          );
          return;
        }
        if (message.kind === "comment-selection") {
          const range = current && (commenting?.canComment || commenting?.offline) && message.range ? sourceRangeForFluid(current, message.range.from, message.range.to) : null;
          const place = range && range.from < range.to && frame && message.rect ? actionPlace(frame, message.rect, message.edge, "selection") : null;
          if (place) commentOffered = true;
          setSelectionAction(current && range && place ? { ...place, request: { kind: "text", from: range.from, to: range.to }, source: current.text } : null);
          return;
        }
        window.clearTimeout(headingHold.current.timer);
        const caret = current && (commenting?.canComment || commenting?.offline) && message.pos !== null ? sectionCaret(current, message.pos) : null;
        const place = caret && frame && message.rect ? actionPlace(frame, message.rect, message.edge, "heading") : null;
        if (current && caret && place) {
          commentOffered = true;
          setHeadingAction({ ...place, request: { kind: "section", offset: caret.from }, source: current.text });
        } else leaveHeading();
        return;
      }
      if (message.kind === 'source-draft-pending') {
        setPending('draft', message.pending);
        return;
      }
      if (message.kind === "fluid-pending") {
        if (message.pending && commentOffered) {
          commentOffered = false;
          headingHold.current.hovered = false;
          setHeadingAction(null);
          setSelectionAction(null);
        }
        onPendingChange?.(message.pending);
        return;
      }
      if (message.kind === "fluid-transaction") {
        const before = authority.current;
        const snapshot = latestDocument.current;
        if (
          !before ||
          message.epoch !== epoch.current ||
          message.epoch !== before.epoch ||
          message.operation !== before.operation + 1 ||
          snapshot.text !== before.text ||
          snapshot.revision !== before.revision
        ) {
          keepNotice.current = true;
          setEditNotice(notApplied("Rejected stale rendered transaction; source has changed."));
          return;
        }
        void acceptSourceTransaction({
          snapshot,
          epoch: before.epoch,
          current: () => ({
            snapshot: latestDocument.current,
            epoch: epoch.current,
          }),
          prepare: () =>
            prepareFluidTransaction(
              snapshot,
              before,
              message.steps,
              message.syntax,
              projectForEditor,
            ),
          commit: (result) => {
            if (
              authority.current !== before ||
              epoch.current !== before.epoch ||
              latestDocument.current.text !== snapshot.text ||
              latestDocument.current.revision !== snapshot.revision
            )
              return;
            const next: Exposed = {
              ...result.projection,
              identity: before.identity,
              path: before.path,
              revision: before.revision + (result.text === before.text ? 0 : 1),
              epoch: before.epoch,
              operation: message.operation,
              reset: false,
              nearest: result.nearest !== null,
              // What is being typed in a table or a component at the same time keeps its place.
              editAck: result.text === before.text ? undefined : {
                fromRevision: before.revision,
                patches: result.patches.map(({ from, to, insert }) => ({ from, to, insertLength: insert.length })),
              },
            };
            // The caret after the edit, in the document the source makes.
            const place = result.nearest;
            const after = place ? { anchor: place(message.after.anchor), head: place(message.after.head) } : message.after;
            authority.current = next;
            if (
              onPatch(before.revision, result.patches, {
                group: `${session}:${message.group}`,
                before: fluidSourceSelection(before, message.before) ?? undefined,
                after: fluidSourceSelection(result.projection, after) ?? undefined,
              }) === false
            ) {
              authority.current = before;
              throw new Error("Source rejected the rendered transaction.");
            }
            setExposed(next);
            setEditNotice(null);
            onError?.(null);
          },
        }).catch((error: unknown) => {
          if (authority.current !== before) return;
          const reset = {
            ...before,
            epoch: nextEpoch(),
            operation: 0,
            reset: true,
            selection: message.before,
          };
          authority.current = reset;
          setExposed(reset);
          setEditNotice(notApplied(error instanceof Error ? error.message : String(error)));
        });
        return;
      }
      if (message.kind === "fluid-paste") {
        const before = authority.current;
        const snapshot = latestDocument.current;
        // A newer note is on its way to the frame, which then pastes again.
        if (!before || message.epoch !== before.epoch || message.epoch !== epoch.current || snapshot.text !== before.text || snapshot.revision !== before.revision) return;
        const answer = (note: FluidProjection, revision: number, selection: Exposed["selection"]) =>
          (authority.current = { ...note, identity: before.identity, path: before.path, revision, epoch: nextEpoch(), operation: 0, reset: true, selection, answersPaste: true });
        const refuse = () => setExposed(answer(before, before.revision, message.before));
        void acceptSourceTransaction({
          snapshot,
          epoch: before.epoch,
          current: () => ({ snapshot: latestDocument.current, epoch: epoch.current }),
          prepare: () => pasteClip(snapshot, before, message, message, ownCode, projectForEditor, { path: before.path, noteOf: (copied) => notePaths.get(copied) }),
          commit: (made) => {
            if (!made) return refuse();
            const { patches, text, projection, selection } = made;
            const next = answer(projection, before.revision + (text === before.text ? 0 : 1), selection);
            // An undo step of its own, with the caret after what was pasted.
            if (onPatch(before.revision, patches, { before: fluidSourceSelection(before, message.before) ?? undefined, after: fluidSourceSelection(projection, selection) ?? undefined }) === false) {
              authority.current = before;
              throw new Error("Source rejected the rendered transaction.");
            }
            setExposed(next);
            setEditNotice(null);
            onError?.(null);
          },
        }).then(
          (outcome) => {
            // A new frame has nothing to paste.
            if (outcome === "accepted" || portRef.current === port) return;
            if (!authority.current) keepNotice.current = true;
            setEditNotice(REFUSAL.stalePaste);
          },
          (error: unknown) => {
            if (authority.current !== before) return;
            refuse();
            setEditNotice(notApplied(error instanceof Error ? error.message : String(error)));
          },
        );
        return;
      }
      if (message.kind === "fluid-history") {
        stepHistory(message);
        return;
      }
      if (message.kind === "fluid-code-fence" || message.kind === "fluid-component") {
        const before = authority.current;
        const snapshot = latestDocument.current;
        if (
          !before ||
          before.epoch !== message.epoch ||
          before.epoch !== epoch.current ||
          snapshot.text !== before.text ||
          snapshot.revision !== before.revision
        )
          return;
        let made: (NonNullable<ReturnType<typeof codeFenceFromParagraph>> & { typed?: number }) | null = null;
        try {
          made = message.kind === "fluid-code-fence"
            ? codeFenceFromParagraph(before, message.pos)
            : componentFromParagraph(before, message.pos,
                componentMarkup(snapshot.format, message, availableResourcePaths ?? [], before.components.catalog));
        } catch (error) {
          setEditNotice(notApplied(error instanceof Error ? error.message : String(error)));
        }
        if (made) {
          // The caret goes inside a new code block, or on the line after a
          // new component. The source's own caret stays after what was typed,
          // so undo brings that back with the caret after it.
          pendingFocus.current = { revision: snapshot.revision + 1, offset: made.focus };
          const end = made.typed ?? made.patch.to;
          const typed = { anchor: end, head: end };
          const after = { anchor: made.focus, head: made.focus };
          if (onPatch(snapshot.revision, [made.patch], { before: typed, after }) !== false) return;
          pendingFocus.current = null;
        }
        // Not made: the frame gets its document back, with the caret where it was.
        const paragraph = before.doc.nodeAt(message.pos);
        const end = paragraph ? message.pos + paragraph.nodeSize - 1 : undefined;
        const reset = {
          ...before,
          epoch: nextEpoch(),
          operation: 0,
          reset: true,
          selection: end === undefined ? undefined : { anchor: end, head: end },
        };
        authority.current = reset;
        setExposed(reset);
        return;
      }
      if (message.kind === "edit-rejected") {
        // Refusing a command leaves the current projection and any queued
        // valid edits intact. Component failures use a checked static display.
        setEditNotice(message.message);
        return;
      }
      if (message.kind === "render-error") {
        const error = `Preview failed: ${message.message}`;
        const failed = authority.current;
        // Same-source module rebuilds keep the note revision, so the failed
        // render's epoch must also match before it can revoke current authority.
        if (message.epoch !== undefined && offers.current.delete(message.epoch)) {
          // Newer text whose code does not run: the text on screen stays.
          newerTextFails(true);
          return;
        }
        if (message.epoch !== undefined && message.epoch !== failed?.epoch) return;
        if (failed && componentEnvironment && failed.components.key !== componentEnvironment.key) return;
        setEditNotice(null);
        const recoverable = document.format === 'mdx' && failed && !failed.provisional &&
          failed.identity === documentId && failed.path === documentPath && failed.text === document.text && failed.revision === document.revision;
        if (recoverable) {
          setRuntimeFailure({identity: documentId, path: documentPath, text: document.text, revision: document.revision,
            environmentKey: failed.components.key, message: error});
          setCompileError(null);
          // Revoke writes immediately. Only the complete-source safe projection
          // may replace the failed islands; its parser can still reject bad MDX.
          rejectPendingDraft(error);
          onError?.(null);
        } else {
          setCompileError({ text: failed?.text ?? latestDocument.current.text, message: error });
          onError?.(error);
        }
        authority.current = null;
        nextEpoch();
        onPendingChange?.(false);
        return;
      }
      // A clicked link comes as a window post (openLink above), never on the port.
      if (message.kind === "open-link" || message.kind === 'copy-code') return;
      if (message.kind === "edit-resource") {
        // The path was parsed from evaluated document output: allow only a
        // reference the parent itself parsed from the authoritative source.
        if (!checkEditResource(allowedResourcePaths ?? [], message.path)) {
          onError?.(
            `Rejected edit request outside the document references: ${message.path}`,
          );
          return;
        }
        onEditResource?.(message.path);
        return;
      }
      if (message.kind === "view-resource") {
        // Reading-only inspection: same sender/session checks as edits
        // (via checkChildMessage above) plus the allowlist parsed from the
        // current source, and the parent-owned pixels.
        // The parent never fetches a path on a frame's word and never
        // inserts resource SVG as executable parent DOM.
        if (!viewerActive.current) return;
        if (
          !checkViewResource(allowedResourcePaths ?? [], resources, message.path)
        ) {
          onError?.(
            `Rejected view request outside the document references: ${message.path}`,
          );
          return;
        }
        const svg = resources?.[message.path];
        if (typeof svg !== "string" || svg.length === 0) {
          onError?.(
            `Preview unavailable for ${message.path}: open the file to render it.`,
          );
          return;
        }
        setViewer({ path: message.path, svg });
        return;
      }
      // An edit refused here says why in plain words, as every refusal does.
      const refuse = (reason: string) => {
        if (reason.startsWith("Rejected stale rendered edit") && comesAgain(message)) return;
        const notice = notApplied(reason);
        setEditNotice(notice);
        settle(message, "rejected", notice);
      };
      if (!exposed) {
        refuse("Rejected frame edit with no rendered document.");
        return;
      }
      if (message.revision !== document.revision) {
        refuse("Rejected stale rendered edit; source has changed.");
        return;
      }
      // A module rebuild or approval change can replace the projection while
      // the chooser is open without changing the note's source or revision.
      // The note as it is on screen now: this one, or others' versions that
      // took its place since (live notes), with what each of them changed.
      const noteNow = () => {
        let shown = exposed, now = document;
        const changed: IncomingDocument["changes"][] = [];
        for (let next; shown !== authority.current && (next = tookPlace.current.get(shown)); shown = next.projection) {
          changed.push(next.incoming.changes);
          now = next.incoming.document;
        }
        const target = imageTarget.current, snapshot = latestDocument.current;
        return snapshotAlive.current && target.active && !latest.current.readOnly && portRef.current === port && authority.current === shown &&
          target.documentId === documentId && target.documentPath === documentPath &&
          snapshot.text === now.text && snapshot.revision === now.revision && snapshot.format === now.format ? { document: now, changed } : null;
      };
      const imageEditCurrent = () => noteNow() !== null;
      const chooserCurrent = () => authority.current === exposed && imageEditCurrent();
      /** Give the note a patch made for this version of it, with the caret at `focus` after it. False when it cannot take it. */
      const patchNow = (made: SourcePatch, focus: number): boolean => {
        const now = noteNow();
        const patch = now?.changed.reduce<SourcePatch | null>((patch, changes) => patch && followPatch(patch, changes), made);
        if (!now || !patch) return false;
        pendingFocus.current = {revision: now.document.revision + 1, offset: focus + patch.from - made.from};
        return imageTarget.current.onPatch(now.document.revision, [patch]) !== false;
      };
      if (message.kind === "insert-position") {
        const pending = blockRequest.current;
        if (pending?.request !== message.request || pending.port !== port) return;
        blockRequest.current = null;
        if (!chooserCurrent()) return;
        void pickBlock(pending.pick, message, exposed.instrumentation.boundaries,
          document.format === "mdx" ? exposed.components.catalog : [], availableResourcePaths ?? [],
          exposed.instrumentation.blocks,
        ).then(choice => {
          if (!choice) return;
          if (!chooserCurrent() || latest.current.availableResourcePaths !== availableResourcePaths) {
            setEditNotice("The note or its files changed. Choose a block position again.");
            return;
          }
          // Run the same validation, patch, focus and undo path as the shared picker.
          onMessage({ currentTarget: port, data: choice });
        }).catch(() => setEditNotice("Couldn’t insert the block. Choose its type and position again."));
        return;
      }
      if (message.kind === 'insert-image') {
        if (!imageEditCurrent() || !onInsertImage) { refuse('This note cannot accept images.'); return; }
        if (!exposed.instrumentation.boundaries.some(boundary => boundary.id === message.boundary)) {
          refuse('Choose a current document position for the image.'); return;
        }
        try {
          const files = message.files ? imageFilesFromPayloads(message.files) : undefined;
          let committed = false;
          onInsertImage({files,commit:async images => {
            if (committed || !imageEditCurrent()) {
              setEditNotice('The note changed while choosing an image. Choose its position again.');
              return false;
            }
            try {
              const result = insertImages(document,document.revision,exposed.instrumentation.boundaries,message.boundary,documentPath,images);
              if (!patchNow(result.patch, result.focus)) return false;
              committed = true;
              setEditNotice(null);
              return true;
            } catch (error) {
              setEditNotice(notApplied(error instanceof Error ? error.message : String(error)));
              return false;
            }
          }});
        } catch (error) { refuse(error instanceof Error ? error.message : String(error)); }
        return;
      }
      if (message.kind === 'image-edit') {
        if (!imageEditCurrent()) { refuse('This note cannot change images.'); return; }
        void import('../images/references').then(async ({parseImageReferences,imageReferencePatch}) => {
          const refs = await parseImageReferences(document.text,document.format,documentPath);
          const reference = refs.find(ref => ref.from === message.from && ref.key === message.key);
          if (!reference || !imageEditCurrent()) throw new Error('This image changed. Choose it again.');
          const apply = async (next: {path:string;alt:string;caption?:string} | null) => {
            if (!imageEditCurrent()) return false;
            const patch = imageReferencePatch(document.text,reference,documentPath,next,document.format);
            const candidate = applySourcePatches(document,document.revision,[patch]);
            // A static image can occur inside JSX. Refuse a rewrite that its exact context cannot hold.
            await projectForEditor(candidate.text,candidate.format,exposed.components);
            if (!imageEditCurrent()) return false;
            const applied = patchNow(patch, patch.from + patch.insert.length);
            if (applied) setEditNotice(null);
            return applied;
          };
          if (message.action === 'replace') {
            if (!onInsertImage) throw new Error('Image selection is unavailable.');
            onInsertImage({initialAlt:reference.alt,commit:async images => {
              if (images.length !== 1) throw new Error('Choose one replacement image.');
              return apply(images[0]);
            }});
          } else if (message.action === 'remove') await apply(null);
          else if (message.action === 'caption') {
            if (message.caption === undefined) throw new Error('Add the caption to apply.');
            await apply({path:reference.path,alt:reference.alt,caption:message.caption});
          }
          else {
            if (message.alt === undefined) throw new Error('Add an image description or mark it decorative.');
            await apply({path:reference.path,alt:message.alt});
          }
        }).catch(error => refuse(error instanceof Error ? error.message : String(error)));
        return;
      }
      if (message.kind === 'view-image') {
        if (!viewerActive.current || !onReadImage) return;
        const previous = imageReadInFlight.current;
        const preview = latestImages.current?.[message.key];
        if (previous && previous.key === message.key && previous.preview === preview && previous.identity === documentId && previous.path === documentPath && previous.text === document.text &&
          previous.revision === document.revision && previous.format === document.format && previous.port === port && previous.reader === onReadImage) return;
        const snapshot = document;
        const identity = documentId, path = documentPath;
        const reading = {key:message.key,preview,identity,path,text:snapshot.text,revision:snapshot.revision,format:snapshot.format,port,reader:onReadImage};
        imageReadInFlight.current = reading;
        const stillCurrent = () => {
          const target = imageTarget.current, currentDocument = latestDocument.current;
          return snapshotAlive.current && viewerActive.current && target.active && target.documentId === identity && target.documentPath === path &&
            currentDocument.revision === snapshot.revision && currentDocument.text === snapshot.text && currentDocument.format === snapshot.format && portRef.current === port &&
            imageReadInFlight.current === reading && latestImages.current?.[message.key] === preview && latest.current.onReadImage === onReadImage;
        };
        void import('../images/references').then(async ({parseImageReferences}) => {
          const refs = await parseImageReferences(snapshot.text,snapshot.format,path,
            exposed.components.code.flatMap(entry => entry.path === null ? [] : [{path:entry.path,esm:entry.esm}]));
          if (!stillCurrent() || !refs.some(reference => reference.key === message.key)) return;
          const image = await onReadImage(message.key);
          if (!stillCurrent()) return;
          port.postMessage({kind:'image-original',session,revision:snapshot.revision,key:message.key,image});
        }).catch(error => {
          if (stillCurrent()) port.postMessage({kind:'image-original',session,revision:snapshot.revision,key:message.key,error:error instanceof Error ? error.message : 'The original image is unavailable.'});
        }).finally(() => { if (imageReadInFlight.current === reading) imageReadInFlight.current = null; });
        return;
      }
      if (
        message.kind === "block-edit" ||
        message.kind === "insert-block" ||
        message.kind === "prose-enter"
      ) {
        try {
          const result =
            message.kind === "block-edit"
              ? editBlock(
                  document,
                  message.revision,
                  exposed.instrumentation.blocks,
                  message,
                )
              : message.kind === "prose-enter"
                ? splitRichLeaf(
                    document,
                    message.revision,
                    exposed.instrumentation.richLeaves,
                    message,
                  )
                : insertBlock(
                    document,
                    message.revision,
                    exposed.instrumentation.boundaries,
                    message,
                    availableResourcePaths ?? [],
                    exposed.components.catalog,
                  );
          if (result.patch.insert === result.patch.expected) { settle(message, 'noop'); return; }
          pendingFocus.current =
            message.kind === "block-edit" && message.action === "commit"
              ? null
              : {
                  revision: document.revision + 1,
                  // Appending a paragraph keeps the existing terminal-editor
                  // behavior: type after the inserted trailing blank lines.
                  // Mid-document insertions still target their interior gap.
                  offset: message.kind === "insert-block" && message.element === "Paragraph" && result.patch.from === document.text.length
                    ? result.patch.from + result.patch.insert.length
                    : result.focus,
                };
          onPatch(message.revision, [result.patch]);
        } catch (error) {
          refuse(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      if (message.kind === 'component-value-edit') {
        try {
          const patch = componentValuePatch(document.text, exposed.slots, message);
          setEditNotice(null);
          if (patch) commitLocalEdit(message.revision, [patch], message.draftId, { field: true });
          else settle(message, 'noop');
        } catch (error) {
          const notice = notApplied(error instanceof Error ? error.message : String(error));
          setEditNotice(notice);
          settle(message, 'rejected', notice);
        }
        return;
      }
      if (message.kind === "prose-edit") {
        try {
        // Ranges and `expected` come from evaluated document code: allow
        // only a leaf the parent exposed for this revision, byte-for-byte.
        // A formatting shortcut can split a single cell field into several
        // leaves. A correction already typed against the submitted field
        // may replace exactly what this revision just accepted from it.
        const ack = exposed.editAck;
        const patch = ack?.patches[0];
        const corrected = ack?.cellText !== undefined && patch && ack.patches.length === 1 &&
          patch.from === message.from && patch.from + patch.insertLength === message.to &&
          ack.cellText === message.expected && exposed.instrumentation.tables.some(
            table => message.from >= table.from && message.to <= table.to);
        if (!corrected && !checkProseEdit(exposed.instrumentation.leaves, message)) {
          throw new Error("Rejected prose edit outside the exposed source ranges.");
        }
        // The child only knows raw text; Markdown/MDX escaping happens here
        // through core's encoder before the patch is emitted.
        const leaf: TextLeaf | undefined = exposed.instrumentation.leaves.find(
          (entry) => entry.from === message.from && entry.to === message.to,
        ) ?? (corrected ? {
          from: message.from, to: message.to, expected: message.expected,
          tight: CLOSES_TIGHTLY.test(document.text.slice(0, message.from)),
        } : undefined);
        if (!leaf) throw new Error('The editable source region is no longer available.');
        // A text of the note's own Markdown in an island, such as a table's
        // cell, that is one line of the note stays one: a line break written
        // into it would end its line, and the table's row with it.
        const inTable = exposed.instrumentation.tables.some(table => leaf.from >= table.from && leaf.to <= table.to);
        if ((!leaf.literal || inTable) && !leaf.code && /[\r\n]/.test(message.value) && !/[\r\n]/.test(leaf.expected))
          throw new Error('Rejected a line break in text that is one line of the source.');
        const insert = encodeTextLeaf(leaf, message.value, document.format,
          message.shortcut ? (inTable ? 'table' : 'prose') : undefined);
        if (insert === leaf.expected) { settle(message, 'noop'); return; }
        const { from, to, expected } = message;
        // The lines a component's first text takes are the note's, not the text's.
        const around: [number, number] | undefined = leaf.around && message.value ? [leaf.around[0].length, leaf.around[1].length] : undefined;
        if (leaf.literal && /[\r\n]/.test(insert)) {
          // A component's text on several lines: only as the note still reads.
          // With an empty line in it, the component's tags need their own lines.
          const own = around?.some(Boolean) ? null : onOwnLines(document.text, exposed.slots, message, insert);
          const commitLines = async () => {
            let failure: unknown;
            for (const lines of [{ text: insert, around }, ...(own && own.text !== insert ? [own] : [])]) {
              const patch = { from, to, insert: lines.text, expected };
              try {
                await projectForEditor(applySourcePatches(document, message.revision, [patch]).text, document.format, exposed.components);
              } catch (error) {
                failure = error;
                continue;
              }
              if (portRef.current !== port || authority.current !== exposed || latestDocument.current.text !== document.text || latestDocument.current.revision !== document.revision)
                throw new Error('Rejected stale rendered edit; source has changed.');
              commitLocalEdit(message.revision, [patch], message.draftId, { field: true }, lines.around);
              setEditNotice(null);
              return;
            }
            throw failure;
          };
          void commitLines().catch((error: unknown) => {
            if (portRef.current === port) refuse(error instanceof Error ? error.message : String(error));
          });
          return;
        }
        // The caret stays in the text (sourceDrafts.ts). Code typed in one
        // stay in its block is one step to undo.
        commitLocalEdit(message.revision, [{ from, to, insert, expected }], message.draftId,
          message.stay === undefined ? { field: true } : { group: `code:${message.stay}`, unshown: true, field: true }, around, inTable && message.shortcut ? insert : undefined);
        setEditNotice(null);
        } catch (error) {
          const notice = notApplied(error instanceof Error ? error.message : String(error));
          setEditNotice(notice);
          settle(message, 'rejected', notice);
        }
        return;
      }
      try {
      if (!checkPropEdit(exposed.slots, message)) {
        throw new Error("Rejected prop edit outside the exposed literal ranges.");
      }
      if (message.literal === message.expected) { settle(message, 'noop'); return; }
      commitLocalEdit(message.revision, [
        {
          from: message.from,
          to: message.to,
          insert: message.literal,
          expected: message.expected,
        },
      ], message.draftId, { field: true });
      setEditNotice(null);
      } catch (error) {
        const notice = notApplied(error instanceof Error ? error.message : String(error));
        setEditNotice(notice);
        settle(message, 'rejected', notice);
      }
    };
    onPortMessage.current = onMessage;
    return () => {
      onPortMessage.current = null;
    };
  }, [session, nextEpoch, setPending, newerTextFails]);

  // While the person types in the source, the frame keeps its last good render.
  const safeComponentDisplay = exposed?.provisional && exposed.identity === documentId && exposed.path === documentPath &&
    exposed.text === document.text && exposed.revision === document.revision;
  const displayedError = useSettledError(
    compileError?.message ?? (hasExposed ? null : componentError) ?? null,
    typing,
    componentError != null || compileError?.text === document.text,
  );
  // Offline, Comment by a selection or heading shows off, and says why.
  const showCommentActions = active && phone !== "focus";
  const offlineAction = comments?.offline && !comments.canComment ? (selectionAction ?? headingAction) : null;
  // The marker column shows while the note has commented text ("draft" is a new comment's, unmarked).
  const railShown = Boolean(comments?.marks.some((mark) => mark.id !== "draft"));
  return (
    <div ref={rootRef} data-rendered-editor={document.format} data-embedded-insertion={externalFrame && active && insertingBlock || undefined} style={externalFrame ? {display:'contents'} : { position: "relative", display: "flex", flexDirection: "column", height: "100%" }}>
      {editNotice && externalFrame ? <Banner tone="warn" className="shrink-0 rounded-none">Edit not applied: {editNotice}</Banner> : null}
      {componentPending && externalFrame ? <LoadingLine label="Loading components" className="shrink-0" /> : null}
      {componentFailure && safeComponentDisplay && !externalFrame ? <Banner tone="danger" className="shrink-0 rounded-none">{componentFailure} Independent prose remains readable. Edit Source to review the component.</Banner> : null}
      {displayedError && errorBanner ? (
        <Banner tone="danger" id={errorId} className="shrink-0 rounded-none">
          {displayedError} Source is unchanged and remains editable.
        </Banner>
      ) : null}
      {frameDoc.stopped ? (
        <Banner tone="danger" className="shrink-0 rounded-none">
          The preview stopped: this note's code keeps leaving it. Source is unchanged and remains editable.
        </Banner>
      ) : !frameDoc.hosted && srcdocModule.error ? (
        <Banner tone="danger" className="shrink-0 rounded-none">
          The preview could not load: {srcdocModule.error}
        </Banner>
      ) : (frameDoc.hosted ? !frameDoc.ready : !srcdoc) ? (
        <LoadingLine label="Loading preview" className="shrink-0" />
      ) : null}
      {/* A note on screen stays while its components are made again (another
      version of it came, or a module it imports changed); its next render
      takes its place. */}
      <div style={{ display: externalFrame || (exposed !== null && (exposed.identity !== documentId || exposed.path !== documentPath) && !retainedSavedBuiltinPresentation) || displayedError ? "none" : "flex", flex: "1 1 auto", minHeight: 0, width: "100%" }}>
        {!externalFrame && !frameDoc.stopped && (frameDoc.hosted || srcdoc) ? <iframe
          key={frameDoc.key}
          ref={frameRef}
          data-insert-dialog={active && insertingBlock || undefined}
          title="Isolated document preview"
          sandbox={PREVIEW_SANDBOX}
          src={frameDoc.hosted ? (pageUrl ?? undefined) : undefined}
          srcDoc={frameDoc.hosted ? undefined : (srcdoc ?? undefined)}
          onLoad={onFrameLoad}
          aria-describedby={displayedError && errorBanner ? errorId : undefined}
          // The frame fills the space its container gives the editor; the
          // document scrolls inside it. The sandbox keeps its opaque origin,
          // so the frame cannot be styled from here.
          style={{
            minWidth: 0,
            flex: "1 1 auto",
            minHeight: minViewportHeight,
            border: 0,
            display: "block",
            // The sandbox domain's page shows once it says ready, never a browser's error page.
            visibility: frameDoc.hosted && !frameDoc.ready ? "hidden" : undefined,
            // Until the frame has its appearance, its page is see-through and
            // this, the editor's own panel colour, shows. The frame's page
            // starts with no colour scheme, and a frame whose scheme differs
            // from its element's is painted opaque by the browser, so the
            // element has none either.
            background: "var(--panel)",
            colorScheme: "normal",
          }}
        /> : null}
        {railShown && (
          // A column at the right of the note, beside the lines it marks (as the source's).
          <div className="rendered-comment-rail relative w-12 shrink-0 overflow-hidden">
            {commentMarkers.map((marker) => {
              const count = marker.ids.length;
              return (
                <CommentMarker
                  key={marker.ids[0]}
                  count={count}
                  label={`${count} ${count === 1 ? "thread" : "threads"} on this line`}
                  active={marker.active}
                  className="absolute left-1"
                  style={{ top: marker.top - 9 }}
                  onClick={() => {
                    // A line with more than one thread opens the next each time.
                    const current = marker.ids.findIndex((id) => comments?.marks.some((mark) => mark.id === id && mark.active));
                    comments?.onOpen(marker.ids[(current + 1) % count], true);
                  }}
                />
              );
            })}
          </div>
        )}
      </div>
      {editNotice && !externalFrame ? (
        // Over the bottom of the note (and above controls floating there), so
        // showing it and taking it away moves nothing. Clicks go through to
        // the note. Placed with inline styles, as the editor's own box is.
        <div style={{ position: "absolute", left: 0, right: 0, bottom: bottomInset, zIndex: 10, pointerEvents: "none" }}>
          <Banner tone="warn" className="rounded-none">Edit not applied: {editNotice}</Banner>
        </div>
      ) : null}
      {newerTextWaits && !editNotice ? (
        <div style={{ position: "absolute", left: 0, right: 0, bottom: bottomInset, zIndex: 10 }}>
          <Banner tone="warn" className="rounded-none" action={onShowSource && <BannerAction onClick={onShowSource}>Source</BannerAction>}>
            Newer text can't be shown yet. Fix it in Source.
          </Banner>
        </div>
      ) : null}
      {componentPending && !externalFrame ? (
        // Along the top of the note, over it, so it moves nothing either.
        <div style={{ position: "absolute", left: 0, right: 0, top: 0, zIndex: 10, pointerEvents: "none" }}>
          <LoadingLine label="Loading components" />
        </div>
      ) : null}
      {showCommentActions && offlineAction && (
        <CommentActionButton
          disabled
          // It says why there is no button: clicks go through it to the note, and its end stays in view.
          className="pointer-events-none absolute z-10 -translate-y-1/2 pointer-coarse:h-10 pointer-coarse:px-3.5 disabled:text-dim disabled:opacity-100"
          style={{ top: offlineAction.top, left: `min(${offlineAction.left}px, 100% - 230px)` }}
        >
          Comments need a connection
        </CommentActionButton>
      )}
      {showCommentActions && comments?.canComment && selectionAction && (
        <CommentActionButton
          attach={comments.attaching}
          compact={selectionAction.compact}
          // Beside the word there is no room for the key: the tooltip has it.
          {...(selectionAction.compact
            ? { shortcut: comments.shortcut }
            : { title: comments.shortcut?.label, "aria-keyshortcuts": comments.shortcut?.aria })}
          className="absolute z-10 -translate-y-1/2 pointer-coarse:h-10 pointer-coarse:px-3.5"
          style={{ top: selectionAction.top, left: selectionAction.left, width: selectionAction.width }}
          // Only the installed client needs to keep the frame selection for its second read.
          onMouseDown={workbenchPresentation.installed ? event => event.preventDefault() : undefined}
          onClick={() => {
            setSelectionAction(null);
            if (!workbenchPresentation.installed) {
              comments.onComment(selectionAction.request, selectionAction.source);
              return;
            }
            const current = authority.current;
            if (current) portRef.current?.postMessage({ kind: "comment-current-selection", session, revision: current.revision });
          }}
        />
      )}
      {showCommentActions && comments?.canComment && headingAction && !(selectionAction && Math.abs(selectionAction.top - headingAction.top) < 32) && (
        // Words selected in the heading have their own button in that place.
        <CommentActionButton
          attach={comments.attaching}
          compact={headingAction.compact}
          label="Comment on section"
          className="absolute z-10 -translate-y-1/2 pointer-coarse:h-10 pointer-coarse:px-3.5"
          style={{ top: headingAction.top, left: headingAction.left, width: headingAction.width }}
          onPointerEnter={() => {
            headingHold.current.hovered = true;
          }}
          onPointerLeave={() => {
            headingHold.current.hovered = false;
            window.clearTimeout(headingHold.current.timer);
            headingHold.current.timer = window.setTimeout(() => setHeadingAction(null), HEADING_HOLD);
          }}
          onClick={() => {
            headingHold.current.hovered = false;
            setHeadingAction(null);
            comments.onComment(headingAction.request, headingAction.source);
          }}
        />
      )}
      <Dialog
        open={(active || diagramPending) && viewer !== null}
        onOpenChange={(next) => {
          // Opening and closing the viewer posts no prose mutations and
          // never remounts the document editor above. Closing returns
          // focus to the originating View action inside the frame.
          if (!next && viewer && !diagramPending) closeViewer(viewer.path);
        }}
      >
          <DialogContent className="rv-dialog translate-x-0 translate-y-0" finalFocus={false} showCloseButton={false}>
            {viewer ? (
              <ResourceViewer mobile={workbenchPresentation.installed || Boolean(phone)} editing={editingDiagram} editDiagram={!displayReadOnly && editDiagram && viewer.path.endsWith(".d2") && checkEditResource(allowedResourcePaths ?? [], viewer.path)
                ? () => editDiagram(viewer.path) : undefined} key={viewer.path} path={viewer.path} svg={viewer.svg} onClose={() => closeViewer(viewer.path)} />
            ) : null}
          </DialogContent>
      </Dialog>
    </div>
  );
}

/** How long Comment on section stays once the pointer leaves its heading. */
const HEADING_HOLD = 1000;
/** The room Comment's words need beside the text: with less, its icon alone. */
const ACTION_ROOM = 124;

/**
 * Where a comment action goes in the editor's box: in the margin at the right
 * of the note's text, which ends at `edge` (frame pixels), level with the
 * selection's last line or the heading's first. There it covers no words, and
 * a pointer on its way to a line of text never meets it: in a margin narrower
 * than the icon's button, the button is as narrow as that. `top` is its middle.
 * Null when the line is out of the frame's view.
 */
function actionPlace(frame: HTMLIFrameElement, rect: FrameRect, edge: number | null, by: "selection" | "heading"): { top: number; left: number; width?: number; compact: boolean } | null {
  const width = frame.clientWidth;
  const height = frame.clientHeight;
  if (rect.bottom < 0 || rect.top > height) return null;
  const right = edge ?? rect.right;
  const middle = by === "selection" ? rect.bottom - 12 : (rect.top + rect.bottom) / 2;
  const compact = width - right < ACTION_ROOM;
  const icon = window.matchMedia("(pointer: coarse)").matches ? 40 : 32;
  const fitted = Math.max(16, Math.min(icon, width - right - 2));
  return {
    top: frame.offsetTop + Math.max(icon / 2 + 2, Math.min(middle, height - icon / 2 - 8)),
    left: frame.offsetLeft + (compact ? Math.min(right + 8, width - fitted - (fitted < icon ? 1 : 4)) : right + 8),
    ...(compact ? { width: fitted } : {}),
    compact,
  };
}
