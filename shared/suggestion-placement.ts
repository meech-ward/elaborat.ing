// Where suggestions are in a note's text after it changed. The app and the
// live-notes function share it, so both find the same place.
import { applyChanges, textChanges, type TextChange } from "./text-merge.ts"

export type Suggestion = { id: string; from: number; to: number; expected: string; insert: string; sourceIds?: string[]; edited?: true }
/** A suggestion whose text changed under it. `before` and `after` are the words that were around it. */
export type Displaced = Omit<Suggestion, "from" | "to"> & { before: string; after: string }
export type Placed = { suggestions: Suggestion[]; displaced: Displaced[] }

const CONTEXT = 32
const pair = (text: string, at: number) => /[\uD800-\uDBFF]/.test(text[at - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[at] ?? "")
const around = (text: string, { from, to }: { from: number; to: number }) => {
  const start = Math.max(0, from - CONTEXT),
    end = Math.min(text.length, to + CONTEXT)
  return { before: text.slice(pair(text, start) ? start + 1 : start, from), after: text.slice(to, pair(text, end) ? end - 1 : end) }
}
/** A suggestion as its words and what is around them, which can find its place in any later text. */
export const withoutPlace = (text: string, item: Suggestion): Displaced => {
  const { id, expected, insert, sourceIds, edited } = item
  return { id, expected, insert, ...(sourceIds && { sourceIds }), ...(edited && { edited }), ...around(text, item) }
}
/** Where `words` is in `text`, when it is there exactly once. */
const once = (text: string, words: string) => {
  const at = words ? text.indexOf(words) : -1
  return at >= 0 && text.indexOf(words, at + 1) < 0 ? at : -1
}

/**
 * Suggestions written for `base`, placed in `next`. One whose own text is
 * still there moves with it. One whose text changed is displaced: it cannot
 * be accepted, and comes back only when its exact words are there again.
 */
export function placeSuggestions(base: string, suggestions: readonly Suggestion[], displaced: readonly Displaced[], next: string, continued?: ReadonlySet<string>): Placed {
  const placed: Suggestion[] = [],
    left: Displaced[] = []
  const changes = textChanges(base, next)
  let index = 0,
    shift = 0
  const move = (item: Omit<Suggestion, "from" | "to">, from: number) => {
    placed.push({ ...item, from, to: from + item.expected.length })
  }
  for (const item of suggestions) {
    // An insertion has no selected words. Either neighbour changing can
    // change its meaning, including a replacement ending at the caret.
    const insertion = item.from === item.to
    while (index < changes.length && (insertion ? changes[index].to < item.from : changes[index].to <= item.from)) {
      shift += changes[index].insert.length - (changes[index].to - changes[index].from)
      index++
    }
    const change = changes[index]
    const touched = change && (insertion ? change.from <= item.from : change.from < item.to)
    if (!touched) {
      move(item, item.from + shift)
      continue
    }
    // The passage was rewritten around words that are still there, once before and once after.
    // The characters beside them must be the same too, so "art" is never found in "party".
    const edge = (text: string, from: number, to: number) => (text[from - 1] ?? "") + "|" + (text[to] ?? "")
    const start = change.from + shift,
      found =
        item.expected && change.from <= item.from && change.to >= item.to && once(base.slice(change.from, change.to), item.expected) >= 0
          ? once(change.insert, item.expected)
          : -1
    if (found >= 0 && edge(next, start + found, start + found + item.expected.length) === edge(base, item.from, item.to)) move(item, start + found)
    else left.push(withoutPlace(base, item))
  }
  for (const item of displaced) {
    const { before, after, ...rest } = item
    // An insertion has no original words to find again. The same context
    // can now belong to a different passage, even if it occurs only once.
    // The client can also supply a fresh proposal computed from an
    // acknowledged decision on this text. It has not lost its place.
    if (!item.expected && !continued?.has(item.id)) {
      // Only a complete short note can prove that the original text
      // returned. Truncation can drop one extra UTF-16 unit at a pair.
      if (before.length < CONTEXT - 1 && after.length < CONTEXT - 1 && next === before + after) {
        move(rest, before.length)
      } else left.push(item)
      continue
    }
    const at = once(next, before + item.expected + after)
    // A blank side records a note edge. New paragraphs may extend it,
    // but do not accept part of a longer word or number.
    const from = at + before.length
    const joined = (!before && /\S/.test(next[from - 1] ?? "")) || (!after && /\S/.test(next[from + item.expected.length] ?? ""))
    if (at < 0 || before.length + after.length < 8 || joined) left.push(item)
    else move(rest, from)
  }
  placed.sort((a, b) => a.from - b.from || a.to - b.to)
  // A review keeps at least one character between suggestions, so each stays its own decision.
  const kept: Suggestion[] = []
  for (const item of placed) {
    const last = kept.at(-1)
    if (last && item.from <= last.to) left.push(withoutPlace(next, item))
    else kept.push(item)
  }
  return { suggestions: kept, displaced: left }
}

/** `next` with the chosen suggestions in it, and the review that is left, written for the new text. */
export function acceptSuggestions(next: string, placed: Placed, ids: ReadonlySet<string>): { text: string; changes: TextChange[]; rest: Placed } {
  const changes: TextChange[] = [],
    suggestions: Suggestion[] = []
  let shift = 0
  for (const item of placed.suggestions) {
    if (ids.has(item.id)) {
      changes.push({ from: item.from, to: item.to, insert: item.insert })
      shift += item.insert.length - (item.to - item.from)
    } else suggestions.push({ ...item, from: item.from + shift, to: item.to + shift })
  }
  return { text: applyChanges(next, changes), changes, rest: { suggestions, displaced: placed.displaced } }
}
