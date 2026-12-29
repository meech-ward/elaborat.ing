import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"
import { commentInstallScript } from "../../mobile/src/commentBridge.ts"
import { createCommentSession } from "../../mobile/src/commentSession.ts"

import { showView } from "../browser/views.ts"
import { phoneOrigin, phoneBackend } from "./httpsWorkbench.ts"

const notePath = "field-notes.md"
const quote = "Walk the ridge."
const source = `# Field notes 🧭\n\n${quote}\n`
const preview = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]')

async function openPhoneNote(page: Page) {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const projectId = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  await project.createProject(projectId, "Ridge survey")
  await project.saveFiles(projectId, crypto.randomUUID(), [{ op: "put", path: notePath, content: source }])
  await signedIn(page)
  const path = `/projects/${projectId}/${notePath}`
  await page.goto(phoneOrigin + path)
  await expect(preview(page).getByText(quote, { exact: true })).toBeVisible()
  return { fake, projectId, path }
}

async function selectPassage(page: Page) {
  await preview(page).getByText(quote, { exact: true }).click({ clickCount: 3 })
  await page.getByRole("button", { name: "Comment", exact: true }).click()
}

// Only the WebView transport is simulated. The sheet session, injected
// scripts and browser-side receiver are the ones used by the app.
async function installBridge(page: Page) {
  const capability = crypto.randomUUID()
  let injection: Promise<unknown> = Promise.resolve()
  const session = createCommentSession(phoneOrigin, capability, script => { injection = page.evaluate(script) }, () => crypto.randomUUID())
  await page.exposeFunction("captureCommentMessage", (raw: string) => session.receive(page.url(), raw))
  await page.evaluate(() => {
    const host = window as unknown as { captureCommentMessage(raw: string): Promise<void> }
    Object.assign(window, { ReactNativeWebView: { postMessage: host.captureCommentMessage } })
  })
  await page.evaluate(commentInstallScript(phoneOrigin, capability))
  return {
    state: () => session.snapshot().sheet,
    async send(body: string) {
      session.send(session.snapshot().sheet!.scope, body)
      await injection
      await expect.poll(() => session.snapshot().sending).toBe(false)
      expect(session.snapshot().error).toBeNull()
    },
    async reveal() {
      session.leave(session.snapshot().sheet!.scope, "reveal")
      await injection
    },
  }
}

test("a phone selection keeps its anchor across a native comment, a desktop reply and a phone reveal", async ({ page, browser }) => {
  const { fake, projectId, path } = await openPhoneNote(page)
  const bridge = await installBridge(page)
  await selectPassage(page)
  await expect.poll(bridge.state).toMatchObject({ mode: "compose", quote, canWrite: true })
  const firstComment = "Does this section include the north slope?"
  await bridge.send(firstComment)
  await expect.poll(bridge.state).toMatchObject({ mode: "thread", messages: [{ body: firstComment }] })
  expect(fake.comments.threads.map(thread => thread.anchor)).toMatchObject([{
    kind: "text", position: { start: source.indexOf(quote), end: source.indexOf(quote) + quote.length }, quote: { exact: quote },
  }])

  const desktop = await browser.newContext({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block" })
  try {
    const web = await desktop.newPage()
    const desktopBackend = await fakeSupabase(web, { server: fake.server })
    desktopBackend.comments = fake.comments
    await signedIn(web)
    await web.goto(new URL(path, APP_URL).href)
    await web.getByRole("button", { name: "Rendered", exact: true }).click()
    const marked = preview(web).locator(".comment-highlight")
    await expect(marked).toHaveText(quote)
    await marked.click()
    const thread = web.getByRole("article").filter({ hasText: firstComment })
    await expect(thread).toBeVisible()
    await thread.getByRole("button", { name: "Reply", exact: true }).click()
    const field = thread.getByRole("textbox", { name: "Reply" })
    const response = "Yes, include the north slope."
    await field.fill(response)
    await field.press("ControlOrMeta+Enter")
    await expect(thread.getByRole("paragraph").filter({ hasText: response })).toHaveText(response)

    fake.signal(projectId, fake.server.projects.get(projectId)!.revision)
    await expect.poll(bridge.state).toMatchObject({ mode: "thread", messages: [{ body: firstComment }, { body: response }], canReveal: true })
    await bridge.send("Added to the map.")
    desktopBackend.signal(projectId, fake.server.projects.get(projectId)!.revision)
    await expect(thread.getByText("Added to the map.", { exact: true })).toBeVisible()
    await bridge.reveal()
    await expect(preview(page).locator(".comment-highlight-flash")).toHaveText(quote)
    await expect.poll(bridge.state).toBeNull()
  } finally { await desktop.close() }
})

test("a phone shell without native comments can still post on the selected passage", async ({ page }) => {
  const { fake } = await openPhoneNote(page)
  await selectPassage(page)
  const sheet = page.getByRole("dialog", { name: "Comments", exact: true })
  const field = sheet.getByRole("textbox", { name: "New comment" })
  await field.fill("Mark this on the map.")
  await field.press("ControlOrMeta+Enter")
  await expect(sheet.getByText("Mark this on the map.", { exact: true })).toBeVisible()
  expect(fake.comments.threads.map(thread => thread.anchor)).toMatchObject([{ kind: "text", quote: { exact: quote } }])
})


test("source selection posts through the native comment bridge and retains an inline thread mark", async ({ page }) => {
  const { fake } = await openPhoneNote(page)
  const bridge = await installBridge(page)
  await showView(page, "Source")
  const input = page.getByRole("textbox", { name: "Source text" })
  await expect(input).toHaveAttribute("contenteditable", "false")
  await input.click()
  const modifier = test.info().project.name.startsWith("iphone-") ? "Meta" : "ControlOrMeta"
  await input.press(`${modifier}+Home`)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Home")
  await page.keyboard.press("Shift+End")
  await page.getByRole("button", { name: "Comment", exact: true }).click()
  await expect.poll(bridge.state).toMatchObject({ mode: "compose", quote, canWrite: true })
  await bridge.send("Source comments stay attached.")
  await bridge.reveal()
  const mark = input.getByRole("button", { name: `Open comment on ${quote}` })
  await expect(mark).toBeVisible()
  await expect(input).toHaveAttribute("contenteditable", "false")
  await mark.click()
  await expect.poll(bridge.state).toMatchObject({ mode: "thread", quote })
  expect(fake.requests.filter(request => request.url().endsWith("/rpc/add_comment"))).toHaveLength(1)
})
