import { expect, test } from "bun:test"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { MemoryProjectDatabase } from "@/features/project-storage/database"
import type { LocalFile, LocalProject } from "@/features/project-storage/model"
import type { NewestText } from "@/features/project-storage/openText"
import { deletedNotes, everyText, forgetLiveNotes, keepDeleted, leftTexts, letArrive } from "./leftText"
import { journalKey, LiveJournal, type SyncMode } from "./journal"
import { keptPassages } from "./kept"
import { leavePassages, passagesLeft } from "./passages"
import { acquireJournal, handOver, lockName, wholeTexts } from "./recovery"
import { LiveSession } from "./session"
import { testDatabase, testRemote } from "./testing"

async function world() {
  const db = new FakeLiveNotes("# Plan\n\nOne.\n\nTwo.\n")
  db.roles.set("ada", "owner")
  const disk = testDatabase(),
    held: string[] = []
  const locks = {
    request: async (name: string, ...rest: unknown[]) => (rest.at(-1) as (lock: unknown) => unknown)(held.includes(name) ? null : { name }),
    query: async () => ({ held: held.map((name) => ({ name })) }),
  } as unknown as LockManager
  const note = { scope: JSON.stringify(["account", crypto.randomUUID()]), fileId: db.fileId }
  const type = async (word: string, mode: SyncMode, after = "One.") => {
    const tab = new Map<string, string>()
    const { journal } = await acquireJournal(disk, note, { getItem: (key) => tab.get(key) ?? null, setItem: (key, value) => void tab.set(key, value) }, { request: async (name: string, __: unknown, work: (lock: unknown) => unknown) => work(held.includes(name) ? null : note), query: async () => ({ held: [] }) } as unknown as LockManager)
    const session = await LiveSession.open(testRemote(db, "ada", { lost: () => null }), journal, { version: db.version, content: db.content!, path: "notes/plan.md" }, mode)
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
  // No mark for it in a list, but whoever deletes the file hears of it.
  expect((await look())!(saved)).toEqual({ text: saved, unsaved: null, typing: true })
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
test("a closed journal cannot put passages already kept for a decision into a draft or copy them twice", async () => {
  const { disk, locks, note, type } = await world()
  const { session } = await type(" Mine.", "manual-live")
  const at = session.text().indexOf("Two.")
  session.change([{ from: at, to: at + 4, insert: "Second." }])
  await session.persist()
  const theirs = "# Plan\n\nOne.\n\nTwice.\n"
  const waits = keptPassages(session.placedIn(theirs))
  expect(waits).toHaveLength(1)
  leavePassages(note.scope, note.fileId, waits)
  // The page closed between keeping the passages and deleting the journal.
  const copy = (await wholeTexts(disk, note.scope, note.fileId, new Map([[note.fileId, waits]]))).get(note.fileId)!
  const files = ordinary(note.fileId, theirs)
  await handOver(disk, note.scope, files, locks)
  expect(files.drafts).toEqual([{ path: "notes/plan.md", content: "# Plan\n\nOne. Mine.\n\nTwice.\n", baseRevision: "3" }])
  expect(passagesLeft(note.scope, note.fileId)).toEqual(waits)
  expect(copy(theirs, 3, null, undefined)?.text.match(/Second/g)).toHaveLength(1)
  expect((await disk.journals()).typed).toHaveLength(0)
})
/** A project on this device with these files: each its text, with the id it has on the server, or without one a draft that was never saved. */
async function projectWith(scope: string, files: { path: string; text: string; id?: string }[] = []) {
  const [partition, id] = JSON.parse(scope) as string[],
    device = new MemoryProjectDatabase()
  const project: LocalProject = { partition, id, title: "Notes", pendingTitle: null, role: "owner", revision: 3, created: true, archivedAt: null, syncError: null, pending: null }
  const rows = files.map(({ path, text, id: server }): LocalFile => ({
    partition, projectId: id, localId: crypto.randomUUID(), path, batch: null, conflict: null,
    ...(server ? { base: { id: server, path, version: 1, content: text }, content: text, draft: null } : { base: null, content: null, draft: { content: text, token: null } }),
  }))
  await device.transaction(partition, "readwrite", async (tx) => {
    await tx.putProject(project)
    for (const row of rows) await tx.putFile(row)
  })
  const now = async () => (await device.transaction(partition, "readonly", (tx) => tx.listFiles(id))).map(({ path, content, draft }) => ({ path, content, draft: draft?.content ?? null }))
  return { device, project, rows, now }
}
const mine = "# Plan\n\nOne. Mine.\n\nTwo.\n"
test("what was typed in a note that someone deleted elsewhere becomes a file of its own, once", async () => {
  const { disk, locks, note, type } = await world()
  await type(" Mine.", "manual-live")
  const { device, project, rows, now } = await projectWith(note.scope, [{ path: "notes/plan.md", text: saved, id: note.fileId }])
  expect(await keepDeleted(device, project, rows, disk, locks)).toBe(false)
  expect(await deletedNotes(project, rows, disk)).toEqual([])
  // The files that are listed so far are not all of them.
  expect(await keepDeleted(device, { ...project, partial: { revision: 4, metadata: false } }, [], disk, locks)).toBe(false)
  await device.transaction(project.partition, "readwrite", (tx) => tx.deleteFile(project.id, "notes/plan.md"))
  expect(await deletedNotes(project, [], disk)).toEqual([{ path: "notes/plan.md", content: mine }])
  expect(await keepDeleted(device, project, [], disk, locks)).toBe(true)
  expect(await now()).toEqual([{ path: "notes/plan.md", content: null, draft: mine }])
  expect(await deletedNotes(project, [], disk)).toEqual([])
  expect(await keepDeleted(device, project, [], disk, locks)).toBe(false)
})
test("a page that closes halfway leaves the words of a deleted note in one file", async () => {
  const { disk, locks, note, type } = await world()
  await type(" Mine.", "live")
  const { device, project, rows, now } = await projectWith(note.scope, [{ path: "notes/plan.md", text: mine }])
  expect(await keepDeleted(device, project, rows, disk, locks)).toBe(true)
  expect(await now()).toEqual([{ path: "notes/plan.md", content: null, draft: mine }])
  expect((await disk.journals()).all).toEqual([])
})
test("where the deleted note was recovered, or something else has its name, the words are in a file beside that", async () => {
  const { disk, locks, note, type } = await world()
  await type(" Mine.", "manual")
  const { device, project, rows, now } = await projectWith(note.scope, [{ path: "notes/plan.md", text: saved, id: crypto.randomUUID() }])
  expect(await keepDeleted(device, project, rows, disk, locks)).toBe(true)
  expect(await now()).toEqual([
    { path: "notes/plan (my copy).md", content: null, draft: mine },
    { path: "notes/plan.md", content: saved, draft: null },
  ])
})
test("a deleted note that a tab still has open keeps its words there, and they count", async () => {
  const { disk, held, locks, note, type } = await world(),
    { key } = await type(" Mine.", "live")
  held.push(lockName(key))
  const { device, project, now } = await projectWith(note.scope)
  expect(await keepDeleted(device, project, [], disk, locks)).toBe(false)
  expect(await now()).toEqual([])
  expect(await deletedNotes(project, [], disk)).toEqual([{ path: "notes/plan.md", content: mine }])
})
test("a deleted note without anything of this person's is forgotten, and a passage that waited for their choice is kept", async () => {
  const { disk, locks, note, type } = await world(),
    { session } = await type(" Mine.", "manual-live")
  await session.discard()
  const { device, project, now } = await projectWith(note.scope)
  expect(await deletedNotes(project, [], disk)).toEqual([])
  await keepDeleted(device, project, [], disk, locks)
  expect(await now()).toEqual([])
  expect((await disk.journals()).all).toEqual([])
  const { session: other } = await type("", "live")
  other.kept = [{ from: 13, to: 17, base: "Two.", mine: "My second.", theirs: "Two.", before: "One.\n\n", after: "\n" }]
  await other.setMode("live")
  await keepDeleted(device, project, [], disk, locks)
  expect(await now()).toEqual([{ path: "notes/plan.md", content: null, draft: "# Plan\n\nOne.\n\nTwo.\n\nMy second.\n" }])
})
test("a journal knows where its note was last, and one from before it did still gives its words a name", async () => {
  const { db, disk, locks, note, type } = await world(),
    { session, key } = await type(" Mine.", "manual-live")
  db.saveFile("ada", null, { op: "move", path: db.path, base: db.version, to: "plans/moved.md" })
  await session.pull()
  const { project } = await projectWith(note.scope)
  expect(await deletedNotes(project, [], disk)).toEqual([{ path: "plans/moved.md", content: mine }])
  const journal = new LiveJournal(disk, key),
    { edits, batch, path: _, ...document } = (await journal.load())!
  void _
  await journal.replace(document, edits, batch)
  const { device, now } = await projectWith(note.scope)
  await keepDeleted(device, project, [], disk, locks)
  expect(await now()).toEqual([{ path: "Deleted note.md", content: null, draft: mine }])
})
test("for a copy, leaving and deleting, text that did not arrive counts whichever tab has it, and nothing is counted twice", async () => {
  const { disk, held, note, type } = await world()
  const every = async (shown: NewestText | null = null, own?: string) => (await everyText(note.scope, undefined, disk)).get(note.fileId)?.(saved, 1, shown, own)
  expect(await every()).toBeUndefined()
  const { key } = await type(" Mine.", "live")
  held.push(lockName(key))
  const text = "# Plan\n\nOne. Mine.\n\nTwo.\n"
  expect(await every()).toEqual({ text, unsaved: "waiting" })
  // The note is open on this page: its text has it already, and is late or not, it did not arrive.
  expect(await every({ text, unsaved: null }, key)).toEqual({ text, unsaved: "waiting" })
  await type(" Private.", "manual-live", "Two.")
  expect(await every({ text, unsaved: null }, key)).toEqual({ text: "# Plan\n\nOne. Mine.\n\nTwo. Private.\n", unsaved: "private" })
})
test("what others wrote and no version has yet is in a copy of a closed note, and never replaces a newer version", async () => {
  const { db, disk, note, type } = await world()
  const { session } = await type(" Theirs.", "live")
  await session.send()
  const every = async (content: string, version?: number) => (await everyText(note.scope, undefined, disk)).get(note.fileId)?.(content, version, null, undefined)
  const now = "# Plan\n\nOne. Theirs.\n\nTwo.\n"
  expect(await every(saved, db.version)).toEqual({ text: now, unsaved: null, shared: now })
  expect(await every(`${saved}\nLater.\n`, db.version + 1)).toBeNull()
  // A copy that was changed on this device is not the server's version.
  expect(await every(`${saved}\nMine.\n`)).toBeNull()
})
test("a passage that lost its place counts as text of this person's, and is in a copy beside the other wording", async () => {
  const { disk, locks, note, type } = await world()
  const { session } = await type("", "live")
  session.kept = [{ from: 13, to: 17, base: "Two.", mine: "My second.", theirs: "Two.", before: "One.\n\n", after: "\n" }]
  await session.setMode("live")
  const every = async (content: string) => (await everyText(note.scope, undefined, disk)).get(note.fileId)?.(content, 1, null, undefined)
  expect(await every(saved)).toEqual({ text: "# Plan\n\nOne.\n\nTwo.\n\nMy second.\n", unsaved: "private" })
  // Its place is gone: no word is left out.
  expect((await every("# Plan\n\nOne.\n"))!.text).toBe("# Plan\n\nOne.\n\nMy second.\n")
  // Where live editing is switched off, it goes on in the ordinary draft.
  const files = ordinary(note.fileId, saved)
  await handOver(disk, note.scope, files, locks)
  expect(files.drafts[0].content).toBe("# Plan\n\nOne.\n\nTwo.\n\nMy second.\n")
})
test("whoever counts unsent text waits a moment for what another tab is sending, and not for a private draft", async () => {
  const { disk, held, locks, note, type } = await world()
  const { session, key } = await type(" Mine.", "live")
  held.push(lockName(key))
  const waiting = letArrive(note.scope, disk, locks)
  setTimeout(() => void session.send(), 300)
  await waiting
  expect(session.pending).toBe(false)
  const { key: draft } = await type(" Private.", "manual-live")
  held.push(lockName(draft))
  const from = performance.now()
  await letArrive(note.scope, disk, locks)
  expect(performance.now() - from).toBeLessThan(1_500)
})
test("a tab that types on after its project was taken from this device keeps nothing here", async () => {
  const { disk, note, type } = await world()
  const { session } = await type(" Mine.", "live")
  await forgetLiveNotes((scope) => scope === note.scope, disk)
  session.change([{ from: 0, to: 0, insert: "More. " }])
  await session.persist().catch(() => {})
  await session.send().catch(() => {})
  await session.setMode("manual-live")
  expect(session.stored).toBe(false)
  expect(await disk.journals()).toEqual({ all: [], typed: [], edits: [] })
})
test("forgetting a project takes its live notes and no one else's", async () => {
  const { disk, look, note, type } = await world()
  const { key } = await type(" Mine.", "manual-live"),
    journal = new LiveJournal(disk, key),
    looked = () => ({ value: { text: "What was on screen." }, over: () => true })
  await journal.keep(note.scope, note.fileId, looked)
  expect(await disk.recall(note.scope, note.fileId)).not.toBeNull()
  await forgetLiveNotes((scope) => scope === JSON.stringify(["another", "project"]), disk)
  expect((await look())!(saved).unsaved).toBe("private")
  await forgetLiveNotes((scope) => scope === note.scope, disk)
  expect(await look()).toBeUndefined()
  // The tab that has the note open says once more what the person looked at.
  await journal.keep(note.scope, note.fileId, looked)
  expect(await disk.recall(note.scope, note.fileId)).toBeNull()
  expect((await disk.journals()).all).toEqual([])
})
