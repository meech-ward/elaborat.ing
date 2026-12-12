import { expect, test } from "bun:test"
import type { CommentCommand, CommentResult, CommentSheetState } from "../../shared/commentContract"
import { createCommentSession } from "./commentSession"

const origin = "https://workbench.example"
const capability = "test-shell"
const scope = crypto.randomUUID()
const note: CommentSheetState = { scope, mode: "thread", fileName: "Notes.md", quote: "🌱 selected text",
  canWrite: true, writeBlocked: null, canReveal: true, attached: true, messages: [] }

function setup() {
  const scripts: string[] = []
  const session = createCommentSession(origin, capability, js => scripts.push(js), () => crypto.randomUUID())
  const state = (sheet: CommentSheetState | null) => session.receive(origin, JSON.stringify({ type: "comment-state", capability, state: sheet }))
  const reply = (command: CommentCommand, result: CommentResult) => session.receive(origin, JSON.stringify({
    type: "comment-result", capability, id: command.id, scope: command.scope, result,
  }))
  const last = () => JSON.parse(scripts.at(-1)!.match(/^\s*const command = (.*);$/m)![1]) as CommentCommand
  return { session, scripts, state, reply, last }
}

test("an uncertain reply retries the identical submission and clears only after an acknowledgement", () => {
  const { session, state, scripts, reply, last } = setup()
  state(note)
  session.send(scope, "Good point 🌱")
  const sent = last()
  session.send(scope, "second tap")
  expect(scripts).toHaveLength(1)
  reply(sent, { ok: false, error: "Lost connection" })
  expect(session.snapshot()).toMatchObject({ retryOnly: true, sending: false, sentCount: 0 })
  state({ ...note, quote: "updated quote" })
  session.send(scope, "changed text")
  expect(scripts).toHaveLength(1)
  session.send(scope, "Good point 🌱")
  expect(last()).toEqual(sent)
  reply(sent, { ok: true })
  reply(sent, { ok: true })
  expect(session.snapshot()).toMatchObject({ retryOnly: false, sending: false, sentCount: 1 })
  session.reset()
})

test("permission changes, an old sheet and late acknowledgements cannot submit or clear the next draft", () => {
  const { session, state, scripts, reply, last } = setup()
  state({ ...note, canWrite: false })
  session.send(scope, "not allowed")
  expect(scripts).toHaveLength(0)
  state(note)
  session.send(scope, "before changing accounts")
  const sent = last()
  const next = { ...note, scope: crypto.randomUUID() }
  state(next)
  reply(sent, { ok: true })
  session.leave(scope, "close")
  session.send(scope, "from the old session")
  expect(session.snapshot()).toMatchObject({ sheet: next, sending: false, sentCount: 0 })
  expect(scripts).toHaveLength(1)
  session.reset()
})

test("only reports from the expected workbench and installed capability reach the sheet", () => {
  const { session } = setup()
  const raw = { type: "comment-state", capability, state: note }
  expect(session.receive("https://elsewhere.example", JSON.stringify(raw))).toBe(false)
  expect(session.receive(origin, JSON.stringify({ ...raw, capability: "expired" }))).toBe(false)
  expect(session.receive(origin, JSON.stringify({ ...raw, state: { ...note, messages: "invalid" } }))).toBe(false)
  expect(session.snapshot().sheet).toBeNull()
})


test("dismiss and reopen restore the discussion draft and caret, isolated from other accounts", () => {
  const { session, state, reply, last } = setup()
  const sheet = { ...note, draftKey: "account/project/file/thread" }
  state(sheet)
  const input = { text: "Keep this reply", selection: { start: 5, end: 9 } }
  session.edit(scope, input)
  session.leave(scope, "close")
  expect(last()).toMatchObject({ action: "close", draft: input.text })
  reply(last(), { ok: true })
  state({ ...sheet, scope: crypto.randomUUID() })
  expect(session.snapshot().input).toEqual(input)
  state({ ...sheet, scope: crypto.randomUUID(), draftKey: "another-account/project/file/thread" })
  expect(session.snapshot().input.text).toBe("")
  session.reset()
})

test("an unconfirmed reply survives dismissal and uses its original ID in a reopened scope", () => {
  const { session, state, reply, last } = setup()
  const sheet = { ...note, draftKey: "account/project/file/thread" }
  state(sheet)
  session.send(scope, "Posted once")
  const sent = last()
  reply(sent, { ok: false, error: "No acknowledgement" })
  session.leave(scope, "close")
  reply(last(), { ok: true })
  const nextScope = crypto.randomUUID()
  state({ ...sheet, scope: nextScope })
  expect(session.snapshot()).toMatchObject({ retryOnly: true, input: { text: "Posted once" } })
  session.send(nextScope, "Posted once")
  expect(last()).toMatchObject({ id: sent.id, scope: nextScope, body: "Posted once" })
  reply(last(), { ok: true })
  expect(session.snapshot()).toMatchObject({ retryOnly: false, input: { text: "" } })
  session.reset()
})
