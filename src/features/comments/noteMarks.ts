import { textChanges, type TextChange } from "../../../shared/text-merge"
import type { TextRange } from "./anchoring"
import type { ThreadPlace } from "./controller"
import { placeTextAnchor, type CommentAnchor } from "./placement"
import type { RemoteThread } from "./remote"

// Where a note's threads are in the text on screen, and what the note's
// views mark: the commented text of each open, attached thread, and of a new
// comment while it is being written. Pure: the views and the panel share it.

/** The id a new comment's text is marked with while it is being written. */
export const DRAFT_MARK = "draft"

/** Commented text in a note's source, as the source and rendered views mark it. */
export type CommentMark = {
  /** The thread's id, or DRAFT_MARK. */
  id: string
  /** A selection, or a heading line (a section). */
  kind: "text" | "section"
  /** Where it is in the source now (UTF-16 offsets). */
  from: number
  to: number
  /** The thread open in the panel, or the new comment: marked more strongly. */
  active: boolean
  /** A suggestion's words instead of a comment's: who suggests them, as said on hover. */
  suggestion?: string
}

/** Where an anchor is in a note's `source` now. Element anchors never attach to a note. */
export function notePlace(anchor: CommentAnchor, source: string): ThreadPlace {
  if (anchor.kind === "document") return { attached: true }
  if (anchor.kind === "element") return { attached: false }
  const placement = placeTextAnchor(source, anchor)
  if (placement.status === "detached" || !placement.range) return { attached: false }
  let range: TextRange = placement.range
  if (anchor.kind === "section") {
    // A section is its whole heading line now, even when the heading grew.
    const newline = source.indexOf("\n", range.start)
    const end = newline === -1 ? source.length : newline
    range = { start: range.start, end: source[end - 1] === "\r" ? end - 1 : end }
  }
  return { attached: true, range, text: source.slice(range.start, range.end) }
}

/** Every thread's place in `source`, by thread id. */
export function notePlaces(threads: readonly RemoteThread[], source: string): Map<string, ThreadPlace> {
  return new Map(threads.map((thread) => [thread.id, notePlace(thread.anchor, source)]))
}

/** A passage after changes around it and in it. Null when nothing of it is left, or it went with much more than itself. */
function follow({ start, end }: TextRange, changes: readonly TextChange[]): TextRange | null {
  const long = end - start
  let [from, to, moved] = [start, end, 0]
  for (const change of changes) {
    const grown = change.insert.length - (change.to - change.from)
    if (change.to <= start) moved += grown
    else if (change.from < end) {
      if (Math.max(0, start - change.from) + Math.max(0, change.to - end) > long) return null
      from = Math.min(from, change.from)
      to = Math.max(to, change.to) + grown
    }
  }
  return to > from ? { start: from + moved, end: to + moved } : null
}

/**
 * The places in `source`, where people write at the same time: a comment whose
 * words were changed too much to find them again stays with what they became,
 * for as long as the note is open. `before` is where everything was until now.
 */
export function followPlaces(before: { source: string; places: ReadonlyMap<string, ThreadPlace> }, source: string, places: ReadonlyMap<string, ThreadPlace>): ReadonlyMap<string, ThreadPlace> {
  const lost = [...places].flatMap(([id, { attached }]) => {
    const range = attached ? undefined : before.places.get(id)?.range
    return range ? [{ id, range }] : []
  })
  if (!lost.length) return places
  const changes = textChanges(before.source, source),
    next = new Map(places)
  for (const { id, range: was } of lost) {
    const range = follow(was, changes),
      text = range && source.slice(range.start, range.end)
    if (range && text?.trim()) next.set(id, { attached: true, range, text })
  }
  return next
}

/**
 * The marks for a note: each open thread whose text or heading is still
 * there, and the new comment's anchor if it has one here. Ordered by where
 * they start.
 */
export function noteMarks(
  threads: readonly RemoteThread[],
  places: ReadonlyMap<string, ThreadPlace>,
  activeThreadId: string | null,
  draft: { anchor: CommentAnchor; source: string } | null,
): CommentMark[] {
  const marks: CommentMark[] = []
  for (const thread of threads) {
    const place = places.get(thread.id)
    if (thread.resolved_at !== null || !place?.range || (thread.anchor.kind !== "text" && thread.anchor.kind !== "section")) continue
    marks.push({ id: thread.id, kind: thread.anchor.kind, from: place.range.start, to: place.range.end, active: thread.id === activeThreadId })
  }
  if (draft && (draft.anchor.kind === "text" || draft.anchor.kind === "section")) {
    const place = notePlace(draft.anchor, draft.source)
    if (place.range) marks.push({ id: DRAFT_MARK, kind: draft.anchor.kind, from: place.range.start, to: place.range.end, active: true })
  }
  return marks.sort((a, b) => a.from - b.from || a.to - b.to)
}
