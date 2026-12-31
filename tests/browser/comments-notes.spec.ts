import { holdNote, press } from "./rendered-support.ts"
import { expect, test, type Locator, type Page } from "./fixtures.ts"
import { sectionAnchor, textAnchor } from "../../src/features/comments/placement.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"

// Comments in a note: a selection in Rendered or in Source, or a heading,
// starts a thread from the Comment actions or the comment key; commented text
// is marked in Source (a highlight, and a marker beside its line) and in
// Rendered (a highlight), each placed in the text on screen as it changes;
// markers and highlights open the panel at their thread, and the panel shows
// a thread's text in the note. A thread whose text is deleted is no longer
// marked and shows in the panel with its quote, and can be attached to other
// text from its card; one sent on text a save had just removed asks for its
// text at once.

test.describe.configure({ timeout: 60_000 })

const PATH = "docs/customer-model.md"
const SOMEONE_ELSE = "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f"
const NOTE = `# Customer model

How a customer moves from sign-up to their first project, and where agents help.

## Steps

1. Sign up with an email link.
2. Create a project.
`

const FRAME = 'iframe[title="Isolated document preview"]'
const frameOf = (page: Page) => page.frameLocator(FRAME)
const sourceLines = (page: Page) => page.locator(".monaco-editor:visible .view-lines")
/**
 * The text marked as commented in the visible source editor, in reading
 * order (the editor places its lines out of document order, and draws spaces
 * as no-break spaces).
 */
const sourceMarked = (page: Page) =>
  page.locator(".monaco-editor:visible .view-lines .comment-highlight").evaluateAll((spans) =>
    spans
      .map((span) => ({ text: span.textContent ?? "", box: span.getBoundingClientRect() }))
      .sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)
      .map(({ text }) => text)
      .join("")
      .replaceAll("\u00a0", " "),
  )
const marker = (page: Page, line: number) => page.getByRole("button", { name: `1 thread on line ${line}`, exact: true })

const panel = (page: Page) => page.getByRole("complementary", { name: "Comments" })
const thread = (page: Page, name: string) => panel(page).getByRole("article", { name: `Comments on ${name}` })
/** The one beside the text, by its keys: the panel's form has a button of the same name. */
const commentButton = (page: Page) => page.getByRole("button", { name: "Comment", exact: true }).and(page.locator('[aria-keyshortcuts$="Alt+M"]'))

/** The pointer goes to the button before it presses it: the note says what is selected as it leaves. */
async function pressComment(page: Page) {
  await commentButton(page).hover()
  await page.waitForTimeout(150)
  await commentButton(page).click()
}

/** Writes a new comment in the panel's draft and sends it. */
async function send(page: Page, body: string) {
  const field = panel(page).getByRole("textbox", { name: "New comment" })
  await expect(field).toBeFocused()
  await field.fill(body)
  await field.press("ControlOrMeta+Enter")
}

/**
 * A project with the note, opened in `view`, with two threads on it unless
 * `threads` is false: one on "where agents help", one on the Steps section.
 */
async function seeded(
  page: Page,
  { threads = true, view = "Split", role, note = NOTE, quotes }: { threads?: boolean; view?: "Split" | "Source" | "Rendered"; role?: "commenter" | "viewer"; note?: string; quotes?: string[] } = {},
): Promise<{ fake: FakeSupabase; id: string }> {
  const server = new FakeProjectServer()
  const remote = server.remote(role ? SOMEONE_ELSE : person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Product notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: PATH, content: note }])
  if (role) server.share(id, person.id, role)
  const fake = await fakeSupabase(page, { server })
  const fileId = [...fake.server.projects.get(id)!.files.values()].find((file) => file.path === PATH)!.id
  const quote = NOTE.indexOf("where agents help")
  for (const [anchor, body] of [
    [textAnchor(NOTE, quote, quote + "where agents help".length), "Which agents?"],
    [sectionAnchor(NOTE, NOTE.indexOf("## Steps")), "Add a step for inviting a teammate."],
  ] as const) {
    if (threads && !quotes) fake.comments.call(role ? SOMEONE_ELSE : person.id, "add_comment", { project_id: id, thread_id: crypto.randomUUID(), file_id: fileId, file_version: 1, anchor, body })
  }
  for (const body of quotes ?? []) {
    const from = note.indexOf(body)
    const anchor = textAnchor(note, from, from + body.length)
    fake.comments.call(person.id, "add_comment", { project_id: id, thread_id: crypto.randomUUID(), file_id: fileId, file_version: 1, anchor, body: "Discuss " + body })
  }
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${PATH}`, APP_URL).href)
  await expect(page.getByRole("tabpanel", { name: PATH })).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: view, exact: true }).click()
  if (view !== "Source") await expect(frameOf(page).getByRole("heading", { name: "Customer model" })).toBeVisible({ timeout: 15_000 })
  else await expect(sourceLines(page)).toContainText("Customer model")
  return { fake, id }
}

test("the comment shortcut explains why a quoted heading cannot carry a section thread", async ({ page, appErrors }) => {
  const reason = "Put the cursor on a heading to comment on its section."
  appErrors.expect(reason)
  await seeded(page, { threads: false, view: "Rendered", note: "# Customer model\n\n> ## Quoted\n" })
  await frameOf(page).getByRole("heading", { name: "Quoted" }).click()
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await expect(page.getByText(reason)).toBeVisible()
})

test("reloading unchanged source restores the comment markers and highlights", { tag: "@ordinary-editor" }, async ({ page }) => {
  await seeded(page, { view: "Source" })
  await expect(marker(page, 3)).toBeVisible()
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Reload", exact: true }).click()
  await expect(page.getByText("Already up to date.", { exact: true }).first()).toBeAttached()
  await expect(marker(page, 3)).toBeVisible()
  await expect(marker(page, 5)).toBeVisible()
  await expect.poll(() => sourceMarked(page)).toBe("where agents help## Steps")
})

test("typing while Comment loads cannot replace selected words", async ({ page }) => {
  const release = Promise.withResolvers<void>()
  const panelCode = "**/assets/CommentsSurfaceView-*.js"
  const loading = page.waitForRequest(panelCode)
  await page.route(panelCode, async route => {
    await release.promise
    await route.continue()
  })
  const words = frameOf(page).getByText("Create a project.", { exact: true })
  try {
    await seeded(page, { threads: false, view: "Rendered" })
    await loading
    await words.click({ position: { x: 1, y: 6 } })
    await press(page, "Shift+End")
    await expect.poll(() => frameOf(page).locator("html").evaluate(() => window.getSelection()?.toString())).toBe("Create a project.")
    await pressComment(page)
    await page.keyboard.type("Hello")
  } finally {
    release.resolve()
  }
  const field = panel(page).getByRole("textbox", { name: "New comment" })
  await expect(field).toBeFocused()
  await expect(words).toBeVisible()
  await expect(page.getByRole("tab", { name: /unsaved changes/ })).toHaveCount(0)
})

test("a selection too long to comment on gives visible advice", async ({ page, appErrors }) => {
  appErrors.expect("A comment can quote at most 5,000 characters. Select less, or comment on its section.")
  await seeded(page, { threads: false, view: "Rendered", note: "# Customer model\n\n" + "word ".repeat(1100) + "\n" })
  const editor = frameOf(page).locator(".ProseMirror")
  await editor.locator("p").first().click()
  await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a")
  await commentButton(page).click()
  const problem = page.getByText(/at most 5,000 characters/).filter({ visible: true }).first()
  await expect(problem).toBeVisible()
  expect(await problem.evaluate(element => element.closest(".sr-only"))).toBeNull()
  await page.getByRole("alert").getByRole("button", {name: "Dismiss"}).click()
  await expect(problem).toHaveCount(0)
})

test("commented text is marked in both views and follows edits elsewhere in the note", async ({ page }) => {
  await seeded(page)
  // Source: the quote and the heading line are marked, with a marker beside each line.
  await expect.poll(() => sourceMarked(page)).toBe("where agents help## Steps")
  await expect(marker(page, 3)).toBeVisible()
  await expect(marker(page, 5)).toBeVisible()
  // Rendered: the same words, without the heading's syntax.
  const renderedMarked = frameOf(page).locator(".comment-highlight")
  await expect(renderedMarked).toHaveText(["where agents help", "Steps"])

  // Two lines typed at the top of the source move the marks down with their text.
  await sourceLines(page).click()
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home")
  await page.keyboard.type("Read this first.\n\n")
  await expect(marker(page, 5)).toBeVisible()
  await expect(marker(page, 7)).toBeVisible()
  await expect.poll(() => sourceMarked(page)).toBe("where agents help## Steps")
  await expect(frameOf(page).getByText("Read this first.")).toBeVisible()
  await expect(renderedMarked).toHaveText(["where agents help", "Steps"])

  // Words typed in Rendered before the commented text keep it marked too.
  const paragraph = frameOf(page).locator("p").filter({ hasText: "How a customer moves" })
  await paragraph.click({ position: { x: 1, y: 8 } })
  await page.keyboard.type("Today, ")
  await expect(sourceLines(page)).toContainText("Today, How a customer moves")
  await expect(renderedMarked).toHaveText(["where agents help", "Steps"])
  await expect.poll(() => sourceMarked(page)).toBe("where agents help## Steps")
})

test("Rendered has a marker beside each commented line, which opens its thread with the keyboard on it", async ({ page }) => {
  await seeded(page, { view: "Rendered" })
  const markers = page.getByRole("button", { name: "1 thread on this line", exact: true })
  await expect(markers).toHaveCount(2)
  // Each marker sits beside its line: its middle is the marked words' middle.
  const frame = (await page.locator(FRAME).boundingBox())!
  const words = await frameOf(page).locator(".comment-highlight").evaluateAll((spans) => spans.map((span) => span.getClientRects()[0].toJSON() as DOMRect))
  for (const [index, box] of words.entries()) {
    const marker = (await markers.nth(index).boundingBox())!
    expect(Math.abs(marker.y + marker.height / 2 - (frame.y + box.y + box.height / 2))).toBeLessThan(3)
    expect(marker.x).toBeGreaterThanOrEqual(frame.x + frame.width)
  }
  await markers.nth(1).click()
  await expect(thread(page, "section Steps")).toBeFocused()
  await expect(markers.nth(1)).toHaveAttribute("data-active", "true")
})

test("offline, Comment over a selection shows off and says why, in Source and in Rendered", async ({ page }) => {
  const { fake } = await seeded(page, { threads: false, view: "Split" })
  await page.getByRole("button", { name: /^Comments/ }).first().click()
  fake.offline = true
  // The app notices the connection is gone on its next refresh.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(panel(page).getByText("Comments need a connection")).toBeVisible()
  const off = page.getByRole("button", { name: "Comments need a connection" })
  await sourceLines(page).getByText("Create a project.").click()
  await press(page, "End")
  await press(page, "Shift+Home")
  await expect(off).toBeVisible()
  await expect(off).toBeDisabled()
  await expect(commentButton(page)).toHaveCount(0)
  await frameOf(page).getByText("Sign up with an email link.").click({ position: { x: 1, y: 6 } })
  await press(page, "Shift+End")
  await expect(off).toBeVisible()
  await expect(off).toBeDisabled()
})

test("the Comment button sits beside the selection, on its line, clear of the other lines' words", async ({ page }) => {
  await seeded(page, { threads: false, view: "Rendered" })
  const frame = frameOf(page)
  const words = frame.getByText("Create a project.")
  await words.click({ position: { x: 1, y: 6 } })
  await press(page, "Shift+End")
  const button = (await commentButton(page).boundingBox())!
  const frameBox = (await page.locator(FRAME).boundingBox())!
  const text = await words.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().toJSON() as DOMRect
  })
  expect(button.x).toBeGreaterThanOrEqual(frameBox.x + text.right)
  expect(Math.abs(button.y + button.height / 2 - (frameBox.y + (text.top + text.bottom) / 2))).toBeLessThan(6)

  // In Source too: beside the selected line's end.
  await page.getByRole("button", { name: "Source", exact: true }).click()
  await sourceLines(page).getByText("Create a project.").click()
  await press(page, "End")
  await press(page, "Shift+Home")
  const line = (await sourceLines(page).getByText("Create a project.").boundingBox())!
  const source = (await commentButton(page).boundingBox())!
  expect(source.x).toBeGreaterThanOrEqual(line.x + line.width)
  expect(Math.abs(source.y + source.height / 2 - (line.y + line.height / 2))).toBeLessThan(6)
})

test("the Comment button goes when the selection is typed over, and comes with a new one, also while the note is being made", async ({ page }) => {
  const held = await holdNote(page)
  await seeded(page, { threads: false, view: "Rendered" })
  const words = frameOf(page).getByText("How a customer moves")
  await words.click({ position: { x: 1, y: 6 } })
  await press(page, "Shift+ArrowRight", 3)
  await expect(commentButton(page)).toBeVisible()
  // The note says that nothing is selected before it has the version with the letters.
  await held.close()
  await page.keyboard.type("Why")
  await held.waiting()
  await page.waitForTimeout(300)
  await held.release()
  await expect(commentButton(page)).toHaveCount(0)

  await held.close()
  await page.keyboard.type("!")
  await held.waiting()
  await press(page, "Shift+ArrowLeft", 2)
  await page.waitForTimeout(300)
  await held.release()
  await expect(commentButton(page)).toBeVisible()
})

const sectionButton = (page: Page) => page.getByRole("button", { name: "Comment on section", exact: true })
/** The right edge of the text of the block an element is in, in the page. */
async function columnRight(page: Page, block: Locator) {
  const box = (await block.boundingBox())!
  return box.x + box.width
}

test("an empty heading pointed at offers no Comment, and a click there writes in it", async ({ page }) => {
  await seeded(page, { threads: false, view: "Rendered", note: "# Customer model\n\nWords.\n\n##\n\n\n\nMore words.\n" })
  const frame = frameOf(page)
  const heading = frame.getByRole("heading", { level: 2 })
  const box = (await heading.boundingBox())!, line = (await frame.locator(".ProseMirror > p").nth(1).boundingBox())!
  // Up from the empty line below it.
  await page.mouse.move(line.x + 120, line.y + line.height / 2)
  await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 6 })
  await page.waitForTimeout(300)
  await expect(sectionButton(page)).toHaveCount(0)
  await page.mouse.click(box.x + 120, box.y + box.height / 2)
  await page.keyboard.type("Plan")
  await expect(heading).toHaveText("Plan")
  // With words in it, it offers one, beside the text.
  await page.mouse.move(line.x + 120, line.y + line.height * 2)
  await heading.hover()
  await expect(sectionButton(page)).toBeVisible()
})

test("Comment on section and Comment are beside the text column, never over it, and stay there as the window changes size", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await seeded(page, { threads: false, view: "Rendered" })
  const heading = frameOf(page).getByRole("heading", { name: "Steps" })
  await heading.hover()
  await expect(sectionButton(page)).toBeVisible()
  expect((await sectionButton(page).boundingBox())!.x).toBeGreaterThanOrEqual(await columnRight(page, heading))
  // In Split there is no room for its words: an icon with the same name.
  await page.getByRole("button", { name: "Split", exact: true }).click()
  await expect(sourceLines(page)).toBeVisible()
  await page.mouse.move(5, 5)
  await expect(sectionButton(page)).toHaveCount(0)
  await heading.hover()
  await expect(sectionButton(page)).toBeVisible()
  await expect(sectionButton(page)).toHaveText("")
  expect((await sectionButton(page).boundingBox())!.width).toBeLessThanOrEqual(40)

  // The selection's button follows the selection when the window changes size.
  await page.getByRole("button", { name: "Rendered", exact: true }).click()
  const words = frameOf(page).getByText("Create a project.")
  await words.click({ position: { x: 1, y: 6 } })
  await press(page, "Shift+End")
  for (const width of [1280, 900, 700, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(async () => {
      const button = await commentButton(page).boundingBox({ timeout: 500 }).catch(() => null), line = (await words.boundingBox())!
      return button !== null && Math.abs(button.y + button.height / 2 - (line.y + line.height / 2)) < 8 && button.x > line.x + 60 && button.x + button.width <= width
    }).toBe(true)
  }
})

test("in a narrow window too, Comment on section leaves a heading's end to click and write on", async ({ page }) => {
  // A heading of more than one line, whose first reaches the end of the column.
  const words = "Every word of this rather long heading reaches the very end of the column it is in and goes on"
  await seeded(page, { threads: false, view: "Rendered", note: `# Customer model\n\nWords.\n\n## ${words}\n\nMore words.\n` })
  const heading = frameOf(page).getByRole("heading", { level: 2 })
  for (const [view, width] of [["Rendered", 700], ["Rendered", 500], ["Rendered", 390], ["Split", 1000], ["Split", 1100]] as const) {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByRole("button", { name: view, exact: true }).click()
    await page.setViewportSize({ width, height: 800 })
    await page.mouse.move(5, 5)
    await expect(sectionButton(page)).toHaveCount(0)
    await expect(async () => {
      await heading.hover({ position: { x: 40, y: 14 } })
      await heading.hover({ position: { x: 60, y: 14 } })
      await expect(sectionButton(page)).toBeVisible({ timeout: 1000 })
      const button = (await sectionButton(page).boundingBox())!
      expect(button.x).toBeGreaterThanOrEqual(await columnRight(page, heading))
      expect(button.x + button.width).toBeLessThanOrEqual(width)
      expect(button.width).toBeGreaterThanOrEqual(16)
    }, `${view} ${width}`).toPass({ timeout: 8_000 })
  }
  const box = (await heading.boundingBox())!
  await page.mouse.click(box.x + box.width - 3, box.y + box.height - 8)
  await press(page, "End")
  await page.keyboard.type(" here")
  await expect(heading).toHaveText(`${words} here`)
})

test("with words of a heading selected, its button comments on the words, not on the section", async ({ page }) => {
  const { fake } = await seeded(page, { threads: false, view: "Rendered" })
  const heading = frameOf(page).getByRole("heading", { name: "Steps" })
  await heading.hover()
  await expect(sectionButton(page)).toBeVisible()
  const box = (await heading.boundingBox())!
  await page.mouse.dblclick(box.x + 15, box.y + box.height / 2)
  await expect(commentButton(page)).toBeVisible()
  await expect(sectionButton(page)).toHaveCount(0)
  await commentButton(page).click()
  await send(page, "Which steps?")
  await expect(thread(page, "“Steps”").getByText("Which steps?")).toBeVisible()
  expect(fake.comments.threads.map((entry) => entry.anchor)).toMatchObject([{ kind: "text", quote: { exact: "Steps" } }])
})

test("a half-written comment waits with its note, goes along to other text, and is asked about before the page goes", async ({ page }) => {
  const { fake, id } = await seeded(page, { threads: false, view: "Rendered" })
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "other.md", content: "# Another note\n" }])
  fake.signal(id, fake.server.projects.get(id)!.revision)
  const files = page.getByRole("navigation", { name: "Workspace files" }).first()
  const field = panel(page).getByRole("textbox", { name: "New comment" })
  const comment = async (words: Locator) => {
    const box = (await words.boundingBox())!
    // Two clicks in no time at all are a tool's, not a person's: the note has not heard of the first then.
    await page.mouse.dblclick(box.x + 20, box.y + box.height / 2, { delay: 50 })
    await pressComment(page)
    await expect(field).toBeFocused()
  }
  const asks = () => page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  })
  await comment(frameOf(page).getByText("Create a project."))
  expect(await asks()).toBe(false)
  await page.keyboard.type("Who does")

  // Another note, with the panel closed and open again there: it is not about that one.
  await files.getByRole("button", { name: "other.md", exact: true }).click()
  await expect(page.getByRole("tabpanel", { name: "other.md" })).toBeVisible({ timeout: 15_000 })
  await expect(panel(page)).toBeVisible()
  await expect(field).toHaveCount(0)
  await panel(page).getByRole("button", { name: "Close comments" }).click()
  expect(await asks()).toBe(true)
  await page.getByRole("button", { name: /^Comments/ }).first().click()
  await expect(panel(page)).toBeVisible()
  await expect(field).toHaveCount(0)

  // Back in its note it waits for a click.
  await files.getByRole("button", { name: PATH, exact: true }).click()
  await expect(field).toHaveValue("Who does")
  await expect(field).not.toBeFocused()

  // Comment on other text: the words are about that now, and the keyboard is at their end.
  await comment(frameOf(page).getByRole("heading", { name: "Steps" }))
  await expect(field).toHaveValue("Who does")
  await page.keyboard.type(" these?")
  await field.press("ControlOrMeta+Enter")
  await expect(thread(page, "“Steps”").getByText("Who does these?")).toBeVisible()
  await expect(field).toHaveCount(0)
  expect(await asks()).toBe(false)
  expect(fake.comments.threads.map((entry) => entry.anchor)).toMatchObject([{ kind: "text", quote: { exact: "Steps" } }])
})

test("a click right of a double-clicked word moves the caret and starts no comment", async ({ page }) => {
  await seeded(page, { threads: false, view: "Rendered" })
  const words = frameOf(page).getByText("Create a project.")
  const box = (await words.boundingBox())!
  await page.mouse.dblclick(box.x + 20, box.y + box.height / 2)
  await expect(commentButton(page)).toBeVisible()
  await page.mouse.click(box.x + 180, box.y + box.height / 2)
  await expect(panel(page)).toBeHidden()
  await page.keyboard.type(" Now.")
  await expect(words).toHaveText("Create a project. Now.")
})

test("a thread whose text is deleted is no longer marked", async ({ page }) => {
  await seeded(page)
  await expect(frameOf(page).locator(".comment-highlight")).toHaveCount(2)

  // Delete the line that holds the commented words (a triple click selects the line).
  await sourceLines(page).getByText("How a customer moves").click({ clickCount: 3 })
  await page.keyboard.press("Backspace")
  await expect(sourceLines(page)).not.toContainText("where agents help")

  await expect.poll(() => sourceMarked(page)).toBe("## Steps")
  await expect(frameOf(page).locator(".comment-highlight")).toHaveText(["Steps"])
  await expect(page.getByRole("button", { name: /thread on line 3$/ })).toHaveCount(0)
  await expect(marker(page, 4)).toBeVisible()
})

test("a selection in Source is commented on from its Comment button", async ({ page }) => {
  const { fake } = await seeded(page, { threads: false, view: "Source" })
  await sourceLines(page).getByText("Create a project.").click()
  await press(page, "End")
  await press(page, "Shift+Home")
  await commentButton(page).click()
  await send(page, "Name the project first.")

  const created = thread(page, "“2. Create a project.”")
  await expect(created.getByText("Name the project first.")).toBeVisible()
  await expect.poll(() => sourceMarked(page)).toBe("2. Create a project.")
  await expect(marker(page, 8)).toBeVisible()
  expect(fake.comments.threads.map((entry) => entry.anchor)).toMatchObject([
    { kind: "text", quote: { exact: "2. Create a project.", prefix: expect.stringContaining("email link.") } },
  ])
})

test("a selection in Rendered is commented on, and so is a heading pointed at", async ({ page }) => {
  const { fake } = await seeded(page, { threads: false, view: "Rendered" })
  const frame = frameOf(page)
  // Select a list item's words.
  await frame.getByText("Create a project.").click({ position: { x: 1, y: 6 } })
  await press(page, "Shift+End")
  await commentButton(page).click()
  await send(page, "Name the project first.")
  await expect(thread(page, "“Create a project.”").getByText("Name the project first.")).toBeVisible()
  await expect(frame.locator(".comment-highlight")).toHaveText(["Create a project."])

  // A heading pointed at offers Comment on section.
  await frame.getByRole("heading", { name: "Steps" }).hover()
  await page.getByRole("button", { name: "Comment on section" }).click()
  await send(page, "Add a step for inviting a teammate.")
  await expect(thread(page, "section Steps").getByText("Add a step for inviting a teammate.")).toBeVisible()
  await expect(frame.locator(".comment-highlight")).toHaveText(["Steps", "Create a project."])
  expect(fake.comments.threads.map((entry) => (entry.anchor as { kind: string; quote: { exact: string } }).quote.exact)).toEqual([
    "Create a project.",
    "## Steps",
  ])
})

test("the comment key comments on a heading's section in Source, and elsewhere shows and hides the comments; the context menu comments too", async ({ page }) => {
  await seeded(page, { threads: false, view: "Source" })
  await sourceLines(page).getByText("## Steps").click()
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await send(page, "Add a step for inviting a teammate.")
  await expect(thread(page, "section Steps")).toBeVisible()
  await expect(marker(page, 5)).toBeVisible()

  // On a line that is not a heading, with nothing selected, the key hides the comments.
  await sourceLines(page).getByText("Create a project.").click()
  // Unhandled by Monaco, this is the page shortcut on the host platform.
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await expect(panel(page)).toBeHidden()

  // The editor's context menu comments on a selection.
  await press(page, "End")
  await press(page, "Shift+Home")
  await sourceLines(page).getByText("Create a project.").click({ button: "right" })
  // Comment comes first, with the key beside it. (The menu can ignore a click
  // that comes too soon after it opens, so it is chosen with the keyboard.)
  await expect(page.getByRole("menuitem").first()).toHaveAccessibleName(/^Comment(?! on)/)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await send(page, "Name the project first.")
  await expect(thread(page, "“2. Create a project.”")).toBeVisible()
})

test("markers and highlights open the panel at their thread, and the panel shows a thread's text", async ({ page }) => {
  await seeded(page)
  // A marker opens the panel at its thread and gives it the keyboard.
  await marker(page, 5).click()
  const steps = thread(page, "section Steps")
  await expect(steps).toBeFocused()
  await expect(marker(page, 5)).toHaveAttribute("data-active", "true")

  // Commented text clicked in Rendered opens its thread.
  await frameOf(page).locator(".comment-highlight", { hasText: "where agents help" }).click()
  const quote = thread(page, "“where agents help”")
  await expect(frameOf(page).locator(".comment-highlight-active")).toHaveText(["where agents help"])
  await expect(marker(page, 3)).toHaveAttribute("data-active", "true")

  // The panel's quote shows the text in the note: it flashes, and the source takes the keyboard there.
  await steps.getByRole("button", { name: /Steps/ }).first().click()
  await expect(page.locator(".monaco-editor:visible .comment-highlight-flash").first()).toBeVisible()
  await expect(frameOf(page).locator(".comment-highlight-flash")).toHaveText(["Steps"])

  // In Rendered alone, the note takes the keyboard.
  await page.getByRole("button", { name: "Rendered", exact: true }).click()
  await quote.getByRole("button", { name: /where agents help/ }).first().click()
  await expect(frameOf(page).locator(".comment-highlight-flash")).toHaveText(["where agents help"])
  await expect(frameOf(page).getByRole("textbox", { name: "Rendered document" })).toBeFocused()

  // A resolved thread is no longer marked, and its text still shows from the panel.
  await quote.getByRole("button", { name: "Resolve" }).click()
  await expect(frameOf(page).locator(".comment-highlight")).toHaveText(["Steps"])
  await panel(page).getByRole("button", { name: "Resolved 1" }).click()
  await quote.getByRole("button", { name: /where agents help/ }).first().click()
  await expect(frameOf(page).locator(".comment-highlight-flash")).toHaveText(["where agents help"])
})

test("a thread whose text is deleted shows in the panel as detached, with its quote", async ({ page }) => {
  await seeded(page)
  await page.getByRole("button", { name: /^Comments/ }).first().click()
  await expect(thread(page, "“where agents help”")).toBeVisible()
  await sourceLines(page).getByText("How a customer moves").click({ clickCount: 3 })
  await page.keyboard.press("Backspace")
  const detached = panel(page).getByRole("article").filter({ hasText: "Detached" })
  await expect(detached).toContainText("where agents help")
  await expect(detached).toContainText("Which agents?")
})

test("a detached thread is attached to other text from its card, and its new text is marked", async ({ page }) => {
  const { fake, id } = await seeded(page, { threads: false, view: "Split" })
  // A thread on words a save had removed just before it was sent: detached from the start.
  const gone = "Invite a teammate from the members page."
  const fileId = [...fake.server.projects.get(id)!.files.values()].find((file) => file.path === PATH)!.id
  fake.comments.call(person.id, "add_comment", { project_id: id, thread_id: crypto.randomUUID(), file_id: fileId, file_version: 1, anchor: textAnchor(gone, 0, gone.length), body: "Which page?" })
  fake.signal(id, fake.server.projects.get(id)!.revision)
  await page.getByRole("button", { name: /^Comments/ }).first().click()
  const card = panel(page).getByRole("article").filter({ hasText: "Which page?" })
  await expect(card).toContainText("Detached")

  // Attach to text asks for the text. Escape in the Rendered view gives that up, as it does elsewhere.
  await card.getByRole("button", { name: "Attach to text" }).click()
  const prompt = panel(page).getByRole("group", { name: "Select the text this comment is about" })
  await expect(prompt).toBeFocused()
  const frame = frameOf(page)
  await frame.getByText("Create a project.").click({ position: { x: 1, y: 6 } })
  await page.keyboard.press("Escape")
  await expect(prompt).toHaveCount(0)
  await expect(card).toBeFocused()

  // Asked again: Source's menu offers Attach here in place of Comment, and so does the button over a selection.
  await card.getByRole("button", { name: "Attach to text" }).click()
  await expect(prompt).toBeFocused()
  await sourceLines(page).getByText("Create a project.").click()
  await press(page, "End")
  await press(page, "Shift+Home")
  await sourceLines(page).getByText("Create a project.").click({ button: "right" })
  await expect(page.getByRole("menuitem").first()).toHaveAccessibleName(/^Attach here/)
  await expect(page.getByRole("menuitem", { name: /^Comment/ })).toHaveCount(0)
  await frame.getByText("Create a project.").click({ position: { x: 1, y: 6 } })
  await expect(page.getByRole("menuitem")).toHaveCount(0)
  await press(page, "Shift+End")
  await page.getByRole("button", { name: "Attach here", exact: true }).click()

  // The card shows its new quote, and the text is marked in both views.
  const attached = thread(page, "“Create a project.”")
  await expect(attached).toContainText("Which page?")
  await expect(attached).not.toContainText("Detached")
  await expect(prompt).toHaveCount(0)
  await expect(panel(page).locator('p[role="status"]')).toHaveText("Comment attached")
  await expect(frame.locator(".comment-highlight")).toHaveText(["Create a project."])
  await expect.poll(() => sourceMarked(page)).toBe("Create a project.")
  expect(fake.comments.threads.map((entry) => entry.anchor)).toMatchObject([{ kind: "text", quote: { exact: "Create a project." } }])
})

test("a comment sent on text a save removed just before comes back detached, and asks for its text at once", async ({ page }) => {
  const { fake, id } = await seeded(page, { threads: false, view: "Rendered" })
  const frame = frameOf(page)
  const words = "How a customer moves from sign-up to their first project, and where agents help.\n\n"
  const paragraph = frame.locator("p").filter({ hasText: "How a customer moves" })
  await paragraph.click({ position: { x: 1, y: 8 } })
  // Native End selects to different boundaries on macOS and Windows.
  // Select the exact paragraph with the same character keys on either host.
  for (let index = 0; index < words.trim().length; index++) await page.keyboard.press("Shift+ArrowRight")
  await expect.poll(() => frame.locator("html").evaluate(() => window.getSelection()?.toString())).toBe(words.trim())
  await pressComment(page)
  const field = panel(page).getByRole("textbox", { name: "New comment" })
  await expect(field).toBeFocused()

  // An agent's save removes the paragraph while the comment is written; the note shows it.
  await fake.agentChanges.save(person.id, id, PATH, NOTE.replace(words, ""))
  fake.signal(id, fake.server.projects.get(id)!.revision)
  await expect(paragraph).toHaveCount(0)
  await field.fill("Which agents?")
  await field.press("ControlOrMeta+Enter")

  // It is sent on the version it was written on, comes back detached, and the panel asks for its text.
  const prompt = panel(page).getByRole("group", { name: "The text changed before your comment was sent. Select what it is about." })
  await expect(prompt).toBeFocused()
  await expect(panel(page).getByRole("article").filter({ hasText: "Which agents?" })).toContainText("Detached")
  expect(fake.comments.threads.map((entry) => [entry.fileVersion, (entry.anchor as { quote: { exact: string } }).quote.exact])).toEqual([[1, words.trim()]])
})

test("Comment pressed right after more was selected is about all of it", async ({ page }) => {
  // The note says what is selected once that rests: here only after three seconds, as on a very slow computer.
  await page.addInitScript(() => {
    const wait = window.setTimeout.bind(window)
    window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) => wait(run, ms === 120 ? 3000 : ms, ...rest)) as typeof window.setTimeout
  })
  const { fake } = await seeded(page, { threads: false, view: "Rendered" })
  const frame = frameOf(page)
  await frame.locator("p").filter({ hasText: "How a customer moves" }).click({ position: { x: 1, y: 8 } })
  const select = async (words: string) => {
    const selected = () => frame.locator("html").evaluate(() => window.getSelection()?.toString() ?? "")
    for (let had = (await selected()).length; had < words.length; had++) await page.keyboard.press("Shift+ArrowRight")
    await expect.poll(selected).toBe(words)
  }
  await select("How a customer")
  await expect(commentButton(page)).toBeVisible()
  await select("How a customer moves from sign-up")
  await pressComment(page)
  await send(page, "Which one?")
  await expect(thread(page, "“How a customer moves from sign-up”")).toBeVisible()
  expect(fake.comments.threads.map((entry) => entry.anchor)).toMatchObject([{ kind: "text", quote: { exact: "How a customer moves from sign-up" } }])
})

test("a commenter comments on a note they cannot change, from the comment key in Rendered", async ({ page }) => {
  const { fake } = await seeded(page, { threads: false, view: "Rendered", role: "commenter" })
  const frame = frameOf(page)
  await expect(page.getByRole("banner").getByText("You can read and comment on this project.")).toBeVisible()
  await expect(frame.getByRole("textbox", { name: "Rendered document" })).toHaveAttribute("contenteditable", "false")
  // The caret on a heading, and the comment key: a comment on its section.
  await frame.getByRole("heading", { name: "Steps" }).click()
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await send(page, "Add a step for inviting a teammate.")
  await expect(thread(page, "section Steps")).toBeVisible()
  // A selection (made with the pointer: a note that cannot change has no caret to extend), and the comment key.
  await frame.getByText("Create a project.").click({ clickCount: 3 })
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await send(page, "Name the project first.")
  await expect(thread(page, "“Create a project.”")).toBeVisible()
  expect(fake.comments.threads.map((entry) => entry.createdBy)).toEqual([person.id, person.id])
})

test("a viewer sees commented text but is offered no Comment", async ({ page }) => {
  await seeded(page, { view: "Split", role: "viewer" })
  const frame = frameOf(page)
  await expect(frame.locator(".comment-highlight")).toHaveText(["where agents help", "Steps"])
  await sourceLines(page).getByText("Create a project.").click()
  await press(page, "End")
  await press(page, "Shift+Home")
  await frame.getByRole("heading", { name: "Steps" }).hover()
  await expect(commentButton(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Comment on section" })).toHaveCount(0)
})

test("a draft on another line cannot interrupt cycling a marker", async ({ page }) => {
  await seeded(page, { view: "Source" })
  await sourceLines(page).getByText("## Steps").click()
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await send(page, "Another thread here.")
  const marker = page.getByRole("button", { name: "2 threads on line 5" })
  await expect(marker).toBeVisible()
  await sourceLines(page).getByText("# Customer model").click()
  await page.keyboard.press("ControlOrMeta+Alt+m")
  const draft = panel(page).getByRole("textbox", { name: "New comment" })
  await draft.fill("Keep my draft")
  await marker.click()
  const active = panel(page).getByRole("article").and(page.locator(":focus"))
  await expect(active).toHaveCount(1)
  const first = await active.textContent()
  await marker.click()
  await expect.poll(() => active.textContent()).not.toBe(first)
  await expect(draft).toHaveValue("Keep my draft")
})

test("a secondary press on commented source leaves its thread closed", async ({ page }) => {
  await seeded(page, { view: "Source" })
  // Linux also pastes the last selection on a middle click. Keep the
  // actual mouse events, but don't let another test edit the quoted text.
  await page.evaluate(() => {
    window.addEventListener("paste", event => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }, { capture: true, once: true })
  })
  const highlight = sourceLines(page).locator(".comment-highlight", { hasText: "where agents help" })
  await highlight.click({ button: "middle" })
  await page.waitForTimeout(250)
  await expect(panel(page)).toBeHidden()
  await expect(highlight).toHaveText("where agents help")
  await expect(marker(page, 3)).not.toHaveAttribute("data-active", "true")
  await highlight.click()
  await expect(panel(page)).toBeVisible()
  await expect(marker(page, 3)).toHaveAttribute("data-active", "true")
})

for (const view of ["Source", "Rendered"] as const) {
  test(`loading comments leaves ongoing typing in ${view}`, async ({ page }) => {
    const gate = Promise.withResolvers<void>()
    await page.route(/\/assets\/CommentsSurfaceView-[\w-]+\.js$/, async route => {
      await gate.promise
      await route.continue()
    })
    await seeded(page, { threads: false, view })
    const line = view === "Source" ? sourceLines(page).getByText("Create a project.") : frameOf(page).getByText("How a customer moves")
    await line.click()
    await press(page, "End")
    await page.keyboard.press("ControlOrMeta+Alt+m")
    await expect(page.getByRole("progressbar", { name: "Loading comments" })).toBeVisible()
    await page.keyboard.type("still")
    gate.resolve()
    await expect(panel(page)).toBeVisible()
    await page.waitForTimeout(200)
    await page.keyboard.type("typing")
    await expect(view === "Source" ? sourceLines(page) : frameOf(page).locator(".ProseMirror")).toContainText("stilltyping")
  })
}

test("showing a code or table thread reveals the enclosing block", async ({ page }) => {
  const note = NOTE + "\n```js\nlet token = 3\n```\n\n| Header |\n| --- |\n| Value |\n"
  await seeded(page, { view: "Rendered", note, quotes: ["token", "Value"] })
  await page.locator("[data-comments-toggle]:visible").click()
  for (const word of ["token", "Value"]) {
    await thread(page, `“${word}”`).getByRole("button", { name: new RegExp(word) }).first().click()
    await expect(frameOf(page).locator(".comment-highlight-flash")).toContainText(word)
    await expect(page.locator(FRAME)).toBeFocused()
  }
})

test("a commented link still offers its link actions on a narrow screen", async ({ page }) => {
  await seeded(page, { view: "Rendered", note: NOTE.replace("where agents help", "[where agents help](https://example.com)"), quotes: ["where agents help"] })
  await page.setViewportSize({ width: 390, height: 844 })
  const link = frameOf(page).getByRole("link", { name: "where agents help" })
  await expect(frameOf(page).locator(".comment-highlight")).toHaveText("where agents help")
  await link.click()
  await expect(frameOf(page).getByRole("button", { name: "Edit link" })).toBeVisible()
  await expect(page.getByRole("dialog", { name: "Comments" })).toBeHidden()
})

test("a hovered heading comments on the edited title", async ({ page }) => {
  const { fake } = await seeded(page, { threads: false, view: "Rendered" })
  const heading = frameOf(page).getByRole("heading", { name: "Steps" })
  await heading.click()
  await press(page, "End")
  await expect(sectionButton(page)).toBeVisible()
  await page.keyboard.type(" to finish")
  await expect(heading).toHaveText("Steps to finish")
  await sectionButton(page).click()
  await send(page, "Ship it")
  await expect(thread(page, "section Steps to finish")).toBeVisible()
  await expect.poll(() => fake.comments.threads.map(entry => entry.anchor)).toMatchObject([{ kind: "section", quote: { exact: "## Steps to finish" } }])
})

test("leaving a second heading hides the section action after opening a draft", async ({ page }) => {
  await seeded(page, { threads: false, view: "Rendered" })
  await frameOf(page).getByRole("heading", { name: "Steps" }).hover()
  await sectionButton(page).click()
  await expect(panel(page).getByRole("textbox", { name: "New comment" })).toBeFocused()
  await frameOf(page).getByRole("heading", { name: "Customer model" }).hover()
  await expect(sectionButton(page)).toBeVisible()
  await page.mouse.move(5, 5)
  await expect(sectionButton(page)).toBeHidden()
})

test("a selection made during an edit waits to comment on the selected words", async ({ page }) => {
  const held = await holdNote(page)
  await seeded(page, { threads: false, view: "Rendered" })
  await frameOf(page).getByText("How a customer moves").click({ position: { x: 1, y: 6 } })
  await held.close()
  await page.keyboard.type("See ")
  await held.waiting()
  await press(page, "Shift+ArrowRight", 3)
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await held.release()
  await send(page, "What happened?")
  await expect(thread(page, "“How”")).toBeVisible()
})

test("a pending comment shortcut cannot replace a later whole note draft", async ({ page }) => {
  const held = await holdNote(page)
  await seeded(page, { view: "Rendered" })
  await page.locator("[data-comments-toggle]:visible").click()
  const whole = panel(page).getByRole("button", { name: "Comment on the whole note" }).first()
  await expect(whole).toBeVisible()
  await frameOf(page).getByText("How a customer moves").click({ position: { x: 1, y: 6 } })
  await held.close()
  await page.keyboard.type("See ")
  await held.waiting()
  await press(page, "Shift+ArrowRight", 3)
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await whole.click()
  const draft = panel(page).getByRole("textbox", { name: "New comment" })
  await draft.fill("Keep my draft.")
  await held.release()
  await page.waitForTimeout(500)
  await expect(draft).toHaveValue("Keep my draft.")
})

test("a panel arriving after a click in the frame leaves its caret alone", async ({ page }) => {
  const gate = Promise.withResolvers<void>()
  await page.route(/\/assets\/CommentsSurfaceView-[\w-]+\.js$/, async route => {
    await gate.promise
    await route.continue()
  })
  await seeded(page, { threads: false, view: "Rendered" })
  const frame = frameOf(page)
  await frame.getByText("How a customer moves").click()
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await expect(page.getByRole("progressbar", { name: "Loading comments" })).toBeVisible()
  await frame.getByText("Create a project.").click()
  gate.resolve()
  await expect(panel(page)).toBeVisible()
  await page.waitForTimeout(250)
  await expect(page.locator(FRAME)).toBeFocused()
})

test("section actions wait for the heading's updated source", async ({ page }) => {
  const held = await holdNote(page)
  const { fake } = await seeded(page, { threads: false, view: "Rendered" })
  await frameOf(page).getByRole("heading", { name: "Steps" }).click()
  await press(page, "End")
  await expect(sectionButton(page)).toBeVisible()
  await held.close()
  await page.keyboard.type(" revised")
  await held.waiting()
  await expect(sectionButton(page)).toBeHidden()
  await held.release()
  await sectionButton(page).click()
  await send(page, "Next action")
  await expect.poll(() => fake.comments.threads.map(entry => entry.anchor)).toMatchObject([{ quote: { exact: "## Steps revised" } }])
})

test("a pending heading shortcut is cancelled by further typing", async ({ page }) => {
  const held = await holdNote(page)
  await seeded(page, { threads: false, view: "Rendered" })
  const heading = frameOf(page).getByRole("heading", { name: /Steps/ })
  await heading.click()
  await press(page, "End")
  await held.close()
  await page.keyboard.type(" first")
  await held.waiting()
  await page.keyboard.press("ControlOrMeta+Alt+m")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.type("!")
  await held.release()
  await expect(heading).toHaveText("Steps firs!t")
  await page.waitForTimeout(750)
  await expect(panel(page)).toBeHidden()
})
