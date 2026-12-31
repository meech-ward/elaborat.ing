import { clickAt, press } from "./rendered-support.ts"
import { readdirSync, readFileSync } from "node:fs"
import { unzipSync } from "fflate"
import { proposedSource } from "../../src/features/suggestions/review.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import AxeBuilder from "./axe.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, liveEverywhere, person, quiet, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Local suggestions have their own working source. Neither typing nor Save
// in review may change the ordinary file draft, sync it, or export it.
test.describe.configure({ timeout: 60_000 })
test.use({ viewport: { width: 1280, height: 900 } })

const PATH = "notes/review.mdx"
const FIRST = "The first paragraph stays precise."
const SECOND = "The second paragraph stays independent."
const NOTE = `export const hidden = { marker: "Keep this JSX and emoji 🙂" }\n\n# Review\n\n${FIRST}\n\n${SECOND}\n\n<Badge variant="secondary">Accepted component</Badge>\n`
const STALE_REVIEW = "The accepted file changed or moved. These suggestions need a new review before acceptance."
const frameOf = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]:visible')
const sourceOf = (page: Page) => page.locator(".monaco-editor:visible .view-lines").first()
const reviewOf = (page: Page) => page.locator('[aria-label="Suggestions"]')

async function openNote(page: Page, source = NOTE, path = PATH, files: Record<string, string> = {}) {
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Suggestion experiment")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries({ [path]: source, ...files })
    .map(([path, content]) => ({ op: "put" as const, path, content })))
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  await showView(page, "Source")
  await expect(sourceOf(page)).toContainText("# Review")
  return { fake, id }
}

async function startSuggesting(page: Page) {
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Suggest changes", exact: true }).click()
  await expect(reviewOf(page)).toBeVisible()
  await expect(reviewOf(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible()
}

async function replaceSourceLine(page: Page, before: string, after: string) {
  await showView(page, "Source")
  const lines = sourceOf(page).locator(".view-line")
  const original = lines.filter({ hasText: before })
  await expect(original).toHaveText(before)
  await original.click()
  await press(page, "Home")
  await press(page, "Shift+End")
  await page.keyboard.insertText(after)
  await expect(lines.filter({ hasText: after })).toHaveText(after)
}

async function typeAtParagraphEnd(page: Page, text: string, addition: string) {
  await showView(page, "Rendered")
  const paragraph = frameOf(page).locator('.ProseMirror[contenteditable="true"] p').filter({ hasText: text }).first()
  await expect(paragraph).toContainText(text)
  await clickAt(page, text, text.length - 1, 'iframe[title="Isolated document preview"]:visible')
  await page.keyboard.press("ArrowRight")
  await page.keyboard.type(addition)
  await expect(paragraph).toHaveText(`${text}${addition}`)
}

async function leaveReviewAndSave(page: Page) {
  await reviewOf(page).getByRole("button", { name: "Return to editing", exact: true }).click()
  await expect(reviewOf(page)).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+s")
}

async function projectZip(page: Page) {
  await page.getByRole("button", { name: "Suggestion experiment, project menu", exact: true }).click()
  const downloading = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Download project", exact: true }).click()
  const download = await downloading
  return unzipSync(new Uint8Array(readFileSync((await download.path())!)))
}

async function changedOnServer(fake: FakeSupabase, id: string, content: string) {
  const version = fake.server.projects.get(id)!.files.get(PATH)!.version
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: PATH, content, base_version: version }])
  fake.signal(id, fake.server.projects.get(id)!.revision)
}

test("Source and Rendered share local suggestions while Save and project download retain accepted MDX", { tag: "@ordinary-editor" }, async ({ page }) => {
  const { fake, id } = await openNote(page)
  await startSuggesting(page)
  await replaceSourceLine(page, FIRST, `${FIRST} Suggested in source.`)
  await expect(sourceOf(page)).toContainText("# Review")
  await typeAtParagraphEnd(page, SECOND, " Suggested in rendered.")
  await page.keyboard.press("ControlOrMeta+s")
  await quiet(fake, 1_500)
  expect(fake.server.content(id, PATH)).toBe(NOTE)
  await expect(page.getByRole("tab", { name: `${PATH}, unsaved changes`, exact: true })).toHaveCount(0)
  await page.evaluate(() => { Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: undefined }) })
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  const exporting = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Export", exact: true }).click()
  const exported = await exporting
  expect(readFileSync((await exported.path())!, "utf8")).toBe(NOTE)
  const zip = await projectZip(page)
  expect(new TextDecoder().decode(zip[PATH])).toBe(NOTE)
  expect(Object.keys(zip)).toEqual([PATH])

  await showView(page, "Source")
  await expect(sourceOf(page)).toContainText("Suggested in source.")
  await expect(sourceOf(page)).toContainText("Suggested in rendered.")
  await expect(sourceOf(page)).toContainText('export const hidden = { marker: "Keep this JSX and emoji 🙂" }')
  await expect(sourceOf(page)).toContainText('<Badge variant="secondary">Accepted component</Badge>')
  await reviewOf(page).getByRole("button", { name: "Accept all", exact: true }).click()
  await leaveReviewAndSave(page)
  await expect.poll(() => fake.server.content(id, PATH)).toBe(NOTE.replace(FIRST, `${FIRST} Suggested in source.`).replace(SECOND, `${SECOND} Suggested in rendered.`))
})

test("a reload restores local proposals without syncing them, and Reject all restores accepted source", { tag: "@ordinary-editor" }, async ({ page }) => {
  const { fake, id } = await openNote(page)
  await startSuggesting(page)
  await replaceSourceLine(page, FIRST, "A local replacement kept across reload.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect(reviewOf(page).getByRole("status")).toHaveText("Suggestions saved to the project.")
  await page.reload()
  await expect(reviewOf(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible({ timeout: 15_000 })
  await showView(page, "Source")
  await expect(sourceOf(page)).toContainText("A local replacement kept across reload.")
  expect(fake.server.content(id, PATH)).toBe(NOTE)
  await expect(reviewOf(page).getByRole("button", { name: "Return to editing", exact: true })).toBeDisabled()
  await reviewOf(page).getByRole("button", { name: "Reject all", exact: true }).click()
  await expect(sourceOf(page)).toContainText(FIRST)
  await expect(sourceOf(page)).not.toContainText("A local replacement")
  await leaveReviewAndSave(page)
  await quiet(fake, 1_500)
  expect(fake.server.content(id, PATH)).toBe(NOTE)
})

test("separate suggestions can be rejected and accepted individually", { tag: "@ordinary-editor" }, async ({ page, browserName }) => {
  const { fake, id } = await openNote(page)
  await startSuggesting(page)
  await typeAtParagraphEnd(page, FIRST, " Reject this addition.")
  await typeAtParagraphEnd(page, SECOND, " Keep this addition.")
  const review = reviewOf(page)
  await expect(review.getByRole("button", { name: "Reject suggestion", exact: true })).toHaveCount(2)
  if (browserName === "chromium") {
    await expect(review.getByRole("status")).toHaveText("Suggestions saved to the project.")
    await expect(review.getByRole("button", { name: "Accept all", exact: true })).toBeEnabled()
    await page.screenshot({ path: "/tmp/elaborating-suggesting-preview.png" })
  }
  await review.getByRole("button", { name: "Reject suggestion", exact: true }).first().click()
  await expect(frameOf(page).locator("p").filter({ hasText: FIRST }).first()).toHaveText(FIRST)
  await expect(frameOf(page).locator("p").filter({ hasText: SECOND }).first()).toHaveText(`${SECOND} Keep this addition.`)
  await review.getByRole("button", { name: "Accept suggestion", exact: true }).click()
  await leaveReviewAndSave(page)
  await expect.poll(() => fake.server.content(id, PATH)).toBe(NOTE.replace(SECOND, `${SECOND} Keep this addition.`))
})

test("undo in Rendered undoes a Source proposal and redo retains it as a proposal", { tag: "@ordinary-editor" }, async ({ page }) => {
  const { fake, id } = await openNote(page)
  await startSuggesting(page)
  await sourceOf(page).click()
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home")
  for (let line = 0; line < 4; line++) await page.keyboard.press("ArrowDown")
  await press(page, "End")
  await page.keyboard.type("UNDO")
  await expect(sourceOf(page)).toContainText(`${FIRST}UNDO`)
  await showView(page, "Rendered")
  const paragraph = frameOf(page).locator("p").filter({ hasText: FIRST }).first()
  await expect(paragraph).toHaveText(`${FIRST}UNDO`)
  await paragraph.click()
  await page.keyboard.press("ControlOrMeta+z")
  await expect(paragraph).toHaveText(FIRST)
  await expect(reviewOf(page).getByRole("button", { name: "Accept suggestion", exact: true })).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(paragraph).toHaveText(`${FIRST}UNDO`)
  await page.keyboard.press("ControlOrMeta+s")
  await quiet(fake, 1_500)
  expect(fake.server.content(id, PATH)).toBe(NOTE)
  await reviewOf(page).getByRole("button", { name: "Reject all", exact: true }).click()
  await leaveReviewAndSave(page)
})

test("a changed accepted file blocks acceptance and preserves both the server content and proposal", { tag: "@ordinary-editor" }, async ({ page, appErrors }) => {
  appErrors.expect(STALE_REVIEW)
  const { fake, id } = await openNote(page)
  await startSuggesting(page)
  await replaceSourceLine(page, FIRST, `${FIRST} Proposed earlier.`)
  await expect(reviewOf(page).getByRole("status")).toHaveText("Suggestions saved to the project.")
  const remoteText = NOTE.replace(SECOND, "Changed on another device.")
  await changedOnServer(fake, id, remoteText)
  const review = reviewOf(page)
  await expect(review).toContainText(STALE_REVIEW)
  await expect(review.getByRole("button", { name: "Accept all", exact: true })).toBeDisabled()
  const accepts = review.getByRole("button", { name: "Accept suggestion", exact: true })
  await expect(accepts).not.toHaveCount(0)
  for (const button of await accepts.all()) await expect(button).toBeDisabled()
  await expect(sourceOf(page)).toContainText("Proposed earlier.")
  await page.keyboard.press("ControlOrMeta+s")
  await quiet(fake, 1_500)
  expect(fake.server.content(id, PATH)).toBe(remoteText)
})

test("a moved file cannot accept its earlier local proposal, and the proposal can be exported for recovery", { tag: "@ordinary-editor" }, async ({ page, appErrors }) => {
  appErrors.expect(STALE_REVIEW)
  const { fake, id } = await openNote(page)
  await startSuggesting(page)
  const proposed = NOTE.replace(FIRST, `${FIRST} Kept for recovery.`)
  await replaceSourceLine(page, FIRST, `${FIRST} Kept for recovery.`)
  await page.keyboard.press("ControlOrMeta+s")
  await expect(reviewOf(page).getByRole("status")).toHaveText("Suggestions saved to the project.")
  const version = fake.server.projects.get(id)!.files.get(PATH)!.version
  const movedPath = "notes/moved.mdx"
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [{ op: "move", path: PATH, to: movedPath, base_version: version }])
  fake.signal(id, fake.server.projects.get(id)!.revision)
  const review = reviewOf(page)
  await expect(review.getByRole("button", { name: "Accept all", exact: true })).toBeDisabled()
  await page.evaluate(() => { Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: undefined }) })
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  const downloading = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Export proposed source", exact: true }).click()
  const download = await downloading
  expect(readFileSync((await download.path())!, "utf8")).toBe(proposed)
  expect(fake.server.content(id, movedPath)).toBe(NOTE)
  expect(fake.server.content(id, PATH)).toBeUndefined()
})

test("a commenter can propose a change while canonical source and review decisions stay read-only", async ({ page }) => {
  const server = new FakeProjectServer()
  const owner = server.remote("5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f")
  const id = crypto.randomUUID()
  await owner.createProject(id, "Their notes")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: PATH, content: NOTE }])
  server.share(id, person.id, "commenter")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${PATH}`, APP_URL).href)
  await expect(page.getByRole("banner").getByText("You can read and comment on this project.")).toBeVisible({ timeout: 15_000 })
  await showView(page, "Source")
  await sourceOf(page).click()
  await page.keyboard.type("Must stay read-only.")
  await expect(sourceOf(page)).not.toContainText("Must stay read-only.")
  await startSuggesting(page)
  await replaceSourceLine(page, FIRST, "Proposal from the commenter.")
  const review = reviewOf(page)
  await expect(review.getByRole("status")).toHaveText("Suggestions saved to the project.")
  const savedReview = () => [...fake.reviews.records.values()][0]?.payload
  await expect.poll(() => {
    const saved = savedReview()
    return saved && proposedSource(saved)
  }).toBe(NOTE.replace(FIRST, "Proposal from the commenter."))
  const proposals = savedReview()!.suggestions
  for (const name of ["Accept suggestion", "Reject suggestion"]) {
    const buttons = review.getByRole("button", { name, exact: true })
    await expect(buttons).toHaveCount(proposals.length)
    for (const button of await buttons.all()) await expect(button).toBeDisabled()
  }
  expect(server.content(id, PATH)).toBe(NOTE)
})

test("the local suggestion controls are accessible", async ({ page }) => {
  await openNote(page)
  await startSuggesting(page)
  await replaceSourceLine(page, FIRST, `${FIRST} Accessible proposal.`)
  const results = await new AxeBuilder({ page }).include('[aria-label="Suggestions"]').analyze()
  expect(results.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => node.target) }))).toEqual([])
})

test("a plain Markdown note accepts a proposal without changing its format", { tag: "@ordinary-editor" }, async ({ page }) => {
  const path = "notes/plain.md"
  const source = "# Review\n\nPlain Markdown stays plain.\n"
  const { fake, id } = await openNote(page, source, path)
  await startSuggesting(page)
  await typeAtParagraphEnd(page, "Plain Markdown stays plain.", " Accepted as Markdown.")
  expect(fake.server.content(id, path)).toBe(source)
  await reviewOf(page).getByRole("button", { name: "Accept all", exact: true }).click()
  await leaveReviewAndSave(page)
  await expect.poll(() => fake.server.content(id, path)).toBe("# Review\n\nPlain Markdown stays plain. Accepted as Markdown.\n")
  expect(fake.server.paths(id)).toEqual([path])
})

test("Notion export uses accepted source and component output while the review renders a proposal", async ({ page }) => {
  test.setTimeout(90_000)
  const component = 'export function ReviewLabel() { return <p>Accepted custom component.</p> }'
  const source = component + "\n\n# Review\n\nAccepted prose.\n\n<ReviewLabel />\n"
  const { fake, id } = await openNote(page, source)
  await startSuggesting(page)
  await replaceSourceLine(page, component, component.replace("Accepted custom component.", "Proposed custom component secret."))
  await replaceSourceLine(page, "Accepted prose.", "Proposed prose secret.")
  await showView(page, "Rendered")
  await expect(frameOf(page).getByText("Proposed custom component secret.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Export to Notion", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Export to Notion", exact: true })
  await dialog.getByRole("button", { name: "Prepare export", exact: true }).click()
  await expect(dialog.getByRole("status").filter({ hasText: /^Ready:/ })).toBeVisible({ timeout: 45_000 })
  const downloading = page.waitForEvent("download")
  await dialog.getByRole("button", { name: "Download ZIP", exact: true }).click()
  const download = await downloading
  const entries = unzipSync(new Uint8Array(readFileSync((await download.path())!)))
  const html = new TextDecoder().decode(entries["review.html"])
  expect(html).toContain("Accepted custom component.")
  expect(html).toContain("Accepted prose.")
  expect(html).not.toContain("Proposed custom component secret.")
  expect(html).not.toContain("Proposed prose secret.")
  expect(html).not.toContain("Suggesting")
  expect(fake.server.content(id, PATH)).toBe(source)
})

test("a background review refresh keeps Suggest changes disabled until the current access and review load", { tag: "@ordinary-editor" }, async ({ page }) => {
  await openNote(page)
  const actions = page.getByRole("button", { name: "File actions", exact: true })
  const suggest = page.getByRole("menuitem", { name: "Suggest changes", exact: true })
  await actions.click()
  await expect(suggest).toBeEnabled()
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  await page.route("**/rest/v1/rpc/get_note_review", async route => { await blocked; await route.fallback() }, { times: 1 })
  try {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(suggest).toBeDisabled()
  } finally { release() }
  await suggest.click()
  await expect(reviewOf(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible()
})

test("when the project's suggestions cannot be read, the note has no warning and its menu offers to try again", { tag: "@ordinary-editor" }, async ({ page }) => {
  const { fake } = await openNote(page)
  let disconnected = true
  await page.route("**/rest/v1/rpc/get_note_review", (route) =>
    disconnected && route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback())
  await page.reload()
  await expect(sourceOf(page)).toContainText(FIRST)
  const actions = page.getByRole("button", { name: "File actions", exact: true })
  await actions.click()
  const retry = page.getByRole("menuitem", { name: "Retry loading suggestions", exact: true })
  await expect(retry).toBeEnabled()
  await expect(page.getByRole("menuitem", { name: "Suggest changes", exact: true })).toHaveCount(0)
  // Nothing about the note is at risk, so nothing says a save failed.
  await expect(page.locator(".wb-session > [data-slot=alert]")).toHaveCount(0)
  disconnected = false
  await retry.click()
  await actions.click()
  await expect(page.getByRole("menuitem", { name: "Suggest changes", exact: true })).toBeEnabled()
  // Trying again only read the suggestions.
  expect(fake.requests.some((request) => request.url().endsWith("/rpc/save_note_review"))).toBe(false)
})

function sharedReviewAsset() {
  const assets = new URL("../../dist/assets/", import.meta.url)
  const matching = readdirSync(assets).filter(name => /^remote-[\w-]+\.js$/.test(name) &&
    readFileSync(new URL(name, assets), "utf8").includes("get_note_review"))
  expect(matching).toHaveLength(1)
  return `/assets/${matching[0]}`
}

test("a note's menu receives its review actions when the requested code finishes behind another tab", async ({ page }) => {
  let release = () => {}, asked = false
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(`**${sharedReviewAsset()}`, async route => {
    asked = true
    await gate
    await route.continue()
  })
  const { fake, id } = await openNote(page, NOTE, PATH, { "other.md": "# Other\n" })
  const fileId = fake.server.projects.get(id)!.files.get(PATH)!.id
  await expect.poll(() => asked).toBe(true)
  await page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "other.md", exact: true }).click()
  await expect(page.getByRole("tab", { name: "other.md", exact: true })).toHaveAttribute("aria-selected", "true")
  await page.getByRole("tab", { name: PATH, exact: true }).click({ button: "right" })
  const menu = page.getByRole("menu", { name: "File actions" })
  await expect(menu.getByRole("menuitem", { name: "Save", exact: true })).toBeVisible()
  release()
  await expect(menu.getByRole("menuitem", { name: "Suggest changes", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Import suggestions", exact: true })).toBeVisible()
  // Loading code for a visited tab does not start a hidden review request.
  expect(fake.requests.filter(request => request.url().endsWith("/rpc/get_note_review") && request.postDataJSON()?.file_id === fileId)).toHaveLength(0)
  await page.keyboard.press("Escape")
  await page.getByRole("tab", { name: PATH, exact: true }).click()
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await expect(menu.getByRole("menuitem", { name: "Suggest changes", exact: true })).toBeEnabled()
})

test("a reload during a review module download recovers without showing a failed review", async ({ page }) => {
  let release = () => {}, asked = false
  const gate = new Promise<void>(resolve => { release = resolve })
  const asset = sharedReviewAsset()
  await page.route(`**${asset}`, async route => {
    if (asked) return route.continue()
    asked = true
    await gate
    await route.abort()
  })
  await openNote(page)
  await expect.poll(() => asked).toBe(true)
  // Finish the interrupted download while the outgoing document can still
  // paint, as Firefox does during a real reload.
  await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")))
  const interrupted = page.waitForEvent("requestfailed", request => request.url().endsWith(asset))
  release()
  await interrupted
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await expect(page.getByRole("alert").filter({ hasText: /import|suggestions could not load/i })).toHaveCount(0)
  await page.reload({ waitUntil: "domcontentloaded" })
  await startSuggesting(page)
  await expect(reviewOf(page).getByRole("heading", { name: "Suggesting", exact: true })).toBeVisible()
})

test("a failed review module on a current note recovers after reloading the page", async ({ page, appErrors }) => {
  appErrors.expect("Suggestions could not load.")
  await page.route(`**${sharedReviewAsset()}`, route => route.abort(), { times: 1 })
  await openNote(page)
  const error = page.getByRole("alert").filter({ hasText: "Suggestions could not load." })
  await expect(error.getByRole("button", { name: "Reload page" })).toBeVisible()
  await expect(sourceOf(page)).toContainText(FIRST)
  await Promise.all([page.waitForEvent("domcontentloaded"), error.getByRole("button", { name: "Reload page" }).click()])
  await startSuggesting(page)
})

test("saving a parent never accepts its embedded child's local proposals", { tag: "@ordinary-editor" }, async ({ page }) => {
  const childPath = "notes/child.md"
  const childSource = "# Child\n\nAccepted child content.\n"
  const source = `# Review\n\nAccepted parent content.\n\n<Document src="${childPath}" title="Child details" />\n`
  const { fake, id } = await openNote(page, source, PATH, { [childPath]: childSource })
  await showView(page, "Rendered")
  const embed = frameOf(page).locator(`[data-document-embed="${childPath}"]`)
  await expect(embed.frameLocator("iframe").getByText("Accepted child content.", { exact: true })).toBeVisible()
  await embed.getByRole("button", { name: "Open separately", exact: true }).click()
  await expect(page.getByRole("tab", { name: childPath, exact: true })).toHaveAttribute("aria-selected", "true")
  await startSuggesting(page)
  await typeAtParagraphEnd(page, "Accepted child content.", " Proposed child change.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect(reviewOf(page).getByRole("status")).toHaveText("Suggestions saved to the project.")
  await page.getByRole("tab", { name: PATH, exact: true }).click()
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Save", exact: true }).click()
  await quiet(fake, 1_500)
  expect(fake.server.content(id, PATH)).toBe(source)
  expect(fake.server.content(id, childPath)).toBe(childSource)
  await page.getByRole("tab", { name: childPath, exact: true }).click()
  await showView(page, "Source")
  await expect(sourceOf(page)).toContainText("Accepted child content. Proposed child change.")
  await expect(reviewOf(page).getByRole("button", { name: "Accept suggestion", exact: true })).toHaveCount(1)
})

test("returning to a note retries a failed suggestions download", async ({ page, appErrors, browserName }) => {
  await page.addInitScript(() => {
    let failures = 0
    window.addEventListener("vite:preloadError", () => { document.documentElement.dataset.failedImports = String(++failures) })
  })
  appErrors.expect("Suggestions could not load.")
  await page.route(`**${sharedReviewAsset()}`, route => route.abort(), { times: 1 })
  await openNote(page, NOTE, PATH, { "notes/other.txt": "Another file" })
  const error = page.getByRole("alert").filter({ hasText: "Suggestions could not load." })
  await expect(error).toBeVisible()
  await page.getByRole("button", { name: "notes/other.txt", exact: true }).click()
  await expect(sourceOf(page)).toContainText("Another file")
  await page.getByRole("tab", { name: PATH, exact: true }).click()
  if (browserName === "chromium") {
    // Chromium remembers the failed module until reload. Check that the tab
    // retried before using the explicit reload, so no draft is lost silently.
    // A live note also tries by itself, every few seconds.
    await expect(page.locator("html")).toHaveAttribute("data-failed-imports", liveEverywhere ? /^([2-9]|\d{2,})$/ : "2")
    await Promise.all([page.waitForEvent("domcontentloaded"), error.getByRole("button", { name: "Reload page" }).click()])
  }
  await expect(error).toHaveCount(0)
  await startSuggesting(page)
})
