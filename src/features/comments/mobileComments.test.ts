import { expect, test } from "bun:test"
import { COMMENT_MAX_LENGTH, COMMENT_SHEET_LIMIT, type CommentCommand, type CommentResult, type CommentSheetState } from "../../../shared/commentContract"
import { CommentsController } from "./controller"
import { CommentSubmissions } from "./commentSubmissions"
import { installMobileComments } from "./mobileComments"
import { textAnchor } from "./placement"
import type { NewThread, RemoteComment, RemoteThread } from "./remote"

const file = { fileId: crypto.randomUUID(), path: "Design/Plan.md", fileVersion: 4 }
const text = "😀 The next paragraph"
const request = () => ({ file, anchor: textAnchor(text, 3, 11), text: text.slice(3, 11) })
function message(id: string, body: string): RemoteComment {
  return { id, author: null, via_agent: false, body, created_at: "2026-11-23", edited_at: null, deleted_at: null }
}
function discussion(input: Omit<NewThread, "projectId">): RemoteThread {
  return { id: input.threadId, path: file.path, file_id: input.fileId, file_version: input.fileVersion,
    anchor: input.anchor, file_deleted: false, created_at: "2026-11-23", resolved_at: null, resolved_by: null,
    comments: [message(crypto.randomUUID(), input.body)] }
}
function setup() {
  const host = new EventTarget()
  const controller = new CommentsController()
  controller.show({ path: file.path, file })
  const threads: RemoteThread[] = []
  const calls: Omit<NewThread, "projectId">[] = []
  const writes = {
    projectId: crypto.randomUUID(),
    threads: () => threads,
    add: async (input: Omit<NewThread, "projectId">) => {
      calls.push(input)
      const thread = threads.find(x => x.id === input.threadId) ?? discussion(input)
      if (!threads.includes(thread)) threads.push(thread)
      return thread
    },
    reply: async (threadId: string, id: string, body: string) => {
      const thread = threads.find(x => x.id === threadId)!
      const row = thread.comments.find(x => x.id === id) ?? message(id, body)
      if (!thread.comments.includes(row)) thread.comments.push(row)
      return row
    },
  }
  const account = { userId: crypto.randomUUID(), owner: false, viewer: false, editor: false,
    online: true, canWrite: true, writeBlocked: null as string | null, controller, store: writes }
  const state = { sheet: null as CommentSheetState | null, route: `/projects/${writes.projectId}/${file.path}` }
  host.addEventListener("elaborating:comment-state:v1", event => { state.sheet = (event as CustomEvent).detail })
  const ids = new CommentSubmissions()
  const adapter = installMobileComments(host, () => account, () => state.route, ids, () => {})
  const support = () => {
    host.addEventListener("elaborating:comment-supported:v1", event => (event as CustomEvent).detail.accept())
    host.dispatchEvent(new Event("elaborating:comment-probe:v1"))
  }
  const send = (command: CommentCommand) => new Promise<CommentResult>(reply => {
    host.dispatchEvent(new CustomEvent("elaborating:comment-command:v1", { detail: { command, reply } }))
  })
  return { support, account, controller, writes, threads, state, send, calls, ids, ...adapter }
}

test("old shells retain the web composer, a late native probe uses the live selection, and the full panel stays open on request", async () => {
  const env = setup()
  env.controller.requestComment(request())
  env.refresh()
  expect(env.state.sheet).toBeNull()
  env.support()
  expect(env.state.sheet).toMatchObject({ mode: "compose", fileName: file.path, quote: "The next", canWrite: true })
  const scope = env.state.sheet!.scope
  expect(await env.send({ scope, action: "web", id: crypto.randomUUID() })).toEqual({ ok: true })
  env.refresh()
  expect(env.state.sheet).toBeNull()
  expect(env.controller.getState().request?.anchor).toEqual(request().anchor)
  env.controller.setPanelOpen(false)
  env.refresh()
  env.controller.requestComment(request())
  env.refresh()
  expect(env.state.sheet?.scope).not.toBe(scope)
  env.dispose()
  expect(env.state.sheet).toBeNull()
})

test("uses the saved source range and reuses the thread id after a lost acknowledgement, including concurrent retries", async () => {
  const env = setup()
  const selected = request()
  env.controller.requestComment(selected)
  env.support()
  const command = { scope: env.state.sheet!.scope, action: "send", id: crypto.randomUUID(), body: "Read together" } as const
  const draftId = env.ids.begin(selected, command.body).id
  const add = env.writes.add
  let lost = true
  env.writes.add = async input => {
    const thread = await add(input)
    if (lost) { lost = false; throw new Error("Connection lost") }
    return thread
  }
  expect(await env.send(command)).toEqual({ ok: false, error: "Connection lost" })
  Object.assign(env.account, { online: false, writeBlocked: "Offline" })
  expect(await env.send(command)).toEqual({ ok: false, error: "Offline" })
  Object.assign(env.account, { online: true, writeBlocked: null })
  expect((await env.send({ ...command, body: "different" })).ok).toBe(false)
  expect(await Promise.all([env.send(command), env.send(command)])).toEqual([{ ok: true }, { ok: true }])
  expect(env.calls).toEqual([0, 1].map(() => ({ threadId: draftId, fileId: file.fileId, fileVersion: 4, anchor: selected.anchor, body: command.body })))
  expect(env.threads).toHaveLength(1)
  expect(env.state.sheet).toMatchObject({ mode: "thread", messages: [{ body: command.body }] })
  const scope = env.state.sheet!.scope
  const reply = { scope, id: crypto.randomUUID(), action: "send", body: "Seen on phone" } as const
  expect(await env.send(reply)).toEqual({ ok: true })
  expect(await env.send(reply)).toEqual({ ok: true })
  expect(env.state.sheet?.messages.map(x => x.body)).toEqual(["Read together", "Seen on phone"])
  env.controller.place(file.fileId, new Map([[draftId, { attached: true, text: "New place", range: { start: 0, end: 9 } }]]))
  env.refresh()
  expect(env.state.sheet).toMatchObject({ quote: "New place", canReveal: true })
  let revealed = ""
  env.controller.onReveal(id => { revealed = id })
  expect(await env.send({ scope, id: crypto.randomUUID(), action: "reveal" })).toEqual({ ok: true })
  expect(revealed).toBe(draftId)
  expect(env.state.sheet).toBeNull()
})

test("old sheet actions cannot write across a changed selection, account or route and a late acknowledgement leaves the new request intact", async () => {
  const env = setup()
  env.controller.requestComment(request())
  env.support()
  const command = { scope: env.state.sheet!.scope, action: "send", id: crypto.randomUUID(), body: "Hello" } as const
  const add = env.writes.add
  let resume!: () => void
  env.writes.add = async input => { await new Promise<void>(done => { resume = done }); return add(input) }
  const pending = env.send(command)
  const replacement = request()
  env.controller.requestComment(replacement)
  expect((await env.send(command)).ok).toBe(false)
  env.refresh()
  resume()
  await pending
  expect(env.controller.getState().request).toBe(replacement)
  const scope = env.state.sheet!.scope
  env.account.userId = crypto.randomUUID()
  env.refresh()
  expect((await env.send({ ...command, scope })).ok).toBe(false)
  const newScope = env.state.sheet!.scope
  env.state.route += "/other"
  expect((await env.send({ ...command, scope: newScope })).ok).toBe(false)
})

test("reattaching requires current permission and cancellation preserves the quote", async () => {
  const env = setup()
  const thread = discussion({ threadId: crypto.randomUUID(), fileId: file.fileId, fileVersion: 4, anchor: request().anchor, body: "First" })
  const original = structuredClone(thread.anchor)
  env.threads.push(thread)
  env.account.editor = true
  env.controller.place(file.fileId, new Map([[thread.id, { attached: false }]]))
  env.controller.openThread(thread.id)
  env.support()
  expect(env.state.sheet?.canAttach).toBe(true)
  const command = { scope: env.state.sheet!.scope, action: "attach", id: crypto.randomUUID() } as const
  env.account.canWrite = false
  expect((await env.send(command)).ok).toBe(false)
  env.account.canWrite = true
  expect((await env.send(command)).ok).toBe(true)
  expect(env.controller.getState().attaching).toBe(thread.id)
  env.controller.stopAttach()
  expect(thread.anchor).toEqual(original)
})

test("offline and read-only sessions block writes, and unsupported or private threads stay in the full panel", async () => {
  const env = setup()
  const thread = discussion({ threadId: crypto.randomUUID(), fileId: file.fileId, fileVersion: 4, anchor: request().anchor, body: "First" })
  env.threads.push(thread)
  env.controller.openThread(thread.id)
  env.support()
  const command = { scope: env.state.sheet!.scope, action: "send", id: crypto.randomUUID(), body: "Blocked" } as const
  Object.assign(env.account, { online: false, canWrite: false, writeBlocked: "Comments need a connection." })
  expect(await env.send(command)).toEqual({ ok: false, notSubmitted: true, error: "Comments need a connection." })
  env.refresh()
  expect(env.state.sheet).toMatchObject({ canWrite: false, writeBlocked: "Comments need a connection." })
  Object.assign(env.account, { online: true, viewer: true, writeBlocked: null })
  expect((await env.send(command)).ok).toBe(false)
  expect(thread.comments).toHaveLength(1)
  env.controller.place(file.fileId, new Map([[thread.id, { attached: false }]]))
  env.refresh()
  expect(env.state.sheet).toMatchObject({ attached: false, canReveal: false })
  Object.assign(thread, { source: "link" })
  env.refresh()
  expect(env.state.sheet).toBeNull()
  Object.assign(thread, { source: "project", private_answers: [message(crypto.randomUUID(), "Private")] })
  env.refresh()
  expect(env.state.sheet).toBeNull()
  Object.assign(thread, { private_answers: [] })
  thread.comments[0]!.body = "x".repeat(COMMENT_SHEET_LIMIT)
  env.refresh()
  expect(env.state.sheet).toBeNull()
})

for (const mode of ["compose", "reply"] as const) {
  test(`keeping an uncertain native ${mode} while opening web reuses its mutation ID`, async () => {
    const env = setup()
    const selected = request()
    const existing = discussion({ threadId: crypto.randomUUID(), fileId: file.fileId, fileVersion: 4, anchor: selected.anchor, body: "Original" })
    if (mode === "reply") {
      env.threads.push(existing)
      env.controller.openThread(existing.id)
    } else env.controller.requestComment(selected)
    const target = mode === "reply" ? existing.id : selected
    env.support()
    const scope = env.state.sheet!.scope
    const old = env.ids.begin(target, "First")
    const add = env.writes.add
    const reply = env.writes.reply
    let acknowledge!: () => void
    const lost = new Promise<void>(done => { acknowledge = done })
    env.writes.add = async input => { const thread = await add(input); await lost; return thread }
    env.writes.reply = async (id, commentId, body) => { const row = await reply(id, commentId, body); await lost; return row }
    const pending = env.send({ id: crypto.randomUUID(), scope, action: "send", body: "First" })
    // The server committed; the phone timed out and the person continued in the full panel.
    expect(await env.send({ id: crypto.randomUUID(), scope, action: "web" })).toEqual({ ok: true })
    const next = env.ids.begin(target, "First")
    expect(next.id).toBe(old.id)
    const replacement = env.ids.begin(target, "Different message")
    expect(replacement.id).not.toBe(next.id)
    acknowledge()
    await pending
    expect(env.ids.begin(target, "Different message")).toBe(replacement)
    if (mode === "reply") {
      await reply(existing.id, replacement.id, replacement.body)
      expect(existing.comments.map(row => row.body)).toEqual(["Original", "First", "Different message"])
    } else {
      expect(env.controller.getState().request).toBe(selected)
      await add({ threadId: replacement.id, fileId: file.fileId, fileVersion: 4, anchor: selected.anchor, body: replacement.body })
      expect(env.threads.map(row => row.comments[0]?.body)).toEqual(["First", "Different message"])
    }
  })
}

test("changing a comment or its agent request gives it a distinct operation while identical retries keep their IDs", () => {
  const ids = new CommentSubmissions()
  const draft = request()
  const original = ids.begin(draft, "First")
  expect(ids.begin(draft, "First")).toBe(original)
  const changed = ids.begin(draft, "Second")
  const ask = ids.begin(draft, "Second", true)
  expect(new Set([original.id, changed.id, ask.id]).size).toBe(3)
  expect(ids.release(draft, changed)).toBe(false)
  expect(ids.begin(draft, "Second", true)).toBe(ask)
  expect(ids.release(draft, ask)).toBe(true)
  expect(ids.begin(draft, "Second", true).id).not.toBe(ask.id)
})

test("a live discussion growing over budget preserves the native composer scope, latest messages and full panel handoff", async () => {
  const env = setup()
  const thread = discussion({ threadId: crypto.randomUUID(), fileId: file.fileId, fileVersion: file.fileVersion, anchor: request().anchor, body: "First" })
  env.threads.push(thread)
  env.controller.openThread(thread.id)
  env.support()
  const scope = env.state.sheet!.scope
  for (let n = 0; n < 4; n++) thread.comments.push(message(crypto.randomUUID(), '"'.repeat(70_000)))
  const lastId = thread.comments.at(-1)!.id
  env.refresh()
  expect(env.state.sheet).toMatchObject({ scope, moreMessages: true, canWrite: true })
  expect(env.state.sheet?.messages.map(row => row.id)).toEqual([lastId])
  expect(JSON.stringify(env.state.sheet).length).toBeLessThanOrEqual(COMMENT_SHEET_LIMIT)
  expect(await env.send({ id: crypto.randomUUID(), scope, action: "send", body: "My reply stayed open" })).toEqual({ ok: true })
  expect(env.state.sheet?.messages.at(-1)?.body).toBe("My reply stayed open")
  expect(await env.send({ id: crypto.randomUUID(), scope, action: "web" })).toEqual({ ok: true })
  expect(env.state.sheet).toBeNull()
  expect(env.controller.getState()).toMatchObject({ panelOpen: true, activeThreadId: thread.id })
})


test("closing a native draft retains its text, anchor and stable key for reopening", async () => {
  const env = setup(), selected = request()
  env.controller.requestComment(selected)
  env.support()
  const initial = env.state.sheet!
  expect(await env.send({ scope: initial.scope, id: crypto.randomUUID(), action: "close", draft: "Unfinished comment" })).toEqual({ ok: true })
  expect(env.controller.getState().request).toBe(selected)
  env.controller.setPanelOpen(true)
  env.refresh()
  expect(env.state.sheet).toMatchObject({ draftKey: initial.draftKey, draft: "Unfinished comment", quote: initial.quote })
  expect(env.state.sheet?.scope).not.toBe(initial.scope)
  env.dispose()
})

test("a native composer can close without transferring an oversized draft or clearing the last shared text", async () => {
  const env = setup(), selected = request()
  const draft = "🌍" + "a".repeat(COMMENT_MAX_LENGTH * 2 - 1)
  env.controller.requestComment(selected)
  env.support()
  expect(await env.send({ scope: env.state.sheet!.scope, id: crypto.randomUUID(), action: "close", draft })).toEqual({ ok: true })
  env.controller.setPanelOpen(true)
  env.refresh()
  const { scope, draftKey } = env.state.sheet!
  expect((await env.send({ scope, id: crypto.randomUUID(), action: "close", draft: draft + "!" })).ok).toBe(false)
  expect(env.controller.getState().panelOpen).toBe(true)
  expect(await env.send({ scope, id: crypto.randomUUID(), action: "close" })).toEqual({ ok: true })
  expect(env.state.sheet).toBeNull()
  env.controller.setPanelOpen(true)
  env.refresh()
  expect(env.state.sheet?.draftKey).toBe(draftKey)
  expect(env.state.sheet?.draft === draft).toBe(true)
  env.dispose()
})
