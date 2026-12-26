import { useCallback, useEffect } from "react";
import type { RenderedEditorProps } from "@/features/rendered";
import type { EmbeddedDocumentView } from "./documentEmbeds";
import { LazyRenderedEditor } from "./LazyRenderedEditor";

/**
 * A note's rendered view, whichever store its text is in: the one component for
 * it, so a note that goes on to live text keeps its frame and what is typed there.
 */
export function NoteView(props: RenderedEditorProps) {
  return <LazyRenderedEditor {...props} />;
}

/** The same note shown inside another. A mounted view shares its file's source buffer and undo history. */
export function EmbeddedNoteView({ embed, onViewPending, ...props }: Omit<RenderedEditorProps, "onPendingChange" | "onContentHeight"> & {
  embed: EmbeddedDocumentView;
  onViewPending: (id: string, pending: boolean) => void;
}) {
  const pending = useCallback((value: boolean) => onViewPending(embed.id, value), [embed.id, onViewPending]);
  const height = useCallback((value: number) => embed.onState({ height: value }), [embed]);
  useEffect(() => () => onViewPending(embed.id, false), [embed.id, onViewPending]);
  return <NoteView {...props} onPendingChange={pending} onContentHeight={height} />;
}
