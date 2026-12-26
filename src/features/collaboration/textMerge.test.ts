import { expect, test } from "bun:test"
import { applyChanges, mergeText, textChanges } from "../../../shared/text-merge"
/** LIVE_MERGE_ROUNDS=100000 tries many more: run it after changing shared/text-merge.ts. */
const ROUNDS = Number(process.env.LIVE_MERGE_ROUNDS ?? 1_500)
const clean = (base: string, mine: string, theirs: string) => {
  const merge = mergeText(base, mine, theirs)
  return merge.clashes.length ? null : merge.text
}
const NOTE = "# Plan\n\nThe first paragraph talks about goals and dates.\n\nThe second paragraph is about people.\n\n- one\n- two\n"
test("changes in different passages, and different words of one line, both survive", () => {
  const mine = NOTE.replace("- two\n", "- two\n- three\n"),
    theirs = NOTE.replace("goals and dates", "goals, dates and money")
  expect(clean(NOTE, mine, theirs)).toBe(mine.replace("goals and dates", "goals, dates and money"))
  expect(clean(NOTE, NOTE.replace("first", "opening"), NOTE.replace("dates", "deadlines"))).toBe(
    NOTE.replace("first", "opening").replace("dates", "deadlines"),
  )
})
test("a passage both changed is a clash that holds both, and the rest still merges", () => {
  const mine = NOTE.replace("dates", "times").replace("- one", "- first"),
    theirs = NOTE.replace("dates", "deadlines")
  const merge = mergeText(NOTE, mine, theirs)
  expect(merge.clashes).toEqual([
    { from: merge.text.indexOf("deadlines"), to: merge.text.indexOf("deadlines") + 9, base: "dates", mine: "times", theirs: "deadlines" },
  ])
  expect(merge.text).toBe(theirs.replace("- one", "- first"))
  const rewritten = NOTE.replace(
    "The first paragraph talks about goals and dates.",
    "We ship in March, with Ada leading and Grace reviewing every change.",
  )
  expect(clean(NOTE, rewritten, NOTE.replace("goals", "aims"))).toBeNull()
  expect(clean(NOTE, NOTE.replace("The second paragraph is about people.\n\n", ""), NOTE.replace("about people", "about many people"))).toBeNull()
})
test("text both added at one place is kept from both, the same change counts once, and a word is never swallowed", () => {
  expect(clean("End.", "End.\n\n## Agent\n", "End. More")).toBe("End. More\n\n## Agent\n")
  expect(clean("X\n", "X\nabc def\n", "X\nabc def\n")).toBe("X\nabc def\n")
  expect(clean("X\n", "X\nThe\n", "X\nThere are\n")).toBe("X\nThere are\nThe\n")
})
test("words typed into a line stay in it when the other side adds lines there", () => {
  expect(clean("End.", "End. More", "End.\n\n## Agent\n")).toBe("End. More\n\n## Agent\n")
  expect(clean("- a\n\n", "- a\n- b\n\n", "- a\ntyped\n")).toBe("- a\n- b\ntyped\n")
  expect(clean("- a\n\n", "- a\ntyped\n", "- a\n- b\n\n")).toBe("- a\n- b\ntyped\n")
  expect(clean("X\n", "X\n\n## Agent\n", "X\ntyped")).toBe("X\ntyped\n## Agent\n")
  expect(clean("- one\n---\n", "---\n", "- one\nnew ---\n")).toBe("new ---\n")
})
test("line endings and characters outside the basic plane stay whole", () => {
  const base = "a\r\n🙂 b\r\nc\r\n"
  expect(clean(base, base.replace("b", "bee"), base.replace("🙂", "🙃"))).toBe("a\r\n🙃 bee\r\nc\r\n")
  expect(applyChanges("a\rb", textChanges("a\rb", "a\rc"))).toBe("a\rc")
})
test("random edits: changes rebuild the text, nothing either side added is missing, and nothing of theirs is hidden", () => {
  const random = (n: number) => Math.floor(Math.random() * n)
  const vocabulary = "alpha beta gamma delta the a of and in to\n\n - # * `x` \n".split(" ")
  const count = { clean: 0, clashed: 0 }
  for (let round = 0; round < ROUNDS; round++) {
    const base = Array.from({ length: 5 + random(60) }, () => vocabulary[random(vocabulary.length)]).join(random(4) ? " " : "\n")
    const edit = (tag: string) => {
      let text = base
      const added: string[] = []
      for (let n = 0; n < 1 + random(4); n++) {
        const at = random(text.length + 1),
          word = `${tag}${round}x${n}`,
          cut = random(3) ? 0 : random(12)
        text = text.slice(0, at) + ` ${word} ` + text.slice(at + cut)
        added.push(word)
      }
      return { text, added: added.filter((word) => text.includes(word)) }
    }
    const mine = edit("mine"),
      theirs = edit("theirs"),
      merge = mergeText(base, mine.text, theirs.text)
    expect(applyChanges(base, textChanges(base, mine.text))).toBe(mine.text)
    expect(applyChanges(theirs.text, merge.changes)).toBe(merge.text)
    for (const word of theirs.added) expect(merge.text).toContain(word)
    const kept = merge.text + merge.clashes.map((clash) => clash.mine).join("\n")
    for (const word of mine.added) expect(kept).toContain(word)
    for (const clash of merge.clashes) expect(theirs.text.length ? merge.text : "").toContain(clash.theirs)
    count[merge.clashes.length ? "clashed" : "clean"]++
  }
}, 60_000)
test("a paragraph is never doubled when both sides change many lines, add some and remove some", () => {
  const base = "# Plan\n\nOne.[c2][c3]\n[c1]\nTwo.[c0]\n\nThree.\n"
  expect(
    clean(
      base,
      "# Plan[c5]\n[c4]\nOne.[c2][c3][c9]\n[c1][c6]\nTwo.[c0][c8]\n\nThree.\n[c7]",
      "# Plan[b0][b5]\n[a1]\nOne.[b4][c2][c3]\n[b1][c1]\nTwo.[c0][b3][a0]\n\nThree.[b2]\n",
    ),
  ).toBe("# Plan[b0][b5][c5]\n[a1][c4]\nOne.[b4][c2][c3][c9]\n[b1][c1][c6]\nTwo.[c0][c8][b3][a0]\n\nThree.[b2]\n[c7]")
  const random = (n: number) => Math.floor(Math.random() * n),
    count = { clean: 0, clashed: 0, doubled: 0 }
  for (let round = 0; round < ROUNDS; round++) {
    let n = 0
    const word = () => `w${n++}`,
      line = () =>
        [
          () => "",
          () => "---",
          () => "```",
          () => `- ${word()} ${word()}`,
          () => `${word()} the ${word()} of ${word()}.`,
          () => `${word()} and ${word()}, ${word()} the ${word()}. ${word()} ${word()}.`,
        ][random(6)]()
    const lines = Array.from({ length: 3 + random(25) }, line)
    const edit = () => {
      const text = [...lines]
      for (let edits = 1 + random(12); edits > 0; edits--) {
        const at = random(text.length),
          words = (text[at] ?? "").split(" "),
          spot = random(words.length)
        const change = random(6)
        if (change === 0) text.splice(at, 0, line())
        else if (change === 1) text.splice(at, 0, "", line(), "")
        else if (change === 2) text.splice(at, 1)
        else if (change === 3) {
          words.splice(spot, 1)
          text[at] = words.join(" ")
        } else if (change === 4) {
          words.splice(spot, 0, word())
          text[at] = words.join(" ")
        } else {
          words[spot] = word()
          text[at] = words.join(" ")
        }
      }
      return `${text.join("\n")}\n`
    }
    const mine = edit(),
      theirs = edit(),
      merge = mergeText(`${lines.join("\n")}\n`, mine, theirs),
      kept = `${merge.text}\n${merge.clashes.map((clash) => clash.mine).join("\n")}`
    count[merge.clashes.length ? "clashed" : "clean"]++
    const seen = merge.text.match(/w\d+/g) ?? []
    if (new Set(seen).size !== seen.length) {
      count.doubled++
      if (!merge.clashes.length || count.doubled > 60)
        throw new Error(JSON.stringify({ base: lines.join("\n"), mine, theirs, text: merge.text, clashes: merge.clashes }, null, 1))
    }
    const known = new Set(lines.join(" ").match(/w\d+/g))
    for (const added of [...(mine.match(/w\d+/g) ?? []), ...(theirs.match(/w\d+/g) ?? [])])
      if (!known.has(added) && !new RegExp(`${added}(?!\\d)`).test(kept)) throw new Error(`${added} is missing`)
  }
}, 60_000)
test("the cost on a 2 MiB note is bounded", () => {
  const base = Array.from(
    { length: 20_000 },
    (_, n) => `Every line of this long note is a sentence that says something different about number ${n}.\n`,
  ).join("")
  const start = performance.now()
  expect(clean(base, base.replace("number 7.", "number seven.") + "End.\n", base.replace("number 19000.", "number nineteen thousand."))).toContain(
    "nineteen thousand",
  )
  expect(
    clean(
      base,
      Array.from({ length: 20_000 }, (_, n) => `Unrelated ${n * 7} text ${n}.\n`).join(""),
      base.replace("number 19000.", "number nineteen thousand."),
    ),
  ).toBeNull()
  expect(performance.now() - start).toBeLessThan(10_000)
}, 60_000)
