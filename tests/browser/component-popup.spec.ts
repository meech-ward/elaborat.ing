import AxeBuilder from "./axe.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { fakeSupabase, liveEverywhere, person, signedIn, SUPABASE } from "./fake-supabase.ts"
import { expect, test, type Locator, type Page } from "./fixtures.ts"
import { clickAt, load, openHarness, press, settled, source } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// The list of components a typed "<" opens in a rendered MDX note
// (src/preview/componentPopup.ts): what opens and closes it, its keys, and
// what is written. The harness gives the note's exact source, and the app the
// project's real files, undo, saving and phones.

const frame = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]:visible')
const editor = (page: Page) => frame(page).getByRole("textbox", { name: "Rendered document" })
const anyList = (page: Page) => frame(page).getByRole("listbox")
const list = (page: Page, name = "Components") => frame(page).getByRole("listbox", { name })
const rows = (page: Page, name?: string) => list(page, name).getByRole("option")

/** The row the text's aria-activedescendant points at. */
const active = (page: Page) => editor(page).evaluate((dom) => {
  const id = dom.getAttribute("aria-activedescendant")
  return id && document.getElementById(id)?.firstElementChild?.textContent
})

/** The note's blocks as they show, a component as "component". */
const blocks = (page: Page) => editor(page).evaluate((dom) =>
  [...dom.children].map((block) => (block as HTMLElement).dataset.fluidObject ? "component" : block.textContent))

/** Where the list and the line it is for are in the frame. */
const boxes = (page: Page) => editor(page).evaluate((dom) => {
  const box = (element: Element) => {
    const { top, bottom } = element.getBoundingClientRect()
    return { top, bottom }
  }
  return {
    popup: box(document.querySelector(".component-popup")!),
    line: box([...dom.children].find((block) => block.textContent?.startsWith("<"))!),
    frame: innerHeight,
  }
})

/** The list is all inside the frame, on the given side of its line. */
async function placed(page: Page, side: "above" | "below") {
  await expect.poll(async () => {
    const { popup, line, frame } = await boxes(page)
    return popup.top >= 0 && popup.bottom <= frame && popup.bottom - popup.top > 60 && (side === "above" ? popup.bottom <= line.top : popup.top >= line.bottom)
  }).toBe(true)
}

/** Click after the last character of a line, then add a line below it. */
async function newLine(page: Page, after = "First.") {
  await clickAt(page, after, after.length - 1)
  await press(page, "End")
  await press(page, "Enter")
}

test.describe("in the harness", () => {
  const FILES = ["art/flow.excalidraw", "art/sketch.excalidraw", "maps/flow chart.excalidraw.md", "data/tables.d2", "notes/details.mdx"]

  /** Paste plain text at the caret. */
  const paste = (page: Page, text: string) => editor(page).evaluate((dom, text) => {
    const data = new DataTransfer()
    data.setData("text/plain", text)
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true })
    // Firefox gives a synthetic event no data.
    Object.defineProperty(event, "clipboardData", { value: data })
    dom.dispatchEvent(event)
  }, text)

  async function open(page: Page, text = "First.\n", { format = "mdx" as "md" | "mdx", files = FILES } = {}) {
    await openHarness(page)
    await page.evaluate((files) => window.renderedHarness.setResourcePaths(files), files)
    await load(page, text, format, "First.")
  }

  test("a drawing is chosen by name and then by path, and typing goes on after it", async ({ page }) => {
    await open(page, "# Hello\n\nFirst.\n")
    await newLine(page)
    await page.keyboard.type("<Dra")
    await expect(list(page)).toBeVisible()
    expect(await active(page)).toBe("Drawing")
    await page.keyboard.press("Tab")
    await expect(rows(page, "Project drawings")).toHaveText(["art/flow.excalidraw", "art/sketch.excalidraw", "maps/flow chart.excalidraw.md"])
    expect(await blocks(page)).toEqual(["Hello", "First.", "<Drawing "])
    await page.keyboard.type("fl")
    await expect(rows(page, "Project drawings")).toHaveText(["art/flow.excalidraw", "maps/flow chart.excalidraw.md"])
    await page.keyboard.press("ArrowDown")
    expect(await active(page)).toBe("maps/flow chart.excalidraw.md")
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["Hello", "First.", "component", ""])
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.type("After")
    await expect.poll(() => source(page)).toBe('# Hello\n\nFirst.\n\n<Drawing src="maps/flow chart.excalidraw.md" />\n\nAfter')
  })

  test("< then Enter twice puts the first drawing in", async ({ page }) => {
    await open(page)
    await newLine(page)
    await page.keyboard.type("<")
    await expect(rows(page).first()).toContainText("Drawing")
    await page.keyboard.press("Enter")
    await expect(list(page, "Project drawings")).toBeVisible()
    await page.keyboard.press("Enter")
    await expect.poll(() => source(page)).toBe('First.\n\n<Drawing src="art/flow.excalidraw" />\n\n')
  })

  test("Escape keeps the text and stays closed for it, and the app does not hear it", async ({ page }) => {
    await open(page)
    await newLine(page)
    await page.keyboard.type("<Dra")
    await expect(list(page)).toBeVisible()
    await page.evaluate(() => { window.frameMessages.length = 0 })
    await page.keyboard.press("Escape")
    await expect(anyList(page)).toHaveCount(0)
    // Tab stays in the text: this Escape did not let it leave.
    await page.keyboard.press("Tab")
    await page.keyboard.type("wing is how")
    await expect(anyList(page)).toHaveCount(0)
    await settled(page)
    expect(await source(page)).toBe("First.\n\n\\<Drawing is how\n")
    expect(await page.evaluate(() => window.frameMessages.filter((message) => message.kind === "shortcut").length)).toBe(0)
    // Without the "<" it is a new start.
    await press(page, "Backspace", "<Drawing is how".length)
    await page.keyboard.type("<No")
    await expect(list(page)).toBeVisible()
  })

  test("a click on the typed line closes it like Escape", async ({ page }) => {
    await open(page)
    await newLine(page)
    await page.keyboard.type("<Dra")
    await expect(list(page)).toBeVisible()
    const line = (await editor(page).locator("> p", { hasText: "<Dra" }).boundingBox())!
    await page.mouse.click(line.x + line.width - 20, line.y + line.height / 2)
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.type("w")
    await expect.poll(() => blocks(page)).toEqual(["First.", "<Draw"])
    await expect(anyList(page)).toHaveCount(0)
  })

  test("plain Markdown, text before it, and other uses of < never open it", async ({ page }) => {
    await open(page, "First.\n", { format: "md" })
    await newLine(page)
    await page.keyboard.type("<Drawing")
    await expect.poll(() => blocks(page)).toEqual(["First.", "<Drawing"])
    await expect(anyList(page)).toHaveCount(0)
    await load(page, "First.\n", "mdx", "First.")
    await newLine(page)
    for (const text of ["a <Dra", "< b", "<3", "`<Dra", "<https:", "<a>", "<br>", "<note>", "</Note>", "<Note>x", '<Note x="1">']) {
      await page.keyboard.type(text)
      await expect.poll(() => blocks(page)).toEqual(["First.", text])
      expect(await anyList(page).count(), text).toBe(0)
      await press(page, "Backspace", text.length)
    }
  })

  test("a paste does not open it", async ({ page }) => {
    await open(page)
    await newLine(page)
    await paste(page, "<Drawing")
    await expect.poll(() => blocks(page)).toEqual(["First.", "<Drawing"])
    await expect(anyList(page)).toHaveCount(0)
  })

  test("nor does what Markdown drops from a paste, or a newer version arriving", async ({ page }) => {
    await open(page, "First.\n\nLast.\n")
    await newLine(page)
    // Markdown keeps no spaces at the start of a line, and a tag with no end is text.
    await paste(page, '  <Drawing src="art/flow.excalidraw"')
    const pasted = '<Drawing src="art/flow.excalidraw"'
    await expect.poll(() => blocks(page)).toEqual(["First.", pasted, "Last."])
    await expect(anyList(page)).toHaveCount(0)
    await settled(page)
    await page.evaluate(() => window.renderedHarness.edit(window.renderedHarness.source().replace("First.", "Theirs.")))
    await expect.poll(() => blocks(page)).toEqual(["Theirs.", pasted, "Last."])
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["Theirs.", pasted, "", "Last."])
  })

  test("ticking a task closes it for good", async ({ page }) => {
    await open(page, "- [ ] Task one\n\nFirst.\n\nLast.\n")
    await newLine(page)
    await page.keyboard.type("<No")
    await expect(list(page)).toBeVisible()
    await editor(page).getByRole("checkbox").click()
    await expect.poll(() => source(page)).toBe("- [x] Task one\n\nFirst.\n\n\\<No\n\nLast.\n")
    await expect(anyList(page)).toHaveCount(0)
  })

  test("a whole tag is its own component", async ({ page }) => {
    await open(page)
    await newLine(page)
    await page.keyboard.type("<Drawing />")
    await expect(rows(page)).toHaveCount(1)
    await page.keyboard.press("Enter")
    await expect(list(page, "Project drawings")).toBeVisible()
    await press(page, "Backspace", "<Drawing ".length)
    await page.keyboard.type("<Note>")
    await expect(rows(page)).toHaveCount(1)
    await page.keyboard.press("Enter")
    await expect.poll(() => source(page)).toBe("First.\n\n<Note>\n\nA useful detail.\n\n</Note>\n\n")
  })

  test("text typed right after Enter goes after the block", async ({ page }) => {
    await open(page, "First.\n\nLast.\n")
    await newLine(page)
    await page.keyboard.type("<No")
    await expect(list(page)).toBeVisible()
    await page.keyboard.press("Enter")
    await page.keyboard.type("hello there")
    await expect.poll(() => source(page)).toBe("First.\n\n<Note>\n\nA useful detail.\n\n</Note>\n\nhello there\n\nLast.\n")
  })

  test("no match closes it, Backspace brings it back, and a click inserts", async ({ page }) => {
    await open(page)
    await newLine(page)
    await page.keyboard.type("<Drwa")
    await expect.poll(() => blocks(page)).toEqual(["First.", "<Drwa"])
    await expect(anyList(page)).toHaveCount(0)
    await press(page, "Backspace", 2)
    await expect(list(page)).toBeVisible()
    await page.keyboard.type('awing src="art/s')
    await expect(rows(page, "Project drawings")).toHaveText(["art/sketch.excalidraw"])
    await rows(page, "Project drawings").click()
    await expect.poll(() => source(page)).toBe('First.\n\n<Drawing src="art/sketch.excalidraw" />\n\n')
    await expect(editor(page)).toBeFocused()
  })

  test("it closes when the caret moves, and coming back does not open it", async ({ page }) => {
    await open(page, "First.\n\nLast.\n")
    await newLine(page)
    await page.keyboard.type("<No")
    await expect(list(page)).toBeVisible()
    await page.keyboard.press("ArrowLeft")
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.press("ArrowRight")
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.type("t")
    await expect(list(page)).toBeVisible()
    // It covers the line below, so leave for the one above.
    await clickAt(page, "First.", 2)
    await expect(anyList(page)).toHaveCount(0)
    await settled(page)
    expect(await source(page)).toBe("First.\n\n\\<Not\n\nLast.\n")
  })

  test("a screen reader hears it open and follows the active row", async ({ page }) => {
    await open(page)
    await newLine(page)
    const attributes = () => editor(page).evaluate((dom) =>
      ["aria-haspopup", "aria-autocomplete", "aria-controls", "aria-activedescendant"].map((name) => dom.getAttribute(name)))
    const status = frame(page).locator(".component-popup-status")
    // Already there, empty: a change to it is what gets read out.
    await expect(status).toHaveText("")
    await page.keyboard.type("<")
    await expect(status).toHaveText(/^\d+ choices\. Tab or Enter to insert, Esc to keep typing\.$/)
    await page.keyboard.type("d")
    await expect(rows(page)).toHaveCount(3)
    expect(await attributes()).toEqual(["listbox", "list", "component-popup-list", "component-popup-0"])
    await page.keyboard.press("ArrowUp")
    expect(await active(page)).toBe("Drawing")
    await expect(list(page).getByRole("option", { selected: true })).toHaveText(/^Drawing/)
    await page.keyboard.press("Escape")
    expect(await attributes()).toEqual([null, null, null, null])
    await expect(status).toHaveText("")
  })

  test("axe finds nothing in either list, or with no files, in light and dark", async ({ page }) => {
    const many = Array.from({ length: 180 }, (_, i) => `art/drawing-${String(i).padStart(3, "0")}.excalidraw`)
    await open(page, "First.\n", { files: many })
    await newLine(page)
    const violations = async () => (await new AxeBuilder({ page }).analyze()).violations.map(({ id }) => id)
    for (const scheme of ["light", "dark"] as const) {
      await page.evaluate((scheme) => window.renderedHarness.appearance("supabase-green", scheme), scheme)
      await page.keyboard.type("<")
      await expect(list(page)).toBeVisible()
      expect(await violations(), scheme).toEqual([])
      await page.keyboard.type("Drawing ")
      await expect(frame(page).getByText("100 of 180. Keep typing to narrow the list.")).toBeVisible()
      expect(await violations(), scheme).toEqual([])
      await press(page, "Backspace", "<Drawing ".length)
      await page.keyboard.type("<Diagram ")
      await expect(frame(page).locator(".component-popup").getByText("No diagrams to choose from.")).toBeVisible()
      expect(await violations(), scheme).toEqual([])
      await press(page, "Backspace", "<Diagram ".length)
    }
  })

  test("near the bottom it opens above the line, stays there as it narrows, and follows scrolling", async ({ page }) => {
    await open(page, "First.\n\n" + Array.from({ length: 40 }, (_, i) => `Line ${i}.`).join("\n\n") + "\n")
    await newLine(page, "Line 39.")
    await page.keyboard.type("<c")
    await expect(list(page)).toBeVisible()
    const first = await boxes(page)
    expect(first.popup.bottom).toBeLessThanOrEqual(first.line.top)
    await page.keyboard.type("a")
    expect((await boxes(page)).popup.bottom).toBe(first.popup.bottom)
    const gap = first.line.top - first.popup.bottom
    await editor(page).evaluate(() => document.scrollingElement!.scrollBy(0, -50))
    await expect.poll(async () => (await boxes(page)).line.top).toBeCloseTo(first.line.top + 50, 0)
    await expect.poll(async () => { const { line, popup } = await boxes(page); return line.top - popup.bottom }).toBeCloseTo(gap, 0)
    // Scrolled out of sight, its line takes it along.
    await editor(page).evaluate(() => document.scrollingElement!.scrollTo(0, 0))
    await expect(anyList(page)).toHaveCount(0)
  })

  test("it changes sides as the page scrolls, and closes when its line leaves the frame", async ({ page }) => {
    await open(page, "First.\n\n" + Array.from({ length: 60 }, (_, i) => `Line ${i}.`).join("\n\n") + "\n")
    await newLine(page, "Line 30.")
    const lineTo = (top: number) => editor(page).evaluate((dom, top) => {
      const line = [...dom.children].find((block) => block.textContent === "Line 30.")!
      document.scrollingElement!.scrollBy(0, line.getBoundingClientRect().top - (top < 0 ? innerHeight + top : top))
    }, top)
    await lineTo(60)
    await page.keyboard.type("<")
    await placed(page, "below")
    await lineTo(-110)
    await placed(page, "above")
    await lineTo(60)
    await placed(page, "below")
    await lineTo(-110)
    await placed(page, "above")
    // The window shrinks and leaves its line outside.
    await page.setViewportSize({ width: 1280, height: 320 })
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.press("Enter")
    await expect.poll(async () => (await blocks(page)).slice(30, 35)).toEqual(["Line 29.", "Line 30.", "<", "", "Line 31."])
  })

  test("short of room it scrolls to its last row, by key and by scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 300 })
    await open(page)
    await newLine(page)
    await page.keyboard.type("<")
    await expect(list(page)).toBeVisible()
    const lastRowShows = () => list(page).evaluate((box) => {
      const last = box.lastElementChild!.getBoundingClientRect(), inside = box.getBoundingClientRect()
      return last.bottom <= inside.bottom + 1 && inside.bottom <= innerHeight
    })
    await page.keyboard.press("ArrowUp")
    // Placing the list again on its own scrolling would move it back.
    await page.waitForTimeout(200)
    expect(await lastRowShows()).toBe(true)
    await page.keyboard.press("ArrowDown")
    await list(page).evaluate((box) => { box.scrollTop = box.scrollHeight })
    await page.waitForTimeout(200)
    expect(await lastRowShows()).toBe(true)
  })

  test("a typed line that wraps stays readable above it", async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 720 })
    await open(page, "First.\n", { files: ["notes/a folder with quite a long name/and another inside it/the drawing.excalidraw"] })
    await newLine(page)
    await page.keyboard.type("<Drawing notes/a folder with quite a long name/and another")
    await expect(list(page, "Project drawings")).toBeVisible()
    const { line, popup } = await boxes(page)
    expect(line.bottom - line.top).toBeGreaterThan(40)
    expect(popup.top).toBeGreaterThanOrEqual(line.bottom)
  })

  test("someone else's change above keeps it open on its line", async ({ page }) => {
    await open(page, "First.\n\nLast.\n")
    await newLine(page)
    await page.keyboard.type("<Dra")
    await expect(list(page)).toBeVisible()
    await settled(page)
    await page.evaluate(() => window.renderedHarness.edit(window.renderedHarness.source().replace("First.", "Theirs.\n\nFirst.")))
    await expect.poll(() => blocks(page)).toEqual(["Theirs.", "First.", "<Dra", "Last."])
    await expect(list(page)).toBeVisible()
    const { line, popup } = await boxes(page)
    expect(popup.top).toBeGreaterThanOrEqual(line.bottom)
    await page.keyboard.press("Tab")
    await page.keyboard.press("Enter")
    await expect.poll(() => source(page)).toBe('Theirs.\n\nFirst.\n\n<Drawing src="art/flow.excalidraw" />\n\n\n\nLast.\n')
  })

  test("a file deleted meanwhile is refused, and the typed text and caret stay", async ({ page }) => {
    await open(page)
    await newLine(page)
    await page.keyboard.type("<Drawing fl")
    await expect(rows(page, "Project drawings")).toHaveText(["art/flow.excalidraw", "maps/flow chart.excalidraw.md"])
    await settled(page)
    await page.evaluate(() => window.renderedHarness.setResourcePaths([]))
    await page.keyboard.press("Enter")
    await expect(page.getByText("Edit not applied")).toBeVisible()
    await expect(anyList(page)).toHaveCount(0)
    expect(await blocks(page)).toEqual(["First.", "<Drawing fl"])
    await page.keyboard.type("oor")
    await expect.poll(() => source(page)).toBe("First.\n\n\\<Drawing floor\n")
  })

  test("a short drawing list keeps its highlighted row visible when files arrive", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 360 })
    await open(page)
    const files = Array.from({ length: 8 }, (_, i) => "art/" + i + ".excalidraw")
    await page.evaluate(files => window.renderedHarness.setResourcePaths(files, true), files)
    await newLine(page)
    await page.keyboard.type("<Drawing ")
    await expect(rows(page, "Project drawings")).toHaveCount(8)
    for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowDown")
    await expect.poll(() => active(page)).toBe(files[7])
    await page.evaluate(files => window.renderedHarness.setResourcePaths([...files, "art/8.excalidraw"]), files)
    await expect(rows(page, "Project drawings")).toHaveCount(9)
    expect(await active(page)).toBe(files[7])
    const visible = await rows(page, "Project drawings").nth(7).evaluate(row =>
      row.getBoundingClientRect().bottom <= row.parentElement!.getBoundingClientRect().bottom + 1)
    expect(visible).toBe(true)
  })

  test("files that are still loading are said to be, and fill the open list when they come", async ({ page }) => {
    await open(page)
    await page.evaluate(() => window.renderedHarness.setResourcePaths([], true))
    await newLine(page)
    await page.keyboard.type("<Drawing art")
    const note = frame(page).locator(".component-popup-note"), status = frame(page).locator(".component-popup-status")
    await expect(note).toHaveText("The project's files have not all loaded yet.")
    await expect(status).toHaveText("The project's files have not all loaded yet.")
    await page.evaluate(() => window.renderedHarness.setResourcePaths(["art/sketch.excalidraw", "art/tree.excalidraw"], true))
    await expect(rows(page, "Project drawings")).toHaveText(["art/sketch.excalidraw", "art/tree.excalidraw"])
    await expect(status).toHaveText("2 choices. The project's files have not all loaded yet.")
    await page.keyboard.press("ArrowDown")
    await page.evaluate((files) => window.renderedHarness.setResourcePaths([...files, "art/tree.excalidraw"]), FILES)
    await expect(rows(page, "Project drawings")).toHaveText(["art/flow.excalidraw", "art/sketch.excalidraw", "art/tree.excalidraw", "maps/flow chart.excalidraw.md"])
    // The row chosen so far stays chosen.
    expect(await active(page)).toBe("art/tree.excalidraw")
    await expect(note).toHaveText("Tab or Enter to insert, Esc to keep typing")
    await expect(status).toHaveText("4 choices.")
    await page.keyboard.press("Enter")
    await expect.poll(() => source(page)).toBe('First.\n\n<Drawing src="art/tree.excalidraw" />\n\n')
  })

  test("an input method's Enter is its own", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "composes over CDP")
    await open(page)
    await newLine(page)
    await page.keyboard.type("<")
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Input.imeSetComposition", { text: "no", selectionStart: 2, selectionEnd: 2 })
    await expect(rows(page).first()).toContainText("Note")
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 })
    await expect(list(page)).toBeVisible()
    await cdp.send("Input.insertText", { text: "no" })
    await expect(list(page)).toBeVisible()
    await page.keyboard.press("Enter")
    await expect.poll(() => source(page)).toBe("First.\n\n<Note>\n\nA useful detail.\n\n</Note>\n\n")
  })

  test("an embedded note's frame grows to hold it, and shrinks back", async ({ page }) => {
    await openHarness(page)
    await page.evaluate(() => {
      window.renderedHarness.setEmbeddedDocuments({ "notes/child.mdx": "Child text.\n" })
      window.renderedHarness.load('Above.\n\n<Document src="notes/child.mdx" title="Child" />\n\nBelow.\n', "mdx")
    })
    const child = frame(page).frameLocator("iframe"), height = () => child.locator("body").evaluate(() => innerHeight)
    await child.getByText("Child text.").click()
    await press(page, "End")
    await press(page, "Enter")
    await page.keyboard.type("<")
    await expect(child.getByRole("listbox", { name: "Components" })).toBeVisible()
    await expect(child.getByRole("option").nth(5)).toBeInViewport({ ratio: 1 })
    const tall = await height()
    await page.keyboard.press("Escape")
    await expect.poll(height).toBeLessThan(tall)
  })

  test("a slow click under an embedded note lands while its list closes", async ({ page }) => {
    await openHarness(page)
    await page.evaluate(() => {
      window.renderedHarness.setEmbeddedDocuments({ "notes/child.mdx": "Child text.\n" })
      window.renderedHarness.load('Above.\n\n<Document src="notes/child.mdx" title="Child" />\n\n- [ ] Task below\n', "mdx")
    })
    const child = frame(page).frameLocator("iframe"), height = () => child.locator("body").evaluate(() => innerHeight)
    await child.getByText("Child text.").click()
    await press(page, "End")
    await press(page, "Enter")
    await page.keyboard.type("<")
    await expect(child.getByRole("option").nth(5)).toBeInViewport({ ratio: 1 })
    const tall = await height(), task = editor(page).first().getByRole("checkbox")
    await task.click({ delay: 300 })
    await expect(child.getByRole("listbox")).toHaveCount(0)
    await expect(task).toBeChecked()
    await expect.poll(height).toBeLessThan(tall)
  })
})

test.describe("in the app", () => {
  test.describe.configure({ timeout: 60_000 })

  const scene = JSON.stringify({
    type: "excalidraw", version: 2, appState: {}, files: {},
    elements: [{
      id: "box", type: "rectangle", x: 0, y: 0, width: 120, height: 60, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent",
      fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0",
      roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
    }],
  })
  // flow.excalidraw is flow.d2's own drawing, which nobody chooses.
  const FILES = { "art/sketch.excalidraw": scene, "flow.d2": "a -> b\n", "flow.excalidraw": scene, "notes/other.mdx": "Other.\n" }

  async function open(page: Page, text: string, files: Record<string, string> = FILES, before: () => Promise<unknown> = async () => {}) {
    const fake = await fakeSupabase(page), id = crypto.randomUUID(), remote = fake.server.remote(person.id)
    await remote.createProject(id, "Notes")
    await remote.saveFiles(id, crypto.randomUUID(), Object.entries({ "a.mdx": text, ...files }).map(([path, content]) => ({ op: "put" as const, path, content })))
    await signedIn(page)
    await before()
    await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
    await showView(page, "Rendered")
    await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 30_000 })
    return {
      /** Save, then what the project holds. */
      async saves(content: string) {
        await page.getByRole("button", { name: "File actions", exact: true }).click()
        await page.getByRole("menuitem", { name: "Save", exact: true }).click()
        await expect.poll(() => fake.server.content(id, "a.mdx")).toBe(content)
      },
    }
  }

  test("a drawing shows, one undo returns the typed text, and it saves", async ({ page }) => {
    const { saves } = await open(page, "First.\n\nLast.\n")
    await newLine(page)
    await page.keyboard.type("<Dra")
    await page.keyboard.press("Tab")
    await expect(rows(page, "Project drawings")).toHaveText(["art/sketch.excalidraw"])
    await page.keyboard.type("sk")
    await page.keyboard.press("Enter")
    await expect(frame(page).locator('[data-resource-pixels="art/sketch.excalidraw"] svg')).toBeVisible({ timeout: 30_000 })
    const inserted = ["First.", "component", "", "Last."], typed = ["First.", "<Drawing sk", "Last."]
    await expect.poll(() => blocks(page)).toEqual(inserted)
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => blocks(page)).toEqual(typed)
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await expect.poll(() => blocks(page)).toEqual(inserted)
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => blocks(page)).toEqual(typed)
    // The caret is after the typed text, and typing there opens the list.
    await page.keyboard.type("e")
    await expect(rows(page, "Project drawings")).toHaveText(["art/sketch.excalidraw"])
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(inserted)
    await page.keyboard.type("Then this.")
    await saves('First.\n\n<Drawing src="art/sketch.excalidraw" />\n\nThen this.\n\nLast.\n')
  })

  test("redo of a Note opens the line before the following paragraph", async ({ page }) => {
    await open(page, "First.\n\nLast.\n")
    await showView(page, "Split")
    await newLine(page)
    await page.keyboard.type("<Note")
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", "", "Last."])
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => blocks(page)).toEqual(["First.", "<Note", "Last."])
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", "", "Last."])
    await page.keyboard.type("hello")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", "hello", "Last."])
  })

  test("undo goes on to the note as it was", async ({ page }) => {
    await open(page, "First.\n")
    await newLine(page)
    await page.keyboard.type("<No")
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", ""])
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => blocks(page)).toEqual(["First.", "<No"])
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => blocks(page)).toEqual(["First.", ""])
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => blocks(page)).toEqual(["First."])
  })

  test("on the last line of a saved note typing goes on, and each undo takes back one thing", async ({ page }) => {
    const { saves } = await open(page, "First.\n\nLast.\n")
    await clickAt(page, "Last.", 2)
    await press(page, "End")
    await press(page, "Shift+ArrowLeft", "Last.".length)
    await page.keyboard.type("<No")
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", ""])
    await page.keyboard.type("hello")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", "hello"])
    for (const before of [["First.", "component", ""], ["First.", "<No"], ["First.", "Last."]]) {
      await page.keyboard.press("ControlOrMeta+z")
      await expect.poll(() => blocks(page)).toEqual(before)
    }
    for (const after of [["First.", "<No"], ["First.", "component", ""], ["First.", "component", "hello"]]) {
      await page.keyboard.press("ControlOrMeta+Shift+z")
      await expect.poll(() => blocks(page)).toEqual(after)
    }
    await saves("First.\n\n<Note>\n\nA useful detail.\n\n</Note>\n\nhello")
  })

  /**
   * Lets a test hold back the app's answers: from the one that makes the text editable again on, or from the new document on.
   * A live note's text stays editable, so there every answer is held.
   */
  async function holdAnswers(page: Page, from: "editable" | "document") {
    await page.addInitScript(({ from, live }) => {
      const post = MessagePort.prototype.postMessage
      const answers = { hold: false, closed: live, held: [] as (() => void)[] }
      Object.assign(window, { answers })
      MessagePort.prototype.postMessage = function (this: MessagePort, ...args: [unknown]) {
        const data = args[0] as { kind?: string; readOnly?: boolean } | null
        const send = () => post.apply(this, args)
        if (!answers.hold || !data?.kind?.startsWith("render")) return send()
        if (data.readOnly) answers.closed = true
        if (answers.closed && (answers.held.length || (from === "document" ? data.kind === "render" : !data.readOnly))) answers.held.push(send)
        else send()
      } as typeof post
    }, { from, live: liveEverywhere !== false })
    return {
      hold: () => page.evaluate(() => { (window as unknown as { answers: { hold: boolean } }).answers.hold = true }),
      holding: () => page.evaluate(() => (window as unknown as { answers: { held: unknown[] } }).answers.held.length > 0),
      release: () => page.evaluate(() => {
        const { answers } = window as unknown as { answers: { hold: boolean; held: (() => void)[] } }
        answers.hold = false
        for (const send of answers.held.splice(0)) send()
      }),
    }
  }

  test("keys pressed while the text cannot be edited yet are typed after the component", async ({ page }) => {
    const answers = await holdAnswers(page, "editable")
    const { saves } = await open(page, "First.\n\nLast.\n")
    await newLine(page)
    await page.keyboard.type("<Counter")
    await expect(list(page)).toBeVisible()
    await answers.hold()
    await page.keyboard.press("Enter")
    if (liveEverywhere) await expect.poll(answers.holding).toBe(true)
    else await expect(editor(page)).toHaveAttribute("contenteditable", "false")
    await page.keyboard.type("one twp")
    await page.keyboard.press("Backspace")
    await page.keyboard.type("o")
    await page.keyboard.press("Enter")
    await page.keyboard.type("three")
    await answers.release()
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", "one two", "three", "Last."])
    await page.keyboard.type(" and on")
    await saves("First.\n\n<Counter initial={3} step={1} />\n\none two\n\nthree and on\n\nLast.\n")
  })

  test("keys pressed while a typed code fence becomes a code block go in the code", async ({ page }) => {
    const answers = await holdAnswers(page, "editable")
    // The project's own component in the note is checked again.
    const { saves } = await open(page, "First.\n\n<Counter initial={3} step={1} />\n\nLast.\n")
    const code = frame(page).getByRole("textbox", { name: "Edit js code" })
    await newLine(page)
    await page.keyboard.type("```js")
    await answers.hold()
    await page.keyboard.press("Enter")
    if (liveEverywhere) await expect.poll(answers.holding).toBe(true)
    else await expect(editor(page)).toHaveAttribute("contenteditable", "false")
    await page.keyboard.type("let a = 12")
    await page.keyboard.press("Backspace")
    await page.keyboard.press("Enter")
    await page.keyboard.type("a++")
    await answers.release()
    await expect(code).toBeFocused()
    await expect(code).toHaveValue("let a = 1\na++")
    await page.keyboard.type(" // more")
    await expect(code).toHaveValue("let a = 1\na++ // more")
    await saves("First.\n\n```js\nlet a = 1\na++ // more\n```\n\n<Counter initial={3} step={1} />\n\nLast.\n")
  })

  test("text typed without a pause through a component and a code block keeps every letter", async ({ page }) => {
    const { saves } = await open(page, "First.\n\n<Counter initial={3} step={1} />\n\nLast.\n")
    const letters = "0123456789abcdefghijklmnopqrstuvwxyz"
    await newLine(page)
    await page.keyboard.type("<Counter")
    await expect(list(page)).toBeVisible()
    await page.keyboard.press("Enter")
    await page.keyboard.type(letters, { delay: 10 })
    await page.keyboard.press("Enter")
    await page.keyboard.type("```js")
    await page.keyboard.press("Enter")
    await page.keyboard.type(letters, { delay: 10 })
    await expect(frame(page).getByRole("textbox", { name: "Edit js code" })).toHaveValue(letters)
    const counter = "<Counter initial={3} step={1} />"
    await saves(`First.\n\n${counter}\n\n${letters}\n\n\`\`\`js\n${letters}\n\`\`\`\n\n${counter}\n\nLast.\n`)
  })

  test("keys pressed once the text can be edited again, before the component shows, are typed after it", async ({ page }) => {
    const answers = await holdAnswers(page, "document")
    const { saves } = await open(page, "First.\n\nLast.\n")
    await newLine(page)
    await page.keyboard.type("<Counter")
    await expect(list(page)).toBeVisible()
    await answers.hold()
    await page.keyboard.press("Enter")
    await expect.poll(answers.holding).toBe(true)
    await expect(editor(page)).toHaveAttribute("contenteditable", "true")
    await page.keyboard.type("one twp")
    await page.keyboard.press("Backspace")
    await page.keyboard.type("o")
    await answers.release()
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", "one two", "Last."])
    await page.keyboard.type(" and on")
    await saves("First.\n\n<Counter initial={3} step={1} />\n\none two and on\n\nLast.\n")
  })

  test("in a note with Windows line breaks no empty line is left above the component", async ({ page }) => {
    const { saves } = await open(page, "First.\r\n\r\nLast.\r\n")
    await newLine(page, "Last.")
    await page.keyboard.type("<No")
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["First.", "Last.", "component", ""])
    await saves("First.\r\n\r\nLast.\r\n\r\n<Note>\r\n\r\nA useful detail.\r\n\r\n</Note>\r\n\r\n")
  })

  test("files with a percent sign in their path go in and show", async ({ page }) => {
    await open(page, "First.\n", { "art/50% off.excalidraw": scene, "100%25 cover.d2": "a -> b\n" })
    await newLine(page)
    for (const [typed, path] of [["<Drawing 50", "art/50% off.excalidraw"], ["<Diagram 100", "100%25 cover.d2"]]) {
      await page.keyboard.type(typed)
      await expect(rows(page, typed.startsWith("<Dr") ? "Project drawings" : "Project diagrams")).toHaveText([path])
      await page.keyboard.press("Enter")
      await expect(frame(page).locator(`[data-resource-pixels="${path}"] svg`)).toBeVisible({ timeout: 30_000 })
    }
  })

  test("a project's first download fills the open list as its files arrive", async ({ page }) => {
    let release = () => {}
    const blocked = new Promise<void>((resolve) => { release = resolve })
    await open(page, "First.\n", FILES, () => page.route(`${SUPABASE}/rest/v1/project_files?**`, async (route) => {
      if (route.request().method() === "GET" && !new URL(route.request().url()).searchParams.has("path")) await blocked
      await route.fallback()
    }))
    await newLine(page)
    await page.keyboard.type("<Drawing sk")
    await expect(frame(page).locator(".component-popup-note")).toHaveText("The project's files have not all loaded yet.")
    release()
    await expect(rows(page, "Project drawings")).toHaveText(["art/sketch.excalidraw"])
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", ""])
  })

  test("a diagram and a document, without the drawing a diagram makes", async ({ page }) => {
    const { saves } = await open(page, "First.\n")
    await newLine(page)
    await page.keyboard.type("<diagram ")
    await expect(rows(page, "Project diagrams")).toHaveText(["flow.d2"])
    await page.keyboard.press("Enter")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", ""])
    await page.keyboard.type("<doc")
    await page.keyboard.press("Tab")
    await expect(rows(page, "Project documents")).toHaveText(["notes/other.mdx"])
    await page.keyboard.press("Tab")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", "component", ""])
    await saves('First.\n\n<Diagram src="flow.d2" />\n\n<Document src="notes/other.mdx" defaultCollapsed />\n\n')
  })

  test("the note's own components and the ones it imports are listed", async ({ page }) => {
    const note = 'import { ReleaseCard } from "workspace:components/card.mdx"\n\nexport const Greeting = ({ name }) => <p>Hello, {name}!</p>\n\nFirst.\n\nLast.\n'
    const card = 'export const metadata = { ReleaseCard: { title: "Release card" } }\n\nexport const ReleaseCard = ({ title = "Review" }) => <section><h3>{title}</h3></section>\n'
    await open(page, note, { "components/card.mdx": card })
    await newLine(page)
    for (const [typed, name, after] of [["<gree", "Greeting", ["component", ""]], ["<rel", "ReleaseCard", ["component", "component", ""]]] as const) {
      await page.keyboard.type(typed)
      await expect(rows(page).first()).toContainText(name)
      await page.keyboard.press("Tab")
      await expect.poll(() => blocks(page)).toEqual(["First.", ...after, "Last."])
    }
  })

  test("while suggesting, components go in and files are not offered", async ({ page }) => {
    await open(page, "First.\n")
    await page.getByRole("button", { name: "File actions", exact: true }).click()
    await page.getByRole("menuitem", { name: "Suggest changes", exact: true }).click()
    await expect(page.locator('[aria-label="Suggestions"]')).toBeVisible()
    await showView(page, "Rendered")
    await expect(editor(page)).toHaveAttribute("contenteditable", "true")
    await newLine(page)
    await page.keyboard.type("<Drawing ")
    await expect(frame(page).locator(".component-popup").getByText("No drawings to choose from.")).toBeVisible()
    await press(page, "Backspace", "<Drawing ".length)
    await page.keyboard.type("<No")
    await page.keyboard.press("Tab")
    await expect.poll(() => blocks(page)).toEqual(["First.", "component", ""])
  })

  test("a viewer is offered nothing", async ({ page }) => {
    const server = new FakeProjectServer(), id = crypto.randomUUID()
    const owner = server.remote("5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f")
    await owner.createProject(id, "Their notes")
    await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.mdx", content: "First.\n" }])
    server.share(id, person.id, "viewer")
    await fakeSupabase(page, { server })
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
    await showView(page, "Rendered")
    await expect(editor(page)).toHaveAttribute("contenteditable", "false", { timeout: 30_000 })
    await frame(page).getByText("First.").click()
    await page.keyboard.type("<Dra")
    await expect(anyList(page)).toHaveCount(0)
    expect(await blocks(page)).toEqual(["First."])
  })

  test("a drawing goes in the middle of a note by touch, and the keyboard stays", { tag: "@mobile-parity" }, async ({ page, hasTouch }) => {
    const tap = (target: Locator, options?: { position: { x: number; y: number } }) => hasTouch ? target.tap(options) : target.click(options)
    await open(page, Array.from({ length: 14 }, (_, i) => `Line ${i}.`).join("\n\n") + "\n")
    const line = frame(page).getByText("Line 10.", { exact: true })
    await line.scrollIntoViewIfNeeded()
    // Past the end of the text, so the caret goes after it.
    await tap(line, { position: { x: 200, y: 8 } })
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press("Enter")
    await page.keyboard.type("<dra")
    await expect(list(page)).toBeVisible()
    if (hasTouch) {
      // Above the line, out of the on-screen keyboard's way.
      const { popup, line } = await boxes(page)
      expect(popup.bottom).toBeLessThanOrEqual(line.top)
    }
    // A phone has no Escape: a tap on the typed line closes it.
    await tap(editor(page).locator("> p", { hasText: "<dra" }), { position: { x: 200, y: 8 } })
    await expect(anyList(page)).toHaveCount(0)
    await expect(editor(page)).toBeFocused()
    await press(page, "Backspace", "<dra".length)
    await page.keyboard.type("<dra")
    await tap(rows(page).filter({ hasText: /^Drawing/ }))
    await expect(list(page, "Project drawings")).toBeVisible()
    await expect(editor(page)).toBeFocused()
    await tap(rows(page, "Project drawings").filter({ hasText: "art/sketch.excalidraw" }))
    await expect(frame(page).locator('[data-resource-pixels="art/sketch.excalidraw"] svg')).toBeVisible({ timeout: 30_000 })
    await page.keyboard.type("more")
    await expect.poll(async () => (await blocks(page)).slice(9, 14)).toEqual(["Line 9.", "Line 10.", "component", "more", "Line 11."])
  })

  test("on a phone held sideways with its keyboard up it stays inside the frame", { tag: "@mobile-parity" }, async ({ page, hasTouch }) => {
    await open(page, Array.from({ length: 14 }, (_, i) => `Line ${i}.`).join("\n\n") + "\n")
    const line = frame(page).getByText("Line 6.", { exact: true })
    await line.scrollIntoViewIfNeeded()
    if (hasTouch) await line.tap({ position: { x: 200, y: 8 } })
    else await line.click({ position: { x: 200, y: 8 } })
    await expect(editor(page)).toBeFocused()
    await page.setViewportSize({ width: 863, height: 240 })
    await page.keyboard.press("Enter")
    await page.keyboard.type("<")
    await expect(list(page)).toBeVisible()
    await expect.poll(async () => { const { popup, frame } = await boxes(page); return popup.top >= 0 && popup.bottom <= frame && popup.bottom - popup.top > 60 }).toBe(true)
    // With no room for one row on either side it does not open, and Enter makes a new line.
    await page.setViewportSize({ width: 863, height: 120 })
    await page.keyboard.press("Backspace")
    await expect(anyList(page)).toHaveCount(0)
    await editor(page).evaluate((dom) => {
      const { top, bottom } = [...dom.children].find((block) => !block.textContent)!.getBoundingClientRect()
      document.scrollingElement!.scrollBy({ top: (top + bottom - innerHeight) / 2, behavior: "instant" })
    })
    await page.keyboard.type("<")
    await expect.poll(async () => (await blocks(page)).slice(6, 9)).toEqual(["Line 6.", "<", "Line 7."])
    await expect(anyList(page)).toHaveCount(0)
    await page.keyboard.press("Enter")
    await expect.poll(async () => (await blocks(page)).slice(6, 10)).toEqual(["Line 6.", "<", "", "Line 7."])
  })
})
