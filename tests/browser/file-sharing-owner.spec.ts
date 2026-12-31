import AxeBuilder from "./axe.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { imageDigest, imageObjectKeys } from "../../src/features/images/types.ts"

test.describe.configure({ timeout: 60_000 })

const OTHER = "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f"
const PATH = "plan.md"
const NOTE = "# Plan\n\nA file to share.\n"
const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64"))
const DRAWING = JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} })
const projectUrl = (id: string, path = PATH) => new URL(`projects/${id}/${path}`, APP_URL).href
const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" }
type LinkRow = { id: string; file_id: string; path: string; token: string; created_at: string; revoked_at: string | null; view: unknown }
const STANDARD = { width: "standard", textSize: "default", wideMedia: false, wideTables: false, wideCode: false, fullHeightDrawings: false }

/** Intercept only the new owner RPCs; normal project sync uses the shared fake. */
async function ownerFixture(page: Page, options: { role?: "owner" | "editor" | "commenter" | "viewer"; archived?: boolean; reading?: Record<string, unknown>; path?: string } = {}) {
  const path = options.path ?? PATH
  const role = options.role ?? "owner"
  const server = new FakeProjectServer()
  const owner = role === "owner" ? person.id : OTHER
  const remote = server.remote(owner)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Sharing check")
  if (path.endsWith(".png")) {
    const assetId = crypto.randomUUID()
    const asset = await remote.uploadImage!(id, { id: assetId, ...imageObjectKeys(id, assetId), media_type: "image/png", width: 1, height: 1, byte_length: PNG.length, sha256: await imageDigest(PNG),
      preview_type: "image/png", preview_byte_length: PNG.length, preview_width: 1, preview_height: 1 }, new Blob([PNG], { type: "image/png" }))
    await remote.saveFiles(id, crypto.randomUUID(), [{ op: "asset", path, asset_id: asset.id }])
  } else await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: path.endsWith(".excalidraw") ? DRAWING : NOTE }])
  const fileId = server.projects.get(id)!.files.get(path)!.id
  if (role !== "owner") server.share(id, person.id, role)
  if (options.archived) await remote.archiveProject(id)
  await fakeSupabase(page, { server })
  const sharing = { row: null as LinkRow | null, rotations: 0, readFailure: false, writeFailure: false, viewFailure: false, viewWait: null as Promise<void> | null, calls: [] as Array<{ name: string; args: Record<string, unknown> }> }
  await page.route(/\/rest\/v1\/rpc\/(?:get_file_share|set_file_share|set_file_share_view)$/, async route => {
    const request = route.request()
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    const name = new URL(request.url()).pathname.split("/").at(-1)!
    const args = request.postDataJSON() as Record<string, unknown>
    sharing.calls.push({ name, args })
    if (args.project_id !== id || args.file_id !== fileId) return route.fulfill({ status: 403, headers, json: { code: "42501", message: "File unavailable" } })
    if (name === "get_file_share" && sharing.readFailure) return route.fulfill({ status: 503, headers, json: { code: "", message: "Sharing is temporarily unavailable." } })
    if (name === "set_file_share") {
      if (sharing.writeFailure) return route.fulfill({ status: 403, headers, json: { code: "42501", message: "File sharing was refused." } })
      if (args.enabled) {
        if (!sharing.row || sharing.row.revoked_at || args.replace_link) {
          const token = String.fromCharCode(97 + sharing.rotations++).repeat(64)
          sharing.row = { id: sharing.row?.id ?? crypto.randomUUID(), file_id: fileId, path, token, created_at: "2026-11-03T10:00:00Z", revoked_at: null, view: args.view ?? sharing.row?.view ?? null }
        }
      } else if (sharing.row) sharing.row.revoked_at = "2026-11-03T11:00:00Z"
    }
    if (name === "set_file_share_view") {
      await sharing.viewWait
      if (sharing.viewFailure || !sharing.row || sharing.row.revoked_at) return route.fulfill({ status: 400, headers, json: { code: "22023", message: "The view was refused." } })
      sharing.row.view = args.view
    }
    const file = [...server.projects.get(id)!.files.values()].find(candidate => candidate.id === fileId)
    if (sharing.row && file) sharing.row.path = file.path
    return route.fulfill({ headers, json: sharing.row })
  })
  await page.addInitScript(() => {
    if (window !== window.top) return
    const writes: string[] = []
    Object.defineProperty(window, "__sharedFileCopies", { value: writes })
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { writes.push(value) } } })
  })
  if (options.reading) await page.addInitScript(value => { if (window === window.top) localStorage.setItem("elaborating.reading.v1", value) }, JSON.stringify(options.reading))
  await signedIn(page)
  await page.goto(projectUrl(id, path))
  if ((page.viewportSize()?.width ?? 1280) < 600) await expect(page.getByRole("button", { name: "Back to files and projects" })).toBeVisible({ timeout: 15_000 })
  else if (options.archived) await expect(page.getByRole("button", { name: "Unarchive", exact: true })).toBeVisible({ timeout: 15_000 })
  else await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  return { server, remote, id, fileId, sharing }
}

async function openSharing(page: Page, phone = false, path = PATH) {
  if (phone) {
    if (!(await page.getByRole("region", { name: "Files and projects", exact: true }).isVisible())) await page.getByRole("button", { name: "Back to files and projects" }).click()
    const files = page.getByRole("navigation", { name: "Workspace files" }).first()
    await files.getByRole("button", { name: `Actions for ${path}`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Share file", exact: true }).click()
  } else await page.getByRole("button", { name: "Share file", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Share file", exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

for (const width of [1280, 390]) {
  test.describe(`owner sharing at ${width}px`, () => {
    const phone = width < 600
    test.use({ viewport: { width, height: 900 }, hasTouch: phone })

    test("enables, copies, restores, replaces and disables one file link", async ({ page }) => {
      const fixture = await ownerFixture(page)
      const dialog = await openSharing(page, phone)
      await expect(dialog.getByText("Link sharing is off.", { exact: true })).toBeVisible()
      await expect(dialog).toContainText("underlying source")
      await expect(dialog).toContainText("separate from private project comments")
      await dialog.getByRole("button", { name: "Enable link", exact: true }).click()
      const input = dialog.getByRole("textbox", { name: "Unlisted file link" })
      const first = new URL(`/s/${"a".repeat(64)}`, APP_URL).href
      await expect(input).toHaveValue(first)
      await expect(dialog.getByRole("link", { name: "Open link" })).toHaveAttribute("href", first)
      await dialog.getByRole("button", { name: "Copy link", exact: true }).click()
      await expect(dialog.getByText("Link copied.", { exact: true })).toBeVisible()
      expect(await page.evaluate(() => (window as unknown as { __sharedFileCopies: string[] }).__sharedFileCopies)).toEqual([first])
      const axe = await new AxeBuilder({ page }).include('[role="dialog"]').analyze()
      expect(axe.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => node.target) }))).toEqual([])
      const box = await dialog.boundingBox()
      expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true)
      await dialog.getByRole("button", { name: "Close", exact: true }).click()
      await expect(dialog).toBeHidden()
      await openSharing(page, phone)
      await expect(input).toHaveValue(first)
      page.once("dialog", prompt => prompt.accept())
      await dialog.getByRole("button", { name: "Replace link", exact: true }).click()
      await expect(input).toHaveValue(new URL(`/s/${"b".repeat(64)}`, APP_URL).href)
      await dialog.getByRole("button", { name: "Disable link", exact: true }).click()
      await expect(dialog.getByText("Link sharing is off.", { exact: true })).toBeVisible()
      await expect(input).toHaveCount(0)
      expect(fixture.sharing.row?.revoked_at).not.toBeNull()
      expect(fixture.sharing.calls.filter(call => call.name === "set_file_share").map(call => call.args)).toEqual([
        { project_id: fixture.id, file_id: fixture.fileId, enabled: true, replace_link: false, view: STANDARD },
        { project_id: fixture.id, file_id: fixture.fileId, enabled: true, replace_link: true },
        { project_id: fixture.id, file_id: fixture.fileId, enabled: false, replace_link: false },
      ])
      expect(fixture.server.projects.get(fixture.id)!.members.size).toBe(0)
      expect(fixture.server.content(fixture.id, PATH)).toBe(NOTE)
    })
  })
}

test("a new link opens with the owner's settings, and the owner can change that without touching either", async ({ page, appErrors }) => {
  const reading = { width: "wide", textSize: "large", wideMedia: true, wideTables: false }
  const { sharing, id, fileId } = await ownerFixture(page, { reading })
  const own = { ...STANDARD, ...reading }
  const dialog = await openSharing(page)
  await expect(dialog).toContainText("A new link opens with your Reading settings.")
  await dialog.getByRole("button", { name: "Enable link", exact: true }).click()
  await expect(dialog.getByRole("region", { name: "How it opens" })).toContainText("With your Reading settings, as they are now.")
  await expect(dialog.getByRole("button", { name: "Use my settings" })).toHaveCount(0)
  expect(sharing.row?.view).toEqual(own)
  const token = sharing.row!.token

  await dialog.getByRole("button", { name: "Change", exact: true }).click()
  for (const name of ["Full-height drawings and diagrams", "Wide tables"]) {
    await dialog.getByRole("switch", { name }).click()
    await expect(dialog.getByRole("switch", { name })).toBeChecked()
  }
  await dialog.getByRole("combobox", { name: "Document width" }).click()
  await page.getByRole("option", { name: "Full width" }).click()
  await expect(dialog.getByText("Saved. This link now opens this way.")).toBeVisible()
  await expect.poll(() => sharing.row?.view).toEqual({ ...own, width: "full", wideTables: true, fullHeightDrawings: true })
  await expect(dialog).toContainText("With settings of its own.")
  expect(sharing.row!.token).toBe(token)
  // Their own settings are as they were.
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("elaborating.reading.v1")!) as unknown)).toEqual(reading)
  const axe = await new AxeBuilder({ page }).include('[role="dialog"]').analyze()
  expect(axe.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => node.target) }))).toEqual([])

  // A refusal shows what is really saved.
  sharing.viewFailure = true
  appErrors.expect("The view was refused.")
  const code = dialog.getByRole("switch", { name: "Wide code blocks" })
  await code.click()
  await expect(dialog.getByRole("alert")).toHaveText("The view was refused.")
  await expect(code).not.toBeChecked()
  sharing.viewFailure = false

  // A replacement keeps the look; the settings button brings it back to the owner's.
  page.once("dialog", prompt => prompt.accept())
  await dialog.getByRole("button", { name: "Replace link", exact: true }).click()
  await expect(dialog.getByText("Link replaced. The old link no longer works.")).toBeVisible()
  expect(sharing.calls.filter(call => call.name === "set_file_share").at(-1)?.args).toEqual({ project_id: id, file_id: fileId, enabled: true, replace_link: true })
  await dialog.getByRole("button", { name: "Use my settings" }).click()
  await expect.poll(() => sharing.row?.view).toEqual(own)
  await expect(dialog).toContainText("With your Reading settings, as they are now.")
})

test("a link from before this existed opens in the standard view until its owner says otherwise", async ({ page }) => {
  const { sharing, fileId } = await ownerFixture(page, { reading: { width: "wide", textSize: "default", wideMedia: false, wideTables: false } })
  sharing.row = legacyRow(fileId)
  const dialog = await openSharing(page)
  await expect(dialog.getByRole("region", { name: "How it opens" })).toContainText("In the standard view.")
  expect(sharing.calls.filter(call => call.name !== "get_file_share")).toEqual([])
  await dialog.getByRole("button", { name: "Use my settings" }).click()
  await expect.poll(() => sharing.row?.view).toEqual({ ...STANDARD, width: "wide" })
})

const legacyRow = (fileId: string, path = PATH): LinkRow => ({ id: crypto.randomUUID(), file_id: fileId, path, token: "e".repeat(64), created_at: "2026-11-03T10:00:00Z", revoked_at: null, view: null })

test("a save that fails, and cannot be checked either, goes back to the last look the server gave", async ({ page, appErrors }) => {
  const { sharing, fileId } = await ownerFixture(page, { reading: { width: "wide", textSize: "default", wideMedia: false, wideTables: false } })
  sharing.row = legacyRow(fileId)
  const dialog = await openSharing(page)
  const view = dialog.getByRole("region", { name: "How it opens" })
  await expect(view).toContainText("In the standard view.")
  sharing.viewFailure = sharing.readFailure = true
  appErrors.expect("The view was refused.")
  await dialog.getByRole("button", { name: "Use my settings" }).click()
  await expect(dialog.getByRole("alert")).toHaveText("The view was refused.")
  await expect(view).toContainText("In the standard view.")
  await dialog.getByRole("button", { name: "Change", exact: true }).click()
  const tables = dialog.getByRole("switch", { name: "Wide tables" })
  await tables.click()
  await expect(dialog.getByRole("alert")).toHaveText("The view was refused.")
  await expect(tables).not.toBeChecked()
  expect(sharing.row.view).toBeNull()
  // The button is still there to try again with, and the switch still turns the same way.
  sharing.viewFailure = sharing.readFailure = false
  await tables.click()
  await expect(dialog.getByText("Saved. This link now opens this way.")).toBeVisible()
  await expect(tables).toBeChecked()
  expect(sharing.row.view).toEqual({ ...STANDARD, wideTables: true })
  await dialog.getByRole("button", { name: "Use my settings" }).click()
  await expect.poll(() => sharing.row?.view).toEqual({ ...STANDARD, width: "wide" })
})

test("closing, replacing and disabling wait for a save, which then shows the link that is on now", async ({ page, appErrors }) => {
  const { sharing, fileId } = await ownerFixture(page)
  sharing.row = legacyRow(fileId)
  const dialog = await openSharing(page)
  let answer = () => {}
  sharing.viewWait = new Promise(resolve => { answer = resolve })
  await dialog.getByRole("button", { name: "Use my settings" }).click()
  for (const name of ["Close", "Replace link", "Disable link"]) await expect(dialog.getByRole("button", { name, exact: true })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeVisible()
  // Replaced from another tab meanwhile.
  sharing.row.token = "f".repeat(64)
  answer()
  await expect(dialog.getByText("Saved. This link now opens this way.")).toBeVisible()
  await expect(dialog.getByRole("textbox", { name: "Unlisted file link" })).toHaveValue(new URL(`/s/${"f".repeat(64)}`, APP_URL).href)

  // A failure is told in the dialog it happened in.
  sharing.viewWait = new Promise(resolve => { answer = resolve })
  sharing.viewFailure = true
  appErrors.expect("The view was refused.")
  await dialog.getByRole("button", { name: "Change", exact: true }).click()
  await dialog.getByRole("switch", { name: "Wide tables" }).click()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeVisible()
  answer()
  await expect(dialog.getByRole("alert")).toHaveText("The view was refused.")
  await dialog.getByRole("button", { name: "Close", exact: true }).click()
  await expect(dialog).toBeHidden()
})

test("a drawing's link offers only full height", async ({ page }) => {
  // Everything else about this look is of no use to a drawing.
  const { sharing } = await ownerFixture(page, { path: "board.excalidraw", reading: { width: "wide", textSize: "large", wideMedia: true, wideTables: true } })
  const dialog = await openSharing(page)
  await expect(dialog).toContainText("A new link opens with your Reading settings.")
  await dialog.getByRole("button", { name: "Enable link", exact: true }).click()
  await dialog.getByRole("button", { name: "Change", exact: true }).click()
  await expect(dialog.getByRole("switch")).toHaveCount(1)
  await expect(dialog.getByRole("combobox")).toHaveCount(0)
  await dialog.getByRole("switch", { name: "Full-height drawings and diagrams" }).click()
  await expect(dialog.getByText("Saved. This link now opens this way.")).toBeVisible()
  await expect(dialog).toContainText("With settings of its own.")
  expect(sharing.row?.view).toMatchObject({ fullHeightDrawings: true, width: "wide" })
})

test("an image's link has no look to choose", async ({ page }) => {
  await ownerFixture(page, { path: "photo.png" })
  const dialog = await openSharing(page)
  const enable = dialog.getByRole("button", { name: "Enable link", exact: true })
  await expect(enable).toBeEnabled()
  await expect(dialog).not.toContainText("Reading settings")
  await enable.click()
  await expect(dialog.getByText("Link sharing is on.", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("region", { name: "How it opens" })).toHaveCount(0)
  await expect(dialog).not.toContainText("change this for themselves")
})

for (const role of ["editor", "commenter", "viewer"] as const) {
  test(`${role} has no file-link controls`, async ({ page }) => {
    const { sharing } = await ownerFixture(page, { role })
    await expect(page.getByRole("button", { name: "Share file", exact: true })).toHaveCount(0)
    const files = page.getByRole("navigation", { name: "Workspace files" }).first()
    await files.getByRole("button", { name: `Actions for ${PATH}`, exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "Copy filename", exact: true })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Share file", exact: true })).toHaveCount(0)
    expect(sharing.calls).toEqual([])
  })
}

test("unsaved edits refuse sharing until they are saved and synchronized", { tag: "@private-draft" }, async ({ page }) => {
  const { sharing, server, id } = await ownerFixture(page)
  await page.getByRole("button", { name: "Source", exact: true }).click()
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("More text.")
  await page.getByRole("button", { name: "Share file", exact: true }).click()
  await expect(page.getByText("Save or discard this file's unsaved changes before sharing it.", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog", { name: "Share file", exact: true })).toHaveCount(0)
  expect(sharing.calls).toEqual([])
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => server.content(id, PATH)).toContain("More text.")
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  const dialog = await openSharing(page)
  await expect(dialog.getByRole("button", { name: "Enable link", exact: true })).toBeEnabled()
})

test("a read failure retries and a refused change remains visibly off", async ({ page, appErrors }) => {
  const { sharing } = await ownerFixture(page)
  sharing.readFailure = true
  appErrors.expect("Sharing is temporarily unavailable.")
  const dialog = await openSharing(page)
  await expect(dialog.getByRole("alert")).toHaveText("Sharing is temporarily unavailable.")
  sharing.readFailure = false
  await dialog.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "Enable link", exact: true })).toBeVisible()
  sharing.writeFailure = true
  appErrors.expect("File sharing was refused.")
  await dialog.getByRole("button", { name: "Enable link", exact: true }).click()
  await expect(dialog.getByRole("alert")).toHaveText("File sharing was refused.")
  await expect(dialog.getByText("Link sharing is off.", { exact: true })).toBeVisible()
  expect(sharing.row).toBeNull()
})

test("an archived project's owner can still enable and disable its file link", async ({ page }) => {
  const { sharing } = await ownerFixture(page, { archived: true })
  await expect(page.getByRole("banner").getByRole("status").filter({hasText: "This project is archived. Unarchive it to make changes."})).toBeVisible()
  const dialog = await openSharing(page)
  await dialog.getByRole("button", { name: "Enable link", exact: true }).click()
  await expect(dialog.getByText("Link sharing is on.", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Disable link", exact: true }).click()
  await expect(dialog.getByText("Link sharing is off.", { exact: true })).toBeVisible()
  expect(sharing.row?.revoked_at).not.toBeNull()
})

test.describe("compact file actions", () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true })

  test("an owner can share the active file and identify each view in a narrow menu", { tag: "@mobile-parity" }, async ({ page }) => {
    const path = "long-project-document-".repeat(5) + ".md"
    const { sharing } = await ownerFixture(page, { path })
    const actions = page.getByRole("button", { name: "File actions", exact: true })
    await actions.tap()
    for (const [name, icon] of [["Source", "code"], ["Rendered", "eye"]]) {
      const view = page.getByRole("menuitemradio", { name, exact: true })
      await expect(view.locator(`svg.lucide-${icon}`)).toBeVisible()
      await expect(view).toHaveAttribute("aria-checked", String(name === "Rendered"))
    }
    await page.getByRole("menuitem", { name: "Share file", exact: true }).tap()
    const dialog = page.getByRole("dialog", { name: "Share file" })
    await expect(dialog).toContainText(path)
    await expect(dialog.getByText("Link sharing is off.")).toBeVisible()
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    expect(sharing.calls.map(c => c.name)).toEqual(["get_file_share"])
  })
})
