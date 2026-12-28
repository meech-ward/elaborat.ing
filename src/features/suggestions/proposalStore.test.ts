import { expect, test } from "bun:test"
import { createLocalTextStore } from "../collaboration/localTextStore"
import { LiveReviewSession, type LiveReviewRemote } from "./liveSession"
import { createProposalStore } from "./proposalStore"

/** Someone who suggests in a note, without a server: `note` is what the others have. */
function world(note: string) {
  const text = { now: note }
  const remote = new Proxy({} as LiveReviewRemote, { get: () => () => new Promise(() => {}) })
  const review = new LiveReviewSession(
    remote,
    { text: () => text.now, caughtUp: async () => {}, saved: () => new Promise(() => {}) },
    "ada",
    true,
    { put: () => true, take: async () => ({ suggestions: [], choices: [] }) },
    60_000,
  )
  review.start()
  const store = createProposalStore(review, "mdx"),
    outside: string[] = []
  store.subscribe(({ origin, state }) => origin === "remote" && outside.push(state.text))
  return {
    store,
    review,
    outside,
    /** Someone else writes in the note. */
    others: (next: string) => {
      text.now = next
      review.follow()
    },
    type: (after: string, insert: string, group?: string) => {
      const at = store.snapshot().text.indexOf(after) + after.length
      store.edit([{ from: at, to: at, insert }], { origin: "source", group })
    },
    end: () => {
      store.dispose()
      review.dispose()
    },
  }
}

test("typing suggests, the note's own changes come in beside it, and undo takes back only the suggestion", () => {
  const w = world("First words.\n\nSecond words.\n")
  w.type("First", " new")
  expect(w.review.snapshot().suggestions.map(({ insert }) => insert)).toEqual([" new"])
  w.others("First words.\n\nSecond words, and more.\n")
  expect(w.store.snapshot().text).toBe("First new words.\n\nSecond words, and more.\n")
  expect(w.outside).toEqual(["First new words.\n\nSecond words, and more.\n"])
  w.store.history("undo")
  expect(w.store.snapshot().text).toBe("First words.\n\nSecond words, and more.\n")
  expect(w.review.snapshot().suggestions).toEqual([])
  w.store.history("redo")
  expect(w.review.snapshot().suggestions.map(({ insert }) => insert)).toEqual([" new"])
  expect(w.review.snapshot().proposed).toBe(w.store.snapshot().text)
  w.end()
})

test("undo passes over a step whose text is gone already", () => {
  const { others, ...text } = createLocalTextStore({ text: "First words.\n", docId: 1, revision: 1, format: "mdx", dirty: false }, "")
  text.edit([{ from: 5, to: 5, insert: " new" }], { origin: "source" })
  text.edit([{ from: 15, to: 15, insert: " Declined." }], { origin: "source" })
  expect(text.snapshot().text).toBe("First new words Declined..\n")
  others([{ from: 15, to: 25, insert: "" }])
  expect(text.history("undo").text).toBe("First words.\n")
})

test("a character that cannot be stored is refused, and nothing changes", () => {
  const w = world("First words 😀.\n")
  expect(() => w.type("First", "\0")).toThrow("a character that a note cannot hold")
  expect(w.store.snapshot().text).toBe("First words 😀.\n")
  // Half of the emoji changes: the whole of it is suggested.
  const at = w.store.snapshot().text.indexOf("😀")
  w.store.edit([{ from: at + 1, to: at + 2, insert: "😁"[1] }], { origin: "source" })
  expect(w.review.snapshot().suggestions).toMatchObject([{ expected: "😀", insert: "😁" }])
  w.end()
})

test("a word made bold in Rendered is one suggestion, also after undo and redo, and none when it is taken off again", () => {
  const text = "First words.\n\nSecond **words** here.\n",
    w = world(text),
    shown = () => w.review.snapshot().suggestions.map(({ expected, insert }) => [expected, insert]),
    put = (...changes: { from: number; to: number; insert: string }[]) => w.store.edit(changes, { origin: "rendered" })
  put({ from: 0, to: 0, insert: "**" }, { from: 5, to: 5, insert: "**" })
  expect(shown()).toEqual([["First", "**First**"]])
  w.store.history("undo")
  expect(shown()).toEqual([])
  w.store.history("redo")
  expect(shown()).toEqual([["First", "**First**"]])
  expect(w.store.snapshot().text).toBe(text.replace("First", "**First**"))
  put({ from: 0, to: 2, insert: "" }, { from: 7, to: 9, insert: "" })
  expect(shown()).toEqual([])
  expect(w.store.snapshot().text).toBe(text)
  // Marks that are in the note are taken off as one, too.
  const at = text.indexOf("**words**")
  put({ from: at, to: at + 2, insert: "" }, { from: at + 7, to: at + 9, insert: "" })
  expect(shown()).toEqual([["**words**", "words"]])
  w.end()
})

test("changes of one edit stay apart across paragraphs, around another suggestion, and in Source", () => {
  const text = "One two three four.\n\nFive six.\n"
  const shown = (first: ((w: ReturnType<typeof world>) => void) | null, origin: "rendered" | "source", places: (text: string) => number[]) => {
    const w = world(text)
    first?.(w)
    w.store.edit(places(w.store.snapshot().text).map((at) => ({ from: at, to: at, insert: "*" })), { origin })
    const { suggestions } = w.review.snapshot()
    w.end()
    return suggestions.map(({ insert }) => insert)
  }
  const ends = (now: string) => [0, now.indexOf(" four")]
  expect(shown(null, "rendered", (now) => [0, now.indexOf("Five")])).toEqual(["*", "*"])
  expect(shown((w) => w.type("two", " and a half"), "rendered", ends)).toEqual(["*", " and a half", "*"])
  expect(shown(null, "source", ends)).toEqual(["*", "*"])
  expect(shown(null, "rendered", ends)).toEqual(["*One two three*"])
})
