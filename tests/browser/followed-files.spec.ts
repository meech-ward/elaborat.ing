import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { press } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// An open file follows what another person, device or agent does to it. Moved,
// its tab goes to the new path with its view and its unsaved edits. Deleted,
// its tab closes, or stays as a file not saved yet when it has unsaved edits.
// Edits kept on this device never replace a version saved since unseen.

test.describe.configure({ timeout: 60_000 })

const FRAME = 'iframe[title="Isolated document preview"]'
const PLAN = "# Plan\n\nSaved words.\n"
const EDITED = "# Plan\n\nSaved words. Mine.\n"
const OTHER = "# Other\n"

type Project = { fake: FakeSupabase; id: string }
type Change = { op: "move"; path: string; to: string } | { op: "delete"; path: string } | { op: "put"; path: string; content: string }

const urlOf = (id: string, path: string) => new URL(`projects/${id}/${path}`, APP_URL).href
const frameOf = (page: Page) => page.frameLocator(FRAME)
const words = (page: Page) => frameOf(page).locator("p").filter({ hasText: "Saved words." })
const tabs = (page: Page) => page.getByRole("tab").evaluateAll((all) => all.map((tab) => tab.getAttribute("aria-label") ?? tab.textContent))
const inExplorer = (page: Page, path: string) => page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: path, exact: true })
const saved = ({ fake, id }: Project) => Object.fromEntries([...fake.server.projects.get(id)!.files.values()].map((file) => [file.path, file.content]))

async function openProject(page: Page, files: Record<string, string>, path: string): Promise<Project> {
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries(files).map(([path, content]) => ({ op: "put" as const, path, content })))
  await signedIn(page)
  await page.goto(urlOf(id, path))
  return { fake, id }
}

async function openNote(page: Page, files: Record<string, string> = { "plan.md": PLAN, "other.md": OTHER }) {
  const project = await openProject(page, files, "plan.md")
  await showView(page, "Rendered")
  await expect(words(page)).toBeVisible({ timeout: 15_000 })
  return project
}

/** Type at the end of the note's paragraph, in the rendered view. */
async function typeMine(page: Page) {
  await words(page).click()
  await press(page, "End")
  await page.keyboard.type(" Mine.")
  await expect(words(page)).toHaveText("Saved words. Mine.")
}

/** One save by someone else, which open projects hear about. */
async function elsewhere({ fake, id }: Project, ...changes: Change[]) {
  const files = fake.server.projects.get(id)!.files
  const result = await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), changes.map((change) => ({ ...change, base_version: files.get(change.path)!.version })))
  expect(result.status).toBe("saved")
  fake.signal(id, fake.server.projects.get(id)!.revision)
}

test("a note moved elsewhere stays open at its new path in the view it was in, and what is typed next is saved there", async ({ page }) => {
  const project = await openNote(page)
  await elsewhere(project, { op: "move", path: "plan.md", to: "notes/roadmap.md" })
  await expect(page.getByText("plan.md was moved to notes/roadmap.md.", { exact: true })).toBeVisible()
  expect(await tabs(page)).toEqual(["notes/roadmap.md"])
  await expect(page).toHaveURL(urlOf(project.id, "notes/roadmap.md"))
  await expect(page.getByRole("button", { name: "Rendered", exact: true })).toHaveAttribute("aria-pressed", "true")
  await typeMine(page)
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => saved(project)).toEqual({ "notes/roadmap.md": EDITED, "other.md": OTHER })
})

test("unsaved edits go with a note moved elsewhere, and nothing is left at its old path", { tag: "@private-draft" }, async ({ page }) => {
  const project = await openNote(page)
  await typeMine(page)
  await elsewhere(project, { op: "move", path: "plan.md", to: "roadmap.md" })
  await expect(page.getByText("plan.md was moved to roadmap.md. Your unsaved edits moved with it.", { exact: true })).toBeVisible()
  expect(await tabs(page)).toEqual(["roadmap.md, unsaved changes"])
  await expect(inExplorer(page, "plan.md")).toHaveCount(0)
  await expect(words(page)).toHaveText("Saved words. Mine.")
  // They are kept at the new path on this device too.
  await page.reload()
  await expect(words(page)).toHaveText("Saved words. Mine.", { timeout: 15_000 })
  await words(page).click()
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => saved(project)).toEqual({ "roadmap.md": EDITED, "other.md": OTHER })
})

/** Whether what is typed now goes into the note. */
const hasKeyboard = (page: Page, view: "Rendered" | "Source") => view === "Rendered"
  ? frameOf(page).locator("body").evaluate(() => document.hasFocus() && document.activeElement?.getAttribute("contenteditable") === "true")
  : page.evaluate(() => Boolean(document.activeElement?.closest(".wb-source-stage")))

// A deleted note goes on in the same editor. A moved one opens again at its new
// path, so it waits for a pause and then puts the person back where they were.
for (const view of ["Rendered", "Source"] as const) for (const change of ["moved", "deleted"] as const)
  test(`typing in ${view} goes on when the note is ${change} elsewhere`, { tag: change === "moved" ? "@private-draft" : "@ordinary-editor" }, async ({ page }) => {
    const project = await openNote(page)
    await showView(page, view)
    if (view === "Rendered") await words(page).click()
    else await page.locator(".monaco-editor .view-line").filter({ hasText: "Saved words." }).click()
    await press(page, "End")
    const typing = page.keyboard.type(" abcdefghijklmnopqrstuvwxyz0123456789", { delay: 60 })
    await page.waitForTimeout(700)
    await elsewhere(project, change === "moved" ? { op: "move", path: "plan.md", to: "roadmap.md" } : { op: "delete", path: "plan.md" })
    await typing
    await expect(page.getByText(change === "moved" ? "plan.md was moved to roadmap.md. Your unsaved edits moved with it." : "plan.md was deleted. Your unsaved edits are kept here. Save to create it again.", { exact: true })).toBeVisible()
    await expect.poll(() => hasKeyboard(page, view)).toBe(true)
    await page.keyboard.type(" and on")
    await page.keyboard.press("ControlOrMeta+s")
    const text = "# Plan\n\nSaved words. abcdefghijklmnopqrstuvwxyz0123456789 and on\n"
    await expect.poll(() => saved(project)).toEqual({ [change === "moved" ? "roadmap.md" : "plan.md"]: text, "other.md": OTHER })
  })

test("a note deleted elsewhere closes its tab", { tag: "@ordinary-editor" }, async ({ page }) => {
  const project = await openNote(page)
  await elsewhere(project, { op: "delete", path: "plan.md" })
  await expect(page.getByText("plan.md was deleted, so its tab closed.", { exact: true })).toBeVisible()
  expect(await tabs(page)).toEqual([])
  await expect(inExplorer(page, "plan.md")).toHaveCount(0)
})

test("a note deleted elsewhere with unsaved edits stays open as a file not saved yet, and Save creates it again", { tag: "@ordinary-editor" }, async ({ page }) => {
  const project = await openNote(page)
  await typeMine(page)
  await elsewhere(project, { op: "delete", path: "plan.md" })
  await expect(page.getByText("plan.md was deleted. Your unsaved edits are kept here. Save to create it again.", { exact: true })).toBeVisible()
  await expect(words(page)).toHaveText("Saved words. Mine.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => saved(project)).toEqual({ "plan.md": EDITED, "other.md": OTHER })
})

test("unsaved edits follow their own note, not another one that takes its name", { tag: "@private-draft" }, async ({ page, appErrors }) => {
  appErrors.expect("was changed elsewhere")
  const project = await openNote(page, { "plan.md": PLAN, "draft.md": "# New plan\n" })
  await typeMine(page)
  await elsewhere(project, { op: "move", path: "plan.md", to: "old.md" })
  await elsewhere(project, { op: "move", path: "draft.md", to: "plan.md" })
  await expect(page.getByText("plan.md was moved to old.md. Your unsaved edits moved with it.", { exact: true })).toBeVisible()
  expect(await tabs(page)).toEqual(["old.md, unsaved changes"])
  await expect.poll(() => hasKeyboard(page, "Rendered")).toBe(true)
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => saved(project)).toEqual({ "old.md": EDITED, "plan.md": "# New plan\n" })
})

test("an embedded note edited without a tab of its own keeps its edits when it moves elsewhere", { tag: "@private-draft" }, async ({ page }) => {
  const project = await openProject(page, { "parent.mdx": '# Parent\n\n<Document src="child.md" />\n', "child.md": "Child words.\n" }, "parent.mdx")
  await showView(page, "Rendered")
  const child = frameOf(page).frameLocator("iframe").locator("p").filter({ hasText: "Child words." })
  await expect(child).toBeVisible({ timeout: 20_000 })
  await child.click()
  await press(page, "End")
  await page.keyboard.type(" Mine.")
  await expect(child).toHaveText("Child words. Mine.")
  // Its row says so, though it has no tab.
  await expect(inExplorer(page, "child.md")).toHaveAccessibleDescription("Unsaved changes")
  await elsewhere(project, { op: "move", path: "child.md", to: "notes/child.md" }, { op: "put", path: "parent.mdx", content: '# Parent\n\n<Document src="notes/child.md" />\n' })
  await expect(page.getByText("child.md was moved to notes/child.md. Your unsaved edits moved with it.", { exact: true })).toBeVisible()
  await page.goto(urlOf(project.id, "notes/child.md"))
  await showView(page, "Rendered")
  await expect(frameOf(page).locator("p").filter({ hasText: "Child words." })).toHaveText("Child words. Mine.", { timeout: 15_000 })
})

test("an embedded note deleted elsewhere says so once, and Save creates it again with its edits", { tag: "@ordinary-editor" }, async ({ page }) => {
  const project = await openProject(page, { "parent.mdx": '# Parent\n\n<Document src="child.md" />\n', "child.md": "Child words.\n", "other.md": OTHER }, "other.md")
  await inExplorer(page, "parent.mdx").click()
  await showView(page, "Rendered")
  const child = frameOf(page).frameLocator("iframe").locator("p").filter({ hasText: "Child words." })
  await expect(child).toBeVisible({ timeout: 20_000 })
  await child.click()
  await press(page, "End")
  await page.keyboard.type(" Mine.")
  await elsewhere(project, { op: "delete", path: "child.md" })
  await expect(page.getByText("child.md was deleted. Your unsaved edits are kept here. Save to create it again.", { exact: true })).toBeVisible()
  // Something else happens: the news about the note does not come again with it.
  await elsewhere(project, { op: "move", path: "other.md", to: "third.md" })
  await expect(page.getByText("other.md was moved to third.md.", { exact: true })).toBeVisible()
  await child.click()
  await press(page, "End")
  await page.keyboard.type(" More.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => saved(project)["child.md"]).toBe("Child words. Mine. More.\n")
})

test("a note whose suggestions the project does not have yet stays open where it was until they are settled", { tag: "@ordinary-editor" }, async ({ page, appErrors }) => {
  const stale = "The accepted file changed or moved."
  appErrors.expect(stale)
  appErrors.expect("This review or its saved file changed.")
  const project = await openNote(page)
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Suggest changes", exact: true }).click()
  const review = page.locator('[aria-label="Suggestions"]')
  await expect(review).toBeVisible()
  // The project hears of the move before it can keep the suggestion.
  await page.route("**/rpc/save_note_review*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    await route.fallback()
  })
  await typeMine(page)
  await elsewhere(project, { op: "move", path: "plan.md", to: "roadmap.md" })
  await expect(review).toContainText(stale)
  await expect(words(page)).toHaveText("Saved words. Mine.")
  await expect(review.getByRole("button", { name: "Reload shared review" })).toBeVisible({ timeout: 15_000 })
  expect(await tabs(page)).toEqual(["plan.md, unsaved changes"])
  page.once("dialog", (dialog) => void dialog.accept())
  await review.getByRole("button", { name: "Reload shared review" }).click()
  await expect(page.getByText("plan.md was moved to roadmap.md.", { exact: true })).toBeVisible()
  expect(await tabs(page)).toEqual(["roadmap.md"])
})

test("edits kept on this device say so when a newer version was saved since, and Save does not replace it unseen", { tag: "@ordinary-editor" }, async ({ page, appErrors }) => {
  const project = await openNote(page)
  await typeMine(page)
  await expect(page.getByRole("tab", { name: "plan.md, unsaved changes" })).toBeVisible()
  await page.waitForTimeout(600) // The draft is kept on this device.
  page.on("dialog", (dialog) => void dialog.accept())
  await page.goto(APP_URL)
  await expect(page.getByRole("heading", { name: /^Your projects/ })).toBeVisible()
  await elsewhere(project, { op: "put", path: "plan.md", content: "# Plan\n\nSaved words, by someone else.\n" })
  // Home brings the newer version to this device before the note opens.
  await page.reload()
  await expect(page.getByRole("heading", { name: /^Your projects/ })).toBeVisible()
  await quiet(project.fake, 2_000)
  appErrors.expect("was changed elsewhere")
  appErrors.expect("Save conflict on plan.md")
  await page.goto(urlOf(project.id, "plan.md"))
  await expect(page.getByRole("alert").filter({ hasText: "was changed elsewhere" })).toBeVisible({ timeout: 15_000 })
  await expect(words(page)).toHaveText("Saved words. Mine.")
  await words(page).click()
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("alert").filter({ hasText: "Save conflict on plan.md" })).toBeVisible()
  await quiet(project.fake, 1_500)
  expect(saved(project)["plan.md"]).toBe("# Plan\n\nSaved words, by someone else.\n")
})
