/**
 * What others changed in a note since this person last looked at it. It is
 * kept as the places in the shared text that others changed, each with the
 * words that were there when the person looked. What the person writes
 * themselves, on any device, counts as seen. No Yjs and no storage here.
 */
import { applyChanges, textChanges, type TextChange } from "../../../shared/text-merge"

/**
 * Someone who wrote in the note. `name` is as it is shown: "Ana", or "Claude,
 * for Ana". `unsure`: it was one of several, and the name says "You or Ana".
 */
export type Author = { key: string; name: string; short: string; unsure?: true }
/** `me`, someone else, or null when nobody can tell any more. */
export type By = Author | "me" | null
/** `now.slice(from, to)` stands where `removed` stood. */
export type Hunk = { id: number; from: number; to: number; removed: string; by: Author[]; at: number; whole?: string; waiting?: boolean }
/**
 * One change of the shared text. `whole`: most of the note was changed at once,
 * and what that was. `waiting`: the person has not taken it in, so it is not on their screen.
 */
export type Arrived = { by: By; at: number; whole?: string; waiting?: boolean }

/** `same` stands in both, `gone` is what went and `came` what is new. */
export type Part = { kind: "same" | "gone" | "came"; text: string }
export type Passage = {
  id: number
  /** Its place in the shared text. */
  from: number
  to: number
  /** Nobody known: someone. */
  by: Author[]
  at: number
  /** For the first hundred only. */
  parts: Part[]
  waiting: boolean
  /** Most of the note was changed at once: what that was, and how many lines are others now, came and went. */
  whole?: { label: string; changed: number; came: number; went: number }
}

const LINES = (text: string) => (text ? text.split("\n").length - Number(text.endsWith("\n")) : 0)
/** A line that begins a passage of its own: a list item, a heading, a table's row. */
const OWN_LINE = /^[ \t]*(?:[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|\|)/
/** The passage around `from` to `to`: its paragraph, list item, heading or row. */
function passageAt(text: string, from: number, to: number): { from: number; to: number } {
  const lineStart = (at: number) => text.lastIndexOf("\n", at - 1) + 1
  const lineEnd = (at: number) => {
    const end = text.indexOf("\n", at)
    return end < 0 ? text.length : end
  }
  let start = lineStart(from),
    // Lines that were added whole end before the next line, not in it.
    end = lineEnd(to > from && text[to - 1] === "\n" ? to - 1 : to)
  while (start > 0) {
    const line = text.slice(start, lineEnd(start)),
      above = lineStart(start - 1)
    if (!line.trim() || OWN_LINE.test(line) || !text.slice(above, start - 1).trim()) break
    start = above
  }
  while (end < text.length) {
    const below = text.slice(end + 1, lineEnd(end + 1))
    if (!text.slice(lineStart(end), end).trim() || !below.trim() || OWN_LINE.test(below)) break
    end = lineEnd(end + 1)
  }
  return { from: start, to: end }
}

/** The lines these changes are in, by what became of them. */
function linesOf(text: string, hunks: readonly Hunk[]): { changed: number; came: number; went: number } {
  const lines = { changed: 0, came: 0, went: 0 }
  let before: Hunk | null = null
  for (const hunk of hunks) {
    const { from, to, removed } = hunk,
      parts = [text.slice(from, to), removed]
    let [now, then] = parts.map((part) => part.split("\n").length)
    // Whole lines are those lines. Anything else is a change in a line that was there, which can be the one of the change before.
    const whole =
      ((!from || text[from - 1] === "\n") && parts.every((part) => !part || part.endsWith("\n"))) ||
      ((to === text.length || text[to] === "\n") && parts.every((part) => !part || part.startsWith("\n")))
    if (whole || (before && !text.slice(before.to, from).includes("\n"))) {
      now--
      then--
    }
    before = whole ? null : hunk
    lines.changed += Math.min(now, then)
    lines.came += Math.max(0, now - then)
    lines.went += Math.max(0, then - now)
  }
  return lines
}

/** So much of a note changed at once is one change, not one for each passage. */
const WHOLE_LINES = 20
const WHOLE_SHARE = 0.5
/** What a change of the whole note is called, or undefined for an ordinary one. */
export function wholeLabel(before: string, changes: readonly TextChange[], label: string): string | undefined {
  if (/^(?:Restored|Undid) version \d+$/.test(label)) return label
  let lines = 0
  for (const { from, to, insert } of changes) lines += Math.max(LINES(insert), LINES(before.slice(from, to)))
  return changes.length > 1 && lines >= WHOLE_LINES && lines >= LINES(before) * WHOLE_SHARE ? "Changed most of the note" : undefined
}

export class Unseen {
  /** In order, apart from each other, with offsets into `text`. */
  hunks: Hunk[] = []
  private next = 1
  constructor(
    /** The shared text as this device knows it. */
    public text: string,
    hunks: readonly Hunk[] = [],
  ) {
    this.hunks = hunks.map((hunk) => ({ ...hunk }))
    this.next = Math.max(0, ...hunks.map(({ id }) => id)) + 1
  }

  /** The text as the person has seen it. */
  seen(): string {
    return applyChanges(this.text, this.hunks.map(({ from, to, removed }) => ({ from, to, insert: removed })))
  }
  /** Everything on the screen now has been seen. */
  look() {
    this.hunks = this.hunks.filter(({ waiting }) => waiting)
  }
  /** What waited is on the screen. */
  takenIn() {
    for (const hunk of this.hunks) delete hunk.waiting
  }
  copy() {
    return new Unseen(this.text, this.hunks)
  }
  /** `changes` have offsets into `text`, and make `after` of it. */
  apply(changes: readonly TextChange[], after: string, arrived: Arrived) {
    // Only what differs, however much was sent as one change.
    const smallest = changes.flatMap(({ from, to, insert }) =>
      from === to || !insert ? [{ from, to, insert }] : textChanges(this.text.slice(from, to), insert).map((change) => ({ ...change, from: change.from + from, to: change.to + from })),
    )
    for (const change of smallest.sort((a, b) => b.from - a.from || b.to - a.to)) {
      if (arrived.by === "me") this.own(change)
      else this.theirs(change, { ...arrived, by: arrived.by })
    }
    this.text = after
    this.hunks = this.hunks.filter(({ from, to, removed }) => after.slice(from, to) !== removed)
  }

  /** Text this person took out or put in is the same before and after for them. */
  private own({ from, to, insert }: TextChange) {
    const by = insert.length - (to - from)
    this.hunks = this.hunks.flatMap((hunk) => {
      if (hunk.to <= from) return [hunk]
      if (hunk.from >= to) return [{ ...hunk, from: hunk.from + by, to: hunk.to + by }]
      // Their words that were deleted here are dealt with. What stands around that is still theirs.
      const pieces = [
        { from: hunk.from, to: Math.min(hunk.to, from) },
        { from: Math.max(hunk.from, to) + by, to: hunk.to + by },
      ].filter((piece) => piece.to > piece.from)
      return pieces.map((piece, index) => ({ ...hunk, ...piece, removed: index ? "" : hunk.removed, id: index ? this.next++ : hunk.id }))
    })
  }
  private theirs({ from, to, insert }: TextChange, { by, at, whole, waiting }: Omit<Arrived, "by"> & { by: Author | null }) {
    const by_ = insert.length - (to - from)
    const before = this.hunks.filter((hunk) => hunk.to < from),
      after = this.hunks.filter((hunk) => hunk.from > to),
      // What they took in is on their screen: it does not wait again with what is new in it.
      met = this.hunks
        .filter((hunk) => hunk.to >= from && hunk.from <= to)
        .map((hunk) => (waiting && !hunk.waiting ? { ...hunk, removed: this.text.slice(hunk.from, hunk.to), by: [], whole: undefined } : hunk))
    const start = Math.min(from, met[0]?.from ?? from),
      end = Math.max(to, met.at(-1)?.to ?? to)
    let removed = "",
      place = start
    for (const hunk of met) {
      removed += this.text.slice(place, hunk.from) + hunk.removed
      place = hunk.to
    }
    removed += this.text.slice(place, end)
    const authors = [...met.flatMap((hunk) => hunk.by), ...(by ? [by] : [])]
    const kept = whole ?? met.find((hunk) => hunk.whole)?.whole
    this.hunks = [
      ...before,
      {
        id: met[0]?.id ?? this.next++,
        from: start,
        to: end + by_,
        removed,
        by: authors.filter((author, index) => authors.findIndex(({ key }) => key === author.key) === index),
        at: Math.max(at, ...met.map((hunk) => hunk.at)),
        ...(kept ? { whole: kept } : {}),
        ...(waiting || met.some((hunk) => hunk.waiting) ? { waiting: true } : {}),
      },
      ...after.map((hunk) => ({ ...hunk, from: hunk.from + by_, to: hunk.to + by_ })),
    ]
  }

  /** One for each passage that others changed, in the order of the note. */
  passages(): Passage[] {
    const { text } = this,
      found: { from: number; to: number; hunks: Hunk[] }[] = [],
      wholes = new Map<string, Hunk[]>()
    for (const hunk of this.hunks) {
      if (hunk.whole) {
        wholes.set(hunk.whole, [...(wholes.get(hunk.whole) ?? []), hunk])
        continue
      }
      // A new paragraph comes with the empty line above it, which belongs to neither.
      const above = /^[\r\n]+(?=[^\r\n])/.exec(text.slice(hunk.from, hunk.to))?.[0].length ?? 0,
        place = passageAt(text, hunk.from + above, hunk.to),
        last = found.at(-1)
      if (last && place.from <= last.to) {
        last.to = Math.max(last.to, place.to)
        last.hunks.push(hunk)
      } else found.push({ ...place, hunks: [hunk] })
    }
    const authors = (hunks: Hunk[]) => {
      const everyone = hunks.flatMap(({ by }) => by),
        known = everyone.filter(({ unsure }) => !unsure),
        all = known.length ? known : everyone
      return all.filter((author, index) => all.findIndex(({ key }) => key === author.key) === index)
    }
    const about = (hunks: Hunk[]) => ({ id: hunks[0].id, by: authors(hunks), at: Math.max(...hunks.map(({ at }) => at)), waiting: hunks.some(({ waiting }) => waiting) })
    return [
      ...[...wholes].map(([label, hunks]) => ({
        ...about(hunks),
        from: hunks[0].from,
        to: hunks[0].to,
        parts: [],
        whole: { label, ...linesOf(text, hunks) },
      })),
      ...found.map(({ from, to, hunks: all }, index) => {
        // Of a passage that waits only what is not on the screen yet.
        const waiting = all.filter((hunk) => hunk.waiting),
          hunks = waiting.length ? waiting : all
        return { ...about(hunks), from: hunks[0].from, to: hunks.at(-1)!.to, parts: index < PASSAGES ? partsOf(text, { from, to }, hunks) : [] }
      }),
    ].sort((a, b) => a.from - b.from)
  }
}

/** So many passages are listed. For more there is the version history. */
export const PASSAGES = 100
/** Unchanged words around a change that are shown with it. */
const AROUND = 60
/** So much of one passage is shown. The note has the rest. */
const SHOWN = 700
function partsOf(text: string, { from, to }: { from: number; to: number }, hunks: Hunk[]): Part[] {
  const parts: Part[] = []
  const first = hunks[0].from
  const add = (kind: Part["kind"], words: string) => {
    if (!words) return
    const last = parts.at(-1)
    if (last?.kind === kind) last.text += words
    else parts.push({ kind, text: words })
  }
  let at = Math.min(from, first)
  for (const hunk of hunks) {
    add("same", text.slice(at, hunk.from))
    const came = text.slice(hunk.from, hunk.to)
    // Only the words that differ, also when the change came as a whole passage.
    let place = 0
    for (const change of textChanges(hunk.removed, came)) {
      add("same", hunk.removed.slice(place, change.from))
      add("gone", hunk.removed.slice(change.from, change.to))
      add("came", change.insert)
      place = change.to
    }
    add("same", hunk.removed.slice(place))
    at = hunk.to
  }
  add("same", text.slice(at, to))
  let left = SHOWN
  const shown: Part[] = []
  parts.forEach((part, index) => {
    if (left <= 0) return
    let words = part.text
    if (part.kind === "same") {
      const start = index === 0,
        last = index === parts.length - 1
      if (start && words.length > AROUND) words = `…${words.slice(-AROUND)}`
      else if (last && words.length > AROUND) words = `${words.slice(0, AROUND)}…`
      else if (words.length > 2 * AROUND) words = `${words.slice(0, AROUND)} … ${words.slice(-AROUND)}`
    }
    if (words.length > left) words = `${words.slice(0, left)}…`
    left -= words.length
    shown.push({ kind: part.kind, text: words })
  })
  return shown
}
