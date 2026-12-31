import AxeBuilder from "./axe.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { palettes } from "../../src/features/appearance/palettes.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Settings > Appearance: the colour palette and light, dark or the device's
// setting, kept on this device.

test.describe.configure({ timeout: 60_000 })

const glacier = palettes.find((palette) => palette.id === "glacier-cyan")!
const supabase = palettes.find((palette) => palette.id === "supabase-green")!
// The document area takes the palette's panel colour (--panel, palettes.css),
// compared as the browser computes it: the built CSS may shorten #FFFFFF to #fff.
const background = (page: Page) => page.evaluate(() => {
  const probe = document.createElement("span")
  probe.style.color = "var(--panel)"
  document.body.append(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color
})
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`

/** Choose a palette in Settings' palette list (the library's select). */
async function choosePalette(page: Page, name: string) {
  await page.getByRole("dialog", { name: "Settings" }).getByRole("combobox", { name: "Palette" }).click()
  await page.getByRole("option", { name, exact: true }).click()
}

async function openProject(page: Page, files: Record<string, string> = {}, path = "") {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  const changes = Object.entries(files).map(([path, content]) => ({ op: "put" as const, path, content }))
  if (changes.length) await remote.saveFiles(id, crypto.randomUUID(), changes)
  await signedIn(page)
  await page.goto(new URL(`projects/${id}${path && `/${path}`}`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
}

test("a palette and dark mode chosen in Settings apply at once and survive a reload", async ({ page }) => {
  await openProject(page)
  await page.getByRole("button", { name: "Look and theme" }).click()
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await choosePalette(page, "Glacier Cyan")
  await dialog.getByRole("button", { name: "Dark", exact: true }).click()
  await expect.poll(() => background(page)).toBe(rgb(glacier.dark.panel))
  // Check contrast once the dialog has finished fading in.
  // A colour change can replace a running transition, which cancels it, so wait for none to be running.
  await expect.poll(() => dialog.evaluate((element) => element.getAnimations({ subtree: true }).every((animation) => animation.playState !== "running"))).toBe(true)
  expect(await new AxeBuilder({ page }).include('[role="dialog"]').analyze().then((result) => result.violations)).toEqual([])

  await page.reload()
  await expect.poll(() => background(page)).toBe(rgb(glacier.dark.panel))
})

test("System follows the device while the page is open", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await openProject(page)
  await page.getByRole("button", { name: "Look and theme" }).click()
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "System", exact: true }).click()
  await expect.poll(() => background(page)).toBe(rgb(supabase.light.panel))
  await page.emulateMedia({ colorScheme: "dark" })
  await expect.poll(() => background(page)).toBe(rgb(supabase.dark.panel))
})

test("another open tab follows the palette, dark mode and reading settings", async ({ page, context }) => {
  await fakeSupabase(page)
  await page.goto(APP_URL)
  const other = await context.newPage()
  await fakeSupabase(other)
  await other.goto(APP_URL)
  await expect(other.locator("html")).toHaveAttribute("data-theme", "supabase-green")
  await page.getByRole("button", { name: "Settings" }).click()
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await choosePalette(page, "Glacier Cyan")
  await dialog.getByRole("button", { name: "Dark", exact: true }).click()
  await dialog.getByRole("combobox", { name: "Text size" }).click()
  await page.getByRole("option", { name: "Large", exact: true }).click()
  await expect(other.locator("html")).toHaveAttribute("data-theme", "glacier-cyan")
  await expect(other.locator("html")).toHaveClass(/dark/)
  // A change made there starts from what was chosen here, and comes back.
  await other.getByRole("button", { name: "Settings" }).click()
  const there = other.getByRole("dialog", { name: "Settings" })
  await expect(there.getByRole("combobox", { name: "Text size" })).toContainText("Large")
  await there.getByRole("button", { name: "Light", exact: true }).click()
  await expect(page.locator("html")).not.toHaveClass(/dark/)
  await expect(page.locator("html")).toHaveAttribute("data-theme", "glacier-cyan")
  await expect(dialog.getByRole("combobox", { name: "Text size" })).toContainText("Large")
})

test("a tab with an older version of the app leaves the settings it does not know alone", async ({ page, context }) => {
  await fakeSupabase(page)
  await page.goto(APP_URL)
  await page.getByRole("button", { name: "Settings" }).click()
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await dialog.getByRole("switch", { name: "Wide code blocks" }).click()
  await expect(dialog.getByRole("switch", { name: "Wide code blocks" })).toBeChecked()
  const other = await context.newPage()
  await fakeSupabase(other)
  await other.goto(APP_URL)
  await expect(other.getByRole("button", { name: "Settings" })).toBeVisible()
  // Opening a tab saves nothing, so what was just chosen stays.
  await expect(dialog.getByRole("switch", { name: "Wide code blocks" })).toBeChecked()
  await other.evaluate(() => localStorage.setItem("elaborating.reading.v1", JSON.stringify({ width: "wide", textSize: "default", wideMedia: false, wideTables: true })))
  await expect(dialog.getByRole("switch", { name: "Wide tables" })).toBeChecked()
  await expect(dialog.getByRole("combobox", { name: "Document width" })).toContainText("Wide")
  await expect(dialog.getByRole("switch", { name: "Wide code blocks" })).toBeChecked()
})

test("a first visit is Supabase Green, following the device", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await openProject(page)
  await expect.poll(() => background(page)).toBe(rgb(supabase.light.panel))
  await expect(page.locator("html")).not.toHaveClass(/dark/)
})

test("the loading screen is light for someone in light mode whose saved palette is gone", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.addInitScript(() => localStorage.setItem("elaborating.appearance.v1", JSON.stringify({ theme: "studio", scheme: "light" })))
  await page.route((url) => /\/assets\/.*\.js$/.test(url.pathname), (route) => route.abort())
  await page.goto(APP_URL)
  await expect(page.locator(".app-shell")).toHaveCSS("background-color", rgb(supabase.light.bg))
})

test("Settings opens from the home page", { tag: "@mobile-parity" }, async ({ page }) => {
  await fakeSupabase(page)
  await page.goto(APP_URL)
  await page.getByRole("button", { name: "Settings" }).click()
  await expect(page.getByRole("dialog", { name: "Settings" }).getByRole("combobox", { name: "Palette" })).toContainText("Supabase Green")
  if (await page.evaluate(() => matchMedia("(width < 40rem)").matches)) {
    await page.keyboard.press("Escape")
    const signIn = page.getByRole("link", { name: "Sign in", exact: true }).first()
    await expect(signIn).toBeVisible()
    const action = await page.getByRole("button", { name: "Settings" }).boundingBox()
    const link = await signIn.boundingBox()
    expect(action!.x).toBeGreaterThanOrEqual(link!.x + link!.width)
  }
})

test("Try again loads a part of the app that did not download, also where the browser remembers the failure", async ({ page, browserName, appErrors }) => {
  appErrors.expect("Settings could not load.")
  await fakeSupabase(page)
  let connected = false
  await page.route((url) => url.href === APP_URL || url.pathname.includes("/assets/SettingsSections-"), (route) =>
    connected || route.request().isNavigationRequest() ? route.continue() : route.abort())
  await page.goto(APP_URL)
  const open = page.getByRole("button", { name: "Settings" })
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await open.click()
  await expect(dialog.getByText("Settings could not load.")).toBeVisible()
  // Still no connection: it says so again.
  await dialog.getByRole("button", { name: "Try again" }).click()
  await expect(dialog.getByText("Settings could not load.")).toBeVisible()
  connected = true
  await dialog.getByRole("button", { name: "Try again" }).click()
  // Chromium answers from the failure it remembers until the page loads again, so the page does.
  if (browserName === "chromium") {
    await expect(dialog).toHaveCount(0)
    await open.click()
  }
  await expect(dialog.getByRole("combobox", { name: "Palette" })).toContainText("Supabase Green")
})

test("Try again never takes a comment being written, or a page the person went on using", async ({ page, browserName, appErrors }) => {
  test.skip(browserName !== "chromium", "Firefox asks for the file again, so the page does not load again")
  appErrors.expect("Settings could not load.")
  await openProject(page, { "plan.md": "# Plan\n" }, "plan.md")
  let answer = () => {}
  let asked = 0
  await page.route((url) => url.pathname.includes("/assets/SettingsSections-"), (route) => route.abort())
  await page.route((url) => url.href === APP_URL, async (route) => {
    if (route.request().method() !== "HEAD") return route.continue()
    asked++
    await new Promise<void>((resolve) => { answer = resolve })
    await route.continue().catch(() => {})
  })
  const questions: string[] = []
  page.on("dialog", (dialog) => {
    questions.push(dialog.type())
    void dialog.dismiss()
  })
  let loads = 0
  page.on("load", () => { loads++ })
  const settings = page.getByRole("dialog", { name: "Settings" })
  const again = async () => {
    await page.getByRole("button", { name: "Look and theme" }).click()
    await settings.getByRole("button", { name: "Try again" }).click()
  }

  // Closed before the app answered: the page stays.
  await again()
  await expect.poll(() => asked).toBe(1)
  await page.keyboard.press("Escape")
  await expect(settings).toHaveCount(0)
  const answered = page.waitForResponse((response) => response.request().method() === "HEAD")
  answer()
  await answered

  await page.getByRole("button", { name: /^Comments/ }).click()
  const panel = page.getByRole("complementary", { name: "Comments" })
  await panel.getByRole("button", { name: "Comment on the whole note" }).first().click()
  await panel.getByRole("textbox", { name: "New comment" }).pressSequentially("Not sent yet")
  // Pressed three times while it looks: one question, and the comment is still there.
  await again()
  for (let press = 0; press < 2; press++) await settings.getByRole("button", { name: "Try again" }).click()
  await expect.poll(() => asked).toBe(2)
  answer()
  await expect.poll(() => questions).toEqual(["beforeunload"])
  await page.keyboard.press("Escape")
  await expect(panel.getByRole("textbox", { name: "New comment" })).toHaveValue("Not sent yet")
  expect(loads).toBe(0)
})

test("Try again brings a drawing's canvas with its styles when those did not download", async ({ page, appErrors }) => {
  appErrors.expect(/could not (load|open)/)
  let connected = false
  await page.route((url) => /\/assets\/canvasViews-.*\.css$/.test(url.pathname), (route) => connected ? route.continue() : route.abort())
  await openProject(page, { "flow.excalidraw": JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }) }, "flow.excalidraw")
  const again = page.getByRole("button", { name: "Try again" })
  await expect(again).toBeVisible({ timeout: 20_000 })
  connected = true
  await again.click()
  const canvas = page.locator(".excalidraw").first()
  await expect(canvas).toBeVisible({ timeout: 20_000 })
  await expect(canvas).toHaveCSS("position", "relative")
})

test("a stylesheet that stays missing stops only the part of the app that needs it", async ({ page, appErrors }) => {
  appErrors.expect(/could not (load|open)/)
  await page.route((url) => /\/assets\/canvasViews-.*\.css$/.test(url.pathname), (route) => route.fulfill({ status: 404, body: "" }))
  await openProject(page, { "flow.excalidraw": JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }), "plan.md": "# The plan\n" }, "flow.excalidraw")
  const again = page.getByRole("button", { name: "Try again" })
  await expect(again).toBeVisible({ timeout: 20_000 })
  await page.getByRole("button", { name: "Look and theme" }).click()
  await expect(page.getByRole("dialog", { name: "Settings" }).getByRole("switch", { name: "Wide tables" })).toBeVisible({ timeout: 20_000 })
  await page.keyboard.press("Escape")
  await page.getByRole("navigation", { name: "Workspace files" }).first().getByText("plan.md").first().click()
  await showView(page, "Rendered")
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByRole("heading", { name: "The plan" })).toBeVisible({ timeout: 20_000 })
  await expect(again).toHaveCount(0)
})

test("Settings signs the person out on their other devices, and this one stays signed in", async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page)
  await signedIn(page)
  await page.goto(APP_URL)
  await page.getByRole("banner").getByRole("button", { name: /^Signed in as/ }).click()
  await page.getByRole("menuitem", { name: "Settings" }).click()
  const button = page.getByRole("button", { name: "Sign out other devices" })
  const scopes = () => fake.requests.map((request) => new URL(request.url())).filter((url) => url.pathname.endsWith("/logout")).map((url) => url.searchParams.get("scope"))

  appErrors.expect("Your other devices are still signed in")
  await page.route("**/auth/v1/logout*", (route) => route.fulfill({ status: 500, json: { message: "Try again" } }), { times: 1 })
  await button.click()
  await expect(page.getByText("Your other devices are still signed in", { exact: false })).toBeVisible()

  await button.click()
  await expect(page.getByText("Signed out on your other devices.", { exact: true })).toBeVisible()
  expect(scopes()).toEqual(["others"])
  await page.keyboard.press("Escape")
  await expect(page.getByRole("banner").getByRole("button", { name: /^Signed in as/ })).toBeVisible()
})

test("Settings handles a failed plan check and cancels pending checks on close or navigation", { tag: "@mobile-parity" }, async ({ page }) => {
  await fakeSupabase(page)
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window)
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== "/chatgpt/status") return fetch(input, init)
      const attempt = Number(sessionStorage.getItem("plan-requests")) + 1
      sessionStorage.setItem("plan-requests", String(attempt))
      if (attempt === 1) return Promise.reject(new TypeError("Connection unavailable"))
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          sessionStorage.setItem("cancelled-plan-request", String(attempt))
          reject(init.signal?.reason)
        }, { once: true })
      })
    }) as typeof window.fetch
  })

  await page.goto(new URL("support", APP_URL).href)
  const open = page.getByRole("button", { name: "Open Settings" })
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await open.click()
  await expect(dialog.getByText("The ChatGPT connection is not running here.", { exact: false })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  await open.click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("plan-requests"))).toBe("2")
  await page.keyboard.press("Escape")
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("cancelled-plan-request"))).toBe("2")

  await open.click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("plan-requests"))).toBe("3")
  await page.goto(new URL("sign-up", APP_URL).href)
  expect(await page.evaluate(() => sessionStorage.getItem("cancelled-plan-request"))).toBe("3")
})

test("Reading settings reach an open note at once, survive a reload and reset together", async ({ page }) => {
  const box = (id: string, y: number) => ({
    id, type: "rectangle", x: 0, y, width: 500, height: 200, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
    strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: id, roundness: null,
    seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
  })
  const code = "const line = " + JSON.stringify("wider than the column ".repeat(8))
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "note.mdx", content: `# Reading\n\nA paragraph that fills the reading column at every width, so that its box is as wide as the column is.\n\n<Drawing src="tall.excalidraw" />\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n\`\`\`js\n${code}\n\`\`\`\n` },
    { op: "put", path: "tall.excalidraw", content: JSON.stringify({ type: "excalidraw", version: 2, appState: {}, files: {}, elements: [box("a0", 0), box("a1", 1900)] }) },
  ])
  await signedIn(page)
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto(new URL(`projects/${id}/note.mdx`, APP_URL).href)
  await showView(page, "Rendered")
  const note = page.frameLocator('iframe[title="Isolated document preview"]').first()
  await expect(note.locator('[data-resource-pixels="tall.excalidraw"] > svg')).toBeAttached({ timeout: 20_000 })
  const widths = () => note.locator("html").evaluate((root) => {
    const size = (selector: string) => root.querySelector(selector)!.getBoundingClientRect()
    return {
      column: Math.round(size(".reading-document > p").width), text: getComputedStyle(root.querySelector(".reading-document > p")!).fontSize,
      drawing: Math.round(size('figure[data-src="tall.excalidraw"]').width), height: Math.round(size('[data-resource-pixels="tall.excalidraw"]').height),
      code: Math.round(size(".document-code").width), table: Math.round(size(".reading-table").width),
    }
  })
  const standard = { column: 680, text: "15.5px", drawing: 680, height: 480, code: 680, table: 680 }
  await expect.poll(widths).toEqual(standard)
  const settings = async () => {
    await page.getByRole("button", { name: "Look and theme" }).click()
    return page.getByRole("dialog", { name: "Settings" })
  }
  let dialog = await settings()
  for (const name of ["Full-height drawings and diagrams", "Wide drawings and diagrams", "Wide tables", "Wide code blocks"]) await dialog.getByRole("switch", { name, exact: true }).click()
  await dialog.getByRole("combobox", { name: "Text size" }).click()
  await page.getByRole("option", { name: "Large", exact: true }).click()
  const chosen = await widths()
  expect(chosen).toMatchObject({ column: 680, text: "17px", height: 2120 })
  for (const wide of [chosen.drawing, chosen.code, chosen.table]) expect(wide).toBeGreaterThan(900)
  expect(await new AxeBuilder({ page }).include('[role="dialog"]').analyze().then((result) => result.violations)).toEqual([])
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("elaborating.reading.v1")!) as unknown)).toEqual({ width: "standard", textSize: "large", wideMedia: true, wideTables: true, wideCode: true, fullHeightDrawings: true })

  await page.reload()
  await showView(page, "Rendered")
  await expect(note.locator('[data-resource-pixels="tall.excalidraw"] > svg')).toBeAttached({ timeout: 20_000 })
  await expect.poll(widths).toEqual(chosen)
  dialog = await settings()
  await dialog.getByRole("button", { name: "Reset reading defaults" }).click()
  await expect.poll(widths).toEqual(standard)
})

test("the code editor and the drawing canvas take the chosen palette's colours, and the drawing stays unchanged", async ({ page }) => {
  const cherry = palettes.find((palette) => palette.id === "cherry-paper")!.light
  const scene = `${JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} })}\n`
  await page.emulateMedia({ colorScheme: "dark" })
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "note.md", content: "# Note\n\nSome *text*.\n" },
    { op: "put", path: "sketch.excalidraw", content: scene },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/sketch.excalidraw`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  await page.locator(".excalidraw canvas.static:visible").waitFor()

  await page.getByRole("button", { name: "Look and theme" }).click()
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await choosePalette(page, "Cherry Paper")
  await dialog.getByRole("button", { name: "Light", exact: true }).click()
  await page.keyboard.press("Escape")

  // The canvas shows the palette's background (on a desktop it is clear over
  // the window's dotted background, which paints it); the file keeps its own.
  const canvasBackground = () =>
    page.evaluate(() => {
      const hex = (rgb: number[]) => `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`.toUpperCase()
      const canvas = [...document.querySelectorAll<HTMLCanvasElement>(".excalidraw canvas.static")].find((element) => element.width > 0)!
      const [r, g, b, a] = canvas.getContext("2d")!.getImageData(2, 2, 1, 1).data
      if (a > 0) return hex([r, g, b])
      return hex(getComputedStyle(canvas.closest(".wb-native-stage")!).backgroundColor.match(/\d+/g)!.slice(0, 3).map(Number))
    })
  await expect.poll(canvasBackground).toBe(cherry.bg.toUpperCase())
  await expect(page.getByRole("tab", { name: "sketch.excalidraw, unsaved changes" })).toHaveCount(0)
  expect(fake.server.content(id, "sketch.excalidraw")).toBe(scene)

  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await page.getByRole("button", { name: "Source" }).click()
  // The code editor loads after the page: read its colour once it shows the note.
  await expect(page.locator(".monaco-editor:visible .view-lines").first()).toContainText("# Note")
  const editorBackground = () =>
    page.evaluate(() => {
      const [r, g, b] = getComputedStyle(document.querySelector(".monaco-editor .monaco-editor-background")!).backgroundColor.match(/\d+/g)!.map(Number)
      return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`.toUpperCase()
    })
  await expect.poll(editorBackground).toBe(cherry.panel.toUpperCase())
})

test("staying after a cancelled navigation resumes a failed settings download", async ({ page, appErrors }) => {
  appErrors.expect("Settings could not load.")
  await fakeSupabase(page)
  let fail!: () => void
  const blocked = new Promise<void>(resolve => { fail = resolve })
  await page.route("**/assets/SettingsSections-*.js", async route => {
    await blocked
    await route.abort()
  })
  await page.goto(APP_URL)
  const requested = page.waitForRequest(/SettingsSections-.*\.js/)
  await page.getByRole("button", { name: "Settings" }).click()
  await requested
  await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")))
  const failed = page.waitForEvent("requestfailed", request => request.url().includes("SettingsSections-"))
  fail()
  await failed
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await page.keyboard.press("Shift")
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
})
