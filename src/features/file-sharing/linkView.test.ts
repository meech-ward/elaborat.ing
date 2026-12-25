import { expect, test } from "bun:test"
import { changeLinkChoices, LINK_VIEW_KEY, readLinkChoices, saveLinkChoices } from "./linkView"

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}
const denied = {
  getItem: () => { throw new Error("storage denied") },
  setItem: () => { throw new Error("storage denied") },
  removeItem: () => { throw new Error("storage denied") },
}

test("a reader's changes are kept on their own, and going back leaves nothing behind", () => {
  const kept = storage({ "elaborating.reading.v1": "{}" })
  expect(readLinkChoices(kept)).toEqual({})
  saveLinkChoices({ textSize: "large", fullHeightDrawings: false }, kept)
  expect(readLinkChoices(kept)).toEqual({ textSize: "large", fullHeightDrawings: false })
  saveLinkChoices({}, kept)
  expect([...kept.values]).toEqual([["elaborating.reading.v1", "{}"]])
})

test("a damaged record or no storage means no changes, never an error", () => {
  expect(readLinkChoices(storage({ [LINK_VIEW_KEY]: "{broken" }))).toEqual({})
  expect(readLinkChoices(storage({ [LINK_VIEW_KEY]: '{"width":"120vw","wideCode":true}' }))).toEqual({ wideCode: true })
  expect(readLinkChoices(denied)).toEqual({})
  expect(() => { saveLinkChoices({ width: "wide" }, denied); saveLinkChoices({}, denied) }).not.toThrow()
})

test("a change goes on top of what another open link changed meanwhile", () => {
  const kept = storage()
  changeLinkChoices({ textSize: "larger" }, kept)
  // As another tab would write it.
  kept.setItem(LINK_VIEW_KEY, '{"textSize":"larger","wideCode":true}')
  expect(changeLinkChoices({ wideTables: true }, kept)).toEqual({ textSize: "larger", wideCode: true, wideTables: true })
  expect(readLinkChoices(kept)).toEqual({ textSize: "larger", wideCode: true, wideTables: true })
})

test("without storage the changes last as long as the page, and storage takes over once it works", () => {
  changeLinkChoices({ textSize: "larger" }, denied)
  changeLinkChoices({ wideTables: true }, denied)
  expect(readLinkChoices(denied)).toEqual({ textSize: "larger", wideTables: true })
  saveLinkChoices({}, denied)
  expect(readLinkChoices(denied)).toEqual({})
  const kept = storage()
  changeLinkChoices({ width: "wide" }, kept)
  expect(readLinkChoices(kept)).toEqual({ width: "wide" })
  expect(readLinkChoices(storage())).toEqual({})
})
