import { expect, test } from "bun:test"
import type { SupabaseClient } from "@supabase/supabase-js"
import * as Y from "yjs"
import { encodeBytes, hydrateLiveRoom, type LiveRead } from "../../../shared/live-note"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import type { ReviewPayload } from "../../../supabase/functions/_shared/fakeNoteReviews"
import { liveRequest } from "../../../supabase/functions/_shared/liveNotes"
import { liveDecision } from "../../../supabase/functions/_shared/liveReviews"
import { LocalReviewSession } from "./session"
import { SupabaseReviewRemote } from "./remote"

// The ordinary review of a note that was live: suggestions can have lost their
// place there. An app that does not know them must get out of such a review too.

const NOTE = "One apple is here.\n\nFigs are there.\n"
async function world(live: boolean) {
  const db = new FakeLiveNotes(NOTE),
    ada = crypto.randomUUID(),
    keys = { project_id: db.projectId, file_id: db.fileId },
    deps = db.deps(ada),
    rpc = (name: string, args: object) => deps.rpc(name, { ...keys, mutation_id: crypto.randomUUID(), ...args }) as Promise<{ review: { id: string; version: number } }>
  db.roles.set(ada, "owner")
  const at = NOTE.indexOf("apple"),
    payload: ReviewPayload = { base: NOTE, suggestions: [{ id: "one", from: at, to: at + 5, expected: "apple", insert: "cherry" }, { id: "two", from: at + 6, to: at + 8, expected: "is", insert: "was" }] }
  await rpc("save_note_review", { review_id: crypto.randomUUID(), expected_version: null, base_version: 1, payload })
  // Someone types over both, and the review follows the note.
  const { room } = (await liveRequest({ ...keys, action: "open" }, deps)) as LiveRead,
    doc = hydrateLiveRoom(room!),
    vector = Y.encodeStateVector(doc)
  doc.getText("source").delete(at, 8)
  doc.getText("source").insert(at, "other words are")
  await liveRequest({ ...keys, action: "update", session_id: room!.session_id, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) }, deps)
  db.saveLive()
  const review = [...db.reviews.records.values()][0]!
  await liveDecision({ ...keys, action: "rebase_review", review_id: review.id }, deps)
  db.enabled = live
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: ada }, access_token: "token" } }, error: null }) },
    rpc: (name: string, args: Record<string, unknown>) => {
      const answer = deps.rpc(name, args).then(
        (data) => ({ data: structuredClone(data), error: null, status: 200 }),
        (error: { code: string; message: string }) => ({ data: null, error, status: 400 }),
      )
      return Object.assign(answer, { setHeader: () => answer })
    },
  } as unknown as Pick<SupabaseClient, "auth" | "rpc">
  const remote = new SupabaseReviewRemote(client, { userId: ada, projectId: db.projectId, fileId: db.fileId, baseVersion: db.version }),
    session = new LocalReviewSession("scope", db.fileId, "note.md", "md", remote)
  await session.refresh()
  return { db, remote, session, stored: () => [...db.reviews.records.values()][0]! }
}

test("suggestions without a place are shown, declined one by one or together, and then the review can be finished", async () => {
  for (const live of [true, false]) {
    const { db, session, stored } = await world(live)
    expect(session.snapshot().review?.suggestions).toEqual([])
    expect(session.snapshot().displaced.map(({ id, expected, insert }) => [id, expected, insert])).toEqual([["one", "apple", "cherry"], ["two", "is", "was"]])
    await expect(session.stop()).rejects.toThrow("Accept or reject the remaining suggestions first.")
    await session.reject("one")
    expect(session.snapshot().displaced.map(({ id }) => id)).toEqual(["two"])
    await session.reject(null)
    expect(session.snapshot().displaced).toEqual([])
    expect(stored().displaced).toEqual([])
    const before = db.content
    await session.stop()
    expect(stored().status).toBe("closed")
    expect(db.content).toBe(before)
    expect(db.reviews.decisions.flatMap(({ decision, selected }) => selected.map(({ id }) => [decision, id]))).toEqual([["reject", "one"], ["reject", "two"]])
  }
})

test("an app that does not know them finishes such a review once live editing is off, and a new one can begin", async () => {
  const off = await world(false),
    // As an app from before: it only counts what has a place.
    finish = async ({ remote, stored }: Awaited<ReturnType<typeof world>>) => remote.finish((await remote.load())!, crypto.randomUUID()).then(() => stored().status, (error: Error) => error.message)
  expect(await finish(off)).toBe("closed")
  expect(off.db.reviews.decisions.flatMap(({ decision, selected }) => selected.map(({ id, insert }) => [decision, id, insert]))).toEqual([["reject", "one", "cherry"], ["reject", "two", "was"]])
  const base = off.db.content!
  expect((await off.remote.save({ base, suggestions: [{ id: "new", from: 0, to: 3, expected: "One", insert: "Some" }] }, null, crypto.randomUUID())).version).toBe(1)
  const on = await world(true)
  expect(await finish(on)).toContain("refused")
  expect(on.stored().status).toBe("open")
})
