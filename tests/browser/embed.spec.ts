import { expect, test, type FrameLocator, type Page } from "./fixtures.ts"
import { fakeSupabase, liveEverywhere, otpCode, person, quiet, session, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL, HARNESS_URL } from "./urls.ts"

// The app in a chat's panel: APP_URL/embed framed by a page on another
// origin (the harness's), as a chat's view frames it, against the stand-in
// Supabase. The page records the messages the app sends it. The view puts a
// pass from the MCP server in the address (#pass=), which the app redeems
// before it shows any project; `fake.mintPanelPass()` stands in for the server.

test.describe.configure({ timeout: 60_000 })

const APP = new URL(APP_URL).origin

type Message = { origin: string; data: { type?: string; url?: string } }

/** The project data the app reads: every database request except redeeming a pass. */
const projectReads = (fake: FakeSupabase) =>
  fake.requests.map((request) => new URL(request.url()).pathname).filter((path) => path.startsWith("/rest/v1/") && path !== "/rest/v1/rpc/redeem_panel_pass")

/**
 * Open the panel's parent page, which frames `path` of the app. It is the
 * harness's own page with new content, so it stays on the harness's (local)
 * address: Chromium refuses a frame on a local address in a page it did not
 * get from one.
 */
async function openPanel(page: Page, path: string) {
  await page.goto(HARNESS_URL)
  await page.setContent(`<!doctype html><html lang="en"><head><title>Panel</title><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style></head>
<body><iframe id="app" title="elaborat.ing" src="${new URL(path, APP_URL).href}"></iframe>
<script>
  window.messages = [];
  addEventListener("message", (event) => {
    if (event.source === document.getElementById("app").contentWindow) window.messages.push({ origin: event.origin, data: event.data });
  });
</script></body></html>`)
  return page.frameLocator("#app")
}

const messages = (page: Page) => page.evaluate(() => (window as unknown as { messages: Message[] }).messages)

/** Signed in inside the app's frame only (its storage), as the panel keeps its own sign-in. */
async function signedInPanel(page: Page) {
  await page.addInitScript(
    ({ stored, origin }) => {
      if (location.origin === origin) localStorage.setItem("sb-127-auth-token", stored)
    },
    { stored: JSON.stringify(session()), origin: APP },
  )
}

test("signed out, the panel signs in with an emailed code or a password, and offers no passkey or provider", async ({ page }) => {
  const fake = await fakeSupabase(page, { passkeys: true, providers: { github: true, google: true } })
  const app = await openPanel(page, `embed#pass=${fake.mintPanelPass()}`)

  await expect(app.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect(app.getByText("This panel keeps its own sign-in.")).toBeVisible()
  await expect(app.getByRole("button", { name: "Email me a code" })).toBeVisible()
  await expect.poll(() => messages(page)).toContainEqual({ origin: APP, data: { type: "elaborating-embed:ready" } })
  await expect(app.getByRole("button", { name: /passkey/i })).toHaveCount(0)
  await expect(app.getByRole("button", { name: /GitHub|Google/ })).toHaveCount(0)
  await expect(app.getByRole("link", { name: "Sign up" })).toHaveAttribute("href", `${APP}/sign-up`)
  await expect(app.getByRole("link", { name: "Sign up" })).toHaveAttribute("target", "_blank")

  await app.getByRole("button", { name: "Use a password instead" }).click()
  await expect(app.getByLabel("Password", { exact: true })).toBeVisible()
  await expect(app.getByRole("link", { name: "Forgot your password?" })).toHaveAttribute("href", `${APP}/forgot-password`)
  await app.getByRole("button", { name: "Email me a code instead" }).click()

  // The code from the email signs in here.
  await app.getByLabel("Email", { exact: true }).fill(person.email)
  await app.getByRole("button", { name: "Email me a code" }).click()
  await expect(app.getByText(`Check ${person.email} for a code and enter it here.`, { exact: false })).toBeVisible()
  await app.getByLabel("Code from the email").fill(otpCode)
  await app.getByRole("button", { name: "Sign in with the code" }).click()
  // Signed in, the page redeems its pass and shows the projects.
  await expect(app.getByRole("heading", { name: "Your projects" })).toBeVisible()
})

test("signed in, the panel lists the projects, opens one, and works with its view", { tag: "@private-draft" }, async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Launch plan")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "notes/plan.md", content: "# Plan\n\nHello from the panel.\n\n[The docs](https://example.com/docs)\n" }])
  await signedInPanel(page)
  // Records whether the site's home page (its footer's links) ever shows in the panel.
  await page.addInitScript((origin) => {
    if (location.origin !== origin) return
    new MutationObserver(() => {
      if (document.querySelector('a[href$="/privacy"]')) (window as unknown as { sawSiteHome?: boolean }).sawSiteHome = true
    }).observe(document, { childList: true, subtree: true })
  }, APP)
  const nativeDialogs: string[] = []
  page.on("dialog", (dialog) => {
    nativeDialogs.push(dialog.message())
    void dialog.dismiss().catch(() => {})
  })
  const app = await openPanel(page, `embed?theme=dark#pass=${fake.mintPanelPass()}`)
  const html = page.frame({ url: (url) => url.origin === APP })!

  // ?theme=dark, then the view's theme message.
  await expect(app.getByRole("heading", { name: "Your projects" })).toBeVisible()
  // The pass left the address as soon as the page read it.
  expect(new URL(html.url()).hash).toBe("")
  expect(await html.evaluate(() => document.documentElement.dataset.scheme)).toBe("dark")
  expect(await html.evaluate(() => document.documentElement.hasAttribute("data-embed"))).toBe(true)
  // Project management is on the site: no import and no project menu here.
  await expect(app.getByRole("button", { name: /Import/ })).toHaveCount(0)
  await expect(app.getByRole("button", { name: "Actions for Launch plan" })).toHaveCount(0)

  // The project page's code arrives late: the panel shows the loading state
  // meanwhile, and never the site's home page.
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/projects\._projectId-[\w-]+\.js$/, async (route) => {
    await released
    await route.continue()
  })
  await app.getByRole("link", { name: "Launch plan" }).click()
  await expect.poll(() => html.url()).toMatch(new RegExp(`^${APP}/embed/projects/${id}`))
  await expect(app.getByRole("status", { name: "Loading the page" })).toBeVisible()
  release()
  // A project opens its first note.
  await expect(app.getByRole("tab", { name: "notes/plan.md" })).toBeVisible({ timeout: 15_000 })
  expect(await html.evaluate(() => (window as unknown as { sawSiteHome?: boolean }).sawSiteHome)).toBeUndefined()
  // The workbench runs to the top, as on the site: no bar over it.
  await expect(app.locator('[data-slot="app-bar"]')).toHaveCount(0)

  // The note renders, in the srcdoc frame.
  await app.getByRole("button", { name: "Rendered", exact: true }).click()
  const preview = app.locator('iframe[title="Isolated document preview"]')
  await expect(app.frameLocator('iframe[title="Isolated document preview"]').getByText("Hello from the panel.")).toBeVisible({ timeout: 20_000 })
  expect(await preview.getAttribute("src")).toBeNull()
  // A web link in the note goes to the view too, which opens it through the chat.
  await app.frameLocator('iframe[title="Isolated document preview"]').getByRole("link", { name: "The docs" }).click()
  await app.frameLocator('iframe[title="Isolated document preview"]').getByRole("button", { name: "Open link", exact: true }).click()
  await expect.poll(() => messages(page)).toContainEqual({ origin: APP, data: { type: "elaborating-embed:open", url: "https://example.com/docs" } })
  expect(page.context().pages()).toHaveLength(1)

  // Open in elaborat.ing, in the project menu, goes to the view, which opens it through the chat.
  await app.getByRole("button", { name: "Launch plan, project menu" }).click()
  await app.getByRole("menuitem", { name: "Open in elaborat.ing" }).click()
  await expect
    .poll(() => messages(page))
    .toContainEqual({ origin: APP, data: { type: "elaborating-embed:open", url: `${APP}/projects/${id}/notes/plan.md` } })
  expect(page.context().pages()).toHaveLength(1)

  await page.evaluate(() => (document.getElementById("app") as HTMLIFrameElement).contentWindow!.postMessage({ type: "elaborating-embed:theme", theme: "light" }, "*"))
  await expect.poll(() => html.evaluate(() => document.documentElement.dataset.scheme)).toBe("light")

  // Closing a tab with unsaved edits asks in the page, not with the browser's dialog. A live note keeps them, so it does not ask.
  await app.getByRole("button", { name: "Source", exact: true }).click()
  await app.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(" More.")
  const tab = app.getByRole("tab", { name: "notes/plan.md, unsaved changes" })
  await tab.press("Delete")
  const ask = app.getByRole("alertdialog")
  if (!liveEverywhere) {
    await expect(ask).toContainText("Close notes/plan.md and discard unsaved changes?")
    await ask.getByRole("button", { name: "Cancel" }).click()
    await expect(ask).toHaveCount(0)
    await expect(tab).toBeVisible()
    await tab.press("Delete")
    await ask.getByRole("button", { name: "Discard" }).click()
  }
  await expect(app.getByRole("tab", { name: /notes\/plan\.md/ })).toHaveCount(0)
  // Opening it again is still in the project: nothing says that the panel stayed there.
  await app.getByRole("button", { name: "notes/plan.md", exact: true }).click()
  await expect(app.getByRole("tab", { name: liveEverywhere ? "notes/plan.md, unsaved changes" : "notes/plan.md", exact: true })).toBeVisible()
  await expect(app.locator(".monaco-editor:visible .view-lines").first()).toContainText(liveEverywhere ? "docs) More." : "docs)")
  await expect.poll(() => html.url()).toBe(`${APP}/embed/projects/${id}/notes/plan.md`)
  await expect(app.getByText(/^Stayed in this project/)).toHaveCount(0)
  expect(fake.server.content(id, "notes/plan.md")).not.toContain("More.")
  await expect(ask).toHaveCount(0)
  expect(nativeDialogs).toEqual([])
})

test("the panel tells its view which project and file are open, and again when another file opens", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, "Launch plan")
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "notes/plan.md", content: "# Plan\n" },
    { op: "put", path: "notes/flow.excalidraw", content: '{"type":"excalidraw","version":2,"elements":[]}' },
  ])
  await signedInPanel(page)
  const app = await openPanel(page, `embed/projects/${id}/notes/plan.md#pass=${fake.mintPanelPass()}`)
  const location = (file: { path: string; kind: string }) => ({ origin: APP, data: { type: "elaborating-embed:location", project: { id, name: "Launch plan" }, file } })

  await expect(app.getByRole("tab", { name: "notes/plan.md" })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => messages(page)).toContainEqual(location({ path: "notes/plan.md", kind: "note" }))

  await app.getByRole("button", { name: "notes/flow.excalidraw", exact: true }).click()
  await expect.poll(() => messages(page)).toContainEqual(location({ path: "notes/flow.excalidraw", kind: "drawing" }))

  // With a drawing open the workbench still runs to the top, with no bar, and All projects goes home.
  await expect(app.locator("[data-canvas-stage]")).toBeVisible({ timeout: 15_000 })
  await expect(app.locator('[data-slot="app-bar"]')).toHaveCount(0)
  const menu = app.getByRole("button", { name: "Launch plan, project menu" })
  expect(await menu.evaluate((element) => element.getBoundingClientRect().top)).toBeLessThan(40)
  await menu.click()
  await app.getByRole("menuitem", { name: "All projects" }).click()
  await expect(app.getByRole("heading", { name: "Your projects" })).toBeVisible()
})

// Following the agent: in the panel, a save one of the person's agents makes
// to a note, drawing or diagram other than the one on screen opens that file,
// which fills in as the agent's work, unless the person is in the middle of
// something there. The panel looks at the agent's saves on each change
// signal, after a first look when the project opens.

const PLAN = "# Plan\n\nWhat ships on day one.\n"
const RISKS = `# Risks\n\n${Array.from({ length: 6 }, (_, at) => `Risk ${at + 1}: the import may stall on a large file, and nobody has tried a restore yet.`).join("\n\n")}\n`
const shape = (id: string, index: string, x: number, color: string) => ({
  id, type: "rectangle", x, y: 40, width: 160, height: 100, angle: 0, strokeColor: color, backgroundColor: color, fillStyle: "solid",
  strokeWidth: 2, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, index, roundness: null, seed: 7,
  version: 1, versionNonce: 7, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
})
const drawing = (...elements: object[]) => `${JSON.stringify({ type: "excalidraw", version: 2, elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} })}\n`
const FLOW = drawing(shape("client", "a0", 0, "#e03131"), shape("store", "a1", 240, "#1971c2"))
const SLOW = "The import is slow: every row is checked twice, once as it is read and again before it is saved, so a large file can take minutes."

const agentLooks = (fake: FakeSupabase) => fake.requests.filter((request) => request.url().endsWith("/rpc/list_agent_changes")).length
const saveCalls = (fake: FakeSupabase) => fake.requests.filter((request) => request.url().endsWith("/rpc/save_files")).length

/** The project in the panel at `path`, once the panel has had its first look at the agent's saves: those after it are followed. */
async function followingPanel(page: Page, files: Record<string, string>, path: string) {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Launch plan")
  for (const [file, content] of Object.entries(files)) await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: file, content }])
  await signedInPanel(page)
  const app = await openPanel(page, `embed/projects/${id}/${path}#pass=${fake.mintPanelPass()}`)
  await expect(app.getByRole("tab", { name: path })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 })
  await expect.poll(() => agentLooks(fake)).toBeGreaterThan(0)
  return { fake, id, app, html: page.frame({ url: (url) => url.origin === APP })! }
}

/** One of the person's agents saves `path`, a new version on the server, and the change signal goes out. */
async function agentSaves(fake: FakeSupabase, id: string, path: string, content: string) {
  await fake.agentChanges.save(person.id, id, path, content)
  fake.signal(id, fake.server.projects.get(id)!.revision)
}

/** Press `key` every 400 ms for about two and a half seconds, as someone working in the panel. */
async function keepPressing(page: Page, key: string) {
  for (let press = 0; press < 6; press++) {
    await page.keyboard.press(key)
    await page.waitForTimeout(400)
  }
}

test("the panel follows the next save after the agent scrolls the current note", async ({ page }) => {
  const path = "notes/plan.md"
  const { fake, id, app } = await followingPanel(page, { [path]: PLAN }, path)
  await app.getByRole("button", { name: "Rendered", exact: true }).click()
  const frame = app.frameLocator('iframe[title="Isolated document preview"]')
  await expect(frame.getByText("What ships on day one.")).toBeVisible()
  // Let the real click leave the panel's three-second quiet period.
  await page.waitForTimeout(3_200)
  const paragraphs = Array.from({ length: 30 }, (_, index) => "Step " + index + ".").join("\n\n")
  await agentSaves(fake, id, path, PLAN + "\n" + paragraphs + "\n")
  await expect.poll(() => frame.locator("html").evaluate(el => el.scrollTop), { timeout: 15_000 }).toBeGreaterThan(100)
  await agentSaves(fake, id, "notes/next.md", "# Next\n")
  await expect(app.getByRole("tab", { name: "notes/next.md" })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 })
})

test("a hidden editor dialog does not prevent following the next saved note", async ({ page }) => {
  const { fake, id, app, html } = await followingPanel(page, { "notes/plan.md": PLAN }, "notes/plan.md")
  await html.evaluate(() => {
    const closed = document.createElement("div")
    closed.setAttribute("aria-hidden", "true")
    closed.innerHTML = '<div role="dialog">Find</div>'
    document.body.append(closed)
  })
  await agentSaves(fake, id, "notes/new.md", "# New\n")
  await expect(app.getByRole("tab", { name: "notes/new.md" })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 })
})

test("in the panel a drawing an agent makes opens in place of the note on screen, and its elements are sketched in, with nothing to save", async ({ page }) => {
  const { fake, id, app, html } = await followingPanel(page, { "notes/plan.md": PLAN }, "notes/plan.md")
  // Records each element the canvas sketches in, by id.
  await html.evaluate(() => {
    const sketched = new Set<string>()
    Object.assign(window, { sketched })
    new MutationObserver(() => {
      for (const element of document.querySelectorAll<SVGElement>("[data-sketch] [data-sketch-id]")) sketched.add(element.dataset.sketchId!)
    }).observe(document.body, { childList: true, subtree: true })
  })
  const saves = saveCalls(fake)

  await agentSaves(fake, id, "notes/flow.excalidraw", FLOW)
  await expect(app.getByRole("tab", { name: "notes/flow.excalidraw" })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 })
  await expect(app.locator(".wb-native-view [aria-live]").first()).toContainText("2 elements")
  // It opened empty, then both elements were sketched in, and the sketch went.
  await expect.poll(() => html.evaluate(() => [...(window as unknown as { sketched: Set<string> }).sketched].sort())).toEqual(["client", "store"])
  await expect(app.locator("[data-sketch]")).toHaveCount(0, { timeout: 15_000 })
  // Nothing of it is unsaved or saved again, and the view hears that the drawing is open.
  await expect(app.locator(".wb-native-view [aria-live]").first()).toContainText("Saved")
  await expect(app.getByRole("tab", { name: /unsaved changes/ })).toHaveCount(0)
  expect(saveCalls(fake)).toBe(saves)
  expect(fake.server.content(id, "notes/flow.excalidraw")).toBe(FLOW)
  await expect
    .poll(() => messages(page))
    .toContainEqual({ origin: APP, data: { type: "elaborating-embed:location", project: { id, name: "Launch plan" }, file: { path: "notes/flow.excalidraw", kind: "drawing" } } })
})

test("in the panel a note an agent changes does not open over unsaved edits, or while the person types, and the agent's next save once they stop opens it and writes it in", { tag: "@private-draft" }, async ({ page }) => {
  const { fake, id, app } = await followingPanel(page, { "notes/plan.md": PLAN, "notes/risks.md": "# Risks\n" }, "notes/plan.md")
  const risksTab = app.getByRole("tab", { name: /notes\/risks\.md/ })
  const risks = app.getByRole("tabpanel", { name: "notes/risks.md" })
  const risksFrame = risks.frameLocator('iframe[title="Isolated document preview"]')

  // The person read the risks in Split before, so the note opens that way again.
  await app.getByRole("button", { name: "notes/risks.md", exact: true }).click()
  await app.getByRole("button", { name: "Split", exact: true }).click()
  await expect(risksFrame.getByRole("heading", { name: "Risks" })).toBeVisible({ timeout: 20_000 })
  await app.getByRole("tab", { name: "notes/risks.md" }).press("Delete")
  await expect(risksTab).toHaveCount(0)
  await expect(app.getByRole("tab", { name: "notes/plan.md" })).toHaveAttribute("aria-selected", "true")

  // Unsaved edits in the note on screen, typed a while before the agent saves.
  await app.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(" Draft.")
  const draft = app.getByRole("tab", { name: "notes/plan.md, unsaved changes" })
  await expect(draft).toBeVisible()
  await page.waitForTimeout(3_500)
  let looks = agentLooks(fake)
  await agentSaves(fake, id, "notes/risks.md", "# Risks\n\nThe import is slow.\n")
  await expect(app.getByRole("button", { name: "Agent changes, 1 new" })).toBeVisible()
  await expect.poll(() => agentLooks(fake)).toBeGreaterThan(looks)
  await page.waitForTimeout(1_500)
  await expect(draft).toHaveAttribute("aria-selected", "true")
  await expect(risksTab).toHaveCount(0)

  // Saved, but still at the keyboard.
  await page.keyboard.press("ControlOrMeta+s")
  const plan = app.getByRole("tab", { name: "notes/plan.md", exact: true })
  await expect(plan).toBeVisible()
  looks = agentLooks(fake)
  await agentSaves(fake, id, "notes/risks.md", "# Risks\n\nThe import is slow.\n\nThe export is slower.\n")
  await keepPressing(page, "ArrowLeft")
  await expect(app.getByRole("button", { name: "Agent changes, 2 new" })).toBeVisible()
  await expect.poll(() => agentLooks(fake)).toBeGreaterThan(looks)
  await expect(plan).toHaveAttribute("aria-selected", "true")
  await expect(risksTab).toHaveCount(0)

  // Left alone, the agent's next save opens the note, which starts empty and
  // writes in behind a caret, in Source and in Rendered.
  await page.waitForTimeout(3_500)
  await agentSaves(fake, id, "notes/risks.md", RISKS)
  await expect(app.getByRole("tab", { name: "notes/risks.md" })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 })
  const source = risks.locator(".monaco-editor")
  await expect.poll(() => source.locator(".source-writing-caret").count(), { intervals: [50] }).toBeGreaterThan(0)
  await expect.poll(() => risksFrame.locator(".type-in-caret").count(), { intervals: [50] }).toBeGreaterThan(0)
  await expect(risksFrame.getByText("Risk 6: the import may stall", { exact: false })).toBeVisible({ timeout: 15_000 })
  await expect(risksFrame.locator(".type-in-caret")).toHaveCount(0, { timeout: 15_000 })
  await expect(source.locator(".source-writing-caret")).toHaveCount(0, { timeout: 15_000 })
  await expect(source.locator(".view-lines")).toContainText("Risk 6: the import may stall")
  await expect(app.getByRole("tab", { name: /unsaved changes/ })).toHaveCount(0)
  expect(fake.server.content(id, "notes/risks.md")).toBe(RISKS)
  expect(fake.server.content(id, "notes/plan.md")).toBe(`${PLAN} Draft.`)
})

/** One of the person's agents saves `path` while they turn the wheel over the drawing on screen, so the panel stays where it is; once the panel has looked at the save. */
async function agentSavesWhileDrawing(page: Page, app: FrameLocator, fake: FakeSupabase, id: string, path: string, content: string) {
  const canvas = (await app.locator("[data-canvas-stage]:visible").boundingBox())!
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  const looks = agentLooks(fake)
  await agentSaves(fake, id, path, content)
  for (let turn = 0; turn < 6; turn++) {
    await page.mouse.wheel(0, 40)
    await page.waitForTimeout(400)
  }
  await expect.poll(() => agentLooks(fake)).toBeGreaterThan(looks)
}

test("in the panel a note or a drawing behind another tab writes in or sketches in an agent's save once it comes forward", { tag: "@ordinary-editor" }, async ({ page }) => {
  const { fake, id, app, html } = await followingPanel(page, { "notes/plan.md": PLAN, "notes/flow.excalidraw": FLOW }, "notes/plan.md")
  const plan = app.getByRole("tabpanel", { name: "notes/plan.md", includeHidden: true })
  const planFrame = plan.frameLocator('iframe[title="Isolated document preview"]')
  const drawingTab = app.getByRole("tab", { name: "notes/flow.excalidraw" })
  const drawingStatus = app.locator(".wb-native-view [aria-live]").first()
  // The person reads the plan in Split, then opens the drawing in front of it.
  await app.getByRole("button", { name: "Split", exact: true }).click()
  await expect(planFrame.getByRole("heading", { name: "Plan" })).toBeVisible({ timeout: 20_000 })
  await app.getByRole("button", { name: "notes/flow.excalidraw", exact: true }).click()
  await expect(drawingStatus).toContainText("2 elements", { timeout: 15_000 })

  // While they work on the drawing, the agent adds to the plan, which stays behind it as it was.
  await agentSavesWhileDrawing(page, app, fake, id, "notes/plan.md", `${PLAN}\n${SLOW}\n`)
  // Longer than writing that in takes, so only a save still to be taken can write in now.
  await page.waitForTimeout(2_000)
  await expect(drawingTab).toHaveAttribute("aria-selected", "true")

  // Brought forward, the plan writes in what the agent added, in Source and in Rendered.
  await app.getByRole("tab", { name: "notes/plan.md" }).click()
  await expect.poll(() => plan.locator(".monaco-editor .source-writing-caret").count(), { intervals: [50] }).toBeGreaterThan(0)
  await expect.poll(() => planFrame.locator(".type-in-caret").count(), { intervals: [50] }).toBeGreaterThan(0)
  await expect(planFrame.getByText(SLOW)).toBeVisible({ timeout: 15_000 })
  await expect(planFrame.getByText("What ships on day one.")).toBeVisible()
  await expect(app.getByText(/Preview failed/)).toHaveCount(0)

  // Left alone, the agent adds a box to the drawing behind the plan: the
  // panel brings it forward and sketches in the box, and only the box.
  await html.evaluate(() => {
    const sketched = new Set<string>()
    Object.assign(window, { sketched })
    new MutationObserver(() => {
      for (const element of document.querySelectorAll<SVGElement>("[data-sketch] [data-sketch-id]")) sketched.add(element.dataset.sketchId!)
    }).observe(document.body, { childList: true, subtree: true })
  })
  await page.waitForTimeout(3_500)
  await agentSaves(fake, id, "notes/flow.excalidraw", drawing(shape("client", "a0", 0, "#e03131"), shape("store", "a1", 240, "#1971c2"), shape("queue", "a2", 480, "#2f9e44")))
  await expect(drawingTab).toHaveAttribute("aria-selected", "true", { timeout: 15_000 })
  await expect(drawingStatus).toContainText("3 elements")
  await expect.poll(() => html.evaluate(() => [...(window as unknown as { sketched: Set<string> }).sketched])).toEqual(["queue"])
  await expect(app.locator("[data-sketch]")).toHaveCount(0, { timeout: 15_000 })
  await expect(app.getByRole("tab", { name: /unsaved changes/ })).toHaveCount(0)
})

test("in the panel a note behind another tab, still showing what it had before an agent's save, is not kept as a draft of that when the person leaves the project", async ({ page }) => {
  const { fake, id, app } = await followingPanel(page, { "notes/plan.md": PLAN, "notes/flow.excalidraw": FLOW }, "notes/plan.md")
  await app.getByRole("button", { name: "notes/flow.excalidraw", exact: true }).click()
  await expect(app.locator(".wb-native-view [aria-live]").first()).toContainText("2 elements", { timeout: 15_000 })
  await agentSavesWhileDrawing(page, app, fake, id, "notes/plan.md", `${PLAN}\n${SLOW}\n`)

  // Leaving keeps the unsaved edits of every open file on the device: the plan has none.
  await app.getByRole("button", { name: "Launch plan, project menu" }).click()
  await app.getByRole("menuitem", { name: "All projects" }).click()
  await expect(app.getByRole("heading", { name: "Your projects" })).toBeVisible()
  await app.getByRole("link", { name: "Launch plan" }).click()
  await app.getByRole("tab", { name: /notes\/plan\.md/ }).click({ timeout: 15_000 })
  await expect(app.getByRole("tab", { name: "notes/plan.md", exact: true })).toHaveAttribute("aria-selected", "true")
  await expect(app.locator(".monaco-editor:visible .view-lines").first()).toContainText("The import is slow")
  await expect(app.getByRole("tab", { name: /unsaved changes/ })).toHaveCount(0)
})

test("on the site, a drawing an agent makes does not open in place of the note on screen", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Launch plan")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "notes/plan.md", content: PLAN }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/notes/plan.md`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("tab", { name: "notes/plan.md" })).toHaveAttribute("aria-selected", "true")

  await agentSaves(fake, id, "notes/flow.excalidraw", FLOW)
  await expect(page.getByRole("button", { name: "Agent changes, 1 new" })).toBeVisible()
  // The drawing is here, in the files, and stays there.
  await expect(page.getByRole("button", { name: "notes/flow.excalidraw", exact: true })).toBeVisible()
  await page.waitForTimeout(1_500)
  await expect(page.getByRole("tab", { name: "notes/plan.md" })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("tab", { name: "notes/flow.excalidraw" })).toHaveCount(0)
  expect(agentLooks(fake)).toBe(0)
})

const LOCKED = "Open this from elaborat.ing in your ChatGPT sidebar."

test("signed in, without a pass that works the panel shows only a way to the site, and reads no project", async ({ page }) => {
  const fake = await fakeSupabase(page)
  await fake.server.remote(person.id).createProject(crypto.randomUUID(), "Launch plan")
  await signedInPanel(page)

  for (const path of ["embed", `embed#pass=${"0".repeat(64)}`, "embed#pass=not-a-pass"]) {
    const app = await openPanel(page, path)
    await expect(app.getByText(LOCKED)).toBeVisible()
    await expect(app.getByRole("main").getByRole("link", { name: "Open in elaborat.ing" })).toHaveAttribute("href", `${APP}/`)
    await expect(app.getByRole("heading", { name: "Your projects" })).toHaveCount(0)
    await expect(app.getByText("Launch plan")).toHaveCount(0)
    // It asks the view for a new pass.
    await expect.poll(() => messages(page)).toContainEqual({ origin: APP, data: { type: "elaborating-embed:pass" } })
  }
  await quiet(fake)
  expect(projectReads(fake)).toEqual([])
})

test("a pass opens the panel for that page load only", async ({ page }) => {
  const fake = await fakeSupabase(page)
  await fake.server.remote(person.id).createProject(crypto.randomUUID(), "Launch plan")
  await signedInPanel(page)
  const pass = fake.mintPanelPass()

  const app = await openPanel(page, `embed#pass=${pass}`)
  await expect(app.getByRole("link", { name: "Launch plan" })).toBeVisible()
  expect(projectReads(fake).length).toBeGreaterThan(0)

  // The same page loaded again has no pass: nothing of the account shows.
  const html = page.frame({ url: (url) => url.origin === APP })!
  await html.evaluate(() => location.reload())
  await expect(app.getByText(LOCKED)).toBeVisible()
  await expect(app.getByRole("link", { name: "Launch plan" })).toHaveCount(0)

  // And a pass already used does not open it again.
  const again = await openPanel(page, `embed#pass=${pass}`)
  await expect(again.getByText(LOCKED)).toBeVisible()
  await expect(again.getByRole("link", { name: "Launch plan" })).toHaveCount(0)
})

test("opened on its own, /embed goes to the same page on the site, without the pass", async ({ page }) => {
  await fakeSupabase(page)
  const id = crypto.randomUUID()
  await page.goto(new URL(`embed/projects/${id}#pass=${"a".repeat(64)}`, APP_URL).href)
  await expect(page).toHaveURL(new URL(`projects/${id}`, APP_URL).href)
})

test("the panel follows the next note after a diagram finishes loading", async ({ page }) => {
  const { fake, id, app } = await followingPanel(page, { "notes/plan.md": PLAN }, "notes/plan.md")
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  let loading = false
  await page.context().route(/\/assets\/d2-[^/]+\.wasm$/, async route => {
    loading = true
    await blocked
    await route.continue()
  })
  await agentSaves(fake, id, "notes/map.d2", "a -> b\n")
  try {
    await expect.poll(() => loading).toBe(true)
    const looks = agentLooks(fake)
    await agentSaves(fake, id, "notes/next.md", "# Next\n")
    await expect.poll(() => agentLooks(fake)).toBeGreaterThan(looks)
    await expect(app.getByRole("button", { name: "notes/next.md", exact: true })).toBeVisible()
    await expect(app.getByRole("tab", { name: "notes/map.d2" })).toHaveAttribute("aria-selected", "true")
  } finally {
    release()
  }
  await expect(app.getByRole("tab", { name: "notes/next.md" })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 })
})

test("a drawing followed before the canvas loads still paints the saved shapes", async ({ page }) => {
  let release!: () => void
  const loaded = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/assets/prod-*.js", async (route) => {
    await loaded
    await route.continue()
  })
  const { fake, id, app } = await followingPanel(page, { "notes/plan.md": PLAN }, "notes/plan.md")
  const saves = saveCalls(fake)
  await agentSaves(fake, id, "notes/flow.excalidraw", FLOW)
  await expect(app.getByLabel("Loading drawing canvas")).toBeVisible({ timeout: 15_000 })
  // Wait for the panel to accept the saved scene while the native canvas is still loading.
  await expect(app.locator(".wb-native-view [aria-live]").first()).toContainText("2 elements", { timeout: 20_000 })
  release()
  const canvas = app.locator(".excalidraw canvas").first()
  await expect(canvas).toBeVisible()
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
    const { data } = element.getContext("2d")!.getImageData(0, 0, element.width, element.height)
    for (let at = 0; at < data.length; at += 4) {
      if (data[at] === 224 && data[at + 1] === 49 && data[at + 2] === 49) return true
    }
    return false
  })).toBe(true)
  expect(saveCalls(fake)).toBe(saves)
})

test("a drawing in Split sketches each new shape after the source updates", async ({ page }) => {
  const path = "notes/flow.excalidraw"
  const { fake, id, app, html } = await followingPanel(page, { [path]: FLOW }, path)
  await app.getByRole("button", { name: "Split", exact: true }).click()
  const source = app.locator(".monaco-editor:visible .view-lines").first()
  await expect(source).toContainText("client")
  await expect(app.locator(".excalidraw canvas").first()).toBeVisible()
  await html.evaluate(() => {
    const ids = new Set<string>()
    Object.assign(window, { ids })
    new MutationObserver(() => {
      for (const element of document.querySelectorAll<SVGElement>("[data-sketch] [data-sketch-id]")) ids.add(element.dataset.sketchId!)
    }).observe(document.body, { childList: true, subtree: true })
  })
  const saves = saveCalls(fake)
  await agentSaves(fake, id, path, drawing(shape("client", "a0", 0, "#e03131"), shape("store", "a1", 240, "#1971c2"),
    shape("queue", "a2", 480, "#2f9e44"), shape("worker", "a3", 720, "#e03131")))
  await expect(app.locator(".wb-native-view [aria-live]").first()).toContainText("4 elements", { timeout: 15_000 })
  await expect.poll(() => html.evaluate(() => [...(window as unknown as { ids: Set<string> }).ids].sort())).toEqual(["queue", "worker"])
  await expect(app.locator("[data-sketch]")).toHaveCount(0)
  expect(saveCalls(fake)).toBe(saves)
})

test("undoing the first edit of a followed drawing keeps the saved shapes", async ({ page }) => {
  const { fake, id, app } = await followingPanel(page, { "start.md": PLAN }, "start.md")
  await agentSaves(fake, id, "flow.excalidraw", FLOW)
  const status = app.locator(".wb-native-view [aria-live]").first()
  await expect(status).toContainText("2 elements", { timeout: 15_000 })
  await expect(app.locator("[data-sketch]")).toHaveCount(0, { timeout: 15_000 })
  const box = (await app.locator(".excalidraw canvas").first().boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2 + 90
  await page.mouse.click(x, y)
  await page.keyboard.press("2")
  await page.mouse.down()
  await page.mouse.move(x + 80, y + 40, { steps: 8 })
  await page.mouse.up()
  await expect(status).toContainText("3 elements")
  await app.getByRole("button", { name: "More tools" }).click()
  await app.getByRole("menuitem", { name: "Undo" }).click()
  await expect(status).toContainText("2 elements")
  expect(fake.server.content(id, "flow.excalidraw")).toBe(FLOW)
})

test("an agent save to the current note brings it back from the narrow file list", async ({ page }) => {
  const path = "notes/plan.md"
  const { fake, id, app } = await followingPanel(page, { [path]: PLAN }, path)
  await app.getByRole("button", { name: "Rendered", exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  const back = app.getByRole("button", { name: "Back to files and projects" })
  await back.click()
  await expect(app.locator(".wb-body")).toHaveAttribute("inert", "")
  await page.waitForTimeout(3_200)
  await agentSaves(fake, id, path, PLAN + "\nA later revision.\n")
  await expect(app.locator(".wb-body")).not.toHaveAttribute("inert")
  await expect(app.frameLocator('iframe[title="Isolated document preview"]').getByText("A later revision.")).toBeVisible()
})

for (const surface of ["Insert block", "drawing menu"] as const) {
  test(`following a save leaves an open ${surface} in place`, async ({ page }) => {
    const note = surface === "Insert block"
    const path = note ? "notes/plan.mdx" : "notes/flow.excalidraw"
    const { fake, id, app } = await followingPanel(page, { [path]: note ? PLAN : FLOW }, path)
    const frame = app.frameLocator('iframe[title="Isolated document preview"]')
    if (note) await app.getByRole("button", { name: "Rendered", exact: true }).click()
    if (note) await frame.getByRole("button", { name: "+ Insert block" }).click()
    else {
      await expect(app.locator(".wb-native-view [aria-live]").first()).toContainText("2 elements")
      const canvas = app.locator(".excalidraw canvas.interactive").first()
      await expect(canvas).toBeVisible()
      const box = (await canvas.boundingBox())!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 105, { button: "right" })
    }
    const active = note ? frame.getByRole("dialog", { name: "Insert block" }) : app.locator(".excalidraw .context-menu")
    await expect(active).toBeVisible()
    await page.waitForTimeout(3_200)
    const before = agentLooks(fake)
    await agentSaves(fake, id, "next.md", "# Next\n")
    await expect.poll(() => agentLooks(fake)).toBeGreaterThan(before)
    await expect(app.getByRole("button", { name: "next.md", exact: true })).toBeVisible()
    await quiet(fake)
    await expect(active).toBeVisible()
    await expect(app.getByRole("tab", { name: path })).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Escape")
    await expect(active).toBeHidden()
    await page.waitForTimeout(3_200)
    await agentSaves(fake, id, "notes/last.md", "# Last\n")
    await expect(app.getByRole("tab", { name: "notes/last.md" })).toHaveAttribute("aria-selected", "true")
  })
}

for (const nested of [false, true]) {
  test(`an open insertion control in ${nested ? "an embedded document" : "the note menu"} prevents following`, async ({ page }) => {
    const path = "notes/parent.mdx"
    const { fake, id, app } = await followingPanel(page, {
      [path]: PLAN + '\n<Document src="notes/details.md" />\n', "notes/details.md": "# Details\n\nChild note.\n",
    }, path)
    await app.getByRole("button", { name: "Rendered", exact: true }).click()
    const frame = app.frameLocator('iframe[title="Isolated document preview"]')
    const child = frame.locator('[data-document-embed="notes/details.md"]').frameLocator("iframe")
    if (nested) await child.getByRole("button", { name: "+ Insert block" }).click()
    else await frame.getByText("What ships on day one.").click({ button: "right" })
    const control = nested ? child.getByRole("dialog", { name: "Insert block" }) : frame.getByRole("menu", { name: "Insert block" })
    await expect(control).toBeVisible()
    await page.waitForTimeout(3_200)
    await agentSaves(fake, id, "next.md", "# Next\n")
    await expect(app.getByRole("button", { name: "next.md", exact: true })).toBeVisible()
    await quiet(fake)
    await expect(control).toBeVisible()
    await expect(app.getByRole("tab", { name: path })).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Escape")
    await expect(control).toBeHidden()
    await page.waitForTimeout(3_200)
    await agentSaves(fake, id, "last.md", "# Last\n")
    await expect(app.getByRole("tab", { name: "last.md" })).toHaveAttribute("aria-selected", "true")
  })
}

test("following resumes after a project turns read-only with the block picker open", async ({ page }) => {
  const path = "notes/plan.mdx"
  const { fake, id, app } = await followingPanel(page, { [path]: PLAN }, path)
  await app.getByRole("button", { name: "Rendered", exact: true }).click()
  const frame = app.frameLocator('iframe[title="Isolated document preview"]')
  const button = frame.getByRole("button", { name: "+ Insert block" })
  await button.click()
  await expect(frame.getByRole("dialog", { name: "Insert block" })).toBeVisible()
  const remote = fake.server.remote(person.id)
  await remote.archiveProject(id)
  fake.signal(id, fake.server.projects.get(id)!.revision)
  await expect(button).toBeHidden()
  await remote.unarchiveProject(id)
  fake.signal(id, fake.server.projects.get(id)!.revision)
  await expect(button).toBeVisible()
  await page.waitForTimeout(3_200)
  await agentSaves(fake, id, "after.md", "# After\n")
  await expect(app.getByRole("tab", { name: "after.md" })).toHaveAttribute("aria-selected", "true")
})

test("the panel waits for the latest version before offering actions on a background note", async ({ page }) => {
  const path = "notes/plan.md"
  const { fake, id, app } = await followingPanel(page, { [path]: PLAN, "notes/flow.excalidraw": FLOW }, path)
  await app.getByRole("button", { name: "Rendered", exact: true }).click()
  await expect(app.frameLocator('iframe[title="Isolated document preview"]').getByRole("heading", { name: "Plan" })).toBeVisible()
  const tab = app.getByRole("tab", { name: path })
  await app.getByRole("button", { name: "notes/flow.excalidraw", exact: true }).click()
  await expect(app.locator(".wb-native-view [aria-live]").first()).toContainText("2 elements", { timeout: 15_000 })
  await agentSavesWhileDrawing(page, app, fake, id, path, `${PLAN}\n${SLOW}\n`)
  await expect(tab).toHaveAttribute("aria-selected", "false")
  await tab.click({ button: "right" })
  for (const name of ["Export", "Format"]) await expect(app.getByRole("menuitem", { name, exact: true })).toBeDisabled()
  await page.keyboard.press("Escape")
  await tab.click()
  await expect(app.frameLocator('iframe[title="Isolated document preview"]:visible').getByText(SLOW)).toBeVisible({ timeout: 15_000 })
  await tab.click({ button: "right" })
  for (const name of ["Export", "Format"]) await expect(app.getByRole("menuitem", { name, exact: true })).toBeEnabled()
})

test("the panel waits for a background drawing before enabling its exports", async ({ page }) => {
  const path = "notes/flow.excalidraw"
  const { fake, id, app } = await followingPanel(page, { [path]: FLOW, "notes/other.excalidraw": FLOW }, path)
  const tab = app.getByRole("tab", { name: path })
  await expect(app.locator(".excalidraw canvas").first()).toBeVisible()
  await app.getByRole("button", { name: "notes/other.excalidraw", exact: true }).click()
  await expect(app.getByRole("tab", { name: "notes/other.excalidraw" })).toHaveAttribute("aria-selected", "true")
  const text = drawing(shape("new", "a0", 0, "#1971c2"))
  await agentSavesWhileDrawing(page, app, fake, id, path, text)
  await tab.click({ button: "right" })
  for (const name of ["SVG", "PNG", "Excalidraw"]) await expect(app.getByRole("menuitem", { name, exact: true })).toBeDisabled()
  await page.keyboard.press("Escape")
  await tab.click()
  await expect(app.getByRole("tabpanel", { name: path }).locator(".wb-native-view [aria-live]").first()).toContainText("1 elements")
  await tab.click({ button: "right" })
  await expect(app.getByRole("menuitem", { name: "Excalidraw", exact: true })).toBeEnabled()
})

test("a late read of a background drawing keeps edits made while waiting", async ({ page, appErrors }) => {
  appErrors.expect("notes/flow.excalidraw was saved somewhere else while you were editing it. Your edits are still here.")
  const path = "notes/flow.excalidraw"
  const { fake, id, app, html } = await followingPanel(page, { [path]: FLOW, "notes/other.excalidraw": FLOW }, path)
  const tab = app.getByRole("tab", { name: path })
  await app.getByRole("group", { name: "Drawing view" }).getByRole("button", { name: "Code", exact: true }).click()
  const source = app.locator(".wb-native-source .monaco-editor:visible .view-lines")
  await expect(source).toContainText("client")
  await app.getByRole("button", { name: "notes/other.excalidraw", exact: true }).click()
  await expect(app.locator("[data-canvas-stage]:visible")).toBeVisible()
  const next = drawing(shape("theirs", "a0", 0, "#1971c2"))
  await agentSavesWhileDrawing(page, app, fake, id, path, next)
  await html.evaluate(next => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = async (algorithm, data) => {
      if (new TextDecoder().decode(data) === next) {
        crypto.subtle.digest = digest
        await new Promise<void>(resolve => Object.assign(window, { finishRead: resolve }))
      }
      return digest(algorithm, data)
    }
  }, next)
  await tab.click()
  await html.waitForFunction(() => "finishRead" in window)
  await source.click()
  await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a")
  await page.keyboard.insertText(drawing(shape("mine", "a0", 0, "#e03131")))
  await expect(source).toContainText("mine")
  await html.evaluate(() => (window as Window & typeof globalThis & { finishRead(): void }).finishRead())
  await expect(app.getByRole("button", { name: "Load the saved version" })).toBeVisible()
  await expect(source).toContainText("mine")
  expect(fake.server.content(id, path)).toBe(next)
})

test("a broken drawing update cannot export the previous picture", async ({ page, appErrors }) => {
  appErrors.expect("This file is not a valid drawing")
  const path = "notes/flow.excalidraw"
  const { fake, id, app } = await followingPanel(page, { [path]: FLOW, "notes/other.excalidraw": FLOW }, path)
  const tab = app.getByRole("tab", { name: path })
  await expect(app.locator(".excalidraw canvas").first()).toBeVisible()
  await app.getByRole("button", { name: "notes/other.excalidraw", exact: true }).click()
  await expect(app.getByRole("tab", { name: "notes/other.excalidraw" })).toHaveAttribute("aria-selected", "true")
  await agentSavesWhileDrawing(page, app, fake, id, path, "{")
  await tab.click()
  await expect(app.getByText(/This file is not a valid drawing/)).toBeVisible()
  await tab.click({ button: "right" })
  for (const name of ["SVG", "PNG"]) await expect(app.getByRole("menuitem", { name, exact: true })).toBeDisabled()
})

test("refreshing the list retries a drawing whose latest version could not be read", async ({ page }) => {
  const path = "notes/flow.excalidraw"
  const { fake, id, app, html } = await followingPanel(page, { [path]: FLOW, "notes/other.excalidraw": FLOW }, path)
  const tab = app.getByRole("tab", { name: path })
  await expect(app.locator(".excalidraw canvas").first()).toBeVisible()
  await app.getByRole("button", { name: "notes/other.excalidraw", exact: true }).click()
  await expect(app.getByRole("tab", { name: "notes/other.excalidraw" })).toHaveAttribute("aria-selected", "true")
  const next = drawing(shape("new", "a0", 0, "#1971c2"))
  await agentSavesWhileDrawing(page, app, fake, id, path, next)
  await html.evaluate(next => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = async (algorithm, data) => {
      if (new TextDecoder().decode(data) === next) {
        crypto.subtle.digest = digest
        Object.assign(window, { readFailed: true })
        throw new Error("read failed")
      }
      return digest(algorithm, data)
    }
  }, next)
  await tab.click()
  await html.waitForFunction(() => "readFailed" in window)
  await app.getByRole("button", { name: "Launch plan, project menu" }).click()
  await app.getByRole("menuitem", { name: "Refresh file list" }).click()
  await expect(app.getByRole("tabpanel", { name: path }).locator(".wb-native-view [aria-live]").first()).toContainText("1 elements")
  await tab.click({ button: "right" })
  await expect(app.getByRole("menuitem", { name: "SVG", exact: true })).toBeEnabled()
})
