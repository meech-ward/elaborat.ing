import type { Browser } from "@playwright/test"
import * as Y from "yjs"
import { encodeBytes, hydrateLiveRoom, type LiveRead } from "../../shared/live-note.ts"
import { fakeSupabase, person, session, signedIn, somebodyElse, type FakeSupabase } from "./fake-supabase.ts"
import { expect, test, type Page } from "./fixtures.ts"
import AxeBuilder from "./axe.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Suggestions and comments on a note that others are changing, in the whole app: what is
// suggested never reaches the note until someone accepts it, everyone's writing
// goes on meanwhile, and no suggestion is lost or applied by a guess.

test.describe.configure({ timeout: 120_000 })
test.use({ viewport: { width: 1280, height: 900 } })

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"
type Note = { fake: FakeSupabase; id: string; path: string }
type Role = "viewer" | "commenter" | "editor"

const source = (page: Page) => page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()
const rendered = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]:visible').first().locator(".ProseMirror")
const panel = (page: Page) => page.getByRole("region", { name: "Suggestions", exact: true })
const items = (page: Page) => panel(page).locator("[data-suggestion]")

/** A project of this person, or of someone else who shared it with them. */
async function project(page: Page, { content = NOTE, path = "note.md", role, live = true }: { content?: string; path?: string; role?: Role; live?: true | "manual" } = {}): Promise<Note> {
  const fake = await fakeSupabase(page, { live })
  const id = crypto.randomUUID()
  const owner = role ? somebodyElse.id : person.id
  await fake.server.remote(owner).createProject(id, "Live notes")
  await fake.server.remote(owner).saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content }])
  if (role) fake.server.share(id, person.id, role)
  await signedIn(page)
  return { fake, id, path }
}
const keys = ({ fake, id, path }: Note) => ({ project_id: id, file_id: fake.live.note(id, path).fileId })
const isLive = (note: Note, user: string = person.id) =>
  expect.poll(async () => ((await note.fake.live.rpc(user, "read_live_note_presence", keys(note))) as { actor_id: string }[]).some(({ actor_id }) => actor_id === user), { timeout: 30_000 }).toBe(true)
async function open(page: Page, { id, path }: Note, view = "Source") {
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  await showView(page, view)
  if (view !== "Rendered") await expect(source(page)).toContainText("Plan", { timeout: 30_000 })
  if (view !== "Source") await expect(rendered(page)).toContainText("Plan", { timeout: 30_000 })
}
async function join(browser: Browser, note: Note, role: Role, view = "Source") {
  note.fake.server.share(note.id, somebodyElse.id, role)
  // Someone wrote in the note before: a note nobody writes in has no live text for people who cannot edit.
  await note.fake.live.request(person.id, { action: "open", ...keys(note) })
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const fake = await fakeSupabase(page, { server: note.fake.server, live: true, as: somebodyElse })
  await signedIn(page, session(somebodyElse))
  await open(page, { ...note, fake }, view)
  // Only who can write in the note itself is said to be in it.
  if (role === "editor") await isLive(note, somebodyElse.id)
  else await expect(panel(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible({ timeout: 30_000 })
  return { page, fake, close: () => context.close() }
}
/** Someone types in the note itself without an app: the same function, with the same checks. */
async function typeInNote(note: Note, before: string, words: string, user = person.id, take = 0) {
  const at = keys(note)
  const room = ((await note.fake.live.request(user, { action: "open", ...at })) as LiveRead).room!
  const doc = hydrateLiveRoom(room), vector = Y.encodeStateVector(doc), text = doc.getText("source")
  const place = text.toString().indexOf(before)
  if (place < 0) throw new Error(`The note has no "${before}"`)
  doc.transact(() => {
    if (take) text.delete(place, take)
    text.insert(place, words)
  })
  await note.fake.live.request(user, { action: "update", ...at, session_id: room.session_id, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) })
}
const shared = ({ fake, id, path }: Note) => fake.live.note(id, path).source()
const review = ({ fake }: Note) => [...fake.reviews.records.values()].find(({ status }) => status === "open")
const stored = (note: Note) => review(note)?.payload.suggestions.map(({ expected, insert }) => [expected, insert]) ?? []

async function menu(page: Page, action: string) {
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: action, exact: true }).click()
}
async function suggest(page: Page) {
  await menu(page, "Suggest changes")
  await expect(panel(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible()
}
/** Put the caret at the end of the line with these words. */
async function caretAfter(page: Page, words: string) {
  const edit = page.getByRole("button", { name: "Edit source", exact: true })
  if (await edit.isVisible()) await edit.click()
  if ((await rendered(page).isVisible()) && !(await source(page).isVisible())) await rendered(page).getByText(words, { exact: false }).first().click()
  else await source(page).getByText(words, { exact: false }).first().click()
  await page.keyboard.press("End")
}

test("an editor suggests while someone else and an agent write, and goes back to writing", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note, "Split")
  await isLive(note)
  const other = await join(browser, note, "editor", "Rendered")
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Suggested.")
  await expect(rendered(page)).toContainText("First paragraph. Suggested.")
  await expect.poll(() => stored(note)).toEqual([["", " Suggested."]])
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Theirs.")
  await note.fake.live.note(note.id, note.path).agent("Third paragraph.", "Third paragraph, by an agent.")
  for (const view of [source(page), rendered(page)]) {
    await expect(view).toContainText("Second paragraph. Theirs.", { timeout: 10_000 })
    await expect(view).toContainText("Third paragraph, by an agent.", { timeout: 10_000 })
    await expect(view).toContainText("First paragraph. Suggested.")
  }
  // The others have the note without it, and hear that there is a suggestion.
  await expect(rendered(other.page)).not.toContainText("Suggested")
  await expect(panel(other.page).getByRole("heading", { name: "1 suggestion", exact: true })).toBeVisible({ timeout: 10_000 })
  expect(shared(note)).not.toContain("Suggested")
  await page.screenshot({ path: test.info().outputPath("suggesting.png") })
  await panel(other.page).getByRole("button", { name: "Show suggestions" }).click()
  await other.page.screenshot({ path: test.info().outputPath("other.png") })
  await panel(page).getByRole("button", { name: "Back to writing" }).click()
  await expect(source(page)).not.toContainText("Suggested")
  await expect(rendered(page)).not.toContainText("Suggested")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Written.")
  await expect.poll(() => shared(note)).toContain("First paragraph. Written.")
  await expect.poll(() => stored(note)).toEqual([["", " Suggested."]])
  await other.close()
})

test("a commenter's writing is a suggestion from the start, and an editor accepts it while typing", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "commenter", "Rendered")
  await expect(panel(other.page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible()
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Theirs.")
  await expect.poll(() => stored(note)).toEqual([["", " Theirs."]])
  // Nobody accepts their own without the right to change the note.
  await expect(items(other.page).getByRole("button", { name: "Accept" })).toHaveCount(0)
  await expect(items(other.page).getByRole("button", { name: "Take back" })).toBeVisible()
  await panel(page).getByRole("button", { name: "Show suggestions" }).click()
  await expect(items(page)).toContainText(somebodyElse.email)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine")
  await items(page).getByRole("button", { name: "Accept" }).click()
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" and more.")
  const all = NOTE.replace("First paragraph.", "First paragraph. Mine and more.").replace("Second paragraph.", "Second paragraph. Theirs.")
  await expect.poll(() => shared(note)).toBe(all)
  await expect(source(page)).toContainText("Second paragraph. Theirs.")
  await expect(items(other.page)).toHaveCount(0, { timeout: 10_000 })
  await expect(rendered(other.page)).toContainText("First paragraph. Mine and more.")
  await other.close()
})

test("declining and taking back leave the note as it is", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "commenter")
  await caretAfter(other.page, "First paragraph.")
  await other.page.keyboard.type(" One.")
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Two.")
  await expect.poll(() => stored(note)).toEqual([["", " One."], ["", " Two."]])
  await panel(page).getByRole("button", { name: "Show suggestions" }).click()
  await items(page).filter({ hasText: "One." }).getByRole("button", { name: "Decline" }).click()
  await expect(source(other.page)).not.toContainText("One.", { timeout: 10_000 })
  await expect(items(other.page)).toHaveCount(1)
  // Its words are gone from the writer's screen, so they hear whose choice that was.
  const declined = panel(other.page).getByRole("status").filter({ hasText: / declined your suggestion “One\.”\./ })
  await expect(declined).toBeVisible()
  await declined.getByRole("button", { name: "Dismiss" }).click()
  await expect(declined).toHaveCount(0)
  await items(other.page).getByRole("button", { name: "Take back" }).click()
  await expect(source(other.page)).not.toContainText("Two.")
  await expect.poll(() => stored(note)).toEqual([])
  await expect(panel(other.page).getByRole("status")).toHaveText("Type in the note to suggest a change.")
  await expect(items(page)).toHaveCount(0, { timeout: 10_000 })
  expect(shared(note)).toBe(NOTE)
  // The keyboard's undo has nothing of the note's to take back.
  await other.page.keyboard.press("ControlOrMeta+z")
  expect(shared(note)).toBe(NOTE)
  await other.close()
})

test("of two people who decide at once, the second hears who was first", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "editor")
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await panel(other.page).getByRole("button", { name: "Show suggestions" }).click()
  await expect(items(other.page).getByRole("button", { name: "Accept" })).toBeEnabled()
  // Their page does not hear that this one was decided.
  await other.page.route(/get_note_review|note_review_decisions/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.fallback()
  })
  await items(page).getByRole("button", { name: "Accept" }).click()
  await items(other.page).getByRole("button", { name: "Decline" }).click()
  await expect(panel(other.page).getByRole("alert")).toContainText(`${person.email} accepted this suggestion before you did.`, { timeout: 15_000 })
  await expect.poll(() => shared(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. Mine."))
  await other.close()
})

test("suggestions made offline are kept over a reload and sent when the connection is back", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await suggest(page)
  note.fake.offline = true
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Offline.")
  await expect(panel(page)).toContainText("only on this device", { timeout: 10_000 })
  await page.screenshot({ path: test.info().outputPath("offline.png") })
  await page.reload()
  note.fake.offline = false
  await expect(panel(page)).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => stored(note), { timeout: 40_000 }).toEqual([["", " Offline."]])
  expect(shared(note)).toBe(NOTE)
})

test("a suggestion whose words were changed stands apart, and is copied or declined", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await suggest(page)
  await caretAfter(page, "Second paragraph.")
  for (let count = 0; count < "paragraph.".length; count++) await page.keyboard.press("Backspace")
  await page.keyboard.type("sentence.")
  await expect.poll(() => stored(note)).toEqual([["paragraph", "sentence"]])
  await page.waitForTimeout(2_200)
  await typeInNote(note, "Second paragraph.", "Something else entirely.", person.id, "Second paragraph.".length)
  await expect(panel(page).getByRole("heading", { name: "The text of these changed" })).toBeVisible({ timeout: 15_000 })
  await expect(items(page).getByRole("button", { name: "Accept" })).toHaveCount(0)
  await expect(items(page)).toContainText("sentence")
  await expect(source(page)).toContainText("Something else entirely.")
  await page.screenshot({ path: test.info().outputPath("changed.png") })
  await items(page).getByRole("button", { name: "Copy" }).click()
  await items(page).getByRole("button", { name: "Take back" }).click()
  await expect(items(page)).toHaveCount(0)
  expect(shared(note)).toBe(NOTE.replace("Second paragraph.", "Something else entirely."))
})

const RICH = `# Plan

| Name | State |
| --- | --- |
| Alpha | open |

\`\`\`js
const one = 1
\`\`\`

<Callout tone="info">
Inside words.
</Callout>

- First item
- Second item
`
test("suggestions in a table, in code, in a component and across a list are accepted as they are", async ({ page, browser }) => {
  const note = await project(page, { content: RICH, path: "note.mdx" })
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "commenter", "Split")
  const theirs = async (words: string, added: string) => {
    await source(other.page).getByText(words, { exact: false }).first().click()
    await other.page.keyboard.press("End")
    await other.page.keyboard.type(added)
  }
  await source(other.page).getByText("Alpha").first().click()
  await other.page.keyboard.press("Home")
  for (let count = 0; count < 2; count++) await other.page.keyboard.press("ArrowRight")
  for (let count = 0; count < "Alpha".length; count++) await other.page.keyboard.press("Shift+ArrowRight")
  await other.page.keyboard.type("Beta")
  await theirs("const one", "0")
  await theirs("Inside words", " More.")
  await theirs("First item", " here")
  await theirs("Second item", " there")
  const all = RICH.replace("Alpha", "Beta").replace("= 1", "= 10").replace("words.", "words. More.").replace("First item", "First item here").replace("Second item", "Second item there")
  await expect(rendered(other.page)).toContainText("Beta")
  await expect.poll(() => stored(note).length).toBe(5)
  // The fifth suggestion can already exist with only the first few
  // letters. Accept the complete edit, including its final keystrokes.
  await expect.poll(() => stored(note).at(-1)).toEqual(["", " there"])
  await typeInNote(note, "# Plan", "Above.\n\n")
  await other.page.screenshot({ path: test.info().outputPath("rich.png") })
  await panel(page).getByRole("button", { name: "Show suggestions" }).click()
  await expect(items(page).locator("ins").filter({ hasText: "there" })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("rich-editor.png") })
  await panel(page).getByRole("button", { name: "Accept all" }).click()
  await expect.poll(() => shared(note), { timeout: 20_000 }).toBe(`Above.\n\n${all}`)
  await expect(items(other.page)).toHaveCount(0, { timeout: 10_000 })
  await other.close()
})

test("deciding about more than five asks first, and importing and exporting work", async ({ page }) => {
  const words = ["One", "Two", "Three", "Four", "Five", "Six"]
  const content = `# Plan\n\n${words.map((word) => `${word} is here.`).join("\n\n")}\n`
  const note = await project(page, { content })
  await open(page, note)
  await isLive(note)
  await page.evaluate(() => { Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: undefined }) })
  const bundle = {
    format: "elaborating-review", version: 1, path: note.path, base: content,
    suggestions: words.map((word, index) => ({ id: `change-${index}`, from: content.indexOf(word), to: content.indexOf(word) + word.length, expected: word, insert: `${word}!`, sourceIds: [`source:${index}`] })),
    provenance: { label: "Imported from a Word document", annotations: words.map((_, index) => ({ id: `source:${index}`, sourceId: String(index), kind: "ins", author: "Original reviewer" })) },
  }
  // The note went on since the file was made.
  await typeInNote(note, "# Plan", "Above.\n\n")
  await expect(source(page)).toContainText("Above.")
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  const choosing = page.waitForEvent("filechooser")
  await page.getByRole("menuitem", { name: "Import suggestions", exact: true }).click()
  await (await choosing).setFiles({ name: "note.review.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(bundle)) })
  await expect(panel(page).getByRole("heading", { name: "6 suggestions", exact: true })).toBeVisible({ timeout: 15_000 })
  await panel(page).getByRole("button", { name: "Show suggestions" }).click()
  await expect(panel(page)).toContainText("Imported from a Word document")
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  const downloading = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Export suggestions", exact: true }).click()
  const { suggestions, provenance } = JSON.parse(await (await import("node:fs/promises")).readFile((await (await downloading).path())!, "utf8"))
  expect(suggestions.map((item: { insert: string; sourceIds: string[] }) => [item.insert, item.sourceIds])).toEqual(words.map((word, index) => [`${word}!`, [`source:${index}`]]))
  expect(provenance).toEqual(bundle.provenance)
  const asked: string[] = []
  let answer = false
  page.on("dialog", (dialog) => { asked.push(dialog.message()); void (answer ? dialog.accept() : dialog.dismiss()) })
  await panel(page).getByRole("button", { name: "Accept all" }).click()
  await expect.poll(() => asked).toEqual(["Accept all 6 suggestions?"])
  await page.waitForTimeout(500)
  expect(shared(note)).toBe(`Above.\n\n${content}`)
  answer = true
  await panel(page).getByRole("button", { name: "Accept all" }).click()
  await expect.poll(() => shared(note), { timeout: 20_000 }).toBe(`Above.\n\n${words.reduce((text, word) => text.replace(word, `${word}!`), content)}`)
})

test("undo takes back only what this person suggested", async ({ page }) => {
  const note = await project(page)
  await open(page, note, "Rendered")
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Written.")
  await expect.poll(() => shared(note)).toContain("First paragraph. Written.")
  await suggest(page)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" Suggested.")
  await expect.poll(() => stored(note)).toEqual([["", " Suggested."]])
  await typeInNote(note, "Third", "New. ")
  await expect(rendered(page)).toContainText("New. Third")
  for (let count = 0; count < 4; count++) await page.keyboard.press("ControlOrMeta+z")
  await expect(rendered(page)).not.toContainText("Suggested.")
  await expect(rendered(page)).toContainText("First paragraph. Written.")
  await expect.poll(() => stored(note)).toEqual([])
  expect(shared(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. Written.").replace("Third", "New. Third"))
})

test("a commenter's review goes on in place once someone writes in the note", async ({ page }) => {
  const note = await project(page, { role: "commenter" })
  await open(page, note)
  // Nobody writes in it: the review of any other note.
  await menu(page, "Suggest changes")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Before.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => stored(note)).toEqual([["", " Before."]])
  await typeInNote(note, "Third", "Live. ", somebodyElse.id)
  await note.fake.live.rpc(somebodyElse.id, "save_live_note", keys(note))
  await expect(source(page)).toContainText("Live. Third paragraph.", { timeout: 30_000 })
  await expect(panel(page).getByRole("button", { name: "Back to reading" })).toBeVisible()
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" After.")
  await expect.poll(() => stored(note)).toEqual([["", " Before."], ["", " After."]])
  await panel(page).getByRole("button", { name: "Back to reading" }).click()
  await expect(source(page)).not.toContainText("Before.")
  await expect(source(page)).toContainText("Live. Third paragraph.")
})

const comments = (page: Page) => page.getByRole("complementary", { name: "Comments" })
async function comment(page: Page, body: string) {
  const button = page.getByRole("button", { name: "Comment", exact: true })
  await button.hover()
  await page.waitForTimeout(150)
  await button.click()
  const field = comments(page).getByRole("textbox", { name: "New comment" })
  await expect(field).toBeFocused()
  await field.fill(body)
  await field.press("ControlOrMeta+Enter")
}
/** Selects words that were typed just now, right before the caret. */
async function selectBack(page: Page, words: string) {
  for (let count = 0; count < words.length; count++) await page.keyboard.press("Shift+ArrowLeft")
}
const marked = (page: Page) => rendered(page).locator(".comment-highlight")

for (const view of ["Source", "Rendered"])
  test(`a comment on words typed a moment ago stays with them while others write before, after and in them, in ${view}`, async ({ page, browser }) => {
    const note = await project(page)
    await open(page, note, view)
    await isLive(note)
    const other = await join(browser, note, "editor", "Rendered")
    await caretAfter(page, "Second paragraph.")
    await page.keyboard.type(" Words of mine to talk about.")
    await selectBack(page, "Words of mine to talk about.")
    await comment(page, "What about these?")
    await expect(comments(page).getByRole("article").getByText("What about these?")).toBeVisible()
    other.fake.signal(note.id, note.fake.server.projects.get(note.id)!.revision)
    await expect(marked(other.page)).toHaveText(["Words of mine to talk about."], { timeout: 15_000 })
    await typeInNote(note, "# Plan", "Above.\n\n")
    await typeInNote(note, "to talk", "really ")
    await typeInNote(note, "Third", "After. ")
    await note.fake.live.note(note.id, note.path).agent("talk about.", "talk about, says an agent.")
    await expect(rendered(other.page)).toContainText("After. Third")
    await expect(marked(other.page)).toContainText(["Words of mine really to talk about"], { timeout: 15_000 })
    if (view === "Rendered") await expect(marked(page)).toContainText(["Words of mine really to talk about"], { timeout: 15_000 })
    // An agent asked in the thread answers there, after it changed the text.
    const [{ id: thread, fileId }] = note.fake.comments.threads
    note.fake.comments.call(person.id, "reply_comment", { project_id: note.id, file_id: fileId, comment_id: crypto.randomUUID(), thread_id: thread, body: "Changed as you asked." }, { agent: true })
    note.fake.signal(note.id, note.fake.server.projects.get(note.id)!.revision)
    await expect(comments(page).getByRole("article")).toContainText("Changed as you asked.", { timeout: 15_000 })
    await expect(comments(page).getByRole("article")).toHaveCount(1)
    await other.close()
  })

test("a comment on words of a private draft says that others see them in it", { tag: "@private-draft" }, async ({ page }) => {
  const note = await project(page, { live: "manual" })
  await open(page, note)
  await isLive(note)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" Not saved yet.")
  await selectBack(page, "Not saved yet.")
  await comment(page, "Is this right?")
  const said = page.getByRole("status").filter({ hasText: "These words are private until you save. In your comment others see them right away." })
  await expect(said).toBeVisible()
  await expect(comments(page).getByRole("article").getByText("Is this right?")).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("draft-comment.png") })
  await said.getByRole("button", { name: "Dismiss" }).click()
  await expect(said).toHaveCount(0)
  // Words that everyone has say nothing.
  await caretAfter(page, "First paragraph.")
  await selectBack(page, "paragraph.")
  await comment(page, "And this?")
  await expect(comments(page).getByRole("article").getByText("And this?")).toBeVisible()
  await expect(said).toHaveCount(0)
  // Once the note is saved it is not true any more.
  await caretAfter(page, "Third paragraph.")
  await page.keyboard.type(" Nor this.")
  await selectBack(page, "Nor this.")
  await comment(page, "And that?")
  await expect(said).toBeVisible()
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => shared(note)).toContain("Nor this.")
  await expect(said).toHaveCount(0)
})

test("while suggesting, a comment is on the note's own words, and not on words that are only suggested", async ({ page }) => {
  const note = await project(page)
  await open(page, note, "Split")
  await isLive(note)
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Suggested.")
  await expect.poll(() => stored(note)).toEqual([["", " Suggested."]])
  await selectBack(page, "Suggested.")
  await page.getByRole("button", { name: "Comment", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "only a suggestion" })).toBeVisible()
  await caretAfter(page, "Second paragraph.")
  await selectBack(page, "Second paragraph.")
  await comment(page, "Which one?")
  await expect(comments(page).getByRole("article")).toContainText("Second paragraph.")
  await expect(marked(page)).toHaveText(["Second paragraph."])
  await expect(rendered(page).locator(".suggestion-highlight")).toHaveAttribute("title", "You suggest this")
  expect(note.fake.comments.threads.map(({ anchor }) => anchor)).toMatchObject([{ position: { start: NOTE.indexOf("Second") } }])
  await rendered(page).locator(".suggestion-highlight").click()
  await page.screenshot({ path: test.info().outputPath("comment.png") })
})

test("on a phone, suggestions are made, accepted and left again while others write", { tag: "@mobile-parity" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const note = await project(page)
  await open(page, note, "Rendered")
  await isLive(note)
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Suggested.")
  await expect.poll(() => stored(note)).toEqual([["", " Suggested."]])
  await typeInNote(note, "Third", "Meanwhile. ")
  await expect(rendered(page)).toContainText("Meanwhile. Third paragraph.")
  await expect(rendered(page)).toContainText("First paragraph. Suggested.")
  await page.screenshot({ path: test.info().outputPath("phone.png") })
  const results = await new AxeBuilder({ page }).include('[aria-label="Suggestions"]').analyze()
  expect(results.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
  if (test.info().project.name.endsWith("shared"))
    for (const button of await panel(page).getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await items(page).getByRole("button", { name: "Accept" }).click()
  await expect.poll(() => shared(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. Suggested.").replace("Third", "Meanwhile. Third"))
  await expect(items(page)).toHaveCount(0)
  await panel(page).getByRole("button", { name: "Back to writing" }).click()
  await expect(panel(page)).toHaveCount(0)
  await expect(rendered(page)).toContainText("First paragraph. Suggested.")
})

test("live editing is switched off while someone suggests: the note goes on, and nothing suggested is lost", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Stored.")
  await expect.poll(() => stored(note)).toEqual([["", " Stored."]])
  note.fake.live.enabled = false
  await page.keyboard.type(" And more.")
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(page.getByText("Live editing is off for now. Save as usual.").first()).toBeVisible({ timeout: 30_000 })
  // The ordinary review has what the project has, also what was typed meanwhile, and the text is still the note's.
  await expect(panel(page)).toContainText("Stored. And more.", { timeout: 20_000 })
  expect(stored(note)).toEqual([["", " Stored. And more."]])
  expect(note.fake.server.content(note.id, note.path)).toBe(NOTE)
  await page.screenshot({ path: test.info().outputPath("off.png") })
})

test("a note that is embedded in another shows its own text, and not what is suggested for it", async ({ page }) => {
  const note = await project(page, { content: "# Plan\n\nChild paragraph.\n", path: "child.md" })
  const parent = '# Plan\n\nParent paragraph.\n\n<Document src="child.md" title="Child" />\n'
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "parent.mdx", content: parent }])
  await open(page, note)
  await isLive(note)
  await suggest(page)
  await caretAfter(page, "Child paragraph.")
  await page.keyboard.type(" Suggested.")
  await expect.poll(() => stored(note)).toEqual([["", " Suggested."]])
  await page.getByRole("button", { name: "parent.mdx", exact: true }).click()
  await showView(page, "Rendered")
  const child = rendered(page).locator('[data-document-embed="child.md"]').frameLocator("iframe").locator("body")
  await expect(child).toContainText("Child paragraph.", { timeout: 20_000 })
  await expect(child).not.toContainText("Suggested")
})

test("someone who suggests goes on suggesting when the note is renamed", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Before.")
  await expect.poll(() => stored(note)).toEqual([["", " Before."]])
  const { revision, files } = note.fake.server.projects.get(note.id)!
  const { version } = [...files.values()].find(({ path }) => path === note.path)!
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "move", path: note.path, to: "plans.md", base_version: version }])
  note.fake.signal(note.id, revision + 1)
  await expect(page.getByRole("tab", { name: "plans.md" })).toBeVisible({ timeout: 20_000 })
  await expect(panel(page).getByRole("button", { name: "Back to writing" })).toBeVisible({ timeout: 15_000 })
  await expect(panel(page)).toHaveCount(1)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" After.")
  await expect.poll(() => stored(note)).toEqual([["", " Before."], ["", " After."]])
  expect(note.fake.live.note(note.id, "plans.md").source()).toBe(NOTE)
})

test("a note that goes live under someone who suggests keeps suggesting, and their words stay out of the note", async ({ page }) => {
  const note = await project(page)
  // The first answer about live editing takes its time.
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route(/\/rpc\/read_live_note$/, async (route) => {
    await held
    await route.fallback()
  })
  await open(page, note)
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Before.")
  await expect.poll(() => stored(note)).toEqual([["", " Before."]])
  answer()
  await isLive(note)
  await expect(panel(page).getByRole("button", { name: "Back to writing" })).toBeVisible({ timeout: 15_000 })
  await expect(panel(page)).toHaveCount(1)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" After.")
  await expect.poll(() => stored(note)).toEqual([["", " Before."], ["", " After."]])
  expect(shared(note)).toBe(NOTE)
})

const line = (page: Page, view: string, words: string) => (view === "Source" ? source(page).locator(".view-line, .cm-line") : rendered(page).locator("p")).filter({ hasText: words }).first()
for (const view of ["Source", "Rendered"])
  test(`a click in suggested words puts the caret there, for whoever suggests and whoever writes, in ${view}`, async ({ page, browser }) => {
    const note = await project(page)
    await open(page, note, view)
    await isLive(note)
    const other = await join(browser, note, "commenter", view)
    await caretAfter(other.page, "Second paragraph.")
    await other.page.keyboard.type(" alpha omega")
    await expect.poll(() => stored(note)).toEqual([["", " alpha omega"]])
    await other.page.waitForTimeout(700)
    await (view === "Source" ? source(other.page).locator(".suggestion-highlight") : rendered(other.page).locator(".suggestion-highlight")).last().click()
    await other.page.keyboard.type("X")
    await expect(line(other.page, view, "Second paragraph.")).toHaveText(/X/)
    await expect.poll(() => stored(note).map(([, insert]) => insert).join()).toMatch(/^ .*X/)
    // The entry in the panel says which one was chosen, without taking the keyboard.
    await expect(items(other.page)).toHaveAttribute("aria-current", "true")
    // Now words that a suggestion would replace, in the text of whoever writes.
    await caretAfter(other.page, "Third paragraph.")
    await selectBack(other.page, "paragraph.")
    await other.page.keyboard.type("part.")
    await expect(items(page).or(panel(page).getByRole("heading", { name: "2 suggestions" })).first()).toBeVisible({ timeout: 10_000 })
    const marks = (view === "Source" ? source(page) : rendered(page)).locator(".suggestion-highlight")
    await expect(marks.first()).toBeVisible()
    await marks.first().click()
    const chosen = items(page).filter({ hasText: "agraph" }),
      list = panel(page).getByRole("button", { name: "suggestions" })
    await expect(chosen).toHaveAttribute("aria-current", "true")
    await expect(list).toHaveAttribute("aria-expanded", "true")
    await expect(chosen).not.toBeFocused()
    await list.click()
    await expect(list).toHaveAttribute("aria-expanded", "false")
    await page.waitForTimeout(700)
    // The list opens above the text: not between the two clicks of a double click, which would hit another line.
    const words = (await marks.first().boundingBox())!
    await page.mouse.dblclick(words.x + words.width / 2, words.y + words.height / 2, { delay: 40 })
    await page.keyboard.type("Y")
    await expect.poll(() => shared(note)).toMatch(/Third .*Y/)
    await expect(list).toHaveAttribute("aria-expanded", "true")
    await other.close()
  })

test("an editor who reloads and types at once goes on writing, although others suggest", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "commenter")
  await caretAfter(other.page, "First paragraph.")
  await other.page.keyboard.type(" one.")
  await expect.poll(() => stored(note)).toEqual([["", " one."]])
  // The live text takes its time, so what is typed first is typed in the ordinary editor.
  let slow = false
  await page.route(/\/assets\/openLive-[^/]*\.js$/, async (route) => {
    if (slow) await new Promise((resolve) => setTimeout(resolve, 4_000))
    await route.fallback()
  })
  slow = true
  await page.reload()
  await expect(source(page)).toContainText("Plan", { timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await caretAfter(page, "Third paragraph.")
  await page.keyboard.type(" LATER")
  await expect.poll(() => shared(note), { timeout: 30_000 }).toBe(NOTE.replace("Third paragraph.", "Third paragraph. LATER"))
  await page.keyboard.type(" on")
  await expect.poll(() => shared(note)).toContain("Third paragraph. LATER on")
  await expect(panel(page).getByRole("heading", { name: "1 suggestion", exact: true })).toBeVisible()
  expect(stored(note)).toEqual([["", " one."]])
  await other.close()
})

test("a comment on a word that others also use stays where it was when that word is changed", async ({ page }) => {
  const table = "# Plan\n\n| Task | State |\n| --- | --- |\n| Write intro | open |\n| Write end | open |\n"
  const note = await project(page, { content: table })
  await open(page, note)
  await isLive(note)
  await source(page).getByText("Write intro").first().click()
  await page.keyboard.press("End")
  for (let count = 0; count < 2; count++) await page.keyboard.press("ArrowLeft")
  await selectBack(page, "open")
  await comment(page, "Is the intro still open?")
  const intro = page.getByRole("button", { name: "1 thread on line 5" }),
    said = comments(page).getByRole("article")
  await expect(intro).toBeVisible()
  await typeInNote(note, "open |\n| Write end", "closed", person.id, 4)
  await expect(source(page)).toContainText("closed")
  await page.waitForTimeout(1_500)
  await expect(intro).toBeVisible()
  await expect(said).toHaveAccessibleName("Comments on “closed”")
  // Its row goes: the comment has no words left, and says so instead of moving to the other row.
  await typeInNote(note, "| Write intro", "", person.id, "| Write intro | closed |\n".length)
  await expect(source(page)).not.toContainText("Write intro")
  await expect(page.getByRole("button", { name: /thread on line/ })).toHaveCount(0)
})

test("with as many suggestions as a note holds, one more waits, and a reload still shows them all", async ({ page, appErrors }) => {
  appErrors.expect("A note holds at most 256 suggestions.")
  const many = 256
  const content = `# Plan\n\n${Array.from({ length: many }, (_, index) => `Row ${index}.`).join("\n\n")}\n\nThe end.\n`
  const note = await project(page, { content })
  await open(page, note)
  await isLive(note)
  note.fake.server.share(note.id, somebodyElse.id, "commenter")
  const suggestions = Array.from({ length: many }, (_, index) => {
    const at = content.indexOf(`Row ${index}.`) + `Row ${index}.`.length
    return { id: `many-${index}`, from: at, to: at, expected: "", insert: " more" }
  })
  await note.fake.reviews.call(somebodyElse.id, "save_note_review", {
    project_id: note.id, file_id: keys(note).file_id, review_id: crypto.randomUUID(), expected_version: null,
    base_version: note.fake.live.note(note.id, note.path).version, mutation_id: crypto.randomUUID(), payload: { base: content, suggestions },
  })
  note.fake.signal(note.id, note.fake.server.projects.get(note.id)!.revision)
  await suggest(page)
  await expect(items(page)).toHaveCount(many, { timeout: 15_000 })
  await caretAfter(page, "Plan")
  await page.keyboard.type(" mine")
  const full = "A note holds at most 256 suggestions."
  await expect(panel(page).getByRole("alert")).toContainText(full)
  await page.reload()
  await suggest(page)
  await expect(items(page)).toHaveCount(many + 1, { timeout: 30_000 })
  await expect(panel(page).getByRole("alert")).toContainText(full)
  await expect(panel(page)).not.toContainText("too_big")
  expect(stored(note)).toHaveLength(many)
  // One goes, and there is room.
  await items(page).getByRole("button", { name: "Decline", exact: true }).first().click()
  await expect.poll(() => stored(note).map(([, insert]) => insert), { timeout: 20_000 }).toContain(" mine")
  expect(stored(note)).toHaveLength(many)
})

test("a suggestion behind words of a private draft waits for them, and keeps its place", { tag: "@private-draft" }, async ({ page }) => {
  const note = await project(page, { live: "manual" })
  await open(page, note)
  await isLive(note)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" private tail")
  await suggest(page)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" and suggested")
  await expect(items(page)).toContainText("Only on this device", { timeout: 10_000 })
  await expect(items(page).getByRole("button", { name: "Accept" })).toBeDisabled()
  // Away from the draft nothing waits.
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Free.")
  await expect.poll(() => stored(note)).toEqual([["", " Free."]])
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => stored(note), { timeout: 15_000 }).toEqual([["", " Free."], ["", " and suggested"]])
  await items(page).filter({ hasText: "and suggested" }).getByRole("button", { name: "Accept" }).click()
  await expect.poll(() => shared(note)).toBe(NOTE.replace("Second paragraph.", "Second paragraph. private tail and suggested"))
  await expect(source(page)).toContainText("Second paragraph. private tail and suggested")
})

test("what someone writes in another person's suggestion is theirs, and they can take it back", async ({ page, browser }) => {
  const note = await project(page, { role: "commenter" })
  await typeInNote(note, "# Plan", "", somebodyElse.id)
  await open(page, note)
  await expect(panel(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible({ timeout: 30_000 })
  // The owner suggests in a note of their own.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const owner = await context.newPage()
  const fake = await fakeSupabase(owner, { server: note.fake.server, live: true, as: somebodyElse })
  await signedIn(owner, session(somebodyElse))
  await open(owner, { ...note, fake })
  await isLive(note, somebodyElse.id)
  await suggest(owner)
  await caretAfter(owner, "Second paragraph.")
  await owner.keyboard.type(" alpha omega")
  await expect(source(page)).toContainText("alpha omega", { timeout: 15_000 })
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" MINE")
  const mine = items(page).filter({ hasText: "MINE" })
  await expect(mine).toContainText("You")
  await expect(mine).toContainText(`${somebodyElse.email}’s suggestion`)
  await expect(items(page).filter({ hasNotText: "MINE" })).toContainText("alpha omega")
  await expect(items(page)).toHaveCount(2)
  await page.screenshot({ path: test.info().outputPath("in-theirs.png") })
  await mine.getByRole("button", { name: "Take back" }).click()
  await expect(source(page)).toContainText("Second paragraph. alpha omega")
  await expect(source(page)).not.toContainText("MINE")
  await expect(items(page)).toHaveCount(1)
  await expect(panel(page)).toContainText("Suggestions saved.")
  expect(stored(note)).toEqual([["", " alpha omega"]])
  await context.close()
})

test("a suggestion that is typed without a pause is not stored over and over when others change the note", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "commenter")
  await caretAfter(other.page, "First paragraph.")
  await other.page.keyboard.type(" One.")
  await expect.poll(() => stored(note)).toEqual([["", " One."]])
  await panel(page).getByRole("button", { name: "Show suggestions" }).click()
  const asked = { stored: 0, files: 0 },
    said: (string | null)[] = []
  other.page.on("request", (request) => (asked.stored += Number(request.url().endsWith("/rpc/save_note_review"))))
  page.on("request", (request) => (asked.files += Number(/\/rpc\/list_projects|\/project_files\?/.test(request.url()))))
  await caretAfter(other.page, "Second paragraph.")
  const began = Date.now()
  const typing = (async () => {
    for (const letter of " a suggestion that takes some seconds to write, and nobody waits for its end") {
      await other.page.keyboard.type(letter)
      await other.page.waitForTimeout(80)
      if (letter === " ") said.push(await panel(other.page).locator(".local-suggestions-status").textContent())
    }
  })()
  await items(page).filter({ hasText: "One." }).getByRole("button", { name: "Accept", exact: true }).click()
  await expect.poll(() => shared(note)).toContain("First paragraph. One.")
  await typeInNote(note, "Third", "Theirs. ")
  await typing
  // About every three seconds, and nobody loads the project's files again for it.
  const seconds = (Date.now() - began) / 1000
  expect(asked.stored).toBeLessThanOrEqual(Math.ceil(seconds / 3) + 2)
  expect(asked.files).toBeLessThan(12)
  // It does not go back and forth between two sentences for as long as they type.
  expect(said.slice(2).every((text) => text === "Saving suggestions…")).toBe(true)
  await expect.poll(() => stored(note), { timeout: 10_000 }).toEqual([["", " a suggestion that takes some seconds to write, and nobody waits for its end"]])
  await expect(panel(other.page).getByText("Suggestions saved.")).toBeVisible()
  await expect(source(other.page)).toContainText("Theirs. Third paragraph.")
  await other.close()
})

test("what is suggested right before the note is closed is stored all the same", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await suggest(page)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" One.")
  await expect.poll(() => stored(note)).toEqual([["", " One."]])
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" Two.")
  await page.getByRole("tab", { name: /^note\.md/ }).locator('[data-slot="tab-close"]').click()
  await expect(page.getByRole("tab", { name: /^note\.md/ })).toHaveCount(0)
  await expect.poll(() => stored(note)).toEqual([["", " One."], ["", " Two."]])
})

test("suggesting ends with the right to suggest, and comes back with it", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "commenter"),
    word = other.page.locator("[data-live-word]").first()
  const becomes = (role: Role) => {
    note.fake.server.share(note.id, somebodyElse.id, role)
    other.fake.signal(note.id, note.fake.server.projects.get(note.id)!.revision)
  }
  await caretAfter(other.page, "First paragraph.")
  await other.page.keyboard.type(" One.")
  await expect.poll(() => stored(note)).toEqual([["", " One."]])
  await expect(word).toHaveText("Suggesting")
  becomes("viewer")
  await expect(word).toHaveText("View only", { timeout: 20_000 })
  await expect(other.page.getByText("What you type is a suggestion.")).toHaveCount(0)
  await expect(other.page.getByText("Type in the note to suggest a change.")).toHaveCount(0)
  // They see the note as it is, and who suggests what.
  await expect(source(other.page)).not.toContainText("One.")
  await panel(other.page).getByRole("button", { name: "Show suggestions" }).click()
  await expect(items(other.page).getByRole("button", { name: "Take back" })).toBeDisabled()
  becomes("commenter")
  await expect(word).toHaveText("Suggesting", { timeout: 20_000 })
  await expect(source(other.page)).toContainText("First paragraph. One.")
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Two.")
  await expect.poll(() => stored(note)).toEqual([["", " One."], ["", " Two."]])
  expect(shared(note)).toBe(NOTE)
  await other.close()
})

test("a commenter who reloads offline is told that what they suggested is kept", async ({ page }) => {
  const note = await project(page, { role: "commenter" })
  await typeInNote(note, "# Plan", "", somebodyElse.id)
  await open(page, note)
  await expect(panel(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible({ timeout: 30_000 })
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" sent.")
  await expect.poll(() => stored(note)).toEqual([["", " sent."]])
  note.fake.offline = true
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" notsent.")
  await expect(panel(page)).toContainText("only on this device", { timeout: 10_000 })
  await page.reload()
  const said = page.getByText("Your suggestions that were not sent yet are kept in this browser.")
  await expect(said).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: test.info().outputPath("kept.png") })
  note.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect.poll(() => stored(note), { timeout: 40_000 }).toEqual([["", " sent."], ["", " notsent."]])
  await expect(said).toHaveCount(0)
})

test("a suggestion that was not sent before the note was deleted is there when the note is recovered", async ({ page, appErrors }) => {
  appErrors.expect("This note was deleted")
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await suggest(page)
  note.fake.offline = true
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" notsent.")
  await expect(panel(page)).toContainText("only on this device", { timeout: 10_000 })
  const change = async (change: (file: { version: number } | undefined) => Parameters<ReturnType<FakeSupabase["server"]["remote"]>["saveFiles"]>[2][number]) => {
    const { server } = note.fake
    const saved = await server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [change(server.projects.get(note.id)!.files.get(note.path))])
    if (saved.status === "conflict") throw new Error("The file changed meanwhile")
    note.fake.offline = false
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    note.fake.signal(note.id, saved.project.revision)
  }
  await change((file) => ({ op: "delete", path: note.path, base_version: file!.version }))
  const deleted = page.getByText("This note was deleted, or you no longer have access to it.")
  await expect(deleted).toBeVisible({ timeout: 30_000 })
  await expect(source(page)).toContainText("Second paragraph. notsent.")
  await page.waitForTimeout(1500)
  await expect(page.getByText("You can no longer change these suggestions.")).toHaveCount(0)
  // As from the history: the same text under the same path, and another file.
  await change(() => ({ op: "put", path: note.path, content: NOTE }))
  await expect(deleted).toHaveCount(0, { timeout: 30_000 })
  await isLive(note)
  await expect.poll(() => stored(note), { timeout: 40_000 }).toEqual([["", " notsent."]])
  await expect(items(page)).toHaveCount(1)
  // They go on suggesting: nothing they type now lands in the note.
  await expect(source(page)).toContainText("Second paragraph. notsent.")
  await caretAfter(page, "Third paragraph.")
  await page.keyboard.type(" Suggested.")
  await expect.poll(() => stored(note), { timeout: 40_000 }).toEqual([["", " notsent."], ["", " Suggested."]])
  expect(shared(note)).toBe(NOTE)
})

test("making a word bold is one suggestion, and so is taking that away", async ({ page }) => {
  const note = await project(page, { content: NOTE.replace("Third", "**Third**") })
  await open(page, note, "Rendered")
  await isLive(note)
  await suggest(page)
  await rendered(page).getByText("Second paragraph.").dblclick({ position: { x: 12, y: 8 } })
  await page.keyboard.press("ControlOrMeta+b")
  await expect.poll(() => stored(note)).toEqual([["Second", "**Second**"]])
  await expect(items(page)).toHaveCount(1)
  // Two clicks without any time between them leave the selection where it was.
  await rendered(page).getByText("Third").dblclick({ delay: 40 })
  await page.keyboard.press("ControlOrMeta+b")
  await expect.poll(() => stored(note)).toEqual([["Second", "**Second**"], ["**Third**", "Third"]])
  await items(page).first().getByRole("button", { name: "Accept" }).click()
  await expect.poll(() => shared(note)).toBe(NOTE.replace("Second", "**Second**").replace("Third", "**Third**"))
})

test("someone who suggests is told that embedded documents are not shown meanwhile", async ({ page }) => {
  const note = await project(page, { content: '# Plan\n\nParent paragraph.\n\n<Document src="child.md" title="Child" />\n', path: "parent.mdx" })
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "child.md", content: "# Child\n" }])
  await open(page, note, "Rendered")
  await isLive(note)
  await suggest(page)
  const embed = rendered(page).locator('[data-document-embed="child.md"]')
  await expect(embed).toContainText("Embedded documents are not shown while you suggest changes.")
})

test("an editor who becomes a commenter while typing is told so, and goes on suggesting", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "editor")
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" before")
  await expect.poll(() => shared(note)).toContain(" before")
  note.fake.server.share(note.id, somebodyElse.id, "commenter")
  // Long enough for the first of it to be refused while they still type.
  await other.page.keyboard.type(" and after the change of role", { delay: 60 })
  other.fake.signal(note.id, note.fake.server.projects.get(note.id)!.revision)
  await expect(other.page.getByText("You cannot change this note any more.")).toBeVisible({ timeout: 20_000 })
  await expect(other.page.getByText("This note was deleted")).toHaveCount(0)
  await expect(panel(other.page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible({ timeout: 20_000 })
  await caretAfter(other.page, "Third paragraph.")
  await other.page.keyboard.type(" Suggested.")
  await expect.poll(() => stored(note)).toEqual([["", " Suggested."]])
  await other.close()
})
