import { beforeEach, describe, expect, mock, test } from "bun:test"
import { runInNewContext } from "node:vm"

const shared = mock(async (uri: string) => uri)
const files = new Map<string, Buffer>()
class Directory {
  uri: string
  exists = false
  constructor(parent: Directory | string, name: string) { this.uri = `${parent instanceof Directory ? parent.uri : parent}/${name}` }
  create() { this.exists = true }
  list() { return [] }
  delete() {
    this.exists = false
    for (const path of files.keys()) if (path.startsWith(this.uri + "/")) files.delete(path)
  }
}
class FakeFile {
  uri: string
  constructor(parent: Directory, name: string) { this.uri = parent.uri + "/" + name }
  get size() { return files.get(this.uri)!.length }
  create() { files.set(this.uri, Buffer.alloc(0)) }
  writeSync(value: string, options: { encoding: "base64"; append: true }) {
    expect(options).toEqual({ encoding: "base64", append: true })
    files.set(this.uri, Buffer.concat([files.get(this.uri)!, Buffer.from(value, "base64")]))
  }
}
await mock.module("expo-file-system", () => ({ Directory, File: FakeFile, Paths: { cache: "file:///cache" } }))
await mock.module("expo-sharing", () => ({ shareAsync: shared }))
await mock.module("react-native", () => ({ Platform: { OS: "ios" } }))
const { createDownloads } = await import("./downloads")
const origin = "https://elaborat.ing"
const capability = crypto.randomUUID()
const id = crypto.randomUUID()
function createTransfer(inject = mock((script: string) => script)) {
  const errors = mock((text: string) => text)
  const downloads = createDownloads(origin, capability, inject, errors)
  return {
    ...downloads, errors, inject,
    send(fields: Record<string, unknown>, url = origin) {
      downloads.receive(url, JSON.stringify({ capability, id, ...fields }))
    },
  }
}

describe("native workbench exports", () => {
  beforeEach(() => { files.clear(); shared.mockClear() })

  test("only the trusted document with its per-WebView capability can start a file", () => {
    const t = createTransfer()
    const begin = { type: "begin", name: "note.md", size: 0, mime: "text/markdown" }
    t.send(begin, origin + ".other.test")
    t.send(begin, "blob:" + origin + "/" + id)
    t.send({ ...begin, capability: "unknown" })
    t.send({ ...begin, id: "../other" })
    expect(files.size).toBe(0)
    expect(shared).not.toHaveBeenCalled()
    const register = mock(() => {})
    const window = { top: {}, ReactNativeWebView: { postMessage: mock(() => {}) } }
    runInNewContext(t.script, { window, location: { protocol: "https:", origin }, document: { addEventListener: register } })
    expect(register).not.toHaveBeenCalled()
    window.top = window
    runInNewContext(t.script, { window, location: { protocol: "https:", origin: "https://other.test" }, document: { addEventListener: register } })
    expect(register).not.toHaveBeenCalled()
  })

  test("exports exact bytes across chunk boundaries and preserves the suggested file extension", () => {
    const t = createTransfer()
    const first = Buffer.alloc(192 * 1024, 0xc9)
    const last = Buffer.from([0, 0xff, 0xde, 0, 0xdc])
    t.send({ type: "begin", name: "../folder/a%2fb.mdx", mime: "text/markdown;charset=utf-8", size: first.length + last.length })
    t.send({ type: "chunk", offset: 0, data: first.toString("base64") })
    expect(shared).not.toHaveBeenCalled()
    expect(t.inject.mock.lastCall?.[0]).toContain(`"offset":${first.length}`)
    t.send({ type: "chunk", offset: first.length, data: last.toString("base64") })
    expect(shared).not.toHaveBeenCalled()
    t.send({ type: "share" })
    const path = shared.mock.lastCall?.[0]
    expect(path).toMatch(/\/a_2fb\.mdx$/u)
    expect(files.get(path!)).toEqual(Buffer.concat([first, last]))
    expect(t.errors).not.toHaveBeenCalled()
  })

  test("long Unicode titles hand off a usable filename, extension and complete code points", () => {
    for (const [name, expected] of [
      ["🙂".repeat(159) + ".zip", "🙂".repeat(62) + ".zip"],
      ["a".repeat(240) + "🙂".repeat(8) + ".d2.json", "a".repeat(240) + "🙂" + ".d2.json"],
      ["湖".repeat(80) + ".excalidraw.md", "湖".repeat(80) + ".excalidraw.md"],
      [" .. . ", "export"],
    ]) {
      const t = createTransfer()
      t.send({ type: "begin", name, size: 0, mime: "application/octet-stream" })
      t.send({ type: "share" })
      expect(shared.mock.lastCall?.[0].split("/").pop()).toBe(expected)
      expect(Buffer.byteLength(expected)).toBeLessThanOrEqual(255)
      expect(t.errors).not.toHaveBeenCalled()
    }
  })

  test("a partial, out-of-order or interrupted transfer never reaches the share sheet", () => {
    const t = createTransfer()
    const begin = { type: "begin", name: "notes.zip", size: 5, mime: "application/zip" }
    for (const chunk of [{ offset: 0, data: "YQ==" }, { offset: 1, data: "AAAAAAA=" }, { offset: 0, data: "$$$$$$$=" }]) {
      t.send(begin)
      t.send({ type: "chunk", ...chunk })
      expect(files.size).toBe(0)
    }
    t.send(begin)
    t.reset()
    t.send({ type: "chunk", offset: 0, data: "AAAAAAA=" })
    expect(files.size).toBe(0)
    expect(shared).not.toHaveBeenCalled()
    t.send({ ...begin, size: 0 })
    t.send({ type: "share" })
    expect(shared).toHaveBeenCalledTimes(1)
  })

  test("account invalidation discards staged bytes, including the final chunk waiting for handoff", () => {
    const t = createTransfer()
    for (const lastChunk of [false, true]) {
      const transferId = crypto.randomUUID()
      const send = (message: Record<string, unknown>) => t.send({ ...message, id: transferId })
      send({ type: "begin", name: "private.zip", mime: "application/zip", size: 1 })
      send({ type: "share" })
      if (lastChunk) send({ type: "chunk", offset: 0, data: "WA==" })
      send({ type: "cancel" })
      send({ type: "chunk", offset: 0, data: "WA==" })
      send({ type: "share" })
    }
    expect(files.size).toBe(0)
    expect(shared).not.toHaveBeenCalled()
    expect(t.errors).not.toHaveBeenCalled()
  })

  test("a partition change cancels the browser blob before begin and aborts a pending FileReader", async () => {
    const t = createTransfer()
    const events: string[] = []
    const port = new EventTarget()
    const window = Object.assign(port, { top: port, ReactNativeWebView: { postMessage(raw: string) {
      events.push(JSON.parse(raw).type)
      t.receive(origin, raw)
    } } })
    class Anchor {
      href = "blob:" + origin + "/fixture"
      download = "private.zip"
      closest() { return this }
    }
    const clickEvent = { target: new Anchor(), defaultPrevented: false, preventDefault() {} }
    let click!: (event: typeof clickEvent) => Promise<void>
    const document = { addEventListener(_name: string, handler: typeof click) { click = handler } }
    const response = Promise.withResolvers<Response>()
    let signal!: AbortSignal
    const fetch = (_href: string, options: { signal: AbortSignal }) => { signal = options.signal; return response.promise }
    const readers: Reader[] = []
    class Reader {
      readyState = 1
      result = "data:application/zip;base64,WA=="
      onload = () => {}
      abort() { this.readyState = 2 }
      readAsDataURL() { readers.push(this) }
    }
    const context = { crypto, window, document, location: new URL(origin), Element: Anchor, fetch, FileReader: Reader, AbortController, CustomEvent }
    runInNewContext(t.script, context)
    const pending = click(clickEvent)
    port.dispatchEvent(new Event("elaborating:export-invalidated:v1"))
    expect(signal.aborted).toBe(true)
    response.resolve(new Response(new Blob(["X"], { type: "application/zip" })))
    await pending
    expect(events).toEqual(["cancel"])
    expect(files.size).toBe(0)
    await click(clickEvent)
    expect(events).toEqual(["cancel", "begin"])
    runInNewContext(t.inject.mock.lastCall![0], context)
    const [reader] = readers
    expect(reader.readyState).toBe(1)
    port.dispatchEvent(new Event("elaborating:export-invalidated:v1"))
    expect(reader.readyState).toBe(2)
    reader.onload()
    expect(events).toEqual(["cancel", "begin", "cancel"])
    expect(files.size).toBe(0)
    expect(shared).not.toHaveBeenCalled()
    expect(t.errors).not.toHaveBeenCalled()
  })
})
