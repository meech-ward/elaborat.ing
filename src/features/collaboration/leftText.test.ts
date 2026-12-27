import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { forgetLiveNotes, leftTexts } from "./leftText"
import { journalKey, type SyncMode } from "./journal"
import { acquireJournal, handOver, lockName } from "./recovery"
import { LiveSession } from "./session"
import { testDatabase, testRemote } from "./testing"

async function world() {
  const db = new FakeLiveNotes("# Plan\n\nOne.\n\nTwo.\n")
  db.roles.set("ada", "owner")
  const disk = testDatabase(),
    held: string[] = []
  const locks = {
    request: (_: string, options: unknown, work: (lock: unknown) => unknown) => Promise.resolve(work(options)),
    query: async () => ({ held: held.map((name) => ({ name })) }),
  } as unknown as LockManager
  const note = { scope: JSON.stringify(["account", crypto.randomUUID()]), fileId: db.fileId }
  const type = async (word: string, mode: SyncMode, after = "One.") => {
    const tab = new Map<string, string>()
    const { journal } = await acquireJournal(disk, note, { getItem: (key) => tab.get(key) ?? null, setItem: (key, value) => void tab.set(key, value) }, { request: async (_: string, __: unknown, work: (lock: unknown) => unknown) => work(note) } as unknown as LockManager)
    const session = await LiveSession.open(testRemote(db, "ada", { lost: () => null }), journal, { version: db.version, content: db.content! }, mode)
    const at = session.text().indexOf(after) + after.length
    session.change([{ from: at, to: at, insert: word }])
    await session.persist()
    return { session, key: journal.key }
  }
  return { db, disk, held, locks, note, type, look: async () => (await leftTexts(note.scope, disk, locks)).get(note.fileId) }
}
const saved = "# Plan\n\nOne.\n\nTwo.\n"

test("nothing typed is nothing left", async () => {
  expect(await (await world()).look()).toBeUndefined()
})
test("a private draft of a closed note stands in the saved file as it is now", async () => {
  const { look, type } = await world()
  await type(" Mine.", "manual-live")
  expect((await look())!(saved)).toEqual({ text: "# Plan\n\nOne. Mine.\n\nTwo.\n", unsaved: "private" })
  expect((await look())!("# Plan\n\nOne.\n\nTwo.\n\nTheirs.\n")).toEqual({ text: "# Plan\n\nOne. Mine.\n\nTwo.\n\nTheirs.\n", unsaved: "private" })
})
test("a draft that the saved file has by now is none", async () => {
  const { look, type } = await world()
  await type(" Mine.", "manual-live")
  expect((await look())!("# Plan\n\nOne. Mine.\n\nTwo.\n").unsaved).toBeNull()
})
test("text typed in Live that is not sent waits, and an open tab's is left to that tab", async () => {
  const { held, look, note, type } = await world(),
    { key } = await type(" Offline.", "live")
  expect((await look())!(saved)).toEqual({ text: "# Plan\n\nOne. Offline.\n\nTwo.\n", unsaved: "waiting" })
  held.push(lockName(key))
  expect(journalKey({ ...note, writer: JSON.parse(key)[2] })).toBe(key)
  expect(await look()).toBeUndefined()
})
test("two tabs' drafts are both there, and more typing is seen at the next look", async () => {
  const { look, type } = await world()
  await type(" First.", "manual")
  expect((await look())!(saved).text).toContain("One. First.")
  await type(" Second.", "live", "Two.")
  expect((await look())!(saved)).toEqual({ text: "# Plan\n\nOne. First.\n\nTwo. Second.\n", unsaved: "private" })
})

/** The project's files as the ordinary editor keeps them. */
function ordinary(fileId: string, savedContent: string, draft = false) {
  const drafts: { path: string; content: string; baseRevision: string | null }[] = []
  return {
    drafts,
    listEntries: async () => ({ files: [{ path: "notes/plan.md", server: { id: fileId }, draft, unsynced: false, conflict: false }] }),
    read: async () => ({ savedContent, revision: "3" }),
    persistDrafts: async (entries: typeof drafts) => void drafts.push(...entries),
  }
}
test("where live editing was switched off, a closed note's text goes on as an ordinary draft", async () => {
  const { disk, locks, look, note, type } = await world()
  await type(" Mine.", "manual-live")
  const waits = ordinary(note.fileId, saved, true)
  await handOver(disk, note.scope, waits, locks)
  expect(waits.drafts).toEqual([])
  const files = ordinary(note.fileId, `${saved}\nTheirs.\n`)
  await handOver(disk, note.scope, files, locks)
  expect(files.drafts).toEqual([{ path: "notes/plan.md", content: "# Plan\n\nOne. Mine.\n\nTwo.\n\nTheirs.\n", baseRevision: "3" }])
  expect(await look()).toBeUndefined()
})
test("words that someone else changed too are both in the draft", async () => {
  const { disk, locks, note, type } = await world()
  const { session } = await type(" Mine.", "manual-live")
  session.change([{ from: session.text().indexOf("Two."), to: session.text().indexOf("Two.") + 4, insert: "Second." }])
  await session.persist()
  const files = ordinary(note.fileId, "# Plan\n\nOne.\n\nTwice.\n")
  await handOver(disk, note.scope, files, locks)
  expect(files.drafts[0].content).toBe("# Plan\n\nOne. Mine.\n\nTwice Second.\n")
})
test("forgetting a project takes its live notes and no one else's", async () => {
  const { disk, look, note, type } = await world()
  await type(" Mine.", "manual-live")
  await disk.keep(note.scope, note.fileId, { sequence: 4 })
  await forgetLiveNotes((scope) => scope === JSON.stringify(["another", "project"]), disk)
  expect((await look())!(saved).unsaved).toBe("private")
  await forgetLiveNotes((scope) => scope === note.scope, disk)
  expect(await look()).toBeUndefined()
  expect(await disk.recall(note.scope, note.fileId)).toBeNull()
  expect((await disk.journals()).all).toEqual([])
})
