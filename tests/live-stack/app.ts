import { expect, type Browser, type BrowserContext, type Locator, type Page, type WebSocketRoute } from "@playwright/test"
import { APP_URL } from "../browser/urls.ts"
import { showView } from "../browser/views.ts"
import { API_URL, file, here, sharedText, sleep, versions, type Note, type Person } from "./stack.ts"

// The browser's side: one person's browser with the app open, what it asks the
// server, and what is on its screen.

/** Printed in the job's log, to be read off without opening anything. */
export const say = (what: string, value: unknown = "") => console.log(`>> ${what}${value === "" ? "" : `: ${typeof value === "string" ? value : JSON.stringify(value)}`}`)

export type Call = { at: number; method: string; name: string; status: number | null; ms: number; body: string | null }
export type Frame = { at: number; to: "server" | "page"; text: string }
export type View = "Source" | "Split" | "Rendered"
/**
 * How a page's Realtime sockets do. `hold` is a short break, after which what
 * was sent still arrives. `swallow` is a dead line that looks open. `refuse`
 * closes it, and every new one.
 */
export type Line = "open" | "hold" | "swallow" | "refuse"

declare global {
  interface Window {
    /** Written by `watchWords` in every frame: when a word was first on screen, and when a key last went down. */
    liveWords?: { seen: Record<string, number>; key: number }
  }
}
/** A word is a letter or two and three digits. `Date.now()` is one clock for every page on this computer. */
function watchWords() {
  const words: NonNullable<Window["liveWords"]> = { seen: {}, key: 0 }
  window.liveWords = words
  window.addEventListener("keydown", () => (words.key = Date.now()), true)
  const scan = () => {
    const at = Date.now()
    for (const shown of document.querySelectorAll(".view-lines, .cm-content, .ProseMirror"))
      for (const [word] of (shown.textContent ?? "").matchAll(/[a-z]{1,2}\d{3}/g)) words.seen[word] ??= at
  }
  new MutationObserver(scan).observe(document, { subtree: true, childList: true, characterData: true })
}

/** `wired`: `cut` works. `height`: Source draws only the lines that are on screen, so a long note needs a high window. */
export type Setup = { wired?: boolean; height?: number }

/** One browser of one person, with the app in it. */
export class Device {
  page!: Page
  /** Every request to the stack from any page of this browser. */
  readonly calls: Call[] = []
  /** What went over the pages' Realtime sockets. */
  readonly frames: Frame[] = []
  readonly sockets: { at: number; closed: number | null }[] = []
  readonly dialogs: string[] = []
  readonly errors: string[] = []
  private before: Record<string, number> = {}
  private line: Line = "open"
  private readonly held: (() => void)[] = []
  private readonly lines = new Set<WebSocketRoute>()

  private constructor(
    readonly context: BrowserContext,
    readonly person: Person,
    private readonly wired: boolean,
  ) {}

  /** Signs in on the app's own page, which goes on to `path`. */
  static async signIn(browser: Browser, person: Person, path = "", { wired = false, height = 900 }: Setup = {}): Promise<Device> {
    const context = await browser.newContext({ viewport: { width: 1280, height } }),
      device = new Device(context, person, wired)
    await context.addInitScript(watchWords)
    if (wired) await context.routeWebSocket(/\/realtime\/v1\/websocket/, (page) => device.wire(page))
    context.on("weberror", (error) => {
      const { name, message } = error.error()
      // Playwright's own script against service workers throws in a sandboxed frame (tests/browser/fixtures.ts).
      if (!message.startsWith("Failed to read the 'serviceWorker' property")) device.errors.push(`${name}: ${message}`)
    })
    const page = await device.newPage()
    const sign = new URL("sign-in", APP_URL)
    if (path) sign.searchParams.set("next", `/${path}`)
    await page.goto(sign.href)
    await page.getByRole("button", { name: "Use a password instead" }).click()
    await page.getByLabel("Email", { exact: true }).fill(person.email)
    await page.getByLabel("Password", { exact: true }).fill(person.password)
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await page.waitForURL(new URL(path, APP_URL).href, { timeout: 30_000 })
    return device
  }
  /** Signs in and opens a note, which is readable and live when this returns. */
  static async open(browser: Browser, person: Person, note: Note, view: View = "Source", setup: Setup = {}): Promise<Device> {
    const device = await Device.signIn(browser, person, address(note), setup)
    await device.show(view)
    await device.live(note)
    return device
  }

  /** Another tab of the same browser. */
  async newPage(): Promise<Page> {
    const page = await this.context.newPage()
    this.page = page
    page.on("dialog", (dialog) => {
      this.dialogs.push(`${dialog.type()}: ${dialog.message()}`)
      void dialog.accept().catch(() => {})
    })
    page.on("requestfinished", async (request) => {
      if (!request.url().startsWith(API_URL)) return
      const response = await request.response().catch(() => null)
      this.record(request, response?.status() ?? null)
    })
    page.on("requestfailed", (request) => {
      if (request.url().startsWith(API_URL)) this.record(request, null)
    })
    // `wire` writes down the others.
    if (!this.wired) page.on("websocket", (socket) => {
      const one = { at: Date.now(), closed: null as number | null }
      this.sockets.push(one)
      socket.on("framesent", ({ payload }) => this.frames.push({ at: Date.now(), to: "server", text: String(payload) }))
      socket.on("framereceived", ({ payload }) => this.frames.push({ at: Date.now(), to: "page", text: String(payload) }))
      socket.on("close", () => (one.closed = Date.now()))
    })
    return page
  }
  private wire(page: WebSocketRoute) {
    const one = { at: Date.now(), closed: null as number | null }
    this.sockets.push(one)
    const ended = () => {
      one.closed ??= Date.now()
      this.lines.delete(page)
    }
    if (this.line === "refuse") {
      ended()
      void page.close()
      return
    }
    this.lines.add(page)
    const server = page.connectToServer()
    const pass = (to: Frame["to"], text: string | Buffer, send: () => void) => {
      const arrive = () => {
        this.frames.push({ at: Date.now(), to, text: String(text) })
        if (one.closed === null) send()
      }
      if (this.line === "open") arrive()
      else if (this.line === "hold") this.held.push(arrive)
    }
    page.onMessage((text) => pass("server", text, () => server.send(text)))
    server.onMessage((text) => pass("page", text, () => page.send(text)))
    page.onClose((code, reason) => {
      ended()
      void server.close({ code, reason }).catch(() => {})
    })
    server.onClose((code, reason) => {
      ended()
      void page.close({ code, reason }).catch(() => {})
    })
  }
  /** What the Realtime sockets do from now on. */
  async cut(line: Line) {
    this.line = line
    const held = this.held.splice(0)
    if (line === "open") for (const arrive of held) arrive()
    if (line === "refuse") for (const page of [...this.lines]) await page.close()
  }
  private record(request: import("@playwright/test").Request, status: number | null) {
    const url = new URL(request.url()),
      { startTime, responseEnd } = request.timing()
    this.calls.push({ at: startTime, method: request.method(), name: url.pathname.replace(/^\/(?:rest|functions)\/v1\//, ""), status, ms: Math.round(responseEnd), body: request.postData() })
  }
  /** The calls to this name since `since`, without the browser's own CORS questions. */
  called(name: string | RegExp, since = 0) {
    return this.calls.filter((call) => call.method !== "OPTIONS" && call.at >= since && (typeof name === "string" ? call.name === name : name.test(call.name)))
  }

  /** How often it asked for what since `since`. */
  tally(since = 0) {
    const calls: Record<string, number> = {}
    for (const { name } of this.called(/./, since)) calls[name] = (calls[name] ?? 0) + 1
    return calls
  }

  async goto(note: Note, view: View = "Source") {
    await this.page.goto(new URL(address(note), APP_URL).href)
    await this.show(view)
  }
  async show(view: View) {
    await showView(this.page, view)
    if (view !== "Rendered") await expect(this.source).not.toHaveText("", { timeout: 30_000 })
    if (view !== "Source") await expect(this.rendered).not.toHaveText("", { timeout: 30_000 })
  }
  /** The server knows that this person has the note open live. */
  async live(note: Note) {
    await expect.poll(async () => (await here(note)).includes(this.person.id), { timeout: 30_000, message: `${this.person.name} has the note open live` }).toBe(true)
  }

  get source(): Locator {
    return this.page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()
  }
  get rendered(): Locator {
    return this.page.frameLocator('iframe[title="Isolated document preview"]:visible').first().locator(".ProseMirror")
  }
  /** The part of the note that takes keys now. */
  private async writes(): Promise<Locator> {
    return (await this.source.isVisible()) ? this.source : this.rendered
  }
  /** The text on screen without its white space: an editor breaks lines and draws spaces in its own way. */
  async text(): Promise<string> {
    const text = (await this.source.isVisible())
      ? await this.source.evaluate((lines) =>
          [...lines.querySelectorAll<HTMLElement>(".view-line")].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)).map((line) => line.textContent).join("\n"))
      : await this.rendered.evaluate((note) => (note as HTMLElement).innerText)
    return bare(text)
  }
  /** What `text` has to be when this screen shows `source`. The notes here have paragraphs, and headings, which Rendered shows without their marks. */
  private async shows(source: string): Promise<string> {
    return bare((await this.source.isVisible()) ? source : source.replace(/^#+ /gm, ""))
  }
  async showsAll(source: string): Promise<boolean> {
    return (await this.text()) === (await this.shows(source))
  }

  /** Put the caret at the end of the line, or the paragraph, with these words. */
  async caretAfter(words: string) {
    const text = await this.writes()
    await text.getByText(words, { exact: false }).first().click()
    await this.page.keyboard.press("End")
  }
  /** Put the caret right behind these words, which start a paragraph that may be many lines long by now. */
  async caretBehind(start: string) {
    const text = await this.writes()
    await text.getByText(start, { exact: false }).first().click({ position: { x: 2, y: 8 } })
    await this.page.keyboard.press("Home")
    for (let n = 0; n < start.length; n++) await this.page.keyboard.press("ArrowRight")
  }
  /** What has the keyboard: the page's own element, and inside a frame that frame's. */
  async focused(): Promise<string> {
    const all = await Promise.all(
      this.page.frames().map((frame) =>
        frame.evaluate(() => (document.hasFocus() && document.activeElement ? `${document.activeElement.tagName.toLowerCase()}.${document.activeElement.getAttribute("class")?.split(" ")[0] ?? ""}` : "")).catch(() => ""),
      ),
    )
    return all.filter(Boolean).join(" > ")
  }
  /** What the page says above the text and beside it. The code editor's own line for screen readers keeps what it said last. */
  async says(): Promise<string[]> {
    const said = await this.page.locator('[role="status"]:visible, [role="alert"]:not(.monaco-alert):visible').allInnerTexts()
    return [...new Set(said.map((text) => text.replace(/\s+/g, " ").trim()).filter(Boolean))]
  }
  /** What the page says until `until`, each time that it is something else, with the seconds after `since`. */
  async saying(until: number, since: number): Promise<string[]> {
    const heard: string[] = []
    for (let last: string | null = null; Date.now() < until; await sleep(500)) {
      const now = (await this.says()).join(" | ")
      if (now !== last) heard.push(`${Math.round((Date.now() - since) / 1000)} s: ${now || "nothing"}`)
      last = now
    }
    return heard
  }
  async tabs(): Promise<string[]> {
    return (await this.page.getByRole("tab").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim())
  }
  /** Types with uneven pauses, `delay` on average, as a person does. */
  async type(text: string, delay = 80) {
    for (const key of text) {
      await this.page.keyboard.type(key)
      await sleep(delay * (0.5 + Math.random()))
    }
  }

  private async words() {
    const found = await Promise.all(this.page.frames().map((frame) => frame.evaluate(() => window.liveWords).catch(() => undefined)))
    return found.filter((words) => words !== undefined)
  }
  /** When the last key went down in this page, in milliseconds since 1970. */
  async lastKey(): Promise<number> {
    return Math.max(...(await this.words()).map(({ key }) => key))
  }
  /** Every word that was on this screen since the page loaded, or since `remember`, with when it was there first. */
  async seen(): Promise<Record<string, number>> {
    const all = { ...this.before }
    for (const { seen } of await this.words()) for (const [word, at] of Object.entries(seen)) all[word] = Math.min(all[word] ?? at, at)
    return all
  }
  /** Before the page goes: `seen` still knows what this one has shown. */
  async remember() {
    this.before = await this.seen()
  }
  /** When a word was first on this screen, once it is. */
  async sees(word: string, within = 30_000): Promise<number> {
    const until = Date.now() + within
    for (;;) {
      const times = (await this.words()).flatMap(({ seen }) => (word in seen ? [seen[word]] : []))
      if (times.length) return Math.min(...times)
      if (Date.now() > until) throw new Error(`${this.person.name} does not see ${word} after ${within} ms. On screen: ${(await this.text()).slice(0, 500)}`)
      await sleep(25)
    }
  }
  /** The ordinary editor's unsaved drafts on this device, by path. A live note leaves none. */
  drafts(): Promise<{ path: string; text: string }[]> {
    return this.page.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open("elaborating")
        opening.onsuccess = () => resolve(opening.result)
        opening.onerror = () => reject(opening.error)
      })
      const files = await new Promise<{ path: string; draft: { content: string } | null }[]>((resolve, reject) => {
        const asked = database.transaction("files").objectStore("files").getAll()
        asked.onsuccess = () => resolve(asked.result)
        asked.onerror = () => reject(asked.error)
      })
      database.close()
      return files.flatMap(({ path, draft }) => (draft ? [{ path, text: draft.content }] : []))
    })
  }
  close() {
    return this.context.close()
  }
}

/** `count` words that nobody else types: a001, a002 and so on. With a space before each it is five keys. */
export const words = (letters: string, count: number, from = 1) => Array.from({ length: count }, (_, n) => letters + String(from + n).padStart(3, "0"))
/** The words that are not in this text exactly once and whole. */
export function wrong(text: string, typed: string[]): string[] {
  const count = new Map<string, number>()
  for (const word of text.split(/\s+/)) count.set(word, (count.get(word) ?? 0) + 1)
  return typed.filter((word) => count.get(word) !== 1).map((word) => `${word}: ${count.get(word) ?? 0}`)
}
/**
 * In the end the room and every screen have the same text, with every typed
 * word once, and so has the saved file, although nobody presses Save.
 */
export async function same(note: Note, devices: Device[], typed: string[], { within = 30_000, saved = 150_000 } = {}): Promise<string> {
  const started = Date.now()
  let text = ""
  await expect
    .poll(
      async () => {
        text = (await sharedText(note)) ?? ""
        const shown = await Promise.all(devices.map((device) => device.showsAll(text)))
        return { wrong: wrong(text, typed), otherText: devices.filter((_, index) => !shown[index]).map(({ person }) => person.name) }
      },
      { timeout: within, message: "every word once, on every screen" },
    )
    .toEqual({ wrong: [], otherText: [] })
  say("The same text everywhere", `${Date.now() - started} ms after the last key`)
  if (saved) {
    await expect.poll(async () => (await file(note))?.content, { timeout: saved, message: "the saved file has the live text without a Save" }).toBe(text)
    say("The saved file has it", `${Date.now() - started} ms after the last key`)
  }
  return text
}
/** Someone who types a word every now and then. Remembers when each one was typed. */
export class Typist {
  readonly typed = new Map<string, number>()
  private next = 1
  constructor(
    readonly device: Device,
    private readonly letters: string,
  ) {}
  async word() {
    const word = this.letters + String(this.next++).padStart(3, "0")
    await this.device.type(` ${word}`, 60)
    this.typed.set(word, await this.device.lastKey())
    return word
  }
  /** A word every `pause` milliseconds until `until`. */
  async on(until: number, pause: number) {
    const before = this.next
    while (Date.now() < until) {
      const at = Date.now()
      await this.word()
      await sleep(Math.max(0, Math.min(at + pause, until) - Date.now()))
    }
    return this.words(before)
  }
  words(from = 1) {
    return [...this.typed.keys()].slice(from - 1)
  }
  /** How long each word took to the other screen, or null when it is not there yet. */
  async delays(to: Device, typed = this.words()) {
    const seen = await to.seen()
    return typed.map((word) => (word in seen ? seen[word] - this.typed.get(word)! : null))
  }
}
/** The delays in a line, in seconds: a dash for a word that did not arrive. */
export const line = (times: (number | null)[]) => times.map((time) => (time === null ? "-" : (time / 1000).toFixed(1))).join(" ")

/** How the versions came about, in words: "2 automatic: Ann, Ben". */
export async function history(note: Note, people: Person[]) {
  const name = (id: string) => people.find((person) => person.id === id)?.name ?? "someone else"
  return (await versions(note)).map(({ version, origin, author, coauthors, agent }) => `${version} ${origin}: ${[author, ...coauthors].map(name).join(", ")}${agent ? " (agent)" : ""}`)
}
/** What the pages asked for and did not get, by name and status. */
export function refused(devices: Device[]) {
  const calls: Record<string, number> = {}
  for (const { person, calls: all } of devices)
    for (const { name, status } of all) if (status === null || status >= 400) calls[`${person.name} ${name} ${status ?? "no answer"}`] = (calls[`${person.name} ${name} ${status ?? "no answer"}`] ?? 0) + 1
  return calls
}

export const address = (note: Note, path = note.path) => `projects/${note.project}/${path}`
export const bare = (text: string | null | undefined) => (text ?? "").replace(/[\s\u00a0\u200b\ufeff]+/g, "")
export const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
/** The median, the worst and how many. */
export const spread = (values: number[]) => `median ${median(values)} ms, worst ${Math.max(...values)} ms, best ${Math.min(...values)} ms, of ${values.length}`
