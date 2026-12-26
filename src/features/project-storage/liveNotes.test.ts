import { expect, test } from "bun:test"
import type { LiveRoomRules } from "./fakeServer"
import { device, FakeProjectServer, put, shared } from "./testing"

/** A note other people are typing in: their newest text is in its room, not yet a version. */
class TypedLive implements LiveRoomRules {
  readonly open = true
  source: string | null = null
  constructor(
    private readonly server: FakeProjectServer,
    private readonly projectId: string,
    private readonly id: string,
  ) {
    server.live.set(id, this)
  }
  saveLive() {
    const project = this.server.projects.get(this.projectId)!
    const file = [...project.files.values()].find((entry) => entry.id === this.id)
    if (!file || this.source === null || this.source === file.content) return
    project.files.set(file.path, { ...file, content: this.source, version: ++project.revision })
    project.history.push({ fileId: this.id, version: project.revision, deleted: false })
    this.source = null
  }
  moved() {}
  end() {
    this.server.live.delete(this.id)
  }
  saved() {}
  linked() {}
}
async function start() {
  const server = new FakeProjectServer(),
    a = device(server),
    b = device(server)
  const id = await shared(server, a, b, { "note.md": "base\n", "other.md": "other\n", "folder/live.md": "live\n", "folder/plain.md": "plain\n" })
  const live = (path: string) => new TypedLive(server, id, server.projects.get(id)!.files.get(path)!.id)
  const read = (path: string) => b.files(id).read(path)
  const move = async (from: string, to: string, content?: string) => ({
    kind: "move" as const,
    from,
    to,
    expectedRevision: (await read(from)).revision,
    content,
  })
  return {
    server,
    b,
    id,
    live,
    read,
    move,
    sync: async () => (await b.sync.sync(id)).status,
    stopped: async () => (await b.project(id))?.syncError ?? null,
  }
}

test("a save made here while others type is put together with what they typed", async () => {
  const { server, b, id, live, read, sync } = await start()
  live("note.md").source = "base, typed live\n"
  await put(b.files(id), "note.md", "base\nmy offline edit\n")
  expect(await sync()).toBe("synced")
  expect(server.content(id, "note.md")).toBe("base, typed live\nmy offline edit\n")
  expect((await b.record(id, "note.md"))?.conflict).toBeNull()
  expect((await read("note.md")).content).toBe("base, typed live\nmy offline edit\n")
})

test("renames, folder moves and link rewrites of a live note go through whatever version this device had", async () => {
  const { server, b, id, live, read, move, sync } = await start()
  const note = live("note.md"),
    folder = live("folder/live.md")
  note.source = "base\ntyped live\n"
  note.saveLive()
  await b.files(id).save([await move("note.md", "renamed.md")])
  expect(await sync()).toBe("synced")
  expect(server.content(id, "renamed.md")).toBe("base\ntyped live\n")
  expect((await read("renamed.md")).content).toBe("base\ntyped live\n")
  folder.source = "live\ntyped\n"
  folder.saveLive()
  await b.files(id).save([await move("folder/live.md", "moved/live.md", "live, relinked\n"), await move("folder/plain.md", "moved/plain.md")])
  expect(await sync()).toBe("synced")
  expect(server.content(id, "moved/live.md")).toBe("live, relinked\ntyped\n")
  expect(server.content(id, "moved/plain.md")).toBe("plain\n")
})

test("the same passage changed on both sides still asks the person, and a note deleted here comes back with what others typed", async () => {
  const { server, b, id, live, read, stopped } = await start()
  live("note.md").source = "their words\n"
  await put(b.files(id), "note.md", "my words here\n")
  live("other.md").source = "other, typed\n"
  await b.files(id).save([{ kind: "delete", path: "other.md", expectedRevision: (await read("other.md")).revision }])
  await b.sync.sync(id)
  expect(server.content(id, "note.md")).toBe("their words\n")
  expect((await b.record(id, "note.md"))?.conflict?.current?.content).toBe("their words\n")
  expect(server.content(id, "other.md")).toBe("other, typed\n")
  expect((await read("other.md")).content).toBe("other, typed\n")
  expect((await b.record(id, "other.md"))?.conflict).toBeNull()
  expect(await stopped()).toBeNull()
})

test("someone who types without a pause makes this sync wait, not fail or loop", async () => {
  const { server, b, id, live, sync } = await start()
  const note = live("note.md"),
    saveLive = note.saveLive.bind(note)
  let typed = 0,
    typing = true
  note.saveLive = () => {
    if (typing) note.source = `base\n${"typed ".repeat(++typed)}\n`
    saveLive()
  }
  await put(b.files(id), "note.md", "base, edited here\n")
  expect(await sync()).toBe("incomplete")
  expect(typed).toBe(6)
  typing = false
  expect(await sync()).toBe("synced")
  expect(server.content(id, "note.md")).toStartWith("base, edited here\ntyped typed")
})
