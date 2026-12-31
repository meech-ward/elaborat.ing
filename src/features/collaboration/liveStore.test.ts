import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import type { StoreState } from "@/lib/documentStore"
import { LIVE_SOURCE_LIMIT } from "../../../shared/live-note"
import { applyChanges } from "../../../shared/text-merge"
import type { LiveChange } from "./binding"
import { LiveJournal, type SyncMode } from "./journal"
import { LiveStore } from "./liveStore"
import { LiveSession } from "./session"
import { testDatabase, testRemote, type Network } from "./testing"

const TEXT = "# Plan\n\nOne two.\n\nThree four.\n"

/** People at one note. Each has a store, and an editor that only knows what the store tells it. */
async function at(content = TEXT, network?: Network) {
  const db = new FakeLiveNotes(content),
    disk = testDatabase()
  const open = async (user: string, mode: SyncMode = "live") => {
    db.roles.set(user, "editor")
    const session = await LiveSession.open(testRemote(db, user, network), new LiveJournal(disk, user), { version: db.version, content: db.content! }, mode)
    const from: StoreState = { text: session.text(), revision: 4, format: "md", dirty: false, docId: 7 }
    const store = new LiveStore(session, from),
      heard: LiveChange[] = []
    let shown = from.text,
      revision = 4
    store.subscribe((change) => {
      heard.push(change)
      // Every change is exact, in order, one revision, of the same document, and says whether anything is unsent.
      expect(change.before).toBe(shown)
      shown = applyChanges(shown, change.changes)
      expect(change.state).toEqual({ text: shown, revision: ++revision, format: store.snapshot().format, docId: 7, dirty: change.state.dirty })
      if (change.state.revision === store.snapshot().revision) expect(change.state.dirty).toBe(session.pending)
    })
    const sync = async () => {
      await session.send()
      await session.pull()
    }
    const at = (words: string) => {
      const offset = store.snapshot().text.indexOf(words)
      if (offset < 0) throw new Error(`No ${words}`)
      return offset
    }
    /** Types letter by letter after `words`, as one step of Undo. */
    const type = (words: string, typed: string, group: string = crypto.randomUUID()) => {
      let head = at(words) + words.length
      for (const letter of typed) {
        store.edit([{ from: head, to: head, insert: letter }], { origin: "source", group, before: { anchor: head, head }, after: { anchor: head + 1, head: head + 1 } })
        head++
      }
    }
    return { user, session, store, heard, sync, at, type, text: () => store.snapshot().text, shown: () => shown }
  }
  return { db, open }
}
type Person = Awaited<ReturnType<Awaited<ReturnType<typeof at>>["open"]>>
const together = async (...people: Person[]) => {
  for (const person of [...people, ...people]) await person.sync()
  for (const { text, shown } of people) expect([text(), shown()]).toEqual([people[0].text(), people[0].text()])
}
/** The text with `|` where a caret, or both ends of a selection, are. */
const marked = (text: string, { anchor, head }: { anchor: number; head: number }) =>
  anchor === head ? `${text.slice(0, head)}|${text.slice(head)}` : `${text.slice(0, anchor)}|${text.slice(anchor, head)}|${text.slice(head)}`

test("goes on from the ordinary store: the same document, and a new revision only for other text", async () => {
  const { open } = await at()
  const { session, store } = await open("ada")
  expect(store.snapshot()).toEqual({ text: TEXT, revision: 4, format: "md", dirty: false, docId: 7 })
  expect(new LiveStore(session, { text: "", revision: 4, format: "mdx", dirty: true, docId: 2 }).snapshot()).toEqual({
    text: TEXT, revision: 5, format: "mdx", dirty: false, docId: 2,
  })
})

test("typed text goes in where it was typed, and says who changed what", async () => {
  const { open } = await at()
  const ada = await open("ada"),
    bob = await open("bob")
  const text = TEXT.replace("two", "2")
  const from = TEXT.indexOf("two")
  expect(ada.store.setText(text, [{ from, to: from + 3, insert: "2", expected: "two" }])).toEqual({ text, revision: 5, format: "md", dirty: true, docId: 7 })
  // The same text is no change, and no revision.
  expect(ada.store.setText(text).revision).toBe(5)
  // Without exact places, and with ones that are of another text, the smallest difference.
  ada.store.setText(text.replace("four", "for"))
  ada.store.setText(text.replace("four", "fo"), [{ from: 0, to: 0, insert: "elsewhere", expected: "" }])
  expect(ada.heard.map(({ changes, origin }) => [changes, origin])).toEqual([
    [[{ from, to: from + 3, insert: "2" }], "source"],
    [[{ from: text.indexOf("four") + 2, to: text.indexOf("four") + 3, insert: "" }], "source"],
    [[{ from: text.indexOf("four") + 2, to: text.indexOf("four") + 3, insert: "" }], "source"],
  ])
  await together(ada, bob)
  expect(ada.store.snapshot().dirty).toBe(false)
  expect(bob.heard.map(({ origin }) => origin)).toEqual(["remote"])
})

test("a rendered edit names its view, and is checked when it says which text it is of", async () => {
  const { open } = await at()
  const { store, heard } = await open("ada")
  const view = {} as NonNullable<LiveChange["view"]>
  store.edit([{ from: 0, to: 0, insert: "A" }], { origin: "rendered", view })
  expect(heard[0]).toMatchObject({ origin: "rendered" })
  expect(heard[0].view).toBe(view)
  store.applyPatches(5, [{ from: 0, to: 1, insert: "", expected: "A" }])
  expect(store.snapshot().text).toBe(TEXT)
  expect(() => store.applyPatches(5, [{ from: 0, to: 0, insert: "B", expected: "" }])).toThrow()
  expect(() => store.edit([{ from: 4, to: 999, insert: "" }], { origin: "rendered" })).toThrow()
  expect(store.snapshot()).toMatchObject({ text: TEXT, revision: 6 })
})

test("a whole new text goes in as its smallest changes, one step of Undo, in the same document", async () => {
  const { open } = await at()
  const ada = await open("ada"),
    bob = await open("bob")
  await together(ada, bob)
  // Bob types in a sentence while Ada puts another version of the note in place.
  bob.type("Three", " (Bob)")
  expect(ada.store.replaceDocument(TEXT.replace("One", "Uno").replace("four", "quattro"), "mdx")).toMatchObject({ docId: 7, format: "mdx", revision: 5 })
  expect(ada.heard[0].origin).toBe("replace")
  expect(ada.heard[0].changes).toHaveLength(2)
  await together(ada, bob)
  expect(ada.text()).toContain("Three (Bob) quattro.")
  ada.store.history("undo")
  expect(ada.text()).toBe(TEXT.replace("Three", "Three (Bob)"))
  expect(ada.store.restoreUnsaved("Mine.\n", "md")).toMatchObject({ docId: 7, text: "Mine.\n" })
  ada.store.history("undo")
  expect(ada.text()).toBe(TEXT.replace("Three", "Three (Bob)"))
  expect(ada.store.markSaved().dirty).toBe(true)
})

test("dirty is exact: unsent in Live, a draft that differs when saving by hand", async () => {
  const { open } = await at()
  const ada = await open("ada"),
    bob = await open("bob", "manual-live")
  await together(ada, bob)
  ada.type("One", "!")
  expect([ada.heard.at(-1)!.state.dirty, ada.store.snapshot().dirty]).toEqual([true, true])
  const sending = ada.session.send()
  expect(ada.store.snapshot().dirty).toBe(true)
  await sending
  expect(ada.store.snapshot().dirty).toBe(false)

  bob.type("Three", "?")
  expect(bob.store.snapshot().dirty).toBe(true)
  // Taken back by hand: the draft says what the server says. It stays so when others change the note.
  const mark = bob.at("?")
  bob.store.edit([{ from: mark, to: mark + 1, insert: "" }], { origin: "source" })
  expect(bob.heard.at(-1)!.state.dirty).toBe(false)
  await bob.session.pull()
  expect(bob.heard.at(-1)).toMatchObject({ origin: "remote", state: { dirty: false } })
  expect(bob.text()).toBe(ada.text())
  bob.type("Three", "?")
  await bob.sync()
  expect(bob.store.snapshot().dirty).toBe(true)
  await bob.session.send(true)
  expect(bob.store.snapshot().dirty).toBe(false)
  // Thrown away: a change nobody typed.
  bob.type("Three", "!")
  await bob.session.discard()
  expect(bob.heard.at(-1)).toMatchObject({ origin: "replace", state: { dirty: false } })
})

test("Undo goes back one group at a time, and an edit in no group is a step of its own", async () => {
  const { open } = await at("")
  const { store, type, text } = await open("ada")
  type("", "one", "1")
  type("one", " two", "2")
  store.edit([{ from: 0, to: 0, insert: "-" }], { origin: "rendered" })
  store.edit([{ from: 0, to: 0, insert: "-" }], { origin: "rendered" })
  type("two", " three", "2")
  const steps = [text()]
  for (let count = 0; count < 5; count++) steps.push(store.history("undo").text)
  expect(steps).toEqual(["--one two three", "--one two", "-one two", "one two", "one", ""])
  expect(store.history("undo").text).toBe("")
  for (const step of steps.slice(0, 5).reverse()) expect(store.history("redo").text).toBe(step)
  // What is typed after Undo, in the group it was, is a new step, and nothing is left to redo.
  store.history("undo")
  type("two", "!", "2")
  expect(store.history("redo").text).toBe("--one two!")
  expect(store.history("undo").text).toBe("--one two")
})

test("Undo and Redo of one's own edits put the caret back, with others' edits in between", async () => {
  const { open } = await at()
  const ada = await open("ada"),
    bob = await open("bob")
  await together(ada, bob)
  ada.type("One", " and a half")
  const word = ada.at("four")
  ada.store.edit([{ from: word, to: word + 4, insert: "five" }], {
    origin: "source", before: { anchor: word, head: word + 4 }, after: { anchor: word + 4, head: word + 4 },
  })
  await together(ada, bob)
  bob.type("# Plan", "s\n\nAbove, by Bob.")
  bob.type("One and", " (Bob)")
  bob.type("five", "!")
  await together(ada, bob)
  const seen = ada.heard.length
  const back = (direction: "undo" | "redo") => {
    const { text, selection } = ada.store.history(direction)
    expect(ada.heard.at(-1)).toMatchObject({ origin: "history", selection, state: { text } })
    return marked(text, selection).split("\n\n").slice(2).join("\n\n")
  }
  // The word that was replaced is selected again; the sentence is as Bob left it.
  expect(back("undo")).toBe("One and (Bob) a half two.\n\nThree |four|!.\n")
  expect(back("undo")).toBe("One| (Bob) two.\n\nThree four!.\n")
  expect(back("redo")).toBe("One and (Bob) a half| two.\n\nThree four!.\n")
  expect(back("redo")).toBe("One and (Bob) a half two.\n\nThree five|!.\n")
  expect(ada.heard).toHaveLength(seen + 4)
  await together(ada, bob)
  // Bob's Undo takes back Bob's words only.
  for (let count = 0; count < 3; count++) bob.store.history("undo")
  await together(ada, bob)
  expect(ada.text()).toBe(TEXT.replace("One", "One and a half").replace("four", "five"))
})

test("Undo takes back what is still there of a passage others changed, and passes over a step others took away", async () => {
  const { open } = await at()
  const ada = await open("ada"),
    bob = await open("bob")
  ada.type("One", " red blue")
  ada.type("Three", " gone")
  await together(ada, bob)
  const red = bob.at("red"),
    gone = bob.at(" gone")
  bob.store.edit([{ from: red, to: red + 3, insert: "green" }, { from: gone, to: gone + 5, insert: "" }], { origin: "source" })
  await together(ada, bob)
  expect(ada.store.history("undo").text).toBe(TEXT.replace("One", "Onegreen"))
  const { length } = ada.heard
  expect(ada.store.history("undo").text).toBe(TEXT.replace("One", "Onegreen"))
  expect(ada.heard).toHaveLength(length)
})

test("Undo without a place goes after the first changed text", async () => {
  const { open } = await at("abc")
  const { store } = await open("ada")
  store.edit([{ from: 1, to: 2, insert: "" }, { from: 3, to: 3, insert: "d" }], { origin: "rendered" })
  expect(store.history("undo")).toEqual({ text: "abc", selection: { anchor: 2, head: 2 } })
  expect(store.history("redo")).toEqual({ text: "acd", selection: { anchor: 1, head: 1 } })
})

test("a CRLF file keeps its line ends and its offsets", async () => {
  const { open } = await at("One.\r\n\r\nTwo.\r\n")
  const ada = await open("ada"),
    bob = await open("bob")
  await together(ada, bob)
  ada.type("Two", ", typed")
  bob.type("One.", "\r\nBelow.")
  await together(ada, bob)
  expect(ada.text()).toBe("One.\r\nBelow.\r\n\r\nTwo, typed.\r\n")
  const { text, selection } = ada.store.history("undo")
  expect(marked(text, selection)).toBe("One.\r\nBelow.\r\n\r\nTwo|.\r\n")
})

test("what does not fit is refused whole, and leaves the text and what can be undone", async () => {
  const { open } = await at()
  const { store, type, heard } = await open("ada")
  type("One", "!")
  const before = store.snapshot()
  expect(() => store.setText(before.text + "é".repeat(LIVE_SOURCE_LIMIT / 2))).toThrow("2 MB")
  expect(() => store.setText(before.text + "\0")).toThrow("cannot hold")
  expect(() => store.setText(before.text + "\ud83d")).toThrow("cannot hold")
  expect(store.snapshot()).toEqual(before)
  expect(heard).toHaveLength(1)
  // Right up to the limit is fine.
  store.setText(before.text + "x".repeat(LIVE_SOURCE_LIMIT - before.text.length))
  expect(store.snapshot().text).toHaveLength(LIVE_SOURCE_LIMIT)
  // And a note at its limit can get shorter.
  store.setText(before.text)
  store.history("undo")
  store.history("undo")
  expect(store.history("undo").text).toBe(TEXT)
})

test("half of an emoji is never cut off", async () => {
  const { open } = await at("a😀b😀")
  const ada = await open("ada"),
    bob = await open("bob")
  await together(ada, bob)
  // Both start with the same half.
  ada.store.edit([{ from: 2, to: 3, insert: "\ude01" }, { from: 5, to: 5, insert: "" }], { origin: "rendered" })
  expect(ada.text()).toBe("a😁b😀")
  await together(ada, bob)
  expect(ada.text()).toBe("a😁b😀")
})

test("a place inside deleted text follows another writer's Undo and Redo", async () => {
  const { open } = await at("AwordB")
  const ada = await open("ada"),
    bob = await open("bob")
  await together(ada, bob)
  const place = ada.store.anchor(3)
  bob.store.edit([{ from: 1, to: 5, insert: "" }], { origin: "source" })
  await together(ada, bob)
  expect(place.offset()).toBe(1)
  for (const step of ["undo", "redo", "undo"] as const) {
    bob.store.history(step)
    await together(ada, bob)
    expect(place.offset()).toBe(step === "undo" ? 3 : 1)
  }
})

for (const hearFirst of [false, true])
  test(`undoing overlapping deletions restores the shared letters once, ${hearFirst ? "after a pull" : "while offline"}`, async () => {
    const { open } = await at("AwordB")
    const ada = await open("ada"),
      bob = await open("bob")
    await together(ada, bob)
    const place = bob.store.anchor(3)
    ada.store.edit([{ from: 1, to: 4, insert: "" }], { origin: "source" })
    bob.store.edit([{ from: 2, to: 5, insert: "" }], { origin: "source" })
    ada.store.history("undo")
    if (hearFirst) {
      await ada.sync()
      await bob.session.pull()
    }
    bob.store.history("undo")
    await together(ada, bob)
    expect(ada.text()).toBe("AwordB")
    expect(place.offset()).toBe(3)
    // Someone else can still type those exact letters in the same place.
    ada.type("Aw", "or")
    bob.type("Aw", "or")
    await together(ada, bob)
    expect(ada.text()).toBe("AwororordB")
  })

for (const mode of ["manual-live", "manual"] as const)
  test(`sharing a restoration after another editor preserves later typing in ${mode}`, async () => {
    const { open } = await at("A🙂wordB")
    const ada = await open("ada"),
      bob = await open("bob", mode)
    await together(ada, bob)
    for (const person of [ada, bob]) {
      person.store.edit([{ from: 1, to: 7, insert: "" }], { origin: "source" })
      person.store.history("undo")
    }
    await ada.sync()
    bob.type("A🙂word", "!")
    await bob.session.pull()
    expect(ada.text()).toBe("A🙂wordB")
    expect(bob.session.draft).toBe(true)
    await bob.session.send(true)
    await bob.session.pull(true)
    await together(ada, bob)
    expect(ada.text()).toBe("A🙂word!B")
    expect(bob.session.pending).toBe(false)
    const reader = await open("reader")
    await reader.sync()
    expect(reader.text()).toBe(ada.text())
  })

test("an anchor stays beside the same text", async () => {
  const { open } = await at()
  const ada = await open("ada"),
    bob = await open("bob")
  await together(ada, bob)
  const start = ada.store.anchor(0),
    word = ada.store.anchor(ada.at(" two")),
    end = ada.store.anchor(TEXT.length)
  bob.type("# ", "The ")
  bob.type("One", " or")
  bob.type("four.\n", "End.\n")
  await together(ada, bob)
  const place = (anchor: { offset(): number }) => ada.text().slice(0, anchor.offset())
  expect([start, word, end].map(place)).toEqual(["", "# The Plan\n\nOne", "# The Plan\n\nOne or two.\n\nThree four.\n"])
  // The text it was beside goes, and comes back.
  const from = bob.at("One")
  bob.store.edit([{ from, to: from + 3, insert: "" }], { origin: "source" })
  await together(ada, bob)
  expect(place(word)).toBe("# The Plan\n\n")
  bob.store.history("undo")
  await together(ada, bob)
  expect(ada.text().slice(word.offset() - 3, word.offset() + 3)).toMatch(/^(One or|\n\nOne)/)
})

test("a note that was started again goes on: same document, places kept, Undo new", async () => {
  const { db, open } = await at()
  const ada = await open("ada")
  ada.type("One", " typed")
  await ada.sync()
  const anchor = ada.store.anchor(ada.at(" four")),
    quiet = ada.store.anchor(ada.at(" two"))
  ada.type("Three", " offline")
  // While nobody was there the note was folded into its file, which someone else changed.
  db.roles.set("bob", "editor")
  db.saveLive()
  db.fold()
  db.saveFile("bob", null, { op: "put", path: db.path, base: db.version, content: `Above.\n\n${db.content}` })
  const { length } = ada.heard
  const old = ada.session.doc
  await ada.sync()
  expect(ada.session.doc).not.toBe(old)
  expect(ada.heard).toHaveLength(length + 1)
  expect(ada.heard.at(-1)).toMatchObject({ origin: "remote", state: { docId: 7 } })
  expect(ada.text()).toBe(`Above.\n\n${TEXT.replace("One", "One typed").replace("Three", "Three offline")}`)
  expect(ada.text().slice(anchor.offset())).toBe(" offline four.\n")
  expect(ada.text().slice(quiet.offset())).toStartWith(" two.")
  // Undo starts here, and hears the new document.
  expect(ada.store.history("undo").text).toBe(ada.text())
  ada.type("Above", "!")
  const { text, selection } = ada.store.history("undo")
  expect(marked(text, selection)).toStartWith("Above|.")
  ada.store.anchor(3)
  const bob = await open("bob")
  bob.type("Above", " (Bob)")
  await together(ada, bob)
  expect(ada.text().slice(anchor.offset())).toBe(" offline four.\n")
})

test("who hears a change can make the next one, and everyone hears both in order", async () => {
  const { open } = await at("a")
  const { store } = await open("ada")
  const first: string[] = [],
    second: string[] = []
  store.subscribe(({ state }) => {
    first.push(state.text)
    if (state.text === "ab") expect(store.edit([{ from: 2, to: 2, insert: "c" }], { origin: "source" }).text).toBe("abc")
  })
  const stop = store.subscribe(({ state, before, origin }) => void second.push(`${origin} ${before} ${state.text}`))
  store.edit([{ from: 1, to: 1, insert: "b" }], { origin: "rendered" })
  expect(first).toEqual(["ab", "abc"])
  expect(second).toEqual(["rendered a ab", "source ab abc"])
  stop()
  store.edit([{ from: 0, to: 0, insert: "-" }], { origin: "source" })
  expect(second).toHaveLength(2)
  store.dispose()
  store.edit([{ from: 0, to: 0, insert: "-" }], { origin: "source" })
  expect(first).toHaveLength(3)
})

test("thousands of random edits by two people meet, with every character there once", async () => {
  const seed = Number(process.env.LIVE_SEED ?? Math.floor(Math.random() * 1e9))
  let state = seed
  const random = (below: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return Math.floor((state / 2 ** 32) * below)
  }
  try {
    const { open } = await at("Start.\n\nEnd.\n", { lost: () => (random(12) ? null : random(2) ? "request" : "reply") })
    const people = [await open("ada"), await open("bob")]
    // Every character typed is one of its own.
    let next = 0x4e00
    const typed = new Set<string>(),
      removed = new Set<string>()
    const anchors: { person: Person; beside: string; anchor: { offset(): number } }[] = []
    for (let turn = 0; turn < 3000; turn++) {
      const person = people[random(2)],
        { store, session } = person,
        text = person.text()
      const kind = random(20)
      if (kind < 14) {
        const from = random(text.length + 1),
          insert = random(8) ? String.fromCharCode(...Array.from({ length: 1 + random(3) }, () => next++)) : "\n",
          to = random(4) ? from : Math.min(text.length, from + random(6)),
          options = { group: random(3) ? undefined : `${person.user}${turn >> 4}`, before: { anchor: from, head: to }, after: { anchor: from + insert.length, head: from + insert.length } }
        for (const character of insert) typed.add(character)
        for (const character of text.slice(from, to)) removed.add(character)
        const patch = { from, to, insert, expected: text.slice(from, to) }
        if (random(2)) store.setText(applyChanges(text, [patch]), [patch], options)
        else store.edit([patch], { origin: "rendered", ...options })
      } else if (kind < 16) {
        const { text: now, selection } = store.history(random(2) ? "undo" : "redo")
        for (const character of text) if (!now.includes(character)) removed.add(character)
        expect(selection.anchor <= now.length && selection.head <= now.length).toBe(true)
      } else if (kind < 18) await session.send().catch(() => {})
      else await session.pull().catch(() => {})
      if (turn % 200 === 0 && person.text()) {
        const offset = 1 + random(person.text().length)
        anchors.push({ person, beside: person.text()[offset - 1], anchor: store.anchor(offset) })
      }
    }
    for (const { session } of [...people, ...people, ...people])
      for (let tries = 0; tries < 50; tries++) {
        const done = await session
          .send()
          .then(() => session.pull())
          .then(() => !session.pending)
          .catch(() => false)
        if (done) break
      }
    const [ada, bob] = people
    expect(ada.text()).toBe(bob.text())
    expect([ada.shown(), bob.shown()]).toEqual([ada.text(), ada.text()])
    expect(people.map(({ store }) => store.snapshot().dirty)).toEqual([false, false])
    const text = ada.text(),
      counted = new Map<string, number>()
    for (const character of text) if (character >= "\u4e00") counted.set(character, (counted.get(character) ?? 0) + 1)
    expect([...counted].filter(([, count]) => count > 1)).toEqual([])
    typed.delete("\n")
    expect(typed.size).toBeGreaterThan(2000)
    expect([...typed].filter((character) => !removed.has(character) && !counted.has(character))).toEqual([])
    for (const { person, beside, anchor } of anchors) if (beside >= "\u4e00" && counted.has(beside)) expect(person.text()[anchor.offset() - 1]).toBe(beside)
  } catch (error) {
    console.error(`LIVE_SEED=${seed}`)
    throw error
  }
}, 60_000)
