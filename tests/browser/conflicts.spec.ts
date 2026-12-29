import AxeBuilder from "./axe.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { palettes } from "../../src/features/appearance/palettes.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// A file changed on this device and on the server stops syncing and asks
// which version to keep. Compare shows what differs first: a diff for text,
// pictures for drawings, with the same choices.

const projectUrl = (id: string, file?: string) => new URL(`projects/${id}${file ? `/${file}` : ""}`, APP_URL).href

test.describe.configure({ timeout: 60_000 })

// Each test makes the conflict on purpose: its banner, and the sync status.
test.beforeEach(({ appErrors }) => {
  appErrors.expect("was changed on another device too, so its sync stopped.")
  appErrors.expect("Changed in two places: choose which version to keep")
})

const NOTE = "# Plan\n\nShared line\n"

const SCENE = `${JSON.stringify(
  {
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    elements: [
      {
        id: "box-1", type: "rectangle", x: 0, y: 0, width: 160, height: 80, angle: 0, strokeColor: "#1e1e1e",
        backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
        groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false,
        boundElements: [], updated: 1, link: null, locked: false,
      },
    ],
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  },
  null,
  2,
)}\n`

/** The same drawing as changed on the server: the box moved, and an ellipse added. */
function serverScene(): string {
  const scene = JSON.parse(SCENE)
  const box = scene.elements[0]
  scene.elements = [
    { ...box, x: 60, version: 2, versionNonce: 2 },
    { ...box, id: "oval-1", type: "ellipse", x: 0, y: 160, index: "a1", seed: 2 },
  ]
  return `${JSON.stringify(scene, null, 2)}\n`
}

async function openProject(page: Page, files: Record<string, string>, file: string, phone = false) {
  // A live note takes both changes in, and never asks which version to keep (live-editor.spec.ts).
  const fake = await fakeSupabase(page, { live: false })
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Conflicts")
  for (const [name, content] of Object.entries(files)) await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: name, content }])
  await signedIn(page)
  await page.goto(projectUrl(id, file))
  // On a phone the file opens, rendered, once the project is on the device.
  if (phone) await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Shared line")).toBeVisible({ timeout: 15_000 })
  else await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  return { fake, id }
}

/** Change or delete `path` on the server, as another device would. */
async function changeOnServer(fake: FakeSupabase, id: string, path: string, content: string | null) {
  const version = fake.server.projects.get(id)!.files.get(path)!.version
  await fake.server
    .remote(person.id)
    .saveFiles(id, crypto.randomUUID(), [content === null ? { op: "delete", path, base_version: version } : { op: "put", path, content, base_version: version }])
}

/** Come back online, so sync sends this device's save and finds the conflict. */
async function reconnect(page: Page, fake: FakeSupabase, says = "was changed on another device too") {
  fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(page.getByRole("alert").filter({ hasText: says })).toBeVisible({ timeout: 15_000 })
}

/** Save "My line" as the note's last line on this device, while offline. */
async function saveMyLine(page: Page, fake: FakeSupabase) {
  fake.offline = true
  const editor = page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()
  await expect(editor).toBeVisible()
  const touch = page.getByRole("button", { name: "Edit source", exact: true })
  if (await touch.isVisible()) await touch.click()
  await editor.click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("My line")
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("tab", { name: "a.md, unsaved changes" })).toHaveCount(0)
}

/** What says a file still has two versions: the conflict banner, or the note's own when it changed under an open edit. */
const unsettled = (page: Page) => page.getByRole("alert").filter({ hasText: /was changed on another device too|was changed elsewhere/ })

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).include(".wb-compare").analyze()
  expect(results.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
}

test("Compare shows a note's two versions as a diff, and Keep mine from there resolves it", async ({ page }) => {
  const { fake, id } = await openProject(page, { "a.md": NOTE }, "a.md")
  await saveMyLine(page, fake)
  await changeOnServer(fake, id, "a.md", `${NOTE}Their line\n`)
  await reconnect(page, fake)

  await page.getByRole("button", { name: "Compare" }).click()
  const dialog = page.getByRole("dialog", { name: "Compare a.md" })
  await expect(dialog.locator(".editor.original .view-lines")).toContainText("Their line")
  await expect(dialog.locator(".editor.modified .view-lines")).toContainText("My line")
  await expect(dialog.getByText("On the server", { exact: true })).toBeVisible()
  await expect(dialog.getByText("On this device", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused()
  await expectNoAxeViolations(page)

  await dialog.getByRole("button", { name: "Keep mine" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText("Keeping your version. The other version is in a (other copy).md.")).toBeVisible()
  await expect.poll(() => fake.server.content(id, "a (other copy).md")).toBe(`${NOTE}Their line\n`)
  await expect(page.getByRole("alert").filter({ hasText: "was changed on another device too" })).toHaveCount(0)
  await expect.poll(() => fake.server.content(id, "a.md")).toContain("My line")
  expect(fake.server.content(id, "a.md")).not.toContain("Their line")

  await page.getByRole("button", { name: "Open the copy" }).click()
  await expect(page.getByRole("tab", { name: "a (other copy).md" })).toHaveAttribute("aria-selected", "true")
  await expect(page.locator(".monaco-editor:visible .view-lines").first()).toContainText("Their line")
  await expect(page.getByRole("button", { name: "Open the copy" })).toHaveCount(0)
})

for (const choice of ["Keep theirs", "Keep both"]) {
  test(`${choice} shows the other version in the open note, and the copy holds the edits not saved yet`, async ({ page }) => {
    const { fake, id } = await openProject(page, { "a.md": NOTE }, "a.md")
    await saveMyLine(page, fake)
    await changeOnServer(fake, id, "a.md", `${NOTE}Their line\n`)
    const editor = page.locator(".monaco-editor:visible .view-lines").first()
    await editor.click()
    await page.keyboard.press("ControlOrMeta+End")
    await page.keyboard.type(", and more")
    await reconnect(page, fake)

    await unsettled(page).getByRole("button", { name: choice }).click()
    await expect(page.getByText("Took the other version. Your version is in a (my copy).md.")).toBeVisible()
    await expect(editor).toContainText("Their line")
    await expect(editor).not.toContainText("My line")
    await expect(unsettled(page)).toHaveCount(0)
    await expect(page.getByRole("tab", { name: "a.md", exact: true })).toBeVisible()
    await expect.poll(() => fake.server.content(id, "a (my copy).md")).toBe(`${NOTE}My line`)
    expect(fake.server.content(id, "a.md")).toBe(`${NOTE}Their line\n`)

    await page.getByRole("button", { name: "Open the copy" }).click()
    await expect(page.getByRole("tab", { name: "a (my copy).md, unsaved changes" })).toHaveAttribute("aria-selected", "true")
    await expect(editor).toContainText("My line, and more")
  })
}

test("in Cherry Paper light, the conflict banner has the palette's warning background", async ({ page }) => {
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem("elaborating.appearance.v1", JSON.stringify({ theme: "cherry-paper", mode: "light" }))
  })
  const { fake, id } = await openProject(page, { "a.md": NOTE }, "a.md")
  await saveMyLine(page, fake)
  await changeOnServer(fake, id, "a.md", `${NOTE}Their line\n`)
  await reconnect(page, fake)

  const hex = palettes.find((palette) => palette.id === "cherry-paper")!.light.warnBg
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const banner = page.getByRole("alert").filter({ hasText: "was changed on another device too" })
  await expect(banner).toHaveCSS("background-color", `rgb(${r}, ${g}, ${b})`)
})

test("Compare says so when the server deleted the note, instead of a diff", async ({ page, appErrors }) => {
  const { fake, id } = await openProject(page, { "a.md": NOTE }, "a.md")
  await saveMyLine(page, fake)
  await changeOnServer(fake, id, "a.md", null)
  const says = "a.md was deleted on another device and changed here, so its sync stopped."
  appErrors.expect(says)
  // Until the server's changes are in, right after the save was refused.
  appErrors.expect("a.md was deleted, renamed or moved on another device and changed here, so its sync stopped.")
  await reconnect(page, fake, says)

  await page.getByRole("button", { name: "Compare" }).click()
  const dialog = page.getByRole("dialog", { name: "Compare a.md" })
  await expect(dialog).toContainText("a.md was deleted on another device. Your version is still on this device.")
  await expect(dialog.locator('[data-slot="text-diff"]')).toHaveCount(0)
  await dialog.getByRole("button", { name: "Close" }).click()
  await expect(dialog).toBeHidden()
  // Closing chooses nothing.
  await expect(page.getByRole("alert").filter({ hasText: says })).toBeVisible()
})

test("Compare shows a drawing's two versions as pictures with what changed, and Keep theirs from there resolves it", async ({ page }) => {
  const { fake, id } = await openProject(page, { "sketch.excalidraw": SCENE }, "sketch.excalidraw")
  const canvas = page.locator(".excalidraw canvas").first()
  const status = page.locator(".wb-native-view [aria-live]").first()
  await expect(canvas).toBeVisible()
  fake.offline = true
  const box = (await canvas.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.click(x + 200, y + 100)
  await page.keyboard.press("2")
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 140, y + 90, { steps: 8 })
  await page.mouse.up()
  await expect(status).toContainText("Unsaved changes")
  await page.keyboard.press("ControlOrMeta+s")
  await expect(status).toContainText("Saved sketch.excalidraw.")
  const theirs = serverScene()
  await changeOnServer(fake, id, "sketch.excalidraw", theirs)
  await reconnect(page, fake)

  await page.getByRole("button", { name: "Compare" }).click()
  const dialog = page.getByRole("dialog", { name: "Compare sketch.excalidraw" })
  await expect(dialog.getByRole("img", { name: "The drawing on the server" })).toBeVisible()
  await expect(dialog.getByRole("img", { name: "The drawing on this device" })).toBeVisible()
  // Yours adds the new rectangle, lacks the server's ellipse, and has the box where it was.
  await expect(dialog).toContainText("Compared with the server's copy, yours has 1 element added, 1 removed and 1 changed.")
  await expectNoAxeViolations(page)

  await dialog.getByRole("button", { name: "Keep theirs" }).click()
  await expect(dialog).toBeHidden()
  await expect(status).toContainText("Took the other version. Your version is in sketch (my copy).excalidraw.")
  await expect(page.getByRole("button", { name: "Open the copy" })).toBeVisible()
  await expect(status).toContainText("2 elements")
  await expect(page.getByRole("alert").filter({ hasText: "was changed on another device too" })).toHaveCount(0)
  expect(fake.server.content(id, "sketch.excalidraw")).toBe(theirs)
  await expect.poll(() => JSON.parse(fake.server.content(id, "sketch (my copy).excalidraw") ?? "{}").elements?.length).toBe(2)
})

test("a diagram changed in two places is settled by one choice, with its canvas and layout", async ({ page }) => {
  // The first compile loads D2's engine, 22 MB of WebAssembly.
  test.setTimeout(120_000)
  const { fake, id } = await openProject(page, { "flow.d2": "a -> b\n" }, "flow.d2")
  const files = ["flow.d2", "flow.d2.json", "flow.excalidraw"]
  const status = page.locator(".wb-native-view [aria-live]").first()
  await expect(status).toContainText("Saved flow.d2 and its generated files.", { timeout: 45_000 })
  await expect.poll(() => fake.server.content(id, "flow.excalidraw")).toBeDefined()
  const saved = Object.fromEntries(files.map((path) => [path, fake.server.content(id, path)!]))

  // Beside its canvas, the code redraws as it is typed: all three files change.
  fake.offline = true
  await page.getByRole("button", { name: "Split", exact: true }).click()
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("b -> mine\n")
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible()
  await expect(status).toContainText("8 elements", { timeout: 30_000 })
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
  const theirs: Record<string, string> = { ...saved, "flow.d2": "a -> b\nb -> theirs\n" }
  for (const path of files.slice(1)) theirs[path] = `${saved[path]} `
  for (const path of files) await changeOnServer(fake, id, path, theirs[path])
  await reconnect(page, fake)

  await unsettled(page).getByRole("button", { name: "Keep mine" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  await expect(unsettled(page)).toHaveCount(0)
  await expect.poll(() => fake.server.content(id, "flow.d2")).toBe("a -> b\nb -> mine\n")
  for (const path of files.slice(1)) expect(fake.server.content(id, path), path).not.toBe(theirs[path])
  // One copy of the diagram, whole: its name in the explorer, and its three files.
  const copy = files.map((path) => path.replace("flow", "flow (other copy)"))
  expect(fake.server.paths(id).filter((path) => path.includes("copy")).sort()).toEqual([...copy].sort())
  expect(copy.map((path) => fake.server.content(id, path))).toEqual(files.map((path) => theirs[path]))
  await expect(page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "flow (other copy).d2", exact: true })).toBeVisible()
})

test("a diagram whose shapes were moved on two devices offers the choice, though its code is the same", async ({ page }) => {
  // The first compile loads D2's engine, 22 MB of WebAssembly.
  test.setTimeout(120_000)
  const { fake, id } = await openProject(page, { "flow.d2": "a -> b\n" }, "flow.d2")
  const status = page.locator(".wb-native-view [aria-live]").first()
  await expect(status).toContainText("Saved flow.d2 and its generated files.", { timeout: 45_000 })
  await expect.poll(() => fake.server.content(id, "flow.excalidraw")).toBeDefined()
  const hidden = ["flow.d2.json", "flow.excalidraw"]
  const saved = Object.fromEntries(hidden.map((path) => [path, fake.server.content(id, path)!]))

  fake.offline = true
  // The keyboard goes to the canvas after a click on an empty part of it.
  await page.mouse.click(640, 620)
  await page.keyboard.press("ControlOrMeta+a")
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("ArrowRight")
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible()
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
  const scene = JSON.parse(saved["flow.excalidraw"])
  const theirs: Record<string, string> = {
    "flow.excalidraw": `${JSON.stringify({ ...scene, elements: scene.elements.map((element: { y: number }) => ({ ...element, y: element.y + 40 })) }, null, 2)}\n`,
    "flow.d2.json": `${saved["flow.d2.json"]} `,
  }
  for (const path of hidden) await changeOnServer(fake, id, path, theirs[path])
  await reconnect(page, fake)

  // The code is the same on both sides, so Compare shows the two canvases.
  await unsettled(page).getByRole("button", { name: "Compare" }).click()
  const dialog = page.getByRole("dialog", { name: "Compare flow.d2" })
  await expect(dialog).toContainText("The diagram on the server and on this device.")
  await expect(dialog.getByRole("img", { name: "The drawing on the server" })).toBeVisible()
  await expect(dialog.getByRole("img", { name: "The drawing on this device" })).toBeVisible()
  await expectNoAxeViolations(page)
  await dialog.getByRole("button", { name: "Keep mine" }).click()

  await expect(page.locator(".wb-notice")).toContainText("The other version is in flow (other copy).d2.")
  await expect(unsettled(page)).toHaveCount(0)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  await expect.poll(() => fake.server.content(id, "flow (other copy).excalidraw")).toBe(theirs["flow.excalidraw"])
  expect(fake.server.content(id, "flow (other copy).d2")).toBe("a -> b\n")
  const kept = JSON.parse(fake.server.content(id, "flow.excalidraw")!) as { elements: Array<{ id: string; x: number; y: number }> }
  const before = (scene.elements as typeof kept.elements).find((element) => element.id === kept.elements[0].id)!
  expect(kept.elements[0].x - before.x).toBeGreaterThan(0)
  expect(kept.elements[0].y).toBeCloseTo(before.y)
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("the note comparison fits, in one column, and axe finds nothing in it", async ({ page }) => {
    const { fake, id } = await openProject(page, { "a.md": NOTE }, "a.md", true)
    // A note opens rendered on a phone; the edit goes in its source.
    await showView(page, "Source")
    await saveMyLine(page, fake)
    await changeOnServer(fake, id, "a.md", `${NOTE}Their line\n`)
    await reconnect(page, fake)

    await page.getByRole("button", { name: "Compare" }).click()
    const dialog = page.getByRole("dialog", { name: "Compare a.md" })
    await expect(dialog.getByText("Lines marked − are on the server, and lines marked + are on this device.")).toBeVisible()
    await expect(dialog.locator(".editor.modified")).toContainText("My line")
    await expect(dialog.locator(".editor.modified")).toContainText("Their line")
    await expectNoAxeViolations(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    const box = await dialog.boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true)
  })
})
