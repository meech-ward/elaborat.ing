// One person's open review of a live note, as plain data. No I/O.
import { placeSuggestions, withoutPlace, type Displaced, type Suggestion } from "../../../shared/suggestion-placement"
import { splitsPair } from "../../../shared/sourceText"
import { mergeText, textChanges } from "../../../shared/text-merge"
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

/** A review holds this many, with and without a place in the note together (note_reviews.sql). */
export const MOST = 256

/**
 * Where `text` has words that `stored` does not: typed a moment ago, or in a
 * private draft. An addition right beside them has the same place in `stored`
 * as they will have, and could end up on their other side.
 */
function besideNew(stored: string, text: string): (item: Suggestion) => boolean {
  if (stored === text) return () => false
  let shift = 0
  const added = textChanges(stored, text).flatMap(({ from, to, insert }) => {
    const at = from + shift
    shift += insert.length - (to - from)
    return insert ? [{ from: at, to: at + insert.length }] : []
  })
  return ({ from, to }) => from === to && added.some((words) => words.from <= from && from <= words.to)
}

/** The stored review with what this person changed since `seen`. `waiting` has no place in the stored text, is beside another suggestion or words that are not saved, or is one more than a review holds. */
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
  const unsaved = besideNew(stored.payload.base, local.base)
  const early = new Set(local.suggestions.filter((item) => !before.has(item.id) && unsaved(item)).map(({ id }) => id))
  let suggestions = stored.payload.suggestions.filter((item) => !gone.has(item.id))
  // New words for a stored suggestion take its place. When they have to wait, it stays as it is: others still see it.
  for (const item of [...placed.suggestions].sort((a, b) => Number(before.has(b.id)) - Number(before.has(a.id)))) {
    const others = suggestions.filter((other) => other.id !== item.id)
    if (others.some((other) => item.from <= other.to && other.from <= item.to) || stored.displaced.some((other) => other.id === item.id) ||
      early.has(item.id) || (!before.has(item.id) && others.length + stored.displaced.length >= MOST))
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
 * Words typed in a suggestion that was accepted, or around it, are a change of
 * the accepted words: `continued` finds those in the note. `holds` says whose
 * words a suggestion of this person has in it too.
 */
export function settle(
  seen: Map<string, Words>,
  local: Local,
  stored: Map<string, Item>,
  sent: ReadonlyMap<string, readonly Words[]>,
  decided: ReadonlyMap<string, Decided>,
  holds: ReadonlyMap<string, readonly string[]>,
  text: string,
  continued: (item: Item, accepted: Decided[]) => Displaced | null,
): { seen: Map<string, Words>; local: Local; holds: Map<string, string[]>; continuedIds: Set<string> } {
  const next = new Map(seen),
    held = new Map<string, string[]>(),
    renewed = new Set<string>(),
    continuedIds = new Set<string>(),
    moved: Displaced[] = []
  const each = <T extends Item>(item: T): T[] => {
    const others = holds.get(item.id) ?? [],
      pending = others.filter((id) => stored.has(id)),
      accepted = others.flatMap((id) => (!stored.has(id) && decided.get(id)?.action === "accept" ? [decided.get(id)!] : []))
    const move = (id: string, ends: Decided[]) => {
      const form = continued(item, ends)
      if (form) {
        moved.push({ ...form, id })
        // Only a known deletion at this exact place proves where the
        // author's follow-up belongs. Shorter context can match elsewhere.
        if (!form.expected && !lone(item) && item.expected &&
          ends.some(end => end.expected === item.expected && !end.insert) &&
          text === local.base.slice(0, item.from) + local.base.slice(item.to)) continuedIds.add(id)
      }
      if (pending.length) held.set(id, pending)
      return []
    }
    const stay = (id: string, also: string[] = []) => {
      if (pending.length + also.length) held.set(id, [...pending, ...also])
      return [{ ...item, id }]
    }
    const now = stored.get(item.id),
      before = seen.get(item.id),
      requests = sent.get(item.id) ?? [],
      end = now ? undefined : decided.get(item.id)
    if (!now && !before && !end) return accepted.length ? move(item.id, accepted) : stay(item.id)
    // Stored as this copy knows it, or as it sent it without hearing back: these words are the newest.
    if (now && ((!before && !requests.length) || [...requests, ...(before ? [before] : [])].some((words) => same(words, now)))) return accepted.length ? move(item.id, accepted) : stay(item.id)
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
    const ends = end?.action === "accept" ? [end, ...accepted] : accepted,
      id = crypto.randomUUID()
    // Both have the words they began with. When one is accepted, the other is a change of it.
    return ends.length ? move(id, ends) : stay(id, now ? [item.id] : [])
  }
  const suggestions = local.suggestions.flatMap(each),
    displaced = local.displaced.flatMap(each)
  const here = items(local)
  for (const [id, words] of seen) {
    const now = stored.get(id)
    // Taken away here, but someone put other words in it since: theirs stay, and come back on screen.
    if (!now || renewed.has(id) || (!here.has(id) && !same(now, words))) next.delete(id)
  }
  return { seen: next, continuedIds, local: { base: local.base, suggestions, displaced: [...displaced, ...moved] }, holds: held }
}

/** More would only be a long passage of one repeated character. */
const FORMS = 400
/**
 * `item` as a change of the text with `accepted` in it, for every place where
 * that can have been: in the text the item was written for, or already put
 * into it. It then covers all of `accepted`, so nothing of either is lost.
 */
function changeOf(item: Displaced, accepted: Words): Displaced[] {
  const { before, after, expected, insert } = item,
    text = before + expected + after,
    [from, to] = [before.length, before.length + expected.length],
    found: Displaced[] = []
  for (let at = text.indexOf(accepted.expected, Math.max(0, from - accepted.expected.length)); at >= 0 && at <= to && found.length < FORMS; at = text.indexOf(accepted.expected, at + 1)) {
    const end = at + accepted.expected.length,
      [start, stop] = [Math.min(at, from), Math.max(end, to)]
    found.push({
      ...item,
      before: text.slice(0, start),
      expected: text.slice(start, at) + accepted.insert + text.slice(end, stop),
      insert: text.slice(start, from) + insert + text.slice(to, stop),
      after: text.slice(stop),
    })
    // Past the end there is nothing more to find, also for an addition, which has no text of its own.
    if (at >= text.length) break
  }
  if (before.endsWith(accepted.insert))
    found.push({ ...item, before: before.slice(0, from - accepted.insert.length), expected: accepted.insert + expected, insert: accepted.expected + insert })
  if (after.startsWith(accepted.insert))
    found.push({ ...item, after: after.slice(accepted.insert.length), expected: expected + accepted.insert, insert: insert + accepted.expected })
  return found
}
/** How much of its text a suggestion changes. */
function changed({ expected, insert }: Words): number {
  let start = 0,
    end = 0
  const most = Math.min(expected.length, insert.length)
  while (start < most && expected[start] === insert[start]) start++
  while (end < most - start && expected.at(-1 - end) === insert.at(-1 - end)) end++
  return expected.length + insert.length - 2 * (start + end)
}
/**
 * A suggestion this person changed while others accepted the words it came
 * from, or words it took in: a change of the note with those in it. When the
 * note has other text there by now, it has no place and waits for this person.
 * Null when the note already reads as they want.
 */
export function acceptedForm(item: Item, base: string, accepted: readonly Words[], text: string): Displaced | null {
  const own = lone(item) ? item : withoutPlace(base, item)
  let wide: Displaced = own
  if (!lone(item)) {
    const reach = 64 + accepted.reduce((sum, words) => sum + words.expected.length + words.insert.length, 0)
    wide = { ...own, before: base.slice(Math.max(0, item.from - reach), item.from), after: base.slice(item.to, item.to + reach) }
  }
  const near = (form: Displaced, by: number): Displaced => ({ ...form, before: form.before.slice(-by), after: form.after.slice(0, by) })
  const forms = accepted.reduce((all, words) => all.flatMap((form) => changeOf(form, words)).slice(0, FORMS), [wide])
  for (const by of [32, 16, 8]) {
    const fits = new Map<string, Displaced>()
    for (const wider of forms) {
      const form = near(wider, by),
        place = placeSuggestions(text, [], [form], text, new Set([form.id])).suggestions[0]
      if (place) fits.set(JSON.stringify([place.from, form.expected, form.insert]), form)
    }
    const [form] = fits.values()
    if (form && fits.size === 1) return form.expected === form.insert ? null : form
    if (form) break
  }
  // The one that changes least has the accepted words where this person saw them. Without them it would find a place beside them.
  const [least] = forms.map((form) => ({ form, size: changed(form) })).sort((a, b) => a.size - b.size)
  // Someone else put them in other words, so nobody knows how both go together: in front of its own they keep it from a place.
  if (!least) return { ...own, expected: accepted.map(({ insert }) => insert).join("") + own.expected }
  return least.size ? near(least.form, 32) : null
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

/** What someone wrote in suggestions of others that they may not change: `id` is the one that has the words here, `of` are theirs, as they are stored. */
export type InOthers = { id: string; of: Item[]; change: Words }
/**
 * The person's own words in others' suggestions, told apart from the words of
 * those who made them. `seen` is the stored review as this copy knows it.
 */
export function inOthers(record: ReviewRow | null, seen: ReadonlyMap<string, Words>, local: Local, userId: string): InOthers[] {
  if (record?.status !== "open") return []
  const here = items(local)
  const touched = [...items({ suggestions: record.payload.suggestions, displaced: record.displaced }).values()].filter(({ id }) => {
    const known = seen.get(id),
      now = here.get(id)
    return known && authorOf(record, id) !== userId && !(now && same(now, known))
  })
  if (!touched.length) return []
  // The review as the others see it, in the text here.
  const clean = shownReview(record, local.base, new Map(), { base: local.base, suggestions: [], displaced: [] }),
    theirs = items(clean),
    left = new Map(touched.map(({ id }) => [id, theirs.get(id)!]))
  const found: InOthers[] = []
  for (const item of local.suggestions) {
    const of = [...left.values()].filter((other) => other && (other.id === item.id || (!lone(other) && !here.has(other.id) && other.from <= item.to && item.from <= other.to)))
    if (!of.length) continue
    for (const { id } of of) left.delete(id)
    // Their words around it, in the text this one replaces.
    let before = "",
      at = item.from
    for (const other of of)
      if (!lone(other)) {
        before += local.base.slice(at, other.from) + other.insert
        at = other.to
      }
    before += local.base.slice(at, item.to)
    let head = 0,
      tail = 0
    const most = Math.min(before.length, item.insert.length)
    while (head < most && before[head] === item.insert[head]) head++
    while (tail < most - head && before.at(-1 - tail) === item.insert.at(-1 - tail)) tail++
    while (head && splitsPair(before, head)) head--
    while (tail && splitsPair(before, before.length - tail)) tail--
    found.push({ id: item.id, of, change: { expected: before.slice(head, before.length - tail), insert: item.insert.slice(head, item.insert.length - tail) } })
  }
  return found
}
