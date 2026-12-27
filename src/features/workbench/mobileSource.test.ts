import { expect, test } from "bun:test"
import { SOURCE_TEXT_LIMIT, type SourceCommand, type SourceMeta, type SourceResult } from "../../../shared/sourceContract"
import { createSourceSession } from "../../../mobile/src/sourceSession"
import { createSourceBuffer } from "../source/sourceBuffer"
import { installMobileSource, type MobileSourceDocument } from "./mobileSource"

const projectId = crypto.randomUUID()
function fixture() {
  const host = new EventTarget()
  let revision = 3
  let text = "a🌊b"
  const path = "notes/tide.md"
  const buffer = createSourceBuffer(text, value => { text = value; revision++ })
  const writes: string[] = []
  const ctx = { recoveryKey: "one", identity: 1, editable: true, href: `/projects/${projectId}/${path}`,
    fail: false, advanced: false, wait: null as Promise<void> | null, meta: null as SourceMeta | null }
  const read = (): MobileSourceDocument => ({
    projectId, path, recoveryKey: ctx.recoveryKey, identity: ctx.identity, editable: ctx.editable, revision, text, dirty: text !== "a🌊b",
    place: () => ({ selection: { anchor: 3, head: 1 } }),
    apply(edit) {
      buffer.applyPatches([{ from: edit.from, to: edit.to, insert: edit.insert, expected: text.slice(edit.from, edit.to) }],
        { before: { anchor: edit.before.start, head: edit.before.end }, after: { anchor: edit.after.start, head: edit.after.end } })
      return true
    },
    history(direction) {
      const result = buffer.history(direction, false)
      return { start: result.selection.anchor, end: result.selection.head }
    },
    async persist() {
      if (ctx.wait) await ctx.wait
      if (ctx.fail) throw new Error("Disk is full")
      writes.push(text)
    },
    save: async () => !ctx.fail,
    complete: async () => [],
    advanced: () => { ctx.advanced = true },
  })
  host.addEventListener("elaborating:source-state:v1", e => { ctx.meta = (e as CustomEvent).detail })
  const adapter = installMobileSource(host, read, () => ctx.href)
  const send = (command: SourceCommand) => new Promise<SourceResult>(reply => {
    host.dispatchEvent(new CustomEvent("elaborating:source-command:v1", {detail: { command, reply }}))
  })
  function command(action: "open" | "save" | "undo" | "redo" | "close" | "advanced"): SourceCommand {
    return { action, revision, id: crypto.randomUUID(), scope: ctx.meta!.scope }
  }
  function edit(): Extract<SourceCommand, { action: "patch" }> {
    return { action: "patch", from: 1, to: 3, insert: "⚓", before: { start: 1, end: 3 },
      after: { start: 2, end: 2 }, revision, id: crypto.randomUUID(), scope: ctx.meta!.scope }
  }
  return { ctx, read, send, edit, command, writes, ...adapter }
}

test("metadata discloses no document body; successful patches and canonical history await durable writes", async () => {
  const f = fixture()
  expect(f.ctx.meta).not.toHaveProperty("text")
  expect(await f.send(f.edit())).toMatchObject({ok:false,code:"stale"})
  expect(await f.send(f.command("open"))).toMatchObject({ok:true, text: "a🌊b", selection: {start:1, end:3}})
  const patch = f.edit()
  let release!: () => void
  f.ctx.wait = new Promise<void>(resolve => { release = resolve })
  const saved = f.send(patch)
  expect(await f.send(f.command("save"))).toMatchObject({ok:false,code:"blocked"})
  const same = f.send(patch)
  release()
  expect(await saved).toEqual(await same)
  expect(f.writes).toEqual(["a⚓b"])
  expect(await f.send(f.command("undo"))).toMatchObject({text:"a🌊b",selection:{start:1,end:3}})
  expect(await f.send(f.command("redo"))).toMatchObject({text:"a⚓b",selection:{start:2,end:2}})
  expect(f.writes).toEqual(["a⚓b","a🌊b","a⚓b"])
  f.dispose()
  expect(f.ctx.meta).toBeNull()
})

test("retry after storage failure persists the already applied edit exactly once; an ID cannot change payload", async () => {
  const f = fixture()
  await f.send(f.command("open"))
  const command = f.edit()
  f.ctx.fail = true
  expect(await f.send(command)).toMatchObject({ok:false,code:"failed"})
  const applied = f.read().revision
  expect(f.read().text).toBe("a⚓b")
  expect(await f.send({ ...command, insert:"different" })).toMatchObject({ok:false,code:"stale"})
  f.ctx.fail = false
  const result = await f.send(command)
  expect(await f.send(command)).toEqual(result)
  expect(result).toEqual({ok:true,revision:applied,dirty:true})
  expect(f.writes).toEqual(["a⚓b"])
})

test("changed file, account, bounds, revision, or edit permission cannot accept a stale edit", async () => {
  const f = fixture()
  await f.send(f.command("open"))
  const edit = f.edit()
  expect(await f.send({ ...edit, from:2 })).toMatchObject({ok:false,code:"stale"})
  expect(await f.send({ ...f.edit(), insert: "a".repeat(SOURCE_TEXT_LIMIT) })).toMatchObject({ok:false,code:"stale"})
  expect(await f.send({ ...f.edit(), revision:0 })).toMatchObject({ok:false,code:"stale"})
  f.ctx.editable = false
  expect(await f.send(f.edit())).toMatchObject({ok:false,code:"blocked"})
  f.ctx.editable = true
  const old = f.edit()
  f.ctx.identity++
  expect(await f.send(old)).toMatchObject({ok:false,code:"stale"})
  const current = f.command("open")
  f.ctx.recoveryKey = "another account"
  expect(await f.send(current)).toMatchObject({ok:false,code:"stale"})
  f.ctx.href = "/projects/" + crypto.randomUUID() + "/notes/tide.md"
  f.refresh()
  expect(f.ctx.meta).toBeNull()
  expect(f.writes).toEqual([])
})

test("a transient save failure accepts an identical retry", async () => {
  const f = fixture()
  await f.send(f.command("open"))
  const save = f.command("save")
  f.ctx.fail = true
  expect(await f.send(save)).toMatchObject({ ok: false, code: "failed" })
  f.ctx.fail = false
  expect(await f.send(save)).toMatchObject({ ok: true })
})

/** The installed app's own editor of an older shell, with the workbench over the bridge between them, and someone else who types. */
function phone(start: string) {
  const host = new EventTarget(), path = "notes/tide.md", href = `/projects/${projectId}/${path}`
  let text = start, revision = 1
  const put = (next: string) => { text = next; revision++ }
  const kept: string[] = []
  const during = { persist: () => {} }
  const adapter = installMobileSource(host, () => ({
    live: true, projectId, path, recoveryKey: "one", identity: 1, editable: true, revision, text, dirty: false,
    place: () => null,
    apply(edit) { put(text.slice(0, edit.from) + edit.insert + text.slice(edit.to)); return true },
    history: () => { put(start); return { start: 0, end: 0 } },
    async persist() { kept.push(text); during.persist() },
    save: async () => true, complete: async () => [], advanced: () => {},
  }), () => href)
  const origin = "https://app.example.com", journal = new Map<string, unknown>()
  const session = createSourceSession(origin, "capability", (script) => {
    const command = JSON.parse(/const command = (.*);\n/.exec(script)![1]) as SourceCommand
    host.dispatchEvent(new CustomEvent("elaborating:source-command:v1", { detail: { command, reply: (result: SourceResult) => report({ type: "source-result", id: command.id, scope: command.scope, result }) } }))
  }, () => crypto.randomUUID(), { read: (key) => (journal.get(key) as never) ?? null, write: (key, draft) => void journal.set(key, draft), remove: (key) => void journal.delete(key) })
  const report = (body: object) => session.receive(`${origin}${href}`, JSON.stringify({ ...body, capability: "capability" }))
  host.addEventListener("elaborating:source-state:v1", (event) => report({ type: "source-state", state: (event as CustomEvent).detail }))
  host.dispatchEvent(new Event("elaborating:source-probe:v1"))
  const rest = () => new Promise((resolve) => setTimeout(resolve, 5))
  return {
    session, rest, kept, during,
    text: () => text,
    shown: () => session.snapshot().editor!,
    /** Typed at the phone's own caret, as its input reports it. */
    async type(words: string) {
      const { editor } = session.snapshot(), at = editor!.selection.end
      session.edit(editor!.scope, editor!.generation, editor!.text.slice(0, at) + words + editor!.text.slice(at), { start: at + words.length, end: at + words.length })
    },
    caret(at: number) { const { editor } = session.snapshot(); session.edit(editor!.scope, editor!.generation, editor!.text, { start: at, end: at }) },
    theirs(change: (text: string) => string, heard = true) { put(change(text)); if (heard) adapter.refresh() },
  }
}

test("an older app's edits go into a live note beside others' words, whenever those come", async () => {
  const f = phone("One.\nTwo.\n")
  f.session.open()
  await f.rest()
  f.caret(4)
  await f.type(" Mine")
  await f.rest()
  // Before the phone heard of it, while its edit is stored, and after.
  f.theirs((text) => `Above.\n${text}`, false)
  await f.type(" goes")
  f.during.persist = () => { f.during.persist = () => {}; f.theirs((text) => text.replace("Two.", "Two. Theirs.")) }
  await f.rest()
  await f.type(" on.")
  await f.rest()
  expect(f.text()).toBe("Above.\nOne. Mine goes on.\nTwo. Theirs.\n")
  expect(f.shown()).toMatchObject({ text: f.text(), remoteText: null })
  expect(f.session.snapshot().error).toBeNull()
  f.theirs((text) => `First.\n${text}`)
  await f.rest()
  await f.type(" Still here.")
  await f.rest()
  expect(f.text()).toBe("First.\nAbove.\nOne. Mine goes on. Still here.\nTwo. Theirs.\n")
  expect(f.kept.at(-1)).toBe(f.text())
})
test("where someone else changed the same words, the phone shows both and nothing is lost", async () => {
  const f = phone("One old line.\n")
  f.session.open()
  await f.rest()
  f.theirs((text) => text.replace("old", "newer"), false)
  const { scope, generation } = f.shown()
  f.session.edit(scope, generation, "One ancient line.\n")
  await f.rest()
  expect(f.text()).toContain("newer")
  expect(f.shown().text + (f.shown().remoteText ?? "")).toContain("ancient")
})
test("Save and Undo with others writing are done, not refused", async () => {
  const f = phone("One.\n")
  f.session.open()
  await f.rest()
  f.theirs((text) => `${text}Two.\n`, false)
  f.session.act("save")
  await f.rest()
  expect(f.session.snapshot().error).toBeNull()
  f.theirs((text) => `${text}Three.\n`, false)
  f.session.act("undo")
  await f.rest()
  expect(f.session.snapshot().error).toBeNull()
  expect(f.shown().text).toBe(f.text())
})
