import { sourceInstallScript } from "../../mobile/src/sourceBridge.ts"
import { createSourceSession, type RecoveryDraft } from "../../mobile/src/sourceSession.ts"
import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, somebodyElse } from "../browser/fake-supabase.ts"
import { file, isLive, shared, theyType } from "../browser/live-notes-support.ts"
import { APP_URL } from "../browser/urls.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"

const note = "notes/field.md"
const copy = "notes/field (my copy).md"
const initial = "# Field log\n\n"
const phoneLine = "The phone recorded a tide pool."
const desktopLine = "The desktop recorded a sandbank."
const preview = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]')

// Use the installed shell's controller and injected scripts. The test supplies
// the WebView transport and a memory journal; SQLite recovery has its own tests.
async function phoneSource(page: Page) {
  const capability = crypto.randomUUID()
  const drafts = new Map<string, RecoveryDraft>()
  const source = createSourceSession(phoneOrigin, capability, script => { void page.evaluate(script) }, () => crypto.randomUUID(), {
    read: key => drafts.get(key) ?? null,
    write: (key, draft) => { drafts.set(key, draft) },
    remove: key => { drafts.delete(key) },
  })
  await page.exposeFunction("receiveSource", (raw: string) => source.receive(page.url(), raw))
  await page.evaluate(() => {
    const host = window as unknown as { receiveSource(raw: string): Promise<boolean> }
    Object.assign(window, { ReactNativeWebView: { postMessage: host.receiveSource } })
  })
  await page.evaluate(sourceInstallScript(phoneOrigin, capability))
  await expect.poll(() => source.snapshot().available).toMatchObject({ path: note, editable: true })
  source.open()
  await expect.poll(() => source.snapshot().editor?.text).toBe(initial)
  return source
}

test("Keep both recovers the offline phone save and the desktop save after reconnect and reopen", { tag: "@ordinary-editor" }, async ({ page, browser, appErrors }) => {
  appErrors.expect("was changed on another device too, so its sync stopped.")
  appErrors.expect("Changed in two places: choose which version to keep")
  const phone = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const project = phone.server.remote(person.id)
  await project.createProject(id, "Field log")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: note, content: initial }])
  const projectPath = `/projects/${id}/`
  await signedIn(page)
  await page.goto(phoneOrigin + projectPath + note)
  await expect(preview(page).getByRole("heading", { name: "Field log" })).toBeVisible()
  await quiet(phone)

  const source = await phoneSource(page)
  const desktop = await browser.newContext({ viewport: { width: 1360, height: 900 }, hasTouch: false, isMobile: false, serviceWorkers: "block" })
  try {
    const web = await desktop.newPage()
    const desktopBackend = await fakeSupabase(web, { server: phone.server })
    await signedIn(web)
    await web.goto(new URL(projectPath + note, APP_URL).href)
    const lines = web.locator(".monaco-editor:visible .view-lines").first()
    await expect(lines).toBeVisible()

    phone.offline = true
    await page.context().setOffline(true)
    const editor = source.snapshot().editor!
    source.edit(editor.scope, editor.generation, initial + phoneLine)
    source.act("save")
    await expect.poll(() => source.snapshot()).toMatchObject({ busy: null, queued: null, error: null, editor: { text: initial + phoneLine, dirty: false } })
    source.act("close")
    await expect.poll(() => source.snapshot().editor).toBeNull()
    expect(phone.server.content(id, note)).toBe(initial)

    await lines.click()
    await web.keyboard.press("ControlOrMeta+End")
    await web.keyboard.insertText(desktopLine)
    await web.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => phone.server.content(id, note)).toBe(initial + desktopLine)

    // Hold open the link while the phone is offline. The desktop really
    // cannot read the new file yet and should acquire it when sync brings it in.
    await quiet(desktopBackend)
    await web.goto(new URL(projectPath + copy, APP_URL).href)
    await expect(web.getByRole("alert").filter({ hasText: `Cannot open ${copy}` })).toBeVisible()

    phone.offline = false
    await page.context().setOffline(false)
    const conflict = page.getByRole("alert").filter({ hasText: "was changed on another device too" })
    await expect(conflict).toBeVisible()
    // Restart the workbench before choosing. The outbox and both revisions
    // have to remain available across this reload.
    await quiet(phone)
    await page.reload()
    await expect(conflict).toBeVisible()
    await conflict.getByRole("button", { name: "Compare" }).tap()
    const comparison = page.getByRole("dialog", { name: `Compare ${note}` })
    await expect(comparison.locator(".editor.modified")).toContainText(phoneLine)
    await expect(comparison.locator(".editor.modified")).toContainText(desktopLine)
    await comparison.getByRole("button", { name: "Keep both" }).tap()
    await expect(conflict).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Open retained copy" })).toBeVisible()
    await expect.poll(() => phone.server.content(id, copy)).toBe(initial + phoneLine)
    expect(phone.server.content(id, note)).toBe(initial + desktopLine)

    await quiet(phone)
    await page.reload()
    await expect(preview(page).getByText(desktopLine, { exact: true })).toBeVisible()
    desktopBackend.signal(id, phone.server.projects.get(id)!.revision)
    const rendered = web.getByRole("button", { name: "Rendered", exact: true })
    await expect(rendered).toBeVisible()
    await rendered.click()
    await expect(preview(web).getByText(phoneLine, { exact: true })).toBeVisible()
  } finally {
    source.dispose()
    await desktop.close()
  }
})

test("a phone waiting on a missing file link opens it when that file arrives", async ({ page, appErrors }) => {
  const path = "new-survey.md"
  appErrors.expect(`Cannot open ${path}: ${path} is not in this project.`)
  const phone = await fakeSupabase(page, { origin: phoneBackend })
  const project = phone.server.remote(person.id)
  const id = crypto.randomUUID()
  const url = `${phoneOrigin}/projects/${id}/`
  await project.createProject(id, "Survey")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: note, content: initial }])
  await signedIn(page)
  await page.goto(url + note)
  await expect(preview(page).getByRole("heading", { name: "Field log" })).toBeVisible()
  await quiet(phone)
  await page.goto(url + path)
  const missing = page.getByRole("alert").filter({ hasText: `Cannot open ${path}` })
  await expect(missing).toBeVisible()
  await quiet(phone)

  // A different file arriving must never take the user away from their link.
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "other.md", content: "# Another survey" }])
  phone.signal(id, phone.server.projects.get(id)!.revision)
  await quiet(phone)
  await expect(missing).toBeVisible()
  await expect(page).toHaveURL(url + path)
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: "# Newly synced survey" }])
  phone.signal(id, phone.server.projects.get(id)!.revision)
  await expect(preview(page).getByRole("heading", { name: "Newly synced survey" })).toBeVisible()
  await expect(missing).toHaveCount(0)
  await expect(page).toHaveURL(url + path)
})

test("in a live note, the phone's own editor types beside others, and an offline Save is kept and goes out", { tag: "@ordinary-editor" }, async ({ page }) => {
  const phone = await fakeSupabase(page, { origin: phoneBackend, live: true })
  const id = crypto.randomUUID()
  const project = phone.server.remote(person.id)
  await project.createProject(id, "Field log")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: note, content: initial }])
  phone.server.share(id, somebodyElse.id, "editor")
  await signedIn(page)
  await page.goto(`${phoneOrigin}/projects/${id}/${note}`)
  await expect(preview(page).getByRole("heading", { name: "Field log" })).toBeVisible()
  const live = { fake: phone, id, as: person.id }
  await isLive(live, note)
  await quiet(phone)
  const source = await phoneSource(page)
  const typed = (text: string) => {
    const editor = source.snapshot().editor!
    source.edit(editor.scope, editor.generation, text)
  }
  try {
    typed(initial + phoneLine)
    // Someone else types while the phone's words are on their way: both stay, and the phone shows both.
    await theyType(live, note, "Field", "Their ")
    const both = initial.replace("Field", "Their Field") + phoneLine
    await expect.poll(() => shared(live, note), { timeout: 15_000 }).toBe(both)
    await expect.poll(() => source.snapshot()).toMatchObject({ busy: null, error: null, editor: { text: both, remoteText: null } })

    phone.offline = true
    await page.context().setOffline(true)
    typed(both + " And a crab.")
    source.act("save")
    await expect.poll(() => source.snapshot()).toMatchObject({ busy: null, queued: null, error: null, editor: { text: both + " And a crab." } })
    source.act("close")
    await expect.poll(() => source.snapshot().editor).toBeNull()
    await theyType(live, note, "Field", "newest ")
    phone.offline = false
    await page.context().setOffline(false)
    const all = both.replace("Field", "newest Field") + " And a crab."
    await expect.poll(() => shared(live, note), { timeout: 30_000 }).toBe(all)
    await expect.poll(() => file(live, note), { timeout: 30_000 }).toBe(all)
    await expect(preview(page).getByText(`${phoneLine} And a crab.`)).toBeVisible()
  } finally {
    source.dispose()
  }
})
