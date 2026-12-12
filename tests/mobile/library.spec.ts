import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { fileStatusScript } from "../../mobile/src/fileList.ts"
import { createProjectBrowser } from "../../mobile/src/projectBrowserSession.ts"
import { libraryInstallScript } from "../../mobile/src/libraryBridge.ts"
import { createLibrarySession } from "../../mobile/src/librarySession.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"

async function nativeLibrary(page: Page) {
  const capability = crypto.randomUUID()
  let pushed = Promise.resolve<unknown>(undefined)
  const session = createLibrarySession(phoneOrigin, capability, script => { pushed = page.evaluate(script) }, () => crypto.randomUUID())
  await page.exposeFunction("receiveLibrary", (raw: string) => session.receive(page.url(), raw))
  await page.addInitScript(() => {
    const host = window as unknown as { receiveLibrary(raw: string): void }
    Object.assign(window, { ReactNativeWebView: { postMessage: host.receiveLibrary } })
  })
  await page.addInitScript(libraryInstallScript(phoneOrigin, capability))
  return { session, pushed: () => pushed }
}

test("native library searches the account list, opens existing projects and creates through the same library", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, "Research notes")
  await fake.server.remote(person.id).createProject(crypto.randomUUID(), "Design meeting")
  await signedIn(page)
  const { session, pushed } = await nativeLibrary(page)
  await page.goto(phoneOrigin)
  const state = () => session.snapshot().page
  await expect.poll(state).toMatchObject({ kind: "account", loaded: true, total: 2 })
  const firstScope = state()!.scope
  const identity = state()!.identity
  session.action(firstScope, { action: "search", query: "NOTES", offset: 0 })
  await pushed()
  await expect.poll(state).toMatchObject({ total: 1, rows: [{ id, title: "Research notes", role: "owner" }] })
  session.action(firstScope, { action: "open", projectId: id })
  await pushed()
  await expect(page).toHaveURL(new RegExp(`/projects/${id}`))
  await expect.poll(() => session.snapshot().active).toBe(false)
  await expect.poll(state).toMatchObject({ identity, query: "NOTES", rows: [{ id }] })
  // A route change can precede the lazy workspace mount and its draft departure guard.
  await expect(page.getByRole("region", { name: "Files and projects" })).toBeVisible()
  await page.goBack()
  await expect.poll(() => session.snapshot().active).toBe(true)
  await expect.poll(state).toMatchObject({ kind: "account", loaded: true, identity, query: "NOTES", total: 1, rows: [{ id }] })
  expect(state()!.scope).not.toBe(firstScope)
  session.action(state()!.scope, { action: "create", title: "Made on the phone" })
  await pushed()
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+/)
  await expect.poll(() => [...fake.server.projects.values()].filter(project => project.title === "Made on the phone").length).toBe(1)
  session.reset()
})

test("signed-out native library opens the same device-local workspace as Start writing", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  const { session, pushed } = await nativeLibrary(page)
  await page.goto(phoneOrigin)
  await expect.poll(() => session.snapshot().page?.kind).toBe("guest")
  session.fullLibrary()
  await expect(page.getByRole("link", { name: "Start writing" })).toBeVisible()
  session.open()
  session.action(session.snapshot().page!.scope, { action: "local" })
  await pushed()
  await expect(page).toHaveURL(/\/projects\/6c0ca1a0-0000-4000-8000-000000000001/)
  await expect.poll(() => session.snapshot()).toMatchObject({ active: false, page: { kind: "guest" } })
  await expect(page.locator("[data-compact=true]").first()).toBeVisible()
  await page.goBack()
  await expect.poll(() => session.snapshot()).toMatchObject({ active: true, page: { kind: "guest" } })
  session.reset()
})

test("a writable empty project creates its first note through the native project browser", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID(), capability = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, "Empty project")
  await signedIn(page)
  const route = "/projects/" + id
  let dispatched = Promise.resolve<unknown>(undefined)
  const browser = createProjectBrowser(phoneOrigin, capability, script => { dispatched = page.evaluate(script) }, () => crypto.randomUUID())
  browser.visit(route)
  await page.exposeFunction("receiveFiles", (raw: string) => browser.receive(page.url(), raw))
  await page.addInitScript({ content: `if(window === top) {
    window.ReactNativeWebView = {postMessage: raw => window.receiveFiles(raw)};
    ${fileStatusScript(phoneOrigin, capability, true)}
  }` })
  await page.goto(phoneOrigin + route)
  await expect.poll(browser.snapshot).toMatchObject({ busy: false, loading: false, scope: { canCreate: true }, page: { rows: [] } })
  browser.create(browser.snapshot().scope!.key, "", "mdx", "First")
  await dispatched
  await expect(page).toHaveURL(phoneOrigin + route + "/First.mdx")
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByRole("textbox", { name: "Rendered document" })).toBeVisible()
  await expect.poll(() => fake.server.content(id, "First.mdx")).toBe("")
  browser.reset()
})
