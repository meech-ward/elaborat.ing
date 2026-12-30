import { expect, test } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Save shows only while the open file has unsaved edits.

test.describe.configure({ timeout: 60_000 })

test("an edit shows Save and the tree row's dot, and saving hides them and writes the file", { tag: "@private-draft" }, async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "# A\n" }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.md`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  const save = page.getByRole("button", { name: "Save", exact: true })
  const treeDot = page.getByRole("navigation", { name: "Workspace files" }).locator('[data-slot="dirty-dot"]')
  await expect(save).toHaveCount(0)
  await expect(treeDot).toHaveCount(0)
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("More.")
  await expect(save).toBeVisible()
  await expect(treeDot).toHaveCount(1)
  await save.click()
  await expect(save).toHaveCount(0)
  await expect(treeDot).toHaveCount(0)
  await expect.poll(() => fake.server.content(id, "a.md")).toContain("More.")
})

test("a save whose request gets no answer is sent again within seconds, without anyone's help", { tag: "@ordinary-editor" }, async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "# A\n" }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.md`, APP_URL).href)
  const status = page.getByRole("status")
  await expect(status.filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  await page.route("**/rest/v1/rpc/save_files", (route) => route.abort("connectionreset"), { times: 1 })
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("More.")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(status.filter({ hasText: "waiting to sync" })).toBeVisible()
  await expect.poll(() => fake.server.content(id, "a.md"), { timeout: 15_000 }).toContain("More.")
  await expect(status.filter({ hasText: "Synced" })).toBeVisible()
})

test("a page loaded while the server does not answer says that a save waits here, and sends it once the server answers", { tag: "@ordinary-editor" }, async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "# A\n" }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.md`, APP_URL).href)
  const account = page.getByRole("region", { name: "Account and app" })
  await expect(account.getByRole("status").filter({ hasText: "Synced" })).toBeAttached({ timeout: 15_000 })
  // The browser counts as online the whole time: only the server is away.
  fake.offline = true
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("More.")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(account.getByRole("status").filter({ hasText: "waiting to sync (offline)" })).toBeVisible()
  await page.reload()
  await expect(page.locator(".monaco-editor:visible .view-lines").first()).toContainText("More.", { timeout: 15_000 })
  await expect(account).toContainText(person.email)
  await expect(account.getByRole("status").filter({ hasText: "waiting to sync (offline)" })).toBeVisible()
  expect(fake.server.content(id, "a.md")).toBe("# A\n")
  fake.offline = false
  await expect.poll(() => fake.server.content(id, "a.md"), { timeout: 30_000 }).toContain("More.")
  await expect(account.getByRole("status").filter({ hasText: "Synced" })).toBeAttached()
})

// Full storage, or a browser that refuses it, must not look like a saved edit:
// the message stays until the edits are on the device.
for (const path of ["a.md", "sketch.excalidraw"]) {
  test(`edits to ${path} that cannot be saved on this device say so until a retry saves them`, { tag: "@ordinary-editor" }, async ({ page, appErrors }) => {
    appErrors.expect("could not be saved on this device")
    appErrors.expect("Your edits are still open.")
    appErrors.expect("Save failed")
    appErrors.expect("Not saved")
    const fake = await fakeSupabase(page)
    const id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Notes")
    const first = path === "a.md" ? "# A\n" : '{"type":"excalidraw","version":2,"source":"https://excalidraw.com","elements":[],"appState":{},"files":{}}\n'
    await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: first }])
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
    await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
    if (path === "a.md") await showView(page, "Source")
    else await expect(page.locator(".excalidraw canvas").first()).toBeVisible()
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      Object.assign(window, { allowStorage: () => { IDBObjectStore.prototype.put = put } })
      IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore["put"]>) {
        if (this.name === "files") throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
        return put.apply(this, args)
      }
    })
    if (path === "a.md") {
      await page.locator(".monaco-editor:visible .view-lines").first().click()
      await page.keyboard.press("ControlOrMeta+End")
      await page.keyboard.type("Keep this.")
    } else {
      const box = (await page.locator(".excalidraw canvas").first().boundingBox())!
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      await page.mouse.click(x + 200, y + 100)
      await page.keyboard.press("2")
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 140, y + 90, { steps: 8 })
      await page.mouse.up()
    }
    const failure = page.getByRole("alert").filter({ hasText: /still open/ })
    await expect(failure).toBeVisible()
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible()
    expect(fake.server.content(id, path)).toBe(first)

    // Keep storage full until the click. Otherwise a write queued by the
    // last keystroke can succeed and remove Retry before the pointer lands.
    const retry = failure.getByRole("button", { name: "Retry local save" })
    await retry.evaluate((button) => {
      button.addEventListener("click", () => (window as unknown as { allowStorage(): void }).allowStorage(), { capture: true, once: true })
    })
    await retry.click()
    await expect(failure).toHaveCount(0)
    await page.getByRole("button", { name: "Save", exact: true }).click()
    if (path === "a.md") await expect.poll(() => fake.server.content(id, path)).toBe("# A\nKeep this.")
    else await expect.poll(() => JSON.parse(fake.server.content(id, path)!).elements.length).toBe(1)
  })
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("the header says which file is open, and whether its edits are saved and synced", { tag: ["@mobile-parity", "@ordinary-editor"] }, async ({ page }) => {
    const fake = await fakeSupabase(page)
    const id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Notes")
    await remote.saveFiles(id, crypto.randomUUID(), [
      { op: "put", path: "notes/a.md", content: "# A\n\nFirst words.\n" },
      { op: "put", path: "sketch.excalidraw", content: '{"type":"excalidraw","version":2,"source":"https://excalidraw.com","elements":[],"appState":{},"files":{}}\n' },
    ])
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/notes/a.md`, APP_URL).href)
    const header = page.locator('[data-slot="phone-header"]')
    const status = header.getByRole("status")
    await expect(header.getByText("a.md", { exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(status).toHaveText("Synced")

    fake.offline = true
    await page.frameLocator('iframe[title="Isolated document preview"]').getByText("First words.").click()
    await page.keyboard.type("More ")
    await expect(status).toHaveText("Unsaved")
    await page.getByRole("button", { name: "Save, unsaved changes" }).click()
    await expect(status).toHaveText("Waiting to sync")
    fake.offline = false
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await expect(status).toHaveText("Synced", { timeout: 15_000 })
    expect(fake.server.content(id, "notes/a.md")).toContain("More ")

    // A canvas runs under the controls, so the drawing keeps that space.
    await page.goto(new URL(`projects/${id}/sketch.excalidraw`, APP_URL).href)
    await expect(page.locator(".excalidraw canvas").first()).toBeVisible({ timeout: 15_000 })
    await expect(header.getByRole("button", { name: "File actions" })).toBeVisible()
    await expect(status).toHaveCount(0)
  })
})

// Backticks type as themselves in Markdown and MDX: inline code and a fence
// save exactly as typed, with no stray closing backtick.
for (const path of ["a.md", "a.mdx"]) {
  test(`typing inline code and a fence in ${path} saves exactly what was typed`, { tag: "@private-draft" }, async ({ page }) => {
    const fake = await fakeSupabase(page)
    const id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Notes")
    await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: "# A\n" }])
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
    await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
    await page.locator(".monaco-editor:visible .view-lines").first().click()
    await page.keyboard.press("ControlOrMeta+End")
    // Typed at a person's pace: the editor pairs a character only once the
    // line's highlighting has caught up, which instant typing never waits for.
    // Escape before each Enter so a suggestion never takes the keystroke.
    for (const [index, line] of ["Use `code` here.", "```js", "let x = 1;", "```"].entries()) {
      if (index > 0) {
        await page.keyboard.press("Escape")
        await page.keyboard.press("Enter")
      }
      await page.keyboard.type(line, { delay: 100 })
    }
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => fake.server.content(id, path)).toBe("# A\nUse `code` here.\n```js\nlet x = 1;\n```")
  })
}
