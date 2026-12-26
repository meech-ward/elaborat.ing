import { expect, test } from "bun:test"
import { applyChanges, mergeText } from "../../../shared/text-merge"
import { keptPassages, placeKept } from "./kept"

const base = "# Plan\n\nThe launch is on Monday with the whole team.\n\nBudget stays as it is.\n\nThird.\n"
const mine = base.replace("Monday with the whole team", "Tuesday, after the review").replace("Third.", "Third, mine.")
const theirs = base.replace("Monday with the whole team", "Friday, without the design team").replace("Budget", "The budget")
const merge = mergeText(base, mine, theirs),
  [kept] = keptPassages(merge)

test("the note keeps the other wording and this device keeps mine", () => {
  expect(keptPassages(merge)).toHaveLength(1)
  expect(merge.text).toContain("Friday, without the design team")
  expect(merge.text).toContain("Third, mine.")
  expect(kept!.mine).toContain("Tuesday, after the review")
})
test("mine can still take its place, or join it, after other parts of the note changed", () => {
  for (const text of [merge.text, `New first line.\n\n${merge.text}`, merge.text.replace("The launch is", "Our launch is")]) {
    const use = applyChanges(text, placeKept(text, kept!, "mine")!)
    expect(use).toContain("launch is on Tuesday, after the review.")
    expect(use).not.toContain("Friday")
    const both = applyChanges(text, placeKept(text, kept!, "both")!)
    expect(both).toContain("Friday, without the design team")
    expect(both).toContain("Tuesday, after the review")
  }
})
test("a passage that changed again, or that is there twice, is only offered for copying", () => {
  expect(placeKept(merge.text.replace("design team", "design people"), kept!, "mine")).toBeNull()
  expect(placeKept(merge.text + merge.text, kept!, "mine")).toBeNull()
})
