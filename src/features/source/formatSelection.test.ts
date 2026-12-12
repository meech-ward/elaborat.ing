import { expect, test } from "bun:test"
import { formatSelection } from "./formatSelection"

test("inline formatting uses the later selected passage and preserves other bytes", () => {
  const source = "# First\n\nKeep me.\n\nSelected café.\n"
  const start = source.indexOf("café")
  const result = formatSelection(source, { anchor: start + 4, head: start }, "bold")!
  expect(source.slice(0, result.patch.from) + result.patch.insert + source.slice(result.patch.to))
    .toBe("# First\n\nKeep me.\n\nSelected **café**.\n")
  expect(result.after).toEqual({ anchor: start + 2, head: start + 6 })
})
test("block formatting covers intersected lines without changing CRLF or the next line", () => {
  const source = "First\r\nSecond\r\nThird\r\nFourth\r\n"
  const result = formatSelection(source, { anchor: 8, head: source.indexOf("Fourth") }, "list")!
  expect(source.slice(0, result.patch.from) + result.patch.insert + source.slice(result.patch.to))
    .toBe("First\r\n- Second\r\n- Third\r\nFourth\r\n")
})
test("formatting an empty selection leaves the caret between delimiters", () => {
  expect(formatSelection("Text", { anchor: 4, head: 4 }, "italic")?.after).toEqual({ anchor: 5, head: 5 })
})
