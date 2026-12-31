import { expect, it } from "bun:test"
import { applyChanges, type TextChange } from "../../../shared/text-merge"
import { movedOffset, movedSelection } from "./movedOffset"

/** `|` is the caret, or the ends of a selection, before and after the changes. */
function moved(marked: string, ...changes: TextChange[]) {
  const ends = [...marked.matchAll(/\|/g)].map(({ index }, count) => index - count)
  const before = marked.replaceAll("|", ""),
    [anchor, head = anchor] = ends,
    after = applyChanges(before, changes),
    selection = movedSelection(before, changes, { anchor, head })
  // Backwards is the same selection.
  expect(movedSelection(before, changes, { anchor: head, head: anchor })).toEqual({ anchor: selection.head, head: selection.anchor })
  return anchor === head
    ? `${after.slice(0, selection.head)}|${after.slice(selection.head)}`
    : `${after.slice(0, selection.anchor)}|${after.slice(selection.anchor, selection.head)}|${after.slice(selection.head)}`
}
const insert = (at: number, text: string): TextChange => ({ from: at, to: at, insert: text })

it.each([
  // An insertion before, at, and after a caret.
  ["one |two", [insert(0, "X")], "Xone |two"],
  ["one |two", [insert(4, "X")], "one |Xtwo"],
  ["one |two", [insert(5, "X")], "one |tXwo"],
  ["one|", [insert(3, " more")], "one| more"],
  // A deletion before, up to, around, from, and after it.
  ["one two |three", [{ from: 0, to: 4, insert: "" }], "two |three"],
  ["one |two", [{ from: 0, to: 4, insert: "" }], "|two"],
  ["one t|wo", [{ from: 2, to: 6, insert: "" }], "on|o"],
  ["one |two", [{ from: 4, to: 7, insert: "" }], "one |"],
  ["one |two", [{ from: 5, to: 7, insert: "" }], "one |t"],
  // A replacement around it and beside it.
  ["one t|wo three", [{ from: 4, to: 7, insert: "2" }], "one |2 three"],
  ["one two| three", [{ from: 4, to: 7, insert: "2" }], "one 2| three"],
  ["one |two three", [{ from: 4, to: 7, insert: "2" }], "one |2 three"],
  // Several changes; two at the caret's place.
  ["ab|cd", [insert(0, "1"), { from: 1, to: 2, insert: "" }, insert(3, "9")], "1a|c9d"],
  ["ab|cd", [insert(2, "1"), { from: 2, to: 4, insert: "x" }], "ab|1x"],
  // Whole lines above the line the caret starts; words in it, and what goes below, stay after it.
  ["One.\n|Two.", [insert(5, "New.\n")], "One.\nNew.\n|Two."],
  ["|Two.", [insert(0, "New.\r\n")], "New.\r\n|Two."],
  ["One.\n|Two.", [insert(5, "New ")], "One.\n|New Two."],
  ["One.\n|", [insert(5, "\n## More\n")], "One.\n|\n## More\n"],
  ["One.|\nTwo.", [insert(4, " More.\n")], "One.| More.\n\nTwo."],
  // A selection keeps to its text, whatever is added beside it.
  ["one |two| three", [insert(4, "X"), insert(7, "Y")], "one X|two|Y three"],
  ["one\n|two\n|three", [insert(4, "X\n"), insert(8, "Y\n")], "one\nX\n|two\n|Y\nthree"],
  ["one |two| three", [insert(5, "X")], "one |tXwo| three"],
  ["one |two| three", [{ from: 2, to: 5, insert: "X" }], "onX|wo| three"],
  ["one |two| three", [{ from: 5, to: 9, insert: "X" }], "one |t|Xhree"],
  ["one |two| three", [{ from: 0, to: 13, insert: "X" }], "||X"],
  // CRLF counts as the two characters it is.
  ["a\r\nb\r\n|c", [{ from: 1, to: 3, insert: "\r\n\r\n" }], "a\r\n\r\nb\r\n|c"],
])("%s with %j is %s", (marked, changes, expected) => {
  expect(moved(marked, ...changes)).toBe(expected)
})

it("is the place itself when nothing changed", () => {
  expect(movedOffset("abc", [], 2)).toBe(2)
})
