import { expect, test, type Page } from "./fixtures.ts"
import type { Role } from "../../src/features/project-storage/model.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// A note in a project shared with the person that runs custom code
// (components imported from the project's files, the note's own exports, or
// an expression in its text that runs code) keeps independent prose readable
// while a notice identifies who changed the files and asks Run code or Show as text. The
// choice holds on this device until someone else changes the code. The
// person's own projects, built-in components and literal values never ask.

test.describe.configure({ timeout: 60_000 })

const SOMEONE_ELSE = "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f"
const MODULE = "ui/card.mdx"
const PREVIEW = 'iframe[title="Isolated document preview"]'
const card = (words: string) => `export const ReleaseCard = ({ title }) => <section className="card"><h3>{title}</h3><p>${words}</p></section>\n`
const NOTE = `import { ReleaseCard } from "workspace:${MODULE}"\n\n# Plan\n\n<ReleaseCard title="Launch" />\n`
const BUILT_IN = "# Plain\n\n<Counter initial={2} />\n"
const EXPRESSION = "# Sum\n\n{(() => ['expr', 'ran', String(6 * 7)].join('-'))()}\n"
const projectUrl = (id: string, path: string) => new URL(`projects/${id}/${path}`, APP_URL).href
const notice = (page: Page) => page.getByRole("heading", { name: "This note runs custom code" })
const shownCard = (page: Page) => page.frameLocator(PREVIEW).locator("section.card")

/** A project with the card component and a note using it, owned by `owner` and shared with the person unless they own it. */
async function openProject(page: Page, path: string, owner = SOMEONE_ELSE, role: Exclude<Role, "owner"> = "editor", live?: boolean) {
  const server = new FakeProjectServer()
  server.names.set(SOMEONE_ELSE, "Ana")
  const id = crypto.randomUUID()
  await server.remote(owner).createProject(id, "Notes")
  await server.remote(owner).saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: MODULE, content: card("First version") },
    { op: "put", path: "notes/plan.mdx", content: NOTE },
    { op: "put", path: "notes/plain.mdx", content: BUILT_IN },
    { op: "put", path: "notes/expression.mdx", content: EXPRESSION },
  ])
  if (owner !== person.id) server.share(id, person.id, role)
  const fake = await fakeSupabase(page, { server, live })
  await signedIn(page)
  await page.goto(projectUrl(id, path))
  await expect(page.getByRole("tab", { name: path })).toBeVisible({ timeout: 15_000 })
  await showView(page, "Rendered")
  return { fake, id }
}

/** The component file changed by its owner on another device, announced to the open project. */
async function changeElsewhere(fake: FakeSupabase, id: string, content: string) {
  const version = fake.server.projects.get(id)!.files.get(MODULE)!.version
  const saved = await fake.server.remote(SOMEONE_ELSE).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: MODULE, content, base_version: version }])
  if (saved.status === "saved") fake.signal(id, saved.project.revision)
}

test("a shared note asks before running its components, runs them when asked, and the choice holds across a reload", async ({ page }) => {
  await openProject(page, "notes/plan.mdx")
  await expect(notice(page)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("list", { name: "Files with custom code" })).toHaveText("ui/card.mdx, last changed by Ana")
  await expect(page.getByText("It runs in an isolated frame, with no network and no access to your account.", { exact: false })).toBeVisible()
  await expect(page.locator(PREVIEW)).toBeVisible()
  await expect(page.frameLocator(PREVIEW).getByRole("heading", {name: "Plan"})).toBeVisible()
  await expect(shownCard(page)).toHaveCount(0)
  await expect(page.frameLocator(PREVIEW).getByRole("status").filter({hasText: "Loading component"})).toBeVisible()

  await page.getByRole("button", { name: "Run code" }).click()
  await expect(shownCard(page).locator("h3")).toHaveText("Launch", { timeout: 15_000 })
  await expect(notice(page)).toHaveCount(0)

  await page.reload()
  await showView(page, "Rendered")
  await expect(shownCard(page).locator("p")).toHaveText("First version", { timeout: 15_000 })
  await expect(notice(page)).toHaveCount(0)
})

test("a component file changed by someone else asks again, and runs its new version when asked", async ({ page }) => {
  const { fake, id } = await openProject(page, "notes/plan.mdx", SOMEONE_ELSE, "viewer")
  await page.getByRole("button", { name: "Run code" }).click()
  await expect(shownCard(page).locator("p")).toHaveText("First version", { timeout: 15_000 })

  await changeElsewhere(fake, id, card("Second version"))
  await expect(notice(page)).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(PREVIEW)).toBeVisible()
  await expect(page.frameLocator(PREVIEW).getByRole("heading", {name: "Plan"})).toBeVisible()
  await expect(shownCard(page)).toHaveCount(0)
  await expect(page.frameLocator(PREVIEW).getByRole("status").filter({hasText: "Loading component"})).toBeVisible()
  await page.getByRole("button", { name: "Run code" }).click()
  await expect(shownCard(page).locator("p")).toHaveText("Second version", { timeout: 15_000 })
})

test("an expression in a shared note's text that runs code asks too", async ({ page }) => {
  await openProject(page, "notes/expression.mdx", SOMEONE_ELSE, "viewer")
  await expect(notice(page)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("list", { name: "Files with custom code" })).toHaveText("notes/expression.mdx (this note), last changed by Ana")
  await expect(page.locator(PREVIEW)).toBeVisible()
  await expect(page.frameLocator(PREVIEW).getByRole("heading", {name: "Sum"})).toBeVisible()
  await expect(page.frameLocator(PREVIEW).getByText("expr-ran-42", {exact: true})).toHaveCount(0)
  await expect(page.frameLocator(PREVIEW).getByRole("status").filter({hasText: "Loading component"})).toBeVisible()
  await page.getByRole("button", { name: "Run code" }).click()
  await expect(page.frameLocator(PREVIEW).getByText("expr-ran-42")).toBeVisible({ timeout: 15_000 })
})

test("Show as text opens the note's source instead", async ({ page }) => {
  await openProject(page, "notes/plan.mdx")
  await page.getByRole("button", { name: "Show as text" }).click()
  await expect(page.locator(".monaco-editor:visible .view-lines").first()).toContainText("workspace:ui/card.mdx")
  await expect(notice(page)).toBeHidden()
})

test("built-in components in a shared project, and the person's own projects, never ask", async ({ page, context }) => {
  await openProject(page, "notes/plain.mdx")
  await expect(page.frameLocator(PREVIEW).locator('[data-component="Counter"]')).toBeVisible({ timeout: 15_000 })
  await expect(notice(page)).toHaveCount(0)

  const own = await context.newPage()
  await openProject(own, "notes/plan.mdx", person.id)
  await expect(shownCard(own).locator("h3")).toHaveText("Launch", { timeout: 15_000 })
  await expect(notice(own)).toHaveCount(0)
})

test("in a live note, own code runs, an agent's code asks although the person has been typing, and typing on does not run it", async ({ page }) => {
  const { fake, id } = await openProject(page, "notes/plain.mdx", SOMEONE_ELSE, "editor", true)
  const live = fake.live.note(id, "notes/plain.mdx")
  const note = page.frameLocator(PREVIEW)
  await expect(note.locator('[data-component="Counter"]')).toBeVisible({ timeout: 15_000 })
  await showView(page, "Split")
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  const type = async (words: string) => {
    // Key by key: Playwright's Firefox puts inserted text in the code editor twice. The closing brackets go over the ones the editor adds.
    await page.keyboard.type(words)
  }
  await type("\nProse.\n\n{(() => ['mine', 'ran', String(6 * 7)].join('-'))()}\n")
  await expect.poll(() => live.source(), { timeout: 20_000 }).toContain("join('-'))()}")
  await expect(note.getByText("mine-ran-42", { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(notice(page)).toHaveCount(0)

  await live.agent("['mine', 'ran'", "['theirs', 'ran'", SOMEONE_ELSE)
  await expect(page.locator(".monaco-editor:visible .view-lines").first()).toContainText("'theirs'", { timeout: 15_000 })
  await expect(notice(page)).toBeVisible({ timeout: 15_000 })
  await expect(note.getByText("theirs-ran-42", { exact: true })).toHaveCount(0)
  // Prose typed after it is this person's, and the code is not.
  await type("\nMore prose.\n")
  await expect.poll(() => live.source(), { timeout: 15_000 }).toContain("More prose.")
  await page.waitForTimeout(1500)
  await expect(notice(page)).toBeVisible()
  await expect(note.getByText("theirs-ran-42", { exact: true })).toHaveCount(0)

  await page.getByRole("button", { name: "Run code" }).click()
  await expect(note.getByText("theirs-ran-42", { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(note.getByText("More prose.")).toBeVisible()
  await expect(notice(page)).toHaveCount(0)
})

test("a live note stays editable while someone else's code waits for an answer", async ({ page }) => {
  const { fake, id } = await openProject(page, "notes/plain.mdx", SOMEONE_ELSE, "editor", true)
  const live = fake.live.note(id, "notes/plain.mdx")
  const note = page.frameLocator(PREVIEW)
  await expect(note.locator('[data-component="Counter"]')).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => fake.requests.some((request) => request.url().endsWith("touch_live_note_presence")), { timeout: 20_000 }).toBe(true)
  await live.agent("<Counter initial={2} />", "<Counter initial={2} />\n\n{(() => ['theirs', 'ran'].join('-'))()}", SOMEONE_ELSE)
  await expect(notice(page)).toBeVisible({ timeout: 15_000 })
  await note.getByRole("heading", { name: "Plain" }).click()
  await page.keyboard.press("End")
  await page.keyboard.type(" words")
  await expect(note.getByRole("heading", { name: "Plain words" })).toBeVisible()
  await expect.poll(() => live.source(), { timeout: 15_000 }).toContain("# Plain words\n")
  await expect(note.getByText("theirs-ran", { exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "Run code" }).click()
  await expect(note.getByText("theirs-ran", { exact: true })).toBeVisible({ timeout: 15_000 })
})
