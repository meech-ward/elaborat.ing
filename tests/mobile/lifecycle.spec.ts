import { lifecycleScript } from "../../mobile/src/lifecycle.ts"
import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, quiet, signedIn } from "../browser/fake-supabase.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"

const note = "shoreline.md"
const title = "North shore survey"
const newTitle = "Wetlands survey"

async function openSharedProject(page: Page) {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(crypto.randomUUID())
  await owner.createProject(id, "Shoreline")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: note, content: "# " + title }])
  fake.server.share(id, person.id, "editor")
  await signedIn(page)
  await page.goto(phoneOrigin + `/projects/${id}/${note}`)
  const preview = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(preview.getByRole("heading", { name: title })).toBeVisible()
  // Wait for the initial open, first sync and Realtime join to settle. The
  // fake server never sends notifications for writes unless signalled.
  await quiet(fake)
  async function updateOnServer() {
    const version = fake.server.projects.get(id)!.files.get(note)!.version
    const saved = await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: note, base_version: version, content: "# " + newTitle }])
    expect(saved.status).toBe("saved")
  }
  return { id, owner, fake, preview, updateOnServer }
}

test("returning to the phone catches up an open file after missing its Realtime signal", async ({ page }) => {
  const { preview, updateOnServer } = await openSharedProject(page)
  await page.evaluate(lifecycleScript(phoneOrigin, false))
  await updateOnServer()
  await expect(preview.getByRole("heading", { name: title })).toBeVisible()
  await page.evaluate(lifecycleScript(phoneOrigin, true))
  await expect(preview.getByRole("heading", { name: newTitle })).toBeVisible()
  await expect(preview.getByRole("heading", { name: title })).toHaveCount(0)
})

test("returning to the phone detects lost membership without a signal and leaves the private channel", async ({ page, appErrors }) => {
  const { id, owner, fake, preview, updateOnServer } = await openSharedProject(page)
  await page.evaluate(lifecycleScript(phoneOrigin, false))
  await owner.shareProject(id, person.id, null)
  await updateOnServer()
  const topic = `realtime:project:${id}`
  expect(fake.left).not.toContain(topic)
  appErrors.expect("You can no longer change this project. Your work stays on this device.")
  appErrors.expect("Not synced")
  // With live editing on, the open note says it too.
  appErrors.expect("This note was deleted, or you no longer have access to it.")
  await page.evaluate(lifecycleScript(phoneOrigin, true))
  await expect.poll(() => fake.left).toContain(topic)
  await expect(preview.getByRole("heading", { name: title })).toBeVisible()
  await expect(preview.getByRole("heading", { name: newTitle })).toHaveCount(0)
  await expect(page.getByText("On device only", { exact: true }).first()).toBeVisible()
  await expect(page.locator(".wb-notice").filter({ hasText: "Your work stays on this device" })).toBeVisible()
  await page.getByRole("button", { name: "Back to files and projects" }).tap()
  await expect(page.getByText("You can no longer change this project. Your work stays on this device.").first()).toBeVisible()
})
