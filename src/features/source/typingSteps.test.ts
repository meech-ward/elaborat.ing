import { expect, it } from "bun:test"
import type { SourcePatch } from "../document"
import { createTypingSteps } from "./typingSteps"

/** Types into an empty text and says which edits became one step, as their texts. */
function typist() {
  const steps = createTypingSteps(),
    groups = new Map<string, string>()
  let at = 0,
    now = 0
  const edit = (patches: SourcePatch[], label: string, composing = false) => {
    const group = steps.next(patches, at, composing, now)
    groups.set(group, (groups.get(group) ?? "") + label)
  }
  return {
    steps,
    type(text: string, composing = false) {
      for (const letter of text) {
        edit([{ from: at, to: at, insert: letter, expected: "" }], letter, composing)
        at += letter.length
        now += 50
      }
    },
    insert(text: string) {
      edit([{ from: at, to: at, insert: text, expected: "" }], text)
      at += text.length
    },
    backspace(text: string) {
      edit([{ from: at - text.length, to: at, insert: "", expected: text }], "<")
      at -= text.length
    },
    edit,
    wait: (ms: number) => (now += ms),
    made: () => [...groups.values()],
  }
}

it("makes a step a word, with the space before it", () => {
  const t = typist()
  t.type("one two  three")
  expect(t.made()).toEqual(["one", " two", "  three"])
})
it("starts a new step after a pause, after going elsewhere, and at Enter", () => {
  const t = typist()
  t.type("ab")
  t.wait(1000)
  t.type("cd")
  t.steps.stop()
  t.type("ef")
  t.insert("\n  ")
  t.type("gh")
  expect(t.made()).toEqual(["ab", "cd", "ef", "\n  gh"])
})
it("keeps deleting apart from typing, and what is pasted by itself", () => {
  const t = typist()
  t.type("abc")
  t.backspace("c")
  t.backspace("b")
  t.type("d")
  t.insert("pasted text")
  t.type("e")
  t.backspace("a whole word")
  t.type("f")
  expect(t.made()).toEqual(["abc", "<<", "d", "pasted text", "e", "<", "f"])
})
it("joins what several carets type, and what is composed", () => {
  const t = typist()
  t.type("日本", true)
  t.edit([{ from: 0, to: 2, insert: "二本", expected: "日本" }], "+", true)
  t.steps.stop()
  const both = (insert: string, from: number) => [0, 9].map((line) => ({ from: line + from, to: line + from, insert, expected: "" }))
  t.edit(both("x", 0), "x")
  t.edit(both("y", 1), "y")
  expect(t.made()).toEqual(["日本+", "xy"])
})
