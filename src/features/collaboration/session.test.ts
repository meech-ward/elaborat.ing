import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { LiveJournal, type LiveDatabase } from "./journal"
import { LiveRemoteError, LiveSession, type LiveRemote } from "./session"
import { never, testDatabase, testRemote, type Network } from "./testing"

/** What these tests watch inside. */
type InsideSession = { holding: boolean }
type InsideJournal = { write(work: unknown): Promise<void> }
/** A tab: its session, and a power switch that stops it anywhere, as a crash does. */
class Tab {
  power = { on: true }
  session!: LiveSession
  /** Words that reached the journal, so no crash may lose them. */
  durable: string[] = []
  n = 0
  /** A draft may be in the note only up to here: what the last Save covered. */
  shared = 0
  /** A write to this browser's storage that fails. */
  diskFails = () => false
  /** The text changed while it was being composed. */
  disturbed = false
  constructor(
    readonly db: FakeLiveNotes,
    readonly disk: LiveDatabase,
    readonly user: string,
    readonly name: string,
    readonly network: Network,
  ) {}
  mode: "live" | "manual-live" | "manual" = "live"
  async start(mode = this.mode) {
    this.mode = mode
    const power = (this.power = { on: true })
    const journal = new LiveJournal(this.disk, this.name),
      disk = journal as unknown as InsideJournal,
      write = disk.write.bind(journal)
    disk.write = (work) => (!power.on ? never() : this.diskFails() ? Promise.reject(new Error("no space")) : write(work))
    const session = (this.session = await LiveSession.open(
      testRemote(this.db, this.user, this.network, power),
      journal,
      { version: this.db.version, content: this.db.content! },
      mode,
    ))
    const inside = session as unknown as InsideSession
    session.onText((event) => {
      if (event.remote && inside.holding) this.disturbed = true
    })
  }
  crash() {
    this.power.on = false
  }
  get holding() {
    return (this.session as unknown as InsideSession).holding
  }
  async type(at?: (text: string) => number) {
    const session = this.session,
      power = this.power,
      text = session.text(),
      word = `[${this.name}${this.n++}]`
    const spots = [...text.matchAll(/\n|$/g)].map((match) => match.index),
      spot = at ? at(text) : spots[Math.floor(Math.random() * spots.length)]
    session.change([{ from: spot, to: spot, insert: word }])
    const kept = await session.persist().then(
      () => true,
      () => false,
    )
    if (power.on && kept) this.durable.push(word)
    return word
  }
}
const good: Network = { lost: () => null }
const world = async () => {
  const db = new FakeLiveNotes("# Plan\n\nOne.\n\nTwo.\n\nThree.\n")
  db.roles.set("ada", "owner").set("bob", "editor").set("eve", "viewer")
  return { db, disk: testDatabase() }
}

test("typing before the room exists starts it, and two tabs that opened offline share the text", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    bob = new Tab(db, disk, "bob", "b", good)
  await ada.start()
  await bob.start()
  await ada.type()
  await bob.type()
  expect(db.room).toBeNull()
  await ada.session.send()
  await bob.session.send()
  await ada.session.pull()
  expect(ada.session.text()).toBe(bob.session.text())
  expect(ada.session.text()).toContain("[a0]")
  expect(ada.session.text()).toContain("[b0]")
  expect(ada.session.text().match(/# Plan/g)).toHaveLength(1)
})
test("a note opened in an archived project shows what was saved last, and goes live again after unarchiving", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    bob = new Tab(db, disk, "bob", "b", good)
  await ada.start()
  await ada.type()
  await ada.session.send()
  db.saveLive()
  db.saveFile("ada", null, { op: "put", path: db.path, base: db.version, content: "Saved outside.\n" })
  db.archive()
  await bob.start()
  await bob.session.pull()
  expect([bob.session.text(), bob.session.stopped, bob.session.canEdit]).toEqual(["Saved outside.\n", null, false])
  db.archived = false
  await bob.session.pull()
  const word = await bob.type()
  await bob.session.send()
  await ada.session.pull()
  expect(ada.session.text()).toBe(bob.session.text())
  expect(ada.session.text()).toContain(word)
  expect(ada.session.text()).toContain("Saved outside.")
})
test("edits made offline are placed in a note that was folded away and changed since", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good)
  await ada.start()
  await ada.type()
  await ada.session.send()
  const word = await ada.type()
  ada.crash()
  db.saveLive()
  db.fold()
  db.saveFile("bob", null, { op: "put", path: db.path, base: db.version, content: db.content!.replace("Three.", "Three, changed.") })
  await ada.start()
  expect(ada.session.text()).toContain(word)
  await ada.session.send()
  db.saveLive()
  expect(db.content).toContain(word)
  expect(db.content).toContain("Three, changed.")
  expect(db.content!.match(/\[a0\]/g)).toHaveLength(1)
})
test("a private draft stays private through all of that, until Save", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    bob = new Tab(db, disk, "bob", "b", good)
  await ada.start("manual-live")
  await bob.start()
  await bob.type()
  await bob.session.send()
  await ada.session.pull()
  const word = await ada.type()
  await ada.session.send()
  db.saveLive()
  db.fold()
  ada.crash()
  await ada.start()
  await bob.type()
  await bob.session.send()
  await ada.session.pull()
  expect(ada.session.text()).toContain("[b1]")
  expect(ada.session.text()).toContain(word)
  expect(db.room!.source).not.toContain(word)
  await ada.session.send(true)
  expect(db.room!.source).toContain(word)
  expect(ada.session.pending).toBe(false)
})
test("in Manual nothing on screen changes until the person asks, also when the note was started again", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    bob = new Tab(db, disk, "bob", "b", good)
  await ada.start("manual")
  await bob.start()
  await bob.type()
  await bob.session.send()
  await ada.session.pull()
  const mine = await ada.type(),
    shown = ada.session.text()
  expect(shown).not.toContain("[b0]")
  expect(ada.session.serverText()).toContain("[b0]")
  db.saveLive()
  db.fold()
  await bob.type()
  await bob.session.send()
  await ada.session.pull()
  expect(ada.session.text()).toBe(shown)
  expect(ada.session.serverText()).toContain("[b1]")
  expect(db.room!.source).not.toContain(mine)
  ada.crash()
  await ada.start()
  expect(ada.session.text()).toBe(shown)
  await ada.session.pull(true)
  for (const word of [mine, "[b0]", "[b1]"]) expect(ada.session.text().split(word)).toHaveLength(2)
  expect(db.room!.source).not.toContain(mine)
  await ada.session.send(true)
  expect(db.room!.source).toBe(ada.session.text())
  // After a save, a reload still shows this draft and not what came in meanwhile.
  await bob.session.pull()
  await bob.type()
  await bob.session.send()
  const after = await ada.type(),
    screen = ada.session.text()
  await ada.session.pull()
  ada.crash()
  await ada.start()
  expect(ada.session.text()).toBe(screen)
  expect(ada.session.serverText()).toContain("[b2]")
  await ada.session.setMode("live")
  ada.mode = "live"
  expect(ada.session.text()).toContain("[b2]")
  await ada.session.send()
  expect(db.room!.source).toContain(after)
  expect(db.room!.source).toBe(ada.session.text())
})
test("Undo takes back one group at a time and only this person's edits", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    bob = new Tab(db, disk, "bob", "b", good)
  await ada.start()
  await bob.start()
  const { session } = ada,
    add = (insert: string, group?: string) => session.change([{ from: session.text().length, to: session.text().length, insert }], group)
  add("a", "typing 1")
  add("b", "typing 1")
  await bob.type(() => 0)
  await bob.session.send()
  await session.pull()
  add("c", "typing 1")
  add("d", "typing 2")
  add("pasted")
  add("again")
  const start = db.content!
  expect(session.history("undo")).toBe(`[b0]${start}abcdpasted`)
  expect(session.history("undo")).toBe(`[b0]${start}abcd`)
  expect(session.history("undo")).toBe(`[b0]${start}abc`)
  expect(session.history("undo")).toBe(`[b0]${start}`)
  expect(session.history("undo")).toBe(`[b0]${start}`)
  expect(session.history("redo")).toBe(`[b0]${start}abc`)
  add("e", "typing 1")
  expect(session.history("undo")).toBe(`[b0]${start}abc`)
})
test("a private draft that is thrown away is no draft; Undo brings it back until the note is closed", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    bob = new Tab(db, disk, "bob", "b", good)
  for (const mode of ["manual-live", "manual"] as const) {
    await ada.start(mode)
    await bob.start()
    await bob.type()
    await bob.session.send()
    await ada.session.pull(true)
    const word = await ada.type(),
      theirs = await bob.type()
    await bob.session.send()
    await ada.session.pull()
    expect(ada.session.pending).toBe(true)
    await ada.session.discard()
    expect(ada.session.pending).toBe(false)
    expect(ada.session.text()).toBe(ada.session.takenText())
    expect(ada.session.text().includes(theirs)).toBe(mode === "manual-live")
    expect(ada.session.history("undo")).toContain(word)
    expect(ada.session.pending).toBe(true)
    await ada.session.discard()
    const before = db.room!.sequence
    ada.crash()
    await ada.start(mode)
    expect(ada.session.pending).toBe(false)
    expect(ada.session.text()).toBe(ada.session.takenText())
    await ada.session.pull(true)
    await ada.session.send(true)
    expect(db.room!.sequence).toBe(before)
    expect(ada.session.text()).toBe(db.room!.source)
    ada.crash()
  }
})
test("Discard takes only what is private: text on its way to everyone stays, typed in Live or covered by a Save", async () => {
  const { db, disk } = await world()
  let cut = false
  const ada = new Tab(db, disk, "ada", "a", { lost: () => (cut ? "request" : null) }),
    bob = new Tab(db, disk, "bob", "b", good)
  const now = () => [ada.session.pending, ada.session.sending, ada.session.draft]
  for (const mode of ["manual-live", "manual"] as const)
    for (const saved of [false, true]) {
      await ada.start(saved ? mode : "live")
      await bob.start()
      await ada.session.pull(true)
      cut = true
      const goes = await ada.type()
      if (saved) await expect(ada.session.send(true)).rejects.toThrow("network")
      else await ada.session.setMode(mode)
      expect(now()).toEqual([true, true, false])
      const mine = await ada.type()
      expect(now()).toEqual([true, true, true])
      await ada.session.discard()
      expect(now()).toEqual([true, true, false])
      expect(ada.session.text()).toContain(goes)
      expect(ada.session.text()).not.toContain(mine)
      // Undo brings back a private draft, and it is one after a reload too.
      expect(ada.session.history("undo")).toContain(mine)
      await ada.session.persist()
      ada.crash()
      await ada.start(mode)
      expect(now()).toEqual([true, true, true])
      expect(ada.session.text()).toContain(mine)
      await ada.session.discard()
      cut = false
      await bob.type()
      await bob.session.send()
      await ada.session.send()
      await ada.session.pull(true)
      expect(now()).toEqual([false, false, false])
      expect(db.room!.source).toContain(goes)
      expect(db.room!.source).not.toContain(mine)
      expect(ada.session.text()).toBe(db.room!.source)
      ada.crash()
      bob.crash()
    }
})
test("what was typed in private and taken out again never leaves this device, also when the person goes Live", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good)
  for (const reload of [false, true]) {
    await ada.start("manual-live")
    const sent: string[] = [],
      { remote } = ada.session as unknown as { remote: LiveRemote },
      watch = (remote: LiveRemote) => {
        const { push } = remote
        remote.push = (session, id, update) => {
          sent.push(Buffer.from(update, "base64").toString("latin1"))
          return push(session, id, update)
        }
      }
    watch(remote)
    await ada.session.pull()
    const gone = await ada.type()
    await ada.session.discard()
    const kept = await ada.type()
    if (reload) {
      // The choice was made, and the page went before anything was sent.
      await ada.session.setMode("live")
      ada.crash()
      await ada.start("live")
      watch((ada.session as unknown as { remote: LiveRemote }).remote)
    } else await ada.session.setMode("live")
    await ada.session.send()
    expect(db.room!.source).toContain(kept)
    expect(sent.join()).toContain(kept)
    expect(sent.join()).not.toContain(gone)
    // In Live the edits go as they are again.
    const last = await ada.type()
    await ada.session.send()
    expect(sent.at(-1)).toContain(last)
    ada.crash()
  }
})
test("a passage changed on both sides keeps the shared text and gives the person theirs", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good)
  await ada.start()
  await ada.type()
  await ada.session.send()
  const at = ada.session.text().indexOf("Two.")
  ada.session.change([{ from: at, to: at + 4, insert: "Twenty." }])
  await ada.session.persist()
  ada.crash()
  db.saveLive()
  db.fold()
  db.saveFile("bob", null, { op: "put", path: db.path, base: db.version, content: db.content!.replace("Two.", "Second.") })
  await ada.start()
  await ada.session.pull()
  expect(ada.session.text()).toContain("Second.")
  expect(ada.session.kept.map((clash) => clash.mine).join()).toContain("Twenty")
  ada.crash()
  await ada.start()
  expect(ada.session.kept).toHaveLength(1)
})
test("text being composed stays as it is, also when the note is started again, and what came in meanwhile follows", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    bob = new Tab(db, disk, "bob", "b", good)
  await ada.start()
  await bob.start()
  await ada.type()
  await ada.session.send()
  await bob.session.pull()
  void ada.session.holdIncoming(true)
  const composing = await ada.type(),
    screen = ada.session.text()
  await bob.type()
  await bob.session.send()
  await ada.session.pull()
  await ada.session.send()
  expect(ada.session.text()).toBe(screen)
  expect(db.room!.source).toContain(composing)
  db.saveLive()
  db.fold()
  await bob.type()
  await bob.session.send()
  const more = await ada.type(),
    later = ada.session.text()
  await ada.session.send()
  await ada.session.pull()
  expect(ada.session.text()).toBe(later)
  expect(ada.session.pending).toBe(true)
  await ada.session.holdIncoming(false)
  await ada.session.send()
  await ada.session.pull()
  for (const word of [composing, more, "[b0]", "[b1]"]) expect(ada.session.text().split(word)).toHaveLength(2)
  expect(ada.session.text()).toBe(db.room!.source)
  expect(ada.session.pending).toBe(false)
})
test("a Save pressed offline goes out later with exactly what it covered, also after a reload and when the note was started again", async () => {
  const { db, disk } = await world(),
    line = { lost: (): "request" | null => (online ? null : "request") }
  let online = true
  const ada = new Tab(db, disk, "ada", "a", line),
    bob = new Tab(db, disk, "bob", "b", good)
  await ada.start("manual-live")
  await bob.start()
  await bob.type()
  await bob.session.send()
  await ada.session.pull()
  online = false
  const saved = await ada.type()
  await ada.session.send(true).catch(() => {})
  const later = await ada.type()
  expect(ada.session.sending).toBe(true)
  ada.crash()
  db.saveLive()
  db.fold()
  await bob.type()
  await bob.session.send()
  online = true
  await ada.start()
  await ada.session.send()
  expect(db.room!.source).toContain(saved)
  expect(db.room!.source).not.toContain(later)
  for (const word of [saved, later, "[b0]", "[b1]"]) expect(ada.session.text().split(word)).toHaveLength(2)
  expect([ada.session.sending, ada.session.pending]).toEqual([false, true])
})
test("what was typed in Live still goes out after switching to Manual offline; what comes after stays private", async () => {
  const { db, disk } = await world(),
    line = { lost: (): "request" | null => (online ? null : "request") }
  let online = true
  const ada = new Tab(db, disk, "ada", "a", line)
  await ada.start()
  await ada.type()
  await ada.session.send()
  online = false
  const live = await ada.type()
  await ada.session.setMode("manual")
  const draft = await ada.type()
  online = true
  await ada.session.send()
  expect(db.room!.source).toContain(live)
  expect(db.room!.source).not.toContain(draft)
})
test("an edit whose write failed is not taken for kept because a write beside it succeeded", async () => {
  const { db, disk } = await world(),
    tab = new Tab(db, disk, "ada", "a", { lost: () => null })
  await tab.start()
  // The edit's own write fails while another one, begun before that was known, is under way.
  let writes = 0
  tab.diskFails = () => writes++ === 0
  tab.session.change([{ from: 0, to: 0, insert: "kept " }])
  await tab.session.holdIncoming(false)
  expect(writes).toBe(2)
  await tab.session.persist()
  tab.crash()
  await tab.start()
  expect(tab.session.text()).toStartWith("kept ")
})
test("a write that failed is not forgotten because another one, started before it, succeeds", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good)
  await ada.start()
  await ada.type()
  await ada.session.send()
  const journal = (ada.session as unknown as { journal: LiveJournal }).journal,
    { append, replace, remember } = journal
  let finish = () => {}
  const slow = new Promise<void>((resolve) => (finish = resolve))
  journal.remember = (document) => slow.then(() => remember.call(journal, document))
  const other = ada.session.holdIncoming(false)
  await new Promise((resolve) => setTimeout(resolve, 5))
  journal.append = journal.replace = () => Promise.reject(new Error("no space"))
  const lost = await ada.type()
  expect(ada.durable).not.toContain(lost)
  Object.assign(journal, { append, replace, remember })
  finish()
  await other
  expect(ada.session.stored).toBe(false)
  // The next words come after those in the document, so without them they would be lost as well.
  const word = await ada.type()
  expect(ada.durable).toContain(word)
  ada.crash()
  await ada.start()
  expect(ada.session.text()).toContain(word)
  expect(ada.session.text()).toContain(lost)
})
const play =
  (modes: ("live" | "manual-live" | "manual")[], diskFails = 0) =>
  async () => {
    // LIVE_GAMES_MS=120000 plays for two minutes: run it that long after changing the session, the journal or the function.
    const until = Date.now() + Number(process.env.LIVE_GAMES_MS ?? 2_000),
      totals = { held: 0, games: 0, words: 0, crashes: 0, restarts: 0, kept: 0, versions: 0 }
    while (Date.now() < until) {
      const { db, disk } = await world(),
        random = Math.random,
        wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
      const speed = random() * 2
      db.between = () => wait(random() * speed)
      let calm = false
      const network: Network = { lost: () => (calm || random() > 0.12 ? null : random() < 0.5 ? "request" : "reply") }
      const tabs = ["ada", "ada", "bob"].map((user, index) => new Tab(db, disk, user, "abc"[index], network))
      await Promise.all(tabs.map((tab, index) => tab.start(modes[index])))
      for (const tab of tabs) {
        let failed = false
        tab.diskFails = () => (failed = !failed && !calm && random() < diskFails)
      }
      const outside: string[] = [],
        leaks: string[] = []
      const settle = async (work: Promise<unknown>): Promise<void> => {
        try {
          await work
        } catch (error) {
          if (!(error instanceof LiveRemoteError)) throw error
        }
      }
      let busy = true
      const typists = tabs.map(async (tab) => {
        for (let round = 0; round < 25; round++) {
          await tab.type()
          const session = tab.session,
            work = random()
          if (random() < 0.15) {
            totals.held++
            void settle(session.holdIncoming(!tab.holding))
          }
          const manual = session.mode !== "live",
            save = manual && work < 0.15
          if (save || (!manual && work < 0.5)) tab.shared = tab.n
          const sent = settle(
            work < 0.5 ? session.send(save) : work < 0.7 ? session.pull(manual && work < 0.6 ? true : undefined) : Promise.resolve(),
          )
          if (random() < 0.08) {
            await wait(random() * 3)
            tab.crash()
            totals.crashes++
            await wait(1)
            await tab.start()
          } else if (random() < 0.7) await sent
          await wait(random() * 3)
        }
      })
      const others = (async () => {
        while (busy) {
          await wait(random() * 12)
          const chance = random(),
            everywhere = `${db.room?.source ?? ""}${db.content}`
          for (const tab of tabs)
            if (tab.session.mode !== "live")
              for (let n = tab.shared; n < tab.n; n++) if (everywhere.includes(`[${tab.name}${n}]`)) leaks.push(`[${tab.name}${n}]`)
          if (chance < 0.4) db.saveLive()
          else if (chance < 0.5) {
            db.saveLive()
            if (db.room) totals.restarts++
            db.fold()
          } else if (chance < 0.7) {
            const word = `[out${outside.length}]`
            if (db.saveFile("bob", null, { op: "put", path: db.path, base: db.version, content: `${db.content}${word}\n` }).status === "saved")
              outside.push(word)
          } else if (chance < 0.75) {
            db.enabled = false
            await wait(3)
            db.enabled = true
          } else if (chance < 0.8) {
            db.archive()
            await wait(3)
            db.archived = false
          }
        }
      })()
      await Promise.all(typists)
      busy = false
      await others
      calm = true
      for (const tab of tabs) await tab.session.holdIncoming(false)
      for (let round = 0; round < 6; round++)
        for (const tab of tabs) {
          await tab.session.pull(true)
          await tab.session.send(true)
        }
      db.saveLive()
      const kept = tabs.flatMap((tab) => tab.session.kept.map((clash) => clash.mine)).join("\n"),
        problems = leaks.map((word) => `${word} was shared before Save`)
      for (const tab of tabs) {
        if (tab.disturbed) problems.push(`${tab.name} changed while composing`)
        if (tab.session.pending) problems.push(`${tab.name} still pending`)
        if (tab.session.text() !== db.content) problems.push(`${tab.name} differs`)
      }
      for (const word of [...tabs.flatMap((tab) => tab.durable), ...outside]) {
        const count = db.content!.split(word).length - 1
        if (count > 1 || (count === 0 && !kept.includes(word))) problems.push(`${word} ${count} times`)
      }
      if (db.bytes !== new TextEncoder().encode(db.content!).length) problems.push("size drifted")
      totals.games++
      totals.words += tabs.reduce((sum, tab) => sum + tab.durable.length, 0)
      totals.kept += tabs.reduce((sum, tab) => sum + tab.session.kept.length, 0)
      totals.versions += db.versions.length
      expect(problems).toEqual([])
      for (const tab of tabs) tab.crash()
    }
    if (process.env.LIVE_GAMES_MS) console.log(modes.join(), totals)
  }
test(
  "many tabs, crashes, lost answers, restarts and outside saves: nothing that reached the journal is lost or doubled",
  play(["live", "live", "live"]),
  200_000,
)
test("the same with private drafts: they are shared by Save and by nothing else", play(["manual", "live", "manual-live"]), 200_000)
test("the same while storage in the browser fails now and then, but not twice in a row", play(["live", "manual-live", "live"], 0.1), 200_000)

test("a version saved elsewhere before anyone typed live reaches a note that is open", async () => {
  const { db, disk } = await world(),
    ada = new Tab(db, disk, "ada", "a", good),
    eve = new Tab(db, disk, "eve", "e", good)
  await ada.start()
  await eve.start()
  db.saveFile("bob", null, { op: "put", path: db.path, base: db.version, content: "# Plan\n\nOne, by an older app.\n" })
  // Someone who can only read never starts live text: for them the saved file is all there is.
  await eve.session.pull()
  expect([db.room, eve.session.ended]).toEqual([null, true])
  await ada.session.pull()
  expect(ada.session.text()).toBe("# Plan\n\nOne, by an older app.\n")
  await eve.session.pull()
  expect([eve.session.text(), eve.session.ended]).toEqual([ada.session.text(), false])
})

test("an unchanged room read during private typing does not write the journal again", async () => {
  const { db, disk } = await world()
  const ada = new Tab(db, disk, "ada", "a", good)
  await ada.start()
  await ada.type()
  await ada.session.send()
  await ada.session.setMode("manual")
  await ada.session.pull()
  const word = await ada.type()
  let writes = 0
  ada.diskFails = () => { writes++; return false }
  await ada.session.pull()
  expect(writes).toBe(0)
  await ada.start("manual")
  expect(ada.session.text()).toContain(word)
})

test("a whole-file save with thousands of separate insertions keeps the room usable", async () => {
  const list = (mark: string) => Array.from({ length: 10_200 }, (_, i) => `${i}: ${mark}\n`).join("")
  const db = new FakeLiveNotes(list("no"))
  db.roles.set("ada", "owner").set("bob", "editor")
  const ada = new Tab(db, testDatabase(), "ada", "a", good)
  await ada.start()
  const first = await ada.type(() => 0)
  await ada.session.send()
  db.saveLive()
  const outside = first + list("yes")
  expect(db.saveFile("bob", null, { op: "put", path: db.path, base: db.version, content: outside }).status).toBe("saved")
  await ada.session.pull()
  expect(ada.session.stopped).toBeNull()
  expect(ada.session.text()).toBe(outside)
  const last = await ada.type((text) => text.length)
  await ada.session.send()
  expect(db.room?.source).toBe(outside + last)
}, 30_000)

test("a large outside edit keeps private typing beside the same item", async () => {
  for (const next of ["", "yes"]) {
    const list = (mark: string) => Array.from({ length: 10_200 }, (_, i) => `${i}: ${mark}\n`).join("")
    const base = list("no")
    const db = new FakeLiveNotes(base)
    db.roles.set("ada", "owner").set("bob", "editor")
    const ada = new Tab(db, testDatabase(), "ada", "a", good)
    await ada.start()
    await testRemote(db, "bob").open()
    await ada.session.pull()
    const word = await ada.type((text) => text.indexOf("5100:") + 2)
    const outside = list(next)
    expect(db.saveFile("bob", null, { op: "put", path: db.path, base: db.version, content: outside }).status).toBe("saved")
    await ada.session.pull()
    await ada.session.send()
    expect(db.room?.source?.indexOf(word)).toBe(outside.indexOf("5100:") + 2)
    expect(db.room?.source).toBe(outside.replace("5100:", `51${word}00:`))
  }
}, 30_000)
