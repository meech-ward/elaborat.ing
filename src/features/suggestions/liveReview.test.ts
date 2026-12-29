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

test("an addition beside words that are not saved yet waits for them, on either side", () => {
  const none = items({ suggestions: [], displaced: [] }),
    local = "one two private three four",
    add = (from: number) => ({ id: `at-${from}`, from, to: from, expected: "", insert: " new" }),
    [behind, before] = [add("one two private".length), add("one two ".length)]
  for (const item of [behind, before]) expect(storedReview(none, { base: local, suggestions: [item], displaced: [] }, row([]))).toEqual({ suggestions: [], waiting: [item], changed: false })
  // Anything else is stored as before: away from them, beside words taken out, and one that is stored already.
  expect(storedReview(none, { base: local, suggestions: [add(3)], displaced: [] }, row([])).suggestions).toEqual([add(3)])
  expect(storedReview(none, { base: "one three four", suggestions: [add(3)], displaced: [] }, row([])).waiting).toEqual([])
  const old = { ...add(7), id: "old" },
    more = { ...old, insert: " newer" }
  expect(storedReview(items({ suggestions: [old], displaced: [] }), { base: "one two private three four", suggestions: [more], displaced: [] }, row([old])).waiting).toEqual([])
})
