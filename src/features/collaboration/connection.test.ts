import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { LiveConnection, type LiveClock, type LiveSignal, type LiveStatus } from "./connection"
import { LiveJournal, type SyncMode } from "./journal"
import { LiveSession } from "./session"
import { testDatabase, testRemote, type Network } from "./testing"

/** Time that passes only when a test says so. */
class Clock implements LiveClock {
  now = 0
  private timers: { at: number; work: () => void }[] = []
  after(ms: number, work: () => void) {
    const timer = { at: this.now + ms, work }
    this.timers.push(timer)
    return () => void (this.timers = this.timers.filter((other) => other !== timer))
  }
  random = () => 0.5
  async pass(ms: number, idle: () => Promise<void>) {
    const end = this.now + ms
    for (;;) {
      await idle()
      const next = this.timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      this.now = next.at
      this.timers = this.timers.filter((timer) => timer !== next)
      next.work()
    }
    this.now = end
  }
}
async function world(beforeVersion?: () => void) {
  const db = new FakeLiveNotes("# Plan\n\nOne.\n")
  db.roles.set("ada", "owner").set("bob", "editor").set("eve", "viewer")
  const disk = testDatabase(),
    clock = new Clock(),
    heard = new Set<(signal: LiveSignal) => void>()
  // Everyone hears every signal, a moment later, as over Realtime.
  db.now = () => Date.UTC(2026, 0, 5, 12) + clock.now
  db.signal = (signal) => void setTimeout(() => heard.forEach((hear) => hear(signal)))
  const opened: LiveConnection[] = []
  const idle = async () => {
    for (let quiet = 0; quiet < 3; quiet++) {
      await new Promise((resolve) => setTimeout(resolve, 1))
      if (opened.some((connection) => (connection as unknown as { running: unknown }).running)) quiet = -1
    }
  }
  const open = async (user: string, name: string, mode: SyncMode = "live") => {
    const net = { online: true, reads: 0 },
      network: Network = { lost: () => (net.online ? null : "request") },
      remote = testRemote(db, user, network),
      { read } = remote
    remote.read = (since) => {
      net.reads++
      return read(since)
    }
    const session = await LiveSession.open(remote, new LiveJournal(disk, name), { version: db.version, content: db.content! }, mode)
    const connection = new LiveConnection(
      session,
      {
        save: (chosen) => {
          beforeVersion?.()
          return remote.save(chosen)
        },
        subscribe: (changed) => {
          heard.add(changed)
          return () => void heard.delete(changed)
        },
      },
      clock,
    )
    opened.push(connection)
    const seen: LiveStatus[] = []
    connection.subscribe(() => seen.push(connection.snapshot()))
    const type = async (word: string) => {
      const end = session.text().length
      session.change([{ from: end, to: end, insert: word }])
      await session.persist().catch(() => {})
    }
    await idle()
    return { connection, session, net, seen, type, status: () => connection.snapshot() }
  }
  const pass = (ms: number) => clock.pass(ms, idle),
    count = (name: string) => db.calls.filter((call) => call === name).length
  return { db, clock, open, pass, count }
}

test("typing alone is gathered for two seconds, with others for less than half of one, and nothing asks when nothing happens", async () => {
  const { db, open, pass, count } = await world(),
    ada = await open("ada", "a")
  for (const key of "Hello there") {
    await ada.type(key)
    await pass(100)
  }
  expect(count("append_live_note")).toBe(0)
  await pass(1_000)
  expect(count("append_live_note")).toBe(1)
  ada.connection.together = true
  for (const key of "Hello there") {
    await ada.type(key)
    await pass(100)
  }
  await pass(400)
  expect(count("append_live_note")).toBe(4)
  await pass(20_000)
  const { length } = db.calls
  await pass(3_600_000)
  expect(db.calls.length).toBe(length)
  expect(ada.status()).toMatchObject({ connection: "online", pending: false, sending: false, stored: true, refusal: null })
})
test("a version is made ten seconds after typing stops, and once a minute while it goes on", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a")
  await ada.type("One")
  await pass(11_900)
  expect(db.version).toBe(1)
  await pass(200)
  expect(db.version).toBe(2)
  for (let second = 0; second < 130; second++) {
    await ada.type(".")
    await pass(1_000)
  }
  expect(db.version).toBe(4)
  await pass(15_000)
  expect(db.version).toBe(5)
  expect(db.content).toBe(ada.session.text())
  // Each of them had a number of its own, and all of the typing is one version in the history.
  expect(db.versions.map(({ version, first, origin }) => [version, first, origin])).toEqual([
    [1, null, "save"],
    [5, 2, "automatic"],
  ])
  await pass(600_000)
  expect(db.version).toBe(5)
})
test("a version that someone made with Save stays as it was", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a")
  await ada.type("One")
  await pass(12_100)
  await ada.type("Two")
  const saved = await ada.connection.save(),
    text = db.content
  await ada.type("Three")
  await pass(12_100)
  expect(db.versions.map(({ version, origin }) => [version, origin])).toEqual([
    [1, "save"],
    [saved, "save"],
    [saved + 1, "automatic"],
  ])
  expect(db.versions[1]!.content).toBe(text)
})
test("everyone sees what others type; the echo of one's own edits is not read again", async () => {
  const { open, pass } = await world(),
    ada = await open("ada", "a"),
    bob = await open("bob", "b")
  await ada.type("From Ada.")
  await pass(2_500)
  expect(bob.session.text()).toContain("From Ada.")
  const reads = [ada.net.reads, bob.net.reads]
  expect(ada.net.reads).toBe(1)
  await ada.type("More.")
  await pass(2_500)
  await bob.type("From Bob.")
  await pass(2_500)
  expect(ada.session.text()).toBe(bob.session.text())
  expect([ada.net.reads, bob.net.reads]).toEqual(reads.map((count) => count + 1))
})
test("offline: it says so, keeps everything, and sends all of it once when it can", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a")
  ada.net.online = false
  await ada.type("First.")
  await pass(3_000)
  expect(ada.status()).toMatchObject({ connection: "offline", pending: true, stored: true })
  await ada.type("Second.")
  await pass(120_000)
  await ada.type("Third.")
  const { length } = db.calls
  await pass(60_000)
  expect(db.calls.length).toBe(length)
  ada.net.online = true
  ada.connection.refresh()
  await pass(1)
  expect(ada.status()).toMatchObject({ connection: "online", pending: false })
  for (const word of ["First.", "Second.", "Third."]) expect(db.room!.source.split(word)).toHaveLength(2)
  await pass(15_000)
  expect(db.content).toBe(ada.session.text())
})
test("a network that comes back unannounced is noticed within half a minute", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a")
  ada.net.online = false
  await ada.type("Later.")
  await pass(600_000)
  ada.net.online = true
  await pass(40_000)
  expect(db.room!.source).toContain("Later.")
})
test("Save in Live covers what was typed before it, also while typing goes on", async () => {
  const { db, open } = await world(),
    ada = await open("ada", "a")
  await ada.type("Before.")
  db.between = async () => {
    db.between = async () => {}
    await ada.type("During.")
  }
  const version = await ada.connection.save()
  expect(db.version).toBe(version)
  expect(db.content).toContain("Before.")
})
test("the editor hears that a draft arrived before waiting for its file version", async () => {
  let atVersion: LiveStatus | undefined
  const { db, open } = await world(() => {
    atVersion = ada.status()
  })
  db.signal = () => {}
  const ada = await open("ada", "a", "manual-live")
  await ada.type("Earlier draft.")
  await ada.connection.save()
  expect(atVersion).toMatchObject({ pending: false, sending: false })
  expect(db.content).toContain("Earlier draft.")
})
test("Save of a private draft: nothing goes before it, a failed one goes later with exactly its text", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a", "manual-live")
  await ada.type("Draft.")
  await pass(60_000)
  expect(db.room).toBeNull()
  expect(ada.status()).toMatchObject({ pending: true, sending: false })
  ada.net.online = false
  await expect(ada.connection.save()).rejects.toMatchObject({ code: "network" })
  expect(ada.status().connection).toBe("offline")
  await ada.type("Later.")
  expect(ada.status()).toMatchObject({ pending: true, sending: true })
  await pass(5_000)
  expect(ada.status().connection).toBe("offline")
  ada.net.online = true
  await pass(60_000)
  expect(db.content).toContain("Draft.")
  expect(db.content).not.toContain("Later.")
  expect(ada.status()).toMatchObject({ pending: true, sending: false, connection: "online" })
  await ada.connection.save()
  expect(db.content).toContain("Later.")
})
test("in Manual, updates wait and are announced until they are taken in", async () => {
  const { open, pass } = await world(),
    ada = await open("ada", "a", "manual"),
    bob = await open("bob", "b")
  await bob.type("From Bob.")
  await pass(3_000)
  expect(ada.status().incoming).toBe(true)
  expect(ada.session.text()).not.toContain("From Bob.")
  await ada.connection.takeIn()
  expect(ada.status().incoming).toBe(false)
  expect(ada.session.text()).toContain("From Bob.")
})
test("live editing switched off keeps the text here, and sends it when it is on again", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a")
  await ada.type("One.")
  await pass(20_000)
  db.enabled = false
  await ada.type("Two.")
  await pass(3_000)
  expect(ada.status()).toMatchObject({ refusal: "off", pending: true, connection: "online" })
  const placed = ada.session.placedIn(db.content!)
  expect(placed.text).toContain("Two.")
  const { length } = db.calls
  await pass(3_600_000)
  expect(db.calls.length).toBe(length)
  db.enabled = true
  ada.connection.refresh()
  await pass(100)
  expect(ada.status()).toMatchObject({ refusal: null, pending: false })
  expect(db.room!.source).toContain("Two.")
})
test("an archived project and a lost role are said once, and nothing is lost", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a"),
    bob = await open("bob", "b")
  db.archived = true
  await ada.type("Archived before the first edit.")
  await pass(3_000)
  expect(ada.status()).toMatchObject({ refusal: "access", canEdit: false, pending: true })
  db.archived = false
  ada.connection.refresh()
  await pass(100)
  expect(ada.status()).toMatchObject({ refusal: null, canEdit: true, pending: false })
  db.archive()
  await ada.type("Archived.")
  await pass(3_000)
  expect(ada.status()).toMatchObject({ refusal: "archived", canEdit: false, pending: true })
  db.archived = false
  ada.connection.refresh()
  await pass(100)
  expect(ada.status()).toMatchObject({ refusal: null, canEdit: true, pending: false })
  db.roles.delete("bob")
  await bob.type("Removed.")
  await pass(3_000)
  expect(bob.status()).toMatchObject({ refusal: "access", canEdit: false, pending: true })
  expect(bob.session.text()).toContain("Removed.")
  expect(db.room!.source).not.toContain("Removed.")
})
test("whoever watches hears that a refused editor may still read the note, and that a note they only read is no live one any more", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a"),
    bob = await open("bob", "b"),
    eve = await open("eve", "e")
  await ada.type("One.")
  await pass(3_000)
  let heard = bob.status()
  bob.connection.subscribe(() => {
    heard = bob.status()
  })
  db.roles.set("bob", "commenter")
  await bob.type("Two.")
  await pass(3_000)
  // Typed, and refused: that does not say yet whether bob may read it.
  expect(heard).toMatchObject({ stopped: "access", refusal: "access", canEdit: false, pending: true })
  bob.connection.refresh()
  await pass(100)
  expect(heard).toMatchObject({ stopped: null, refusal: "access", canEdit: false, pending: true })
  let ended = eve.status().ended
  eve.connection.subscribe(() => {
    ended = eve.status().ended
  })
  expect(ended).toBe(false)
  db.room = null
  eve.connection.refresh()
  await pass(100)
  expect(ended).toBe(true)
})
test("a viewer follows, never starts a room and never sees a failure", async () => {
  const { db, open, pass } = await world(),
    eve = await open("eve", "e")
  await pass(60_000)
  expect(db.room).toBeNull()
  expect(eve.status()).toMatchObject({ connection: "online", refusal: null, canEdit: false, pending: false })
  const ada = await open("ada", "a")
  await ada.type("From Ada.")
  await pass(3_000)
  expect(eve.session.text()).toContain("From Ada.")
  expect(eve.status()).toMatchObject({ connection: "online", refusal: null, canEdit: false })
})
test("a note that someone renames while it is open keeps working and says where it is", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a")
  await ada.type("One.")
  await pass(2_000)
  expect(ada.status().path).toBe(db.path)
  const { path } = db,
    before = ada.net.reads
  db.saveFile("bob", null, { op: "move", path, to: "moved/note.mdx", base: db.version })
  await ada.type("Two.")
  await pass(2_000)
  expect(ada.status()).toMatchObject({ path: "moved/note.mdx", pending: false, refusal: null })
  expect(db.room!.source).toContain("One.Two.")
  expect(ada.net.reads - before).toBeLessThan(4)
})
test("a save from outside is taken in for everyone, by whoever asks first", async () => {
  const { db, open, pass, count } = await world(),
    ada = await open("ada", "a"),
    bob = await open("bob", "b")
  await ada.type("Typed.")
  await pass(20_000)
  db.saveFile("bob", "client", { op: "put", path: db.path, base: db.version, content: `${db.content!}Outside.\n` })
  await pass(1_000)
  for (const { session } of [ada, bob]) expect(session.text()).toContain("Outside.")
  expect(db.room!.source.match(/Outside\./g)).toHaveLength(1)
  expect(count("append_live_note")).toBeLessThanOrEqual(3)
})
test("typing tells the editor when something is different, not at every key", async () => {
  const { open, pass } = await world(),
    ada = await open("ada", "a")
  ada.seen.length = 0
  for (const key of "forty keys of ordinary typing, quite fast") {
    await ada.type(key)
    await pass(80)
  }
  await pass(5_000)
  expect(ada.seen.length).toBeLessThanOrEqual(6)
  expect(ada.status().pending).toBe(false)
})
test("leaving sends and saves at once, and then nothing runs; offline the journal keeps it", async () => {
  const { db, open, pass } = await world(),
    ada = await open("ada", "a")
  await ada.type("Last words.")
  await ada.connection.close()
  expect(db.content).toContain("Last words.")
  const { length } = db.calls
  await pass(600_000)
  expect(db.calls.length).toBe(length)
  const again = await open("ada", "a")
  again.net.online = false
  await again.type("On a train.")
  await again.connection.close()
  const later = await open("ada", "a")
  expect(later.session.text()).toContain("On a train.")
  await pass(100)
  expect(db.room!.source).toContain("On a train.")
})

for (const mode of ["live", "manual"] as const) test(`a stalled ${mode} save reports the delay and finishes once`, async () => {
  const { open, clock, pass } = await world()
  const ada = await open("ada", "a", mode)
  const send = ada.session.send.bind(ada.session)
  const gate = Promise.withResolvers<void>()
  let calls = 0
  ada.session.send = async (chosen) => {
    calls++
    await gate.promise
    return send(chosen)
  }
  await ada.type("Kept.")
  const saving = mode === "manual" ? ada.connection.save() : null
  try {
    await clock.pass(4_000, async () => {})
    expect(ada.status().connection).toBe("online")
    await clock.pass(10_000, async () => {})
    expect(ada.status()).toMatchObject({ connection: "waiting", pending: true, stored: true })
  } finally {
    gate.resolve()
  }
  await saving
  await pass(30_000)
  expect(calls).toBe(1)
  expect(ada.status()).toMatchObject({ connection: "online", pending: false })
})

test("a flush racing a manual save does not request another version on page hide", async () => {
  let versions = 0
  const { open, pass } = await world(() => versions++)
  const ada = await open("ada", "a", "manual")
  await ada.type("Ready.")
  await Promise.all([ada.connection.save(), ada.connection.flush()])
  await ada.connection.flush()
  await pass(30_000)
  expect(ada.status().pending).toBe(false)
  expect(versions).toBe(1)
})
