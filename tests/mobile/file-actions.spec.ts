import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"

const files = (page: Page) => page.getByRole("region", { name: "Files and projects" })
  .getByRole("navigation", { name: "Workspace files" })
const back = (page: Page) => page.getByRole("button", { name: "Back to files and projects" })
const menuButton = (page: Page, path: string) => files(page).getByRole("button", { name: `Actions for ${path}`, exact: true })
const frame = 'iframe[title="Isolated document preview"]'

async function notebook(page: Page) {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Fieldwork")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "mkdir", path: "archive" },
    { op: "put", path: "index.md", content: "# Index\n\n[Field notes](log.md)\n" },
    { op: "put", path: "log.md", content: "# Field notes\n\nOriginal entry.\n" },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/index.md`, APP_URL).href)
  await expect(page.frameLocator(frame).getByRole("heading", { name: "Index" })).toBeVisible()
  await back(page).tap()
  return { fake, id }
}

async function choose(page: Page, path: string, action: string) {
  await menuButton(page, path).tap()
  await page.getByRole("menuitem", { name: action, exact: true }).tap()
}

test("touch menus rename, move and delete unopened files without leaving the active note", async ({ page }) => {
  const { fake, id } = await notebook(page)
  // The unselected file and folder each offer actions with an ordinary tap.
  await choose(page, "folder archive", "Rename")
  const renameFolder = page.getByRole("dialog", { name: "Rename folder archive" })
  await renameFolder.getByRole("textbox", { name: "New folder name" }).fill("records")
  await renameFolder.getByRole("button", { name: "Rename", exact: true }).tap()
  await expect.poll(() => fake.server.remote(person.id).folders(id)).toEqual(["records"])

  await choose(page, "log.md", "Rename")
  const renameFile = page.getByRole("dialog", { name: "Rename in the workspace root" })
  const name = renameFile.getByRole("textbox", { name: "New file name" })
  await expect(name).toBeFocused()
  // The dialog selects the stem and keeps the extension when the user types.
  await expect.poll(() => name.evaluate((field: HTMLInputElement) =>
    field.value.substring(field.selectionStart!, field.selectionEnd!))).toBe("log")
  await page.keyboard.insertText("field")
  await expect(name).toHaveValue("field.md")
  await renameFile.getByRole("button", { name: "Rename", exact: true }).tap()
  await expect.poll(() => fake.server.content(id, "index.md")).toContain("(field.md)")

  // A landscape iPhone passes the desktop CSS breakpoint while still using the compact explorer.
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 956, height: 440 })
  await expect(menuButton(page, "field.md")).toHaveCSS("opacity", "1")
  await choose(page, "field.md", "Move to folder")
  const move = page.getByRole("dialog", { name: "Move to folder" })
  await move.getByLabel("Destination folder").tap()
  await page.getByRole("option", { name: "records", exact: true }).tap()
  await move.getByRole("button", { name: "Preview move" }).tap()
  await expect(move.getByRole("region", { name: "Affected files" })).toContainText("index.md")
  await move.getByRole("button", { name: "Move", exact: true }).tap()
  await expect.poll(() => fake.server.content(id, "index.md")).toContain("(records/field.md)")
  await expect(page).toHaveURL(new URL(`projects/${id}/index.md`, APP_URL).href)

  await page.setViewportSize(size)
  const folder = files(page).getByRole("button", { name: "records", exact: true })
  if (await folder.getAttribute("aria-expanded") === "false") await folder.tap()
  await choose(page, "records/field.md", "Delete")
  const deletion = page.getByRole("alertdialog", { name: "Delete records/field.md" })
  await expect(deletion.getByRole("region", { name: "What goes" })).toContainText("index.md")
  await deletion.getByRole("button", { name: "Cancel" }).tap()
  expect(fake.server.content(id, "records/field.md")).toContain("Original entry.")
  await choose(page, "records/field.md", "Delete")
  await deletion.getByRole("button", { name: "Delete", exact: true }).tap()
  await expect.poll(() => fake.server.paths(id)).toEqual(["index.md"])
})

test("the compact explorer closes an inactive tab and protects its unsaved text", { tag: "@ordinary-editor" }, async ({ page }) => {
  const { fake, id } = await notebook(page)
  const log = files(page).getByRole("button", { name: "log.md", exact: true })
  await log.tap()
  const note = page.getByRole("tabpanel", { name: "log.md" }).frameLocator(frame)
  await note.getByText("Original entry.").tap()
  await page.keyboard.insertText("Draft from the field. ")
  await expect(page.getByRole("button", { name: "Save, unsaved changes" })).toBeVisible()

  await back(page).tap()
  await files(page).getByRole("button", { name: "index.md", exact: true }).tap()
  await back(page).tap()
  for (const discard of [false, true]) {
    const dialog = page.waitForEvent("dialog").then(async prompt => {
      expect(prompt.message()).toContain("Close log.md and discard unsaved changes?")
      if (discard) await prompt.accept()
      else await prompt.dismiss()
    })
    await Promise.all([dialog, choose(page, "log.md", "Close file")])
    if (!discard) {
      await log.tap()
      await expect(note.getByRole("textbox", { name: "Rendered document" })).toContainText("Draft from the field.")
      await back(page).tap()
      await files(page).getByRole("button", { name: "index.md", exact: true }).tap()
      await back(page).tap()
    }
  }
  await menuButton(page, "log.md").tap()
  await expect(page.getByRole("menu", { name: "Actions for log.md" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Close file" })).toHaveCount(0)
  await expect(page).toHaveURL(new URL(`projects/${id}/index.md`, APP_URL).href)
  await page.touchscreen.tap(3, 3)
  await expect(page.getByRole("menu", { name: "Actions for log.md" })).toBeHidden()
  await log.tap()
  await expect(note.getByText("Original entry.", { exact: true })).toBeVisible()
  await expect(note.getByRole("textbox", { name: "Rendered document" })).not.toContainText("Draft from the field.")
  expect(fake.server.content(id, "log.md")).toBe("# Field notes\n\nOriginal entry.\n")
})
