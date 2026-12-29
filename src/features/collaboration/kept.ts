import type { Clash, Merge, TextChange } from "../../../shared/text-merge"

/**
 * A passage this person and someone else changed at once, after the note was
 * started again. The note has the other wording. `mine` stays here until the
 * person settles it, with the words around the place it belongs to.
 */
export type Kept = Clash & { before: string; after: string }

const CONTEXT = 32
/** Where a clash is in the merged text. */
const placeOf = (merge: Merge, clash: Clash) =>
  merge.changes.reduce((at, change) => (change.to <= clash.from ? at + change.insert.length - (change.to - change.from) : at), clash.from)
export const keptPassages = (merge: Merge): Kept[] =>
  merge.clashes.map((clash) => {
    const from = placeOf(merge, clash),
      to = from + clash.theirs.length
    return { ...clash, before: merge.text.slice(Math.max(0, from - CONTEXT), from), after: merge.text.slice(to, to + CONTEXT) }
  })

const once = (text: string, words: string) => {
  const at = words ? text.indexOf(words) : -1
  return at >= 0 && text.indexOf(words, at + 1) < 0 ? at : -1
}
/** What puts a kept passage into the note as it is now, or null when its place cannot be told any more. */
export function placeKept(text: string, kept: Kept, choice: "mine" | "both"): TextChange[] | null {
  const whole = once(text, kept.before + kept.theirs + kept.after)
  const from = whole >= 0 ? whole + kept.before.length : kept.theirs.trim().length >= 8 ? once(text, kept.theirs) : -1
  if (from < 0) return null
  const to = from + kept.theirs.length
  if (choice === "mine") return [{ from, to, insert: kept.mine }]
  return [{ from: to, to, insert: `${!kept.theirs || kept.theirs.endsWith("\n") ? "" : "\n\n"}${kept.mine}` }]
}
