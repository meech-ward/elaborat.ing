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

/** A quote this long is hardly ever written twice by chance. */
const LONG_QUOTE = 24
/** A shorter one has to have this much of the text it was in on both sides. */
const NEARBY = 8

/** The commented words themselves are in text that was just put in: moved, or back after they were taken out. */
function cameBack(anchor: CommentAnchor, range: TextRange, source: string, changes: readonly TextChange[]): boolean {
  if (anchor.kind !== "text" && anchor.kind !== "section") return false
  const { exact, prefix, suffix } = anchor.quote
  if (source.slice(range.start, range.start + exact.length) !== exact) return false
  let shift = 0
  const put = changes.some(({ from, to, insert }) => {
    const at = from + shift
    shift += insert.length - (to - from)
    return range.start >= at && range.start + exact.length <= at + insert.length
  })
  if (!put || exact.length >= LONG_QUOTE) return put
  const before = prefix.slice(-NEARBY),
    after = suffix.slice(0, NEARBY),
    end = range.start + exact.length
  return source.slice(range.start - before.length, range.start) === before && source.slice(end, end + after.length) === after
}

/** Where the open note's threads were found last, with the text and the anchors they were found by. */
export type KnownPlaces = { source: string; threads: readonly RemoteThread[]; places: ReadonlyMap<string, ThreadPlace> }

/**
 * The places in `source`, where people write at the same time. A comment stays
 * with its words, and with what they became, for as long as the note is open.
 * `found` is where the stored quotes are in it now: that can be the same word
 * somewhere else, so where the words went counts first. `before` is where
 * everything was until now.
 */
export function followPlaces(before: KnownPlaces, source: string, threads: readonly RemoteThread[], found: ReadonlyMap<string, ThreadPlace>): ReadonlyMap<string, ThreadPlace> {
  const next = new Map(found),
    anchors = new Map(before.threads.map(({ id, anchor }) => [id, anchor]))
  let known: TextChange[] | undefined
  const changes = () => (known ??= textChanges(before.source, source))
  for (const { id, anchor } of threads) {
    const was = before.places.get(id),
      now = found.get(id),
      old = anchors.get(id)
    // New here, attached to other words by someone, or on the whole note.
    if (!was || !now || !old || (old !== anchor && JSON.stringify(old) !== JSON.stringify(anchor)) || (was.attached && !was.range)) continue
    const range = was.range ? follow(was.range, changes()) : null,
      text = range && source.slice(range.start, range.end)
    if (range && text?.trim()) {
      if (!now.range || now.range.end <= range.start || now.range.start >= range.end) next.set(id, { attached: true, range, text })
    } else if (now.range && !cameBack(anchor, now.range, source, changes())) next.set(id, { attached: false })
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
