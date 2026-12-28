/**
 * Whose the changes between two texts of a note are, when they did not come one
 * by one. The live text knows who wrote each word that stands in it, but not who
 * took a word out, and nothing about what was written before it was started
 * again. For that there are the versions in between, each with its authors. What
 * still nobody can tell is said as it is: "You or Ana". No Yjs and no network here.
 */
import { textChanges, type TextChange } from "../../../shared/text-merge"
import { wholeLabel, type Arrived, type Author, type By, type Unseen } from "./sinceLooked"

export type Known = Exclude<By, null>
/** The text after one stretch of work, and everyone who wrote in that stretch. Nobody: it is not known. `partly`: there can be others. */
export type Step = { text: string; who: readonly Known[]; at: number; label: string; partly?: boolean }
/** Pieces of the last text in order, with the writer of each where the live text knows it. */
export type Run = { from: number; to: number; by: Known | undefined }
type Theirs = { change: TextChange; by: Author | null; at: number; whole?: string }
export type Moved = {
  after: string
  /** In order, with offsets into the text before. */
  theirs: Theirs[]
  /** With offsets into the text that has the others' changes. */
  mine: TextChange[]
  at: number
  /** False when more versions could say more. */
  sure: boolean
}

const keyOf = (by: Known) => (by === "me" ? by : by.key)
export const distinct = (all: readonly Known[]) => all.filter((by, index) => all.findIndex((other) => keyOf(other) === keyOf(by)) === index)
/** One of these did it. */
function oneOf(who: readonly Known[]): Author | null {
  if (!who.length || who.length > 3) return null
  const me = who.includes("me"),
    others = who.filter((by) => by !== "me")
  const say = (part: "name" | "short") => [...(me ? ["You"] : []), ...others.map((by) => by[part])].join(" or ")
  return { key: `?${who.map(keyOf).join()}`, name: say("name"), short: say("short"), unsure: true }
}

type Piece = { size: number; old: number | null; step: number }
type Part = { from: number; to: number; step: number }
/** What went from the first text and what came into the last, with the step in which it did. */
function trace(before: string, steps: readonly Step[]) {
  let pieces: Piece[] = [{ size: before.length, old: 0, step: 0 }],
    text = before
  const gone: Part[] = []
  steps.forEach((step, index) => {
    const next: Piece[] = [],
      left = pieces.values()
    let piece: Piece | undefined = left.next().value,
      at = 0
    const take = (size: number, each: (piece: Piece) => void) => {
      while (size > 0 && piece) {
        const part = { ...piece, size: Math.min(size, piece.size) }
        each(part)
        size -= part.size
        piece = part.size === piece.size ? left.next().value : { ...piece, size: piece.size - part.size, old: piece.old === null ? null : piece.old + part.size }
      }
    }
    for (const { from, to, insert } of textChanges(text, step.text)) {
      take(from - at, (part) => next.push(part))
      take(to - from, ({ old, size }) => void (old !== null && gone.push({ from: old, to: old + size, step: index })))
      if (insert) next.push({ size: insert.length, old: null, step: index })
      at = to
    }
    take(Infinity, (part) => next.push(part))
    pieces = next
    text = step.text
  })
  gone.sort((a, b) => a.from - b.from)
  const edits: { from: number; to: number; gone: Part[]; came: Part[] }[] = []
  let old = 0,
    now = 0,
    came: Part[] = []
  for (const piece of [...pieces, { size: 0, old: before.length, step: 0 }]) {
    if (piece.old === null) came.push({ from: now, to: now + piece.size, step: piece.step })
    else {
      const from = old
      if (piece.old > from || came.length) edits.push({ from, to: piece.old, gone: gone.filter((part) => part.from >= from && part.to <= piece.old!), came })
      old = piece.old + piece.size
      came = []
    }
    now += piece.size
  }
  return edits
}

/** The changes from `before` over each of `steps`. `runs` are of the last one's text. */
export function whoChanged(before: string, steps: readonly Step[], runs: readonly Run[]): Moved {
  const after = steps.at(-1)?.text ?? before,
    theirs: Theirs[] = [],
    mine: TextChange[] = [],
    // For the question whether most of the note was changed.
    passages: TextChange[] = []
  const alone = ({ step }: Part) => (steps[step].who.length === 1 ? steps[step].who[0] : undefined)
  // Versions could say who it was.
  const vague = ({ step }: Part) => !steps[step].who.length || steps[step].partly
  let sure = true,
    shift = 0,
    run = 0
  for (const { from, to, gone, came } of trace(before, steps)) {
    if (before.slice(from, to) === came.map((part) => after.slice(part.from, part.to)).join("")) continue
    const words: (Part & { by: Known | undefined })[] = []
    for (const part of came) {
      while (run && runs[run].from > part.from) run--
      while (runs[run] && runs[run].to <= part.from) run++
      let at = part.from
      for (let index = run; at < part.to; index++) {
        const piece = runs[index],
          end = piece ? Math.min(piece.to, part.to) : part.to
        words.push({ from: at, to: end, step: part.step, by: piece?.by ?? alone(part) })
        if (!piece?.by && vague(part)) sure = false
        at = end
      }
    }
    // Which of two equal pieces is the new one is a guess of the comparison. One that was there before belongs with the words beside it.
    words.forEach((part, index) => {
      if (part.by) return
      const text = after.slice(part.from, part.to)
      let first = index,
        last = index
      while (words[first - 1]?.step === part.step) first--
      while (words[last + 1]?.step === part.step) last++
      const either = !text.trim() || (first === index && after.startsWith(text, words[last].to)) || (last === index && after.slice(0, words[first].from).endsWith(text))
      if (either) part.by = [words[index - 1], ...words.slice(index)].find((other) => other?.by && other.step === part.step)?.by
    })
    // Whoever wrote something in the place of words took them out.
    const instead = ({ step }: Part) => {
        const there = words.filter((part) => part.step === step && /\S/.test(after.slice(part.from, part.to)))
        return there.every(({ by }) => by) ? (there.find(({ by }) => by !== "me") ?? there[0])?.by : undefined
      },
      removed = gone.map((part) => ({ ...part, by: alone(part) ?? instead(part) }))
    if (gone.some((part) => !alone(part) || vague(part))) sure = false
    const add = (part: Part & { by: Known | undefined }, change: TextChange) => {
      const { who, at, label } = steps[part.step]
      if (!part.by) sure = false
      theirs.push({ change, by: part.by && part.by !== "me" ? part.by : oneOf(who), at, ...(wholeLabel("", [], label) ? { whole: label } : {}) })
    }
    let insert = ""
    // What came stands where the others' words went, so that they are one change.
    const place = removed.find(({ by }) => by !== "me")?.from ?? from,
      base = place + shift
    for (const part of words) {
      const piece = after.slice(part.from, part.to)
      if (part.by === "me") mine.push({ from: base + insert.length, to: base + insert.length, insert: piece })
      else {
        add(part, { from: place, to: place, insert: piece })
        insert += piece
      }
    }
    let went = 0
    for (const part of removed) {
      const size = part.to - part.from
      if (part.by === "me") {
        const left = part.from + shift - went + (part.from >= place ? insert.length : 0)
        mine.push({ from: left, to: left + size, insert: "" })
      } else {
        add(part, { from: part.from, to: part.to, insert: "" })
        went += size
      }
    }
    shift += insert.length - went
    passages.push({ from, to, insert: came.map((part) => after.slice(part.from, part.to)).join("") })
  }
  const whole = wholeLabel(before, passages, "")
  return { after, theirs: theirs.map((one) => ({ ...(whole ? { whole } : {}), ...one })), mine, at: steps.at(-1)?.at ?? 0, sure }
}

/** Puts them into a list that is at the text before. */
export function move(list: Unseen, { after, theirs, mine, at }: Moved, waiting: boolean) {
  let shift = 0
  for (const { change, ...about } of theirs) {
    const from = change.from + shift,
      to = change.to + shift,
      arrived: Arrived = { ...about, ...(waiting ? { waiting } : {}) }
    list.apply([{ from, to, insert: change.insert }], list.text.slice(0, from) + change.insert + list.text.slice(to), arrived)
    shift += change.insert.length - (to - from)
  }
  list.apply(mine, after, { by: "me", at })
}

/** One version of the file. `who` is everyone who wrote in it. */
export type VersionBetween<Who> = { version: number; at: number; who: Who[]; label: string }
export type Versions<Who> = {
  /** Oldest first, and the newest ones only when there are too many: then `more`. */
  between(after: number, upTo: number): Promise<{ versions: VersionBetween<Who>[]; more: boolean }>
  texts(versions: readonly number[]): Promise<ReadonlyMap<number, string>>
}
/** So many texts are loaded. */
const TEXTS = 24
/** The steps over the versions after one and up to another. Versions of the same people in a row are one step, so few texts are needed. */
export async function stepsBetween<Who>(source: Versions<Who>, authorOf: (who: Who) => Known, after: number, upTo: number): Promise<Step[]> {
  const { versions, more } = await source.between(after, upTo)
  let steps = versions.map(({ version, at, who, label }, index) => ({ version, at, label, who: more && !index ? [] : distinct(who.map(authorOf)) }))
  const same = (a: readonly Known[], b: readonly Known[]) => a.length === b.length && a.length > 0 && a.every((by) => b.some((other) => keyOf(other) === keyOf(by)))
  steps = steps.filter((step, index) => {
    const next = steps[index + 1]
    return !next || step.label || next.label || !same(step.who, next.who)
  })
  if (steps.length > TEXTS) {
    const early = steps.splice(0, steps.length - TEXTS)
    steps[0] = { ...steps[0], label: "", who: early.some(({ who }) => !who.length) ? [] : distinct([...early, steps[0]].flatMap(({ who }) => who)) }
  }
  const texts = await source.texts(steps.map(({ version }) => version)),
    found: Step[] = []
  let before: readonly Known[] = []
  for (const { version, ...step } of steps) {
    const text = texts.get(version),
      who = distinct([...before, ...step.who])
    // It took newer text since it was listed. The next one has what it had.
    if (text === undefined) before = who
    else {
      found.push({ ...step, who, text })
      before = []
    }
  }
  return found
}
