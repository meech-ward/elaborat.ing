import { expect, test } from "bun:test"
import { Unseen, type Author } from "./sinceLooked"
import { move, stepsBetween, whoChanged, type Known, type Run, type Step } from "./whoChanged"

const ana: Author = { key: "ana", name: "Ana", short: "Ana" },
  ben: Author = { key: "ben", name: "Ben", short: "Ben" }
const step = (text: string, ...who: Known[]): Step => ({ text, who, at: 5, label: "" })
/** The list after these steps: each passage with its people, what went and what came. */
function listed(before: string, steps: Step[], runs: Run[] = []) {
  const list = new Unseen(before),
    moved = whoChanged(before, steps, runs)
  move(list, moved, false)
  expect(list.text).toBe(steps.at(-1)!.text)
  return {
    sure: moved.sure,
    list: list.passages().map(({ by, parts, whole }) => `${by.map(({ short }) => short).join("+") || "?"}: ${whole?.label ?? parts.filter(({ kind }) => kind !== "same").map(({ kind, text }) => (kind === "gone" ? "-" : "+") + text.trim()).join(" ")}`),
  }
}

test("each version's changes are its writer's, and the person's own are none", () => {
  const before = "One.\n\nTwo.\n\nThree.\n"
  expect(listed(before, [step("One.\n\nThree.\n", "me"), step("First.\n\nThree.\n", ana), step("First.\n\nThree.\n\nFour.\n", ben)])).toEqual({
    sure: true,
    list: ["Ana: -One +First", "Ben: +Four."],
  })
})

test("several people in one version are named as it is known", () => {
  const before = "One.\n\nTwo.\n"
  expect(listed(before, [step("Two.\n", "me", ana)])).toEqual({ sure: false, list: ["You or Ana: -One."] })
  expect(listed(before, [step("Two.\n", ana, ben)])).toEqual({ sure: false, list: ["Ana or Ben: -One."] })
  expect(listed(before, [step("Two.\n")])).toEqual({ sure: false, list: ["?: -One."] })
  // Whoever wrote in the place of the words took them out.
  expect(listed(before, [step("First.\n\nTwo.\n", "me", ana)], [{ from: 0, to: 6, by: ana }, { from: 6, to: 13, by: undefined }]).list).toEqual(["Ana: -One +First"])
  // One that is known beside one that is not: the passage has the name that is certain.
  expect(listed("One two.\n", [step("One.\n", "me", ana), step("One. More of it.\n", ben)]).list).toEqual(["Ben: -two +More of it."])
})

test("an equal character that was there before belongs with the words beside it", () => {
  const before = "# Plan\n\nOne.\n",
    after = "# Plan\n\nMine.\n\nOne.\n"
  // The comparison takes other line ends for the new ones than the person typed.
  for (const from of [6, 7, 8])
    expect(listed(before, [step(after, "me", ana)], [{ from: 0, to: from, by: undefined }, { from, to: from + 7, by: "me" }, { from: from + 7, to: after.length, by: undefined }]).list).toEqual([])
})

test("a word that ends like the one typed after it is not that writer's", () => {
  const before = "One two.\n",
    first = "One cat5zz two.\n",
    after = "One cat5zz ada10zz two.\n",
    from = after.indexOf(" ada10")
  const { list } = listed(before, [step(first, "me", ana), step(after, "me", ben)], [{ from: 0, to: from, by: undefined }, { from, to: from + 8, by: "me" }, { from: from + 8, to: after.length, by: undefined }])
  expect(list).toHaveLength(1)
  expect(list[0]).toStartWith("You or Ana: +cat5")
})

test("a version that brought another back is one change with its name", () => {
  expect(listed("One.\n\nTwo.\n", [{ ...step("Old.\n\nText.\n", ana), label: "Restored version 2" }]).list).toEqual(["Ana: Restored version 2"])
})

test("whatever everyone does in their versions, the seen text is the old one with this person's own edits", () => {
  let seed = 11
  const random = (below: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % below
  let named = 0
  for (let game = 0; game < 300; game++) {
    let next = 0
    // Every line is unlike any other, so there is one way to compare the texts.
    const line = () => `${game}x${next++}${"abcdefghij"[random(10)].repeat(9)}\n`
    type Line = { text: string; by: Known | null; gone: Known | null }
    let lines: Line[] = Array.from({ length: 12 }, () => ({ text: line(), by: null, gone: null }))
    const text = () => lines.filter(({ gone }) => !gone).map((one) => one.text).join(""),
      before = text(),
      steps: Step[] = []
    for (let turn = 1 + random(5); turn; turn--) {
      const by = (["me", ana, ben] as const)[random(3)]
      for (let edit = 1 + random(3); edit; edit--) {
        const at = random(lines.length + 1)
        if (random(2)) lines = [...lines.slice(0, at), { text: line(), by, gone: null }, ...lines.slice(at)]
        else if (lines[at] && !lines[at].gone) lines[at].gone = by
      }
      steps.push(step(text(), by))
    }
    const list = new Unseen(before),
      moved = whoChanged(before, steps, [])
    expect(moved.sure).toBe(true)
    move(list, moved, false)
    expect(list.text).toBe(text())
    // Where a line of theirs that is gone stood beside a new one of the person's is not kept.
    const inAnyOrder = (all: string) => all.split("\n").sort()
    expect(inAnyOrder(list.seen())).toEqual(inAnyOrder(lines.filter(({ by, gone }) => (by === null ? gone !== "me" : by === "me" && !gone)).map((one) => one.text).join("")))
    for (const { by, removed, from, to } of list.hunks) {
      const about = lines.filter((one) => (one.by === null ? one.gone && removed.includes(one.text.trim()) : one.by !== "me" && list.text.slice(from, to).includes(one.text.trim()) && !one.gone))
      const people = new Set(about.map((one) => (one.by === null ? one.gone : one.by)))
      expect(new Set<Known | null>(by)).toEqual(people)
      named += people.size
    }
  }
  expect(named).toBeGreaterThan(300)
})

test("only the texts that are needed are loaded, and what is missing is not guessed", async () => {
  const who = ["me", "me", "ana", "ana", "ben", "me"],
    asked: number[][] = []
  const source = (more = false, lost: number[] = []) => ({
    between: async (after: number) => ({ versions: who.map((name, index) => ({ version: index + 1, at: index, who: [name], label: "" })).filter(({ version }) => version > after), more }),
    texts: async (versions: readonly number[]) => (asked.push([...versions]), new Map(versions.filter((version) => !lost.includes(version)).map((version) => [version, `text ${version}`]))),
  })
  const authorOf = (name: string): Known => (name === "me" ? "me" : name === "ana" ? ana : ben)
  const seen = (steps: Step[]) => steps.map(({ text, who }) => `${text}: ${who.map((by) => (by === "me" ? by : by.key)).join()}`)
  expect(seen(await stepsBetween(source(), authorOf, 0, 6))).toEqual(["text 2: me", "text 4: ana", "text 5: ben", "text 6: me"])
  expect(asked).toEqual([[2, 4, 5, 6]])
  // A version that took newer text meanwhile: the next text has what it had.
  expect(seen(await stepsBetween(source(false, [4]), authorOf, 0, 6))).toEqual(["text 2: me", "text 5: ana,ben", "text 6: me"])
  // There were more than are looked at: nobody knows who wrote before the first.
  expect(seen(await stepsBetween(source(true), authorOf, 2, 6))[0]).toBe("text 3: ")
  who.splice(0, who.length, ...Array.from({ length: 60 }, (_, index) => (index % 2 ? "me" : "ana")))
  const many = await stepsBetween(source(), authorOf, 0, 60)
  expect(many).toHaveLength(24)
  expect(seen(many)[0]).toBe("text 37: ana,me")
})
