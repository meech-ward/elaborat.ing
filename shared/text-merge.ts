/**
 * Put two people's changes to one text together. Both sides are compared with
 * the text they started from, so nothing here needs a server or a document
 * history. The app, the live-notes function and the MCP server all use it.
 */

/** A replacement of `before.slice(from, to)`. Lists of them are in order and never overlap. */
export type TextChange = { from: number; to: number; insert: string }
/** A replacement that names the text it replaces. */
export type TextEdit = TextChange & { expected: string }
/** A passage both sides changed. `from` and `to` are its place in `theirs`. */
export type Clash = { from: number; to: number; base: string; mine: string; theirs: string }
/** `changes` turn `theirs` into `text`: every change of mine that does not clash. */
export type Merge = { text: string; changes: TextChange[]; clashes: Clash[] }

const LINES = /[^\n]*\n|[^\n]+$/g
/** A word, one kind of space, one line end, or a mark and its repeats, such as --- and ##. */
const WORDS = /\r\n|[\r\n]|[^\S\r\n]+|[\p{L}\p{M}\p{N}_]+|([^\s\p{L}\p{M}\p{N}_])\1*/gu
const HAS_WORD = /[\p{L}\p{N}]/u
/** These bound the work on two unrelated texts. Past them, a passage that differs counts as one change. */
const MAX_ROUNDS = 8
const MAX_WORDS_TEXT = 262_144
const MAX_PAIRS = 250_000

type Mark = { a: number; b: number }

/**
 * The lines or words that surely stayed: those found once on each side, in the
 * same order on both. Repeated ones and blank lines are no landmarks: pairing
 * one with the wrong copy would make the text between them look removed in one
 * place and added in another, and a merge could then hold it twice.
 */
function landmarks(before: string[], after: string[]): Mark[] {
  const pieces = new Map<string, Mark>()
  before.forEach((piece, a) => {
    if (HAS_WORD.test(piece)) pieces.set(piece, { a: pieces.has(piece) ? -1 : a, b: -1 })
  })
  after.forEach((piece, b) => {
    const found = pieces.get(piece)
    if (found) found.b = found.b === -1 ? b : -2
  })
  // The longest run of them that is in order on both sides.
  type Link = Mark & { previous: Link | null }
  const ends: Link[] = []
  for (const { a, b } of pieces.values()) {
    if (a < 0 || b < 0) continue
    let low = 0,
      high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (ends[middle].b < b) low = middle + 1
      else high = middle
    }
    ends[low] = { a, b, previous: low ? ends[low - 1] : null }
  }
  const found: Mark[] = []
  for (let link = ends.at(-1) ?? null; link; link = link.previous) found.push(link)
  return found.reverse()
}

/** The best pairing of two short lists without landmarks: most words first, then line ends, then spaces and marks. */
function pairs(before: string[], after: string[]): Mark[] {
  const width = after.length + 1,
    score = new Uint32Array((before.length + 1) * width)
  for (let a = before.length - 1; a >= 0; a--) {
    const weight = HAS_WORD.test(before[a]) ? 1_000 : before[a].includes('\n') ? 10 : 1
    for (let b = after.length - 1, at = a * width + b; b >= 0; b--, at--) {
      score[at] = before[a] === after[b] ? score[at + width + 1] + weight : Math.max(score[at + width], score[at + 1])
    }
  }
  const found: Mark[] = []
  for (let a = 0, b = 0; a < before.length && b < after.length;) {
    if (before[a] === after[b]) found.push({ a: a++, b: b++ })
    else if (score[(a + 1) * width + b] >= score[a * width + b + 1]) a++
    else b++
  }
  return found
}

/** Add to `found` what changed between two lists of lines or words, the first of which starts at `offset`. */
function compare(before: string[], after: string[], offset: number, inWords: boolean, round: number, found: TextChange[]): void {
  let head = 0,
    tail = 0
  while (head < before.length && head < after.length && before[head] === after[head]) offset += before[head++].length
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  const removed = before.slice(head, before.length - tail),
    added = after.slice(head, after.length - tail)
  let marks = removed.length && added.length && round < MAX_ROUNDS ? landmarks(removed, added) : []
  if (!marks.length && inWords && removed.length * added.length <= MAX_PAIRS) marks = pairs(removed, added)
  if (!marks.length) {
    const old = removed.join(''),
      text = added.join('')
    if (old && text && !inWords && old.length + text.length <= MAX_WORDS_TEXT)
      compare(old.match(WORDS) ?? [], text.match(WORDS) ?? [], offset, true, 0, found)
    else if (old || text) found.push({ from: offset, to: offset + old.length, insert: text })
    return
  }
  let a = 0,
    b = 0
  for (const mark of [...marks, { a: removed.length, b: added.length }]) {
    const passage = removed.slice(a, mark.a)
    compare(passage, added.slice(b, mark.b), offset, inWords, round + 1, found)
    for (const piece of passage) offset += piece.length
    offset += removed[mark.a]?.length ?? 0
    a = mark.a + 1
    b = mark.b + 1
  }
}

/** The changes that turn `before` into `after`. */
export function textChanges(before: string, after: string): TextChange[] {
  if (before === after) return []
  const found: TextChange[] = [],
    changes: TextChange[] = [],
    size = ({ from, to, insert }: TextChange) => Math.max(to - from, insert.length)
  compare(before.match(LINES) ?? [], after.match(LINES) ?? [], 0, false, 0, found)
  // The spaces and few words a rewritten sentence happens to keep do not hold its changes apart.
  for (let change of found) {
    for (let last = changes.at(-1); last; last = changes.at(-1)) {
      const kept = before.slice(last.to, change.from),
        removing = Number(last.to > last.from) + Number(change.to > change.from)
      if (!removing || kept.includes('\n') || (HAS_WORD.test(kept) && (removing < 2 || kept.length > Math.min(size(last), size(change))))) break
      changes.pop()
      change = { from: last.from, to: change.to, insert: last.insert + kept + change.insert }
    }
    changes.push(change)
  }
  return changes
}

export function applyChanges(text: string, changes: readonly TextChange[]): string {
  let result = '',
    at = 0
  for (const change of changes) {
    result += text.slice(at, change.from) + change.insert
    at = change.to
  }
  return result + text.slice(at)
}

/** Where an insertion stands among others at its place: whole lines above, words in the line, new lines below. */
export const insertionRank = (insert: string, lineStart: boolean) =>
  /^\r?\n/.test(insert) ? 2 : lineStart && insert.endsWith('\n') ? 0 : 1
const grown = ({ from, to, insert }: TextChange) => insert.length - (to - from)
const within = (change: TextChange, region: { from: number; to: number }) =>
  (change.from < region.to && region.from < change.to) || (change.from === change.to && change.from > region.from && change.from < region.to)

/**
 * `mine` and `theirs` were both written from `base`. The text with both sides'
 * changes. Where both changed one passage, `text` keeps theirs and `clashes`
 * holds both, for a person to settle; code that cannot ask must treat any clash
 * as a conflict. The same change on both sides counts once. Text both added at
 * one place is kept from both: words stay in their line, and theirs goes first.
 */
export function mergeText(base: string, mine: string, theirs: string): Merge {
  const own = textChanges(base, mine),
    other = textChanges(base, theirs)
  const changes: TextChange[] = [],
    clashes: Clash[] = []
  let i = 0,
    o = 0,
    shift = 0
  while (i < own.length) {
    const y = own[i],
      x = other[o]
    if (x && x.from === y.from && x.to === y.to) {
      const from = x.from + shift,
        to = from + x.insert.length
      shift += grown(x)
      o++
      i++
      if (x.insert === y.insert) continue
      const lineStart = x.from === 0 || base[x.from - 1] === '\n',
        first = insertionRank(y.insert, lineStart) < insertionRank(x.insert, lineStart)
      if (x.from === x.to) changes.push({ from: first ? from : to, to: first ? from : to, insert: y.insert })
      else clashes.push({ from, to, base: base.slice(x.from, x.to), mine: y.insert, theirs: x.insert })
    } else if (x && x.to <= y.from) {
      shift += grown(x)
      o++
    } else if (!x || y.to <= x.from) {
      changes.push({ from: y.from + shift, to: y.to + shift, insert: y.insert })
      i++
    } else {
      // Everything either side changed in the overlapping passage belongs to one clash.
      const region = { from: Math.min(x.from, y.from), to: Math.max(x.to, y.to) },
        startMine = i,
        startTheirs = o
      for (let more = true; more;) {
        more = false
        for (; own[i] && within(own[i], region); i++) {
          region.to = Math.max(region.to, own[i].to)
          more = true
        }
        for (; other[o] && within(other[o], region); o++) {
          region.to = Math.max(region.to, other[o].to)
          more = true
        }
      }
      const passage = base.slice(region.from, region.to)
      const side = (list: TextChange[]) =>
        applyChanges(
          passage,
          list.map((change) => ({ from: change.from - region.from, to: change.to - region.from, insert: change.insert })),
        )
      const mineText = side(own.slice(startMine, i)),
        theirText = side(other.slice(startTheirs, o)),
        from = region.from + shift
      for (const change of other.slice(startTheirs, o)) shift += grown(change)
      if (mineText !== theirText) clashes.push({ from, to: from + theirText.length, base: passage, mine: mineText, theirs: theirText })
    }
  }
  return { text: applyChanges(theirs, changes), changes, clashes }
}

/** Where the passages an agent names stand now, in order. Each must occur exactly once, so it may have moved but not changed. */
export function findLiveEdits(source: string, edits: readonly { expected: string; insert: string }[]): TextEdit[] {
  if (!edits.length || edits.length > 64) throw new Error('Provide between 1 and 64 passage edits.')
  const found = edits.map(({ expected, insert }) => {
    if (!expected) {
      if (source !== '' || edits.length !== 1) throw new Error('Anchor an insertion to a nonempty passage.')
      return { from: 0, to: 0, expected, insert }
    }
    const from = source.indexOf(expected)
    if (from < 0 || source.indexOf(expected, from + 1) >= 0)
      throw new Error('The passage changed or appears more than once. Read again and include more context.')
    return { from, to: from + expected.length, expected, insert }
  })
  found.sort((a, b) => a.from - b.from)
  if (found.some((edit, index) => index > 0 && edit.from < found[index - 1].to)) throw new Error('Two of these passages overlap. Send them as one.')
  return found
}
