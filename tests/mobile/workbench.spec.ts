import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, quiet, signedIn } from "../browser/fake-supabase.ts"
import { recordFrameMessages, releaseTransactions } from "../browser/rendered-support.ts"
import { APP_URL } from "../browser/urls.ts"

const frame = 'iframe[title="Isolated document preview"]'
const source = "# Field log\n\nOriginal entry.\n"
const marker = "Edited on mobile."
const save = (page: Page) => page.getByRole("button", { name: "Save, unsaved changes", exact: true })

async function openNotebook(page: Page) {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  await project.createProject(id, "Field notes")
  await project.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "log.md", content: source },
    { op: "put", path: "index.md", content: "# Index\n" },
  ])
  await signedIn(page)
  const url = new URL(`projects/${id}/log.md`, APP_URL).href
  await page.goto(url)
  const panel = page.getByRole("tabpanel", { name: "log.md" })
  const note = panel.frameLocator(frame)
  await expect(note.getByRole("heading", { name: "Field log" })).toBeVisible()
  return { fake, id, url, note }
}

test("cancelling a native file read leaves the original document active and a later open still works", async ({ page }) => {
  const { url, note } = await openNotebook(page)
  // Send the same synchronous requests as the native host. Cancel before
  // IndexedDB can deliver the new file, then wait for its actual completion.
  const open = (cancel: boolean) => page.evaluate(async cancel => {
    function files(input: Record<string, unknown>) {
      let result: unknown
      window.dispatchEvent(new CustomEvent("elaborating:file-request:v1", {
        detail: { ...input, reply: (value: unknown) => { result = value } },
      }))
      return result
    }
    const scope = files({ action: "probe" }) as { key: string } | null
    if (!scope) throw new Error("Missing file inventory")
    const request = crypto.randomUUID()
    const read = files({ action: "open", key: scope.key, path: "index.md", request })
    const cancelled = files({ action: "cancel-open", key: scope.key, request: cancel ? request : crypto.randomUUID() })
    return { cancelled, result: await read }
  }, cancel)
  expect(await open(true)).toEqual({ cancelled: true, result: { ok: false } })
  await expect(page).toHaveURL(url)
  await expect(note.getByRole("heading", { name: "Field log" })).toBeVisible()
  expect(await open(false)).toEqual({ cancelled: true, result: { ok: true } })
  await expect(page).toHaveURL(/\/index\.md$/)
})

test("the phone workbench saves a rendered edit and reopens it from the file list", { tag: "@private-draft" }, async ({ page }) => {
  const { fake, id, note } = await openNotebook(page)
  const back = page.getByRole("button", { name: "Back to files and projects" })
  await back.tap()
  const files = page.getByRole("region", { name: "Files and projects" }).getByRole("navigation", { name: "Workspace files" })
  await files.getByRole("button", { name: "index.md", exact: true }).tap()
  await expect(page.getByRole("tabpanel", { name: "index.md" }).frameLocator(frame).getByRole("heading", { name: "Index" })).toBeVisible()
  await back.tap()
  await files.getByRole("button", { name: "log.md", exact: true }).tap()

  await note.getByText("Original entry.").click()
  await page.keyboard.insertText(marker)
  await save(page).tap()
  await expect.poll(() => fake.server.content(id, "log.md")).toContain(marker)
  expect(fake.server.content(id, "log.md")?.replace(marker, "")).toBe(source)

  // The save receipt can arrive while the follow-up review read is still
  // crossing the mocked backend. Here we verify reopening a finished save.
  await quiet(fake)
  await page.reload()
  await expect(note.getByRole("textbox", { name: "Rendered document" })).toContainText(marker)
  await expect(save(page)).toHaveCount(0)
})

async function openNativeLink(page: Page, url: string) {
  const handled = await page.evaluate(target => !window.dispatchEvent(new CustomEvent("elaborating:navigate:v1", {
    cancelable: true, detail: { action: "open", url: target },
  })), url)
  expect(handled).toBe(true)
}

test("a native link goes through the workbench's departure guard and retains the draft", { tag: "@private-draft" }, async ({ page, appErrors }) => {
  await recordFrameMessages(page)
  const { fake, id, url, note } = await openNotebook(page)
  await note.getByText("Original entry.").click()
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await page.keyboard.insertText(marker)
  await page.waitForFunction(() => window.transactionGate.held.length > 0)
  const pending = "log.md has an edit or operation in progress."
  appErrors.expect(pending)
  await openNativeLink(page, APP_URL)
  // Project notices live on the phone's files screen.
  await page.getByRole("button", { name: "Back to files and projects" }).tap()
  await expect(page.getByText(pending, { exact: false })).toBeVisible()
  await expect(page).toHaveURL(url)
  await releaseTransactions(page)
  await page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "log.md", exact: true }).tap()
  await expect(save(page)).toBeVisible()
  await page.evaluate(() => { document.documentElement.dataset.mobileNavigationTest = "same document" })

  await openNativeLink(page, APP_URL)
  await expect(page.getByRole("heading", { name: "Your projects" })).toBeVisible()
  await openNativeLink(page, url)
  await expect(note.getByRole("textbox", { name: "Rendered document" })).toContainText(marker)
  await expect(save(page)).toBeVisible()
  expect(fake.server.content(id, "log.md")).toBe(source)
  await expect(page.locator("html")).toHaveAttribute("data-mobile-navigation-test", "same document")
})

test("Back from a project file returns to Files and then Projects on both visits", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Research trips")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "trips.md", content: "# Hiking trips\n" }])
  await signedIn(page)
  const files = page.getByRole("region", { name: "Files and projects" })
  const row = files.getByRole("button", { name: "trips.md", exact: true })
  const heading = page.frameLocator(frame).getByRole("heading", { name: "Hiking trips" })
  const project = page.getByText("Research trips", { exact: true }).first()
  await page.goto(APP_URL)
  for (const visit of [1, 2]) {
    await project.tap()
    await expect(row).toBeVisible()
    await row.tap()
    await expect(heading).toBeVisible()
    await page.getByRole("button", { name: "Back to files and projects" }).tap()
    await expect(row, `visit ${visit} should return to files`).toBeVisible()
    await expect(page).toHaveURL(new RegExp("/projects/" + id + "$"))
    await page.goBack()
    await expect(project).toBeVisible()
    await expect(page).toHaveURL(APP_URL)
  }
})

test("system Back parks a dirty note in Files and Forward restores the same edit", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Fieldwork")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "log.md", content: source }])
  await signedIn(page)
  await page.goto(APP_URL)
  const project = page.getByText("Fieldwork", { exact: true }).first()
  await project.tap()
  const row = page.getByRole("region", { name: "Files and projects" }).getByRole("button", { name: "log.md", exact: true })
  await row.tap()
  const note = page.frameLocator(frame)
  await note.getByText("Original entry.").click()
  await page.keyboard.insertText(marker)
  await expect(save(page)).toBeEnabled()
  const url = page.url()
  await page.goBack()
  await expect(row).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(url)
  await expect(row).toBeHidden()
  await expect(note.getByRole("textbox", { name: "Rendered document" })).toContainText(marker)
  await expect(save(page)).toBeEnabled()
  await page.goBack()
  await expect(row).toBeVisible()
  await row.tap()
  await expect(page).toHaveURL(url)
  await expect(save(page)).toBeEnabled()
  await page.goBack()
  await expect(row).toBeVisible()
  await page.goBack()
  await expect(project).toBeVisible()
  expect(fake.server.content(id, "log.md")).toBe(source)
})
