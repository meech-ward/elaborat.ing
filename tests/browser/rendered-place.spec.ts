import { expect, test, type Locator, type Page } from "./fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Switching a note between Rendered and Source keeps the person's place: the
// caret or the selection in one view is where the other opens, in view and
// with the keyboard, and with neither, the text at the top of one is what the
// other shows. On a phone the views are switched from the "..." menu. A link to
// a heading of another file opens it at that heading, in the view it has.

test.describe.configure({ timeout: 60_000 })

const FRAME = 'iframe[title="Isolated document preview"]'
const PATH = "notes/long.md"
const line = (n: number) => `Paragraph ${n} of a long note, with enough words in it to wrap on a phone.`
const NOTE = `# A long note\n\n${Array.from({ length: 60 }, (_, index) => line(index + 1)).join("\n\n")}\n`

const projectUrl = (id: string, path?: string) => new URL(`projects/${id}${path ? `/${path}` : ""}`, APP_URL).href
const frameOf = (page: Page) => page.frameLocator(FRAME)
// The heading comes first, so paragraph n is the nth paragraph element.
const paragraph = (page: Page, n: number) => frameOf(page).locator("p").nth(n - 1)
const sourceEditor = (page: Page) => page.locator(".monaco-editor:visible, .touch-source:visible .cm-editor")
// A line of the source editor starting paragraph n (the editor draws spaces as no-break spaces).
const sourceLine = (page: Page, n: number) => sourceEditor(page).locator(".view-line, .cm-line").filter({ hasText: new RegExp(`^Paragraph\\s${n}\\s`) })

async function openNote(page: Page, others: Record<string, string> = {}): Promise<{ fake: FakeSupabase; id: string }> {
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries({ ...others, [PATH]: NOTE }).map(([path, content]) => ({ op: "put" as const, path, content })))
  await signedIn(page)
  await page.goto(projectUrl(id, PATH))
  await expect(page.getByRole("tabpanel", { name: PATH })).toBeVisible({ timeout: 15_000 })
  await showView(page, "Rendered")
  await expect(paragraph(page, 60)).toHaveText(line(60))
  return { fake, id }
}

/** Whether a line of the source editor shows `text` wholly inside the editor. */
const sourceShows = (page: Page, text: string) =>
  sourceEditor(page).evaluate((editor, text) => {
    const box = editor.getBoundingClientRect()
    return [...editor.querySelectorAll(".view-line, .cm-line")].some((row) => {
      const at = row.getBoundingClientRect()
      return (row.textContent ?? "").replaceAll(" ", " ").includes(text) && at.top >= box.top && at.bottom <= box.bottom
    })
  }, text)

/** Whether an element in the rendered note is wholly in the frame's view. */
const inFrameView = (element: Locator) =>
  element.evaluate((node) => {
    const at = node.getBoundingClientRect()
    return at.top >= 0 && at.bottom <= document.documentElement.clientHeight
  })

/** The number of the first paragraph wholly in view in the rendered note. */
const firstParagraphInFrame = (page: Page) =>
  frameOf(page)
    .locator(":root")
    .evaluate(() => {
      const shown = [...document.querySelectorAll("p")].find((node) => node.getBoundingClientRect().top >= 0)
      return Number(/^Paragraph (\d+) /.exec(shown?.textContent ?? "")?.[1])
    })

/** The number of the first paragraph whose first line is wholly in view in the source editor. */
const firstParagraphInSource = (page: Page) =>
  sourceEditor(page).evaluate((editor) => {
    const top = editor.getBoundingClientRect().top
    const starts = [...editor.querySelectorAll(".view-line, .cm-line")]
      .map((row) => ({ top: row.getBoundingClientRect().top, text: (row.textContent ?? "").replaceAll(" ", " ") }))
      .filter((row) => row.top >= top && /^Paragraph \d+ /.test(row.text))
      .sort((a, b) => a.top - b.top)
    return Number(/^Paragraph (\d+) /.exec(starts[0]?.text ?? "")?.[1])
  })

/** Put the rendered note's caret at the start of paragraph n, then `right` characters on. */
async function caretInRendered(page: Page, n: number, right: number) {
  const deep = paragraph(page, n)
  await deep.scrollIntoViewIfNeeded()
  await deep.click({ position: { x: 2, y: 4 } })
  // On a Mac, Home scrolls the document away from the caret.
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home")
  for (let step = 0; step < right; step++) await page.keyboard.press("ArrowRight")
  await expect.poll(() => inFrameView(deep)).toBe(true)
}

/**
 * Scroll the source editor down with the wheel until `done`, a little at a
 * time: the editor moves Chromium's wheel events a fixed step each.
 */
async function scrollSource(page: Page, done: () => Promise<boolean>) {
  await sourceEditor(page).hover()
  for (let step = 0; step < 150 && !(await done()); step++) await page.mouse.wheel(0, 100)
  // Wheel input is applied on the compositor's next frame. Observe the
  // settled reading position before handing it to the other view.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  expect(await done()).toBe(true)
}

/** Scroll the source editor until paragraph n starts in view, and put the caret at its start, then `right` characters on. */
async function caretInSource(page: Page, n: number, right: number) {
  await enableSourceTyping(page)
  await scrollSource(page, () => sourceShows(page, `Paragraph ${n} of`))
  await sourceLine(page, n).click({ position: { x: 1, y: 4 } })
  for (let step = 0; step < right; step++) await page.keyboard.press("ArrowRight")
}

/** Save from the source editor, and the text the server then has. */
async function savedText(page: Page, fake: FakeSupabase, id: string) {
  await page.keyboard.press("ControlOrMeta+s")
  await quiet(fake, 1_500)
  return fake.server.content(id, PATH)
}

async function enableSourceTyping(page: Page) {
  await expect(sourceEditor(page)).toBeVisible()
  const edit = page.getByRole("button", { name: "Edit source", exact: true })
  if (await edit.isVisible()) await edit.click()
}

function journeys() {
  test("reading past an old caret keeps the visible passage when switching views", async ({ page }) => {
    const { fake, id } = await openNote(page)
    await caretInRendered(page, 1, 3)
    await page.keyboard.type("X")
    await expect(paragraph(page, 1)).toHaveText(line(1).replace("Par", "ParX"))
    await paragraph(page, 35).evaluate(el => el.scrollIntoView({ block: "start" }))
    await expect.poll(() => firstParagraphInFrame(page)).toBeGreaterThan(30)
    const visible = await firstParagraphInFrame(page)
    await showView(page, "Source")
    await expect.poll(() => sourceShows(page, `Paragraph ${visible} of`)).toBe(true)
    // The source view positions wrapped lines on the next frame. Wait for the
    // scroll event to reach the phone header before using its view switch.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect.poll(() => sourceShows(page, `Paragraph ${visible} of`)).toBe(true)
    await showView(page, "Rendered")
    await expect.poll(() => inFrameView(paragraph(page, visible))).toBe(true)
    await expect(paragraph(page, 1)).not.toBeInViewport()
    expect(await savedText(page, fake, id)).toBe(NOTE.replace("Par", "ParX"))
  })

  test("reading past an old source selection shows the new paragraph in Rendered", async ({ page }) => {
    await openNote(page)
    await showView(page, "Source")
    await caretInSource(page, 2, 4)
    await page.keyboard.press("Shift+ArrowRight")
    await scrollSource(page, async () => (await firstParagraphInSource(page)) > 28)
    const visible = await firstParagraphInSource(page)
    await showView(page, "Rendered")
    await expect.poll(() => inFrameView(paragraph(page, visible))).toBe(true)
    await expect(paragraph(page, 2)).not.toBeInViewport()
  })

  test("the caret in Rendered is where Source opens and explicit touch editing uses it", async ({ page }) => {
    const { fake, id } = await openNote(page)
    await caretInRendered(page, 45, "Paragraph ".length)

    await showView(page, "Source")
    await expect.poll(() => sourceShows(page, "Paragraph 45 of")).toBe(true)
    await enableSourceTyping(page)
    await page.keyboard.type("XYZ")
    expect(await savedText(page, fake, id)).toBe(NOTE.replace("Paragraph 45 ", "Paragraph XYZ45 "))
  })

  test("a selection in Rendered is selected in Source", async ({ page }) => {
    const { fake, id } = await openNote(page)
    await caretInRendered(page, 45, 0)
    for (let step = 0; step < "Paragraph".length; step++) await page.keyboard.press("Shift+ArrowRight")

    await showView(page, "Source")
    await expect.poll(() => sourceShows(page, "Paragraph 45 of")).toBe(true)
    await enableSourceTyping(page)
    await page.keyboard.type("Section")
    expect(await savedText(page, fake, id)).toBe(NOTE.replace("Paragraph 45 ", "Section 45 "))
  })

  test("with no caret in Rendered, Source shows the text that was at its top", async ({ page }) => {
    await openNote(page)
    await page.locator(FRAME).hover()
    await page.mouse.wheel(0, 1500)
    await expect.poll(() => firstParagraphInFrame(page)).toBeGreaterThan(10)
    await page.waitForTimeout(300)
    const top = await firstParagraphInFrame(page)

    await showView(page, "Source")
    await expect.poll(() => sourceShows(page, `Paragraph ${top} of`)).toBe(true)
  })

  test("the caret in Source is where Rendered opens: in view, with the keyboard", async ({ page }) => {
    await openNote(page)
    await showView(page, "Source")
    await caretInSource(page, 45, "Paragraph ".length)

    await showView(page, "Rendered")
    await expect(frameOf(page).getByRole("textbox", { name: "Rendered document" })).toBeFocused()
    await expect.poll(() => inFrameView(paragraph(page, 45))).toBe(true)
    await page.keyboard.type("XYZ")
    await expect(paragraph(page, 45)).toHaveText(line(45).replace("Paragraph ", "Paragraph XYZ"))
  })

  test("a selection in Source is selected in Rendered", async ({ page }) => {
    await openNote(page)
    await showView(page, "Source")
    await caretInSource(page, 45, 0)
    for (let step = 0; step < "Paragraph".length; step++) await page.keyboard.press("Shift+ArrowRight")

    await showView(page, "Rendered")
    await expect(frameOf(page).getByRole("textbox", { name: "Rendered document" })).toBeFocused()
    await expect.poll(() => inFrameView(paragraph(page, 45))).toBe(true)
    await page.keyboard.type("Section")
    await expect(paragraph(page, 45)).toHaveText(line(45).replace("Paragraph ", "Section "))
  })

  test("with no caret in Source, Rendered shows the text that was at its top", async ({ page }) => {
    await openNote(page)
    await showView(page, "Source")
    await scrollSource(page, async () => (await firstParagraphInSource(page)) > 30)
    const top = await firstParagraphInSource(page)
    await showView(page, "Rendered")
    await expect.poll(() => inFrameView(paragraph(page, top))).toBe(true)
  })
}

journeys()

// Every part has its paragraph under its heading, so the first paragraph in view says which part is at the top.
const PARTS = `# Parts\n\n${Array.from({ length: 60 }, (_, index) => `## Part ${index + 1}, *in words*\n\n${line(index + 1)}`).join("\n\n")}\n`
const linkTo = (part: number) => `[part ${part}](./parts.mdx#part-${part}-in-words)`
const LINKS = `# Links\n\n${linkTo(30)}, ${linkTo(12)} and [nowhere](parts.mdx#nowhere)\n`

const noteIn = (page: Page, path: string) => page.getByRole("tabpanel", { name: path }).frameLocator(FRAME)

/** Open a link of links.md with its actions, as a click and a tap both can. */
async function follow(page: Page, name: string) {
  const note = noteIn(page, "notes/links.md")
  await note.getByRole("link", { name, exact: true }).click()
  await note.getByRole("group", { name: "Link actions" }).getByRole("button", { name: "Open link" }).click()
}

test("a link to a heading of another file opens it there, in Source and in Rendered", async ({ page }) => {
  await openNote(page, { "notes/links.md": LINKS, "notes/parts.mdx": PARTS })
  const parts = page.getByRole("tab", { name: "notes/parts.mdx" })
  const shown = noteIn(page, "notes/parts.mdx")
  await page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: "notes/links.md", exact: true }).click()
  await showView(page, "Rendered")
  await follow(page, "part 30")
  // A note not opened before shows its source.
  await expect(parts).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => sourceShows(page, "## Part 30, *in words*"), { timeout: 15_000 }).toBe(true)
  expect(await firstParagraphInSource(page)).toBe(30)

  await showView(page, "Rendered")
  await expect(shown.getByRole("heading", { name: "Part 30, in words" })).toBeInViewport()
  const back = page.getByRole("tab", { name: "notes/links.md" })
  await back.click()
  await follow(page, "part 12")
  await expect(parts).toHaveAttribute("aria-selected", "true")
  const heading = shown.getByRole("heading", { name: "Part 12, in words" })
  const top = () => heading.evaluate((node) => node.getBoundingClientRect().top)
  await expect.poll(async () => (await top()) >= 0 && (await top()) < 60).toBe(true)

  // Shown again, it stays where the person went since.
  await page.locator(FRAME).filter({ visible: true }).hover()
  await page.mouse.wheel(0, 1500)
  await expect(heading).not.toBeInViewport()
  await back.click()
  await parts.click()
  await expect(shown.getByRole("heading", { name: "Parts" })).toBeAttached()
  await expect(heading).not.toBeInViewport()

  await back.click()
  await follow(page, "nowhere")
  await expect(page.getByText("There's no heading #nowhere in this note.").filter({ visible: true })).toBeVisible()
  await expect(parts).toHaveAttribute("aria-selected", "true")
})

// Split keeps the pane the person was in and adds the other one.
test.describe("the pane Split adds shows the text the other one is at", () => {
  test.use({ viewport: { width: 1400, height: 800 } })

  test("from Rendered, at its top or at its caret", async ({ page }) => {
    await openNote(page)
    await page.locator(FRAME).hover()
    await page.mouse.wheel(0, 1500)
    await expect.poll(() => firstParagraphInFrame(page)).toBeGreaterThan(10)
    await page.waitForTimeout(300)
    const top = await firstParagraphInFrame(page)
    await showView(page, "Split")
    await expect.poll(() => sourceShows(page, `Paragraph ${top} of`)).toBe(true)

    await showView(page, "Rendered")
    await caretInRendered(page, 45, 0)
    await showView(page, "Split")
    await expect.poll(() => sourceShows(page, "Paragraph 45 of")).toBe(true)
    // The added pane does not take the keyboard.
    await expect(sourceEditor(page).locator("textarea, .native-edit-context").first()).not.toBeFocused()
  })

  test("from Source, at its top", async ({ page }) => {
    await openNote(page)
    await showView(page, "Source")
    await scrollSource(page, async () => (await firstParagraphInSource(page)) > 30)
    const top = await firstParagraphInSource(page)
    await showView(page, "Split")
    await expect.poll(() => inFrameView(paragraph(page, top))).toBe(true)
    await expect(frameOf(page).getByRole("textbox", { name: "Rendered document" })).not.toBeFocused()
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  journeys()

  test("a link to a heading of another file opens it there", async ({ page }) => {
    await openNote(page, { "notes/links.md": LINKS, "notes/parts.mdx": PARTS })
    await page.goto(page.url().replace(/[^/]+$/, "links.md"))
    await follow(page, "part 30")
    await expect(noteIn(page, "notes/parts.mdx").getByRole("heading", { name: "Part 30, in words" })).toBeInViewport({ timeout: 15_000 })
  })
})

test.describe("direct source editing on the mobile web", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: false })

  test("a single tap starts writing at the tapped character and Done dismisses the keyboard", { tag: "@private-draft" }, async ({ page }) => {
    const { fake, id } = await openNote(page)
    await showView(page, "Source")
    const source = sourceEditor(page).locator(".cm-content")
    await sourceLine(page, 2).tap({ position: { x: 1, y: 6 } })
    await expect(source).toHaveAttribute("contenteditable", "true")
    await expect(source).toBeFocused()
    await page.keyboard.type("Here ")
    await expect(source).toContainText("Here Paragraph 2")
    await page.getByRole("button", { name: "Done editing", exact: true }).tap()
    await expect(source).not.toBeFocused()
    await expect(source).toHaveAttribute("contenteditable", "false")
    await page.getByRole("button", { name: "Save, unsaved changes", exact: true }).tap()
    await expect.poll(() => fake.server.content(id, PATH)).toBe(NOTE.replace("Paragraph 2 ", "Here Paragraph 2 "))
  })

  test("a cancelled touch scroll never opens the keyboard", async ({ page }) => {
    await openNote(page)
    await showView(page, "Source")
    const target = sourceLine(page, 1)
    await target.dispatchEvent("pointerdown", { pointerType: "touch", pointerId: 1, isPrimary: true })
    await target.dispatchEvent("pointercancel", { pointerType: "touch", pointerId: 1, isPrimary: true })
    await sourceEditor(page).locator(".cm-scroller").evaluate(node => { node.scrollTop = 600 })
    await expect(sourceEditor(page).locator(".cm-content")).toHaveAttribute("contenteditable", "false")
    await expect(page.getByRole("button", { name: "Done editing" })).toHaveCount(0)
  })
})
