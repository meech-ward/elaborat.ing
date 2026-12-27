import type { Suggestion } from "../../../shared/suggestion-placement"

type Range = { from: number; to: number }
/** A suggestion's own words in the text with every suggestion in it: empty for words it only takes out. */
export function proposedRanges(suggestions: readonly Suggestion[]): Map<string, Range> {
  let shift = 0
  return new Map(
    suggestions.map(({ id, from, to, insert }) => {
      const start = from + shift
      shift += insert.length - (to - from)
      return [id, { from: start, to: start + insert.length }] as const
    }),
  )
}

/** Where a place of the note is in the text with suggestions in it. One inside words that a suggestion takes out goes to that suggestion. */
export function toProposed(suggestions: readonly Suggestion[], offset: number, edge: "start" | "end"): number {
  let shift = 0
  for (const { from, to, insert } of suggestions) {
    if (offset < from || (offset === from && edge === "end")) break
    if (offset < to || (offset === to && edge === "end" && to > from)) return from + shift + (edge === "end" ? insert.length : 0)
    shift += insert.length - (to - from)
  }
  return offset + shift
}

/** A passage of the text with suggestions, in the note itself. Null when some of it is only suggested. */
export function toNote(suggestions: readonly Suggestion[], { from, to }: Range): Range | null {
  let shift = 0,
    start: number | null = null
  for (const item of suggestions) {
    const begin = item.from + shift,
      end = begin + item.insert.length
    if (start === null && from < begin) start = from - shift
    if (to <= begin) break
    if (begin < to && from < end) return null
    // Words taken out inside the passage: in the note they are still there, so it is another passage.
    if (begin === end && from < begin) return null
    shift += item.insert.length - (item.to - item.from)
  }
  start ??= from - shift
  return { from: start, to: start + (to - from) }
}
