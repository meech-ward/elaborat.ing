import { expect, test } from "bun:test"
import { LineEndingHistory, lineEndings, restoreLineEndings } from "./fileLineEndings"

test("an exact file round trips through a one-EOL model, including consecutive and mixed breaks", () => {
  for (const source of ["hello", "a\r\n\r\nb", "\uFEFFa\r\nb\rc\n", "\n\r\r\n\r", "a|🌊\r\n!\n|\r"]) {
    const codes = lineEndings(source)
    expect(restoreLineEndings(source.replace(/\r\n?/g,"\n"),codes)).toEqual({ text:source, codes })
  }
  expect(restoreLineEndings("a\n\nc","\r\n")).toEqual({ text:"a\r\r\nc", codes:"\r|" })
})

test("grouped undo/redo restores mixed line breaks and releases a discarded redo branch", () => {
  const h = new LineEndingHistory("|\r\n")
  h.edit(2,"|\r\n")
  h.edit(3,"|\r\r")
  h.edit(4,"|\r\r")
  h.edit(5,"|\r\r|")
  h.move(2)
  expect(h.codes).toBe("|\r\n")
  h.move(5)
  expect(h.codes).toBe("|\r\r|")
  h.move(3)
  h.edit(8,"|\r")
  h.move(2)
  expect(h.codes).toBe("|\r\n")
  h.move(8)
  expect(h.codes).toBe("|\r")
})
