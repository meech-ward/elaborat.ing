import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { LiveTextView } from "@/features/collaboration/binding";
import type { RenderedEditorProps } from "@/features/rendered";
import type { IncomingDocument } from "@/features/rendered/incoming";
import type { RenderedPatchOptions } from "@/features/source/renderedHistory";
import type { DocumentSnapshot, SourcePatch } from "@/features/document";
import type { EmbeddedDocumentView } from "./documentEmbeds";
import { LazyRenderedEditor } from "./LazyRenderedEditor";
import { environmentFor, type LiveComponents } from "./liveComponents";

/** What a rendered view needs of a note whose text changes by itself (live text). */
export type LiveNoteProps = {
  /** Makes this view's own text: what it shows, and what waits to be shown. */
  view: (document: DocumentSnapshot) => LiveTextView;
  /** The document on screen when the note went live. */
  from: DocumentSnapshot;
  /** The text now, for a view that starts to show the note. */
  text: () => DocumentSnapshot;
  onPatch: (view: LiveTextView, revision: number, patches: SourcePatch[], options?: RenderedPatchOptions) => boolean | void;
  components: LiveComponents;
  onShowSource?: () => void;
  /** Hears of this view's text, to find a place of the note in it. */
  onView?: (view: LiveTextView | null) => void;
};
type NoteViewProps = Omit<RenderedEditorProps, "incoming" | "onIncoming" | "incomingEnvironment" | "onShowSource"> & {
  /** Null for an ordinary note, and for a proposal, which only this person changes. */
  live?: LiveNoteProps | null;
};

const notLive = { subscribe: () => () => {}, snapshot: () => null };

/**
 * A note's rendered view, whichever store its text is in: the one component for
 * it, so a note that goes on to live text keeps its frame and what is typed there.
 */
export function NoteView({ live = null, ...props }: NoteViewProps) {
  const { documentId } = props;
  // Made while rendering, for the first render on live text to have it. It does
  // nothing until it is subscribed to. A view that showed this document goes on
  // from exactly that; any other starts with the text there is now.
  const [made, setMade] = useState(() => ({ documentId, view: live && live.view(live.text()) }));
  let current = made;
  if (made.documentId !== documentId || (live !== null) !== (made.view !== null)) {
    current = { documentId, view: live && live.view(made.documentId === documentId ? live.from : live.text()) };
    setMade(current);
  }
  const { view } = current;
  const state = useSyncExternalStore((view ?? notLive).subscribe, (view ?? notLive).snapshot);
  const onView = live?.onView;
  useLayoutEffect(() => {
    onView?.(view);
    return () => onView?.(null);
  }, [onView, view]);
  const onLivePatch = live?.onPatch;
  const onPatch = useCallback(
    (revision: number, patches: SourcePatch[], options?: RenderedPatchOptions) => (view ? onLivePatch?.(view, revision, patches, options) : undefined),
    [onLivePatch, view],
  );
  const onIncoming = useCallback((incoming: IncomingDocument) => view?.taken(incoming), [view]);
  const components = live?.components;
  const text = state?.document.text;
  const own = useMemo(() => (components && text !== undefined ? environmentFor(components, text) : undefined), [components, text]);
  const incomingText = state?.incoming?.document.text;
  const incomingEnvironment = useMemo(() => (components && incomingText !== undefined ? environmentFor(components, incomingText) : undefined), [components, incomingText]);
  if (!live || !view || !state || !components) return <LazyRenderedEditor {...props} />;
  const { approved, error, pending } = components;
  return (
    <LazyRenderedEditor
      {...props}
      document={state.document}
      incoming={state.incoming}
      onIncoming={onIncoming}
      incomingEnvironment={incomingEnvironment}
      componentEnvironment={own ?? approved[0]}
      componentError={own ? undefined : error}
      componentPending={own || approved.length ? false : pending}
      onPatch={onPatch}
      onShowSource={live.onShowSource}
    />
  );
}

/** The same note shown inside another. A mounted view shares its file's source buffer and undo history. */
export function EmbeddedNoteView({ embed, onViewPending, ...props }: Omit<NoteViewProps, "onPendingChange" | "onContentHeight"> & {
  embed: EmbeddedDocumentView;
  onViewPending: (id: string, pending: boolean) => void;
}) {
  const pending = useCallback((value: boolean) => onViewPending(embed.id, value), [embed.id, onViewPending]);
  const height = useCallback((value: number) => embed.onState({ height: value }), [embed]);
  useEffect(() => () => onViewPending(embed.id, false), [embed.id, onViewPending]);
  return <NoteView {...props} onPendingChange={pending} onContentHeight={height} />;
}
