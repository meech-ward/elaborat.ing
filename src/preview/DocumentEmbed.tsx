import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PREVIEW_SANDBOX, type ParentMessage } from '../features/rendered/protocol';
import type { DocumentEmbedState } from '../features/rendered/documentEmbeds';
import { postLinkToParent, postToParent } from './parentPort';

type Entry = { srcdoc?: string; state: DocumentEmbedState };
let context = { session: '', revision: -1 };
const entries = new Map<string, Entry>();
const revealable = new WeakMap<HTMLElement, {from: number; expand: () => string; frame: () => HTMLIFrameElement | null}>();
function embeddedElementAt(root: HTMLElement, from: number): HTMLElement | undefined {
  if (revealable.get(root)?.from === from && root.getClientRects().length) return root;
  for (const element of root.querySelectorAll<HTMLElement>('section')) {
    const view = revealable.get(element);
    if (view?.from === from && element.getClientRects().length) return element;
  }
}
export function embeddedFrameAt(root: HTMLElement, from: number): HTMLIFrameElement | null | undefined {
  const section = embeddedElementAt(root, from);
  return section && revealable.get(section)?.frame();
}
export function expandDocumentAt(root: HTMLElement, from: number): string | undefined {
  const element = embeddedElementAt(root, from);
  return element && revealable.get(element)?.expand();
}
const listeners = new Set<() => void>();
const EMPTY: Entry = { state: {} };
/** Before an embedded document reports its height, its box is this tall. */
const PLACEHOLDER_HEIGHT = 160;
/**
 * The height each embedded document last had in this note, by path: a view
 * of it that starts again (its own line changed, or the same document shown
 * twice) starts at that size instead of growing from the placeholder.
 */
const heights = new Map<string, number>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function setDocumentEmbedContext(session: string, revision: number): void {
  context = { session, revision };
}
/**
 * While a pointer is down in this note, a document that gets shorter keeps its
 * height: a press under it closes a list open in it, and what was pressed
 * would move away before the release that clicks it.
 */
let pressed = false;
const shorter = new Map<string, number>();
window.addEventListener('pointerdown', event => { pressed = event.button === 0; }, true);
for (const kind of ['pointerup', 'pointercancel', 'contextmenu', 'blur'] as const)
  window.addEventListener(kind, event => {
    if (!pressed || kind === 'blur' && event.target !== window) return;
    // After the click that follows the release.
    setTimeout(() => {
      pressed = false;
      for (const [id, height] of shorter) {
        const entry = entries.get(id);
        if (entry) entries.set(id, {...entry, state: {...entry.state, height}});
      }
      shorter.clear();
      for (const listener of listeners) listener();
    });
  }, true);
export function receiveDocumentEmbed(message: Extract<ParentMessage, {kind:'document-embed-bootstrap'|'document-embed-state'}>): void {
  if (message.session !== context.session) return;
  const previous = entries.get(message.id) ?? EMPTY;
  if (message.kind === 'document-embed-bootstrap') {
    entries.set(message.id, {...previous, srcdoc: message.srcdoc});
  } else {
    const state = {...previous.state, ...message.state};
    if (message.state.height !== undefined) shorter.delete(message.id);
    if (pressed && previous.state.height !== undefined && message.state.height !== undefined && message.state.height < previous.state.height) {
      shorter.set(message.id, message.state.height);
      state.height = previous.state.height;
    }
    entries.set(message.id, {...previous, state});
  }
  for (const listener of listeners) listener();
}

/** A shell only: the app owns this file's source, history, permissions and editor. */
export function DocumentEmbed({src, title, defaultCollapsed = false, from}: {
  src?: string; title?: string; defaultCollapsed?: boolean; from?: number;
}) {
  const id = useId();
  const region = useId();
  const [expanded, setExpanded] = useState(!defaultCollapsed);
  const [opened, setOpened] = useState(!defaultCollapsed);
  const frame = useRef<HTMLIFrameElement>(null);
  const entry = useSyncExternalStore(subscribe, () => entries.get(id) ?? EMPTY);
  const state = entry.state;
  const valid = typeof src === 'string' && typeof from === 'number' && Number.isSafeInteger(from);
  useEffect(() => {
    if (typeof src === 'string' && typeof state.height === 'number') heights.set(src, state.height);
  }, [src, state.height]);
  // The status and then the document fill one box, so nothing below moves
  // until the document says how tall it is.
  const height = state.height ?? (typeof src === 'string' ? heights.get(src) : undefined) ?? PLACEHOLDER_HEIGHT;
  // The page drops a request made for a revision it has moved on from, so
  // until it answers, the request goes again as the document's line moves.
  // Once it has answered, the document stays open wherever its line goes.
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = section.current;
    if (!node || !valid) return;
    revealable.set(node, {from, frame: () => frame.current, expand: () => {setOpened(true); setExpanded(true); return id;}});
    return () => {revealable.delete(node);};
  }, [from, id, valid]);
  const at = useRef(from);
  useLayoutEffect(() => {
    at.current = from;
  });
  const answered = entry !== EMPTY;
  const asking = answered ? null : from;
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!opened || !expanded || !valid) {
      asked.current = null;
      return;
    }
    const request = `${id}\0${src}`;
    if (asked.current === request && answered) return;
    asked.current = request;
    postToParent({kind:'document-embed-open', ...context, id, path:src, from:at.current});
  }, [opened, expanded, valid, id, src, asking, answered]);
  useEffect(() => {
    if (!opened || !valid) return;
    postToParent({kind:'document-embed-visibility',...context,id,visible:expanded});
  },[opened,valid,id,expanded]);
  useEffect(() => () => {
    postToParent({kind:'document-embed-release', ...context, id});
    entries.delete(id);
  }, [id]);
  const action = (next: 'open'|'run'|'save') => {
    const message = {kind:'document-embed-action', ...context, id, action:next};
    postLinkToParent(message);
  };
  return <section ref={section} className="document-embed" data-document-embed={src} contentEditable={false}>
    <div className="document-embed-header">
      <button type="button" className="document-embed-toggle" aria-expanded={expanded} aria-controls={region}
        onClick={() => {setExpanded(!expanded);setOpened(true);}}>
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> {title || src || 'Document'}
      </button>
      {title && src ? <span className="document-embed-path">{src}</span> : null}
      {state.live || state.dirty ? <span className="document-embed-status">{state.live ?? 'Unsaved'}</span> : null}
      {opened ? <button type="button" onClick={event => {if (event.nativeEvent.isTrusted) action('open');}}>Open separately</button> : null}
      {opened && !state.readOnly && !state.savesItself ? <button type="button" disabled={!state.dirty || state.pending} onClick={event => {if (event.nativeEvent.isTrusted) action('save');}}>Save document</button> : null}
    </div>
    <div id={region} hidden={!expanded} className="document-embed-body">
      {!valid ? <p role="status">Use a literal project Markdown or MDX file path.</p> : null}
      {state.error ? <p role="status" className="document-embed-error">{state.error}</p> : null}
      {state.needsCodeConsent ? <div className="document-embed-consent"><p>This document contains code. Review it separately or run it here.</p><button type="button" onClick={event => {if (event.nativeEvent.isTrusted) action('run');}}>Run document</button></div> : null}
      {valid && !entry.srcdoc && !state.error ? <p role="status" style={{height, margin:0}}>Loading document…</p> : null}
      {entry.srcdoc ? <iframe ref={frame} title={`Embedded document: ${title || src}`} sandbox={PREVIEW_SANDBOX}
        srcDoc={entry.srcdoc} scrolling="no" style={{height, display:state.error || state.needsCodeConsent ? 'none' : 'block'}} /> : null}
    </div>
  </section>;
}
