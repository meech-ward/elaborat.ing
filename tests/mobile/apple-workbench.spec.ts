import { readFileSync } from "node:fs"
import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"

const bridge = readFileSync(new URL("../../apple/App/Workspace.js", import.meta.url), "utf8")
  .replace("__WORKSPACE_ORIGIN__", phoneOrigin)

async function install(page: Page) {
  await page.addInitScript({ content: `
    if (window === top) {
      window.appleReports = {}
      const receiver = { postMessage({event, data}) { window.appleReports[event] = data } }
      ;(function(webkit) { ${bridge} })({ messageHandlers: {workspace: receiver} })
    }
  ` })
}

function send(page: Page, operation: string, input: Record<string, unknown>) {
  return page.evaluate(({ operation, input }) => {
    const host = (window as Window & { workspaceHost?: { run: (kind: string, input: unknown) => Promise<unknown> } }).workspaceHost
    return host?.run(operation, input)
  }, { operation, input })
}

function report(page: Page, name: string) {
  return page.evaluate(name => (window as Window & { appleReports?: Record<string, unknown> }).appleReports?.[name], name)
}

test("the Swift Files import writes a new file through the shared store and rejects collisions", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Apple Files")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Notes/a.md", content: "Keep me" }])
  await signedIn(page)
  await install(page)
  const route = phoneOrigin + "/projects/" + id
  await page.goto(route)
  await expect.poll(() => report(page, "catalog")).toMatchObject({ projectId: id, canManage: true })
  const { key } = await report(page, "catalog") as { key: string }
  const file = { action: "import", key, dir: "Notes", text: "# 新しい 🌊\n" }
  expect(await send(page, "files", { ...file, name: "a.md" })).toMatchObject({ error: expect.stringContaining("taken") })
  expect(await send(page, "files", { ...file, name: "../escape.md" })).toBeNull()
  expect(await send(page, "files", { ...file, name: "Imported.mdx" })).toEqual({ error: null })
  await expect(page).toHaveURL(route + "/Notes/Imported.mdx")
  await expect.poll(() => fake.server.content(id, "Notes/Imported.mdx")).toBe(file.text)
  expect(await fake.server.content(id, "Notes/a.md")).toBe("Keep me")
  await expect.poll(() => report(page, "catalog")).toMatchObject({ canManage: false })
  expect(await send(page, "files", { ...file, name: "stale.md" })).toBeNull()
})

test("the Swift reading sheet changes the shared appearance and restores it on launch", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  await page.goto(phoneOrigin)
  await expect.poll(() => report(page, "display-state")).toMatchObject({ mode: "system" })
  const state = await report(page, "display-state") as { theme: string; reading: Record<string, unknown> }
  const input = { mode: "dark", theme: state.theme, reading: { ...state.reading, width: "wide", textSize: "large" } }
  expect(await send(page, "display", input)).toBe(true)
  await expect.poll(() => report(page, "display-state")).toMatchObject(input)
  await page.reload()
  await expect.poll(() => report(page, "display-state")).toMatchObject(input)
  await expect(page.locator("html")).toHaveAttribute("data-appearance-mode", "dark")
})

test("the drawing tools menu clears the native bar in both orientations", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Drawing tools")
  const content = JSON.stringify({ type: "excalidraw", version: 2, elements: [], files: {}, appState: {} })
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "sketch.excalidraw", content }])
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id + "/sketch.excalidraw")
  const tools = page.getByRole("button", { name: "More tools", exact: true })
  await expect(tools).toBeVisible({ timeout: 35_000 })
  for (const [width, height, top, side] of [[420, 912, 116, 0], [912, 420, 48, 62]]) {
    await page.setViewportSize({ width, height })
    const safe = { top: side ? 0 : 62, bottom: 18, left: side, right: side }
    await send(page, "geometry", { ...safe, top, width, height, safe, restingTop: top, textScale: 1 })
    await tools.click()
    const fit = page.getByRole("menuitem", { name: "Fit drawing", exact: true })
    await expect(fit).toBeVisible()
    await expect.poll(async () => (await fit.boundingBox())!.y).toBeGreaterThanOrEqual(top)
    await fit.tap()
    await expect(fit).toBeHidden()
  }
})
