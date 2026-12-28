import { expect } from "../browser/fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, somebodyElse, type FakeSupabase } from "../browser/fake-supabase.ts"
import { frame, isLive, NOTE, rendered, shared, theyType } from "../browser/live-notes-support.ts"
import { persistentImageTest } from "../browser/persistent-image-context.ts"
import { showView } from "../browser/views.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"
import { serveImageUploads } from "./imageUploadServer.ts"

const PATH = "note.mdx"
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64")
const installed = persistentImageTest.extend<{ backend: FakeSupabase }>({
  backend: async ({ page }, runTest) => {
    const fake = await fakeSupabase(page, { origin: phoneBackend, live: true })
    const server = await serveImageUploads(page, fake.server)
    try { await runTest(fake) } finally { await server[Symbol.asyncDispose]() }
  },
})

installed("a picture chosen on a phone is stored at once in a Live note, where others go on writing", async ({ page, backend: fake }) => {
  const id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  await remote.createProject(id, "Field notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: PATH, content: NOTE }])
  fake.server.share(id, somebodyElse.id, "editor")
  await signedIn(page)
  await page.goto(`${phoneOrigin}/projects/${id}/${PATH}`)
  await showView(page, "Rendered")
  await expect(rendered(page)).toBeVisible({ timeout: 30_000 })
  const live = { fake, id, as: person.id }
  await isLive(live, PATH)
  await quiet(fake)
  await frame(page).getByText("First paragraph.").first().click({ button: "right" })
  await frame(page).getByRole("menu", { name: "Insert block" }).getByRole("menuitem", { name: "Image", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Insert image", exact: true })
  await dialog.getByLabel("Upload images", { exact: true }).setInputFiles({ name: "tide.png", mimeType: "image/png", buffer: png })
  await theyType(live, PATH, "First", "Above. ")
  await dialog.getByLabel("Image description", { exact: true }).fill("A tide pool")
  await dialog.getByRole("button", { name: "Insert image", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(frame(page).getByRole("img", { name: "A tide pool", exact: true })).toHaveAttribute("src", /^data:image/)
  await expect.poll(() => shared(live, PATH), { timeout: 15_000 }).toMatch(/Above\. First paragraph\.\n\n!\[A tide pool\]\(images\/tide-[0-9a-f]{8}\.png\)/)
  await expect.poll(() => fake.server.paths(id), { timeout: 15_000 }).toEqual([expect.stringMatching(/^images\/tide-[0-9a-f]{8}\.png$/), PATH])
})
