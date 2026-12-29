import { expect, type Locator, type Page } from "@playwright/test"
import { HARNESS_URL } from "./urls.ts"

// Helpers for journeys on the rendered-note harness page. They observe the
// page and the frame (text, selection, messages); every edit is real mouse
// and keyboard input.

export const RENDERED_URL = new URL("rendered.html", HARNESS_URL).href
const FRAME = 'iframe[title="Isolated document preview"]'

type FrameMessage = { kind: string; session?: string; revision?: number; pending?: boolean }
export type Revision = { session: string; revision: number }

declare global {
  interface Window {
    frameMessages: FrameMessage[]
    /** When enabled, the frame's edit transactions (with `everything`, all it sends on its port) are held back from the editor. */
    transactionGate: { enabled: boolean; everything?: boolean; held: { port: MessagePort; data: unknown }[] }
    /** In the frame: the port the page gave it, to hear what the page sends. */
    pagePort?: MessagePort
  }
}

export const frameOf = (page: Page) => page.frameLocator(FRAME)
export const source = (page: Page) => page.evaluate(() => window.renderedHarness.source())
export const paragraph = (page: Page, text: string | RegExp) => frameOf(page).locator("p").filter({ hasText: text }).first()

/** Open the harness (with `query`, such as `?sandbox=<origin>`) and record every message the frame sends the page. */
export async function openHarness(page: Page, query = ""): Promise<string[]> {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await recordFrameMessages(page)
  await page.goto(`${RENDERED_URL}${query}`)
  return errors
}

/**
 * From the next page load on, record every message a note frame sends the
 * page, and let `window.transactionGate` hold its edits back.
 */
export async function recordFrameMessages(page: Page) {
  await page.addInitScript(() => {
    window.frameMessages = []
    window.transactionGate = { enabled: false, held: [] }
    // The frame speaks on the port the editor gives it: listen on every
    // channel the page makes, ahead of the editor, which listens after.
    const Channel = window.MessageChannel
    window.MessageChannel = class extends Channel {
      constructor() {
        super()
        const port = this.port1
        port.addEventListener("message", (event) => {
          const data = event.data
          // Only what a frame says: React's scheduler has a channel of its own.
          if (window.transactionGate.enabled && (data?.kind === "fluid-transaction" || (window.transactionGate.everything && typeof data?.kind === "string"))) {
            event.stopImmediatePropagation()
            window.transactionGate.held.push({ port, data })
            return
          }
          if (data && typeof data.kind === "string") {
            window.frameMessages.push({ kind: data.kind, session: data.session, revision: data.revision, pending: data.pending })
          }
        })
      }
    }
    // In the frame: keep the port the page gives it.
    window.addEventListener("message", (event) => {
      if (event.data?.kind === "connect" && event.ports[0]) window.pagePort = event.ports[0]
      // Native Save travels directly so the app can check user activation.
      // Observe that channel too, without holding or replacing its event.
      if (event.source !== window && event.data?.kind === "shortcut") {
        window.frameMessages.push({ kind: event.data.kind, session: event.data.session })
      }
    })
  })
}

/** Load an editing fixture and wait for its checked editing authority. */
export async function load(page: Page, text: string, format: "md" | "mdx", visible: string | RegExp): Promise<Revision> {
  await page.evaluate(([text, format]) => window.renderedHarness.load(text, format as "md" | "mdx"), [text, format])
  await paragraph(page, visible).waitFor()
  // Provisional prose is deliberately readable before it can accept edits.
  // Progressive-readiness tests exercise that stage directly; editing tests
  // begin once the matching environment has granted source-backed writes.
  await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
  return revision(page)
}

/** The latest revision the frame acknowledged as rendered. */
export async function revision(page: Page): Promise<Revision> {
  await page.waitForFunction(() => window.frameMessages.some((message) => message.kind === "rendered"))
  return page.evaluate(() => window.frameMessages.filter((message) => message.kind === "rendered").at(-1) as Revision)
}

/** Paste what a page or an app puts on the clipboard, by type, where the keyboard is in an element of the frame. */
export const paste = (target: Locator, clip: Record<string, string>) =>
  target.evaluate((element, clip) => {
    const clipboard = new DataTransfer()
    for (const [type, data] of Object.entries(clip)) clipboard.setData(type, data)
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard })
    // Firefox leaves the data out of an event a page makes.
    Object.defineProperty(event, "clipboardData", { value: clipboard })
    element.dispatchEvent(event)
  }, clip)

/** Copy or cut what is selected in an element of the frame: what goes on the clipboard, by type, to `paste`. The computer's own clipboard stays as it is. */
export const take = (target: Locator, kind: "copy" | "cut"): Promise<Record<string, string>> =>
  target.evaluate((element, kind) => {
    const clipboard = new DataTransfer()
    const event = new ClipboardEvent(kind, { bubbles: true, cancelable: true, clipboardData: clipboard })
    Object.defineProperty(event, "clipboardData", { value: clipboard })
    element.dispatchEvent(event)
    return Object.fromEntries(["text/plain", "text/html"].map((type) => [type, clipboard.getData(type)]))
  }, kind)

/** Paste plain text where the keyboard is in an element of the frame. */
export const pasteText = (target: Locator, text: string) => paste(target, { "text/plain": text })

/**
 * Hold back what tells the editor in the frame that the selection changed, as
 * Chromium can until after the next keys, until the function it gives is called.
 */
export async function holdSelection(page: Page): Promise<() => Promise<void>> {
  const body = frameOf(page).locator("body")
  await body.evaluate(() => {
    const held = { on: true, any: false }
    window.addEventListener(
      "selectionchange",
      (event) => {
        if (!held.on) return
        held.any = true
        event.stopPropagation()
      },
      true,
    )
    ;(window as unknown as { releaseSelection: () => void }).releaseSelection = () => {
      held.on = false
      if (held.any) document.dispatchEvent(new Event("selectionchange"))
    }
  })
  return () => body.evaluate(() => (window as unknown as { releaseSelection: () => void }).releaseSelection())
}

/** Wait for the frame to acknowledge a revision newer than `mark` in the same session. */
export async function accepted(page: Page, mark: Revision) {
  await page.waitForFunction(
    (mark) => window.frameMessages.some((message) => message.kind === "rendered" && message.session === mark.session && message.revision! > mark.revision),
    mark,
    { timeout: 4_000 },
  )
}

/** Wait until the frame reports that no edit is pending. */
export async function settled(page: Page) {
  await page.waitForFunction(() => window.frameMessages.filter((message) => message.kind === "fluid-pending").at(-1)?.pending === false)
}

/** Page coordinates of a visible character in a frame paragraph (measured, never set). */
export async function point(page: Page, text: string, offset: number, selector = FRAME) {
  return pointIn(page, page.frameLocator(selector).locator("p").filter({ hasText: text }).first(), offset, selector)
}

/** Where the letter at `offset` in `target`'s text is on the page. */
export async function pointIn(page: Page, target: Locator, offset: number, selector = FRAME) {
  await target.scrollIntoViewIfNeeded()
  const local = await target.evaluate((element, offset) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let remaining = offset
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0
      if (remaining < length) {
        const range = document.createRange()
        range.setStart(node, remaining)
        range.setEnd(node, remaining + 1)
        const box = range.getBoundingClientRect()
        // A quarter into the glyph: Firefox misplaces a click right at the
        // edge of text next to generated content, such as inline code's
        // decorative backticks.
        return { x: box.x + box.width / 4, y: box.y + box.height / 2 }
      }
      remaining -= length
    }
    throw new Error("That character is not in the text")
  }, offset)
  const frame = await page.locator(selector).boundingBox()
  return { x: frame!.x + local.x, y: frame!.y + local.y }
}

export async function clickAt(page: Page, text: string, offset: number, selector = FRAME) {
  const at = await point(page, text, offset, selector)
  await page.mouse.click(at.x, at.y)
}

export async function press(page: Page, key: string, count = 1) {
  // These journeys use Home/End for line boundaries. macOS exposes that
  // motion through Command+Arrow; its physical Home/End scroll the document.
  const native = process.platform === "darwin"
    ? ({Home: "Meta+ArrowLeft", End: "Meta+ArrowRight", "Shift+Home": "Meta+Shift+ArrowLeft", "Shift+End": "Meta+Shift+ArrowRight"} as Record<string, string>)[key] ?? key
    : key
  for (let i = 0; i < count; i++) await page.keyboard.press(native)
}

/** The frame's selection: its text and where each end is, as paragraph text and offset. */
export async function selection(page: Page) {
  return frameOf(page)
    .locator("body")
    .evaluate(() => {
      const current = window.getSelection()
      const position = (node: Node | null | undefined, offset: number | undefined) => {
        const element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement
        const p = element?.closest("p")
        if (!p || !node || offset === undefined) return null
        const range = document.createRange()
        range.selectNodeContents(p)
        range.setEnd(node, offset)
        return { paragraph: p.textContent, offset: range.toString().length }
      }
      return {
        text: current?.toString(),
        collapsed: current?.isCollapsed,
        focused: document.hasFocus(),
        anchor: position(current?.anchorNode, current?.anchorOffset),
        focus: position(current?.focusNode, current?.focusOffset),
      }
    })
}

/** Deliver the held transactions, as they were sent, and stop holding. */
export async function releaseTransactions(page: Page) {
  return page.evaluate(() => {
    window.transactionGate.enabled = false
    const held = window.transactionGate.held.splice(0)
    for (const { port, data } of held) port.dispatchEvent(new MessageEvent("message", { data }))
    return held.length
  })
}

export function expectNoErrors(errors: string[]) {
  expect(errors).toEqual([])
}

/** In the app: hold the note's newer versions on their way to the frame, until `release`. Before the page opens. */
export async function holdNote(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return
    const gate = { closed: false, held: [] as Array<{ whole: boolean; go: () => void }> }
    Object.assign(window, { gate })
    const send = MessagePort.prototype.postMessage as (this: MessagePort, ...args: unknown[]) => void
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      const kind = String((args[0] as { kind?: unknown } | null)?.kind)
      if (gate.closed && ["render", "render-ack"].includes(kind)) gate.held.push({ whole: kind === "render", go: () => send.apply(this, args) })
      else send.apply(this, args)
    }
  })
  type Gated = Window & { gate: { closed: boolean; held: Array<{ whole: boolean; go: () => void }> } }
  return {
    close: () => page.evaluate(() => { (window as unknown as Gated).gate.closed = true }),
    waiting: () => expect.poll(() => page.evaluate(() => (window as unknown as Gated).gate.held.length)).toBeGreaterThan(0),
    /** Until so many whole notes wait, not only the word that an edit was taken. */
    whole: (count: number) => expect.poll(() => page.evaluate(() => (window as unknown as Gated).gate.held.filter(({ whole }) => whole).length)).toBe(count),
    /** Lets go as far as the next whole note. */
    next: () => page.evaluate(() => {
      const { held } = (window as unknown as Gated).gate
      for (const { go } of held.splice(0, held.findIndex(({ whole }) => whole) + 1)) go()
    }),
    release: () => page.evaluate(() => {
      const { gate } = window as unknown as Gated
      gate.closed = false
      for (const { go } of gate.held.splice(0)) go()
    }),
  }
}
