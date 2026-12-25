import { expect, test } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"
import { showView } from "../browser/views.ts"

const drawing = JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", files: {}, appState: {}, elements: [{
  id: "box", type: "rectangle", x: 0, y: 0, width: 160, height: 80, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "#a5d8ff", fillStyle: "solid",
  strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1,
  version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
}] })

for (const path of ["flow.d2", "sketch.excalidraw"]) test(`Source shortcuts never insert Markdown into ${path}`, async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  const content = path === "flow.d2" ? "a -> b: hello" : drawing
  await remote.createProject(id, "Canvas code")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content }])
  await signedIn(page)
  const moduleReady = Promise.withResolvers<void>()
  await page.route(/\/(?:Diagram|Drawing)View-[^/]+\.js$/, async route => {
    await moduleReady.promise
    await route.continue()
  })
  const menu = page.getByRole("button", { name: "File actions", exact: true })
  try {
    await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href, { waitUntil: "domcontentloaded" })
    await expect(page.getByRole("button", { name: "Back to files and projects" })).toBeEnabled()
    await expect(menu).toBeDisabled()
  } finally {
    moduleReady.resolve()
  }
  await expect(menu).toBeEnabled()
  await showView(page, "Code")
  const editor = page.getByRole("textbox", { name: "Source text" })
  await editor.click()
  await expect(page.getByRole("toolbar", { name: "Source tools" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Bold", exact: true })).toHaveCount(0)
  const before = await editor.textContent()
  for (const key of ["b", "i", "`"]) {
    await editor.press("ControlOrMeta+" + key)
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText(before!)
  }
})

for (const diagram of [false, true]) test(`${diagram ? "generated diagram" : "drawing"} Focus keeps zoom and tool and hides every control except its stable exit`, async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  const path = diagram ? "flow.d2" : "A deliberately long canvas title that belongs in the menu.excalidraw"
  await remote.createProject(id, "Canvas focus")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: diagram ? "a -> b: hello\n" : drawing }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${encodeURIComponent(path)}`, APP_URL).href)
  const canvas = page.locator(".excalidraw canvas").first()
  await expect(canvas).toBeVisible({ timeout: 45_000 })
  await expect(page.locator('[data-slot="phone-header"]')).not.toContainText(path)
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await expect(page.getByRole("menu")).toContainText(path)
  await page.keyboard.press("Escape")
  const tool = page.getByRole("group", { name: "Drawing tools", exact: true }).getByRole("button", { name: diagram ? "Select" : "Rectangle", exact: true })
  await tool.click()
  await page.getByRole("button", { name: "More tools", exact: true }).click()
  if (diagram) await expect(page.getByRole("menuitem", { name: "Draw", exact: true })).toHaveCount(0)
  await page.getByRole("menuitem", { name: "Zoom in", exact: true }).click()
  const dots = () => page.locator('[data-canvas-stage]').evaluate(node => (node as HTMLElement).style.getPropertyValue("--canvas-dot-size"))
  const zoom = await dots()
  const entry = page.getByRole("button", { name: "Full screen", exact: true })
  const bounds = await entry.boundingBox()
  await entry.click()
  const exit = page.getByRole("button", { name: "Exit full screen", exact: true })
  expect(await exit.boundingBox()).toEqual(bounds)
  await expect(page.locator('.wb-app button:visible')).toHaveCount(1)
  expect(await dots()).toBe(zoom)
  for (const [width, height] of [[320, 693], [830, 393], [768, 1024], [940, 730], [466, 678], [890, 626], [626, 890], [393, 830]]) {
    await page.setViewportSize({ width, height })
    await expect(exit).toBeVisible()
    await expect(page.locator('.wb-app button:visible')).toHaveCount(1)
    expect(await dots()).toBe(zoom)
    await expect.poll(async () => { const box = (await canvas.boundingBox())!; return [box.width, box.height] }).toEqual([width, height])
  }
  await exit.click()
  await expect(tool).toHaveAttribute("aria-pressed", "true")
  await page.getByRole("button", { name: "More tools", exact: true }).click()
  const fit = page.getByRole("menuitem", { name: "Fit drawing", exact: true })
  await expect(fit).toBeVisible()
  expect(await dots()).toBe(zoom)
  await fit.click()
  await expect(fit).toBeHidden()
  await page.screenshot({ path: `/tmp/c5-${diagram ? "diagram" : "drawing"}-${test.info().project.name}.png` })
})

test("an expanded embedded drawing has exit-only Focus and returns to its original document", async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  await remote.createProject(id, "Embedded canvas")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "sketch.excalidraw", content: drawing },
    { op: "put", path: "note.mdx", content: '# Notebook\n\nKeep this document.\n\n<Drawing src="sketch.excalidraw" />\n' },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.mdx`, APP_URL).href)
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  const opener = frame.getByRole("button", { name: "View drawing sketch.excalidraw", exact: true })
  await opener.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("region", { name: "Drawing canvas" })).toBeVisible()
  await dialog.getByRole("button", { name: "Zoom in", exact: true }).click()
  const transform = await dialog.locator(".rv-image").getAttribute("style")
  const bounds = await dialog.getByRole("button", { name: "Full screen", exact: true }).boundingBox()
  await dialog.getByRole("button", { name: "Full screen", exact: true }).click()
  await expect(dialog.locator("button:visible")).toHaveCount(1)
  expect(await dialog.getByRole("button", { name: "Exit full screen", exact: true }).boundingBox()).toEqual(bounds)
  expect(await dialog.locator(".rv-image").getAttribute("style")).toBe(transform)
  await page.keyboard.press("Escape")
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Full screen", exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Close", exact: true }).click()
  await expect(opener).toBeFocused()
  await expect(frame.getByText("Keep this document.", { exact: true })).toBeVisible()
})
