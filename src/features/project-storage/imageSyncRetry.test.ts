import { expect, test } from "bun:test"
import { MemoryProjectDatabase } from "./database"
import { ProjectFileStore } from "./fileStore"
import { ProjectLibrary } from "./library"
import { partitionKey } from "./model"
import { createClient } from "@supabase/supabase-js"
import { BUSY, RemoteError, SupabaseProjectRemote } from "./remote"
import { FakeProjectServer, OWNER } from "./testing"
import { imageDigest, imageObjectKeys } from "../images/types"

test("only explicit retry clears an invalid image upload stop, preserving saved bytes and newer note drafts", async () => {
  const db = new MemoryProjectDatabase()
  const server = new FakeProjectServer()
  const remote = server.remote(OWNER)
  const partition = partitionKey("https://example.supabase.co", OWNER)
  let broken = true, uploads = 0
  const library = new ProjectLibrary(db, { ...remote, uploadImage: async (...args) => {
    uploads++
    if (broken) throw new RemoteError("invalid", "The image thumbnail service is temporarily unavailable.")
    return remote.uploadImage(...args)
  } }, partition)
  const id = await library.create("Retry images")
  await library.syncProject(id)
  const store = new ProjectFileStore(db, partition, id)
  const data = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="), character => character.charCodeAt(0))
  const bytes = new Blob([data], { type: "image/png" })
  const imageId = crypto.randomUUID()
  const asset = { id: imageId, ...imageObjectKeys(id, imageId), media_type: "image/png" as const, byte_length: bytes.size, width: 1, height: 1, sha256: await imageDigest(data), preview_type: "image/png" as const, preview_byte_length: bytes.size }
  const savedText = "![Photo](photo.png)\n"
  await store.stageImage("photo.png", bytes, asset, [{ path: "note.md", content: savedText, baseRevision: null }], bytes)
  await store.saveImages(["photo.png"], [{ path: "note.md", content: savedText, expectedRevision: null }])
  const note = await store.read("note.md")
  await store.persistDrafts([{ path: "note.md", content: `${savedText}\nStill writing.`, baseRevision: note.revision }])
  expect(await library.syncProject(id)).toMatchObject({ status: "stopped", reason: "invalid" })
  expect((await store.readImage("photo.png")).size).toBe(bytes.size)
  expect(await store.read("note.md")).toMatchObject({ content: `${savedText}\nStill writing.`, savedContent: savedText, draft: true })
  expect(server.content(id, "note.md")).toBeUndefined()
  expect(uploads).toBe(1)
  broken = false
  expect(await library.syncProject(id)).toMatchObject({ status: "stopped", reason: "invalid" })
  await library.syncWaiting()
  expect(uploads).toBe(1)
  expect((await db.transaction(partition, "readonly", tx => tx.getProject(id)))?.syncError).toBe("invalid")
  expect(await library.syncProject(id, true)).toMatchObject({ status: "synced" })
  expect(uploads).toBe(2)
  expect(server.content(id, "note.md")).toBe(savedText)
  expect(server.projects.get(id)!.files.get("photo.png")?.asset?.sha256).toBe(asset.sha256)
  expect(await store.read("note.md")).toMatchObject({ content: `${savedText}\nStill writing.`, draft: true })
  expect((await store.readImage("photo.png")).size).toBe(bytes.size)
})

/** A project with a saved picture, where the server cannot take the first `times` uploads. */
async function busy(times: number) {
  const db = new MemoryProjectDatabase(), server = new FakeProjectServer(), remote = server.remote(OWNER)
  const partition = partitionKey("https://example.supabase.co", OWNER)
  const seen = { uploads: 0 }
  const library = new ProjectLibrary(db, { ...remote, uploadImage: async (...args) => {
    if (++seen.uploads <= times) throw new RemoteError("network", "The image service did not answer.", BUSY)
    return remote.uploadImage(...args)
  } }, partition)
  const id = await library.create("Busy server")
  await library.syncProject(id)
  const store = new ProjectFileStore(db, partition, id)
  const data = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="), character => character.charCodeAt(0))
  const bytes = new Blob([data], { type: "image/png" }), imageId = crypto.randomUUID()
  const asset = { id: imageId, ...imageObjectKeys(id, imageId), media_type: "image/png" as const, byte_length: bytes.size, width: 1, height: 1, sha256: await imageDigest(data), preview_type: "image/png" as const, preview_byte_length: bytes.size }
  const content = "![Photo](photo.png)\n"
  await store.stageImage("photo.png", bytes, asset, [{ path: "note.md", content, baseRevision: null }], bytes)
  await store.saveImages(["photo.png"], [{ path: "note.md", content, expectedRevision: null }])
  return { db, partition, server, library, id, seen, content }
}
test("a picture the server could not take for a moment goes in the same sync", async () => {
  const { server, library, id, seen, content } = await busy(1)
  expect(await library.syncProject(id)).toMatchObject({ status: "synced" })
  expect(seen.uploads).toBe(2)
  expect(server.content(id, "note.md")).toBe(content)
}, 20_000)
test("a server that cannot take a picture for longer does not stop the project: the next sync sends all of it", async () => {
  const { db, partition, server, library, id, content } = await busy(3)
  expect(await library.syncProject(id)).toMatchObject({ status: "incomplete", again: true, message: "photo.png is not uploaded yet, because the server did not answer. It is kept on this device and tried again by itself." })
  expect((await db.transaction(partition, "readonly", tx => tx.getProject(id)))?.syncError ?? null).toBeNull()
  await library.syncWaiting()
  expect(server.content(id, "note.md")).toBe(content)
}, 20_000)
test("only an answer that the server cannot do it now is worth trying again", async () => {
  const upload = async (status: number, body: unknown) => {
    const client = createClient("https://example.supabase.co", "sb_publishable_test", { accessToken: async () => "token", global: { fetch: (async () => Response.json(body, { status })) as unknown as typeof fetch } })
    return await new SupabaseProjectRemote(client).uploadImage("p", { id: "a", media_type: "image/png" } as never, new Blob()).then(() => null, (error: RemoteError) => [error.kind, error.detail])
  }
  for (const status of [502, 503, 504]) expect(await upload(status, { message: "Service Unavailable" })).toEqual(["network", BUSY])
  expect((await upload(400, { error: "The WebP image is incomplete." }))![0]).toBe("invalid")
  expect((await upload(500, { error: "The image thumbnail service is temporarily unavailable." }))![0]).toBe("invalid")
})
