import { describe, expect, it } from "bun:test"
import type { SourcePatch } from "@/features/document"
import { createSourceBuffer, createSourceHandoff, type SourceEditorApi } from "./sourceBuffer"

const insert = (at: number, value: string): SourcePatch => ({ from: at, to: at, insert: value, expected: "" })
const replace = (text: string, from: number, to: number, value: string): SourcePatch => ({ from, to, insert: value, expected: text.slice(from, to) })

function buffer(initial: string) {
  const heard: string[] = []
  return { heard, buffer: createSourceBuffer(initial, (text) => heard.push(text)) }
}

describe("createSourceBuffer", () => {
  it("applies patches against the text before them, and reports each change", () => {
    const { buffer: b, heard } = buffer("one two three")
    b.applyPatches([replace("one two three", 0, 3, "ONE"), replace("one two three", 8, 13, "THREE")])
    expect(b.getValue()).toBe("ONE two THREE")
    expect(heard).toEqual(["ONE two THREE"])
  })

  it("undoes a group of rendered patches as one step and ungrouped ones one at a time, newest first", () => {
    const { buffer: b } = buffer("ab")
    b.applyPatches([insert(2, "c")], { group: "s:1", before: { anchor: 2, head: 2 }, after: { anchor: 3, head: 3 } })
    b.applyPatches([insert(3, "d")], { group: "s:1", after: { anchor: 4, head: 4 } })
    b.applyPatches([insert(0, "-")])
    expect(b.getValue()).toBe("-abcd")
    expect(b.history("undo", false).text).toBe("abcd")
    // The group's step returns the selection from before its first patch.
    expect(b.history("undo", false)).toEqual({ text: "ab", selection: { anchor: 2, head: 2 } })
    expect(b.history("undo", false).text).toBe("ab")
    // Redo restores the selection after the group's last patch.
    expect(b.history("redo", false)).toEqual({ text: "abcd", selection: { anchor: 4, head: 4 } })
    expect(b.history("redo", false).text).toBe("-abcd")
  })

  it("puts the caret after the first changed text for an edit that does not say where the person was", () => {
    const { buffer: b } = buffer("# Kid\n\ntable\n")
    b.applyPatches([insert(13, "\nBelow\n")])
    expect(b.history("undo", false)).toEqual({ text: "# Kid\n\ntable\n", selection: { anchor: 13, head: 13 } })
    expect(b.history("redo", false).selection).toEqual({ anchor: 20, head: 20 })
    // Two places in one edit.
    const text = b.getValue()
    b.applyPatches([replace(text, 2, 5, "Child"), replace(text, 7, 12, "")])
    expect(b.history("undo", false)).toEqual({ text, selection: { anchor: 5, head: 5 } })
    expect(b.history("redo", false).selection).toEqual({ anchor: 7, head: 7 })
  })

  it("starts a new step when the group changes, and after undo or redo", () => {
    const { buffer: b } = buffer("")
    b.applyPatches([insert(0, "a")], { group: "s:1" })
    b.applyPatches([insert(1, "b")], { group: "s:2" })
    b.history("undo", false)
    b.history("redo", false)
    b.applyPatches([insert(2, "c")], { group: "s:2" })
    expect(b.history("undo", false).text).toBe("ab")
    expect(b.history("undo", false).text).toBe("a")
  })

  it("drops what could be redone when an edit follows an undo", () => {
    const { buffer: b } = buffer("x")
    b.applyPatches([insert(1, "1")])
    b.history("undo", false)
    b.applyPatches([insert(1, "2")])
    expect(b.history("redo", false).text).toBe("x2")
    expect(b.getValue()).toBe("x2")
  })

  it("leaves the text alone for undo and redo while read-only", () => {
    const { buffer: b, heard } = buffer("x")
    b.applyPatches([insert(1, "1")])
    expect(b.history("undo", true).text).toBe("x1")
    expect(heard).toEqual(["x1"])
    expect(b.steps().map((step) => step.kind)).toEqual(["patches"])
  })

  it("has nothing to undo in a group of edits that ended where it started", () => {
    const { buffer: b, heard } = buffer("a")
    b.applyPatches([insert(1, "b")])
    b.applyPatches([insert(2, "c")], { group: "code", unshown: true })
    b.applyPatches([{ from: 2, to: 3, expected: "c", insert: "" }], { group: "code", unshown: true })
    expect(b.getValue()).toBe("ab")
    expect(b.history("undo", false).text).toBe("a")
    expect(heard).toEqual(["ab", "abc", "ab", "a"])
    expect(b.history("redo", false).text).toBe("ab")
    expect(b.history("redo", false).text).toBe("ab")
  })

  it("keeps a format as one step of its own that ends the rendered group", () => {
    const { buffer: b } = buffer("a")
    b.applyPatches([insert(1, "b")], { group: "s:1" })
    b.replaceAll("# ab\n")
    b.applyPatches([insert(5, "c")], { group: "s:1" })
    expect(b.history("undo", false).text).toBe("# ab\n")
    expect(b.history("undo", false).text).toBe("ab")
    expect(b.history("undo", false).text).toBe("a")
  })

  it("records the steps to replay from its base, and an outside replacement starts over", () => {
    const { buffer: b, heard } = buffer("a")
    b.applyPatches([insert(1, "b")], { group: "s:1" })
    b.history("undo", false)
    b.replaceAll("A")
    expect(b.base()).toBe("a")
    expect(b.steps()).toEqual([
      { kind: "patches", patches: [insert(1, "b")], options: { group: "s:1" } },
      { kind: "history", direction: "undo" },
      { kind: "format", text: "A" },
    ])
    b.setValue("reloaded")
    expect(heard.at(-1)).toBe("reloaded")
    expect(b.base()).toBe("reloaded")
    expect(b.steps()).toEqual([])
    expect(b.history("undo", false).text).toBe("reloaded")
  })
})

describe("createSourceHandoff", () => {
  function handoff(text = "a") {
    const heard: string[] = []
    const onChange = (next: string) => void heard.push(next)
    const h = createSourceHandoff(text, 1)
    h.connect({ onChange, readOnly: false })
    return { h, heard, setReadOnly: (readOnly: boolean) => h.connect({ onChange, readOnly }) }
  }

  it("keeps edits in the buffer until the editor attaches, and sends every call to the editor after", () => {
    const { h, heard, setReadOnly } = handoff("a")
    h.api.applyExternalPatches([insert(1, "b")])
    expect(heard).toEqual(["ab"])
    setReadOnly(true)
    expect(h.api.history("undo").text).toBe("ab")
    setReadOnly(false)
    expect(h.api.history("undo").text).toBe("a")

    const calls: string[] = []
    const editor: SourceEditorApi = {
      formatSource: async () => (calls.push("format"), true),
      applyExternalPatches: () => void calls.push("patch"),
      history: (direction) => (calls.push(direction), { text: "", selection: { anchor: 0, head: 0 } }),
      applyOutside: (_changes, before, text) => void calls.push(`${before} to ${text}`),
      focus: () => void calls.push("focus"),
      revealRange: (from, to, focus) => void calls.push(`reveal ${from}-${to} ${focus}`),
      place: () => ({ top: 1 }),
      showPlace: (place) => void calls.push(`place ${JSON.stringify(place)}`),
    }
    // Before it shows, nobody has a place in the editor, and one to show waits for it.
    expect(h.api.place()).toBeNull()
    h.api.showPlace({ selection: { anchor: 0, head: 1 } })
    h.api.revealRange(0, 1, true)
    h.attach(editor)
    expect(h.attached()).toBe(true)
    expect(h.api.place()).toEqual({ top: 1 })
    h.api.applyExternalPatches([insert(1, "c")])
    h.api.history("redo")
    h.api.applyOutside([insert(1, "c")], "a", "ac")
    h.api.focus()
    expect(calls).toEqual(['place {"selection":{"anchor":0,"head":1}}', "reveal 0-1 true", "patch", "redo", "a to ac", "focus"])
    expect(h.buffer.getValue()).toBe("a")
    h.detach()
    expect(h.attached()).toBe(false)
  })

  it("never sends the saved file as a proposal when switching between the file and a review", () => {
    const h = createSourceHandoff("First.", 1)
    const edits: string[] = []
    const onChange = h.documentSync.editsOnly((text: string) => { edits.push(text) })
    h.connect({ onChange, readOnly: false })
    h.documentSync.receive(h.buffer, { text: "One. First.", docId: 2 })
    h.documentSync.receive(h.buffer, { text: "Suggested.", docId: -1 })
    expect(edits).toEqual([])
    h.api.applyExternalPatches([insert(9, " change")])
    expect(edits).toEqual(["Suggested change."])
    h.documentSync.receive(h.buffer, { text: "Three. First.", docId: 3 })
    expect(edits).toEqual(["Suggested change."])
  })

  it("tells the parent's echo of a buffer edit from an outside replacement", () => {
    const { h, heard } = handoff("a")
    h.api.applyExternalPatches([insert(1, "b")])
    h.api.applyExternalPatches([insert(2, "c")])
    // The parent acknowledges the older text after the newer edit: not a replacement.
    expect(h.documentSync.receive(h.buffer, { text: "ab", docId: 1 })).toBe(false)
    expect(h.buffer.getValue()).toBe("abc")
    expect(h.api.history("undo").text).toBe("ab")
    // A reload with other text replaces the buffer and its history.
    expect(h.documentSync.receive(h.buffer, { text: "saved", docId: 2 })).toBe(true)
    expect(heard.at(-1)).toBe("saved")
    expect(h.buffer.steps()).toEqual([])
  })

  it("asks the owner of the history first, and goes back its own steps when that has no answer", () => {
    const asked: string[] = []
    let owns = true
    const h = createSourceHandoff("a", 1)
    const historyOwner = (direction: string) => {
      asked.push(direction)
      return owns ? { text: "shared", selection: { anchor: 2, head: 2 } } : null
    }
    h.connect({ onChange: () => {}, readOnly: false, historyOwner })
    h.api.applyExternalPatches([insert(1, "b")])
    expect(h.api.history("undo")).toEqual({ text: "shared", selection: { anchor: 2, head: 2 } })
    expect(h.buffer.getValue()).toBe("ab")
    owns = false
    expect(h.api.history("undo").text).toBe("a")
    expect(h.api.history("redo").text).toBe("ab")
    expect(asked).toEqual(["undo", "undo", "redo"])
    // Nothing can be undone in a file that cannot be changed, whoever owns the history.
    owns = true
    h.connect({ onChange: () => {}, readOnly: true, historyOwner })
    expect(h.api.history("undo").text).toBe("ab")
    expect(asked).toHaveLength(3)
  })

  it("takes a change from outside in place, without a step of its own, and shows it on the touch editor", () => {
    const { h, heard } = handoff("one\r\ntwo\r\n")
    const shown: unknown[] = []
    h.attachSurface({
      focus: () => {},
      revealRange: () => {},
      place: () => null,
      showPlace: () => {},
      applyOutside: (...change) => void shown.push(change),
    })
    h.api.applyExternalPatches([insert(8, "2")], { after: { anchor: 9, head: 9 } })
    h.api.applyOutside([insert(0, "zero\r\n")], "one\r\ntwo2\r\n", "zero\r\none\r\ntwo2\r\n")
    expect(h.buffer.getValue()).toBe("zero\r\none\r\ntwo2\r\n")
    expect(shown).toEqual([[[insert(0, "zero\r\n")].map(({ from, to, insert }) => expect.objectContaining({ from, to, insert })), "one\r\ntwo2\r\n", "zero\r\none\r\ntwo2\r\n", undefined]])
    // Its history is kept elsewhere: nothing to undo here, and the caret went along.
    expect(h.buffer.steps()).toEqual([])
    expect(h.buffer.base()).toBe(h.buffer.getValue())
    expect(h.api.history("undo")).toEqual({ text: "zero\r\none\r\ntwo2\r\n", selection: { anchor: 15, head: 15 } })
    // The parent's echo is no replacement.
    expect(h.documentSync.receive(h.buffer, { text: heard.at(-1)!, docId: 1 })).toBe(false)
    // Undo kept elsewhere says where the caret goes.
    h.api.applyOutside([{ from: 14, to: 15, insert: "" }], h.buffer.getValue(), "zero\r\none\r\ntwo\r\n", { anchor: 11, head: 14 })
    expect(h.buffer.history("undo", false).selection).toEqual({ anchor: 11, head: 14 })
  })

  it("finds what changed itself when it showed another text until just now", () => {
    const { h } = handoff("a proposal\nend\n")
    h.api.applyExternalPatches([insert(14, "!")], { after: { anchor: 15, head: 15 } })
    h.api.applyOutside([insert(0, "new ")], "the note\nend!\n", "new the note\nend!\n")
    expect(h.api.history("undo")).toEqual({ text: "new the note\nend!\n", selection: { anchor: 17, head: 17 } })
  })

  it("says what was typed only to who keeps the history", () => {
    const heard: unknown[] = []
    const h = createSourceHandoff("a", 1)
    const onChange = (...change: unknown[]) => void heard.push(change)
    const typed = { group: "g", before: { anchor: 1, head: 1 }, after: { anchor: 2, head: 2 } }
    h.connect({ onChange, readOnly: false })
    h.api.applyExternalPatches([insert(1, "b")], typed)
    h.connect({ onChange, readOnly: false, historyOwner: () => null })
    h.api.applyExternalPatches([insert(2, "c")], typed)
    h.api.applyOutside([insert(0, "-")], "abc", "-abc")
    expect(heard).toEqual([["ab"], ["abc", [insert(2, "c")], typed], ["-abc"]])
  })

  it("formats in the buffer as one undoable step", async () => {
    const { h } = handoff("#   Title\n\nText")
    expect(await h.api.formatSource()).toBe(true)
    expect(h.buffer.getValue()).toBe("# Title\n\nText\n")
    expect(await h.api.formatSource()).toBe(false)
    expect(h.api.history("undo").text).toBe("#   Title\n\nText")
  })
})

it("a grouped edit with several replacements undoes in the transformed coordinate space", () => {
  const b = createSourceBuffer("abcdef", () => {})
  b.applyPatches([replace("abcdef",4,6,"z"),replace("abcdef",1,2,"123")], {group:"typing"})
  expect(b.getValue()).toBe("a123cdz")
  b.applyPatches([insert(2,"X")], {group:"typing"})
  expect(b.history("undo",false).text).toBe("abcdef")
  expect(b.history("redo",false).text).toBe("a1X23cdz")
})

it("adjacent deletions restore in the original order", () => {
  const b = createSourceBuffer("abc", () => {})
  b.applyPatches([replace("abc",0,1,""),replace("abc",1,2,"")])
  expect(b.history("undo",false).text).toBe("abc")
})

it("Format goes in beside what was typed while it worked, where others write too", async () => {
  let text = ""
  const handoff = createSourceHandoff("# A\n\n\n\n*  one\n*  two\n", 1)
  handoff.connect({ onChange: (next) => (text = next), readOnly: false, historyOwner: () => null })
  const formatting = handoff.api.formatSource()
  handoff.buffer.applyOutside([{ from: 3, to: 3, insert: " title" }], "# A title\n\n\n\n*  one\n*  two\n")
  expect(await formatting).toBe(true)
  expect(text).toBe("# A title\n\n- one\n- two\n")
})
