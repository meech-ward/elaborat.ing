import { expect, test, type Page } from "./fixtures.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import AxeBuilder from "./axe.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// A drawing or a diagram opens with all of it showing, however big it is: on
// its canvas, and in the viewer a note opens it in. Zooming in from there is
// up to the person, and stays theirs until they ask for Fit. What the canvas
// does by itself, such as going to what an agent drew, is not theirs.

test.describe.configure({ timeout: 90_000 })

const RED = "#e03131"
const BLUE = "#1971c2"
const GREEN = "#2f9e44"
const SOMEONE_ELSE = "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f"
const box = (id: string, index: string, x: number, y: number, color: string) => ({
  id, type: "rectangle", x, y, width: 240, height: 160, angle: 0, strokeColor: color, backgroundColor: color, fillStyle: "solid",
  strokeWidth: 2, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, index, roundness: null, seed: 7,
  version: 1, versionNonce: 7, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
})
const scene = (...elements: ReturnType<typeof box>[]) =>
  `${JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} }, null, 2)}\n`
/** A drawing with a red box at its top left corner and a blue one at its bottom right, this far apart. */
const drawing = (width: number, height: number) => scene(box("red", "a0", 0, 0, RED), box("blue", "a1", width - 240, height - 160, BLUE))

/** Opens a file in the person's own project, or in one shared with them as this role. */
async function openFile(page: Page, files: Record<string, string>, path: string, role?: "viewer" | "commenter") {
  const server = new FakeProjectServer()
  const remote = server.remote(role ? SOMEONE_ELSE : person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries(files).map(([name, content]) => ({ op: "put" as const, path: name, content })))
  if (role) server.share(id, person.id, role)
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  return {
    /** An agent saves the file, and the page hears of it. */
    async agentSaves(content: string) {
      await fake.agentChanges.save(person.id, id, path, content)
      fake.signal(id, server.projects.get(id)!.revision)
    },
  }
}

type Box = { left: number; top: number; right: number; bottom: number }

/** Where the canvas draws a colour, in the window; null while it does not show. */
const drawn = (page: Page, color: string) =>
  page.evaluate((hex): Box | null => {
    const canvas = document.querySelector<HTMLCanvasElement>(".excalidraw canvas.static")
    if (!canvas || canvas.width === 0) return null
    const wanted = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
    const copy = new OffscreenCanvas(canvas.width, canvas.height)
    const context = copy.getContext("2d")!
    context.drawImage(canvas, 0, 0)
    const { data } = context.getImageData(0, 0, copy.width, copy.height)
    let [left, top, right, bottom] = [Infinity, Infinity, -1, -1]
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 250 || wanted.some((value, at) => Math.abs(data[i + at] - value) > 12)) continue
      const x = (i / 4) % copy.width
      const y = Math.floor(i / 4 / copy.width)
      left = Math.min(left, x)
      right = Math.max(right, x + 1)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y + 1)
    }
    if (right < 0) return null
    const place = canvas.getBoundingClientRect()
    const scale = canvas.width / place.width
    return { left: place.left + left / scale, top: place.top + top / scale, right: place.left + right / scale, bottom: place.top + bottom / scale }
  }, color)

/** Whether the boxes in these colours (the two corners) show whole, in the part of the canvas a person can see: their own shape, not cut off at an edge. */
async function wholeDrawingShows(page: Page, colors = [RED, BLUE]) {
  const area = await page.locator("[data-slot='canvas-controls']").boundingBox()
  if (!area) return false
  for (const color of colors) {
    const shape = await drawn(page, color)
    if (!shape || Math.abs((shape.right - shape.left) / (shape.bottom - shape.top) - 1.5) > 0.15) return false
    if (shape.left < area.x || shape.top < area.y || shape.right > area.x + area.width || shape.bottom > area.y + area.height) return false
  }
  return true
}

const zoomNow = async (page: Page) =>
  Number(/(\d+)%/.exec((await page.getByRole("button", { name: /^Reset zoom, now \d+%$/ }).getAttribute("aria-label")) ?? "")![1])
const canvas = (page: Page) => page.locator("[data-testid='drawing-canvas']")
/** A note in front of the drawing, then the drawing again. */
async function lookAtNoteAndBack(page: Page, path: string) {
  await page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "note.md", exact: true }).click()
  await expect(canvas(page)).toBeHidden()
  await page.getByRole("tab", { name: path }).click()
  await expect(canvas(page)).toBeVisible()
}
/** The pinch a trackpad sends, straight to the canvas: mobile WebKit has no wheel to turn. */
async function pinchIn(page: Page, clientX: number, clientY: number) {
  for (let step = 0; step < 5; step++) await page.locator(".excalidraw canvas.interactive").dispatchEvent("wheel", { deltaY: -120, ctrlKey: true, clientX, clientY })
}

test("a drawing far bigger than the canvas opens with all of it showing, and Fit brings that back after zooming", async ({ page }) => {
  await openFile(page, { "big.excalidraw": drawing(5000, 3000), "note.md": "Hello\n" }, "big.excalidraw")
  await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
  const opened = await zoomNow(page)
  expect(opened).toBeLessThan(40)
  const zoomIsland = page.getByRole("group", { name: "Zoom", exact: true })
  expect((await new AxeBuilder({ page }).include('[data-slot="canvas-controls"]').analyze()).violations).toEqual([])

  // It follows the window while nobody has zoomed.
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 1000, height: 600 })
  await expect.poll(() => zoomNow(page)).toBeLessThan(opened)
  await expect.poll(() => wholeDrawingShows(page)).toBe(true)
  await page.setViewportSize(size)
  await expect.poll(() => zoomNow(page)).toBe(opened)

  // A zoom someone chose is still there after they look at another file.
  for (let step = 0; step < 4; step++) await zoomIsland.getByRole("button", { name: "Zoom in", exact: true }).click()
  await expect.poll(() => zoomNow(page)).toBe(opened + 40)
  await expect.poll(() => wholeDrawingShows(page)).toBe(false)
  await lookAtNoteAndBack(page, "big.excalidraw")
  await expect.poll(() => zoomNow(page)).toBe(opened + 40)

  await zoomIsland.getByRole("button", { name: "Fit drawing", exact: true }).click()
  await expect.poll(() => zoomNow(page)).toBe(opened)
  await expect.poll(() => wholeDrawingShows(page)).toBe(true)
  // Its key, on the canvas.
  await zoomIsland.getByRole("button", { name: "Zoom in", exact: true }).click()
  await expect.poll(() => zoomNow(page)).toBe(opened + 10)
  await page.locator(".excalidraw").focus()
  await page.keyboard.press("Shift+Digit1")
  await expect.poll(() => zoomNow(page)).toBe(opened)
  await expect.poll(() => wholeDrawingShows(page)).toBe(true)
  // Looking around changes nothing in the file.
  await expect(page.getByRole("tab", { name: "big.excalidraw" })).not.toHaveAccessibleName(/unsaved/i)
})

test("a view with nothing left in it fits the drawing again when the canvas comes back", async ({ page }) => {
  await openFile(page, { "big.excalidraw": drawing(5000, 3000) }, "big.excalidraw")
  await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
  const opened = await zoomNow(page)
  await page.getByRole("button", { name: /^Reset zoom, now/ }).click()
  await expect.poll(() => zoomNow(page)).toBe(100)
  // At 100% the middle of this drawing is empty, but it is still inside it: that view stays.
  await showView(page, "Code")
  await expect(canvas(page)).toBeHidden()
  await showView(page, "Canvas")
  await expect.poll(() => zoomNow(page)).toBe(100)
  // Panned right off it, there is nothing to come back to.
  const area = (await page.locator("[data-slot='canvas-controls']").boundingBox())!
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
  await page.mouse.wheel(9000, 9000)
  await showView(page, "Code")
  await expect(canvas(page)).toBeHidden()
  await showView(page, "Canvas")
  await expect.poll(() => zoomNow(page)).toBe(opened)
  await expect.poll(() => wholeDrawingShows(page)).toBe(true)
})

test("a drawing that was blank when it opened shows all of what is written into it", async ({ page }) => {
  await openFile(page, { "new.excalidraw": scene() }, "new.excalidraw")
  await expect(page.getByRole("button", { name: "Reset zoom, now 100%" })).toBeVisible({ timeout: 30_000 })
  // Its source is replaced, out of the canvas's sight.
  await showView(page, "Code")
  await expect(canvas(page)).toBeHidden()
  await page.locator(".monaco-editor:visible .view-lines").first().click({ timeout: 45_000 })
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Delete")
  // On one line: the editor indents each line of what is typed.
  await page.keyboard.insertText(JSON.stringify(JSON.parse(drawing(1500, 900))))
  await showView(page, "Canvas")
  await expect.poll(() => wholeDrawingShows(page)).toBe(true)
  expect(await zoomNow(page)).toBeLessThan(70)
})

test("an agent's drawing on a blank canvas shows all of itself", async ({ page }) => {
  const { agentSaves } = await openFile(page, { "new.excalidraw": scene() }, "new.excalidraw")
  await expect(page.getByRole("button", { name: "Reset zoom, now 100%" })).toBeVisible({ timeout: 30_000 })
  await agentSaves(drawing(3000, 1800))
  await expect.poll(() => wholeDrawingShows(page), { timeout: 20_000 }).toBe(true)
  expect(await zoomNow(page)).toBeLessThan(40)
})

test("going to what an agent adds is not the person's own zoom", async ({ page }) => {
  const { agentSaves } = await openFile(page, { "plan.excalidraw": drawing(1200, 700), "note.md": "Hello\n" }, "plan.excalidraw")
  await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
  const more = scene(box("red", "a0", 0, 0, RED), box("blue", "a1", 960, 540, BLUE), box("green", "a2", 2600, 540, GREEN))
  await agentSaves(more)
  // The view goes to the new box, away from the first one.
  await expect.poll(() => wholeDrawingShows(page, [GREEN]), { timeout: 20_000 }).toBe(true)
  expect(await wholeDrawingShows(page, [RED])).toBe(false)
  await lookAtNoteAndBack(page, "plan.excalidraw")
  await expect.poll(() => wholeDrawingShows(page, [RED, BLUE, GREEN])).toBe(true)
})

test("Fit holds when it is pressed while the view goes to what an agent adds", async ({ page }) => {
  const { agentSaves } = await openFile(page, { "plan.excalidraw": drawing(1200, 700) }, "plan.excalidraw")
  await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
  // Presses Fit halfway there: a quarter of a second after the new box's sketch begins.
  const pressed = page.evaluate(() => new Promise<void>((resolve) => {
    new MutationObserver((_records, observer) => {
      if (!document.querySelector("[data-sketch]")) return
      observer.disconnect()
      setTimeout(() => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Fit drawing"]')!.click()
        resolve()
      }, 250)
    }).observe(document.querySelector("[data-slot='canvas-sketch']")!, { childList: true, subtree: true })
  }))
  await agentSaves(scene(box("red", "a0", 0, 0, RED), box("blue", "a1", 960, 540, BLUE), box("green", "a2", 2600, 540, GREEN)))
  await pressed
  await expect(page.locator("[data-sketch]")).toHaveCount(0)
  await expect.poll(() => wholeDrawingShows(page, [RED, BLUE, GREEN])).toBe(true)
})

test("the colour picker keeps its own keys", async ({ page }) => {
  await openFile(page, { "a.excalidraw": drawing(2400, 1400) }, "a.excalidraw")
  await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
  await page.getByRole("group", { name: "Zoom", exact: true }).getByRole("button", { name: "Zoom in", exact: true }).click()
  const zoom = await zoomNow(page)
  await expect.poll(async () => (await drawn(page, BLUE)) !== null).toBe(true)
  const blue = (await drawn(page, BLUE))!
  await page.mouse.click((blue.left + blue.right) / 2, (blue.top + blue.bottom) / 2)
  await page.locator(".excalidraw .active-color").first().click()
  const shade = page.locator(".color-picker-input").first()
  await expect(shade).toHaveValue("1971c2")
  // Its first shade, by the key printed on it.
  await page.keyboard.press("Shift+Digit1")
  await expect(shade).toHaveValue("e7f5ff")
  expect(await zoomNow(page)).toBe(zoom)
})

test("a diagram taller than the canvas opens with all of it showing", async ({ page }) => {
  await openFile(page, { "flow.d2": `${Array.from({ length: 24 }, (_, step) => `step${step + 1}`).join(" -> ")}\n` }, "flow.d2")
  // Laid out from the top down, 24 steps are far taller than the window.
  await expect.poll(() => zoomNow(page), { timeout: 45_000 }).toBeLessThan(40)
  // Its first and last steps: ink near the top and near the bottom of the visible canvas, clear of both edges.
  await expect.poll(async () => {
    const area = (await page.locator("[data-slot='canvas-controls']").boundingBox())!
    const ink = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".excalidraw canvas.static")!
      const copy = new OffscreenCanvas(canvas.width, canvas.height)
      const context = copy.getContext("2d")!
      context.drawImage(canvas, 0, 0)
      const { data } = context.getImageData(0, 0, copy.width, copy.height)
      let [top, bottom] = [Infinity, -1]
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 200 || data[i] + data[i + 1] + data[i + 2] > 600) continue
        const y = Math.floor(i / 4 / copy.width)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
      const place = canvas.getBoundingClientRect()
      return { top: place.top + (top * place.height) / canvas.height, bottom: place.top + (bottom * place.height) / canvas.height }
    })
    const height = area.height
    return ink.top > area.y + 60 && ink.top < area.y + height * 0.2 && ink.bottom < area.y + height - 60 && ink.bottom > area.y + height * 0.8
  }).toBe(true)
})

for (const width of [1280, 820, 390]) test(`the browser drawing viewer shows its file name and Close at the top right at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 })
  await openFile(page, { "plan.excalidraw": drawing(600, 400), "note.mdx": '# Plan\n\n<Drawing src="plan.excalidraw" />\n' }, "note.mdx")
  await showView(page, "Rendered")
  await page.frameLocator('iframe[title="Isolated document preview"]').getByRole("button", { name: "View drawing plan.excalidraw" }).click()
  const viewer = page.getByRole("dialog", { name: "Drawing: plan.excalidraw" })
  const title = viewer.getByRole("heading", { name: "Drawing: plan.excalidraw" })
  const close = viewer.getByRole("button", { name: "Close", exact: true })
  await expect(title).toBeInViewport()
  const bounds = (await viewer.boundingBox())!
  const label = (await title.boundingBox())!
  const button = (await close.boundingBox())!
  expect(label.width).toBeGreaterThan(100)
  expect(label.y - bounds.y).toBeLessThan(56)
  expect(button.y - bounds.y).toBeLessThan(56)
  expect(bounds.x + bounds.width - button.x - button.width).toBeLessThan(24)
  await expect(viewer.getByRole("button", { name: "Viewer actions" })).toHaveCount(0)
  await expect(viewer.getByRole("button", { name: "Fit", exact: true })).toHaveText("Fit")
  if (width === 390) {
    const controls = (await viewer.getByRole("group", { name: "Drawing viewer controls" }).boundingBox())!
    expect(Math.abs(controls.x + controls.width / 2 - width / 2)).toBeLessThan(2)
  }
  await close.click()
  await expect(viewer).toBeHidden()
})

test("a tall drawing opened from a note shows all of it, and Fit width fills the width", async ({ page }) => {
  await openFile(page, { "tall.excalidraw": drawing(600, 2400), "note.mdx": '# Plan\n\n<Drawing src="tall.excalidraw" />\n' }, "note.mdx")
  await page.getByRole("button", { name: "Rendered", exact: true }).click()
  await page.frameLocator('iframe[title="Isolated document preview"]').getByRole("button", { name: "View drawing tall.excalidraw", exact: true }).click({ timeout: 45_000 })
  const viewer = page.getByRole("dialog", { name: "Drawing: tall.excalidraw", exact: true })
  const percent = viewer.getByLabel(/Zoom \d+ percent/)
  const picture = viewer.getByRole("img", { name: "Drawing preview of tall.excalidraw" })
  // All of it, between the title and the controls.
  const inside = async () => {
    const [shown, room, controls] = [(await picture.boundingBox())!, (await viewer.getByRole("region", { name: "Drawing canvas" }).boundingBox())!, (await viewer.getByRole("group", { name: "Drawing viewer controls" }).boundingBox())!]
    return shown.height > 100 && shown.y >= room.y && shown.y + shown.height <= controls.y
  }
  await expect(percent).toHaveText("100%")
  await expect.poll(inside).toBe(true)
  await viewer.getByRole("button", { name: "Fit width", exact: true }).click()
  await expect(percent).not.toHaveText("100%")
  expect(await inside()).toBe(false)
  await viewer.getByRole("button", { name: "Fit", exact: true }).click()
  await expect(percent).toHaveText("100%")
  await expect.poll(inside).toBe(true)
})

test.describe("canvas save state", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("File actions shows the canvas save state, including unsaved edits", async ({ page }) => {
    await openFile(page, { "plan.excalidraw": drawing(1000, 800) }, "plan.excalidraw")
    await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
    const actions = page.getByRole("button", { name: "File actions" })
    const menu = page.getByRole("menu", { name: "File actions" })
    await actions.click()
    await expect(menu.getByRole("status")).toHaveText("Synced")
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await page.mouse.click(195, 420)
    await page.keyboard.press("2")
    await page.mouse.move(130, 330)
    await page.mouse.down()
    await page.mouse.move(210, 430, { steps: 8 })
    await page.mouse.up()
    await expect(page.getByRole("button", { name: "Save, unsaved changes", exact: true })).toBeVisible()
    await actions.click()
    await expect(menu.getByRole("status")).toHaveText("Unsaved")
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("a wide drawing opens with all of it showing, and Fit is in More tools", { tag: "@mobile-parity" }, async ({ page }) => {
    await openFile(page, { "wide.excalidraw": drawing(2400, 900) }, "wide.excalidraw")
    await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
    await pinchIn(page, 195, 420)
    await expect.poll(() => wholeDrawingShows(page)).toBe(false)
    await page.getByRole("button", { name: "More tools", exact: true }).click()
    await page.getByRole("menuitem", { name: "Fit drawing", exact: true }).click()
    await expect.poll(() => wholeDrawingShows(page)).toBe(true)
  })

  test("someone who can only look has the zoom controls, with Fit", async ({ page }) => {
    await openFile(page, { "wide.excalidraw": drawing(2400, 900) }, "wide.excalidraw", "viewer")
    await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
    await pinchIn(page, 60, 200)
    await expect.poll(() => wholeDrawingShows(page)).toBe(false)
    await page.getByRole("button", { name: "Fit drawing", exact: true }).tap()
    await expect.poll(() => wholeDrawingShows(page)).toBe(true)
    expect((await new AxeBuilder({ page }).include('[data-slot="canvas-controls"]').analyze()).violations).toEqual([])
  })

  test("commenting on an element keeps its size, and all of the drawing shows again after", async ({ page }) => {
    await openFile(page, { "tall.excalidraw": drawing(900, 2000) }, "tall.excalidraw", "commenter")
    await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
    const red = (await drawn(page, RED))!
    await page.mouse.click((red.left + red.right) / 2, (red.top + red.bottom) / 2)
    await page.locator('[data-slot="selected-element-comment"]').click()
    const sheet = page.getByRole("dialog", { name: "Comments" })
    await expect(sheet.getByRole("textbox", { name: "New comment" })).toBeFocused()
    // In what is left of the canvas above the sheet, as big as it was.
    await expect.poll(() => wholeDrawingShows(page, [RED])).toBe(true)
    const writing = (await drawn(page, RED))!
    expect(Math.abs(writing.right - writing.left - (red.right - red.left))).toBeLessThanOrEqual(2)
    await sheet.getByRole("textbox", { name: "New comment" }).fill("Looks good")
    await sheet.getByRole("button", { name: "Comment", exact: true }).click()
    await sheet.getByRole("button", { name: /close/i }).first().click()
    await expect(sheet).toBeHidden()
    await expect.poll(() => wholeDrawingShows(page)).toBe(true)
  })
})

for (const touch of [true, false]) test.describe(touch ? "touch canvas" : "desktop canvas", () => {
  test.use({ hasTouch: touch, viewport: { width: touch ? 390 : 1280, height: 844 } })

  test("a generated diagram has navigation and layout controls without a freehand palette", { tag: touch ? "@mobile-parity" : [] }, async ({ page }) => {
    await openFile(page, { "flow.d2": "a -> b\n" }, "flow.d2")
    const controls = page.locator('[data-slot="canvas-controls"]')
    const hand = controls.getByRole("button", { name: "Hand" })
    await expect(hand).toBeVisible({ timeout: 30_000 })
    if (touch) await expect(hand).toHaveAttribute("aria-pressed", "true")
    await expect(controls.getByRole("button", { name: "Select" })).toBeVisible()
    await expect(controls.getByRole("button", { name: /Rectangle|Draw$|Text$/ })).toHaveCount(0)
    await controls.getByRole("button", { name: "More tools" }).click()
    await expect(page.getByRole("menuitem", { name: "Undo" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: /Ellipse|Diamond|Library|Eraser/ })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await showView(page, "Code")
    await expect(controls).toBeHidden()
    await showView(page, "Canvas")
    await expect(hand).toBeVisible()
  })
})

test.describe("touch drawing", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("the first drag pans and More tools can zoom without pinching", { tag: "@mobile-parity" }, async ({ page }) => {
    await openFile(page, { "box.excalidraw": drawing(900, 2000) }, "box.excalidraw")
    await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    await expect(button("Hand")).toHaveAttribute("aria-pressed", "true")
    const red = (await drawn(page, RED))!
    const x = (red.left + red.right) / 2, y = (red.top + red.bottom) / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 32, y + 44, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await drawn(page, RED))!.left).toBeGreaterThan(red.left + 20)
    await expect(page.locator(".wb-native-view [aria-live]").first()).toContainText("Saved")
    const action = async (name: string) => {
      await button("More tools").click()
      await page.getByRole("menuitem", { name, exact: true }).click()
    }
    await action("Fit drawing")
    await expect.poll(() => wholeDrawingShows(page)).toBe(true)
    await action("Zoom in")
    await expect.poll(() => wholeDrawingShows(page)).toBe(false)
    await action("Zoom out")
    await expect.poll(() => wholeDrawingShows(page)).toBe(true)
    await button("Rectangle").click()
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(button("Rectangle")).toHaveAttribute("aria-pressed", "true")
  })

  test("the hand finishes at release when the last movement falls between frames", { tag: "@mobile-parity" }, async ({ page }) => {
    await openFile(page, { "box.excalidraw": drawing(900, 2000) }, "box.excalidraw")
    await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
    await expect(page.getByRole("button", { name: "Hand", exact: true })).toHaveAttribute("aria-pressed", "true")
    const red = (await drawn(page, RED))!
    // Start with a real pointer so the browser can grant pointer capture.
    // Deliver the final move and release together, before another paint.
    await page.locator(".excalidraw canvas.interactive").evaluate(canvas => {
      window.addEventListener("pointerdown", down => {
        const pointer = (type: string, dx: number) => canvas.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, isPrimary: down.isPrimary, pointerType: down.pointerType, pointerId: down.pointerId,
          button: 0, buttons: type === "pointerup" ? 0 : 1,
          clientX: down.clientX + dx, clientY: down.clientY,
        }))
        pointer("pointermove", 4)
        pointer("pointerup", 32)
      }, { once: true })
    })
    await page.mouse.click((red.left + red.right) / 2, (red.top + red.bottom) / 2)
    await expect.poll(async () => Math.abs((await drawn(page, RED))!.left - red.left - 32)).toBeLessThan(2)
    await expect(page.locator(".wb-native-view [aria-live]").first()).toContainText("Saved")
  })
})
