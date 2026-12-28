import { describe, expect, test } from "bun:test"
import type { SourcePatch } from "@/features/document"
import { applyChanges } from "../../../shared/text-merge"
import { LiveView, REMOTE_SHOWN_MS } from "./liveView"
import { createTestTextStore } from "./testTextStore"

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A view of `text`: `at` is where the marker "|" stands in it. */
function open(marked: string, format: "md" | "mdx" = "md") {
  const at = marked.indexOf("|")
  const text = marked.replace("|", "")
  const store = createTestTextStore(text, format)
  const view = new LiveView(store)
  let caret = at
  return {
    store,
    view,
    /** Type at the caret, a letter at a time, as the rendered view sends it. */
    type(letters: string) {
      for (const letter of letters) {
        const { document } = view.snapshot()
        view.patch(document.revision, [{ from: caret, to: caret, insert: letter, expected: "" }], {
          group: "typing",
          before: { anchor: caret, head: caret },
          after: { anchor: caret + 1, head: caret + 1 },
        })
        caret++
      }
    },
    patch(...patches: SourcePatch[]) {
      view.patch(view.snapshot().document.revision, patches)
    },
    /** Show what waits, now. */
    take() {
      const { incoming } = view.snapshot()
      if (incoming) view.taken(incoming)
      return incoming
    },
    live: () => store.snapshot().text,
    shown: () => view.snapshot().document.text,
  }
}
const add = (from: number, insert: string) => ({ from, to: from, insert })

describe("text both write at one place", () => {
  const place: [string, string, string, string, string][] = [
    ["the person's words stay together", "Alpha| omega", " THEIRS", "mine", "Alphamine THEIRS omega"],
    ["at the end of a paragraph someone goes on with", "Alpha|\n\nNext\n", " and more.", " mine", "Alpha mine and more.\n\nNext\n"],
    ["below whole lines added above", "One\n\n|Two\n", "Added\n\n", "mine", "One\n\nAdded\n\nmineTwo\n"],
    ["below whole lines, with CRLF", "One\r\n\r\n|Two\r\n", "Added\r\n\r\n", "mine", "One\r\n\r\nAdded\r\n\r\nmineTwo\r\n"],
    ["before a paragraph added after it", "One|", "\n\nAdded", "mine", "Onemine\n\nAdded"],
    ["before words added at the same line's start", "One\n\n|Two\n", "Their ", "mine", "One\n\nmineTheir Two\n"],
  ]
  for (const [name, before, theirs, mine, after] of place) {
    test(name, () => {
      const note = open(before)
      note.store.others([add(before.indexOf("|"), theirs)])
      note.type(mine)
      expect(note.live()).toBe(after)
      expect(note.shown()).toBe(before.replace("|", mine))
    })
    test(`${name}, a letter at a time from both`, () => {
      const note = open(before)
      let at = before.indexOf("|")
      for (const letter of theirs) note.store.others([add(at++, letter)])
      note.type(mine)
      expect(note.live()).toBe(after)
    })
  }

  test("a new paragraph goes below words added to the one it leaves", () => {
    const note = open("Alpha|\n\nNext\n")
    note.store.others([add(5, " and more.")])
    note.patch({ ...add(5, "\n\nm"), expected: "" })
    expect(note.live()).toBe("Alpha and more.\n\nm\n\nNext\n")
  })
})

describe("someone changes the words typed in", () => {
  test("the paragraph is deleted: what is typed stays there, on a line of its own", async () => {
    const note = open("One\n\nTwo| words\n\nThree\n")
    note.type("a")
    note.store.others([{ from: 5, to: 17, insert: "" }])
    note.type("bc")
    expect(note.live()).toBe("One\n\nbc\n\nThree\n")
    expect(note.shown()).toBe("One\n\nTwoabc words\n\nThree\n")
    await pause(REMOTE_SHOWN_MS + 20)
    note.take()
    expect(note.shown()).toBe(note.live())
  })

  const moves: [string, string, string, string][] = [
    ["a paragraph moved down", "One\n\nTwo| words\n\nThree\n", "One\n\nThree\n\nTwo words\n", "One\n\nThree\n\nTwomine words\n"],
    ["a paragraph moved up", "One\n\nThree\n\nTwo| words\n", "Two words\n\nOne\n\nThree\n", "Twomine words\n\nOne\n\nThree\n"],
    ["a paragraph put in a component", "One\n\nTwo| words\n", "One\n\n<Note>\n\nTwo words\n\n</Note>\n", "One\n\n<Note>\n\nTwomine words\n\n</Note>\n"],
    ["a list's item moved down", "- [ ] One|\n- [x] Two\n", "- [x] Two\n- [ ] One\n", "- [x] Two\n- [ ] Onemine\n"],
    ["a list's item taken out", "- One\n- Two|\n- Three\n", "- One\n- Three\n", "- One\n- mine\n- Three\n"],
    ["a list's only item taken out", "One\n\n- Two|\n\nThree\n", "One\n\nThree\n", "One\n\n- mine\n\nThree\n"],
  ]
  for (const [name, before, theirs, after] of moves)
    for (const [ends, eol] of [["", "\n"], [", with CRLF", "\r\n"]])
      test(`${name}${ends}: what is typed goes with it`, () => {
        const [from, to, then] = [before, theirs, after].map((text) => text.replaceAll("\n", eol))
        const note = open(from)
        note.store.othersWrite(to)
        note.type("mine")
        expect(note.live()).toBe(then)
        const { incoming, document } = note.view.snapshot()
        expect(applyChanges(document.text, incoming!.changes)).toBe(then)
        note.store.history("undo")
        expect(note.live()).not.toContain("mine")
      })

  test("a table's row moved: what is typed in its cell goes with it", () => {
    const store = createTestTextStore("| A |\n| - |\n| One |\n| Two |\n", "md")
    const view = new LiveView(store)
    store.othersWrite("| A |\n| - |\n| Two |\n| One |\n")
    view.patch(1, [{ from: 14, to: 17, expected: "One", insert: "One mine" }], { field: true })
    expect(store.snapshot().text).toBe("| A |\n| - |\n| Two |\n| One mine |\n")
  })

  test("all of a field is taken out: its text is refused, not written into what was around it", () => {
    const fields: [string, string, string][] = [
      ['<Note title="NAME">\n\nText\n\n</Note>\n', ' title="NAME"', '"NAME"'],
      ["One\n\n<Note>\n\nText\n\n</Note>\n", "<Note>\n\nText\n\n</Note>\n", "Text"],
      ["| A |\n| - |\n| One |\n| Two |\n", "| One |\n", "One"],
    ]
    for (const [text, gone, field] of fields) {
      const store = createTestTextStore(text, "mdx")
      const view = new LiveView(store)
      const from = text.indexOf(field)
      store.others([{ from: text.indexOf(gone), to: text.indexOf(gone) + gone.length, insert: "" }])
      const left = store.snapshot().text
      expect(() => view.patch(1, [{ from, to: from + field.length, expected: field, insert: `${field}x` }], { field: true })).toThrow("taken this text out")
      expect(store.snapshot().text).toBe(left)
      expect(view.snapshot().document).toMatchObject({ text, revision: 1 })
    }
  })

  test("only the words of a field are taken out: what is typed goes in", () => {
    const text = '<Note title="NAME">'
    const store = createTestTextStore(text, "mdx")
    const view = new LiveView(store)
    store.others([{ from: 13, to: 17, insert: "" }])
    view.patch(1, [{ from: 12, to: 18, expected: '"NAME"', insert: '"NAMEabc"' }], { field: true })
    expect(store.snapshot().text).toBe('<Note title="abc">')
  })

  test("the paragraph is written again: what is typed stays beside the words that remain", () => {
    const note = open("Alpha beta| gamma delta\n")
    note.store.othersWrite("Alpha beta changed here, gamma delta and more\n")
    note.type(" mine")
    expect(note.live()).toBe("Alpha beta mine changed here, gamma delta and more\n")
  })

  test("a word both replace keeps both words", () => {
    const note = open("Alpha| beta gamma\n")
    note.store.others([{ from: 6, to: 10, insert: "THEIRS" }])
    note.patch({ from: 6, to: 10, insert: "MINE", expected: "beta" })
    expect(note.live()).toContain("MINE")
    expect(note.live()).toContain("THEIRS")
    expect(note.live()).not.toContain("beta")
  })

  test("a word replaced at a line's start stays below lines added above", () => {
    const note = open("One\n\n|Two words\n")
    note.store.others([add(5, "Added\n\n")])
    note.patch({ from: 5, to: 8, insert: "Mine", expected: "Two" })
    expect(note.live()).toBe("One\n\nAdded\n\nMine words\n")
  })
})

describe("edits of the view", () => {
  test("several changes at once keep to their places", () => {
    const note = open("|one two three four\r\nfive six\r\n")
    note.store.others([add(3, "A"), { from: 8, to: 13, insert: "B" }, add(24, "C")])
    note.patch(
      { from: 4, to: 7, insert: "2", expected: "two" },
      { from: 0, to: 0, insert: "> ", expected: "" },
      { from: 20, to: 20, insert: "> ", expected: "" },
      { from: 0, to: 3, insert: "1", expected: "one" },
    )
    expect(note.shown()).toBe("> 1 2 three four\r\n> five six\r\n")
    expect(note.live()).toBe("> 1A 2 B four\r\n> fiveC six\r\n")
  })

  test("a field that sends all of its text changes only what was typed in it", () => {
    const fields: [string, string, string, string, string, string][] = [
      // the text, what the field held and what it sends, what another adds before what, and the result
      ['<Note title="Heading">', '"Heading"', '"Heading mine"', "New ", "Heading", '<Note title="New Heading mine">'],
      ["| one two | b |", "one two", "one two mine", "their ", "two", "| one their two mine | b |"],
      ["a\r\nb\r\nc", "a\r\nb\r\nc", "a mine\r\nb\r\nc more", "x", "b", "a mine\r\nxb\r\nc more"],
      ["\u{1F600} end", "\u{1F600} end", "\u{1F601} end", "the ", "end", "\u{1F601} the end"],
    ]
    for (const [text, expected, insert, theirs, before, result] of fields) {
      const note = open(`|${text}`)
      note.store.others([add(text.indexOf(before), theirs)])
      note.patch({ from: text.indexOf(expected), to: text.indexOf(expected) + expected.length, expected, insert })
      expect(note.live()).toBe(result)
      expect(note.shown()).toBe(text.replace(expected, insert))
    }
  })

  test("is refused when it is not of the text shown", () => {
    const note = open("One| two\n")
    const { document } = note.view.snapshot()
    note.type("x")
    expect(() => note.view.patch(document.revision, [{ ...add(0, "y"), expected: "" }])).toThrow("stale revision")
    expect(() => note.patch({ from: 0, to: 3, insert: "", expected: "Two" })).toThrow("expected-text mismatch")
    expect(note.live()).toBe("Onex two\n")
  })

  test("changes nothing when the store refuses it", () => {
    const note = open("One| two\n")
    note.store.others([add(0, "A")])
    const edit = note.store.edit
    const view = new LiveView({
      ...note.store,
      edit: () => {
        throw new Error("too large")
      },
    })
    expect(() => view.patch(1, [{ ...add(3, "x"), expected: "" }])).toThrow("too large")
    expect(view.snapshot().document).toMatchObject({ text: "AOne two\n", revision: 1 })
    note.store.edit = edit
    note.type("x")
    expect(note.live()).toBe("AOnex two\n")
  })

  test("a change that changes nothing makes no revision", () => {
    const note = open("One| two\n")
    note.patch({ from: 0, to: 3, insert: "One", expected: "One" })
    expect(note.view.snapshot().document.revision).toBe(1)
  })

  test("are shown at once in the note's other views", () => {
    const note = open("One| two\n")
    const other = new LiveView(note.store)
    note.type("x")
    const incoming = other.snapshot().incoming
    expect(incoming).toMatchObject({ document: { text: "Onex two\n", revision: 2 }, changes: [{ from: 3, to: 3, insert: "x" }] })
    expect(note.view.snapshot().incoming).toBeNull()
  })
})

describe("what waits to be shown", () => {
  test("others' changes come together, the person's own at once", async () => {
    const note = open("One two\n|")
    note.store.others([add(0, "A")])
    await pause(5)
    expect(note.view.snapshot().incoming?.changes).toEqual([add(0, "A")])
    note.store.others([add(0, "B")])
    note.store.others([add(10, "C")])
    await pause(20)
    expect(note.view.snapshot().incoming?.document.text).toBe("AOne two\n")
    await pause(REMOTE_SHOWN_MS)
    expect(note.view.snapshot().incoming).toMatchObject({ document: { text: "BAOne two\nC", revision: 2 }, changes: [add(0, "BA"), add(8, "C")] })
    note.store.edit([add(0, "S")], { origin: "source" })
    expect(note.view.snapshot().incoming?.document.text).toBe("SBAOne two\nC")
  })

  test("a burst of keys typed beside the view can be read at once and is told once, and an undo is told at once", async () => {
    const note = open("One two\n|")
    let told = 0
    note.view.subscribe(() => void told++)
    for (const key of "abc") note.store.edit([add(0, key)], { origin: "source" })
    expect(note.view.snapshot().incoming?.document.text).toBe("cbaOne two\n")
    expect(told).toBe(0)
    await pause(20)
    expect(told).toBe(1)
    note.store.history("undo")
    expect(told).toBe(2)
    // Taking an offer tells of what was typed before it as well.
    note.store.edit([add(0, "d")], { origin: "source" })
    note.take()
    expect(told).toBe(3)
    await pause(20)
    expect(told).toBe(3)
  })

  test("an older offer can be taken, and the rest is offered again", async () => {
    const note = open("One two\n|")
    note.store.others([add(0, "A")])
    await pause(5)
    const older = note.view.snapshot().incoming!
    note.store.edit([add(1, "B")], { origin: "source" })
    note.view.taken(older)
    expect(note.view.snapshot()).toMatchObject({ document: { text: "AOne two\n", revision: 2 }, incoming: { document: { text: "ABOne two\n", revision: 3 }, changes: [add(1, "B")] } })
    expect(note.view.snapshot().incoming!.id).toBeGreaterThan(older.id)
  })

  test("an offer from before an edit is not taken", async () => {
    const note = open("One| two\n")
    note.store.others([add(0, "A")])
    await pause(5)
    const older = note.view.snapshot().incoming!
    note.type("x")
    note.view.taken(older)
    expect(note.shown()).toBe("Onex two\n")
    note.take()
    expect(note.shown()).toBe("AOnex two\n")
  })

  test("nothing waits once a change was changed back", async () => {
    const note = open("One two\n|")
    note.store.others([add(0, "A")])
    note.store.others([{ from: 0, to: 1, insert: "" }])
    await pause(5)
    expect(note.view.snapshot()).toMatchObject({ document: { text: "One two\n", revision: 1 }, incoming: null })
  })

  test("an offer from before a change was changed back can still be taken", async () => {
    const note = open("One two\n|")
    note.store.others([add(0, "A")])
    await pause(5)
    const first = note.view.snapshot().incoming!
    note.store.others([{ from: 0, to: 1, insert: "" }])
    await pause(REMOTE_SHOWN_MS + 50)
    expect(note.view.snapshot().incoming).toMatchObject({ document: { text: "One two\n" }, changes: [] })
    note.view.taken(first)
    expect(note.view.snapshot()).toMatchObject({ document: { text: "AOne two\n", revision: 2 }, incoming: { document: { text: "One two\n", revision: 3 } } })
  })

  test("after dispose the view hears nothing", async () => {
    const note = open("One two\n|")
    let told = 0
    note.view.subscribe(() => told++)
    note.store.others([add(0, "A")])
    note.view.dispose()
    await pause(20)
    note.store.edit([add(0, "S")], { origin: "source" })
    expect(told).toBe(0)
  })
})

describe("carets", () => {
  test("Undo offers its text and its caret, and later changes move it", () => {
    const note = open("One| two\n")
    note.type("abc")
    note.store.others([add(0, "Hi ")])
    note.store.history("undo")
    expect(note.live()).toBe("Hi One two\n")
    expect(note.view.snapshot().incoming).toMatchObject({ document: { text: "Hi One two\n" }, selection: { anchor: 6, head: 6 } })
    note.store.edit([add(0, "Oh. ")], { origin: "source" })
    expect(note.view.snapshot().incoming?.selection).toEqual({ anchor: 10, head: 10 })
    note.take()
    expect(note.shown()).toBe("Oh. Hi One two\n")
    expect(note.view.snapshot().incoming).toBeNull()
  })

  test("Undo is offered alone too, while others' changes wait as well", () => {
    const note = open("First\n\nOne| two\n")
    note.type("abc")
    note.store.others([add(0, "<Broken\n\n")])
    note.store.history("undo")
    const { undone } = note.view.snapshot().incoming!
    expect(undone).toMatchObject({ document: { text: "First\n\nOne two\n" }, changes: [{ from: 10, to: 13, insert: "" }], selection: { anchor: 10, head: 10 } })
    note.view.taken(undone!)
    expect(note.shown()).toBe("First\n\nOne two\n")
    const { incoming } = note.view.snapshot()
    expect(incoming).toMatchObject({ document: { text: "<Broken\n\nFirst\n\nOne two\n" }, changes: [add(0, "<Broken\n\n")] })
    expect(incoming!.selection).toBeUndefined()
    expect(incoming!.undone).toBeUndefined()
    note.patch({ ...add(10, "de"), expected: "" })
    expect(note.live()).toBe("<Broken\n\nFirst\n\nOnede two\n")
    note.take()
    expect(note.shown()).toBe(note.live())
  })

  test("text typed in a field and taken back there comes back with Redo, after the steps undone since", () => {
    const note = open("Alpha|\n\n| cell |\n")
    note.type("!")
    note.store.others([add(0, "Theirs. ")])
    const { document } = note.view.snapshot(), at = document.text.indexOf("cell")
    note.view.patch(document.revision, [{ from: at, to: at + 4, expected: "cell", insert: "cell 55" }], { taken: true })
    expect(note.live()).toBe("Theirs. Alpha!\n\n| cell |\n")
    expect(note.shown()).toBe(document.text)
    note.store.history("undo")
    expect(note.live()).toBe("Theirs. Alpha\n\n| cell |\n")
    note.take()
    expect(note.shown()).toBe(note.live())
    note.store.history("redo")
    expect(note.live()).toBe("Theirs. Alpha!\n\n| cell |\n")
    note.store.history("redo")
    expect(note.live()).toBe("Theirs. Alpha!\n\n| cell 55 |\n")
  })
  test("text taken back in a field that is gone, or as the note has it, is no step", () => {
    const note = open("Alpha|\n\n| cell |\n")
    note.type("!")
    const { document } = note.view.snapshot(), at = document.text.indexOf("cell"), field = { from: at, to: at + 4, expected: "cell" }
    note.view.patch(document.revision, [{ ...field, insert: "cell" }], { taken: true })
    note.view.patch(document.revision + 5, [{ ...field, insert: "other" }], { taken: true })
    note.store.others([{ from: document.text.indexOf("\n\n"), to: document.text.length, insert: "" }])
    note.view.patch(document.revision, [{ ...field, insert: "cell 55" }], { taken: true })
    expect(note.live()).toBe("Alpha!")
    note.store.history("undo")
    expect(note.live()).toBe("Alpha")
    note.store.history("redo")
    note.store.history("redo")
    expect(note.live()).toBe("Alpha!")
  })

  test("Undo's caret moves with what is typed before its text is shown", () => {
    const note = open("|One two\n")
    note.store.edit([add(7, "!")], { origin: "source", before: { anchor: 7, head: 7 } })
    note.take()
    note.store.history("undo")
    expect(note.view.snapshot().incoming?.selection).toEqual({ anchor: 7, head: 7 })
    note.type("ab")
    expect(note.view.snapshot().incoming).toMatchObject({ document: { text: "abOne two\n" }, selection: { anchor: 9, head: 9 } })
  })

  test("the caret an edit had is told in the live text", () => {
    const note = open("One| two\n")
    note.store.others([add(0, "Hi "), add(3, " THEIRS")])
    note.type("abc")
    note.store.others([add(0, "Oh. ")])
    note.type("d")
    note.store.history("undo")
    expect(note.live()).toBe("Oh. Hi One THEIRS two\n")
    note.store.history("redo")
    expect(note.live()).toBe("Oh. Hi Oneabcd THEIRS two\n")
  })

  test("an offset of the live text is found in the text shown", () => {
    const note = open("One| two\r\n")
    note.store.others([add(0, "Hi "), { from: 4, to: 7, insert: "2" }])
    expect(note.live()).toBe("Hi One 2\r\n")
    expect([0, 2, 3, 6, 7, 8, 10].map((at) => note.view.toShown(at))).toEqual([0, 0, 0, 3, 4, 7, 9])
    note.type("x")
    expect(note.view.toShown(note.live().indexOf("x"))).toBe(3)
  })
})

/** Numbers that look random and are the same in every run. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

describe("thousands of edits from both sides", () => {
  for (const [name, breaks, deletes] of [
    ["typing and new lines", "\n", false],
    ["typing and new lines, CRLF", "\r\n", false],
    ["typing, new lines and deleting", "\n", true],
  ] as const)
    test(name, () => {
      for (let seed = 1; seed <= 12; seed++) {
        const next = random(seed)
        const upTo = (n: number) => Math.floor(next() * (n + 1))
        const store = createTestTextStore(["# Title", "First line", "", "Second line", ""].join(breaks), "md")
        const start = store.snapshot().text
        const views = [new LiveView(store), new LiveView(store)]
        let letter = 0
        /** Every character written is one of a kind, so each can be counted. */
        const written: string[] = []
        const fresh = () => {
          const character = String.fromCodePoint(0x20000 + letter++)
          written.push(character)
          return character
        }
        const gone = new Set<string>()
        // Places between characters: never inside a line end or a pair.
        const places = (text: string) => {
          const at = [0]
          for (const part of text.match(/\r\n|[\s\S]/gu) ?? []) at.push(at[at.length - 1] + part.length)
          return at
        }
        const editOf = (text: string) => {
          const at = places(text)
          const index = upTo(at.length - 1)
          const end = deletes && next() < 0.3 ? Math.min(at.length - 1, index + upTo(4)) : index
          const from = at[index]
          const to = at[end]
          for (const character of text.slice(from, to)) gone.add(character)
          const kind = next()
          const insert = kind < 0.6 ? fresh() : kind < 0.8 ? breaks + fresh() : fresh() + breaks
          return { from, to, insert }
        }
        for (let step = 0; step < 300; step++) {
          const view = views[upTo(1)]
          const what = next()
          if (what < 0.45) {
            const { document } = view.snapshot()
            const first = editOf(document.text)
            const edits = [first]
            const second = editOf(document.text)
            if (second.from > first.to) edits.push(second)
            else if (second.to < first.from) edits.unshift(second)
            else for (const character of second.insert.trim()) written.splice(written.indexOf(character), 1)
            view.patch(
              document.revision,
              edits.map((edit) => ({ ...edit, expected: document.text.slice(edit.from, edit.to) })),
            )
          } else if (what < 0.85) store.others([editOf(store.snapshot().text)])
          else {
            const { document, incoming } = view.snapshot()
            for (const offer of [incoming, incoming?.undone]) if (offer) expect(applyChanges(document.text, offer.changes)).toBe(offer.document.text)
            const taken = next() < 0.3 ? (incoming?.undone ?? incoming) : incoming
            if (taken) {
              view.taken(taken)
              expect(view.snapshot().document.text).toBe(taken.document.text)
            }
          }
        }
            // A change from here tells every view at once.
        store.edit([{ from: 0, to: 0, insert: fresh() }], { origin: "source" })
        const text = store.snapshot().text
        for (const view of views) {
          const { document, incoming } = view.snapshot()
          expect(applyChanges(document.text, incoming!.changes)).toBe(text)
          view.taken(incoming!)
          expect(view.snapshot()).toMatchObject({ document: { text }, incoming: null })
          view.dispose()
        }
        for (const character of written) {
          const count = text.split(character).length - 1
          expect(count === 1 || (count === 0 && gone.has(character))).toBe(true)
        }
        if (!deletes) expect([...text].filter((character) => !written.includes(character)).join("").replaceAll(breaks, "")).toBe(start.replaceAll(breaks, ""))
      }
    }, 60_000)
})

test("a view that has a document on screen goes on from it, and listens only while someone listens to it", async () => {
  const store = createTestTextStore("One.\n\nTwo.\n", "md")
  // On screen since before two others wrote: what they did is offered, not taken for the document.
  const view = new LiveView(store, { text: "One.\n", format: "md", revision: 7 })
  expect(view.snapshot().document).toEqual({ text: "One.\n", format: "md", revision: 7 })
  expect(view.snapshot().incoming).toMatchObject({ document: { text: "One.\n\nTwo.\n", revision: 8 }, changes: [{ from: 5, to: 5, insert: "\nTwo.\n" }] })
  store.othersWrite("Zero. One.\n\nTwo.\n")
  await pause(REMOTE_SHOWN_MS + 20)
  expect(view.snapshot().incoming?.document.text).toBe("One.\n\nTwo.\n")
  const stop = view.subscribe(() => {})
  expect(view.snapshot().incoming?.document.text).toBe("Zero. One.\n\nTwo.\n")
  view.patch(7, [{ from: 4, to: 4, expected: "", insert: " Mine." }])
  expect(store.snapshot().text).toBe("Zero. One. Mine.\n\nTwo.\n")
  stop()
  store.othersWrite("Naught One. Mine.\n\nTwo.\n")
  view.subscribe(() => {})
  const { incoming } = view.snapshot()
  view.taken(incoming!)
  expect(view.snapshot()).toMatchObject({ document: { text: "Naught One. Mine.\n\nTwo.\n" }, incoming: null })
})

test("an offer says where the words of others are, and not what this person did elsewhere", () => {
  const { store, view, patch } = open("One two three")
  store.others([add(3, " new")])
  store.edit([add(0, "Mine. ")], { origin: "source" })
  const offer = () => {
    const { incoming } = view.snapshot()
    return incoming!.theirs!.map(({ from, to }) => incoming!.document.text.slice(from, to))
  }
  expect(offer()).toEqual([" new"])
  patch({ ...add(13, " four"), expected: "" })
  expect(offer()).toEqual([" new"])
})
