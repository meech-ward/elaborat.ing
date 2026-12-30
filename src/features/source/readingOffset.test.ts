import { expect, test } from "bun:test"
import { mapReadingOffset, mapSourceSelection } from "./readingOffset"

test("a reading position follows its line through edits above and below it", () => {
  const before = "# Heading\n\nFirst paragraph.\n\nThe visible paragraph.\n\nLast paragraph.\n"
  const after = before.replace("First paragraph.", "A longer introduction.\n\nMore introduction.").replace("Last paragraph.", "A different ending.")
  const offset = before.indexOf("visible")
  expect(mapReadingOffset(before, after, offset)).toBe(after.indexOf("visible"))
  expect(mapReadingOffset(after, before, after.indexOf("visible"))).toBe(offset)
})

test("neighboring source distinguishes repeated reading lines", () => {
  const before = "Alpha\nSame line\nFirst context\n\nBeta\nSame line\nSecond context\n"
  const after = "A changed introduction\n" + before + "A new ending\n"
  expect(mapReadingOffset(before, after, before.lastIndexOf("Same line") + 4)).toBe(after.lastIndexOf("Same line") + 4)
})

test("editing selected text uses the changed-range fallback instead of another identical line", () => {
  const before = "Alpha\nSame line\nFirst context\n\nBeta\nSame line\nSecond context\n"
  const after = before.replace("Same line", "Changed line")
  expect(mapReadingOffset(before, after, before.indexOf("Same line") + 3)).toBe(after.indexOf(" line"))
})

test("a deleted reading line uses the changed range while exact source offsets survive CRLF", () => {
  expect(mapReadingOffset("before\nremoved\nafter\n", "before\nafter\n", 8)).toBe(7)
  const before = "\ufeff# Heading\r\n\r\nVisible words\r\n"
  const after = before.replace("\r\n\r\n", "\r\nIntroduction\r\n\r\n")
  expect(mapReadingOffset(before, after, before.indexOf("words"))).toBe(after.indexOf("words"))
})

test("a blank separator follows the selected line when the introduction and ending both change", () => {
  for (const newline of ["\n", "\r\n"]) {
    const before = ["old", "keep", "", "more words here", "end"].join(newline)
    const after = before.replace("old", "a longer start").replace("end", "done")
    const left = mapReadingOffset(before, after, before.indexOf("keep"))
    const right = mapReadingOffset(before, after, before.indexOf(newline + newline) + newline.length)
    expect(after.slice(left, right)).toBe("keep" + newline)
  }
})

test("an outside insertion at either edge stays outside the selection in both directions", () => {
  for (const [before, selected, after] of [
    ["one\ntwo\n", "one\n", "one\nmore\ntwo\n"],
    ["see the plan", "plan", "see the new plan"],
    ["start here", "start", "start again here"],
  ]) {
    const from = before.indexOf(selected), to = from + selected.length
    for (const [anchor, head] of [[from, to], [to, from]]) {
      const next = mapSourceSelection(before, after, { anchor, head })
      expect(next.anchor < next.head).toBe(anchor < head)
      expect(after.slice(Math.min(next.anchor, next.head), Math.max(next.anchor, next.head))).toBe(selected)
    }
  }
})

test("the caret stays on a blank separator when a new line is inserted above it", () => {
  const before = "title\n\nbody"
  const after = "title\nsubtitle\n\nbody"
  const at = before.indexOf("\n\n") + 1
  const next = after.indexOf("\n\n") + 1
  expect(mapSourceSelection(before, after, { anchor: at, head: at })).toEqual({ anchor: next, head: next })
})

test("identical long lists keep a caret on the day whose preceding item changed", () => {
  const list = "- [ ] Start\n- [ ] Finish\n" + "remaining tasks ".repeat(12) + "\n"
  const before = "Today\n" + list + "Tomorrow\n" + list
  const at = before.indexOf("Finish") + 2
  expect(mapReadingOffset(before, before.replace("[ ]", "[x]"), at)).toBe(at)
})

test("selection between blank lines survives editing the first of two repeated sections", () => {
  const before = "Same\n\nNext\n\nSame\n\nNext"
  expect(mapSourceSelection(before, "SameX" + before.slice(4), { anchor: 5, head: 17 })).toEqual({ anchor: 6, head: 18 })
})

test("a changed introduction matching a selected line cannot steal it", () => {
  const before = "Old\n\nLeft\n\nReady\n\nRight\n\nEnd of the long report\n\nEnd"
  const after = before.replace("Old", "Ready").replace(/End$/, "Done")
  const at = before.indexOf("Ready")
  expect(mapSourceSelection(before, after, { anchor: at, head: at + 5 })).toEqual({ anchor: at + 2, head: at + 7 })
})

test("changing the first of two titles keeps the blank line under it", () => {
  const before = "## Tasks\n\n- a\n\nText\n\n## Tasks\n\n- a\n"
  const after = before.replace("Tasks", "Chores")
  expect(mapReadingOffset(before, after, before.indexOf("\n\n") + 1)).toBe(after.indexOf("\n\n") + 1)
})
