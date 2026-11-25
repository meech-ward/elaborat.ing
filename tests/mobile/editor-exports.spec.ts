import { strFromU8, unzipSync } from "fflate"
import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"
import { downloadInstallScript, exportChunkEvent } from "../../mobile/src/downloadBridge.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"

test("a phone compiles a D2 diagram and syncs its drawing and layout", async ({ page }) => {
  const fake = await fakeSupabase(page)
  await signedIn(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Field diagrams")
  const diagram = "spring -> creek: water\n"
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "watershed.d2", content: diagram }])
  await page.goto(new URL(`projects/${id}/watershed.d2`, APP_URL).href)
  await expect(page.getByRole("tabpanel", { name: "watershed.d2", exact: true }).locator("canvas.interactive")).toBeVisible({ timeout: 45_000 })
  await expect.poll(() => fake.server.content(id, "watershed.excalidraw"), { timeout: 30_000 }).toBeDefined()
  expect(JSON.parse(fake.server.content(id, "watershed.excalidraw")!).elements.length).toBeGreaterThan(2)
  expect(JSON.parse(fake.server.content(id, "watershed.d2.json")!)).toHaveProperty("baseline")
  expect(fake.server.content(id, "watershed.d2")).toBe(diagram)
})

test("a phone adds a rectangle from the compact drawing palette and reopens the saved drawing", async ({ page }) => {
  const fake = await fakeSupabase(page)
  await signedIn(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Field drawings")
  const drawing = { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "site.excalidraw", content: JSON.stringify(drawing) }])
  await page.goto(new URL(`projects/${id}/site.excalidraw`, APP_URL).href)
  const panel = page.getByRole("tabpanel", { name: "site.excalidraw", exact: true })
  const canvas = panel.locator(".excalidraw canvas.interactive")
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  const rectangle = panel.getByRole("group", { name: "Drawing tools" }).getByRole("button", { name: "Rectangle", exact: true })
  await rectangle.tap()
  await expect(rectangle).toHaveAttribute("aria-pressed", "true")
  const box = (await canvas.boundingBox())!
  const x = box.x + box.width / 3, y = box.y + box.height / 3
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 80, y + 75, { steps: 8 })
  await page.mouse.up()
  const actions = page.getByRole("button", { name: "File actions", exact: true })
  await actions.tap()
  await page.getByRole("menuitem", { name: "Save", exact: true }).tap()
  await expect.poll(() => JSON.parse(fake.server.content(id, "site.excalidraw")!).elements.length).toBe(1)
  await page.reload()
  await expect(panel.locator(".wb-native-view [aria-live]").first()).toContainText("1 elements")
})

/** Emulate the native file receiver. The complete download/Blob/chunk path on the
 * web side uses the scripts and click handlers embedded in the phone app. */
async function receiveExport(page: Page) {
  const capability = crypto.randomUUID()
  const done = Promise.withResolvers<{ bytes: Buffer; name: string }>()
  const chunks: Buffer[] = []
  let name = "", size = 0, offset = 0, id = ""
  await page.exposeFunction("receiveExportPart", async (raw: string) => {
    const part = JSON.parse(raw)
    if (part.capability !== capability) return
    const respond = (offset: number | null) => page.evaluate(({ id, offset, event }) => {
      window.dispatchEvent(new CustomEvent(event, { detail: { id, offset } }))
    }, { id, offset, event: exportChunkEvent })
    if (part.type === "begin") {
      name = part.name; size = part.size; id = part.id
      await respond(0)
    } else if (part.type === "chunk" && part.id === id) {
      if (part.offset !== offset) return done.reject(new Error("Unexpected export offset"))
      const bytes = Buffer.from(part.data, "base64")
      chunks.push(bytes)
      offset += bytes.length
      await respond(offset)
    } else if (part.type === "share" && part.id === id) {
      if (offset !== size) return done.reject(new Error("Incomplete document"))
      await respond(null)
      done.resolve({ bytes: Buffer.concat(chunks), name })
    } else done.reject(new Error("Export interrupted"))
  })
  await page.addInitScript(() => {
    const host = window as unknown as { receiveExportPart(raw: string): void }
    Object.assign(window, { ReactNativeWebView: { postMessage: host.receiveExportPart } })
  })
  await page.addInitScript(downloadInstallScript(phoneOrigin, capability))
  return { done: done.promise }
}

test("an unlisted phone reader hands editable Google Docs bytes to the app and loses access after the link is disabled", async ({ page, appErrors }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  const file = crypto.randomUUID(), share = crypto.randomUUID(), token = "ab".repeat(32)
  const source = "# Field guide\n\nA **portable** shoreline report."
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" }
  let revoked = false
  await page.route(phoneBackend + "/functions/v1/file-share", async route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    return route.fulfill({ status: revoked ? 404 : 200, headers, json: revoked ? { error: "Shared file unavailable" } : {
      share: { id: share, file_id: file, path: "guide.md", version: 1, revision: 1, archived: false },
      files: [{ id: file, path: "guide.md", content: source, version: 1 }], images: [],
    } })
  })
  await page.route(phoneBackend + "/rest/v1/rpc/list_file_share_comments", route => route.fulfill({
    headers, json: { share_id: share, file_id: file, file_version: 1, archived: false, can_moderate: false, threads: [] },
  }))
  const { done } = await receiveExport(page)
  await page.goto(phoneOrigin + "/s/" + token)
  await page.getByRole("button", { name: "Export", exact: true }).tap()
  await page.getByRole("menuitem", { name: "Export to Google Docs", exact: true }).tap()
  const dialog = page.getByRole("dialog", { name: "Export to Google Docs" })
  await dialog.getByRole("button", { name: "Prepare export" }).tap()
  await dialog.getByRole("button", { name: "Download DOCX" }).tap({ timeout: 45_000 })
  const { name, bytes } = await done
  expect(name).toMatch(/\.docx$/)
  const xml = strFromU8(unzipSync(bytes)["word/document.xml"])
  expect(xml).toContain("Field guide")
  expect(xml).toContain("portable")
  expect(xml).toContain("shoreline report.")
  expect(xml).toContain("<w:b")
  revoked = true
  appErrors.expect("This link is unavailable.")
  await page.reload()
  await expect(page.getByRole("heading", { name: "Shared file unavailable" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Export", exact: true })).toHaveCount(0)
})
