import type { TextChange } from "../../../shared/text-merge"
import type { SourceSelection } from "./renderedHistory"

/**
 * Where a place in `before` is after someone else's changes. A caret (`caret`)
 * stays before text added exactly at it, so the words being typed there stay
 * together; at the start of a line it stays below whole lines added above it.
 * The ends of a selection (`start`, `end`) keep to the text selected. In a
 * passage that was taken out or written anew, the place is at its start.
 */
export function movedOffset(before: string, changes: readonly TextChange[], offset: number, as: "caret" | "start" | "end" = "caret"): number {
  let shift = 0
  for (const { from, to, insert } of changes) {
    if (from > offset) break
    if (to > offset) {
      if (from === offset) break
      return from + shift + (as === "start" ? insert.length : 0)
    }
    if (from < to || from < offset || as === "start" || (as === "caret" && isLinesAbove(before, offset, insert))) shift += insert.length - (to - from)
  }
  return offset + shift
}

/** The same rule as `mergeText` (shared/text-merge.ts): what starts with a line break belongs below. */
const isLinesAbove = (before: string, offset: number, insert: string) =>
  (offset === 0 || before[offset - 1] === "\n") && insert.endsWith("\n") && !/^\r?\n/.test(insert)

/** Both ends of a selection, or a caret. Text added beside what is selected is not selected. */
export function movedSelection(before: string, changes: readonly TextChange[], { anchor, head }: SourceSelection): SourceSelection {
  if (anchor === head) {
    const at = movedOffset(before, changes, head)
    return { anchor: at, head: at }
  }
  const end = movedOffset(before, changes, Math.max(anchor, head), "end"),
    start = Math.min(movedOffset(before, changes, Math.min(anchor, head), "start"), end)
  return anchor < head ? { anchor: start, head: end } : { anchor: end, head: start }
}
