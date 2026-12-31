import { expect, test } from "bun:test"
import { applyChanges, textChanges } from "../../../shared/text-merge"
import { Unseen, wholeLabel, type Author, type By } from "./sinceLooked"

const ana: Author = { key: "ana", name: "Ana", short: "Ana" },
  claude: Author = { key: "ana:Claude", name: "Claude, for Ana", short: "Claude" }
const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\n- one\n- two\n- three\n"

/** The note as someone makes it, change by change. */
function write(unseen: Unseen, by: By, before: string, insert: string, at = 1, whole?: string) {
  const from = unseen.text.indexOf(before)
  if (from < 0) throw new Error(`no ${before}`)
  const change = { from, to: from + before.length, insert }
  unseen.apply([change], applyChanges(unseen.text, [change]), { by, at, whole })
}
const shown = (unseen: Unseen) => unseen.passages().map(({ parts }) => parts.map(({ kind, text }) => (kind === "same" ? text : kind === "gone" ? `[-${text}-]` : `[+${text}+]`)).join(""))

test("each paragraph, item and heading that others changed is one passage, with what went and what came", () => {
  const unseen = new Unseen(NOTE)
  write(unseen, ana, "First", "The first", 1)
  write(unseen, ana, "The first", "The very first", 2)
  write(unseen, claude, "two", "2", 3)
  write(unseen, ana, "# Plan", "# The plan", 4)
  expect(shown(unseen)).toEqual(["# [-Plan-][+The plan+]", "[-First-][+The very first+] paragraph.", "- [-two-][+2+]"])
  expect(unseen.passages().map(({ by, at }) => [by.map(({ name }) => name).join(), at])).toEqual([
    ["Ana", 4],
    ["Ana", 2],
    ["Claude, for Ana", 3],
  ])
  expect(unseen.seen()).toBe(NOTE)
})

test("a paragraph that is new, and one that is gone", () => {
  const unseen = new Unseen(NOTE)
  write(unseen, claude, "First paragraph.", "First paragraph.\n\nBrand new.")
  write(unseen, ana, "Second paragraph.\n\n", "")
  const [came, went] = unseen.passages()
  expect(came.parts.map(({ kind, text }) => [kind, text.trim()])).toEqual([["came", "Brand new."]])
  expect(went.parts.some(({ kind, text }) => kind === "gone" && text.includes("Second paragraph."))).toBe(true)
  expect(unseen.seen()).toBe(NOTE)
})

test("what a person writes themselves is no change, not even inside what someone else wrote", () => {
  const unseen = new Unseen(NOTE)
  write(unseen, "me", "First", "My first")
  expect(unseen.passages()).toEqual([])
  write(unseen, ana, "Second paragraph.", "Second paragraph, with more words.")
  write(unseen, "me", "more ", "more of my ")
  expect(shown(unseen)).toEqual(["Second paragraph[+, with more +]of my [+words+]."])
  expect(unseen.seen()).toBe(NOTE.replace("First", "My first").replace("paragraph.\n\n-", "paragraphof my .\n\n-"))
  // Taking their words out again is dealing with them.
  write(unseen, "me", ", with more of my words", "")
  expect(unseen.passages()).toEqual([])
})

test("what waits stays when the rest has been seen, until it is taken in", () => {
  const unseen = new Unseen(NOTE)
  write(unseen, ana, "First", "Fine")
  unseen.apply([{ from: 0, to: 0, insert: "New\n\n" }], `New\n\n${unseen.text}`, { by: claude, at: 9, waiting: true })
  expect(unseen.passages().map(({ waiting }) => waiting)).toEqual([true, false])
  unseen.look()
  expect(unseen.passages().map(({ by }) => by[0].short)).toEqual(["Claude"])
  unseen.takenIn()
  unseen.look()
  expect(unseen.passages()).toEqual([])
})

test("of a passage that was taken in, only what is new since then waits", () => {
  const unseen = new Unseen(NOTE)
  const waits = (before: string, insert: string, by: Author) => {
    const from = unseen.text.indexOf(before),
      change = { from, to: from + before.length, insert }
    unseen.apply([change], applyChanges(unseen.text, [change]), { by, at: 1, waiting: true })
  }
  waits("First paragraph.", "First paragraph. One.", ana)
  expect(shown(unseen)).toEqual(["First paragraph.[+ One.+]"])
  unseen.takenIn()
  // Right behind it, and in another place of the same paragraph.
  waits("One.", "One. Two.", claude)
  expect(unseen.passages()).toMatchObject([{ waiting: true, by: [claude] }])
  expect(shown(unseen)).toEqual(["First paragraph. One.[+ Two.+]"])
  unseen.takenIn()
  waits("First", "The first", ana)
  expect(shown(unseen)).toEqual(["[-First-][+The first+] paragraph. One. Two."])
  unseen.takenIn()
  // All of it is on the screen, and still to be looked at.
  expect(unseen.passages()).toMatchObject([{ waiting: false, by: [ana, claude] }])
})

test("a change that was taken back is no change", () => {
  const unseen = new Unseen(NOTE)
  write(unseen, ana, "First", "Final")
  write(unseen, claude, "Final", "First")
  expect(unseen.passages()).toEqual([])
})

test("two people in one paragraph are one passage with both names, and the oldest words", () => {
  const unseen = new Unseen(NOTE)
  write(unseen, ana, "First", "Fine")
  write(unseen, claude, "Fine", "Great")
  expect(unseen.passages().map(({ by }) => by.map(({ short }) => short))).toEqual([["Ana", "Claude"]])
  expect(shown(unseen)).toEqual(["[-First-][+Great+] paragraph."])
})

test("a change of most of the note is one, with its count of lines", () => {
  const long = Array.from({ length: 40 }, (_, index) => `Line ${index}.\n`).join("\n")
  const anew = long.replaceAll("Line", "Row")
  const changes = textChanges(long, anew)
  const label = wholeLabel(long, changes, "Saved outside live editing")
  expect(label).toBe("Changed most of the note")
  const unseen = new Unseen(long)
  unseen.apply(changes, anew, { by: claude, at: 5, whole: label })
  expect(unseen.passages()).toMatchObject([{ whole: { label: "Changed most of the note", changed: 40, came: 0, went: 0 }, by: [claude] }])
  expect(unseen.seen()).toBe(long)
  expect(wholeLabel(long, [{ from: 0, to: 4, insert: "Row" }], "Restored version 4")).toBe("Restored version 4")
  expect(wholeLabel(long, [{ from: 0, to: 4, insert: "Row" }], "")).toBeUndefined()
})

test("the lines of a note that was changed at once are counted by what became of them", () => {
  const lines = (before: string, after: string) => {
    const unseen = new Unseen(before)
    unseen.apply(textChanges(before, after), after, { by: ana, at: 1, whole: "Restored version 1" })
    const { changed, came, went } = unseen.passages()[0].whole!
    return [changed, came, went]
  }
  // Lines that got shorter are neither new nor gone.
  expect(lines("One, longer.\nTwo, longer.\nThree.\n", "One.\nTwo.\nThree.\n")).toEqual([2, 0, 0])
  // Two changes in one line are one line.
  expect(lines("One word and one more.\n", "A word and one less.\n")).toEqual([1, 0, 0])
  expect(lines("One.\nTwo.\n", "One.\nTwo.\nThree.\nFour.\n")).toEqual([0, 2, 0])
  expect(lines("One.\nTwo.", "One.\nTwo.\nThree.")).toEqual([0, 1, 0])
  expect(lines("One.\nTwo.\nThree.\n", "One.\nThree.\n")).toEqual([0, 0, 1])
  expect(lines("", "One.\nTwo.\n")).toEqual([0, 2, 0])
})

test("a long passage is cut to what changed and the words around it", () => {
  const words = Array.from({ length: 400 }, (_, index) => `word${index}`).join(" ")
  const unseen = new Unseen(words)
  write(unseen, ana, "word200 ", "WORD ")
  const [text] = shown(unseen)
  expect(text.length).toBeLessThan(170)
  expect(text).toStartWith("…")
  expect(text).toContain("[-word200-][+WORD+]")
})

test("whatever everyone does, the seen text is the old one with this person's own edits", () => {
  let seed = 7
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed % below
  }
  for (let game = 0; game < 300; game++) {
    // Each character: whose it is, and whether someone took it out.
    let model = Array.from("0123456789\n\nabcdefghij\n\n".repeat(3), (character) => ({ character, theirs: false, gone: false }))
    const now = () => model.filter(({ gone }) => !gone).map(({ character }) => character).join("")
    const unseen = new Unseen(now())
    for (let step = 0; step < 12; step++) {
      const mine = random(3) === 0,
        before = now(),
        changes: { from: number; to: number; insert: string }[] = []
      let at = 0
      for (let count = 1 + random(2); count; count--) {
        const from = at + random(Math.max(1, before.length - at)),
          to = Math.min(before.length, from + random(5)),
          touches = unseen.hunks.some((hunk) => hunk.from <= to && hunk.to >= from)
        if (from > before.length || (mine && touches)) continue
        // A replacement with letters that stand in it would be sent smaller than this model makes it.
        const insert = (mine ? "ME" : "THEY").slice(0, random(4))
        if (to > from || insert) changes.push({ from, to, insert })
        at = to + 1
      }
      for (const { from, to, insert } of [...changes].reverse()) {
        const places = model.flatMap(({ gone }, index) => (gone ? [] : [index]))
        for (let index = from; index < to; index++) model[places[index]].gone = true
        if (mine) model = model.filter((_, index) => !places.slice(from, to).includes(index))
        const left = mine ? model.flatMap(({ gone }, index) => (gone ? [] : [index])) : places
        // Before the text it stands before, after what went there.
        const place = from < left.length ? left[from] : model.length
        const start = mine || from === 0 ? place : left[from - 1] + 1
        model.splice(start, 0, ...Array.from(insert, (character) => ({ character, theirs: !mine, gone: false })))
      }
      unseen.apply(changes, now(), { by: mine ? "me" : ana, at: step })
      expect(unseen.seen()).toBe(model.filter(({ theirs }) => !theirs).map(({ character }) => character).join(""))
      for (const [index, hunk] of unseen.hunks.entries()) if (index) expect(hunk.from).toBeGreaterThanOrEqual(unseen.hunks[index - 1].to)
      for (const passage of unseen.passages()) expect(passage.parts.length).toBeGreaterThan(0)
    }
  }
})
