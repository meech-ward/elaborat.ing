import { expect, test } from "bun:test"
import { displayOffset, displayText, sourceOffset, touchEdit } from "./touchText"

test("touch offsets and insertions preserve BOM, mixed line endings, and untouched emoji", () => {
  const source = "\uFEFFx\r\ny\rz\n🌊"
  const displayed = displayText(source)
  for (let index = 0; index <= displayed.length; index++) expect(displayOffset(source, sourceOffset(source,index))).toBe(index)
  const before = { anchor: 3, head: 3 }
  const edit = touchEdit(source, displayed.slice(0,3) + "é\n" + displayed.slice(3), before, {anchor:5, head:5})
  expect(edit).toEqual({ patch:{from:4,to:4,insert:"é\r\n",expected:""}, before:{anchor:4,head:4},after:{anchor:7,head:7} })
})

test("native replacement and deletion preserve the location of repeated text and both halves of a changed emoji", () => {
  expect(touchEdit("aaaa","aaaaa",{anchor:0,head:0},{anchor:1,head:1}).patch).toEqual({ from:0,to:0,expected:"",insert:"a" })
  expect(touchEdit("a🌊b","a🌋b",{anchor:3,head:3},{anchor:3,head:3}).patch).toEqual({ from:1,to:3,expected:"🌊",insert:"🌋" })
})

test("editing between a lone CR and LF keeps both visible line breaks", () => {
  for (const source of ["a\rb\nc", "a\nb\rc", "a\r\nb\rc\nd"]) {
    const shown = displayText(source)
    for (let start = 0; start <= shown.length; start++) {
      for (let end = start; end <= shown.length; end++) {
        for (const insert of ["", "\n", "\nq", "q\n", "\nq\n"]) {
          const desired = shown.slice(0, start) + insert + shown.slice(end)
          const at = start + insert.length
          const { patch, after } = touchEdit(source, desired, { anchor: start, head: end }, { anchor: at, head: at })
          const result = source.slice(0, patch.from) + patch.insert + source.slice(patch.to)
          expect(displayText(result)).toBe(desired)
          expect(displayOffset(result, after.head)).toBe(at)
        }
      }
    }
  }
})
