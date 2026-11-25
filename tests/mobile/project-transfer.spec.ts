import { randomBytes } from "node:crypto"
import { strFromU8, unzipSync, zipSync } from "fflate"
import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "../browser/fake-supabase.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"
import { chunkBytes } from "../../mobile/src/downloadBridge.ts"
import { serveImageUploads } from "./imageUploadServer.ts"
import { receiveExport } from "./receiveExport.ts"

// The installed app keeps its IndexedDB in a persistent WKWebsiteDataStore.
// WebKit's ephemeral store rejects Blob writes, including project images.
const installed = test.extend<{ backend: FakeSupabase }>({
  context: async ({ playwright, browserName, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, ignoreHTTPSErrors, serviceWorkers }, runTest) => {
    const context = await playwright[browserName].launchPersistentContext("", {
      viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, ignoreHTTPSErrors, serviceWorkers,
    })
    try { await runTest(context) } finally { await context.close() }
  },
  backend: async ({ page }, runTest) => {
    const fake = await fakeSupabase(page, { origin: phoneBackend })
    const server = await serveImageUploads(page, fake.server)
    try { await runTest(fake) } finally { await server[Symbol.asyncDispose]() }
  },
})

async function chooseZip(page: Page, name: string, bytes: Buffer) {
  await page.getByRole("button", { name: "Import a folder or .zip" }).tap()
  const chosen = page.waitForEvent("filechooser")
  await page.getByRole("menuitem", { name: "A .zip file" }).tap()
  await (await chosen).setFiles({ name, mimeType: "application/zip", buffer: bytes })
  const status = page.getByRole("status").filter({ hasText: "Imported" })
  const title = name.slice(0, -4)
  await expect(status).toContainText(`Imported ${title}: 3 files and 1 folder.`)
  const href = await status.getByRole("link", { name: title }).getAttribute("href")
  return new URL(href!, phoneOrigin).pathname.split("/").at(-1)!
}

installed("Files imports a project ZIP and its native export imports back with exact text, image bytes and empty folders", async ({ page, backend: fake }) => {
  await signedIn(page)
  const { done } = await receiveExport(page)
  // Non-repeating file bytes ensure the compressed archive crosses a native chunk boundary.
  const attachment = randomBytes(chunkBytes + 16_384).toString("base64")
  const note = "\uFEFF# Survey\r\n\r\nCafé 🪨\tend\r\n"
  const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64")
  const files = {
    "notes/site.md": Buffer.from(note), "records/field.txt": Buffer.from(attachment),
    "images/site.png": photo, "empty/": Buffer.alloc(0),
  }
  await page.goto(phoneOrigin)
  const originalId = await chooseZip(page, "Survey.zip", Buffer.from(zipSync(files)))
  await expect.poll(() => fake.server.paths(originalId)).toEqual(["images/site.png", "notes/site.md", "records/field.txt"])
  await page.getByRole("button", { name: "Actions for Survey" }).tap()
  await page.getByRole("menuitem", { name: "Download project" }).tap()
  const { name, bytes } = await done
  expect(name).toBe("Survey.zip")
  expect(bytes.length).toBeGreaterThan(chunkBytes)
  const entries = unzipSync(bytes)
  expect(Object.keys(entries).sort()).toEqual(Object.keys(files).sort())
  for (const [path, expected] of Object.entries(files))
    expect(Buffer.from(entries[path]).equals(expected), path).toBe(true)

  const copyId = await chooseZip(page, "Restored survey.zip", bytes)
  expect(copyId).not.toBe(originalId)
  await expect.poll(() => fake.server.paths(copyId)).toEqual(["images/site.png", "notes/site.md", "records/field.txt"])
  expect(fake.server.content(copyId, "notes/site.md")).toBe(note)
  expect(fake.server.content(copyId, "records/field.txt") === attachment).toBe(true)
  await expect.poll(() => fake.server.projects.get(copyId)?.folders.has("empty")).toBe(true)
  const asset = [...fake.server.assets.values()].find(asset => asset.projectId === copyId)!
  expect(Buffer.from(await asset.bytes.arrayBuffer())).toEqual(photo)
})

test("a phone hands Notion a ZIP with editable HTML from the note and its embedded document", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  await signedIn(page)
  const { done } = await receiveExport(page)
  const projectId = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(projectId, "Field journal")
  await remote.saveFiles(projectId, crypto.randomUUID(), [
    { op: "put", path: "notes/terrain.mdx", content: '# Terrain\n\n**Limestone**.\n\n<Document src="notes/detail.md" title="Observation" defaultCollapsed />' },
    { op: "put", path: "notes/detail.md", content: "## Shoreline\n\nVisible at low tide.\n" },
    { op: "put", path: "private.md", content: "Unreferenced note." },
  ])
  await page.goto(phoneOrigin + "/projects/" + projectId + "/notes/terrain.mdx")
  await page.getByRole("button", { name: "File actions", exact: true }).tap()
  await page.getByRole("menuitem", { name: "Export to Notion", exact: true }).tap()
  const dialog = page.getByRole("dialog", { name: "Export to Notion" })
  await dialog.getByRole("button", { name: "Prepare export" }).tap()
  await expect(dialog.getByRole("status")).toContainText("2 documents and 0 images", { timeout: 45_000 })
  await dialog.getByRole("button", { name: "Download ZIP" }).tap()
  const { name, bytes } = await done
  expect(name).toBe("terrain-notion.zip")
  const entries = unzipSync(bytes)
  expect(Object.keys(entries)).toEqual(["terrain.html"])
  const html = strFromU8(entries["terrain.html"])
  expect(html).toContain("<h1>Terrain</h1>")
  expect(html).toContain("<strong>Limestone</strong>")
  expect(html).toContain("Shoreline")
  expect(html).toContain("Visible at low tide.")
  expect(html).not.toContain("Unreferenced note.")
})
