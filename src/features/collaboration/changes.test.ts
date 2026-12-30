import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { Changes } from "./changes"
import { LiveJournal, type Beside, type LiveDatabase, type SyncMode } from "./journal"
import { LiveRemoteError, LiveSession } from "./session"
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
  return {
    db,
    disk: testDatabase(),
    clock,
    pass,
    /** The versions of which somebody loaded the text. */
    asked: [] as number[],
  }
}
type World = ReturnType<typeof world>
async function open({ db, disk, clock, asked }: Pick<World, "db" | "disk" | "clock" | "asked">, user: string, tab = user, mode: SyncMode = "live") {
  const journal = new LiveJournal(disk as LiveDatabase, tab),
    remote = testRemote(db, user),
    versions = { between: remote.between, texts: (all: readonly number[]) => (asked.push(...all), remote.texts(all)) },
    session = await LiveSession.open(remote, journal, { version: db.version, content: db.content! }, mode)
  let writes = 0
  const memory = {
    recall: () => disk.recall(user, "note"),
    keep: (beside: Beside) => {
      writes++
      return journal.keep(user, "note", beside)
    },
    accompany: (beside: Beside) => journal.accompany(user, "note", beside),
  }
  const changes = new Changes(session, user, memory, versions, clock)
  await settle()
  return {
    session,
    changes,
    writes: () => writes,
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

test("a background note keeps its first answer once, without a delayed write amid typing in another note", async () => {
  const all = world()
  const ada = await open(all, "ada", "ada", "manual")
  ada.changes.looking("here")
  ada.changes.looking("left")
  await settle()
  expect(await all.disk.recall("ada", "note")).toBeNull()
  await ada.pull()
  await settle()
  expect(await all.disk.recall("ada", "note")).toMatchObject({ text: NOTE, hunks: [] })
  expect(ada.writes()).toBe(1)
  await all.pass(3_000)
  expect(ada.writes()).toBe(1)
})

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

// The copy of the note on the device is as new as the list, or older.
test.each(["ada", "another tab"])("someone who loads the page again and stays has not been away (%s)", async (tab) => {
  const all = world(),
    bob = await open(all, "bob"),
    before = await open({ ...all, clock: { ...all.clock, after: () => () => {} } }, "ada")
  await before.pull()
  before.changes.looking("here")
  await bob.write("One", "First")
  await before.pull()
  await all.pass(5_000)
  before.changes.looking("hidden")
  await settle()
  const ada = await open(all, "ada", tab)
  ada.changes.looking("here")
  await ada.pull()
  await known(ada)
  await all.pass(300)
  expect(ada.list()).toEqual(["bob: -One +First"])
  await all.pass(60_000)
  expect(ada.list()).toEqual(["bob: -One +First"])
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
  expect(ada.list()).toEqual(["bob: -One +First", "cat: -Two +Second"])
})

/** The versions in between have been loaded, if any were needed. */
async function known({ changes }: Person) {
  for (let turn = 0; turn < 200 && (changes as unknown as { asking: boolean }).asking; turn++) await settle()
  expect(changes).toMatchObject({ asking: false, held: null })
}
/** Ada looked at the note and closed it. `back` opens it again on the same device. */
async function away(note?: string) {
  const all = world(note),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await all.pass(5_000)
  await ada.changes.close()
  const elsewhere = { ...all, disk: testDatabase() }
  const back = async (tab = "ada") => {
    const again = await open(all, "ada", tab)
    await again.pull()
    await known(again)
    await all.pass(300)
    return again.list()
  }
  return { ...all, all, back, phone: await open(elsewhere, "ada", "phone"), bob: await open(elsewhere, "bob"), cat: await open(elsewhere, "cat") }
}
type Person = Awaited<ReturnType<typeof open>>
/** Until the server puts everything so far into one document. */
async function writesOn({ session, pull, write }: Person) {
  for (let i = 0; i < 20; i++) {
    await pull()
    await write("Three", `${i} Three`)
  }
  expect(session.room.sequence).toBeGreaterThan(16)
}

test("what the person took out on another device is never someone else's", async () => {
  // Someone else wrote right after it, before there was a version: then nobody knows, and the list says so.
  const once = await away()
  await once.phone.pull()
  await once.phone.write("One line.", "")
  await writesOn(once.bob)
  expect((await once.back())[0]).toBe("You or bob: -One line.")
  // There was a version in between, and it has one author.
  const later = await away()
  await later.phone.pull()
  await later.phone.write("One line.", "")
  later.db.saveLive()
  later.db.room!.stretch = null
  await writesOn(later.bob)
  later.db.saveLive()
  const list = await later.back()
  expect(list).toHaveLength(1)
  expect(list[0]).toStartWith("bob: +0 1 2")
  // The person's own work alone is no news at all.
  const alone = await away()
  await writesOn(alone.phone)
  await alone.phone.write("One line.", "")
  expect(await alone.back()).toEqual([])
})

test("what somebody else took out has their name, also when the person wrote meanwhile", async () => {
  const { db, back, phone, bob } = await away()
  await bob.write("One line.", "")
  db.saveLive()
  db.room!.stretch = null
  await phone.pull()
  await writesOn(phone)
  db.saveLive()
  expect(await back()).toEqual(["bob: -One line."])
})

test("the person's own words are no news when the note was started again, or had no room", async () => {
  const typed = await away()
  await typed.phone.pull()
  await typed.phone.write("Three", "Mine three")
  typed.db.saveLive()
  typed.db.room = null
  expect(await typed.back()).toEqual([])
  const saved = await away()
  saved.db.room = null
  const save = (user: string, agent: string | null, before: string, after: string) =>
    saved.db.saveFile(user, agent, { op: "put", path: saved.db.path, base: saved.db.version, content: saved.db.content!.replace(before, after) })
  save("ada", null, "Three", "Mine three")
  expect(await saved.back()).toEqual([])
  expect(saved.asked).toEqual([2])
})

test("several people's versions of a note without a room each have their name", async () => {
  const { db, back, asked } = await away()
  db.room = null
  const save = (user: string, agent: string | null, before: string, after: string) =>
    db.saveFile(user, agent, { op: "put", path: db.path, base: db.version, content: db.content!.replace(before, after) })
  save("ada", null, "Three", "Mine three")
  save("bob", null, "Two", "Second")
  save("bob", null, "Second", "2nd")
  save("ada", null, "One line.\n\n", "")
  save("cat", null, "# Plan", "# The plan")
  expect(await back()).toEqual(["cat: -Plan +The plan", "bob: -Two +2nd"])
  // One text for the two that Bob made in a row.
  expect(asked).toEqual([2, 4, 5, 6])
})

test("versions that cannot be loaded blame nobody", async () => {
  const all = world(),
    ada = await open(all, "ada")
  await ada.pull()
  ada.changes.looking("here")
  await all.pass(5_000)
  await ada.changes.close()
  all.db.room = null
  all.db.saveFile("ada", null, { op: "put", path: all.db.path, base: 1, content: all.db.content!.replace("Three", "Mine three") })
  const { versions } = all.db
  Object.defineProperty(all.db, "versions", { get: () => { throw new LiveRemoteError("network") }, configurable: true })
  const again = await open(all, "ada")
  await again.pull()
  await known(again)
  await all.pass(300)
  expect(again.list()).toEqual(["?: -Three +Mine three"])
  Object.defineProperty(all.db, "versions", { get: () => versions, configurable: true })
})

test("many paragraphs of the person's own from another device leave no empty entry", async () => {
  const { back, phone, bob } = await away()
  for (let i = 0; i < 25; i++) {
    await phone.pull()
    await phone.write("# Plan\n", `# Plan\n\nOwn ${i}\n`)
  }
  await bob.pull()
  await bob.write("Two", "Second")
  expect(await back()).toEqual(["bob: -Two +Second"])
})

test("much of the person's own work does not make a word of someone else's a change of most of the note", async () => {
  const { back, phone, bob } = await away()
  await bob.write("Two", "Second")
  for (let i = 0; i < 25; i++) {
    await phone.pull()
    await phone.write("# Plan\n", `# Plan\n\nOwn ${i}\n`)
  }
  expect(await back()).toEqual(["bob: -Two +Second"])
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
