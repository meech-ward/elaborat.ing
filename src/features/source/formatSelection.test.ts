import { expect, test } from "bun:test"
import { EditorState } from "@codemirror/state"
import { markdown } from "@codemirror/lang-markdown"
import { formatSelection as format, type SelectionFormat } from "./formatSelection"
import { displayOffset, displayText } from "./touchText"
import type { SourceSelection } from "./renderedHistory"

function formatSelection(source: string, selection: SourceSelection, kind: SelectionFormat) {
  const state = EditorState.create({
    doc: displayText(source),
    selection: { anchor: displayOffset(source, selection.anchor), head: displayOffset(source, selection.head) },
    extensions: [markdown()],
  })
  return format(source, state, kind)
}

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

for (const kind of ["bold", "italic", "code"] as const) {
  test(`repeating ${kind} unwraps just the same selection and restores the caret`, () => {
    const original = "Title\r\n\r\n🍐 café\r\n"
    const from = original.indexOf("🍐")
    for (const to of [from, original.indexOf("\r\n", from)]) {
      const first = formatSelection(original, { anchor: to, head: from }, kind)!
      const formatted = original.slice(0, from) + first.patch.insert + original.slice(to)
      const second = formatSelection(formatted, first.after, kind)!
      expect(second.patch.expected).toBe(first.patch.insert)
      expect(formatted.slice(0, second.patch.from) + second.patch.insert + formatted.slice(second.patch.to)).toBe(original)
      expect(second.after).toEqual({ anchor: from, head: to })
    }
  })
}

test("toggles the chosen emphasis without stripping another format", () => {
  const select = { anchor: 2, head: 6 }
  const combined = formatSelection("**pear**", select, "italic")!
  expect(combined.patch.insert).toBe("*pear*")
  const italic = formatSelection("***pear***", combined.after, "italic")!
  expect(italic.patch.insert).toBe("**pear**")
  expect(italic.after).toEqual(select)
  const bold = formatSelection("***pear***", combined.after, "bold")!
  expect(bold.patch).toEqual({ from: 1, to: 9, expected: "**pear**", insert: "pear" })
  expect(formatSelection("**pear**", { anchor: 0, head: 8 }, "bold")?.patch.insert).toBe("pear")
  expect(formatSelection("**pear**", { anchor: 0, head: 8 }, "italic")?.patch.insert).toBe("***pear***")
})

test("a pair of adjacent markers is not proof that the selection is formatted", () => {
  for (const [source, from, to] of [
    ["**one** and **two**", 2, 17],
    ["**one** and **two**", 0, 19],
    ["\\**pear**", 3, 7],
    ["```\n**pear**\n```", 6, 10],
  ] as const) {
    const patch = formatSelection(source, { anchor: from, head: to }, "bold")!.patch
    expect(patch.from).toBe(from)
    expect(patch.to).toBe(to)
    expect(patch.expected).toBe(source.slice(from, to))
    expect(patch.insert).toBe("**" + patch.expected + "**")
  }
})
