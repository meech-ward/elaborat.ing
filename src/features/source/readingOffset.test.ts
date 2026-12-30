import { expect, test } from "bun:test"
import { mapReadingOffset } from "./readingOffset"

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
