import { expect, test } from "bun:test"
import { applyChanges } from "../../../shared/text-merge"
import { proposedRanges, toNote, toProposed } from "./proposalPlaces"

const note = "One two three four five six."
const at = (word: string) => ({ from: note.indexOf(word), to: note.indexOf(word) + word.length })
const suggestions = [
  { id: "new", from: 3, to: 3, expected: "", insert: " and a half" },
  { id: "other", ...at("three"), expected: "three", insert: "3" },
  { id: "gone", ...at("five "), expected: "five ", insert: "" },
]
const proposed = applyChanges(note, suggestions)

test("a suggestion's words are found in the text with all of them", () => {
  expect(proposed).toBe("One and a half two 3 four six.")
  const words = [...proposedRanges(suggestions)].map(([id, { from, to }]) => [id, proposed.slice(from, to)])
  expect(words).toEqual([["new", " and a half"], ["other", "3"], ["gone", ""]])
})

test("words of the note that nobody suggests to change are the same words in both", () => {
  for (const word of ["One", "two", "four", "six"]) {
    const { from, to } = at(word),
      there = { from: toProposed(suggestions, from, "start"), to: toProposed(suggestions, to, "end") }
    expect(proposed.slice(there.from, there.to)).toBe(word)
    expect(toNote(suggestions, there)).toEqual({ from, to })
  }
  // A passage around a suggested change is marked with the change in it.
  const whole = { from: toProposed(suggestions, at("two").from, "start"), to: toProposed(suggestions, at("four").to, "end") }
  expect(proposed.slice(whole.from, whole.to)).toBe("two 3 four")
})

test("a passage with suggested words in it, or with words taken out of it, is not one of the note", () => {
  for (const words of ["half", "One and", "3", "two 3 four", "four six"]) {
    const from = proposed.indexOf(words)
    expect(toNote(suggestions, { from, to: from + words.length })).toBeNull()
  }
})
