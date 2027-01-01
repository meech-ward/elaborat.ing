import { expect, test } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"
import { reducedTransparencyScript } from "../../mobile/src/lifecycle.ts"

test("Files controls fit a small phone and dismiss back to a directly linked document", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Trip notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "trip.md", content: "# Trip notes\n" }])
  await signedIn(page)
  await page.setViewportSize({ width: 320, height: 568 })
  const url = new URL(`projects/${id}/trip.md`, APP_URL).href
  await page.goto(url)
  const back = page.getByRole("button", { name: "Back to files and projects", exact: true })
  await back.tap()
  const bar = page.getByRole("navigation", { name: "Workspace navigation" })
  const close = bar.getByRole("button", { name: "Back to document" })
  for (const control of [bar.getByRole("link", { name: "Home" }), bar.getByRole("link", { name: "Search everything" }), close]) {
    await expect(control).toBeInViewport({ ratio: 1 })
    const box = (await control.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48)
  }
  await close.tap()
  await expect(bar).toBeHidden()
  await expect(back).toBeVisible()
  await expect(page).toHaveURL(url)
})

test("reduced-motion dialogs retain focus and fit long mixed-direction file names", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" })
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  const path = "ملاحظات-" + "a-long-research-document-name-".repeat(5) + ".md"
  await remote.createProject(id, "ملاحظات Research notebook")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: "# ملاحظات\n\nA retained passage.\n" }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${encodeURIComponent(path)}`, APP_URL).href)
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("A retained passage.")).toBeVisible()
  // Exercise direction and enlarged UI text independently of device names.
  await page.evaluate(() => { document.documentElement.dir = "rtl"; document.documentElement.style.fontSize = "24px" })
  await page.getByRole("button", { name: "Back to files and projects", exact: true }).tap()
  const files = page.getByRole("region", { name: "Files and projects" })
  const trigger = files.getByRole("button", { name: `Actions for ${path}`, exact: true })
  for (const size of [{ width: 390, height: 844 }, { width: 956, height: 440 }]) {
    await page.setViewportSize(size)
    await trigger.tap()
    await page.getByRole("menuitem", { name: "Rename", exact: true }).tap()
    const dialog = page.getByRole("dialog", { name: "Rename in the workspace root" })
    const field = dialog.getByRole("textbox", { name: "New file name" })
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(path)
    await expect(dialog).toHaveCSS("animation-name", "none")
    await expect(dialog).toHaveCSS("transition-property", "none")
    const box = (await dialog.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(size.width)
    expect(box.y + box.height).toBeLessThanOrEqual(size.height)
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    expect(fake.server.content(id, path)).toBe("# ملاحظات\n\nA retained passage.\n")
  }
})

test("native Reduce Transparency updates the document edge without bringing chrome back in fullscreen", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  await remote.createProject(id, "Accessible document")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md", content: "# A readable edge\n\nRetain this passage.\n" }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Retain this passage.")).toBeVisible()
  await page.evaluate("window.ReactNativeWebView = { postMessage() {} }")
  const edge = () => page.locator('.wb-session-host:not([hidden]) .wb-session').evaluate(node => {
    const style = getComputedStyle(node, "::after")
    return { mask: style.maskImage, background: style.backgroundColor, display: style.display }
  })
  const original = await edge()
  expect(original.mask).toContain("gradient")
  await page.evaluate(reducedTransparencyScript(new URL(APP_URL).origin, true))
  await expect.poll(async () => (await edge()).mask).toBe("none")
  expect((await edge()).background).not.toBe(original.background)
  await page.getByRole("button", { name: "File actions", exact: true }).tap()
  await page.getByRole("menuitem", { name: "Full screen", exact: true }).tap()
  await expect.poll(async () => (await edge()).display).toBe("none")
  await page.getByRole("button", { name: "Exit full screen", exact: true }).tap()
  expect((await edge()).mask).toBe("none")
  await page.evaluate(reducedTransparencyScript(new URL(APP_URL).origin, false))
  await expect.poll(edge).toEqual(original)
})
