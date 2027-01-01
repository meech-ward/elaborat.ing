import {embeddedFrameAt, expandDocumentAt} from './DocumentEmbed';
/**
 * Isolated preview bootstrap (child frame).
 *
 * This module is the ONLY place where compiled document JavaScript is
 * evaluated, via `run()` from `@mdx-js/mdx`. The build bundles it for the
 * frame's page on the sandbox domain and for the `srcdoc` frame
 * (`sandbox="allow-scripts allow-forms"`, no `allow-same-origin`, either way), so it has
 * no access to the parent document, storage, or file privileges, and the CSP
 * forbids all network.
 *
 * The child never sees document source. It receives compiled code plus slot
 * metadata (source ranges), renders in-place editable `SourceText` spans and
 * literal-prop controls for supported components, and reports edits back as
 * range patches the parent checks against its own instrumentation before
 * applying.
 */
import { run } from "@mdx-js/mdx";
import * as jsxRuntime from "react/jsx-runtime";
import { trustedReact } from './trustedReact';
import {
  StrictMode,
  createContext,
  memo,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type MouseEvent,
} from "react";
import { createRoot } from "react-dom/client";
import { createPortal, flushSync } from "react-dom";
import { captureSourceDrafts, finishSourceDraftRender, placeIn, queueComponentValueEdit, queueRangeEdit, sendOpenField, sendTouchedField, setSourceDraftContext, settleSourceDraft, sourceDraftsBusy, takeTurnsWith, takenText, type DraftRegion } from './sourceDrafts';
import { historyKey, holdKeyboard, leaveForHistory, returnFromHistory, samePlace } from './fieldHistory';
import { FluidEditor, sameWords, type LostWords } from "./fluidEditor";
import { linkClicks, linkFromKeyboard, opensAtOnce, showLinkActions } from "./linkActions";
import { headingFor, linkedId } from "../features/workspace/headingNames";
import { clickToWrite } from "./blankClick";
import { keepClicks } from "./keepClicks";
import { typeIn, typeInPlugin, type TypeIn } from "./typeIn";
import { componentPopup } from "./componentPopup";
import { TextSelection } from "prosemirror-state";
import { readingScroll } from "../lib/readingScroll";
import { mapThroughDoc } from "../features/document/writeIn";
import { Note, Warning, Important, Instruction, SideBySide, SideBySideBlock, ExampleCard, Tabs, Tab, type SideBySideProps } from '../features/rendered/documentBlocks';
import { InlineLiteral } from './InlineLiteral';
import { LiteralField } from './LiteralField';
import { islandKeys, type IslandKey } from './islandKeys';
import { isReadOnly, isShownOnly, setReadOnly, subscribeReadOnly, useReadOnly } from './readOnly';
import {SavedFocusLease} from './savedFocusHandoff';
import { captureReadingPosition, holdPlace, holdReadingPlace, restoreReadingPosition, mapReadingAnchor, readingAnchor } from './readingPosition';
import { CodeFence } from '../features/rendered/codeFence';
import { LAZY_CHART_COMPONENTS } from './lazyCharts';
import {withExportSignal} from './withExportSignal';
import { frameModules, loadModuleFiles, receiveFrameModule, setFrameModuleRequest } from './frameModules';
import { changeAskedAt, connectToParent, embeddedDocument, postCodeCopyToParent, postLinkToParent, postToParent } from './parentPort';
import { DocumentEmbed, receiveDocumentEmbed, setDocumentEmbedContext } from './DocumentEmbed';
import { MAX_DOCUMENT_EMBED_HEIGHT } from '../features/rendered/documentEmbeds';
import { CodeClipboard } from './codeClipboard';
import { setCodeCopyHandler } from '../features/rendered/codeCopy';
import { pictureSize } from '../features/rendered/resourceViewer.ts';
import { scopeSvgIds } from '../features/drawings/svgMask.ts';
import { rasterImageUses } from '../features/drawings/presentation.ts';
import type { ImagePreview } from '../features/images/transport';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Callout,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Columns,
  Counter,
  Separator,
} from "../features/rendered/components";
import { getAppearanceTokens } from "../features/appearance/tokens";
import { readingStyle } from "../features/appearance/reading";
import type { ComponentProps, ComponentPropsWithoutRef } from "react";
import {
  checkParentMessage,
  encodePropLiteral,
  type SnapshotEntry, MAX_NOTION_SNAPSHOT_TOTAL_BYTES,
  type CommentMarksMessage,
  type FrameRect,
  type RenderAckMessage,
  type RenderMessage,
  type SlotInfo,
} from "../features/rendered/protocol";
import {serializeNotionSnapshot, notionPresentationStyle, notionElementHidden} from './notionSnapshot';
import {
  SourceBlock,
  SourceLeaf,
  SourceCode,
  BlockPicker,
  RestoreAuthoringFocus,
  setAuthoringContext,
  arePathsLoading,
  getPaths,
  insertableComponents,
  noteFormat,
  setAuthoringPaths,
  setObjectHooks,
  settleDirectEdit,
} from "./authoring";

type PendingRender = {
  session: string;
  revision: number;
  code: string;
  slots: SlotInfo[];
  modules?: RenderMessage['modules'];
  authoring?: RenderMessage["authoring"];
  /** A whole render's (with its document), or an ack's (`render-ack`), which has none. */
  fluid?: RenderMessage["fluid"] | (RenderAckMessage["fluid"] & { scopeKey?: string });
  readOnly?: boolean;
  preparing?: boolean;
  focusHandoff?: RenderMessage['focusHandoff'];
  imageSizes?: RenderMessage["imageSizes"];
  /** The note's code, when it ran already (an offer's). */
  content?: NoteContent;
};

let activeSession: string | null = null;
let activeRevision = -1;
const savedFocusLease = new SavedFocusLease();
window.addEventListener('blur', () => savedFocusLease.cancel());
for (const kind of ['pointerdown','keydown'] as const)
  window.addEventListener(kind, event => {if (event.isTrusted) savedFocusLease.cancel();}, true);
for (const kind of ['wheel','touchstart'] as const)
  window.addEventListener(kind, event => {if (event.isTrusted) savedFocusLease.cancel();}, {capture:true,passive:true});
/**
 * The last whole render the page sent: what a `render-ack` leaves out (the
 * code, modules and component catalog) comes from it, and an ack must name
 * its session, epoch and runtimeKey.
 */
let lastRender: Pick<RenderMessage, "session" | "code" | "modules"> & {
  components?: NonNullable<RenderMessage["authoring"]>["components"];
  fluid: Pick<NonNullable<RenderMessage["fluid"]>, "epoch" | "runtimeKey" | "scopeKey">;
} | null = null;
const codeClipboard = new CodeClipboard(() => ({ session: activeSession, revision: activeRevision }), postCodeCopyToParent);
setCodeCopyHandler(text => codeClipboard.copy(text));
let slotTable: SlotInfo[] = [];
const slotListeners = new Set<() => void>();
/** Monotonic render generation: completions from a superseded generation are dropped. */
let renderSeq = 0;
let snapshotRender: {session: string; revision: number; epoch: number; sequence: number} | null = null;
let snapshotJob: {request:string; revision:number; epoch:number; controller:AbortController} | null = null;
// The frame's fonts are data URLs in its stylesheet (vite-plugins/preview-frame.ts).
// Asked for now, they are ready before the first render, so the note's first
// paint is already in them: a stand-in font would change the width of the
// text, and where its lines wrap, as they arrived. A font that cannot load
// holds the first render back for at most half a second.
let fontsLoaded = false;
const fontFamilies = [...document.styleSheets].flatMap((sheet) =>
  [...sheet.cssRules].flatMap((rule) => (rule instanceof CSSFontFaceRule ? [rule.style.getPropertyValue("font-family")] : [])),
);
// Styled once, the page's font set knows the stylesheet's fonts and can load them.
getComputedStyle(document.documentElement).getPropertyValue("font-family");
const fontsReady: Promise<void> = Promise.race([
  Promise.all(fontFamilies.map((family) => document.fonts.load(`1em ${family}`).catch(() => null))),
  new Promise((resolve) => setTimeout(resolve, 500)),
]).then(() => {
  fontsLoaded = true;
});
/**
 * Generated pixels for Drawing/Diagram embeds, keyed by workspace path.
 * Pixels only: the frame never receives file bytes, tokens, or filesystem
 * access. Replaced wholesale on every resources message.
 */
let resourceTable: Record<string, string> = {};
const resourceListeners = new Set<() => void>();
const readResources = () => resourceTable;
function subscribeResources(listener: () => void): () => void {
  resourceListeners.add(listener);
  return () => {
    resourceListeners.delete(listener);
  };
}

let imageTable:Record<string,ImagePreview> = Object.create(null);
let originalImages:Record<string,{image?:ImagePreview;error?:string}> = Object.create(null);
/** The revision of the latest pixels applied: older ones still on their way are dropped. */
let imagesRevision = -1;
/** Each image's size as its pixels last arrived: while they are missing, its box keeps that size. */
const imageSizes = new Map<string,{width:number;height:number}>();
const imageListeners = new Set<() => void>();
const readImages = () => imageTable;
const readOriginalImages = () => originalImages;
function subscribeImages(listener: () => void) {
  imageListeners.add(listener);
  return () => { imageListeners.delete(listener); };
}
/** Ignore every document-owned URL and event handler. Only parent-validated pixels display. */
function ProjectImage(props: {src?:string;alt?:string;__imageFrom?:number;'data-image-from'?:number|string;__imageCaption?:string;'data-image-caption'?:string}): ReactNode {
  const {src,alt = ''} = props;
  const images = useSyncExternalStore(subscribeImages,readImages);
  const originals = useSyncExternalStore(subscribeImages,readOriginalImages);
  const readOnly = useReadOnly();
  const pixels = typeof src === 'string' && Object.hasOwn(images,src) ? images[src] : undefined;
  const original = typeof src === 'string' && Object.hasOwn(originals,src) ? originals[src] : undefined;
  const size = typeof src === 'string' ? imageSizes.get(src) : undefined;
  const enlarged = original?.image ?? pixels;
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const description = useRef<HTMLDialogElement>(null);
  const captionDialog = useRef<HTMLDialogElement>(null);
  const caption = props.__imageCaption ?? props['data-image-caption'] ?? '';
  const [captionDraft,setCaptionDraft] = useState(caption);
  const [draft,setDraft] = useState(alt);
  const from = props.__imageFrom ?? (props['data-image-from'] === undefined ? undefined : Number(props['data-image-from']));
  const edit = (action:'describe'|'replace'|'remove'|'caption',nextAlt?:string,nextCaption?:string) => {
    if (isReadOnly() || !activeSession || from === undefined || !Number.isSafeInteger(from) || !src) return;
    postToParent({kind:'image-edit',session:activeSession,revision:activeRevision,key:src,from,action,...(nextAlt === undefined ? {} : {alt:nextAlt}),...(nextCaption === undefined ? {} : {caption:nextCaption})});
  };
  return <span className="project-image" contentEditable={false}>
    {pixels ? <button ref={trigger} type="button" className="project-image-open" aria-label={alt ? `View image: ${alt}` : 'View image'} onClick={() => {
      dialog.current?.showModal();
      if (activeSession && src) postToParent({kind:'view-image',session:activeSession,revision:activeRevision,key:src});
    }}>
      <img src={pixels.dataURL} alt={alt} width={size?.width ?? pixels.width} height={size?.height ?? pixels.height} loading="lazy" decoding="async" />
    </button> : <span className="project-image-missing" role="img" aria-label={alt || 'Image unavailable'}
      // Pixels that were here keep their place: the picture's size, and the
      // space above and below an image in the note's type (prose).
      style={size ? {display:'block',width:size.width,maxWidth:'100%',aspectRatio:`${size.width} / ${size.height}`,overflow:'hidden',padding:0,border:0,outline:'1px dashed currentColor',outlineOffset:-1,marginBlock:'2em'} : undefined}>{alt || 'Image unavailable'}</span>}
    {pixels ? <dialog ref={dialog} className="project-image-viewer" aria-label={alt || 'Image'} onClose={() => {
      trigger.current?.focus({preventScroll:true});
      originalImages = Object.create(null);
      for (const listener of imageListeners) listener();
    }}>
      <button type="button" onClick={() => dialog.current?.close()}>Close image</button>
      {original?.error ? <p role="status">{original.error}</p> : null}
      <img src={enlarged!.dataURL} alt={alt} width={enlarged!.width} height={enlarged!.height} />
    </dialog> : null}
    {!readOnly && from !== undefined ? <span className="project-image-actions">
      <button type="button" onClick={() => {setDraft(alt);description.current?.showModal();}}>Edit description</button>
      <button type="button" onClick={() => {setCaptionDraft(caption);captionDialog.current?.showModal();}}>Edit caption</button>
      <button type="button" onClick={() => edit('replace')}>Replace image</button>
      <button type="button" onClick={() => edit('remove')}>Remove image</button>
    </span> : null}
    <dialog ref={description} className="project-image-description" aria-label="Image description">
      <label>Image description<input value={draft} maxLength={2048} onChange={event => setDraft(event.target.value)} /></label>
      <label><input type="checkbox" checked={draft === ''} onChange={event => setDraft(event.target.checked ? '' : alt || 'Image')} />Decorative image</label>
      <button type="button" onClick={() => description.current?.close()}>Cancel</button>
      <button type="button" onClick={() => {edit('describe',draft);description.current?.close();}}>Apply description</button>
    </dialog>
    <dialog ref={captionDialog} className="project-image-description" aria-label="Image caption">
      <label>Caption (Markdown)<textarea value={captionDraft} maxLength={4096} rows={3} onChange={event => setCaptionDraft(event.target.value)} /></label>
      <p>Use bold, italics, links or code. Leave empty to remove the caption text.</p>
      <button type="button" onClick={() => captionDialog.current?.close()}>Cancel</button>
      <button type="button" onClick={() => {edit('caption',undefined,captionDraft);captionDialog.current?.close();}}>Apply caption</button>
    </dialog>
  </span>;
}

// Charts and code highlighting load the first time a note shows them
// (frameModules.ts): on the sandbox domain from files beside this page, and
// in a `srcdoc` frame (no files of its own) the parent sends their code.
if (location.protocol === "https:" || location.protocol === "http:") {
  loadModuleFiles();
} else {
  setFrameModuleRequest((name) => {
    if (activeSession == null) return false;
    postToParent({ kind: "load-module", session: activeSession, name });
    return true;
  });
}

// The app's shortcuts (save, commands, go to file, duplicate, focus, and the
// view switch) work while the keyboard is in the frame: the frame passes them
// up instead of letting the frame or the browser act on them. The comment key
// comments on the selection, or on the heading holding the caret; elsewhere it
// is passed up too (it shows or hides the comments). What the field with the
// keyboard holds goes first, so saving, or another view, has it. Save goes up
// twice: as a window post, which shows the app that a person pressed it, and
// on the port, where it comes after everything typed before it.
let savePresses = 0;
// A comment shortcut waiting for the current source belongs only to this
// interaction. A later press or a switch to the panel supersedes it.
const cancelComment = () => { pendingComment = null };
window.addEventListener("blur", cancelComment);
window.addEventListener("pointerdown", cancelComment, true);
window.addEventListener("keydown", cancelComment, true);
window.addEventListener(
  "keydown",
  (event) => {
    if (!activeSession || !(event.metaKey || event.ctrlKey) || event.shiftKey) return;
    if (event.altKey && event.code === "KeyM") {
      event.preventDefault();
      event.stopPropagation();
      const target = commentTarget();
      if (target && fluidEditor?.hasPendingEdits) {
        pendingComment = { ...target, text: document.getSelection()?.toString() };
      } else if (target) postToParent({ kind: "comment-shortcut", session: activeSession, revision: activeRevision, ...target });
      else {
        // The next interaction, even a caret move, cancels the panel's
        // request for focus. Do not throttle it together with this key.
        reportedActivity = -Infinity;
        postToParent({ kind: "shortcut", session: activeSession, key: "m", meta: event.metaKey, ctrl: event.ctrlKey, alt: true });
      }
      return;
    }
    const digit = /^Digit([123])$/.exec(event.code)?.[1];
    const key = event.altKey ? digit : ["s", "k", "p", "d", "."].find((candidate) => candidate === event.key.toLowerCase());
    if (!key) return;
    if (key === 's' && !event.isTrusted) return;
    event.preventDefault();
    event.stopPropagation();
    // For what follows, the caret is where a click or a key just put it, also when the editor has not heard of that yet.
    if (key === "k" || key === "p") fluidEditor?.adoptCaret();
    // In the note's text this key is for a link, where there can be one. Held down, it comes again in the link's dialog.
    if (key === "k" && event.target instanceof Element && (event.target.closest(".document-link-editor") ||
      (fluidEditor?.takesText && event.target === fluidEditor.view.dom && linkFromKeyboard(fluidEditor.view)))) return;
    sendOpenField();
    const message = { kind: "shortcut", session: activeSession, key, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, ...(key === "s" ? { press: ++savePresses } : {}) };
    postToParent(message);
    if (key === "s") postLinkToParent(message);
  },
  true,
);
// The app's menus, commands and dialogs take the keyboard, and the browser
// forgets which element here had it. As they close, the app can only give it to
// the frame: from there it goes back to where it was. A press in the note says
// itself where it goes.
let lost: HTMLElement | null = null;
let hadKeyboard: HTMLElement | null = null;
window.addEventListener("pointerdown", () => {
  hadKeyboard = null;
}, { capture: true, passive: true });
window.addEventListener("focusout", ({ target, relatedTarget }) => {
  if (relatedTarget || !(target instanceof HTMLElement)) return;
  // The window says next that it has no keyboard any more, when that is why.
  lost = target;
  setTimeout(() => {
    lost = null;
  });
}, true);
window.addEventListener("blur", () => {
  if (lost) hadKeyboard = lost;
});
// Firefox can focus the document without firing a window focus event when
// the parent returns focus to the frame from a menu button.
function resumeTyping(event: FocusEvent) {
  if (event.target !== window && event.target !== document) return;
  const from = hadKeyboard;
  hadKeyboard = null;
  if (!from?.isConnected || document.activeElement !== document.body || !document.hasFocus()) return;
  if (from === fluidEditor?.view.dom) fluidEditor.view.focus();
  else from.focus({ preventScroll: true });
}
window.addEventListener("focus", resumeTyping, true);
// Undo and redo are the note's wherever in it the keyboard is, but for a text
// field with typing of its own to take back: on a button or shown code, the
// browser's would take back typing somewhere else on the page.
window.addEventListener("keydown", (event) => {
  const step = historyKey(event), { target } = event;
  if (!step || !fluidEditor || isShownOnly() || !(target instanceof HTMLElement)) return;
  if (event.defaultPrevented) {
    // Asked for already. From the note's own text, no object gets the keyboard back.
    if (!target.closest("[data-fluid-object]")) leaveForHistory(null);
    return;
  }
  if (target.isContentEditable || target.matches("textarea,input:not([type=checkbox],[type=radio],[type=button])")) return;
  event.preventDefault();
  leaveForHistory(target);
  fluidEditor[step]();
});
// An Escape no control in the note used is passed up too: outside the frame
// it stops attaching a comment to text. The note's text (ProseMirror) marks
// every Escape as handled, so only a control's use counts, such as a field
// putting its value back. ProseMirror leaves these controls' keys to them.
window.addEventListener("keydown", (event) => {
  if (!activeSession || event.key !== "Escape") return;
  if (event.defaultPrevented && event.target instanceof Element && event.target.closest("button,input,select,textarea,[data-authoring-from]")) return;
  postToParent({ kind: "shortcut", session: activeSession, key: "Escape", meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
});
// The person's use of the note (a key, a press, the wheel) is passed up, at
// most twice a second: the page around the frame cannot see input in it,
// and in a chat's panel it does not open the agent's next file meanwhile.
let previousTop = 0;
function readingActivity(reading: "down" | "up" | "edit") {
  if (activeSession && document.documentElement.dataset.phone)
    postToParent({ kind: "activity", session: activeSession, reading });
}
window.addEventListener("scroll", () => {
  const top = Math.max(0, window.scrollY);
  if (top > 0 && Math.abs(top - previousTop) < 8) return;
  readingActivity(top > 64 && top > previousTop ? "down" : "up");
  previousTop = top;
}, { passive: true });
document.addEventListener("beforeinput", () => readingActivity("edit"), true);
document.addEventListener("focusin", event => {
  if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches("input,textarea")))
    readingActivity("edit");
});

const ACTIVITY_MS = 500;
let reportedActivity = -Infinity;
for (const type of ["keydown", "pointerdown", "wheel", "touchstart"]) {
  window.addEventListener(
    type,
    (event) => {
      if (event instanceof KeyboardEvent && event.code === "KeyM" && event.altKey && (event.metaKey || event.ctrlKey)) return;
      const now = performance.now();
      if (!activeSession || now - reportedActivity < ACTIVITY_MS) return;
      reportedActivity = now;
      postToParent({ kind: "activity", session: activeSession });
    },
    { capture: true, passive: true },
  );
}
// A press is always passed up: a panel open over the note closes on it, as it
// does on a press outside the frame. A finger's counts once it lifts, because
// one that scrolls the note is cancelled instead.
for (const type of ["pointerdown", "pointerup"] as const)
  window.addEventListener(type, (event) => {
    if (activeSession && (event.pointerType === "mouse") === (type === "pointerdown"))
      postToParent({ kind: "activity", session: activeSession, press: true });
  }, { capture: true, passive: true });

// Presentation events carry no document operation or navigation authority.
let chromeScrollFrame = 0;
let suppressedChromeScroll: number | null = null;
window.addEventListener("scroll", () => {
  if (chromeScrollFrame) return;
  chromeScrollFrame = requestAnimationFrame(() => {
    chromeScrollFrame = 0;
    if (suppressedChromeScroll !== null && Math.abs(window.scrollY - suppressedChromeScroll) < 2) {
      suppressedChromeScroll = null;
      return;
    }
    if (activeSession && document.documentElement.dataset.immersive !== "true")
      postToParent({ kind: "activity", session: activeSession, scroll: readingScroll(document.scrollingElement ?? document.documentElement) });
  });
}, { passive: true });
// Restoring focus after a menu closes or a resize is not an edit.
document.addEventListener("beforeinput", () => {
  if (activeSession) postToParent({ kind: "activity", session: activeSession, editing: true });
}, true);

// The page never zooms on phones and tablets (docs/architecture.md): a pinch
// over the frame must not zoom the app's page either. iOS Safari ignores the
// viewport's maximum-scale for pinches, so its gesture events are cancelled.
for (const type of ["gesturestart", "gesturechange"]) {
  document.addEventListener(type, (event) => event.preventDefault(), { passive: false });
}

/** A component's editable properties, or none while the document is read-only. */
function slotByIndex(index: number): SlotInfo | undefined {
  if (isShownOnly()) return undefined;
  return slotTable.find((slot) => slot.index === index);
}

/** A render's slots, keeping each slot that did not change, so a component showing it has nothing new to show. */
function setSlotTable(slots: SlotInfo[]): void {
  const kept = new Map(slotTable.map((slot) => [JSON.stringify(slot), slot]));
  slotTable = slots.map((slot) => kept.get(JSON.stringify(slot)) ?? slot);
}

function subscribeSlots(listener: () => void): () => void {
  slotListeners.add(listener);
  const stop = subscribeReadOnly(listener);
  return () => {
    slotListeners.delete(listener);
    stop();
  };
}

/**
 * slotByIndex() for rendering. A component's island is not rendered again on
 * a keystroke elsewhere in the note, so it follows the slot table (whose
 * source offsets move with typing before it) by subscription.
 */
function useSlot(index: unknown): SlotInfo | undefined {
  return useSyncExternalStore(subscribeSlots, () => (typeof index === "number" ? slotByIndex(index) : undefined));
}

/** A number or a text of a component, in the row of controls beside it. */
function PropControl({ label, value, region, onCommit }: {
  label: string;
  value: string | number;
  region?: DraftRegion;
  onCommit: (next: string | number) => void;
}): ReactNode {
  const number = typeof value === "number";
  return (
    <label
      className="authoring-prop-control"
      style={{ display: "inline-flex", gap: "0.25rem", alignItems: "center" }}
    >
      {label}
      <LiteralField label={label} value={String(value)} region={region} number={number} onCommit={(text) => onCommit(number ? Number(text) : text)} />
    </label>
  );
}

function commitProp(
  slotIndex: number,
  propName: string,
  next: string | number | boolean,
): void {
  const slot = slotByIndex(slotIndex);
  const prop = slot?.props.find((entry) => entry.name === propName);
  if (!slot || !prop || activeSession == null) return;
  let literal: string;
  try {
    literal = encodePropLiteral(prop.syntax, prop.kind, next);
  } catch {
    return;
  }
  queueRangeEdit({
    kind: "prop-edit",
    session: activeSession,
    revision: activeRevision,
    slot: slotIndex,
    prop: propName,
    literal,
    from: prop.from,
    to: prop.to,
    expected: prop.expected,
  }, String(next));
}

/** Compiler-inserted wrapper; lexical local/imported React bindings stay intact. */
function CustomControls(props: {__slot?: number; inline?: boolean; children?: ReactNode}): ReactNode {
  const slot = useSlot(props.__slot);
  return <span className="custom-component not-prose" data-inline={props.inline ? 'true' : undefined}>
    {props.children}
    {slot?.supported && slot.props.length ? <fieldset className="custom-component-controls not-prose">
      <legend>{slot.element} properties</legend>
      {slot.props.map(prop => {
        const label = `${slot.element} ${prop.name}`;
        const commit = (value: string | number | boolean) => commitProp(slot.index,prop.name,value);
        return <span key={prop.name+':'+prop.expected} className="custom-component-control">
          {prop.kind === 'boolean' ? <label className="custom-component-check"><input aria-label={label} type="checkbox" checked={prop.value === true} onChange={e => commit(e.target.checked)} />{prop.name}</label>
            : prop.choices ? <label>{prop.name}<select aria-label={label} value={String(prop.value ?? '')} onChange={e => commit(e.target.value)}>{prop.choices.map(choice => <option key={choice}>{choice}</option>)}</select></label>
            : <PropControl label={label} value={prop.kind === 'number' ? Number(prop.value) : String(prop.value ?? '')} region={prop} onCommit={commit} />}
        </span>;
      })}
    </fieldset> : slot ? <small className="authoring-actions">{slot.reason ?? 'Edit this component in Source.'}</small> : null}
  </span>;
}

function CounterWithControls(props: {
  __slot?: number;
  initial?: number;
  step?: number;
}): ReactNode {
  const slot = useSlot(props.__slot);
  const readOnly = useReadOnly();
  const editable = slot?.supported === true;
  const initialProp = slot?.props.find((entry) => entry.name === "initial");
  const stepProp = slot?.props.find((entry) => entry.name === "step");
  return (
    <span
      className="not-prose"
      style={{ display: "inline-flex", gap: "0.5rem", alignItems: "center" }}
    >
      <Counter initial={props.initial} step={props.step} />
      {typeof props.__slot === "number" && !editable && !readOnly ? (
        <small className="authoring-actions" title={slot?.reason ?? "Computed output"}>
          Computed output: edit in source.
        </small>
      ) : null}
      {editable &&
      initialProp?.kind === "number" &&
      typeof props.__slot === "number" ? (
        <PropControl
          label="initial"
          value={typeof props.initial === "number" ? props.initial : 0}
          region={initialProp}
          onCommit={(next) =>
            commitProp(props.__slot as number, "initial", next)
          }
        />
      ) : null}
      {editable &&
      stepProp?.kind === "number" &&
      typeof props.__slot === "number" ? (
        <PropControl
          label="step"
          value={typeof props.step === "number" ? props.step : 1}
          region={stepProp}
          onCommit={(next) => commitProp(props.__slot as number, "step", next)}
        />
      ) : null}
    </span>
  );
}

const CALLOUT_TONES = ["info", "warn", "error"];

function CalloutWithControls(props: {
  __slot?: number;
  tone?: string;
  title?: string;
  children?: ReactNode;
}): ReactNode {
  const slot = useSlot(props.__slot);
  const readOnly = useReadOnly();
  const editable = slot?.supported === true;
  const titleProp = slot?.props.find((entry) => entry.name === "title");
  const toneProp = slot?.props.find((entry) => entry.name === "tone");
  const slotIndex = typeof props.__slot === "number" ? props.__slot : null;
  // The control shows the file's own tone, even one the callout draws as
  // info (such as "note"); choosing another rewrites it.
  const tone = typeof props.tone === "string" && props.tone ? props.tone : "info";
  const tones = CALLOUT_TONES.includes(tone) ? CALLOUT_TONES : [tone, ...CALLOUT_TONES];
  const titleControl = editable && titleProp?.kind === "string" && slotIndex !== null;
  const toneControl = editable && toneProp?.kind === "string" && slotIndex !== null;
  const commit = (name: string, next: string | number) => {
    if (slotIndex !== null) commitProp(slotIndex, name, next);
  };
  // reading.css keeps the controls out of the note until the callout is
  // pointed at or has focus, as a drawing's name and Edit.
  return (
    <span className="not-prose callout-block" style={{ display: "block" }}>
      <Callout tone={props.tone as "info" | "warn" | "error" | undefined} title={props.title}>
        {props.children}
      </Callout>
      {slotIndex !== null && !editable && !readOnly ? (
        <small className="authoring-actions" title={slot?.reason ?? "Computed output"}>
          Computed output: edit in source.
        </small>
      ) : null}
      {titleControl || toneControl ? (
        <span className="callout-controls">
          {titleControl ? (
            <PropControl
              label="title"
              value={typeof props.title === "string" ? props.title : ""}
              region={titleProp}
              onCommit={(next) => commit("title", next)}
            />
          ) : null}
          {toneControl ? (
            <label>
              tone
              <select
                aria-label="tone"
                value={tone}
                onChange={(event) => commit("tone", event.target.value)}
              >
                {tones.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/**
 * A referenced drawing or structured diagram inside the rendered document.
 * Renders only the pixels the parent delivered for this path, plus an edit
 * action that posts back the path. The parent re-validates the path against
 * the source-parsed references before opening anything, so a forged request
 * from evaluated document code cannot reach other files.
 */
let lastViewAction: { path: string; button: HTMLButtonElement } | null = null;
function focusViewAction(path: string): void {
  const button = lastViewAction?.path === path && lastViewAction.button.isConnected
    ? lastViewAction.button
    : document.querySelector(`[data-view-resource="${CSS.escape(path)}"]`);
  lastViewAction = null;
  if (button instanceof HTMLElement) button.focus({ preventScroll: true });
}

function ResourceEmbed(props: {
  kind: "drawing" | "diagram";
  src?: string;
}): ReactNode {
  const resources = useSyncExternalStore(subscribeResources, readResources);
  const readOnly = useReadOnly();
  const src = typeof props.src === "string" ? props.src : "";
  const svg = src ? resources[src] : undefined;
  const edit = () => {
    if (isReadOnly() || !src || activeSession == null) return;
    postToParent({
      kind: "edit-resource",
      session: activeSession,
      revision: activeRevision,
      path: src,
    });
  };
  // Reading-only inspection: the SVG region is an accessible action that
  // sends only the path. The parent re-validates session, revision, the
  // source-parsed allowlist and its own pixels before opening anything.
  const view = (event: MouseEvent<HTMLButtonElement>) => {
    if (!src || !svg || activeSession == null) return;
    lastViewAction = { path: src, button: event.currentTarget };
    postToParent({
      kind: "view-resource",
      session: activeSession,
      revision: activeRevision,
      path: src,
    });
  };
  const label = props.kind === "drawing" ? "drawing" : "diagram";
  // reading.css sizes the picture from its own size (a readable size, at
  // most 480px high) and fades out what it cuts off; View shows all of it.
  const size = svg ? pictureSize(svg) : null;
  const sizing = size
    ? ({ "--picture-width": `${size.width}px`, "--picture-ratio": size.width / size.height } as CSSProperties)
    : undefined;
  const pixels = useRef<HTMLSpanElement>(null);
  // One object per picture: React writes the markup again whenever this
  // object is a new one, which would undo the ids and marks set below.
  const markup = useMemo(() => ({ __html: svg ?? "" }), [svg]);
  const [clipped, setClipped] = useState(false);
  // A note can show the same picture twice: each copy's ids are its own.
  const scope = useId().replace(/[^\w-]/g, "");
  useLayoutEffect(() => {
    if (!pixels.current) return;
    scopeSvgIds(pixels.current, scope);
    // reading.css turns these back under the dark filter, so a drawing's
    // images keep their colours as the scheme switches.
    for (const use of rasterImageUses(pixels.current)) use.setAttribute("data-raster-image", "");
  }, [svg, scope]);
  useLayoutEffect(() => {
    const box = pixels.current;
    if (!box) return;
    // A ResizeObserver reports each box once when it starts watching it.
    const observer = new ResizeObserver(() => setClipped(box.scrollHeight > box.clientHeight + 1));
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [svg]);
  // reading.css draws the box, and shows the caption over its top on hover and focus.
  return (
    <figure
      className="not-prose"
      data-resource={props.kind}
      data-src={src}
      data-pixels={svg ? "true" : "false"}
    >
      {svg ? (
        <button
          type="button"
          data-view-resource={src}
          aria-label={`View ${label} ${src}`}
          onClick={view}
          style={{
            display: "block",
            width: "100%",
            minHeight: 0,
            padding: 0,
            border: 0,
            background: "none",
            cursor: "pointer",
            textAlign: "inherit",
            color: "inherit",
          }}
        >
          <span
            ref={pixels}
            data-resource-pixels={src}
            data-clipped={clipped || undefined}
            dangerouslySetInnerHTML={markup}
            style={{ display: "block", pointerEvents: "none", ...sizing }}
          />
        </button>
      ) : (
        <p>
          <small>
            Preview unavailable{src ? ` for ${src}` : ""}: open the file to
            render it.
          </small>
        </p>
      )}
      <figcaption>
        <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          {props.kind === "drawing" ? "Drawing" : "Diagram"}:{" "}
          {src || "(missing src)"}
        </span>
        {src && !readOnly ? (
          <button type="button" onClick={edit}>
            Edit {label}
          </button>
        ) : null}
      </figcaption>
    </figure>
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Preview frame has no root element.");
const root = createRoot(rootElement);
const editorMount = document.createElement("div");
rootElement.before(editorMount);
const islandListeners = new Set<() => void>();
const subscribeIslands = (listener: () => void) => {
  islandListeners.add(listener);
  return () => {
    islandListeners.delete(listener);
  };
};
let fluidEditor: FluidEditor | null = null;
clickToWrite(document, () => fluidEditor, { samePlace });
keepClicks(document);
/** Resolve nested prose and component DOM to its top-level editor block, as the note has it. */
function blockPositionAt(event: globalThis.MouseEvent | ClipboardEvent | DragEvent): number | null {
  const position = shownBlockAt(event);
  return position === null || position < 0 ? position : fluidEditor!.blockInNote(position);
}
function shownBlockAt(event: globalThis.MouseEvent | ClipboardEvent | DragEvent): number | null {
  const view = fluidEditor?.view;
  if (!view || fluidEditor?.hasPendingEdits || !(event.target instanceof Element)) return null;
  if (!('clientY' in event) || event.button !== 2 && event.target === view.dom) {
    const selection = window.getSelection();
    if (selection?.anchorNode && view.dom.contains(selection.anchorNode)) {
      const position = view.state.doc.resolve(view.posAtDOM(selection.anchorNode, selection.anchorOffset));
      return position.depth ? position.before(1) : position.pos;
    }
  }
  let block: Element | null = event.target;
  if (!view.dom.contains(block) || block === view.dom) {
    // Right-clicks in the reading margins use the block alongside the pointer.
    block = null;
    for (const child of view.dom.children) {
      if (child.getBoundingClientRect().top > ('clientY' in event ? event.clientY : 0)) break;
      block = child;
    }
    if (!block) return -1;
  } else {
    while (block.parentElement !== view.dom) block = block.parentElement!;
  }
  const position = view.state.doc.resolve(view.posAtDOM(block, 0));
  return position.depth ? position.before(1) : position.pos;
}
/** For Insert block's Paragraph: an empty line after the block at `position` of the note, or above the note for -1. */
/**
 * Follows the top-level block at `position` while others change the note
 * around it, for a menu or a dialog that puts something after it: where it is
 * now, or the block at its place when it went. Null when the note has none.
 */
function followBlock(position: number): () => number | null {
  if (position < 0 || !fluidEditor) return () => position;
  let anchor = readingAnchor(fluidEditor.view.state.doc, fluidEditor.onScreen(position));
  return () => {
    const { doc } = fluidEditor!.view.state;
    if (doc !== anchor.doc) anchor = readingAnchor(doc, mapReadingAnchor(anchor, doc));
    const at = doc.resolve(anchor.position);
    const block = at.depth ? at.before(1) : at.nodeAfter ? at.pos : at.nodeBefore ? at.pos - at.nodeBefore.nodeSize : null;
    return block === null ? null : fluidEditor!.blockInNote(block);
  };
}
function openLineAfter(position: number): boolean {
  if (!fluidEditor) return false;
  fluidEditor.closeLine();
  const { doc } = fluidEditor.view.state;
  const node = position < 0 ? null : doc.nodeAt(position);
  return position < 0 ? fluidEditor.openLine(0) : node !== null && fluidEditor.openLine(position + node.nodeSize);
}

function insertionPosition(native = false): number | null {
  const position = shownInsertionPosition(native);
  return position === null || position < 0 ? position : fluidEditor!.blockInNote(position);
}
function shownInsertionPosition(native = false): number | null {
  // The desktop end-of-document button retains its existing insertion point.
  if (!native && !matchMedia("(pointer: coarse)").matches) return null;
  const view = fluidEditor?.view;
  if (!view || fluidEditor?.hasPendingEdits) return null;
  const selection = window.getSelection();
  if (view.hasFocus() && selection?.anchorNode && view.dom.contains(selection.anchorNode)) {
    const position = view.state.doc.resolve(view.posAtDOM(selection.anchorNode, selection.anchorOffset));
    return position.depth ? position.before(1) : position.pos;
  }
  let block: Element | null = null;
  for (const child of view.dom.children) {
    if (child.getBoundingClientRect().top > innerHeight / 2) break;
    block = child;
  }
  if (!block) return -1;
  const position = view.state.doc.resolve(view.posAtDOM(block, 0));
  return position.depth ? position.before(1) : position.pos;
}
/** The fluid render epoch the editor shows; -1 before its first render. */
let shownEpoch = -1;
/** What a newer saved version added, writing in (typeIn.ts). */
let typing: TypeIn | null = null;
let runtimeKey: string | null = null;
/** The commented text to mark, as the parent last sent it for a revision. */
let commentMarks: CommentMarksMessage | null = null;
type Content = Awaited<ReturnType<typeof run>>["default"];
type WorkspaceModules = Record<string, Awaited<ReturnType<typeof run>>>;
/** The note's code as run, and the workspace modules it runs with. */
type NoteContent = { content: Content; workspace: { key: string; modules: WorkspaceModules } };
let fluidContent: Content | null = null;
/** The note's code outside its islands, for the content on screen (fluidProjection.ts). */
let bodyScope = "";
/** Counts the bodies started again because their own text called hooks (bodyReact). */
let bodyGeneration = 0;
let renderingBody = false;
let bodyCalledHooks = false;
/** The workspace modules as last run, by their code: a note's imported components keep their identity while those files stay the same. */
let workspaceRun: { key: string; modules: WorkspaceModules } | null = null;
let originalIslandOffsets = new Map<string, number>();
let currentIslandOffsets = new Map<string, number>();
/** The note's objects on screen, in its order, and React's key for each (islandKeys.ts). */
let shownIslands: IslandKey[] = [];
let islandKeyOf: ReadonlyMap<unknown, string> = new Map();
const IslandOffset = createContext(0);

/**
 * React's hooks as the note's code gets them. A hook the note calls in its
 * own text (not in a component) runs in DocumentBody, and new code could call
 * other hooks there than the code before it: a body that called one starts
 * again with each new code, as every body did before it was kept.
 */
const bodyReact: typeof trustedReact = Object.freeze(Object.fromEntries(
  Object.entries(trustedReact).map(([name, value]) => [
    name,
    name.startsWith("use")
      ? (...args: unknown[]) => {
          if (renderingBody) bodyCalledHooks = true;
          return (value as (...args: unknown[]) => unknown)(...args);
        }
      : value,
  ]),
)) as typeof trustedReact;

/** React's key for an object of the note is the frame's to choose: it knows what the person is typing in. */
const withIslandKeys = (jsx: typeof jsxRuntime.jsx): typeof jsxRuntime.jsx => (type, props, key) =>
  jsx(type, props, type === FluidIsland ? islandKeyOf.get((props as { id?: unknown }).id) ?? key : key);

/** Runs a note's compiled code in the frame, with what the frame gives it. */
const runCode = (code: string, workspaceModules: WorkspaceModules) =>
  run(code, { ...jsxRuntime, jsx: withIslandKeys(jsxRuntime.jsx), jsxs: withIslandKeys(jsxRuntime.jsxs), workspaceModules, trustedReact: bodyReact, projectImage: ProjectImage } as Parameters<typeof run>[1]);

/** Run a note's code and what it imports. Null once nobody wants it (`wanted`). */
async function runNote({ code, modules = [] }: Pick<RenderMessage, "code" | "modules">, wanted: () => boolean): Promise<NoteContent | null> {
  const key = JSON.stringify(modules.map(({ path, code }) => [path, code]));
  let workspace = workspaceRun?.key === key ? workspaceRun : null;
  if (!workspace) {
    workspace = { key, modules: Object.create(null) as WorkspaceModules };
    for (const module of modules) {
      workspace.modules[module.path] = await runCode(module.code, workspace.modules);
      if (!wanted()) return null;
    }
  }
  const result = await runCode(code, workspace.modules);
  return wanted() ? { content: result.default, workspace } : null;
}

/** The note's body, noting whether its own text called a hook. */
function renderBody(content: Content): ReactNode {
  renderingBody = true;
  bodyCalledHooks = false;
  try {
    return content({ components: fluidComponents });
  } finally {
    renderingBody = false;
  }
}

/**
 * The note: one component for the frame's life, which calls the latest
 * compiled content. New code only gives it a new function to call, and React
 * keeps each island it has by the island's key (islandKeys.ts), so the
 * islands an edit did not change keep their state, their charts and their
 * embedded documents. It renders again only for new code: an island's
 * offsets reach it through IslandOffset, and what it reads for each revision
 * (slots, read-only) by subscription.
 */
const DocumentBody = memo(function DocumentBody({ content }: { content: Content }) {
  return renderBody(content);
});

function FluidIsland({ id, children }: { id: string; children: ReactNode }) {
  const container = useSyncExternalStore(
    subscribeIslands,
    () => fluidEditor?.islands.get(id) ?? null,
  );
  const currentOffset = useSyncExternalStore(subscribeIslands, () => currentIslandOffsets.get(id) ?? 0);
  const delta = currentOffset - (originalIslandOffsets.get(id) ?? 0);
  return container
    ? createPortal(
        <IslandOffset value={delta}>{children}</IslandOffset>,
        container,
      )
    : null;
}
function FluidSourceLeaf(props: Parameters<typeof SourceLeaf>[0]) {
  const delta = useContext(IslandOffset);
  return (
    <SourceLeaf {...props} from={props.from + delta} to={props.to + delta} />
  );
}
function FluidSourceCode(props: Parameters<typeof SourceCode>[0]) {
  const delta = useContext(IslandOffset);
  return <SourceCode {...props} from={props.from + delta} to={props.to + delta} />;
}
function ProjectDocument({__documentFrom, ...props}: {src?:string;title?:string;defaultCollapsed?:boolean;__documentFrom?:number}) {
  const delta = useContext(IslandOffset);
  return <DocumentEmbed {...props} from={typeof __documentFrom === 'number' ? __documentFrom + delta : undefined} />;
}

function commitComponentValue(slot: number, prop: 'title' | 'ratio', value: string) {
  if (!activeSession) return;
  queueComponentValueEdit({ kind: 'component-value-edit', session: activeSession, revision: activeRevision, slot, prop, value }, prop === 'title' ? slotByIndex(slot)?.titleInsertion : undefined);
}

type TitledComponent = typeof Note;
function TitledWithControls({ Component, name, __slot, ...props }: ComponentProps<typeof Note> & {
  Component: TitledComponent; name: string; __slot?: number;
}) {
  const slot = useSlot(__slot);
  const value = typeof props.title === 'string' ? props.title
    : props.title === undefined && name !== 'ExampleCard' ? name : undefined;
  const titleProp = slot?.props.find((prop) => prop.name === 'title');
  const title = slot?.supported && slot.element === name && value !== undefined
    ? <InlineLiteral value={value} label={`${name} title`}
      sourceRegion={titleProp ? { from: titleProp.from, to: titleProp.to, expected: titleProp.expected } : slot.titleInsertion}
      onCommit={(next) => titleProp ? commitProp(slot.index, 'title', next) : commitComponentValue(slot.index, 'title', next)} />
    : props.title;
  return <Component {...props} title={title} />;
}
function SideBySideWithControls({ __slot, ...props }: SideBySideProps & { __slot?: number }) {
  const slot = useSlot(__slot);
  const editable = slot?.supported && slot.element === 'SideBySide';
  return <SideBySide {...props} readOnly={props.readOnly || !editable}
    onRatioCommit={editable ? (ratio) => commitComponentValue(slot.index, 'ratio', ratio) : undefined} />;
}
function InstructionWithControls({ __slot, ...props }: SideBySideProps & { __slot?: number }) {
  const slot = useSlot(__slot);
  const editable = slot?.supported && slot.element === 'Instruction';
  return <Instruction {...props} readOnly={props.readOnly || !editable}
    onRatioCommit={editable ? (ratio) => commitComponentValue(slot.index, 'ratio', ratio) : undefined} />;
}
function ReadingTable(props: ComponentPropsWithoutRef<"table">) {
  return (
    <div
      className="reading-table"
      tabIndex={0}
      role="region"
      aria-label="Document table"
    >
      <table {...props} />
    </div>
  );
}

/**
 * App-owned MDX components are a finite, bundled allowlist. Their classes are
 * scanned by the preview Tailwind build; workspace MDX is deliberately not.
 * Static children have separate parser-owned text mappings. Only the wrappers
 * with matching parent validators expose saved literal controls.
 */
const appOwnedComponents = {
  ...LAZY_CHART_COMPONENTS,
  pre: CodeFence,
  Document: ProjectDocument,
  Note: (props: ComponentProps<typeof Note> & { __slot?: number }) => <TitledWithControls {...props} Component={Note} name="Note" />,
  Warning: (props: ComponentProps<typeof Warning> & { __slot?: number }) => <TitledWithControls {...props} Component={Warning} name="Warning" />,
  Important: (props: ComponentProps<typeof Important> & { __slot?: number }) => <TitledWithControls {...props} Component={Important} name="Important" />,
  Instruction: Object.assign(InstructionWithControls, { Action: Instruction.Action, Implementation: Instruction.Implementation }),
  SideBySide: Object.assign(SideBySideWithControls, { Block: SideBySide.Block }),
  SideBySideBlock,
  ExampleCard: (props: ComponentProps<typeof ExampleCard> & { __slot?: number }) => <TitledWithControls {...props} Component={ExampleCard} name="ExampleCard" />,
  Tabs,
  Tab,
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Columns,
  Separator,
};

async function renderDocument(pending: PendingRender): Promise<void> {
  const seq = ++renderSeq;
  answeredAt = performance.now();
  snapshotRender = null;
  // Publish the newest metadata synchronously so edits made while the new
  // code still compiles attribute to the latest revision; the slow
  // completion below is dropped unless it is still the newest generation.
  // Pictures stay through the note's revisions, so an image keeps its
  // pixels until the parent sends the next revision's: only another session
  // starts without them.
  if (activeSession !== pending.session) {
    pendingComment = null;
    imageTable = Object.create(null);
    originalImages = Object.create(null);
    imagesRevision = -1;
    imageSizes.clear();
    for (const listener of imageListeners) listener();
  }
  // Pictures whose pixels follow this render take their box at once.
  for (const { key, width, height } of pending.imageSizes ?? [])
    if (!imageSizes.has(key)) imageSizes.set(key, { width, height });
  activeSession = pending.session;
  activeRevision = pending.revision;
  setDocumentEmbedContext(pending.session, pending.revision);
  setSlotTable(pending.slots);
  savedFocusLease.prepare(pending.session,pending.focusHandoff,pending.readOnly === true && document.hasFocus() && fluidEditor?.view.hasFocus() === true);
  setReadOnly(pending.readOnly === true, pending.preparing === true);
  const takes = !pending.readOnly ? "edits" : pending.preparing ? "later" : "none";
  const props = pending.slots.flatMap((slot) => [
    ...slot.props.map(({ from, to, expected, value }) => ({ from, to, expected, baseline: String(value ?? "") })),
    ...(slot.titleInsertion ? [slot.titleInsertion] : []),
  ]);
  try {
    if (pending.fluid) {
      if (!fluidEditor) {
        const editor = (fluidEditor = new FluidEditor(
          editorMount,
          () => {
            for (const listener of islandListeners) listener();
          },
          message => postToParent((message as {kind?: unknown}).kind === 'rendered'
            ? {...message, epoch:shownEpoch} : message),
          {
            format: noteFormat,
            codeFences: true,
            busy: sourceDraftsBusy,
            sendField: sendOpenField,
            plugins: [
              typeInPlugin,
              linkClicks(),
              componentPopup({
                components: insertableComponents,
                paths: getPaths,
                loading: arePathsLoading,
                insert: (pos, element, path) => fluidEditor?.insertComponent(pos, element, path),
                keepsChoice: () => takingOffer,
              }),
            ],
          },
        ));
        setObjectHooks({
          typed: () => editor.takeTypedCode(),
          history: (direction, field, steps) => {
            const taken = direction === "undo" ? steps.leave() : null;
            leaveForHistory(field);
            editor[direction](taken === null ? undefined : () => takenText(field, taken));
          },
          leave: (element, where) => editor.leaveObject(element, where),
        });
        takeTurnsWith(editor);
      }
      if (!fluidContent || runtimeKey !== pending.fluid.runtimeKey) {
        const ran = pending.content ?? await runNote(pending, () => seq === renderSeq);
        if (!ran) return;
        workspaceRun = ran.workspace;
        if (bodyCalledHooks) bodyGeneration++;
        fluidContent = ran.content;
        runtimeKey = pending.fluid.runtimeKey;
        bodyScope = pending.fluid.scopeKey ?? pending.fluid.runtimeKey;
        originalIslandOffsets = new Map(
          pending.fluid.islands.map(({ id, from }) => [id, from]),
        );
      }
      if (!fontsLoaded) {
        await fontsReady;
        if (seq !== renderSeq) return;
      }
      const projection = pending.fluid;
      // An ack (no document) moves on the document on screen, in its epoch.
      const whole = "doc" in projection ? projection : null;
      const editor = fluidEditor;
      const Content = fluidContent;
      const shown = editor.view.state;
      // External updates keep the text being read at its current viewport
      // position. A caret left elsewhere in the note does not own scrolling.
      const reading =
        whole && !whole.over && shownEpoch !== -1 && (whole.reset || whole.epoch !== shownEpoch) && !whole.selection
          ? captureReadingPosition(editor.view)
          : null;
      const field = whole?.over ? editor.fieldPlace(document.activeElement) : null;
      const releasePlace = whole?.over && !whole.selection ? holdPlace(editor.view) : null;
      // What a newer saved version added, the first time this frame shows
      // it, writes in (typeIn.ts), from where the one before is still
      // writing, if it is. It comes into view if the reader is following
      // the note's end, or the writing.
      const writtenIn = whole?.writeIn !== undefined && shownEpoch !== -1 && projection.epoch !== shownEpoch ? whole.writeIn : undefined;
      const writing = writtenIn === undefined ? null : (typing?.position ?? null);
      const follow = writtenIn !== undefined && ((writing !== null && followed !== null) || followingEnd(editor));
      // The document on screen stays (the answer to the frame's own edit, in
      // its epoch), and with it the comment marks the editor maps through
      // that edit: the marks for the revision before are this one's too. The
      // parent sends marks again only when they change.
      const marksKept = !(whole && (whole.reset || whole.epoch !== shownEpoch)) && commentMarks !== null && commentMarks.revision === editor.shownRevision;
      shownEpoch = projection.epoch;
      const giveKeyboardBack = holdKeyboard();
      flushSync(() => {
      captureSourceDrafts();
      const ack = pending.authoring?.editAck;
      const own = setSourceDraftContext(pending.session, pending.revision, takes, ack && whole?.over && whole.selection ? { ...ack, undone: true } : ack, pending.slots);
      const ids = projection.islands.map(({ id }) => id);
      // Text typed in one of the note's objects: the others, and its own field, stay as they are.
      const typedIn = own === "text" && ids.length === shownIslands.length;
      const renamed = typedIn ? new Map(shownIslands.map(({ id }, index) => [id, ids[index]])) : undefined;
      shownIslands = islandKeys(shownIslands, ids, typedIn);
      islandKeyOf = new Map(shownIslands.map(({ id, key }) => [id, key]));
      currentIslandOffsets = new Map(
        projection.islands.map(({ id, from }) => [id, from]),
      );
      for (const listener of islandListeners) listener();
      for (const listener of slotListeners) listener();
      setAuthoringContext(pending.session, pending.revision, pending.authoring);
      editor.receive({ session: pending.session, revision: pending.revision, fluid: projection, own: own !== null, renamed, preparing: pending.preparing || pending.focusHandoff?.capture });
      if (marksKept) commentMarks = { ...commentMarks!, revision: pending.revision };
      else applyCommentMarks();
      root.render(
        <StrictMode>
          <DocumentBody key={`${bodyScope}:${bodyGeneration}`} content={Content} />
          <BlockPicker blockPositionAt={blockPositionAt} follow={followBlock} insertionPosition={insertionPosition} openLine={openLineAfter} />
        </StrictMode>,
      );
      });
      if (!pending.readOnly) {
        const restoreFocus = savedFocusLease.take(pending.session,pending.focusHandoff);
        if (restoreFocus && document.hasFocus() && (document.activeElement === document.body || document.activeElement === document.documentElement))
          editor.view.focus();
      } else if (!pending.focusHandoff?.capture) savedFocusLease.cancel();
      finishSourceDraftRender(props, ({ value, baseline, start }) => field !== null && editor.typeOn({ ...field, text: baseline, start }, value));
      const lost = editor.takeLost();
      if (lost && !focusFieldOf(lost)) editor.typeOn(lost);
      // Someone else's change is no answer to undo; what undo did in a live note comes with a selection.
      const returned = (whole?.selection || editor.answersHistory) && returnFromHistory(!editor.view.state.doc.eq(shown.doc), whole?.over !== undefined);
      // What undo, a paste or a new component did is seen: the page scrolls to the caret it left.
      if (whole?.selection && !returned) editor.showCaret();
      giveKeyboardBack();
      restoreReadingPosition(editor.view, reading);
      releasePlace?.();
      // Writing in stops with the document it was writing into.
      if (editor.view.state.doc !== shown.doc) {
        typing?.finish();
        typing = null;
      }
      if (writtenIn !== undefined) {
        const { doc } = editor.view.state;
        const at = editor.onScreen(writtenIn);
        const start = writing === null ? at : Math.min(at, mapThroughDoc(shown.doc, doc)(writing));
        const $start = doc.resolve(start);
        followed = follow ? { top: document.scrollingElement?.scrollTop ?? 0, target: -Infinity } : null;
        if (follow) revealWrittenIn(editor, $start.parent.isTextblock ? $start.before() : start);
        typing = typeIn(editor.view, start, keepWritingInView);
      }
      showPlace();
      // One reported for the revision before went nowhere if this one was made already.
      reportSelection();
      finishPendingComment();
      if (hoveredHeading) reportHeading(hoveredHeading.isConnected ? hoveredHeading : null);
      snapshotRender = {session: pending.session, revision: pending.revision, epoch: projection.epoch, sequence: seq};
      return;
    }
    // The JSX runtime stays in evaluation scope; document components arrive
    // via the `components` prop (function-body output reads them from
    // props.components, not from scope).
    const workspaceModules: Record<string, Awaited<ReturnType<typeof run>>> = Object.create(null);
    for (const module of pending.modules ?? []) {
      workspaceModules[module.path] = await run(module.code, {...jsxRuntime, workspaceModules, trustedReact, projectImage:ProjectImage} as Parameters<typeof run>[1]);
      if (seq !== renderSeq) return;
    }
    const { default: Content } = await run(pending.code, { ...jsxRuntime, workspaceModules, trustedReact, projectImage:ProjectImage } as Parameters<typeof run>[1]);
    if (seq !== renderSeq) return;
    flushSync(() => {
    captureSourceDrafts();
    setSourceDraftContext(pending.session, pending.revision, takes, pending.authoring?.editAck, pending.slots);
    setAuthoringContext(pending.session, pending.revision, pending.authoring);
    root.render(
      <StrictMode>
        <div
          className="reading-document preview-prose prose max-w-none"
          key={`${pending.session}:${pending.revision}`}
        >
          <Content
            components={{
              img: ProjectImage,
              ProjectImage,
              table: ReadingTable,
              SourceText: SourceLeaf,
              SourceCode,
              SourceBlock,
              CustomControls,
              ...appOwnedComponents,
              Counter: CounterWithControls,
              Callout: CalloutWithControls,
              Drawing: (props: { src?: string }) => (
                <ResourceEmbed kind="drawing" src={props.src} />
              ),
              Diagram: (props: { src?: string }) => (
                <ResourceEmbed kind="diagram" src={props.src} />
              ),
            }}
          />
          <RestoreAuthoringFocus />
        </div>
        <BlockPicker />
      </StrictMode>,
    );
    });
    finishSourceDraftRender(props);
    postToParent({
      kind: "rendered",
      session: pending.session,
      revision: pending.revision,
    });
  } catch (error) {
    if (seq !== renderSeq) return;
    postToParent({
      kind: "render-error",
      session: pending.session,
      revision: pending.revision,
      epoch: pending.fluid?.epoch,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Newer text offered for the document on screen (`fluid.over`): the newest
 * one, until the frame takes it. `content`: its code, once that ran, or null
 * when the document on screen runs the same.
 */
let offer: { render: RenderMessage & { fluid: NonNullable<RenderMessage["fluid"]> }; ready: boolean; content: NoteContent | null } | null = null;
/** Since when newer text waits: the first offer after the last one taken. */
let offeredSince: number | null = null;
let offerTimer: number | undefined;
/** The offer is being shown. */
let takingOffer = false;
/** The epoch the last one taken was offered for. */
let offeredFor = -1;
/** How often a frame that has something of its own under way looks again: what ends it does not always say so. */
const OFFER_POLL_MS = 60;
/** The longest a text typed in a field someone else changed goes to the note first, and a change the app was asked for is waited for. */
const OFFER_WAITS_MS = 2000;
/** The last answer to a change the app was asked for: a render, or that it changed nothing. */
let answeredAt = -Infinity;

/** A text is being composed anywhere in the frame, and until the keys that end it are dealt with. */
let composedUntil = -Infinity;
const COMPOSED_MS = 60;
window.addEventListener("compositionstart", () => { composedUntil = Infinity; }, true);
window.addEventListener("compositionend", () => { composedUntil = performance.now() + COMPOSED_MS; }, true);
// One the browser gives up without a word: its field went, or the window.
for (const kind of ["blur", "focusout"] as const)
  window.addEventListener(kind, () => { if (composedUntil === Infinity) composedUntil = performance.now() + COMPOSED_MS; }, true);
/** A press or a drag anywhere in the frame: what is under it stays until it ends. */
let pressing = false;
window.addEventListener("pointerdown", (event) => { pressing = event.button === 0; }, true);
// After the click that follows the release.
for (const kind of ["pointerup", "pointercancel", "blur"] as const)
  window.addEventListener(kind, (event) => { if (kind !== "blur" || event.target === window) window.setTimeout(() => { pressing = false; }); }, true);

function receiveOffer(render: NonNullable<typeof offer>["render"]): void {
  const same = fluidContent !== null && runtimeKey === render.fluid.runtimeKey;
  const next: NonNullable<typeof offer> = { render, ready: same, content: null };
  offer = next;
  offeredSince ??= performance.now();
  if (same) return takeOffer();
  runNote(render, () => offer === next).then((content) => {
    if (!content) return;
    next.content = content;
    next.ready = true;
    takeOffer();
  }, (error: unknown) => {
    if (offer !== next) return;
    offer = null;
    postToParent({ kind: "render-error", session: render.session, revision: activeRevision, epoch: render.fluid.epoch, message: error instanceof Error ? error.message : String(error) });
  });
}

/** The words the caret was in are a field's now, in a component someone put around them, or a table: the caret goes on in it. */
function focusFieldOf({ text, start }: LostWords): boolean {
  const [field, ...more] = [...document.querySelectorAll<HTMLElement>("[data-authoring-from][contenteditable]")].filter((element) => sameWords(element.dataset.authoringValue ?? "", text));
  if (!field || more.length) return false;
  field.focus();
  document.getSelection()?.collapse(...placeIn(field, start));
  return true;
}

/** Whether something is under way in the frame that a new document would break off, besides what the editor knows of (`takesOffer`). */
function busyWithNote(now: number): boolean {
  return now < composedUntil || pressing || sourceDraftsBusy() || snapshotJob !== null ||
    (changeAskedAt() > answeredAt && now - changeAskedAt() < OFFER_WAITS_MS) ||
    document.querySelector("dialog[open], [popover][role=menu]:popover-open") !== null;
}

/**
 * Take the offer if nothing is under way here, all at once: no key can come
 * between looking and showing it. Else look again soon.
 */
function takeOffer(): void {
  window.clearTimeout(offerTimer);
  const editor = fluidEditor;
  if (!offer?.ready || !editor) return;
  const { render, content } = offer;
  const over = render.fluid.over!;
  const takes = editor.takesOffer(render.fluid);
  if (render.session !== activeSession || takes === "never") {
    // The page has the edit that made it out of date, and offers again.
    offer = null;
    return;
  }
  const now = performance.now();
  const ack = render.authoring?.editAck;
  if (takes === "later" || busyWithNote(now) || (ack && now - (offeredSince ?? now) < OFFER_WAITS_MS && sendTouchedField(ack.patches))) {
    offerTimer = window.setTimeout(takeOffer, OFFER_POLL_MS);
    return;
  }
  offer = offeredSince = null;
  const writing = document.hasFocus() && now - typedAt < TYPING_MS;
  const { selection, writeIn, ...fluid } = render.fluid;
  takingOffer = true;
  offeredFor = over.epoch;
  try {
    showRender({ ...render, fluid: {
      ...fluid,
      // Someone else's words write in while the person does not.
      ...(writing || writeIn === undefined ? {} : { writeIn }),
      // Only the view undo was asked for in goes to what it did.
      ...(selection && editor.takesUndoSelection ? { selection } : {}),
    } }, content ?? undefined);
  } finally {
    takingOffer = false;
  }
}

/** Only trusted parent requests select blocks. This never crosses an iframe or reads files. */
async function exportSnapshot(message: Extract<import('../features/rendered/protocol').ParentMessage, {kind:'export-snapshot'}>): Promise<void> {
  const response = (result: {entries: SnapshotEntry[]} | {error:string}) =>
    postToParent({kind:'export-snapshot-result', session:message.session, revision:message.revision,
      epoch:message.epoch, request:message.request, ...result},
      "entries" in result ? result.entries.flatMap(entry => entry.raster ? [entry.raster.png.buffer] : []) : []);
  if (snapshotJob) {response({error:'Another component export is already running.'}); return;}
  const controller = new AbortController();
  snapshotJob = {request:message.request, revision:message.revision, epoch:message.epoch, controller};
  const timeout = setTimeout(() => controller.abort(new Error('The component export timed out.')), 10_000);
  const deadline = performance.now() + 10_000;
  let observer: MutationObserver | undefined;
  try {
    const stillCurrent = () => !controller.signal.aborted && activeSession === message.session && activeRevision === message.revision;
    let roots: HTMLElement[] = [];
    while (true) {
      if (!stillCurrent() || shownEpoch > message.epoch) throw new Error('The document changed while preparing the export.');
      if (fluidEditor?.hasPendingEdits) throw new Error('Finish the current edit before exporting.');
      if (snapshotRender?.session === message.session && snapshotRender.revision === message.revision && snapshotRender.epoch === message.epoch) {
        roots = message.ids.map(id => {
          const root = currentIslandOffsets.has(id) ? fluidEditor?.islands.get(id) : undefined;
          if (!root?.isConnected) throw new Error('A requested component is no longer rendered.');
          return root;
        });
        break;
      }
      if (performance.now() >= deadline) throw new Error('The component preview did not finish rendering in time.');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const generation = snapshotRender;
    let changedAt = performance.now();
    observer = new MutationObserver(() => {changedAt = performance.now();});
    for (const root of roots) observer.observe(root, {subtree:true, childList:true, attributes:true, characterData:true});
    // Let effects, lazy charts, inline fonts and validated raster images
    // settle. A perpetual component is bounded by the same deadline.
    while (true) {
      if (!stillCurrent() || snapshotRender !== generation || fluidEditor?.hasPendingEdits)
        throw new Error('The document changed while preparing the export.');
      const pendingCharts = roots.flatMap(root => [...root.querySelectorAll('[data-chart-pending]')]);
      if (pendingCharts.some(chart => chart.getAttribute('aria-busy') !== 'true')) throw new Error('A chart could not render for export.');
      const images = roots.flatMap(root => [...root.querySelectorAll('img')]);
      // Hidden export frames are outside lazy-image visibility thresholds.
      // Their parent-validated data pixels can be serialized without changing
      // the live loading mode or waiting for a visibility-triggered decode.
      const lazyPixels = (image: HTMLImageElement) => image.loading === 'lazy' && /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(image.getAttribute('src') ?? '');
      if (images.some(image => image.complete && !image.naturalWidth && !lazyPixels(image))) throw new Error('An image could not render for export.');
      if (!pendingCharts.length && images.every(image => image.complete || lazyPixels(image)) && document.fonts.status !== 'loading' && performance.now() - changedAt >= 150) break;
      if (performance.now() >= deadline) throw new Error('The component preview did not finish rendering in time.');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    let total = 0;
    const check = () => {
      controller.signal.throwIfAborted();
      if (!stillCurrent() || snapshotRender !== generation || fluidEditor?.hasPendingEdits)
        throw new Error('The document changed while preparing the export.');
    };
    const visual = new Set(message.visualIds);
    const entries: SnapshotEntry[] = [];
    for (const [index, root] of roots.entries()) {
      check();
      const entry: SnapshotEntry = {id:message.ids[index], html:''};
      if (visual.has(entry.id)) {
        try {
          const {captureComponent} = await withExportSignal(frameModules.capture.load(), controller.signal);
          check();
          const raster = await captureComponent(root, check, controller.signal);
          if (raster && total + raster.png.byteLength <= MAX_NOTION_SNAPSHOT_TOTAL_BYTES) {
            total += raster.png.byteLength;
            entries.push({...entry, raster});
            continue;
          }
          if (raster) entry.captureIssue = 'The combined component images exceeded the export size limit.';
        } catch (error) {
          check();
          entry.captureIssue = error instanceof Error && error.name === 'ComponentCaptureError' ? error.message : 'The visual preview could not be captured.';
        }
      }
      const html = serializeNotionSnapshot(root, {style:notionPresentationStyle, hidden:notionElementHidden});
      total += new TextEncoder().encode(html).byteLength;
      if (total > MAX_NOTION_SNAPSHOT_TOTAL_BYTES) throw new Error('The component export exceeds the snapshot size limit.');
      entries.push({...entry, html});
    }
    if (!stillCurrent() || snapshotRender !== generation) throw new Error('The document changed while preparing the export.');
    response({entries});
  } catch (error) {
    response({error:(error instanceof Error ? error.message : 'The component could not be exported.').slice(0, 1000)});
  } finally {clearTimeout(timeout); observer?.disconnect(); snapshotJob = null;}
}

// Everything from the app arrives on the port it gave this document
// (parentPort.ts): nothing else (sibling frames, opener, extensions) has it.
function onParentMessage(event: MessageEvent): void {
  const checked = checkParentMessage({
    data: event.data,
    source: event.currentTarget,
    activeSession,
  });
  if (!checked.ok) return;
  const message = checked.message;
  if (message.kind === 'component-reveal') {
    if (message.session !== activeSession || message.revision !== activeRevision || message.epoch !== shownEpoch) return;
    const root = currentIslandOffsets.has(message.island) && fluidEditor?.islands.get(message.island);
    // Embedded notes first render in a short placeholder. Their parent
    // applies the measured content height asynchronously; scrolling before
    // that reply moves a different viewport and can leave the target offscreen.
    const requiredHeight = Math.min(MAX_DOCUMENT_EMBED_HEIGHT, Math.ceil(document.body.getBoundingClientRect().height));
    if (embeddedDocument && window.innerHeight + 1 < requiredHeight) {
      postToParent({kind:'component-reveal-result', session:message.session, revision:message.revision,
        epoch:message.epoch, request:message.request, visible:false, pendingLayout:true, top:0});
      return;
    }
    let child: string | undefined;
    let visible = false;
    let top = 0;
    if (root && root.isConnected && root.getClientRects().length && getComputedStyle(root).visibility === 'visible') {
      if (message.inside !== undefined) {
        const frame = embeddedFrameAt(root, message.from);
        if (frame) {
          top = Math.max(0, Math.round(frame.getBoundingClientRect().top + window.scrollY + message.inside));
          window.scrollTo({top: Math.max(0, top - Math.min(100, window.innerHeight / 4)), behavior:'instant'});
        }
      } else {
        root.scrollIntoView({block:'center', inline:'nearest'});
        top = Math.max(0, Math.round(root.getBoundingClientRect().top + window.scrollY));
      }
      if (message.expand) {
        child = expandDocumentAt(root, message.from);
        if (child && message.focus) embeddedFrameAt(root, message.from)?.focus({preventScroll:true});
      }
      visible = !message.expand || !!child;
      if (message.focus && !message.expand) {
        root.tabIndex = -1;
        root.focus({preventScroll:true});
      }
    } else if (root && root.isConnected) {
      let container = root.parentElement;
      while (container && (!container.getClientRects().length || getComputedStyle(container).visibility !== 'visible')) {
        container = container.parentElement;
      }
      container?.scrollIntoView({block:'center', inline:'nearest'});
    }
    postToParent({kind:'component-reveal-result', session:message.session, revision:message.revision, epoch:message.epoch,
      request:message.request, visible, child, top});
    return;
  }
  if (message.kind === 'export-snapshot-cancel') {
    if (snapshotJob?.request === message.request && snapshotJob.revision === message.revision && snapshotJob.epoch === message.epoch)
      snapshotJob.controller.abort(new Error('The export was canceled.'));
    return;
  }
  if (message.kind === 'export-snapshot') {
    void exportSnapshot(message);
    return;
  }
  if (message.kind === 'document-embed-bootstrap' || message.kind === 'document-embed-state') {
    receiveDocumentEmbed(message);
    return;
  }
  if (message.kind === 'code-copy-result') {
    codeClipboard.receive(message);
    return;
  }
  if (message.kind === 'source-draft-settled') {
    const settled = settleSourceDraft(message.draftId, message.outcome, message.reason);
    // A component's text sends its edits through the drafts: it hears the
    // answer as a text that sends its own does, and can send again.
    if (settled?.kind === 'prose-edit')
      settleDirectEdit({ kind: 'edit-settled', session: message.session, revision: settled.revision, target: { from: settled.from, to: settled.to }, outcome: message.outcome });
    return;
  }
  if (message.kind === "module") {
    receiveFrameModule(message);
    return;
  }
  if (message.kind === "editing-history") {
    if (message.direction === "undo") fluidEditor?.undo();
    else fluidEditor?.redo();
    return;
  }
  if (message.kind === "insert-menu") {
    // An in-flight edit has no source boundary yet. Never substitute the
    // last block in the note for the user's current line.
    if (fluidEditor?.hasPendingEdits) {
      postToParent({ kind: "edit-rejected", session: message.session, revision: fluidEditor.shownRevision,
        message: "Still applying your last edit. Try inserting the block again." });
      return;
    }
    window.dispatchEvent(new CustomEvent("elaborating:insert-block:v1", { detail: message.request }));
    return;
  }
  if (message.kind === "reading-preferences") {
    document.documentElement.dataset.installed = String(Boolean(message.installed));
    document.documentElement.dataset.nativeControls = String(Boolean(message.nativeControls));
    const previousTop = Number.parseFloat(getComputedStyle(document.body).paddingTop);
    const previousScroll = window.scrollY;
    // What is being read stays where it is while the note's size changes
    // around it. Browsers do this only for some changes, and Safari for fewer.
    const restore = fluidEditor && holdReadingPlace(fluidEditor.view);
    document.documentElement.style.setProperty('--reading-bottom-inset', `${message.bottomInset ?? 0}px`);
    document.documentElement.style.setProperty('--reading-top-inset', `${message.topInset ?? 0}px`);
    document.documentElement.dataset.immersive = String(Boolean(message.immersive));
    // Preserve the browser's preferred root size when scaling the preview.
    document.documentElement.style.fontSize = `${100 * (message.textScale ?? 1)}%`;
    const nextTop = Number.parseFloat(getComputedStyle(document.body).paddingTop);
    if (nextTop !== previousTop) scheduleCaretCheck();
    if (previousScroll > previousTop) {
      window.scrollTo({ top: previousScroll + nextTop - previousTop, behavior: "instant" });
      suppressedChromeScroll = window.scrollY;
    }
    for (const [property, value] of Object.entries(
      readingStyle(message.preferences),
    ))
      document.documentElement.style.setProperty(property, value);
    if (message.phone) document.documentElement.dataset.phone = message.phone;
    else delete document.documentElement.dataset.phone;
    const { wideMedia, wideTables, wideCode = false, fullHeightDrawings = false } = message.preferences;
    for (const [name, on] of Object.entries({ wideMedia, wideTables, wideCode, fullHeightDrawings }))
      document.documentElement.dataset[name] = String(on);
    restore?.();
    // The commented and the selected text moved with it.
    scheduleMovedReport();
    return;
  }
  if (message.kind === "authoring-paths") {
    setAuthoringPaths(message.paths, message.loading);
    // An open list of files shows them (componentPopup.ts).
    fluidEditor?.view.updateState(fluidEditor.view.state);
    return;
  }
  if (message.kind === "resource-focus") {
    // The parent dialog closed: return focus to the exact originating View
    // action. The path was already validated by checkParentMessage above.
    focusViewAction(message.path);
    return;
  }
  if (message.kind === "appearance") {
    const tokens = getAppearanceTokens({
      theme: message.theme,
      scheme: message.scheme,
    });
    for (const [key, value] of Object.entries(tokens))
      document.documentElement.style.setProperty(
        `--${key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase())}`,
        String(value),
      );
    document.documentElement.style.colorScheme = message.scheme;
    document.documentElement.dataset.scheme = message.scheme;
    return;
  }
  if (message.kind === "comments") {
    commentMarks = message;
    applyCommentMarks();
    if (!message.canComment) resetCommentReports();
    // Text may have been selected before comments were on.
    else reportSelection();
    return;
  }
  if (message.kind === "comment-reveal") {
    // Ranges are for the revision on screen; one for another is dropped.
    if (fluidEditor?.shownRevision === message.revision) fluidEditor.revealCommentRange(message.from, message.to, message.focus);
    return;
  }
  if (message.kind === "comment-current-selection") {
    // The floating action can be clicked before the debounced geometry
    // report arrives. Read the actual selection at the moment of the action.
    const selected = canComment() && fluidEditor?.shownRevision === message.revision ? selectedText() : null;
    if (selected) postToParent({ kind: "comment-shortcut", session: activeSession, revision: activeRevision, ...selected.range });
    return;
  }
  if (message.kind === "outside-changes") {
    if (fluidEditor?.shownRevision === message.revision) fluidEditor.markOutside(message.ranges);
    return;
  }
  if (message.kind === "place-request") {
    answerPlace();
    return;
  }
  if (message.kind === "finish-edits") {
    // An open text sends itself when it loses the keyboard. The note's prose
    // sends as it is typed, and keeps the caret.
    const open = document.activeElement;
    let closed = false;
    if (open instanceof HTMLElement && open !== fluidEditor?.view.dom) {
      closed = document.hasFocus() && (open.isContentEditable || open instanceof HTMLInputElement || open instanceof HTMLTextAreaElement);
      open.blur();
      // WebKit leaves the caret in the prose around it, where the next letters typed would land.
      if (closed) {
        window.getSelection()?.removeAllRanges();
        fluidEditor?.view.dom.blur();
      }
    }
    if (activeSession) postToParent({ kind: "edits-finished", session: activeSession, ...(closed ? { closed } : {}) });
    return;
  }
  if (message.kind === "place-show") {
    placeToShow = message;
    showPlace();
    return;
  }
  if (message.kind === "pressed") {
    fluidEditor?.caretAt(message.x, message.y);
    return;
  }
  if (message.kind === "resources") {
    // Notify only the embed subscribers. Re-evaluating the document creates
    // a new Content component and unmounts focused prose/literal controls,
    // silently discarding edits that have not committed on blur yet.
    resourceTable = Object.fromEntries(
      message.resources.map((entry) => [entry.path, entry.svg]),
    );
    for (const listener of resourceListeners) listener();
    return;
  }
  if (message.kind === 'images') {
    // Pixels for this session (checkParentMessage). Keys name image files,
    // so pixels fit every revision that shows those files: only pixels older
    // than the ones applied last are dropped.
    if (message.revision < imagesRevision) return;
    imagesRevision = message.revision;
    const previous = imageTable;
    imageTable = Object.assign(message.reset ? Object.create(null) : {...imageTable},
      Object.fromEntries(message.images.map(({key,...pixels}) => [key,pixels])));
    // An open viewer belongs to the inline pixels from which it was opened.
    if (Object.keys(originalImages).some(key => previous[key]?.dataURL !== imageTable[key]?.dataURL)) originalImages = Object.create(null);
    for (const {key, width, height} of message.images) if (!imageSizes.has(key)) imageSizes.set(key, {width, height});
    for (const listener of imageListeners) listener();
    return;
  }
  if (message.kind === 'image-dimensions') {
    if (message.revision !== activeRevision) return;
    const allowed = new Set(message.keys ?? message.sizes.map(size => size.key));
    for (const key of imageSizes.keys()) if (!allowed.has(key)) imageSizes.delete(key);
    for (const {key,width,height} of message.sizes) imageSizes.set(key,{width,height});
    // Dimensions are presentation data. A new snapshot updates only image
    // subscribers and never evaluates or remounts document/component code.
    imageTable = {...imageTable};
    for (const listener of imageListeners) listener();
    return;
  }
  if (message.kind === 'image-original') {
    if (message.revision !== activeRevision) return;
    originalImages = {[message.key]:{image:message.image,error:message.error}};
    for (const listener of imageListeners) listener();
    return;
  }
  if (message.kind === "edit-settled") {
    answeredAt = performance.now();
    settleDirectEdit(message);
    return;
  }
  // What was sent for the document an offer took the place of, such as the
  // answer to an edit the offer answered (`over.answers`).
  if ((message.kind === "render" || message.kind === "render-ack") && message.fluid && message.session === activeSession &&
    message.fluid.epoch === offeredFor && offeredFor !== shownEpoch) return;
  if (message.kind === "render-ack") {
    // An ack moves on the render this frame has: from the same session, in
    // the epoch on screen, with the same code. Anything else (the frame was
    // never sent that render) is answered with the whole render, on request.
    const base = lastRender;
    if (!base || base.session !== message.session || base.fluid.epoch !== message.fluid.epoch || base.fluid.runtimeKey !== message.fluid.runtimeKey || shownEpoch !== message.fluid.epoch) {
      postToParent({ kind: "render-request", session: message.session, revision: message.revision });
      return;
    }
    void renderDocument({
      session: message.session,
      revision: message.revision,
      code: base.code,
      modules: base.modules,
      slots: message.slots,
      authoring: message.authoring && { ...message.authoring, components: base.components },
      fluid: { ...message.fluid, scopeKey: base.fluid.scopeKey },
      readOnly: message.readOnly,
      preparing: message.preparing,
      focusHandoff: message.focusHandoff,
    });
    return;
  }
  if (message.fluid?.over) {
    receiveOffer({ ...message, fluid: message.fluid });
    return;
  }
  showRender(message);
}

/** Show a whole render. With its code run, all of it happens at once. */
function showRender(render: RenderMessage, content?: NoteContent): void {
  lastRender = render.fluid
    ? { session: render.session, code: render.code, modules: render.modules, components: render.authoring?.components,
        fluid: { epoch: render.fluid.epoch, runtimeKey: render.fluid.runtimeKey, scopeKey: render.fluid.scopeKey } }
    : null;
  // A newer render supersedes anything still compiling: only the latest
  // generation is applied, so stale compilation cannot overwrite it.
  void renderDocument({
    session: render.session,
    revision: render.revision,
    code: render.code,
    modules: render.modules,
    slots: render.slots,
    authoring: render.authoring,
    fluid: render.fluid,
    readOnly: render.readOnly,
    preparing: render.preparing,
    focusHandoff: render.focusHandoff,
    imageSizes: render.imageSizes,
    content,
  });
}

const fluidComponents = {
  img: ProjectImage,
  ProjectImage,
  table: ReadingTable,
  FluidIsland,
  SourceText: FluidSourceLeaf,
  SourceCode: FluidSourceCode,
  SourceBlock,
  CustomControls,
  ...appOwnedComponents,
  Counter: CounterWithControls,
  Callout: CalloutWithControls,
  Drawing: (props: { src?: string }) => (
    <ResourceEmbed kind="drawing" src={props.src} />
  ),
  Diagram: (props: { src?: string }) => (
    <ResourceEmbed kind="diagram" src={props.src} />
  ),
};

/**
 * The browser's own word that something changed a size while sizes were being
 * told of, such as a component that fits itself to its text. It tells of the
 * new size a frame later, and nothing failed.
 */
const SIZE_TOLD_LATER = "ResizeObserver loop";

window.addEventListener("error", (event: ErrorEvent) => {
  if (activeSession == null || (!event.error && event.message.startsWith(SIZE_TOLD_LATER))) return;
  postToParent({
    kind: "render-error",
    session: activeSession,
    revision: activeRevision,
    // During a same-source rebuild the old component tree remains mounted
    // until its replacement commits. Its late errors belong to that old epoch.
    epoch: shownEpoch >= 0 ? shownEpoch : undefined,
    message: event.message || "Preview runtime error.",
  });
});

connectToParent(onParentMessage);
if (embeddedDocument) {
  document.documentElement.dataset.embeddedDocument = '';
  let height = 0;
  let requested = false;
  const reportHeight = () => {
    if (requested) return;
    requested = true;
    requestAnimationFrame(() => {
      requested = false;
      // Measure the body, not the viewport: otherwise shrinking content can
      // never shrink an iframe whose previous height became its viewport.
      const next = Math.max(1, Math.min(MAX_DOCUMENT_EMBED_HEIGHT, Math.ceil(document.body.getBoundingClientRect().height)));
      if (next === height || !activeSession) return;
      height = next;
      postToParent({kind:'document-height',session:activeSession,revision:activeRevision,height:next});
    });
  };
  new ResizeObserver(reportHeight).observe(document.body);
  document.fonts.ready.then(reportHeight).catch(() => {});
}
window.addEventListener("pagehide", () => fluidEditor?.destroy());

/**
 * Reading-position memory. Chromium collapses this isolated
 * document's layout while the parent hides the frame (Source mode and hidden
 * tabs use display:none): the scroll range reads 0 and scrollTop clamps to 0,
 * and nothing restores it when the frame is shown again. Firefox and WebKit
 * preserve it. The parent cannot read this opaque document, so the frame
 * remembers its own laid-out reading position and re-applies it when layout
 * returns. Same-revision only, so a re-render (source edit, reload) keeps
 * owning scroll, and a genuine top position restores as a no-op.
 */
let savedReadingTop: { revision: number; top: number } | null = null;
function noteReadingPosition(): void {
  const scroller = document.scrollingElement as HTMLElement | null;
  if (!scroller) return;
  if (scroller.scrollHeight - scroller.clientHeight <= 0) return;
  savedReadingTop = { revision: activeRevision, top: scroller.scrollTop };
}
function maybeRestoreReadingPosition(): void {
  if (!savedReadingTop || savedReadingTop.top <= 0) return;
  const scroller = document.scrollingElement as HTMLElement | null;
  if (!scroller) return;
  const max = scroller.scrollHeight - scroller.clientHeight;
  if (max <= 0) return;
  if (savedReadingTop.revision !== activeRevision) return;
  if (scroller.scrollTop > 1) return;
  scroller.scrollTop = Math.min(savedReadingTop.top, max);
}
window.addEventListener("scroll", noteReadingPosition, { passive: true });
window.addEventListener("resize", maybeRestoreReadingPosition);
if (typeof IntersectionObserver !== "undefined" && document.documentElement) {
  const frameVisibility = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting))
      maybeRestoreReadingPosition();
  });
  frameVisibility.observe(document.documentElement);
}

/**
 * Following what an agent adds. When a newer saved version adds blocks at the
 * end of the note (`fluid.writeIn`), the first of them comes into view if the
 * reader was following: the end of the note was on screen, or within about a
 * line of it, before they came (always so for a note that fitted), or they
 * were following the writing in of the one before. While it writes in, the
 * writing stays in view. A reader who scrolled up to read, typed in the frame
 * in the last few seconds, or has text selected stays where they are, and one
 * who scrolls up stops it. Only this document scrolls, never the page around
 * the frame: smoothly, or at once with reduced motion.
 */
const TYPING_MS = 3000;
/** Room kept above the first new block when there is more after it than fits, and below the writing. */
const FOLLOW_MARGIN = 16;
let typedAt = -Infinity;
window.addEventListener("keydown", () => {
  typedAt = performance.now();
}, true);
/** While the reader follows what writes in: where the frame was last scrolled to, and the furthest it was sent. */
let followed: { top: number; target: number } | null = null;
window.addEventListener(
  "scroll",
  () => {
    const top = document.scrollingElement?.scrollTop ?? 0;
    if (followed && top < followed.top - 1) followed = null;
    else if (followed) followed.top = top;
  },
  { passive: true },
);

/** Whether the reader follows the note's end: its end on screen, and nothing typed or selected. */
function followingEnd(editor: FluidEditor): boolean {
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed) return false;
  if (document.hasFocus() && performance.now() - typedAt < TYPING_MS) return false;
  const line = parseFloat(getComputedStyle(document.body).lineHeight) || 25;
  return editor.view.dom.getBoundingClientRect().bottom <= document.documentElement.clientHeight + line;
}

/** Scroll down to `top`, as far as the note goes; never back up, nor short of where a scroll on its way goes. */
function followTo(top: number): void {
  const scroller = document.scrollingElement;
  if (!followed || !scroller) return;
  const target = Math.min(scroller.scrollHeight - scroller.clientHeight, top);
  if (target <= Math.max(scroller.scrollTop, followed.target)) return;
  followed.target = target;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  scroller.scrollTo({ top: target, behavior: reduce ? "instant" : "smooth" });
}

/** Scroll the block at `from` up toward the top. */
function revealWrittenIn(editor: FluidEditor, from: number): void {
  const block = editor.view.nodeDOM(from);
  const scroller = document.scrollingElement;
  if (!(block instanceof Element) || !scroller) return;
  followTo(scroller.scrollTop + block.getBoundingClientRect().top - FOLLOW_MARGIN);
}

/** The writing, at `at` (its caret or a block coming in), comes up into view when it goes below the bottom: as much of it as fits. */
function keepWritingInView(at: Element): void {
  const scroller = document.scrollingElement;
  if (!followed || !scroller) return;
  const box = at.getBoundingClientRect();
  const below = Math.min(box.bottom + FOLLOW_MARGIN - scroller.clientHeight, box.top - FOLLOW_MARGIN);
  if (below > 0) followTo(scroller.scrollTop + below);
}

/**
 * The person's place, as the app switches between Source and the note
 * (WorkspaceSession). Asked (`place-request`), the frame says where the caret
 * or selection is, once the person has put one in the note's text (the text
 * took the keyboard, or Source gave it one), and which text is at the top.
 * Given one from Source (`place-show`), it selects it and takes the keyboard,
 * or brings the text at `top` to the top (with room above it), once it shows
 * that revision and is laid out again (hidden, the note has no layout: see the
 * reading position above). The person's own press or key before then wins.
 */
let placed = false;
let placeToShow: { revision: number; selection?: { anchor: number; head: number }; top?: number } | null = null;
document.addEventListener("focusin", (event) => {
  if (fluidEditor && event.target === fluidEditor.view.dom) placed = true;
});
for (const type of ["pointerdown", "keydown"])
  window.addEventListener(type, () => {
    placeToShow = null;
  }, { capture: true, passive: true });

function answerPlace(): void {
  placeToShow = null;
  const editor = fluidEditor;
  if (!activeSession) return;
  if (!editor) {
    postToParent({ kind: "place", session: activeSession, revision: activeRevision, selection: null, top: null });
    return;
  }
  const { view } = editor;
  editor.closeLine();
  const box = view.dom.getBoundingClientRect();
  const top = box.height > 0 ? (view.posAtCoords({ left: box.left + box.width / 2, top: Math.max(box.top, 0) + 1 })?.pos ?? null) : null;
  const { anchor, head } = view.state.selection;
  // A caret left behind while reading should not pull the other view back to it.
  const caret = placed ? view.coordsAtPos(head) : null;
  const visible = caret && caret.bottom > 0 && caret.top < document.documentElement.clientHeight;
  postToParent({ kind: "place", session: activeSession, revision: editor.shownRevision, selection: visible ? { anchor, head } : null, top });
}

function revealCaret(view: FluidEditor["view"], scroller: Element): void {
  const height = scroller.clientHeight;
  if (!height) return;
  const caret = view.coordsAtPos(view.state.selection.head);
  const style = getComputedStyle(document.documentElement);
  const inset = (edge: string) => Math.max(FOLLOW_MARGIN, Number.parseFloat(style.getPropertyValue(`--reading-${edge}-inset`)) || 0);
  // A docked keyboard can leave just one line below the navigation bar.
  // Give the bar priority over the lower tools, which move to the sides.
  const native = document.documentElement.dataset.nativeControls === "true";
  // A compact native keyboard can leave a single line of visible space.
  // Centre the line itself here, without charging either reading inset.
  if (native && height <= 60) {
    const delta = (caret.top + caret.bottom - height) / 2;
    if (Math.abs(delta) > 0.5) {
      scroller.scrollTop += delta;
      suppressedChromeScroll = scroller.scrollTop;
    }
    return;
  }
  const room = Math.max(0, height - (caret.bottom - caret.top));
  const top = Math.min(inset("top"), native ? room : height / 3);
  const bottom = height - Math.min(inset("bottom"), native ? (room - top) / 2 : height / 3);
  if (caret.top < top || caret.bottom > bottom) {
    scroller.scrollTop += (caret.top + caret.bottom - top - bottom) / 2;
    if (native) suppressedChromeScroll = scroller.scrollTop;
  }
}

// Only the isolated document knows the selection. Recheck it after both
// window resize and inset changes, which can arrive in either order.
let caretFrame = 0;
function scheduleCaretCheck(): void {
  if (caretFrame || document.documentElement.dataset.nativeControls !== "true") return;
  caretFrame = requestAnimationFrame(() => {
    caretFrame = 0;
    const view = fluidEditor?.view;
    const scroller = document.scrollingElement;
    if (scroller && view?.hasFocus() && view.state.selection.empty) revealCaret(view, scroller);
  });
}
// WebKit can pan the selection after its resize event while handing off
// between the keyboard and viewport. Use the final visual viewport too.
window.addEventListener("resize", scheduleCaretCheck);
window.visualViewport?.addEventListener("resize", scheduleCaretCheck);

function showPlace(): void {
  const place = placeToShow;
  const editor = fluidEditor;
  const scroller = document.scrollingElement;
  if (!place || !editor || !scroller || editor.shownRevision !== place.revision) return;
  const { view } = editor;
  if (view.dom.getBoundingClientRect().height === 0) return;
  placeToShow = null;
  const size = view.state.doc.content.size;
  const at = (pos: number) => view.state.doc.resolve(Math.min(pos, size));
  if (place.selection) {
    const selection = TextSelection.between(at(place.selection.anchor), at(place.selection.head));
    view.dispatch(view.state.tr.setSelection(selection));
    view.focus();
    placed = true;
    revealCaret(view, scroller);
  } else if (place.top !== undefined) {
    placed = false;
    scroller.scrollTop += view.coordsAtPos(Math.min(place.top, size)).top - FOLLOW_MARGIN;
  }
  // The reading position to keep is this one now.
  savedReadingTop = { revision: activeRevision, top: scroller.scrollTop };
}
window.addEventListener("resize", showPlace);
if (typeof IntersectionObserver !== "undefined" && document.documentElement) {
  new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) showPlace();
  }).observe(document.documentElement);
}

// Comments. The parent sends the commented text as document ranges for a
// revision; they are marked once the document on screen is that revision
// (a render still compiling marks them when it lands). The frame reports the
// selection and the heading under the pointer, as document positions and
// where they are on screen, so the parent can offer Comment by them; it maps
// the positions through its own projection.

function applyCommentMarks(): void {
  if (!fluidEditor || !commentMarks || fluidEditor.shownRevision !== commentMarks.revision) return;
  fluidEditor.setCommentMarks(commentMarks.marks);
  scheduleMarkerReport();
}

// Where the commented text is, for the parent's marker column: the middle of
// the line where each thread's marked text starts, one marker per line.
let reportedMarkers = "";
function reportMarkers(): void {
  if (!activeSession || !fluidEditor || !commentMarks || fluidEditor.shownRevision !== commentMarks.revision) return;
  const lines: { ids: string[]; middle: number; active: boolean }[] = [];
  for (const mark of commentMarks.marks) {
    if (mark.id === "draft" || mark.suggestion) continue;
    const box = fluidEditor.view.dom.querySelector(`[data-comment-thread="${CSS.escape(mark.id)}"]`)?.getClientRects()[0];
    if (!box) continue;
    const middle = (box.top + box.bottom) / 2;
    const line = lines.find((entry) => Math.abs(entry.middle - middle) < 6);
    if (line) {
      line.ids.push(mark.id);
      line.active ||= mark.active;
    } else lines.push({ ids: [mark.id], middle, active: mark.active });
  }
  const markers = lines.map((line) => ({ ids: line.ids, top: Math.round(line.middle), active: line.active }));
  const key = JSON.stringify([activeRevision, markers]);
  if (key === reportedMarkers) return;
  reportedMarkers = key;
  postToParent({ kind: "comment-markers", session: activeSession, revision: activeRevision, markers });
}
let markerFrame = 0;
function scheduleMarkerReport(): void {
  cancelAnimationFrame(markerFrame);
  markerFrame = requestAnimationFrame(reportMarkers);
}
// Lines move when the frame changes size and when the document changes (a
// mutation observer: a resize observer here would trip over the frame's own).
new MutationObserver(scheduleMarkerReport).observe(document.body, { childList: true, subtree: true, characterData: true });
void document.fonts.ready.then(scheduleMarkerReport);

const canComment = () => Boolean(activeSession && fluidEditor && commentMarks?.canComment);

/** Whether a DOM node is in the note's editable text, outside computed objects. */
function inNoteText(node: Node | null): boolean {
  const element = node instanceof Element ? node : node?.parentElement;
  return Boolean(element && fluidEditor?.view.dom.contains(element) && !element.closest("[data-fluid-object]"));
}

/** The frame's viewport position of a DOM rect, rounded for comparing. */
function frameRect(rect: DOMRect): FrameRect {
  return { top: Math.round(rect.top), left: Math.round(rect.left), bottom: Math.round(rect.bottom), right: Math.round(rect.right) };
}

/** Where the note's text ends at the right, by the block holding `node`: the parent puts Comment beside it, never over words. */
function columnEdge(node: Node): number {
  const dom = fluidEditor!.view.dom;
  let block = node instanceof Element ? node : node.parentElement;
  while (block && block.parentElement !== dom) block = block.parentElement;
  return Math.round((block ?? dom).getBoundingClientRect().right);
}

/** The selected text as document positions and where it is on screen, or null when nothing is selected there. */
function selectedText(): { range: { from: number; to: number }; rect: FrameRect; edge: number } | null {
  const selection = document.getSelection();
  const view = fluidEditor?.view;
  if (!view || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  if (!inNoteText(selection.anchorNode) || !inNoteText(selection.focusNode)) return null;
  try {
    const anchor = view.posAtDOM(selection.anchorNode!, selection.anchorOffset);
    const head = view.posAtDOM(selection.focusNode!, selection.focusOffset);
    if (anchor === head) return null;
    // The box around all its lines: the parent offers Comment over its first line, or under its last.
    const range = selection.getRangeAt(0);
    const inNote = (pos: number) => fluidEditor!.inNote(pos);
    return {
      range: { from: inNote(Math.min(anchor, head)), to: inNote(Math.max(anchor, head)) },
      rect: frameRect(range.getBoundingClientRect()),
      edge: columnEdge(selection.focusNode!),
    };
  } catch {
    return null;
  }
}

/** The heading element holding a node, in the note's text. */
function headingOf(node: Node | null): Element | null {
  const element = node instanceof Element ? node : node?.parentElement;
  const heading = element?.closest("h1, h2, h3, h4, h5, h6") ?? null;
  return heading && inNoteText(heading) ? heading : null;
}

/** What the comment key comments on: the selection, or the heading holding the caret (from = to). */
function commentTarget(): { from: number; to: number } | null {
  if (!canComment()) return null;
  const selected = selectedText();
  if (selected) return selected.range;
  const selection = document.getSelection();
  const heading = headingOf(selection?.anchorNode ?? null);
  if (!heading || !fluidEditor) return null;
  try {
    const pos = fluidEditor.inNote(fluidEditor.view.posAtDOM(heading, 0));
    return { from: pos, to: pos };
  } catch {
    return null;
  }
}

// Document positions belong to the version on screen. Wait for its source
// and discard the shortcut if its selection has since changed.
let pendingComment: { from: number; to: number; text?: string } | null = null;
function finishPendingComment(): void {
  if (!pendingComment || fluidEditor?.hasPendingEdits) return;
  const wanted = pendingComment;
  pendingComment = null;
  const target = commentTarget();
  if (!document.hasFocus() || !target || target.from !== wanted.from || target.to !== wanted.to || document.getSelection()?.toString() !== wanted.text) return;
  postToParent({ kind: "comment-shortcut", session: activeSession, revision: activeRevision, ...target });
}

let reportedSelection = "null";
let selectionTimer = 0;
/** Tell the parent what is selected, once that rests: while it is still being made, a part of it is not what the person means. */
function reportSelection(): void {
  if (!canComment() || selectionTimer) return;
  const selected = fluidEditor?.hasPendingEdits ? null : selectedText();
  // The parent takes a place in the note only for the revision it has.
  const key = JSON.stringify(selected && [selected, activeRevision]);
  if (key === reportedSelection) return;
  reportedSelection = key;
  postToParent({ kind: "comment-selection", session: activeSession, revision: activeRevision, range: selected?.range ?? null, rect: selected?.rect ?? null, edge: selected?.edge ?? null });
}

function settleSelection(): void {
  if (!selectionTimer) return;
  window.clearTimeout(selectionTimer);
  selectionTimer = 0;
  reportSelection();
}

let hoveredHeading: Element | null = null;
function reportHeading(heading: Element | null): void {
  if (!canComment() || !fluidEditor) return;
  hoveredHeading = heading;
  let pos: number | null = null;
  let rect: FrameRect | null = null;
  let edge: number | null = null;
  // An empty heading is a line to type in: there is nothing to comment on yet.
  if (!fluidEditor.hasPendingEdits && heading?.textContent.trim()) {
    try {
      pos = fluidEditor.inNote(fluidEditor.view.posAtDOM(heading, 0));
      // By the heading's first line.
      const words = document.createRange();
      words.selectNodeContents(heading);
      rect = frameRect(words.getClientRects()[0] ?? heading.getBoundingClientRect());
      edge = columnEdge(heading);
    } catch {
      pos = null;
    }
  }
  postToParent({ kind: "comment-heading", session: activeSession, revision: activeRevision, pos, rect: pos === null ? null : rect, edge: pos === null ? null : edge });
}

/** Comments were turned off (a viewer, or offline): forget what was reported. */
function resetCommentReports(): void {
  pendingComment = null;
  reportedSelection = "null";
  hoveredHeading = null;
}

document.addEventListener("selectionchange", () => {
  window.clearTimeout(selectionTimer);
  selectionTimer = window.setTimeout(settleSelection, 120);
});
// Someone who goes on to the page around has made it: a Comment pressed there is about all of it.
window.addEventListener("blur", settleSelection);
document.documentElement.addEventListener("mouseleave", (event) => {
  if (!event.buttons) settleSelection();
});
document.addEventListener("mouseover", (event) => {
  const heading = headingOf(event.target instanceof Node ? event.target : null);
  if (heading !== hoveredHeading) reportHeading(heading);
});
document.documentElement.addEventListener("mouseleave", () => {
  if (hoveredHeading) reportHeading(null);
});
let movedFrame = 0;
/** Whatever was reported has moved: report it again where it is now. */
function scheduleMovedReport(): void {
  cancelAnimationFrame(movedFrame);
  movedFrame = requestAnimationFrame(() => {
    reportedSelection = "";
    reportSelection();
    if (hoveredHeading) reportHeading(hoveredHeading);
    reportMarkers();
  });
}
window.addEventListener("scroll", scheduleMovedReport, { passive: true });
window.addEventListener("resize", scheduleMovedReport, { passive: true });
// WebKit can snap a first tap to the end of the word, outside the link.
// It reports the resulting click as a mouse click. Remember the touch, but
// place the caret only after a completed tap, never on a scroll or drag.
let tappedLink: HTMLAnchorElement | null = null;
document.addEventListener("pointerdown", event => {
  tappedLink = event.isPrimary && event.pointerType === "touch" && event.target instanceof Element
    ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
}, true);
document.addEventListener("pointercancel", () => { tappedLink = null; }, true);

// A link in the note opens through the app: a file in the project in a tab, a
// web page in a new browser tab. The frame never navigates itself, and a link
// to a heading of this note scrolls to it. In the note's text, where the
// person can edit it, a click puts the caret in the link and offers Open link
// and Edit link (linkActions.ts); with Command or Ctrl, in a table, a component
// or another object, and in a note they only read, it opens the link at once.
// So does a press by assistive technology, a click with no pointer
// (`detail` is 0): nothing would tell the person that actions appeared.
// Clicks a component handled itself (it called preventDefault) and selections
// that end on a link are left alone.
document.addEventListener("click", (event) => {
  const tapped = tappedLink;
  tappedLink = null;
  if (event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return;
  const link = event.target.closest<HTMLAnchorElement>("a[href]");
  if (!link) return;
  event.preventDefault();
  const href = link.getAttribute("href") ?? "";
  if (opensAtOnce(event) || event.detail === 0) openLink(href);
  else if (!document.getSelection()?.isCollapsed) return;
  else if (fluidEditor?.takesText && inNoteText(link)) {
    const { view } = fluidEditor;
    if (tapped === link && event.detail === 1 && !event.shiftKey) {
      const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (at && at.pos > view.posAtDOM(link, 0) && at.pos < view.posAtDOM(link, link.childNodes.length)) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at.pos)));
      }
    }
    showLinkActions(view, link, event.clientY, () => openLink(href));
  } else openLink(href);
});
function openLink(href: string): void {
  if (href.startsWith("#")) {
    const id = linkedId(href);
    if (id === null) return;
    const headings = (fluidEditor?.view.dom ?? document).querySelectorAll("h1, h2, h3, h4, h5, h6");
    const place = headingFor(headings, id) ?? document.getElementById(id) ?? document.getElementsByName(id)[0];
    place?.scrollIntoView({ block: "start" });
    // The app says when there is none.
    if (place) return;
  }
  if (activeSession && href.trim()) postLinkToParent({ kind: "open-link", session: activeSession, revision: activeRevision, href: href.slice(0, 2048) });
}
// Commented text opens its thread when clicked (not when a selection ends on it).
document.addEventListener("click", (event) => {
  if (event.defaultPrevented || !activeSession || !commentMarks || !(event.target instanceof Element)) return;
  if (!document.getSelection()?.isCollapsed) return;
  const marked = event.target.closest("[data-comment-thread]");
  const id = marked && inNoteText(marked) ? marked.getAttribute("data-comment-thread") : null;
  if (id) postToParent({ kind: "comment-open", session: activeSession, revision: activeRevision, id });
});
