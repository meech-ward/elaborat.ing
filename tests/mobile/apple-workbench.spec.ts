import { readFileSync } from "node:fs"
import { expect, test, type Page } from "../browser/fixtures.ts"
import { emailTokenHash, fakeSupabase, person, quiet, session, signedIn } from "../browser/fake-supabase.ts"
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

test("a declined Swift provider sign-in clears the response and lets you retry", async ({ page, appErrors }) => {
  await fakeSupabase(page, { origin: phoneBackend, providers: { github: true } })
  await install(page)
  const signIn = phoneOrigin + "/sign-in?next=%2Fsearch"
  const message = "Sign-in didn’t finish. Try again or choose another method."
  appErrors.expect(message)
  await page.goto(signIn)
  const retry = page.getByRole("button", { name: /Continue with GitHub/ })
  await expect(retry).toBeVisible()
  await send(page, "navigate", { action: "open", url: signIn + "#error=access_denied&error_description=example_detail" })
  await expect(page.getByRole("alert")).toHaveText(message, { timeout: 8000 })
  await expect(page).toHaveURL(signIn)
  await expect(retry).toBeEnabled()
  await expect(page.getByText("example_detail")).toHaveCount(0)
})

for (const method of ["provider", "email"] as const) {
  for (const start of ["cold", "already on sign-in"] as const) {
    test(`the Swift ${method} callback reopens the intended file when ${start}`, async ({ page }) => {
      const fake = await fakeSupabase(page, { origin: phoneBackend, providers: { github: true } })
      const id = crypto.randomUUID()
      const project = fake.server.remote(person.id)
      await project.createProject(id, "Notebook")
      const path = "Notes/Field work.md"
      await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: "# Lakeside" }])
      await install(page)
      const file = new URL("/projects/" + id + "/" + path, phoneOrigin)
      const signIn = new URL("/sign-in", phoneOrigin)
      signIn.searchParams.set("next", file.pathname)
      const response = session()
      const fragment = method === "email" ? new URLSearchParams({ token_hash: emailTokenHash, type: "email" }) : new URLSearchParams({
        access_token: response.access_token,
        refresh_token: response.refresh_token,
        expires_in: String(response.expires_in),
        token_type: response.token_type,
      })
      const url = signIn.href + "#" + fragment
      if (start === "cold") {
        await page.goto(url)
      } else {
        await page.goto(signIn.href)
        await expect(page.getByRole("button", { name: /Continue with GitHub/ })).toBeVisible()
        await send(page, "navigate", { action: "open", url })
      }
      await expect(page).toHaveURL(file.href)
      await expect.poll(() => report(page, "chrome-state")).toMatchObject({ path, title: "Field work.md" })
      await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByRole("heading", { name: "Lakeside" })).toBeVisible()
      expect(fake.requests.filter(request => request.url().endsWith("/auth/v1/verify"))).toHaveLength(method === "email" ? 1 : 0)
      expect(fake.requests.some(request => request.url().includes(response.access_token) || request.url().includes(emailTokenHash))).toBe(false)
    })
  }
}

test("the Swift header and folder disclose revoked access after a background change", async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(crypto.randomUUID())
  await owner.createProject(id, "Field notes")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Survey.md", content: "# North shore" }])
  fake.server.share(id, person.id, "editor")
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id + "/Survey.md")
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ status: "Synced", title: "Survey.md" })
  const safe = { top: 62, bottom: 34, left: 0, right: 0 }
  await send(page, "geometry", { ...safe, top: 108, restingTop: 108, safe, textScale: 1 })
  await quiet(fake)
  await send(page, "lifecycle", { active: false })
  await owner.shareProject(id, person.id, null)
  appErrors.expect("You can no longer change this project. Your work stays on this device.")
  appErrors.expect("Not synced")
  await send(page, "lifecycle", { active: true })
  await expect.poll(() => fake.left).toContain("realtime:project:" + id)
  await expect.poll(header).toMatchObject({ status: "On device only" })
  await expect.poll(() => report(page, "project-status")).toMatchObject({ projectId: id, error: expect.stringContaining("Your work stays on this device") })
  expect((await header() as { actions: { id: string }[] }).actions.some(item => item.id === "comments")).toBe(false)
  const warning = page.locator(".wb-notice").filter({ hasText: "Your work stays on this device" })
  await expect(warning).toBeVisible()
  await expect.poll(async () => (await warning.boundingBox())!.y).toBeGreaterThanOrEqual(108)
  const preview = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(preview.getByRole("heading", { name: "North shore" })).toBeVisible()

  // A re-invited viewer should get current content without formatting controls.
  await send(page, "lifecycle", { active: false })
  fake.server.share(id, person.id, "viewer")
  await send(page, "lifecycle", { active: true })
  await expect.poll(header).toMatchObject({ status: "View only", canInsert: false })
  await expect(warning).toHaveCount(0)
  const { scope } = await header() as { scope: string }
  await send(page, "editor", { scope, id: "view:source" })
  const text = page.locator(".cm-content:visible").first()
  await expect(text).toHaveAttribute("contenteditable", "false")
  await text.tap()
  await expect(page.getByRole("toolbar", { name: "Source tools" })).toBeHidden()
  await send(page, "editor", { scope: (await header() as { scope: string }).scope, id: "view:rendered" })

  // Restoring an editor's access should re-enable editing in the same session.
  await send(page, "lifecycle", { active: false })
  fake.server.share(id, person.id, "editor")
  await send(page, "lifecycle", { active: true })
  await expect.poll(header).toMatchObject({ status: "Synced", actions: expect.arrayContaining([expect.objectContaining({ id: "comments" })]) })
  await expect.poll(() => report(page, "project-status")).toMatchObject({ projectId: id, error: null })
  await expect(warning).toHaveCount(0)
  await expect(preview.getByRole("heading", { name: "North shore" })).toBeVisible()
})

test("an unavailable suggestion check leaves the note clear and retries only the read from the file menu", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  await project.createProject(id, "Writing room")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Workshop.md", content: "Keep my draft" }])
  await signedIn(page)
  await install(page)
  let disconnected = true
  await page.route("**/rest/v1/rpc/get_note_review", route => disconnected && route.request().method() === "POST"
    ? route.abort("internetdisconnected") : route.fallback())
  await page.goto(phoneOrigin + "/projects/" + id + "/Workshop.md")
  const header = async () => await report(page, "chrome-state") as { scope: string; actions: {id: string; label: string; disabled?: boolean}[] }
  const retry = "Retry loading suggestions"
  await expect.poll(header).toMatchObject({ actions: expect.arrayContaining([expect.objectContaining({ label: retry, disabled: false })]) })
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Keep my draft")).toBeVisible()
  await expect(page.locator(".wb-session > [data-slot=alert]")).toHaveCount(0)
  await quiet(fake)
  const { scope, actions } = await header()
  disconnected = false
  await send(page, "editor", { scope, id: actions.find(item => item.label === retry)!.id })
  await expect.poll(header).toMatchObject({ actions: expect.arrayContaining([expect.objectContaining({ label: "Suggest changes", disabled: false })]) })
  expect(fake.requests.some(request => request.url().endsWith("/rpc/get_note_review"))).toBe(true)
  expect(fake.requests.some(request => request.url().endsWith("/rpc/save_note_review"))).toBe(false)
  await expect(page.getByText(/Suggestions saved to the project/)).toHaveCount(0)
  expect(fake.server.content(id, "Workshop.md")).toBe("Keep my draft")
})

test("the Swift conflict banner, comparison and retained copy clear the navigation bar", async ({ page, appErrors }) => {
  appErrors.expect("was changed on another device too, so its sync stopped.")
  appErrors.expect("Changed in two places: choose which version to keep")
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(person.id)
  const path = "Workshop.md"
  await owner.createProject(id, "Writing room")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: "Initial draft" }])
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id + "/" + path)
  const header = () => report(page, "chrome-state")
  const command = async (id: string) => send(page, "editor", { scope: (await header() as { scope: string }).scope, id })
  await expect.poll(header).toMatchObject({ status: "Synced" })
  const safe = { top: 62, bottom: 34, left: 0, right: 0 }
  const top = 114
  await send(page, "geometry", { ...safe, top, restingTop: top, safe, textScale: 1 })
  await quiet(fake)
  await command("view:source")
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toContainText("Initial draft")
  fake.offline = true
  await page.context().setOffline(true)
  await source.click()
  await page.keyboard.press("End")
  await page.keyboard.insertText(" from phone")
  await expect.poll(header).toMatchObject({ saveEnabled: true })
  await command("save")
  await expect.poll(header).toMatchObject({ dirty: false })
  const version = fake.server.projects.get(id)!.files.get(path)!.version
  const saved = await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, base_version: version, content: "Remote edit" }])
  expect(saved.status).toBe("saved")
  fake.offline = false
  await page.context().setOffline(false)
  const conflict = page.getByRole("alert").filter({ hasText: "was changed on another device too" })
  await expect(conflict).toBeVisible()
  await expect.poll(async () => (await conflict.boundingBox())!.y).toBeGreaterThanOrEqual(top)
  const compare = conflict.getByRole("button", { name: "Compare" })
  expect((await compare.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await compare.tap()
  const dialog = page.getByRole("dialog", { name: "Compare Workshop.md" })
  await expect(dialog.locator(".editor.modified")).toContainText("Remote edit")
  await expect.poll(async () => (await dialog.boundingBox())!.y).toBeGreaterThanOrEqual(top)
  const bounds = await dialog.boundingBox()
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height - safe.bottom + 1)
  await page.setViewportSize({ width: 912, height: 420 })
  const landscape = { top: 0, bottom: 20, left: 62, right: 62 }
  await send(page, "geometry", { ...landscape, top: 48, restingTop: 48, safe: landscape, textScale: 1 })
  await expect.poll(async () => (await dialog.boundingBox())!.x).toBeGreaterThanOrEqual(landscape.left)
  await expect.poll(async () => (await dialog.boundingBox())!.y).toBeGreaterThanOrEqual(48)
  const both = dialog.getByRole("button", { name: "Keep both" })
  await both.scrollIntoViewIfNeeded()
  await expect(both).toBeInViewport({ ratio: 0.95 })
  await both.tap()
  const open = page.getByRole("button", { name: "Open retained copy" })
  await expect(open).toBeVisible()
  await open.tap()
  await expect.poll(header).toMatchObject({ title: "Workshop (my copy).md" })
  await expect(open).toBeHidden()
  await expect.poll(() => fake.server.content(id, "Workshop (my copy).md")).toBe("Initial draft from phone")
  expect(fake.server.content(id, path)).toBe("Remote edit")
})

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
