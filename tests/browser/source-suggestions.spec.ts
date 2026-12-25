import { expect, test, type AppErrors, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Suggestions in the source editor: a component that embeds a file lists the
// project's own files, so its path is chosen instead of guessed.

test.describe.configure({ timeout: 60_000 })

const DRAWING = `${JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", elements: [], appState: {}, files: {} }, null, 2)}\n`

async function openNote(page: Page, appErrors: AppErrors, files: Record<string, string>) {
  // A tag being typed is not closed yet, which the note's check says after a moment.
  appErrors.expect("Source check: Invalid MDX: Expected a closing tag")
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries({ "note.mdx": "# Plan\n\n", ...files }).map(([path, content]) => ({ op: "put" as const, path, content })))
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.mdx`, APP_URL).href)
  await showView(page, "Source")
  const editor = page.locator(".monaco-editor:visible")
  await expect(editor.locator(".view-lines")).toContainText("# Plan")
  await editor.locator(".view-lines").click()
  await page.keyboard.press("ControlOrMeta+End")
  return { fake, id, save: async () => {
    await page.keyboard.press("ControlOrMeta+s")
    await expect.poll(() => fake.server.content(id, "note.mdx")).not.toBe("# Plan\n\n")
    return fake.server.content(id, "note.mdx")
  } }
}

/** The suggestions showing, found by their row: Monaco names their role by the system the browser says it is on. */
const suggestions = (page: Page) => page.locator(".suggest-widget.visible .monaco-list-row")
const suggestion = (page: Page, name: string) => page.locator(`.suggest-widget.visible .monaco-list-row[aria-label^="${name}"]`)

test("a drawing is chosen from the project's drawings, then typing goes on after it", async ({ page, appErrors }) => {
  const { save } = await openNote(page, appErrors, {
    "art/solar system.excalidraw": DRAWING, "drawings/plan.excalidraw": DRAWING,
    // A diagram's generated canvas belongs to the diagram.
    "flow.d2": "a -> b\n", "flow.excalidraw": DRAWING,
  })
  await page.keyboard.type("<Draw")
  await expect(suggestion(page, "Drawing")).toBeVisible()
  await page.keyboard.press("Tab")
  await expect(suggestion(page, "art/solar system.excalidraw")).toBeVisible()
  await expect(suggestion(page, "drawings/plan.excalidraw")).toBeVisible()
  await expect(suggestions(page)).toHaveCount(2)
  // Any part of the path finds it.
  await page.keyboard.type("plan")
  await expect(suggestions(page)).toHaveCount(1)
  await page.keyboard.press("Enter")
  await expect(suggestions(page)).toHaveCount(0)
  await page.keyboard.type("after")
  expect(await save()).toBe('# Plan\n\n<Drawing src="drawings/plan.excalidraw" />after')
})

test("a note is embedded from the project's notes, and its title is next", async ({ page, appErrors }) => {
  const { save } = await openNote(page, appErrors, { "notes/details.mdx": "Details\n", "notes/risks.md": "Risks\n" })
  await page.keyboard.type("<Docum")
  await expect(suggestion(page, "Document")).toBeVisible()
  await page.keyboard.press("Enter")
  await expect(suggestion(page, "notes/details.mdx")).toBeVisible()
  // The open note is not offered inside itself.
  await expect(suggestion(page, "note.mdx")).toHaveCount(0)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(suggestions(page)).toHaveCount(0)
  await page.keyboard.type("Risks")
  expect(await save()).toBe('# Plan\n\n<Document src="notes/risks.md" title="Risks" defaultCollapsed />')
})

test("with no drawings in the project, the example path is selected to type over", async ({ page, appErrors }) => {
  const { save } = await openNote(page, appErrors, {})
  await page.keyboard.type("<Draw")
  await expect(suggestion(page, "Drawing")).toBeVisible()
  await page.keyboard.press("Enter")
  await expect(suggestions(page)).toHaveCount(0)
  await page.keyboard.type("later.excalidraw")
  expect(await save()).toBe('# Plan\n\n<Drawing src="later.excalidraw" />')
})
