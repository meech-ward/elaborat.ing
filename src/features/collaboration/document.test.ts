import { describe, expect, test } from "bun:test"
import * as Y from "yjs"
import {
  applyLiveEdits,
  changesFromDelta,
  seedLiveDocument,
  decodeBytes,
  encodeBytes,
  findLiveEdits,
  LIVE_LOCAL,
  LIVE_REMOTE,
  replacementEdit,
  validateLiveDocument,
} from "../../../shared/live-note"

function peers(source: string) {
  const a = seedLiveDocument(source)
  const b = seedLiveDocument("")
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), LIVE_REMOTE)
  return { a, b }
}

describe("shared Markdown source", () => {
  test("simultaneous edits converge without replacing an unrelated passage", () => {
    const { a, b } = peers("First paragraph.\n\nLast paragraph.")
    applyLiveEdits(a, findLiveEdits(a.getText("source").toString(), [{ expected: "First", insert: "Human" }]))
    applyLiveEdits(b, findLiveEdits(b.getText("source").toString(), [{ expected: "Last", insert: "Agent" }]))
    const aUpdate = Y.encodeStateAsUpdate(a)
    const bUpdate = Y.encodeStateAsUpdate(b)
    Y.applyUpdate(a, bUpdate, LIVE_REMOTE)
    Y.applyUpdate(b, aUpdate, LIVE_REMOTE)
    expect(validateLiveDocument(a)).toBe("Human paragraph.\n\nAgent paragraph.")
    expect(validateLiveDocument(b)).toBe(validateLiveDocument(a))
    Y.applyUpdate(a, bUpdate, LIVE_REMOTE)
    expect(validateLiveDocument(a)).toBe(validateLiveDocument(b))
    a.destroy()
    b.destroy()
  })

  test("local undo leaves remote edits intact", () => {
    const { a, b } = peers("One.\n\nTwo.")
    const undo = new Y.UndoManager(a.getText("source"), { trackedOrigins: new Set([LIVE_LOCAL]) })
    applyLiveEdits(a, findLiveEdits(a.getText("source").toString(), [{ expected: "One", insert: "Human" }]))
    applyLiveEdits(b, findLiveEdits(b.getText("source").toString(), [{ expected: "Two", insert: "Agent" }]))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b), LIVE_REMOTE)
    undo.undo()
    expect(validateLiveDocument(a)).toBe("One.\n\nAgent.")
    undo.redo()
    expect(validateLiveDocument(a)).toBe("Human.\n\nAgent.")
    undo.destroy()
    a.destroy()
    b.destroy()
  })

  test("all expected ranges validate before any edit happens", () => {
    const doc = seedLiveDocument("abc def")
    expect(() =>
      applyLiveEdits(doc, [
        { from: 0, to: 3, expected: "abc", insert: "first" },
        { from: 4, to: 7, expected: "old", insert: "second" },
      ]),
    ).toThrow("passage changed")
    expect(validateLiveDocument(doc)).toBe("abc def")
    doc.destroy()
  })

  test("a unique expected passage can move; changed or ambiguous passages refuse", () => {
    expect(findLiveEdits("New section.\n\nExact passage.", [{ expected: "Exact passage.", insert: "Replacement." }])[0].from).toBe(14)
    expect(() => findLiveEdits("Changed passage.", [{ expected: "Exact passage.", insert: "Replacement." }])).toThrow("passage changed")
    expect(() => findLiveEdits("same same", [{ expected: "same", insert: "new" }])).toThrow("more than once")
  })

  test("fallback ranges keep surrogate pairs intact", () => {
    const doc = seedLiveDocument("A 😀 B")
    const edits = replacementEdit("A 😀 B", "A 😁 B")
    applyLiveEdits(doc, edits)
    expect(validateLiveDocument(doc)).toBe("A 😁 B")
    expect(() => applyLiveEdits(doc, [{ from: 3, to: 4, expected: "\uDE01", insert: "" }])).toThrow("Unicode")
    doc.destroy()
  })

  test("delta preserves separate unchanged ranges", () => {
    expect(changesFromDelta([{ retain: 2 }, { delete: 2 }, { insert: "hello" }, { retain: 5 }, { insert: "!" }])).toEqual([
      { from: 2, to: 4, insert: "hello" },
      { from: 9, to: 9, insert: "!" },
    ])
  })

  test("text typed inside a passage stays beside its words while someone rewrites the passage", () => {
    const paragraph = "The plan is to ship on Friday with two people."
    const agent = seedLiveDocument(`# Plan\n\n${paragraph}\n`),
      ana = seedLiveDocument(`# Plan\n\n${paragraph}\n`),
      ben = seedLiveDocument(`# Plan\n\n${paragraph}\n`)
    const type = (doc: Y.Doc, after: string, insert: string) =>
      doc.getText("source").insert(doc.getText("source").toString().indexOf(after) + after.length, insert)
    type(ana, "ship", " (Ana)")
    type(ben, "two", " or more")
    const rewritten = "Our plan is to ship on Monday with two good people."
    applyLiveEdits(agent, findLiveEdits(agent.getText("source").toString(), [{ expected: paragraph, insert: rewritten }]))
    expect(agent.getText("source").toString()).toBe(`# Plan\n\n${rewritten}\n`)
    for (const doc of [ana, ben]) Y.applyUpdate(agent, Y.encodeStateAsUpdate(doc))
    expect(agent.getText("source").toString()).toMatch(
      /^# Plan\n\nOur plan is to ship \(Ana\) on Monday with two( or more good| good or more) people\.\n$/,
    )
    for (const doc of [agent, ana, ben]) doc.destroy()
  })

  test("durable encoded state survives a restart", () => {
    const original = seedLiveDocument("before")
    applyLiveEdits(original, [{ from: 0, to: 6, expected: "before", insert: "after 😀" }])
    const persisted = encodeBytes(Y.encodeStateAsUpdate(original))
    original.destroy()
    const recovered = seedLiveDocument("")
    Y.applyUpdate(recovered, decodeBytes(persisted))
    expect(validateLiveDocument(recovered)).toBe("after 😀")
    recovered.destroy()
  })

  test("non-text roots and unresolved dependencies are refused", () => {
    const malicious = seedLiveDocument("source")
    malicious.getMap("other").set("key", "value")
    expect(() => validateLiveDocument(malicious)).toThrow("Unknown shared")
    malicious.destroy()
    const source = seedLiveDocument("a")
    const before = Y.encodeStateVector(source)
    source.getText("source").insert(1, "b")
    const dependent = Y.encodeStateAsUpdate(source, before)
    const empty = seedLiveDocument("")
    Y.applyUpdate(empty, dependent)
    expect(() => validateLiveDocument(empty)).toThrow("missing edits")
    source.destroy()
    empty.destroy()
  })
})
