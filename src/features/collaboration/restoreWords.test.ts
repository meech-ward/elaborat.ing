import { expect, test } from "bun:test"
import * as Y from "yjs"
import { applyTextChanges, seedLiveDocument } from "../../../shared/live-note"
import { restoreChanges } from "../../../supabase/functions/_shared/liveReviews"

test("restoring a paragraph while someone keeps typing separates both runs of words", () => {
  const old = "First paragraph. a001 a002 a003\n"
  const before = "First paragraph. a010 a011 a012\n"
  const after = " a013"
  const edits = restoreChanges(before, old)
  for (const id of [20, 40]) {
    const writer = seedLiveDocument(before)
    const restore = new Y.Doc()
    Y.applyUpdate(restore, Y.encodeStateAsUpdate(writer))
    writer.clientID = id
    restore.clientID = 30
    const source = writer.getText("source")
    source.insert(before.length - 1, after)
    applyTextChanges(restore, edits)
    expect(restore.getText("source").toString()).toBe(old)
    Y.applyUpdate(restore, Y.encodeStateAsUpdate(writer))
    Y.applyUpdate(writer, Y.encodeStateAsUpdate(restore))
    expect(source.toString()).toBe(restore.getText("source").toString())
    expect(source.toString().trim().split(" ").sort()).toEqual((old.trim() + after).split(" ").sort())
  }
})

test("a restore changes exactly the requested text around line endings and untouched words", () => {
  for (const [before, after] of [
    ["An old line\r\nOne last line", "An older line\r\nOne new line"],
    ["A line now\nA line now", "A line later\nA line later"],
    ["one word only", "one only"],
    ["one", "one more"],
    ["a line gone", "a line"],
    ["old", "new"],
  ]) {
    const doc = seedLiveDocument(before)
    applyTextChanges(doc, restoreChanges(before, after))
    expect(doc.getText("source").toString()).toBe(after)
  }
})
