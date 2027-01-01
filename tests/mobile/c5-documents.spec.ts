import { expect, test } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"
import { showView } from "../browser/views.ts"

test("document fullscreen has one control, preserves position, and scrolling only hides the top", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  await remote.createProject(id, "Document focus")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md",
    content: "# Field notes\n\n" + Array.from({ length: 70 }, (_, i) => `Passage ${i + 1}. The coastline changes with the tide.\n\n`).join("") }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  const passage = frame.getByText("Passage 35. The coastline changes with the tide.", { exact: true })
  await expect(passage).toBeAttached()
  await passage.evaluate(node => node.scrollIntoView({ block: "center" }))
  await expect(page.locator('.wb-app')).toHaveAttribute("data-top-hidden", "true")
  await expect(page.getByRole("group", { name: "Editor mode", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Full screen", exact: true })).toBeVisible()
  const before = (await passage.boundingBox())!.y
  const entry = await page.getByRole("button", { name: "Full screen", exact: true }).boundingBox()
  await page.getByRole("button", { name: "Full screen", exact: true }).click()
  const exit = page.getByRole("button", { name: "Exit full screen", exact: true })
  await expect(exit).toBeVisible()
  expect(await exit.boundingBox()).toEqual(entry)
  await expect(page.locator('.wb-app button:visible')).toHaveCount(1)
  await expect(frame.getByRole("button", { name: "+ Insert block", exact: true })).toBeHidden()
  expect(Math.abs((await passage.boundingBox())!.y - before)).toBeLessThan(3)
  const originalExit = await exit.elementHandle()
  for (const [width, height] of [[320, 693], [440, 956], [830, 393], [393, 830], [768, 1024], [940, 730], [520, 730], [466, 678], [890, 626], [626, 890]]) {
    await page.setViewportSize({ width, height })
    await expect(exit).toBeVisible()
    await expect(page.locator('.wb-app button:visible')).toHaveCount(1)
    expect(await originalExit.evaluate(button => button.isConnected)).toBe(true)
    const bounds = (await exit.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.y).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height)
  }
  await page.setViewportSize({ width: 393, height: 830 })
  await exit.click()
  await expect(page.getByRole("button", { name: "File actions", exact: true })).toBeVisible()
  await expect(frame.getByRole("button", { name: "+ Insert block", exact: true })).toBeVisible()
})

test("source formatting edits the selected passage and shares undo with Rendered", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  const source = "# Notebook\n\nKeep the first paragraph.\n\nFormat this passage.\n"
  await remote.createProject(id, "Source formatting")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md", content: source }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await showView(page, "Source")
  const editor = page.getByRole("textbox", { name: "Source text" })
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  // Native selection, using the editor's exposed text instead of a fake toolbar state.
  await editor.evaluate(node => {
    const line = Array.from(node.querySelectorAll(".cm-line")).find(line => line.textContent === "Format this passage.")!
    const range = document.createRange()
    range.selectNodeContents(line)
    const selection = window.getSelection()!
    selection.removeAllRanges(); selection.addRange(range)
    document.dispatchEvent(new Event("selectionchange"))
  })
  await page.getByRole("button", { name: "Bold", exact: true }).tap()
  await expect(editor).toContainText("**Format this passage.**")
  await page.getByRole("button", { name: "Bold", exact: true }).tap()
  await expect(editor).not.toContainText("**")
  await page.getByRole("button", { name: "Bold", exact: true }).tap()
  await expect(editor).toContainText("**Format this passage.**")
  await page.getByRole("button", { name: "Save, unsaved changes", exact: true }).tap()
  await expect(editor).toBeFocused()
  await expect.poll(() => fake.server.content(id, "note.md")).toBe(source.replace("Format this passage.", "**Format this passage.**"))
  await page.getByRole("button", { name: "Hide keyboard", exact: true }).click()
  await expect(editor).not.toBeFocused()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await showView(page, "Rendered")
  const rendered = page.frameLocator('iframe[title="Isolated document preview"]').getByRole("textbox", { name: "Rendered document" })
  await expect(rendered.locator("strong")).toHaveText("Format this passage.")
  await rendered.click()
  await rendered.press("ControlOrMeta+z")
  await expect(rendered.locator("strong")).toHaveCount(0)
  await expect(rendered).toContainText("Keep the first paragraph.")
})


test("Source shortcuts format in place, share history and save the Markdown bytes", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  // Chromium's Pixel profile retains the host Mac's navigator.platform.
  // CodeMirror uses that value to decide whether Mod means Ctrl or Command.
  if (test.info().project.name.startsWith("android-")) {
    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "Linux armv8l" }))
  }
  await remote.createProject(id, "Keyboard editing")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.mdx", content: "Apricot" }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.mdx`, APP_URL).href)
  await showView(page, "Source")
  const editor = page.getByRole("textbox", { name: "Source text" })
  await editor.click()
  const mod = test.info().project.name.startsWith("iphone-") ? "Meta" : "Control"
  const press = async (key: string, expected: string) => {
    await page.keyboard.press(mod + "+" + key)
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText(expected)
  }
  await page.keyboard.press(mod + "+a")
  await press("b", "**Apricot**")
  await press("b", "Apricot")
  await press("i", "*Apricot*")
  await press("z", "Apricot")
  await press("Shift+KeyZ", "*Apricot*")
  await press("i", "Apricot")
  // A selection-menu action can arrive without any keydown event.
  for (const [inputType, expected] of [["formatBold", "**Apricot**"], ["formatBold", "Apricot"],
    ["formatItalic", "*Apricot*"], ["formatItalic", "Apricot"]]) {
    const handled = await editor.evaluate((node, inputType) => !node.dispatchEvent(
      new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }),
    ), inputType)
    expect(handled).toBe(true)
    await expect(editor).toHaveText(expected)
  }
  await press("`", "`Apricot`")
  await press("s", "`Apricot`")
  await expect.poll(() => fake.server.content(id, "note.mdx")).toBe("`Apricot`")
})

test("failed local persistence keeps source edits visible and retry saves those exact edits", async ({ page, appErrors }) => {
  appErrors.expect("could not be saved on this device")
  appErrors.expect("Save failed")
  appErrors.expect("Not saved")
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  await remote.createProject(id, "Save recovery")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md", content: "# Recovery\n\nOriginal text." }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await showView(page, "Source")
  const editor = page.getByRole("textbox", { name: "Source text" })
  await expect(editor).toBeVisible()
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put
    Object.assign(window, { restoreStorage: () => { IDBObjectStore.prototype.put = original } })
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore["put"]>) {
      if (this.name === "files") throw new DOMException("Storage full", "QuotaExceededError")
      return original.apply(this, args)
    }
  })
  await editor.click()
  await editor.press(test.info().project.name.startsWith("iphone-") ? "Meta+a" : "ControlOrMeta+a")
  await page.keyboard.insertText("# Recovery\n\nKeep these latest edits.")
  const error = page.getByRole("alert").filter({ hasText: "could not be saved on this device" })
  await expect(error).toBeVisible()
  await expect(editor).toContainText("Keep these latest edits.")
  expect(fake.server.content(id, "note.md")).toBe("# Recovery\n\nOriginal text.")
  await page.evaluate(() => (window as unknown as { restoreStorage(): void }).restoreStorage())
  await error.getByRole("button", { name: "Retry local save" }).click()
  await expect(error).toHaveCount(0)
  await page.getByRole("button", { name: "Save, unsaved changes", exact: true }).click()
  await expect.poll(() => fake.server.content(id, "note.md")).toBe("# Recovery\n\nKeep these latest edits.")
  await page.reload()
  await showView(page, "Source")
  await expect(editor).toContainText("Keep these latest edits.")
})

test("editable links require an explicit action, keep exact markdown edits and return to the original draft", async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  const source = "# Links\n\nKeep [my **linked** passage](other.md) in this draft.\n"
  await remote.createProject(id, "Link actions")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "note.md", content: source },
    { op: "put", path: "other.md", content: "# Destination\n\nAnother file." },
    { op: "put", path: "changed.md", content: "# Changed destination" },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  const frame = page.frameLocator('iframe[title="Isolated document preview"]:visible')
  const link = frame.getByRole("link", { name: "my", exact: true })
  await link.click()
  await expect(page).toHaveURL(/note\.md$/)
  await expect(frame.getByRole("group", { name: "Link actions" })).toBeVisible()
  await frame.getByRole("button", { name: "Edit link", exact: true }).click()
  const dialog = frame.getByRole("dialog", { name: "Edit link", exact: true })
  await dialog.getByLabel("Link destination").fill("changed.md")
  await dialog.getByRole("button", { name: "Apply link" }).click()
  await expect(link).toHaveAttribute("href", "changed.md")
  await showView(page, "Source")
  await expect(page.getByRole("textbox", { name: "Source text" })).toContainText("[my **linked** passage](changed.md)")
  await showView(page, "Rendered")
  await link.click()
  await frame.getByRole("button", { name: "Open link", exact: true }).click()
  await expect(page).toHaveURL(/changed\.md$/)
  await expect(frame.getByRole("heading", { name: "Changed destination", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Back to files and projects", exact: true }).click()
  await expect(page).toHaveURL(/note\.md$/)
  await expect(link).toHaveAttribute("href", "changed.md")
  expect(fake.server.content(id, "note.md")).toBe(source)
  await page.getByRole("button", { name: "Save, unsaved changes", exact: true }).click()
  await expect.poll(() => fake.server.content(id, "note.md")).toBe(source.replace("other.md", "changed.md"))
})

test("source typing stays above floating tools in a short window", async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID(), remote = fake.server.remote(person.id)
  await remote.createProject(id, "Keyboard clearance")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md", content: "# Start\n" }])
  await signedIn(page)
  await page.setViewportSize({ width: 375, height: 451 })
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await showView(page, "Source")
  const editor = page.getByRole("textbox", { name: "Source text" })
  await editor.click()
  await editor.press(test.info().project.name.startsWith("iphone-") ? "Meta+a" : "ControlOrMeta+a")
  await page.keyboard.insertText(Array.from({ length: 35 }, (_, n) => `Line ${n + 1}`).join("\n"))
  const toolbar = page.getByRole("toolbar", { name: "Source tools" })
  const caret = page.locator(".touch-source .cm-cursor").first()
  await expect(toolbar).toBeVisible()
  await expect.poll(async () => {
    const line = await caret.boundingBox(), tools = await toolbar.boundingBox()
    return !!line && !!tools && line.y >= 0 && line.y + line.height <= tools.y
  }).toBe(true)
  await page.setViewportSize({ width: 667, height: 375 })
  await page.keyboard.type(" final")
  await expect.poll(async () => {
    const line = await caret.boundingBox(), tools = await toolbar.boundingBox()
    return !!line && !!tools && line.y >= 0 && line.y + line.height <= tools.y
  }).toBe(true)
  await expect(editor).toContainText("Line 35 final")
  await page.getByRole("button", { name: "Hide keyboard", exact: true }).click()
  const scroller = page.locator(".touch-source .cm-scroller")
  await scroller.evaluate(node => { node.scrollTop -= 120 })
  await expect(page.locator(".wb-app")).toHaveAttribute("data-top-hidden", "false")
  // Mobile WebKit has no wheel driver. Exercise its touch-scroll event path.
  await editor.evaluate(node => {
    node.dispatchEvent(new Event("touchmove", { bubbles: true }))
    node.closest(".cm-scroller")!.scrollTop += 80
  })
  await expect(page.locator(".wb-app")).toHaveAttribute("data-top-hidden", "true")
})
