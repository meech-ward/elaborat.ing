import { expect, test, type Page } from "./fixtures.ts"
import AxeBuilder from "./axe.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// A drawing or a diagram opens with all of it showing, however big it is: on
// its canvas, and in the viewer a note opens it in. Zooming in from there is
// up to the person, and stays theirs until they ask for Fit.

test.describe.configure({ timeout: 90_000 })

const RED = "#e03131"
const BLUE = "#1971c2"
const box = (id: string, index: string, x: number, y: number, color: string) => ({
  id, type: "rectangle", x, y, width: 240, height: 160, angle: 0, strokeColor: color, backgroundColor: color, fillStyle: "solid",
  strokeWidth: 2, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, index, roundness: null, seed: 7,
  version: 1, versionNonce: 7, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
})
/** A drawing with a red box at its top left corner and a blue one at its bottom right, this far apart. */
const drawing = (width: number, height: number) =>
  `${JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", elements: [box("red", "a0", 0, 0, RED), box("blue", "a1", width - 240, height - 160, BLUE)], appState: { viewBackgroundColor: "#ffffff" }, files: {} }, null, 2)}\n`

async function openFile(page: Page, files: Record<string, string>, path: string) {
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries(files).map(([name, content]) => ({ op: "put" as const, path: name, content })))
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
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

/** Whether both corner boxes show whole, in the part of the canvas a person can see: their own shape, not cut off at an edge. */
async function wholeDrawingShows(page: Page) {
  const area = await page.locator("[data-slot='canvas-controls']").boundingBox()
  const [red, blue] = [await drawn(page, RED), await drawn(page, BLUE)]
  if (!area || !red || !blue) return false
  const whole = (shape: Box) => Math.abs((shape.right - shape.left) / (shape.bottom - shape.top) - 1.5) < 0.15
  return whole(red) && whole(blue) && red.left >= area.x && red.top >= area.y && blue.right <= area.x + area.width && blue.bottom <= area.y + area.height
}

const zoomNow = async (page: Page) =>
  Number(/(\d+)%/.exec((await page.getByRole("button", { name: /^Reset zoom, now \d+%$/ }).getAttribute("aria-label")) ?? "")![1])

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
  await page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "note.md", exact: true }).click()
  await expect(page.locator("[data-testid='drawing-canvas']")).toBeHidden()
  await page.getByRole("tab", { name: "big.excalidraw" }).click()
  await expect(page.locator("[data-testid='drawing-canvas']")).toBeVisible()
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
  await expect(page.locator("[data-testid='drawing-canvas']")).toBeHidden()
  await showView(page, "Canvas")
  await expect.poll(() => zoomNow(page)).toBe(100)
  // Panned right off it, there is nothing to come back to.
  const canvas = (await page.locator("[data-slot='canvas-controls']").boundingBox())!
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  await page.mouse.wheel(9000, 9000)
  await showView(page, "Code")
  await expect(page.locator("[data-testid='drawing-canvas']")).toBeHidden()
  await showView(page, "Canvas")
  await expect.poll(() => zoomNow(page)).toBe(opened)
  await expect.poll(() => wholeDrawingShows(page)).toBe(true)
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

test("a tall drawing opened from a note shows all of it, and Fit width fills the width", async ({ page }) => {
  await openFile(page, { "tall.excalidraw": drawing(600, 2400), "note.mdx": '# Plan\n\n<Drawing src="tall.excalidraw" />\n' }, "note.mdx")
  await page.getByRole("button", { name: "Rendered", exact: true }).click()
  await page.frameLocator('iframe[title="Isolated document preview"]').getByRole("button", { name: "View drawing tall.excalidraw", exact: true }).click({ timeout: 45_000 })
  const viewer = page.getByRole("dialog", { name: "Drawing: tall.excalidraw", exact: true })
  const percent = viewer.getByLabel(/Zoom \d+ percent/)
  const picture = viewer.getByRole("img", { name: "Drawing preview of tall.excalidraw" })
  const canvas = viewer.getByRole("region", { name: "Drawing canvas" })
  const inside = async () => {
    const [shown, room] = [(await picture.boundingBox())!, (await canvas.boundingBox())!]
    return shown.height > 100 && shown.y >= room.y && shown.y + shown.height <= room.y + room.height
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

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("a wide drawing opens with all of it showing, and Fit is in More tools", { tag: "@mobile-parity" }, async ({ page }) => {
    await openFile(page, { "wide.excalidraw": drawing(2400, 900) }, "wide.excalidraw")
    await expect.poll(() => wholeDrawingShows(page), { timeout: 30_000 }).toBe(true)
    // Zoom in with the wheel event a pinch on a trackpad sends. It is sent straight to the canvas: mobile WebKit has no wheel to turn.
    const canvas = page.locator(".excalidraw canvas.interactive")
    for (let step = 0; step < 5; step++) await canvas.dispatchEvent("wheel", { deltaY: -120, ctrlKey: true, clientX: 195, clientY: 420 })
    await expect.poll(() => wholeDrawingShows(page)).toBe(false)
    await page.getByRole("button", { name: "More tools", exact: true }).click()
    await page.getByRole("menuitem", { name: "Fit drawing", exact: true }).click()
    await expect.poll(() => wholeDrawingShows(page)).toBe(true)
  })
})
