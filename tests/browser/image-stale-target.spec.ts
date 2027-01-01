import { expect, test } from "./fixtures.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"
import { imageDigest, imageObjectKeys } from "../../src/features/images/types.ts"

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64")
test.use({ viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 60_000 })

test("changing the active note while the picker is open refuses the stale insertion and rolls back its staged image", async ({ page, appErrors }) => {
  appErrors.expect("The note changed while choosing an image")
  appErrors.expect("The document changed while choosing images")
  await fakeSupabase(page)
  await page.goto(APP_URL)
  await page.getByRole("banner").getByRole("link", { name: "Start writing" }).click()
  await expect(page.getByRole("tab", { name: "welcome.mdx", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "New file", exact: true }).click()
  await page.getByRole("menuitem", { name: "New note", exact: true }).click()
  await page.getByRole("textbox", { name: /^Name of the new note in / }).fill("stale.mdx")
  await page.keyboard.press("Enter")
  const source = page.locator(".monaco-editor:visible .view-lines").first()
  await expect(source).toBeVisible()
  await source.click()
  await page.keyboard.type("Anchor paragraph.\n")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("tab", { name: "stale.mdx", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Rendered", exact: true }).click()
  // File tabs and view changes replace their location. Create an actual
  // navigation entry to exercise Back while the image modal is open.
  await page.evaluate(() => {
    const target = location.href
    history.replaceState(history.state, "", new URL("welcome.mdx", target))
    history.pushState(history.state, "", target)
  })
  const frame = page.frameLocator('iframe[title="Isolated document preview"]:visible')
  await frame.getByText("Anchor paragraph.", { exact: true }).click({ button: "right" })
  await frame.getByRole("menuitem", { name: "Image", exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Insert image", exact: true })
  await picker.getByLabel("Upload images", { exact: true }).setInputFiles({ name: "stale.png", mimeType: "image/png", buffer: png })
  await expect(picker.getByLabel("Image description", { exact: true })).toBeEnabled()
  await picker.getByLabel("Image description", { exact: true }).fill("Must not be inserted")
  // Browser navigation can change a tab even while the modal traps page focus.
  await page.goBack()
  await expect(page.getByRole("tab", { name: "welcome.mdx", exact: true, includeHidden: true })).toHaveAttribute("aria-selected", "true")
  await picker.getByRole("button", { name: "Insert image", exact: true }).click()
  await expect(picker.getByRole("alert")).toContainText("The document changed while choosing images")
  await picker.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.getByRole("tab", { name: "stale.mdx", exact: true }).click()
  await page.getByRole("button", { name: "Source", exact: true }).click()
  await expect(source).toContainText("Anchor paragraph.")
  await expect(source).not.toContainText("![")
  await expect(page.getByRole("button", { name: /^Actions for images\/stale/ })).toHaveCount(0)
})

const FRAME = 'iframe[title="Isolated document preview"]:visible'
const MODULE = "card.mdx"
const moduleSource = (text: string) => `export const TestImageCard = () => <p className="card-version">${text}</p>\n`
async function uploadPixel(fake: FakeSupabase, projectId: string, owner: string) {
  const id = crypto.randomUUID()
  const asset = {
    id,
    ...imageObjectKeys(projectId, id),
    media_type: "image/png" as const,
    byte_length: png.length,
    width: 1,
    height: 1,
    sha256: await imageDigest(png),
    preview_type: "image/png" as const,
    preview_byte_length: png.length,
    preview_width: 1,
    preview_height: 1,
  }
  await fake.server.remote(owner).uploadImage!(projectId, asset, new Blob([png], { type: "image/png" }))
  return id
}
const note =
  'import { TestImageCard } from "workspace:card.mdx"\n\nAnchor paragraph.\n\n![Keep this picture](original.png)\n\n<TestImageCard />\n'

for (const action of ["insert", "replace"] as const) {
  test(`a pending image ${action} preserves the note and rolls back staging when its component ${action === "insert" ? "rebuilds" : "loses approval"}`, { tag: action === "replace" ? "@ordinary-editor" : [] }, async ({
    page,
    appErrors,
  }) => {
    appErrors.expect("The note changed while choosing an image")
    appErrors.expect("The document changed while choosing images")
    const fake = await fakeSupabase(page)
    const id = crypto.randomUUID()
    const owner = action === "insert" ? person.id : crypto.randomUUID()
    const remote = fake.server.remote(owner)
    await remote.createProject(id, "Picture changes")
    const assetId = await uploadPixel(fake, id, owner)
    await remote.saveFiles(id, crypto.randomUUID(), [
      { op: "put", path: MODULE, content: moduleSource("First version") },
      { op: "put", path: "note.mdx", content: note },
      { op: "asset", path: "original.png", asset_id: assetId },
    ])
    if (owner !== person.id) fake.server.share(id, person.id, "editor")
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/note.mdx`, APP_URL).href)
    await showView(page, "Rendered")
    if (owner !== person.id) await page.getByRole("button", { name: "Run code", exact: true }).click()
    const frame = page.frameLocator(FRAME)
    await expect(frame.locator(".card-version")).toHaveText("First version")
    if (action === "insert") {
      await frame.getByText("Anchor paragraph.", { exact: true }).click({ button: "right" })
      await frame.getByRole("menuitem", { name: "Image", exact: true }).click()
    } else await frame.getByRole("button", { name: "Replace image", exact: true }).click()
    const picker = page.getByRole("dialog", { name: "Insert image", exact: true })
    await picker
      .getByLabel("Upload images", { exact: true })
      .setInputFiles({ name: "uncommitted.png", mimeType: "image/png", buffer: png })
    await picker.getByLabel("Image description", { exact: true }).fill("A refused choice")
    const current = fake.server.projects.get(id)!.files.get(MODULE)!
    const changed = await remote.saveFiles(id, crypto.randomUUID(), [
      { op: "put", path: MODULE, content: moduleSource("Second version"), base_version: current.version },
    ])
    if (changed.status !== "saved") throw new Error("Module was not saved")
    fake.signal(id, changed.project.revision)
    if (owner === person.id) await expect(frame.locator(".card-version")).toHaveText("Second version")
    else await expect(page.getByRole("heading", { name: "This note runs custom code", includeHidden: true })).toBeVisible()
    await picker.getByRole("button", { name: "Insert image", exact: true }).click()
    await expect(picker.getByRole("alert")).toContainText("The document changed while choosing images")
    await picker.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(page.getByRole("button", { name: /^Actions for images\/uncommitted/ })).toHaveCount(0)
    await expect(page.getByRole("tab", { name: "note.mdx, unsaved changes", exact: true })).toHaveCount(0)
    await showView(page, "Source")
    const source = page.locator(".monaco-editor:visible .view-lines").first()
    await expect(source).toContainText("![Keep this picture](original.png)")
    await expect(source).not.toContainText("A refused choice")
    expect(fake.server.content(id, "note.mdx")).toBe(note)
  })
}

test("a chooser requires a new selection when the project image at the selected path is replaced", async ({ page }) => {
  const fake = await fakeSupabase(page),
    remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Select a picture")
  const old = await uploadPixel(fake, id, person.id),
    next = await uploadPixel(fake, id, person.id)
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "note.md", content: "Anchor paragraph.\n" },
    { op: "asset", path: "existing.png", asset_id: old },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await showView(page, "Rendered")
  const frame = page.frameLocator(FRAME)
  await frame.getByText("Anchor paragraph.", { exact: true }).click({ button: "right" })
  await frame.getByRole("menuitem", { name: "Image", exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Insert image", exact: true })
  const options = picker.getByLabel("Choose from project", { exact: true })
  await options.selectOption("existing.png")
  await picker.getByLabel("Image description", { exact: true }).fill("Old selection")
  const changed = await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "asset", path: "existing.png", asset_id: next, base_version: 1 },
  ])
  if (changed.status !== "saved") throw new Error("Image was not replaced")
  fake.signal(id, changed.project.revision)
  await expect(picker.getByRole("status")).toHaveText("The selected image changed. Choose it again.")
  await expect(picker.getByRole("button", { name: "Insert image", exact: true })).toBeDisabled()
  await options.selectOption("existing.png")
  await picker.getByLabel("Image description", { exact: true }).fill("New selection")
  await picker.getByRole("button", { name: "Insert image", exact: true }).click()
  await expect(frame.getByRole("img", { name: "New selection", exact: true })).toBeVisible()
  await expect(frame.getByRole("img", { name: "Old selection", exact: true })).toHaveCount(0)
})
