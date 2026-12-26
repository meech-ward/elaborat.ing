// One person's open review of a live note, as plain data. No I/O.
import { placeSuggestions, withoutPlace, type Displaced, type Suggestion } from "../../../shared/suggestion-placement"
import { mergeText } from "../../../shared/text-merge"
import type { ReviewProvenance } from "./review"

/** The stored review: a row of `note_reviews`, as far as this needs it. */
export type ReviewRow = {
  id: string
  version: number
  status: "open" | "closed"
  base_version: number
  payload: { base: string; suggestions: Suggestion[]; provenance?: ReviewProvenance }
  displaced: Displaced[]
  /** One that is not in here is by who began the review. */
  suggestion_authors: Record<string, string | null>
  created_by: string | null
}
/** Who made a stored suggestion. */
export const authorOf = (review: Pick<ReviewRow, "suggestion_authors" | "created_by">, id: string) =>
  id in review.suggestion_authors ? review.suggestion_authors[id]! : review.created_by

export type Item = Suggestion | Displaced
export type Local = { base: string; suggestions: Suggestion[]; displaced: Displaced[] }
export const items = (of: { suggestions: Suggestion[]; displaced: Displaced[] }) =>
  new Map<string, Item>([...of.suggestions, ...of.displaced].map((item) => [item.id, item]))
/** What of a suggestion a person wrote or chose, without its place. */
export type Words = { expected: string; insert: string }
export const same = (a: Words, b: Words) => a.expected === b.expected && a.insert === b.insert
const lone = (item: Item): item is Displaced => "before" in item
/** Without its links to an imported file's comments. Those stay with the stored suggestion, which `storedReview` adds again. */
const bare = <T extends Item>(item: T): T => {
  const own = { ...item }
  delete own.sourceIds
  delete own.edited
  return own
}

/** What was added, reworded and taken out between two states of a review. */
export function difference(before: ReadonlyMap<string, Words>, after: ReadonlyMap<string, Item>) {
  const written = [...after.values()].filter((item) => {
    const old = before.get(item.id)
    return !old || !same(old, item)
  })
  return { written, removed: [...before.keys()].filter((id) => !after.has(id)) }
}

/** The stored review with what this person changed since `seen`. `waiting` has no place in the stored text, or is beside another suggestion. */
export function storedReview(
  seen: ReadonlyMap<string, Words>,
  local: Local,
  stored: Pick<ReviewRow, "payload" | "displaced">,
  mayChange: (id: string) => boolean = () => true,
): { suggestions: Suggestion[]; waiting: Item[]; changed: boolean } {
  const all = difference(seen, items(local)),
    held = all.written.filter((item) => !mayChange(item.id))
  const written = all.written.filter((item) => mayChange(item.id)),
    removed = all.removed.filter(mayChange)
  const placed = placeSuggestions(
    local.base,
    written.filter((item): item is Suggestion => !lone(item)),
    written.filter(lone),
    stored.payload.base,
  )
  const gone = new Set(removed),
    before = new Map(stored.payload.suggestions.map((item) => [item.id, item])),
    waiting: Item[] = [...held, ...written.filter((item) => placed.displaced.some((lost) => lost.id === item.id))]
  let suggestions = stored.payload.suggestions.filter((item) => !gone.has(item.id))
  // New words for a stored suggestion take its place. When they have to wait, it stays as it is: others still see it.
  for (const item of [...placed.suggestions].sort((a, b) => Number(before.has(b.id)) - Number(before.has(a.id)))) {
    const others = suggestions.filter((other) => other.id !== item.id)
    if (others.some((other) => item.from <= other.to && other.from <= item.to) || stored.displaced.some((other) => other.id === item.id))
      waiting.push(items(local).get(item.id)!)
    else {
      const { sourceIds } = before.get(item.id) ?? {}
      suggestions = [...others, sourceIds ? { ...item, sourceIds, edited: true } : item]
    }
  }
  suggestions.sort((a, b) => a.from - b.from || a.to - b.to)
  return { suggestions, waiting, changed: JSON.stringify(suggestions) !== JSON.stringify(stored.payload.suggestions) }
}

/** The words this person started from, when that is certain. Of several requests without an answer nobody knows which arrived. */
export const startedFrom = (seen: Words | undefined, sent: readonly Words[] = []) => seen ?? (sent.length === 1 ? sent[0] : undefined)

/** What was decided about a suggestion, and the words it had then. */
export type Decided = Words & { id: string; action: "accept" | "reject" }
/**
 * What others did to suggestions since this copy took the review in, before
 * this person's own changes are told apart. One that was decided is gone. One
 * both reworded holds both changes. Where that is impossible, this person's
 * words become a suggestion of their own, so neither version is overwritten.
 * Words typed in a suggestion that was accepted are a change of the accepted
 * words: `continued` finds those in the note.
 */
export function settle(
  seen: Map<string, Words>,
  local: Local,
  stored: Map<string, Item>,
  sent: ReadonlyMap<string, readonly Words[]>,
  decided: ReadonlyMap<string, Decided>,
  continued: (item: Item, accepted: Decided) => Displaced,
): { seen: Map<string, Words>; local: Local } {
  const next = new Map(seen),
    renewed = new Set<string>(),
    moved: Displaced[] = []
  const each = <T extends Item>(item: T): T[] => {
    const now = stored.get(item.id),
      before = seen.get(item.id),
      requests = sent.get(item.id) ?? [],
      end = now ? undefined : decided.get(item.id)
    if (!now && !before && !end) return [item]
    // Stored as this copy knows it, or as it sent it without hearing back: these words are the newest.
    if (now && ((!before && !requests.length) || [...requests, ...(before ? [before] : [])].some((words) => same(words, now)))) return [item]
    const was = startedFrom(before, requests)
    // It arrived, though no answer said so, and someone wrote more around it: all of these words are in theirs.
    const theirs = now ?? end,
      inside = theirs && item.insert && requests.some((words) => same(words, item)) && theirs.expected.includes(item.expected) && theirs.insert.includes(item.insert)
    // Not touched here since: the stored words count. Marked as known, so it is not sent again.
    if ((was && same(item, was)) || (end && same(item, end)) || inside) {
      if (now) next.set(item.id, item)
      return now ? [item] : []
    }
    const both = now && was && was.expected === now.expected && was.expected === item.expected ? mergeText(was.insert, item.insert, now.insert) : null
    if (both && !both.clashes.length) {
      next.set(item.id, now!)
      return [{ ...item, insert: both.text }]
    }
    renewed.add(item.id)
    if (end?.action === "accept") {
      moved.push(continued(item, end))
      return []
    }
    return [{ ...item, id: crypto.randomUUID() }]
  }
  const suggestions = local.suggestions.flatMap(each),
    displaced = local.displaced.flatMap(each)
  const here = items(local)
  for (const [id, words] of seen) {
    const now = stored.get(id)
    // Taken away here, but someone put other words in it since: theirs stay, and come back on screen.
    if (!now || renewed.has(id) || (!here.has(id) && !same(now, words))) next.delete(id)
  }
  return { seen: next, local: { base: local.base, suggestions, displaced: [...displaced, ...moved] } }
}

/** A suggestion this person went on typing in when it was accepted: a change of the accepted words, looked for beside `places`. */
export function acceptedForm(item: Item, accepted: Words, places: readonly Pick<Displaced, "before" | "after">[], text: string): Displaced {
  const rest = lone(item) ? item : withoutPlace("", item)
  const form = ({ before, after }: Pick<Displaced, "before" | "after">, near: number): Displaced => ({
    ...rest,
    id: crypto.randomUUID(),
    expected: accepted.insert,
    insert: item.insert,
    before: before.slice(-near),
    after: after.slice(0, near),
  })
  for (const near of [32, 16, 8])
    for (const place of places) {
      const found = form(place, near)
      if (placeSuggestions(text, [], [found], text).suggestions.length) return found
    }
  return form(places[0]!, 32)
}

/** The stored review on this person's text, with what they changed since `sent` still in it. */
export function shownReview(stored: ReviewRow | null, base: string, sent: ReadonlyMap<string, Words>, local: Local): Local {
  const from = stored?.status === "open" ? stored : null
  const placed = from
    ? placeSuggestions(from.payload.base, from.payload.suggestions.map(bare), from.displaced.map(bare), base)
    : { suggestions: [], displaced: [] }
  const { written, removed } = difference(sent, items(local)),
    over = new Set([...written.map((item) => item.id), ...removed])
  const keep = {
    suggestions: placed.suggestions.filter((item) => !over.has(item.id)),
    displaced: placed.displaced.filter((item) => !over.has(item.id)),
  }
  const own = placeSuggestions(
    local.base,
    written.filter((item): item is Suggestion => !lone(item)),
    written.filter(lone),
    base,
  )
  // Placing both lists again in the same text settles any that now touch.
  const all = [...keep.suggestions, ...own.suggestions].sort((a, b) => a.from - b.from || a.to - b.to)
  const together = placeSuggestions(base, all, [], base)
  return { base, suggestions: together.suggestions, displaced: [...keep.displaced, ...own.displaced, ...together.displaced] }
}
