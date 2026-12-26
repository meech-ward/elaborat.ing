import { expect, test } from "bun:test"
import { items, storedReview, type Local } from "./liveReview"

const BASE = "one two three four"
const row = (suggestions: Local["suggestions"], displaced: Local["displaced"] = []) => ({ payload: { base: BASE, suggestions }, displaced })

test("a stored suggestion stays as it is while someone's new words for it have to wait", () => {
  const first = { id: "first", from: 4, to: 7, expected: "two", insert: "2" },
    second = { id: "second", from: 8, to: 13, expected: "three", insert: "3" },
    stored = row([first, second])
  // Here it reaches into the next one, which this copy does not show yet.
  const wider = { ...first, to: 13, expected: "two three", insert: "2 and 3" },
    next = storedReview(items({ suggestions: [first], displaced: [] }), { base: BASE, suggestions: [wider], displaced: [] }, stored)
  expect(next).toEqual({ suggestions: [first, second], waiting: [wider], changed: false })
  // Its text is another one here, and is not in the stored text.
  const elsewhere = storedReview(
    items({ suggestions: [first, second], displaced: [] }),
    { base: "one 2wo three four", suggestions: [{ ...first, expected: "2wo", insert: "zwei" }, second], displaced: [] },
    stored,
  )
  expect(elsewhere.suggestions).toEqual([first, second])
  expect(elsewhere.waiting.map(({ insert }) => insert)).toEqual(["zwei"])
})

test("new words for a stored suggestion take its place, and one taken away is gone", () => {
  const first = { id: "first", from: 4, to: 7, expected: "two", insert: "2" },
    second = { id: "second", from: 8, to: 13, expected: "three", insert: "3" },
    seen = items({ suggestions: [first, second], displaced: [] })
  const both = { ...first, to: 13, expected: "two three", insert: "2 and 3" }
  expect(storedReview(seen, { base: BASE, suggestions: [both], displaced: [] }, row([first, second]))).toEqual({ suggestions: [both], waiting: [], changed: true })
})
