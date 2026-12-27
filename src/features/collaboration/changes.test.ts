import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { Changes } from "./changes"
import { LiveJournal, type Beside, type LiveDatabase, type SyncMode } from "./journal"
import { LiveSession } from "./session"
import { testDatabase, testRemote } from "./testing"

const NOTE = "# Plan\n\nOne line.\n\nTwo lines.\n\nThree lines.\n"
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
function world(note = NOTE) {
  const db = new FakeLiveNotes(note)
  db.roles.set("ada", "owner").set("bob", "editor").set("cat", "editor")
  const time = { now: Date.now() }
  let timers: { at: number; work: () => void }[] = []
  const clock = {
    now: () => time.now,
    after(ms: number, work: () => void) {
      const timer = { at: time.now + ms, work }
      timers.push(timer)
      return () => void (timers = timers.filter((other) => other !== timer))
    },
  }
  const pass = async (ms: number) => {
    time.now += ms
    for (const timer of timers.filter(({ at }) => at <= time.now)) {
      timers = timers.filter((other) => other !== timer)
      timer.work()
    }
    await settle()
  }
  return { db, disk: testDatabase(), clock, pass }
}
type World = ReturnType<typeof world>
async function open({ db, disk, clock }: Pick<World, "db" | "disk" | "clock">, user: string, tab = user, mode: SyncMode = "live") {
  const journal = new LiveJournal(disk as LiveDatabase, tab),
    session = await LiveSession.open(testRemote(db, user), journal, { version: db.version, content: db.content! }, mode)
  const memory = { recall: () => disk.recall(user, "note"), keep: (beside: Beside) => disk.keep(user, "note", beside), accompany: (beside: Beside) => journal.accompany(user, "note", beside) }
  const changes = new Changes(session, user, memory, clock)
  await settle()
  return {
    session,
    changes,
    async write(before: string, insert: string) {
      const from = session.text().indexOf(before)
      if (from < 0) throw new Error(`no ${before}`)
      session.change([{ from, to: from + before.length, insert }])
      if (session.mode === "live") await session.send()
      changes.settled()
    },
    async pull() {
      await session.pull()
      changes.settled()
    },
    list: () =>
      changes.snapshot().passages.map(({ by, parts, waiting }) => {
        const words = parts.filter(({ kind }) => kind !== "same").map(({ kind, text }) => (kind === "gone" ? "-" : "+") + text.trim())
        return `${by.map(({ short }) => short).join("+") || "?"}: ${words.join(" ")}${waiting ? " (waits)" : ""}`
      }),
  }
}

test("the first visit starts from now, and what comes after it is listed until the person has looked and left", async () => {
  const all = world(),
    bob = await open(all, "bob")
  await bob.write("One", "First")
  const ada = await open(all, "ada")
  ada.changes.looking("here")
  await ada.pull()
  await all.pass(300)
  expect(ada.list()).toEqual([])
  await bob.write("Two", "Second")
  await ada.pull()
  await ada.write("Three", "Third")
  await all.pass(300)
  expect(ada.list()).toEqual(["bob: -Two +Second"])
  const [{ id }] = ada.changes.snapshot().passages
  const place = ada.changes.placeOf(id)!
  expect(ada.session.text().slice(place.from, place.to)).toBe("Second")
  // Gone after a glance: not looked at.
  ada.changes.looking("left")
  expect(ada.list()).toEqual(["bob: -Two +Second"])
  ada.changes.looking("here")
  await all.pass(4_000)
  ada.changes.looking("left")
  expect(ada.list()).toEqual([])
  await bob.write("Second", "2nd")
  await ada.pull()
  await all.pass(300)
  expect(ada.list()).toEqual(["bob: -Second +2nd"])
})

test("a page out of sight for a moment changes nothing, and for longer it is left at the moment it went", async () => {
  const all = world(),
    bob = await open(all, "bob"),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await bob.write("One", "First")
  await ada.pull()
  await all.pass(5_000)
  ada.changes.looking("hidden")
  await all.pass(10_000)
  ada.changes.looking("here")
  expect(ada.list()).toEqual(["bob: -One +First"])
  await all.pass(5_000)
  ada.changes.looking("hidden")
  await all.pass(10_000)
  await bob.write("First", "Prime")
  await ada.pull()
  await all.pass(25_000)
  expect(ada.list()).toEqual(["bob: -First +Prime"])
})

test("a closed note says what changed meanwhile and who did it, without the person's own edits from another device", async () => {
  const all = world(),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await all.pass(5_000)
  await ada.changes.close()
  const bob = await open(all, "bob"),
    cat = await open(all, "cat"),
    phone = await open({ ...all, disk: testDatabase() }, "ada")
  await bob.write("One", "First")
  await phone.pull()
  await phone.write("line.", "line, she said.")
  await cat.pull()
  await cat.write("Three", "Third")
  for (const again of [await open(all, "ada"), await open(all, "ada", "another tab")]) {
    await again.pull()
    await all.pass(300)
    expect(again.list()).toEqual(["bob: -One +First", "cat: -Three +Third"])
  }
})

test("a reload keeps the list, and only a long absence counts as having looked", async () => {
  const all = world(),
    bob = await open(all, "bob"),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await bob.write("One", "First")
  await ada.pull()
  await all.pass(5_000)
  ada.changes.looking("hidden")
  await settle()
  const soon = await open(all, "ada")
  await soon.pull()
  await all.pass(300)
  expect(soon.list()).toEqual(["bob: -One +First"])
  await all.pass(60_000)
  await bob.write("Two", "Second")
  const later = await open(all, "ada", "third")
  await later.pull()
  await all.pass(300)
  expect(later.list()).toEqual(["bob: -Two +Second"])
})

test("changes that wait are listed as waiting, stay when the person leaves, and are ordinary ones once taken in", async () => {
  const all = world(),
    bob = await open(all, "bob"),
    ada = await open(all, "ada", "ada", "manual")
  await ada.pull()
  ada.changes.looking("here")
  await bob.write("One", "First")
  await ada.pull()
  await all.pass(5_000)
  expect(ada.list()).toEqual(["bob: -One +First (waits)"])
  expect(ada.changes.snapshot().waiting).toBe(true)
  expect(ada.changes.placeOf(ada.changes.snapshot().passages[0].id)).toBeNull()
  ada.changes.looking("left")
  expect(ada.list()).toEqual(["bob: -One +First (waits)"])
  await ada.changes.close()
  const again = await open(all, "ada", "ada", "manual")
  await again.pull()
  await all.pass(300)
  expect(again.list()).toEqual(["bob: -One +First (waits)"])
  await again.session.pull(true)
  again.changes.settled()
  await all.pass(300)
  expect(again.list()).toEqual(["bob: -One +First"])
  again.changes.seen()
  expect(again.list()).toEqual([])
})

test("a note that was started again keeps its list, with the change that came with it", async () => {
  const all = world(),
    bob = await open(all, "bob"),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await bob.write("One", "First")
  await ada.pull()
  all.db.saveLive()
  all.db.room = null
  all.db.saveFile("cat", null, { op: "put", path: all.db.path, base: all.db.version, content: all.db.content!.replace("Two", "Second") })
  await ada.pull()
  await all.pass(300)
  expect(ada.list()).toHaveLength(2)
  expect(ada.list()[0]).toBe("bob: -One +First")
  expect(ada.list()[1]).toEndWith(": -Two +Second")
})

test("a copy of the note from before the list does not make the person's own words news", async () => {
  const all = world(),
    bob = await open(all, "bob"),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await bob.write("Two", "Second")
  await ada.pull()
  await ada.write("One line.", "One line. Mine.")
  await ada.write("Three", "")
  await all.pass(3_000)
  expect(ada.list()).toEqual(["bob: -Two +Second"])
  await settle()
  // Another tab begins with the saved version, which has none of it.
  const again = await open(all, "ada", "later")
  expect(again.list()).toEqual([])
  await again.pull()
  await all.pass(300)
  expect(again.list()).toEqual(["bob: -Two +Second"])
})

test("a page loaded again the moment something arrived still knows whose it was", async () => {
  const all = world(),
    bob = await open(all, "bob"),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await all.pass(3_000)
  await ada.write("One line.", "One line. Mine.")
  await ada.write("Three", "")
  await bob.write("Two", "Second")
  await ada.pull()
  // No timer has run, and nothing told the page that it is going away.
  const again = await open(all, "ada")
  await again.pull()
  await all.pass(300)
  expect(again.list()).toEqual(["bob: -Two +Second"])
})

test("a list that cannot be stored does not take the note's own text with it", async () => {
  const { db, disk } = world(),
    journal = new LiveJournal(disk as LiveDatabase, "ada")
  journal.accompany("ada", "note", () => {
    throw new Error("no list")
  })
  const session = await LiveSession.open(testRemote(db, "ada"), journal, { version: db.version, content: db.content! }, "live")
  await session.pull()
  // A function cannot be stored.
  journal.accompany("ada", "note", () => ({ value: () => {}, over: () => true }))
  session.change([{ from: 0, to: 0, insert: "Mine. " }])
  await session.send()
  expect(session.stored).toBe(true)
  expect((await journal.load())!.room.sequence).toBeGreaterThan(0)
  expect(await disk.recall("ada", "note")).toBeNull()
})
