import { expect, test } from "bun:test"
import { applyChanges } from "../../../shared/text-merge"
import { privateLinkChanges } from "./privateLinks"

const moves = [{ from: "notes/guide.md", to: "notes/handbook.md" }]
const after = (path: string, shared: string, text: string, list = moves) => applyChanges(text, privateLinkChanges(path, shared, text, list))

test("a link typed in a private draft follows a move, and the shared text's own links are left to the move", () => {
  const shared = "# Plan\n\nRead [the guide](notes/guide.md).\n"
  expect(after("notes/plan.md", shared, `${shared}\nAnd [again](notes/guide.md), mine.\n`)).toBe(`${shared}\nAnd [again](notes/handbook.md), mine.\n`)
  expect(privateLinkChanges("notes/plan.md", shared, shared, moves)).toEqual([])
  expect(privateLinkChanges("notes/plan.md", shared, `${shared}\nOnly words.\n`, moves)).toEqual([])
})

test("a private picture follows the note into another folder", () => {
  const shared = "# Plan\n\n![Old](../images/old.png)\n"
  expect(after("notes/plan.md", shared, `${shared}\n![New](../images/new.png)\n`, [{ from: "notes/plan.md", to: "notes/deep/plan.md" }])).toBe(
    `${shared}\n![New](../../images/new.png)\n`,
  )
})

test("text that cannot be read as a note is left as it is", () => {
  expect(privateLinkChanges("notes/plan.mdx", "# Plan\n", "# Plan\n\n<Card [x](notes/guide.md)\n", moves)).toEqual([])
})
