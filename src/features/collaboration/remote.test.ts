import { expect, test } from "bun:test"
import { createClient } from "@supabase/supabase-js"
import { FakeLiveServer } from "../../../tests/browser/fake-live-notes"
import { FakeProjectServer } from "../project-storage/fakeServer"
import { LiveJournal } from "./journal"
import { SupabaseLiveRemote } from "./remote"
import { LiveRemoteError, LiveSession } from "./session"
import { testDatabase } from "./testing"

/** The app's own client over the browser tests' server: what is sent and what comes back have the shapes both sides expect. */
async function world() {
  const server = new FakeProjectServer(),
    live = new FakeLiveServer(server),
    projectId = crypto.randomUUID(),
    ada = crypto.randomUUID(),
    net = { online: true, status: 0, body: "<html>" }
  server.names.set(ada, "Ada")
  const files = server.remote(ada)
  await files.createProject(projectId, "Notes")
  await files.saveFiles(projectId, crypto.randomUUID(), [{ op: "put", path: "note.md", content: "# Plan\n\nOne.\n" }])
  live.enabled = true
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!net.online) throw new TypeError("Failed to fetch")
    if (net.status) return new Response(net.body, { status: net.status })
    const { pathname } = new URL(input instanceof Request ? input.url : input),
      body = JSON.parse(String(init?.body)) as Record<string, unknown>,
      name = pathname.split("/").at(-1)!
    const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
    try {
      if (pathname.startsWith("/functions/")) return answer(await live.request(ada, body))
      return FakeLiveServer.handles(name) ? answer(await live.rpc(ada, name, body)) : answer({ code: "PGRST202", message: "No such function" }, 404)
    } catch (error) {
      if (pathname.startsWith("/functions/")) {
        const failure = live.failure(error)
        return answer(failure.body, failure.status)
      }
      return answer({ code: (error as { code: string }).code, message: (error as Error).message, details: null, hint: null }, 400)
    }
  }
  const client = createClient("http://127.0.0.1:54321", "key", {
    global: { fetch: fetch as typeof globalThis.fetch },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const note = live.note(projectId, "note.md"),
    remote = new SupabaseLiveRemote(client, projectId, note.fileId)
  return { server, live, note, remote, projectId, ada, net, files }
}
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof LiveRemoteError ? error.code : error),
  )
test("a note is read, started, changed by a person and an agent, saved and seen through the app's own client", async () => {
  const { note, remote, server, projectId } = await world()
  const session = await LiveSession.open(remote, new LiveJournal(testDatabase(), "a"), { version: note.version, content: note.content! })
  await session.pull()
  expect(note.room).toBeNull()
  session.change([{ from: 8, to: 8, insert: "Zero.\n\n" }])
  await session.send()
  await note.agent("One.", "One, improved.")
  await session.pull()
  expect(session.text()).toBe("# Plan\n\nZero.\n\nOne, improved.\n")
  expect(await remote.save()).toBe(note.version)
  expect(server.content(projectId, "note.md")).toBe(session.text())
  const read = await remote.read()
  expect(read.room!.operations.map(({ via_agent, agent_name }) => [via_agent, agent_name])).toEqual([
    [false, null],
    [true, "Claude"],
  ])
  const peer = crypto.randomUUID()
  expect(await remote.presence(peer, "editing")).toMatchObject([{ peer_id: peer, name: "Ada", editing: true, via_agent: false }])
  expect(await remote.presence(peer)).toHaveLength(1)
  expect(await remote.presence(peer, "left")).toEqual([])
})
test("every refusal and failure has its own code", async () => {
  const { live, remote, server, projectId, net, files } = await world()
  await remote.open()
  const { session_id } = (await remote.read()).room!,
    push = (update: string, session = session_id) => codeOf(remote.push(session, crypto.randomUUID(), update))
  expect(await push(btoa("not an edit"))).toBe("invalid")
  expect(await push("AAA=", crypto.randomUUID())).toBe("changed")
  live.enabled = false
  expect(await push("AAA=")).toBe("off")
  expect((await remote.read()).enabled).toBe(false)
  live.enabled = true
  await files.archiveProject(projectId)
  expect(await push("AAA=")).toBe("archived")
  await files.unarchiveProject(projectId)
  net.online = false
  expect([await codeOf(remote.read()), await codeOf(remote.open()), await codeOf(remote.save())]).toEqual(["network", "network", "network"])
  net.online = true
  // A gateway's own page, and a session about to be renewed.
  net.status = 502
  expect([await codeOf(remote.read()), await codeOf(remote.open())]).toEqual(["failed", "failed"])
  net.status = 401
  expect([await codeOf(remote.read()), await codeOf(remote.open())]).toEqual(["network", "network"])
  // With a token that ran out the database answers as it does to a stranger. That is not a lost membership.
  net.body = JSON.stringify({ code: "42501", message: "permission denied for function read_live_note" })
  expect([await codeOf(remote.read()), await codeOf(remote.save()), await codeOf(remote.saved())]).toEqual(["network", "network", "network"])
  net.status = 0
  server.projects.get(projectId)!.files.delete("note.md")
  expect([await codeOf(remote.read()), await codeOf(remote.open()), await codeOf(remote.save())]).toEqual(["access", "access", "access"])
})

test("the versions in between come with everyone who wrote them, by the name the project shows for them", async () => {
  const [ada, bob, gone] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()],
    asked: URL[] = []
  const row = (version: number, author_id: string | null, more = {}) => ({ version, created_at: "2026-01-02T03:04:05Z", author_id, origin: "app", origin_version: null, coauthors: [], ...more })
  const answers: Record<string, unknown> = {
    file_versions: [row(5, ada, { origin: "restore", origin_version: 1 }), row(4, gone), row(3, ada, { coauthors: [{ user_id: bob }] }), row(2, bob)],
    list_agent_versions: [2],
    list_members: [
      { user_id: ada, email: "ada@example.com", name: "Ada" },
      // Someone who set no name has their address there, as in the list of members.
      { user_id: bob, email: "bob@example.com", name: "bob@example.com" },
    ],
  }
  const fetch = async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input)
    asked.push(url)
    return new Response(JSON.stringify(url.searchParams.get("select") === "version,content" ? [{ version: 3, content: "Three" }] : answers[url.pathname.split("/").at(-1)!]), { headers: { "content-type": "application/json" } })
  }
  const client = createClient("http://127.0.0.1:54321", "key", { global: { fetch: fetch as typeof globalThis.fetch }, auth: { persistSession: false, autoRefreshToken: false } }),
    remote = new SupabaseLiveRemote(client, "project", "file"),
    { versions, more } = await remote.between(1, 5)
  expect(more).toBe(false)
  expect(versions.map(({ version, who, label }) => [version, who.map((by) => `${by.actor_name}${by.via_agent ? ", an agent" : ""}`), label])).toEqual([
    [2, ["bob@example.com, an agent"], ""],
    [3, ["Ada", "bob@example.com"], ""],
    [4, ["Former member"], ""],
    [5, ["Ada"], "Restored version 1"],
  ])
  const { searchParams } = asked[0]
  expect([searchParams.getAll("version"), searchParams.get("file_id"), searchParams.get("project_id")]).toEqual([["gt.1", "lte.5"], "eq.file", "eq.project"])
  expect(await remote.texts([3, 4])).toEqual(new Map([[3, "Three"]]))
  expect(asked.at(-1)!.searchParams.get("version")).toBe("in.(3,4)")
})

test("only the project directory can fill in the names of unnamed peers", async () => {
  const first = crypto.randomUUID(), other = crypto.randomUUID()
  const peers = [first, other].map(actor_id => ({
    actor_id, name: "Member", peer_id: crypto.randomUUID(), via_agent: false, agent_name: null,
    editing: false, editing_until: "", expires_at: "",
  }))
  const client = createClient("http://127.0.0.1:54321", "key", {
    global: { fetch: (async (input: RequestInfo | URL) => Response.json(String(input).endsWith("/list_members")
      ? [{ user_id: first, name: "invited@example.test", email: "invited@example.test" }]
      : peers)) as typeof globalThis.fetch },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const remote = new SupabaseLiveRemote(client, "project", "file")
  expect((await remote.presence("here")).map(({ name }) => name)).toEqual(["invited@example.test", "Member"])
})
