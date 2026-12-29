import { expect, test } from "bun:test"
import type { SourceCommand, SourceMeta, SourceResult } from "../../shared/sourceContract"
import { readSourceReport } from "./sourceBridge"
import { boundedSelection, insertedCompletion, sourceReplacement } from "./sourceInput"
import { createSourceSession, type SourceRecovery } from "./sourceSession"

const origin = "https://workspace.example"
const key = "test capability"
const file: SourceMeta = { scope: crypto.randomUUID(), recoveryKey: "partition/project/local-file-id", path: "notes/a.md",
  revision: 1, editable: true, dirty: false }

test("inline source skips the old sheet only when no native draft needs recovery", () => {
  const h = setup()
  h.meta({ ...file, inline: true })
  h.session.openInline()
  expect(h.last().action).toBe("advanced")
  expect(h.session.snapshot().editor).toBeNull()
  h.result(h.last(), { ok: true, revision: 1, dirty: false })
  h.store.records.set(JSON.stringify([origin, file.recoveryKey]), { base: "old", submitted: null, text: "unsent" })
  h.session.openInline()
  expect(h.last().action).toBe("open")
  h.result(h.last(), { ok: true, revision: 1, dirty: false, text: "old" })
  expect(h.session.snapshot().editor?.text).toBe("unsent")
  h.session.dispose()
  const legacy = setup()
  legacy.meta(file)
  legacy.session.openInline()
  expect(legacy.last().action).toBe("open")
  legacy.session.dispose()
})
function journal() {
  const records = new Map<string, NonNullable<ReturnType<SourceRecovery["read"]>>>()
  return { records, read: k => records.get(k) ?? null, write(k, v) { records.set(k, structuredClone(v)) },
    remove(k) { records.delete(k) } } satisfies SourceRecovery & { records: typeof records }
}
function setup(store = journal()) {
  const commands: SourceCommand[] = []
  const session = createSourceSession(origin, key, js => {
    commands.push(JSON.parse(js.match(/^\s*const command = (.*);$/m)![1]))
  }, () => crypto.randomUUID(), store)
  const meta = (state: SourceMeta | null) => session.receive(origin, JSON.stringify({ type: "source-state", capability: key, state }))
  const result = (command: SourceCommand, response: SourceResult) => session.receive(origin, JSON.stringify({
    type: "source-result", id: command.id, scope: command.scope, capability: key, result: response,
  }))
  const last = () => commands.at(-1)!
  const open = (text: string, source = file) => {
    meta(source); session.open()
    result(last(), { ok: true, text, revision: source.revision, dirty: source.dirty })
  }
  const edit = (text: string) => {
    const editor = session.snapshot().editor!
    session.edit(editor.scope, editor.generation, text)
  }
  return { session, commands, store, meta, result, last, open, edit }
}

test("typing queues a bounded patch, journals unacknowledged input and closes only after its durable acknowledgement", () => {
  const h = setup()
  h.open("A 🌊 day")
  h.edit("A 🌱 day")
  const first = h.last()
  expect(first).toMatchObject({ action: "patch", revision: 1, from: 2, to: 4, insert: "🌱" })
  h.edit("A 🌱 day!")
  expect(h.commands).toHaveLength(2)
  expect([...h.store.records.values()][0]).toEqual({ base: "A 🌊 day", submitted: "A 🌱 day", text: "A 🌱 day!" })
  h.session.act("close")
  h.meta({ ...file, revision: 2, dirty: true })
  h.result(first, { ok: true, revision: 2, dirty: true })
  const second = h.last()
  expect(second).toMatchObject({ action: "patch", revision: 2, from: 8, to: 8, insert: "!" })
  h.result(second, { ok: true, revision: 3, dirty: true })
  expect(h.store.records.size).toBe(0)
  expect(h.last()).toMatchObject({ action: "close", revision: 3 })
  expect(h.session.snapshot().editor?.text).toBe("A 🌱 day!")
  h.result(h.last(), { ok: true, revision: 3, dirty: true })
  expect(h.session.snapshot().editor).toBeNull()
  h.session.dispose()
})

test("uncertain apply reuses its immutable id and never replays a full document over an outside replacement", () => {
  const h = setup()
  h.open("First")
  h.edit("First one")
  const first = h.last()
  h.result(first, { ok: false, code: "failed", error: "Draft write failed" })
  h.edit("First one two")
  h.session.retry()
  expect(h.last()).toEqual(first)
  h.result(first, { ok: false, code: "stale", error: "Source changed" })
  expect(h.last().action).toBe("open")
  h.result(h.last(), { ok: true, revision: 8, dirty: false, text: "Outside" })
  expect(h.session.snapshot().editor).toMatchObject({ text: "First one two", remoteText: "Outside" })
  const count = h.commands.length
  h.session.flush()
  expect(h.commands).toHaveLength(count)
  h.session.disconnect()
  const next = setup(h.store)
  next.open("Outside", { ...file, scope: crypto.randomUUID(), revision: 8 })
  expect(next.session.snapshot().editor?.remoteText).toBe("Outside")
  next.session.resolve(false)
  expect(next.session.snapshot().editor?.text).toBe("Outside")
  expect(h.store.records.size).toBe(0)
  h.session.dispose(); next.session.dispose()
})

test("the same authorized file recovers the tail after process death, other accounts and recreated paths never see it", () => {
  const h = setup()
  h.open("Base")
  h.edit("Base.1")
  const first = h.last()
  h.edit("Base.12")
  h.session.disconnect()
  h.result(first, { ok: true, revision: 9, dirty: true })
  expect(h.session.snapshot().editor).toBeNull()
  const other = setup(h.store)
  other.open("Base.1", { ...file, scope: crypto.randomUUID(), recoveryKey: "other account/same path" })
  expect(other.session.snapshot().editor?.text).toBe("Base.1")
  expect(h.store.records.size).toBe(1)
  const recovered = setup(h.store)
  recovered.open("Base.1", { ...file, scope: crypto.randomUUID(), path: "renamed.md", revision: 12 })
  expect(recovered.last()).toMatchObject({ action: "patch", revision: 12, from: 6, to: 6, insert: "2" })
  recovered.result(recovered.last(), { ok: true, revision: 13, dirty: true })
  expect(h.store.records.size).toBe(0)
  h.session.dispose(); other.session.dispose(); recovered.session.dispose()
})

test("outside edits refresh a clean input, stale native events and late completions cannot replace it", () => {
  const h = setup()
  h.open("A")
  const old = h.session.snapshot().editor!
  h.meta({ ...file, revision: 2 })
  expect(h.last().action).toBe("open")
  h.result(h.last(), { ok: true, text: "New", revision: 2, dirty: false })
  h.session.edit(old.scope, old.generation, "A!")
  expect(h.session.snapshot().editor?.text).toBe("New")
  h.session.act("complete")
  const completion = h.last()
  h.session.select(old.scope, h.session.snapshot().editor!.generation, { start: 0, end: 1 })
  h.result(completion, { ok: true, revision: 2, dirty: false, completions: [] })
  expect(h.session.snapshot().completions).toBeNull()
  h.meta(null)
  expect(h.session.snapshot().available).toBeNull()
  h.session.dispose()
})

test("one replacement preserves UTF-16 pairs and catalog snippet defaults become editable source", () => {
  expect(boundedSelection("🌊🌙", { start: 1, end: 1 })).toEqual({ start: 2, end: 2 })
  expect(boundedSelection("🌊🌙", { start: 1, end: 3 })).toEqual({ start: 0, end: 4 })
  const pairs = ["", "🌊", "a", "x🌱", "y🌱", "🖐🏾", "n\na\nc", "\r\n", "b🌊a", "😀a𐌰"]
  for (const from of pairs) for (const to of pairs) {
    const patch = sourceReplacement(from, to)
    expect(from.slice(0,patch.from) + patch.insert + from.slice(patch.to)).toBe(to)
    expect(/^[\uDC00-\uDFFF]/u.test(patch.insert) || /[\uD800-\uDBFF]$/u.test(patch.insert)).toBe(false)
  }
  expect(insertedCompletion({ label: "", detail: "", from: 4, to: 4, snippet: true,
    insertText: '<Callout tone="${1|info,warn|}">${2:Words}</Callout>$0' })).toEqual({
    text: '<Callout tone="info">Words</Callout>', selection: { start: 19, end: 23 },
  })
})

test("source results require the configured origin, valid report and capability", () => {
  const raw = JSON.stringify({ type: "source-state", capability: key, state: file })
  expect(readSourceReport(origin, key, "https://other.example", raw)).toBeNull()
  expect(readSourceReport(origin, "other", origin, raw)).toBeNull()
  expect(readSourceReport(origin, key, origin, raw)?.type).toBe("source-state")
})
