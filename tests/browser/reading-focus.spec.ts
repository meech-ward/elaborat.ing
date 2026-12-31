import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { coveredNotice, showView } from "./views.ts"
import { imageDigest, imageObjectKeys } from "../../src/features/images/types.ts"
import { persistentImageTest } from "./persistent-image-context.ts"

test.describe.configure({ timeout: 60_000 })

const preview = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]')
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })

async function open(page: Page, path = "read.md", live?: boolean | "manual") {
  const fake = await fakeSupabase(page, { live })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  const content = path.endsWith(".md")
    ? "# Reading\n\n" + Array.from({ length: 90 }, (_, i) => `Line ${i} of this long document.\n\n`).join("")
    : path.endsWith(".d2") ? "a -> b\n" : JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} })
  await remote.createProject(id, "Reading")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  await expect(button(page, "File actions").first()).toBeVisible({ timeout: 20_000 })
  return { fake, id }
}

for (const width of [1280, 390]) test(`browser text size scales the note and headings at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 })
  await open(page)
  if (width > 650) await button(page, "Rendered").click()
  const frame = preview(page)
  const heading = frame.getByRole("heading", { name: "Reading" })
  await expect(heading).toBeVisible()
  const sizes = () => heading.evaluate(el => [el, el.nextElementSibling!].map(node => parseFloat(getComputedStyle(node).fontSize)))
  const before = await sizes()
  await frame.locator("html").evaluate(el => { el.style.fontSize = "200%" })
  expect(await sizes()).toEqual(before.map(size => size * 2))
})

test.describe("compact reading", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("scrolling moves content behind the header and typing leaves full screen", { tag: "@mobile-parity" }, async ({ page }) => {
    await open(page)
    const frame = preview(page)
    const heading = frame.getByRole("heading", { name: "Reading" })
    await expect(heading).toBeVisible()
    const scroll = (y: number) => heading.evaluate((el, top) => el.ownerDocument.defaultView!.scrollTo(0, top), y)
    const actions = button(page, "File actions")
    const insert = frame.getByRole("button", { name: "+ Insert block" })
    await scroll(1100)
    await expect(actions).toBeHidden()
    await expect(insert).toBeVisible()
    await scroll(650)
    await expect(actions).toBeVisible()
    const position = await heading.boundingBox()
    const enter = button(page, "Full screen")
    const bounds = await enter.boundingBox()
    await enter.click()
    const exit = button(page, "Exit full screen")
    await expect(exit).toBeVisible()
    expect(await exit.boundingBox()).toEqual(bounds)
    await expect(page.getByRole("button")).toHaveCount(1)
    await expect(insert).toBeHidden()
    await exit.click()
    await expect(actions).toBeVisible()
    expect(Math.abs((await heading.boundingBox())!.y - position!.y)).toBeLessThan(3)
    await scroll(0)
    await enter.click()
    await heading.tap()
    await page.keyboard.type("Z")
    await expect(actions).toBeVisible()
    await expect(heading).toContainText("Z")
    await actions.click()
    await page.getByRole("menuitemradio", { name: "Source" }).click()
    const source = page.locator(".cm-scroller")
    // Caret reveals can scroll too. Start the gesture before moving the scroller.
    await source.locator(".cm-content").dispatchEvent("touchstart")
    await source.evaluate(el => el.scrollTop = 800)
    await expect(actions).toBeHidden()
    await source.locator(".cm-content").dispatchEvent("touchstart")
    await source.evaluate(el => el.scrollTop = 0)
    await expect(actions).toBeVisible()
    await enter.click()
    await expect(page.getByRole("toolbar", { name: "Source tools" })).toBeHidden()
    await exit.click()
    if (await page.locator("html[data-mobile-workbench]").count()) {
      // Installed editors expose formatting on touch, without an Edit step.
      await expect(actions).toBeVisible()
      await source.locator(".cm-line").first().tap()
    }
    await expect(page.getByRole("toolbar", { name: "Source tools" })).toBeVisible()
  })

  test("the phone browser keeps Source history buttons finger-sized after More tools", async ({ page }) => {
    await open(page)
    await button(page, "File actions").click()
    await page.getByRole("menuitemradio", { name: "Source" }).click()
    await button(page, "More tools").click()
    const history = page.getByRole("group", { name: "Source history" })
    await expect(history).toBeVisible()
    for (const name of ["Undo", "Redo", "Hide keyboard"]) {
      const control = history.getByRole("button", { name, exact: true })
      await expect(control).toBeInViewport({ ratio: 1 })
      await control.tap({ trial: true })
      const box = (await control.boundingBox())!
      expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44)
    }
  })

  test("Source's line numbers stand beside their lines", { tag: "@mobile-parity" }, async ({ page }) => {
    await open(page)
    await button(page, "File actions").click()
    await page.getByRole("menuitemradio", { name: "Source" }).click()
    const scroller = page.locator(".cm-scroller")
    // How far the number of a line is from its line, first as opened, then after scrolling.
    const apart = (text: string, number: string) => scroller.evaluate((el, [text, number]) => {
      const line = [...el.querySelectorAll(".cm-line")].find(({ textContent }) => textContent === text)
      const marker = [...el.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].find(({ textContent }) => textContent === number)
      return line && marker ? Math.round(Math.abs(line.getBoundingClientRect().top - marker.getBoundingClientRect().top)) : null
    }, [text, number])
    await expect.poll(() => apart("# Reading", "1")).toBe(0)
    await scroller.evaluate(el => { el.scrollTop = 1500 })
    await expect.poll(() => apart("Line 30 of this long document.", "63")).toBe(0)
  })

  test("a notice about the note stands clear of the header, which stays with it", { tag: "@mobile-parity" }, async ({ page, appErrors }) => {
    appErrors.expect("read.md was changed elsewhere while you were editing.")
    const { fake, id } = await open(page, "read.md", false)
    const heading = preview(page).getByRole("heading", { name: "Reading" })
    await expect(heading).toBeVisible()
    const top = async () => (await heading.boundingBox())!.y
    const opened = await top()
    await heading.tap()
    await page.keyboard.type("Z")
    await expect(heading).toContainText("Z")
    await fake.agentChanges.save(person.id, id, "read.md", "# Theirs\n")
    fake.signal(id, fake.server.projects.get(id)!.revision)
    const keep = button(page, "Keep editing mine")
    await expect(keep).toBeVisible()
    for (const view of ["Source", "Rendered"]) {
      await showView(page, view)
      for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport)
        await expect.poll(() => coveredNotice(page), `${view} at ${viewport.width}`).toBe(0)
      }
    }
    await heading.evaluate(el => el.ownerDocument.defaultView!.scrollTo(0, 1100))
    await expect.poll(top).toBeLessThan(0)
    await expect(button(page, "File actions")).toBeVisible()
    await button(page, "Full screen").click()
    await expect(button(page, "Exit full screen")).toBeVisible()
    if (await page.locator("html[data-mobile-workbench]").count()) {
      await expect(keep).toBeHidden()
      await expect(page.getByRole("button")).toHaveCount(1)
    } else await expect.poll(() => coveredNotice(page)).toBe(0)
    await button(page, "Exit full screen").click()
    await expect.poll(() => coveredNotice(page)).toBe(0)
    await keep.click()
    await expect(keep).toHaveCount(0)
    // Without the notice the note has its old place again. The scroll is part of
    // what is tried again: a resize in the same frame puts the reader back.
    await expect.poll(async () => {
      await heading.evaluate(el => el.ownerDocument.defaultView!.scrollTo(0, 0))
      return Math.abs(await top() - opened)
    }).toBeLessThan(2)
  })

  test("suggestions stand clear of the header", async ({ page }) => {
    await open(page)
    await expect(preview(page).getByRole("heading", { name: "Reading" })).toBeVisible()
    await button(page, "File actions").click()
    await page.getByRole("menuitem", { name: "Suggest changes" }).click()
    await expect(page.locator(".local-suggestions")).toBeVisible()
    for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport)
      await expect.poll(() => coveredNotice(page), `at ${viewport.width}`).toBe(0)
    }
  })

  test("what the rendered view says itself stands clear of the header", async ({ page, appErrors }) => {
    appErrors.expect("Invalid or reserved component import name")
    const fake = await fakeSupabase(page)
    const id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Components")
    await remote.saveFiles(id, crypto.randomUUID(), [
      { op: "put", path: "ui/card.mdx", content: "export const Card = ({ title }) => <h3>{title}</h3>\n" },
      { op: "put", path: "a.mdx", content: 'import { Card } from "workspace:ui/card.mdx"\n\n# Plan\n\n<Card title="Launch" />\n' },
    ])
    let load = () => {}
    const held = new Promise<void>(resolve => { load = resolve })
    await page.route(/\/assets\/RenderedEditor-[\w-]+\.js$/, route => held.then(() => route.continue()).catch(() => {}))
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
    // First that it is loading, just below the header, then its error.
    const loading = page.getByRole("progressbar", { name: "Loading the rendered note" })
    await expect(loading).toBeVisible({ timeout: 20_000 })
    const header = page.locator('[data-slot="phone-header"]:visible')
    await expect.poll(async () => Math.round((await loading.boundingBox())!.y - (await header.boundingBox())!.height)).toBeGreaterThanOrEqual(0)
    load()
    await expect(page.getByRole("alert").filter({ hasText: "Invalid or reserved component import name" })).toBeVisible()
    await expect.poll(() => coveredNotice(page)).toBe(0)
  })

  test("Back exits full screen before leaving the project", async ({ page }) => {
    const fake = await fakeSupabase(page)
    const id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Sketch")
    await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "map.d2", content: "a -> b\n" }])
    await signedIn(page)
    await page.goto(new URL("search", APP_URL).href)
    await page.getByRole("searchbox").fill("map")
    await page.getByRole("link", { name: /map.d2/ }).click()
    // Initial generation saves the diagram and guards against leaving until it finishes.
    await expect(page.locator(".excalidraw canvas").first()).toBeVisible({ timeout: 30_000 })
    await button(page, "Full screen").click()
    await expect(button(page, "Exit full screen")).toBeVisible()
    await page.goBack()
    await expect(button(page, "Full screen")).toBeVisible()
    await expect(page).toHaveURL(/map\.d2$/)
    await page.goBack()
    await expect(page.getByRole("searchbox")).toHaveValue("map")
  })

  for (const path of ["box.excalidraw", "flow.d2"]) test(`only Exit remains over ${path}, including landscape`, { tag: "@mobile-parity" }, async ({ page }) => {
    await open(page, path)
    const canvas = page.locator(".excalidraw canvas").first()
    await expect(canvas).toBeVisible({ timeout: 30_000 })
    if (path.endsWith(".excalidraw")) {
      // A selected shape brings actions of its own.
      await button(page, "Rectangle").click()
      await page.mouse.move(120, 300)
      await page.mouse.down()
      await page.mouse.move(240, 380, { steps: 5 })
      await page.mouse.up()
      await expect(page.locator(".App-bottom-bar")).toBeVisible()
    }
    // Its buttons float over the canvas, with no band behind them.
    await expect(page.locator('[data-slot="phone-header"]:visible')).toHaveCSS("background-image", "none")
    const enter = button(page, "Full screen")
    const exit = button(page, "Exit full screen")
    const bounds = await enter.boundingBox()
    const area = page.locator('[data-slot="canvas-controls"]')
    const viewport = await area.boundingBox()
    const count = await page.getByRole("button").count()
    const length = await page.evaluate(() => history.length)
    await enter.click()
    await expect(exit).toBeVisible()
    expect(await exit.boundingBox()).toEqual(bounds)
    await expect(page.getByRole("button")).toHaveCount(1)
    expect(await area.boundingBox()).toEqual(viewport)
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(page.getByRole("button")).toHaveCount(1)
    await expect(canvas).toBeVisible()
    expect(await page.evaluate(() => history.length)).toBe(length)
    await exit.click()
    await expect(enter).toBeVisible()
    // More tools fit on the wide island. Compare counts at the same width.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole("button")).toHaveCount(count)
  })
})

test.describe("other files on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  for (const path of ["box.excalidraw", "flow.d2"]) test(`the code of ${path} starts below Exit`, async ({ page }) => {
    await open(page, path)
    await expect(page.locator(".excalidraw canvas").first()).toBeVisible({ timeout: 30_000 })
    await showView(page, "Code")
    await button(page, "Full screen").click()
    const exit = await button(page, "Exit full screen").boundingBox()
    const line = page.locator(".touch-source:visible .cm-line").first()
    await expect.poll(async () => (await line.boundingBox())!.y).toBeGreaterThanOrEqual(exit!.y + exit!.height)
  })

  persistentImageTest("an image's actions stand clear of the header, and full screen shows the image alone", { tag: "@mobile-parity" }, async ({ page }) => {
    const fake = await fakeSupabase(page)
    const id = crypto.randomUUID(), assetId = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64")
    await remote.createProject(id, "Images")
    const asset = await remote.uploadImage!(id, {
      id: assetId, ...imageObjectKeys(id, assetId), media_type: "image/png", width: 1, height: 1, byte_length: bytes.length,
      sha256: await imageDigest(new Uint8Array(bytes)), preview_type: "image/png", preview_byte_length: bytes.length, preview_width: 1, preview_height: 1,
    }, new Blob([new Uint8Array(bytes)], { type: "image/png" }))
    await remote.saveFiles(id, crypto.randomUUID(), [{ op: "asset", path: "photo.png", asset_id: asset.id }])
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/photo.png`, APP_URL).href)
    const image = page.getByRole("img", { name: "photo.png", exact: true })
    await expect(image).toBeVisible({ timeout: 20_000 })
    for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport)
      // A click only lands when nothing lies over the button's middle.
      for (const name of ["Enlarge", "Download image"]) await button(page, name).click({ trial: true, timeout: 5000 })
      const header = (await page.locator('[data-slot="phone-header"]:visible').boundingBox())!
      expect((await button(page, "Download image").boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height)
    }
    await button(page, "Full screen").click()
    await expect(page.getByRole("button")).toHaveCount(1)
    await expect(image).toBeVisible()
    await button(page, "Exit full screen").click()
    await expect(button(page, "Download image")).toBeVisible()
  })
})

test.describe("selected text in compact full screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("a pending comment action stays out of full screen", async ({ page }) => {
    await open(page)
    const paragraph = preview(page).locator("p").nth(3)
    await paragraph.click({ clickCount: 3 })
    await expect(button(page, "Comment")).toBeVisible()
    await button(page, "Full screen").click()
    await expect(button(page, "Exit full screen")).toBeVisible()
    await expect(page.getByRole("button")).toHaveCount(1)
    await page.keyboard.press("Escape")
    await expect(button(page, "File actions")).toBeVisible()
  })
})

test.describe("small phone with unsaved text", () => {
  test.use({ viewport: { width: 320, height: 660 }, hasTouch: true })

  test("the save status fits beside the full screen control", { tag: "@ordinary-editor" }, async ({ page }) => {
    await open(page)
    await preview(page).getByRole("heading", { name: "Reading" }).tap()
    await page.keyboard.type("Draft")
    const header = page.locator('[data-slot="phone-header"]:visible')
    const status = header.getByRole("status")
    await expect(status).toHaveText("Unsaved")
    await expect(button(page, "Save, unsaved changes")).toBeVisible()
    expect(await status.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    const save = (await button(page, "Save, unsaved changes").boundingBox())!
    const focus = (await button(page, "Full screen").boundingBox())!
    expect(save.x + save.width).toBeLessThan(focus.x)
    expect(focus.x + focus.width).toBeLessThanOrEqual(320)
  })

  for (const mode of ["manual", true] as const)
    test(`the ${mode === true ? "live" : "private"} status also fits beside full screen`, async ({ page }) => {
      await open(page, "read.md", mode)
      const header = page.locator('[data-slot="phone-header"]:visible')
      const status = header.locator("[data-live-word]")
      await expect(status).toBeVisible()
      await preview(page).getByRole("heading", { name: "Reading" }).tap()
      await page.keyboard.type("Draft")
      await expect(status).toHaveText(mode === true ? "Live" : "Private draft")
      expect(await status.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth > 0)).toBe(true)
      const focus = (await button(page, "Full screen").boundingBox())!
      const save = button(page, "Save, unsaved changes")
      if (mode === "manual") {
        await expect(save).toBeVisible()
        const box = (await save.boundingBox())!
        expect(box.x + box.width).toBeLessThan(focus.x)
      } else await expect(save).toHaveCount(0)
      expect(focus.x + focus.width).toBeLessThanOrEqual(320)
      await button(page, "Full screen").tap()
      await expect(button(page, "Exit full screen")).toBeVisible()
      await expect(header).toHaveCount(0)
    })
})

test("the phone file menu fits as live actions arrive and the viewport shrinks", { tag: "@mobile-parity" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, "read.md", true)
  await button(page, "File actions").click()
  const menu = page.getByRole("menu", { name: "File actions" })
  await expect(menu).toBeVisible()
  await expect(page.locator("[data-live-word]:visible").first()).toBeVisible()
  await page.setViewportSize({ width: 320, height: 490 })
  await expect.poll(async () => {
    const box = await menu.boundingBox()
    return !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 320 && box.y + box.height <= 490
  }).toBe(true)
  await menu.getByRole("menuitemradio", { name: "Source", exact: true }).click()
  await expect(menu).toHaveCount(0)
  await expect(page.locator(".touch-source:visible, .monaco-editor:visible").first()).toBeVisible()
})

test.describe("compact keyboard navigation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("Escape reveals the reading controls without moving the page or taking focus", async ({ page }) => {
    await open(page)
    const heading = preview(page).getByRole("heading", { name: "Reading" })
    await expect(heading).toBeVisible()
    await page.locator('iframe[title="Isolated document preview"]').hover()
    await page.mouse.wheel(0, 1100)
    const actions = button(page, "File actions")
    await expect(actions).toBeHidden()
    const top = await heading.evaluate(el => el.ownerDocument.defaultView!.scrollY)
    expect(top).toBeGreaterThan(300)
    await page.keyboard.press("Escape")
    await expect(actions).toBeVisible()
    await expect(actions).not.toBeFocused()
    expect(await heading.evaluate(el => el.ownerDocument.defaultView!.scrollY)).toBe(top)
  })
})
