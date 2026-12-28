import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { IDBFactory, IDBObjectStore } from "fake-indexeddb"
import { LiveDatabase, LiveJournal, type SyncMode } from "./journal"
import { acquireJournal, journalKey, journalName, sendWaiting, takeDraft, textLeft } from "./recovery"
import { LiveSession } from "./session"
import { testDatabase, testRemote } from "./testing"

const ACCOUNT = "account-ada"
/** Web Locks as tabs of one browser share them. */
class Locks {
  private held = new Set<string>()
  query = async () => ({ held: [...this.held].map((name) => ({ name })) })
  request = async (name: string, ...rest: unknown[]) => {
    const work = rest.at(-1) as (lock: unknown) => unknown,
      options = (rest.length > 1 ? rest[0] : {}) as { ifAvailable?: boolean; signal?: AbortSignal }
    while (this.held.has(name)) {
      if (options.ifAvailable) return work(null)
      if (options.signal?.aborted) throw options.signal.reason
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    this.held.add(name)
    try {
      return await work({ name })
    } finally {
      this.held.delete(name)
    }
  }
}
class Tab {
  private items = new Map<string, string>()
  getItem = (key: string) => this.items.get(key) ?? null
  setItem = (key: string, value: string) => void this.items.set(key, value)
}
async function world() {
  const db = new FakeLiveNotes("# Plan\n\nOne.\n")
  db.roles.set("ada", "owner")
  const disk = testDatabase(),
    locks = new Locks() as unknown as LockManager
  const net = { online: true },
    note = { scope: JSON.stringify([ACCOUNT, db.projectId]), fileId: db.fileId }
  const remote = testRemote(db, "ada", { lost: () => (net.online ? null : "request") })
  const open = async (tab: Tab, mode: SyncMode = "live") => {
    const { journal, release } = await acquireJournal(disk, note, tab, locks)
    const session = await LiveSession.open(remote, journal, { version: db.version, content: db.content! }, mode)
    const type = async (word: string) => {
      session.change([{ from: session.text().length, to: session.text().length, insert: word }])
      await session.persist()
    }
    return {
      session,
      key: journal.key,
      close: async () => {
        release()
        await new Promise((resolve) => setTimeout(resolve))
      },
      type,
    }
  }
  return {
    db,
    disk,
    net,
    open,
    send: () => sendWaiting(disk, ACCOUNT, () => remote, locks),
    left: async () => {
      const request = (await disk.get()).transaction("rooms").objectStore("rooms").getAllKeys()
      return new Promise<IDBValidKey[]>((resolve) => {
        request.onsuccess = () => resolve(request.result)
      })
    },
    locks,
    note,
  }
}

test("text typed offline in a tab that closed is sent later, once, and its journal goes", async () => {
  const { db, net, open, send, left } = await world(),
    tab = await open(new Tab())
  net.online = false
  await tab.type("Typed on a train.")
  await tab.session.send().catch(() => {})
  await tab.close()
  expect(await send()).toMatchObject([{ reason: "waiting", mode: "live" }])
  expect(await left()).toHaveLength(1)
  net.online = true
  expect(await send()).toEqual([])
  expect(await send()).toEqual([])
  db.saveLive()
  expect(db.content!.match(/Typed on a train/g)).toHaveLength(1)
  expect(await left()).toEqual([])
})
test("an open tab keeps its own journal, and a private draft is listed but never sent", async () => {
  const { db, net, open, send } = await world(),
    tab = await open(new Tab())
  net.online = false
  await tab.type("Mine.")
  net.online = true
  expect(await send()).toEqual([])
  expect(db.room).toBeNull()
  await tab.session.send()
  await tab.close()
  const draft = await open(new Tab(), "manual-live")
  await draft.type("Private.")
  await draft.close()
  expect(await send()).toMatchObject([{ reason: "private", mode: "manual-live" }])
  expect(db.room!.source).not.toContain("Private.")
})
test("a note that opens while what was left is being sent has the private draft of the tab before", async () => {
  const { open, send } = await world(),
    draft = await open(new Tab(), "manual-live")
  await draft.type("Private.")
  await draft.close()
  for (let round = 0; round < 20; round++) {
    const sending = send()
    for (let turn = 0; turn < round; turn++) await Promise.resolve()
    const opened = await open(new Tab(), "manual-live")
    expect(opened.session.text()).toContain("Private.")
    await sending
    await opened.close()
  }
  // Beside an open tab that has it, it is not waited for.
  const first = await open(new Tab(), "manual-live"),
    started = Date.now()
  expect((await open(new Tab(), "manual-live")).session.text()).not.toContain("Private.")
  expect(Date.now() - started).toBeLessThan(500)
  await first.close()
})
test("text that is only on this device is listed with the note it is in, and a draft that was thrown away is gone", async () => {
  const { disk, note, open, send, left } = await world(),
    draft = await open(new Tab(), "manual-live")
  expect(await textLeft(disk, note.scope)).toEqual([])
  await draft.type("Private.")
  expect(await textLeft(disk, note.scope)).toMatchObject([{ fileId: note.fileId, mode: "manual-live", text: "# Plan\n\nOne.\nPrivate." }])
  expect(await textLeft(disk, JSON.stringify(["someone-else", "project"]))).toEqual([])
  await draft.session.discard()
  await draft.close()
  expect(await send()).toEqual([])
  expect(await left()).toEqual([])
})
test("a device remembers what was last looked at for each account and note, and keeps the journals of an earlier version", async () => {
  const factory = new IDBFactory() as unknown as globalThis.IDBFactory
  await new Promise<void>((resolve) => {
    const request = factory.open("elaborating-live-notes", 2)
    request.onupgradeneeded = () => {
      request.result.createObjectStore("updates", { keyPath: "id" }).createIndex("room", "room")
      request.result.createObjectStore("batches")
      request.result.createObjectStore("rooms").put({ old: true }, "a key")
    }
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
  })
  const disk = new LiveDatabase(factory)
  expect(await disk.recall("ada", "note")).toBeNull()
  const journal = new LiveJournal(disk, "a key")
  await journal.keep("ada", "note", () => ({ value: { sequence: 4 }, over: (kept) => kept === null }))
  // Something newer is there: it stays.
  await journal.keep("ada", "note", () => ({ value: { sequence: 3 }, over: (kept) => (kept as { sequence: number }).sequence < 3 }))
  expect(await disk.recall<{ sequence: number }>("ada", "note")).toEqual({ sequence: 4 })
  expect(await disk.recall("bob", "note")).toBeNull()
  const rooms = (await disk.get()).transaction("rooms").objectStore("rooms").getAllKeys()
  await new Promise((resolve) => (rooms.onsuccess = resolve))
  expect(rooms.result).toEqual(["a key"])
})
test("text for a note that was deleted stays on the device for the person", async () => {
  const { db, open, send, left } = await world(),
    tab = await open(new Tab())
  await tab.type("Kept.")
  await tab.close()
  db.saveFile("ada", null, { op: "delete", path: db.path, base: db.version })
  expect(await send()).toMatchObject([{ reason: "refused" }])
  expect(await left()).toHaveLength(1)
})
test("a reloaded tab finds its own journal; two tabs never share one; a new tab continues what a closed one left", async () => {
  const { net, open } = await world(),
    first = new Tab(),
    second = new Tab()
  net.online = false
  const a = await open(first),
    b = await open(second)
  expect(a.key).not.toBe(b.key)
  await b.type("From the second tab.")
  await a.close()
  await b.close()
  const again = await open(first)
  expect(again.key).toBe(a.key)
  const third = await open(new Tab())
  expect(third.key).toBe(b.key)
  expect(third.session.text()).toContain("From the second tab.")
})
test("text keeps the mode it was typed in; an empty journal takes the mode the person uses now", async () => {
  const { db, net, open } = await world(),
    tab = new Tab(),
    draft = await open(tab, "manual-live")
  await draft.type("Private.")
  await draft.close()
  const live = await open(tab, "live")
  expect(live.session.mode).toBe("manual-live")
  await live.session.send()
  expect(db.room).toBeNull()
  await live.session.setMode("live")
  await live.session.send()
  expect(db.room!.source).toContain("Private.")
  await live.close()
  const manual = await open(tab, "manual")
  expect(manual.session.mode).toBe("manual")
  await manual.type("Also private.")
  await manual.close()
  const again = await open(tab, "live")
  await again.session.send()
  expect(db.room!.source).not.toContain("Also private.")
  await again.session.setMode("live")
  net.online = false
  await again.type("Shared later.")
  await again.session.setMode("manual")
  net.online = true
  expect(again.session.text()).toContain("Shared later.")
  await again.session.send(true)
  for (const word of ["Private.", "Also private.", "Shared later."]) expect(db.room!.source.split(word)).toHaveLength(2)
})
test("a reload waits while another tab is sending its text, and never starts a second journal beside it", async () => {
  const { open, locks, note } = await world(),
    tab = new Tab(),
    before = await open(tab, "manual-live")
  await before.type("Private.")
  await before.close()
  const busy = locks.request(`live-journal:${before.key}`, {}, () => new Promise((resolve) => setTimeout(resolve, 60)))
  const again = await open(tab, "manual-live")
  await busy
  expect(again.key).toBe(before.key)
  expect(again.session.text()).toContain("Private.")
  expect(journalName(before.key)).toMatchObject({ ...note, account: ACCOUNT })
  expect(journalKey(journalName(before.key)!)).toBe(before.key)
  expect(journalName(JSON.stringify([note.scope, note.fileId, crypto.randomUUID(), "w"]))).toBeNull()
})
test("an unsaved draft of the ordinary editor goes in once, with two tabs and with a page that closes halfway", async () => {
  const { db, disk, open, locks, note } = await world()
  let draft: { name: string; base: string; text: string } | null = {
    name: "1:abc",
    base: db.content!,
    text: db.content!.replace("One.", "One, two."),
  }
  const read = () => Promise.resolve(draft),
    discard = () => Promise.resolve(void (draft = null))
  const a = await open(new Tab(), "manual-live"),
    b = await open(new Tab(), "manual-live")
  // The page closes after the journal has the text and before the draft is gone.
  await new Promise<void>((closed) => {
    const close = () => {
      closed()
      return new Promise<never>(() => {})
    }
    void takeDraft(disk, note, a.session, read, close, new Locks() as unknown as LockManager)
  })
  expect(a.session.text()).toContain("One, two.")
  expect(draft).not.toBeNull()
  await Promise.all([takeDraft(disk, note, b.session, read, discard, locks), takeDraft(disk, note, b.session, read, discard, locks)])
  expect(draft).toBeNull()
  expect(b.session.text()).not.toContain("One, two.")
  await a.session.send()
  expect(db.room).toBeNull()
  await a.close()
  const again = await open(new Tab())
  await again.session.setMode("live")
  await again.session.send()
  expect(db.room!.source.match(/One, two\./g)).toHaveLength(1)
})
test("a draft is not discarded while this browser cannot store it", async () => {
  const { db, disk, open, locks, note } = await world(),
    tab = await open(new Tab())
  let discarded = 0
  const draft = () => Promise.resolve({ name: "1:abc", base: db.content!, text: `${db.content!}Mine.\n` }),
    take = () => takeDraft(disk, note, tab.session, draft, () => Promise.resolve(void discarded++), locks)
  const inside = LiveJournal.prototype as unknown as { write(work: unknown): Promise<void> },
    { write } = inside
  inside.write = () => Promise.reject(new Error("no space"))
  try {
    await expect(take()).rejects.toThrow()
    await expect(take()).rejects.toThrow()
  } finally {
    inside.write = write
  }
  expect([discarded, tab.session.stored]).toEqual([0, false])
  await take()
  expect([discarded, tab.session.stored]).toEqual([1, true])
  expect(tab.session.text().match(/Mine\./g)).toHaveLength(1)
})
test("a connection the browser closed is opened again, and nothing typed meanwhile is missing", async () => {
  const { disk, open } = await world(),
    tab = new Tab(),
    { session, close, type } = await open(tab, "manual-live")
  await type("Before.")
  ;(await disk.get()).close()
  await type("Meanwhile.")
  expect(session.stored).toBe(true)
  await type("After.")
  await close()
  const again = await open(tab, "manual-live")
  expect(again.session.text()).toContain("Before.Meanwhile.After.")
})
test("a write that the browser refuses rejects with its reason, and is no error of the page", async () => {
  const { disk, open } = await world()
  const { key, type } = await open(new Tab())
  await type("Kept.")
  const journal = new LiveJournal(disk, key)
  await journal.load()
  const { put } = IDBObjectStore.prototype
  IDBObjectStore.prototype.put = () => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
  }
  try {
    await expect(journal.append({ order: 9, update: new Uint8Array() })).rejects.toThrow("The quota has been exceeded.")
  } finally {
    IDBObjectStore.prototype.put = put
  }
  await journal.append({ order: 9, update: new Uint8Array() })
})
