import { expect, test } from "bun:test"
import { acceptSuggestions, placeSuggestions, type Suggestion } from "../../../shared/suggestion-placement"
import { proposedSource, validateReview } from "./review"

const suggest = (text: string, expected: string, insert: string, id = expected): Suggestion => {
  const from = text.indexOf(expected)
  return { id, from, to: from + expected.length, expected, insert }
}
const NOTE = "One plan for the week. Two plans for the month.\n\nThe last line.\n"

test("a suggestion moves with its text and keeps its words when that text changes", () => {
  const list = [suggest(NOTE, "week", "fortnight"), suggest(NOTE, "last", "final")]
  const moved = placeSuggestions(NOTE, list, [], `Before it all.\n\n${NOTE}`)
  expect(moved.displaced).toEqual([])
  expect(moved.suggestions.map(({ from }) => from)).toEqual(list.map(({ from }) => from + 16))
  const changed = NOTE.replace("last", "very end"),
    lost = placeSuggestions(NOTE, list, [], changed)
  expect(lost.suggestions).toEqual([list[0]!])
  expect(lost.displaced).toMatchObject([{ id: "last", expected: "last", insert: "final" }])
  expect(placeSuggestions(changed, lost.suggestions, lost.displaced, NOTE)).toEqual({ suggestions: list, displaced: [] })
})
test("a word is not found again inside a longer word", () => {
  const list = [suggest(NOTE, "last", "final")],
    { suggestions, displaced } = placeSuggestions(NOTE, list, [], NOTE.replace("The last line", "The lasting line"))
  expect(suggestions).toEqual([])
  expect(displaced).toHaveLength(1)
})
test("accepting one leaves the others where their text is", () => {
  const list = [suggest(NOTE, "week", "whole fortnight"), suggest(NOTE, "last", "final")],
    { text, rest } = acceptSuggestions(NOTE, { suggestions: list, displaced: [] }, new Set(["week"]))
  expect(text).toBe(NOTE.replace("week", "whole fortnight"))
  expect(text.slice(rest.suggestions[0]!.from, rest.suggestions[0]!.to)).toBe("last")
})
test("random edits by other people never move a suggestion to other words", () => {
  const random = (below: number) => Math.floor(Math.random() * below)
  for (let round = 0; round < 1500; round++) {
    // Every word is there once, so the right place is known.
    const words = Array.from({ length: 12 + random(80) }, (_, n) => `w${n}`),
      line = (list: string[]) => list.join(" ")
    const base = line(words),
      list: Suggestion[] = []
    for (let n = random(8); n < words.length && list.length < 5; n += 2 + random(12)) {
      const from = base.search(new RegExp(`\\b${words[n]}\\b`))
      list.push({ id: words[n]!, from, to: from + words[n]!.length, expected: words[n]!, insert: `S${n}` })
    }
    validateReview({ base, suggestions: list })
    const edited = [...words]
    for (let n = 0; n < 1 + random(4); n++) edited.splice(random(edited.length), random(3), ...(random(3) ? [`NEW${n}`] : []))
    const next = line(edited),
      placed = placeSuggestions(base, list, [], next)
    expect([...placed.suggestions, ...placed.displaced].map(({ id }) => id).sort()).toEqual(list.map(({ id }) => id).sort())
    for (const { from, to, expected } of placed.suggestions) {
      expect(next.slice(from, to)).toBe(expected)
      expect(next.search(new RegExp(`\\b${expected}\\b`))).toBe(from)
    }
    validateReview({ base: next, suggestions: placed.suggestions })
    const ids = new Set(placed.suggestions.filter(() => random(2)).map(({ id }) => id)),
      { text, rest } = acceptSuggestions(next, placed, ids)
    expect(proposedSource({ base: text, suggestions: rest.suggestions })).toBe(proposedSource({ base: next, suggestions: placed.suggestions }))
  }
})
