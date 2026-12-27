import { expect, test, type Page } from "./fixtures.ts"
import { caretAfter, file, fileList, fileMenu, frame, isLive, join, liveProject, NOTE, openNote, rendered, save, shared, theyType, type LiveProject } from "./live-notes-support.ts"

// Pictures in a note on live text: in Live they are with everyone as the words
// are, and in the other modes they go with Save.

test.describe.configure({ timeout: 90_000 })
const PATH = "note.mdx"
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64")

async function choose(page: Page, name = "red.png") {
  await frame(page).getByText("First paragraph.").first().click({ button: "right" })
  await frame(page).getByRole("menu", { name: "Insert block" }).getByRole("menuitem", { name: "Image", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Insert image", exact: true })
  await dialog.getByLabel("Upload images", { exact: true }).setInputFiles({ name, mimeType: "image/png", buffer: png })
  await expect(dialog.getByLabel("Image description", { exact: true })).toBeEnabled()
  return dialog
}
async function insert(page: Page, alt: string, name?: string) {
  const dialog = await choose(page, name)
  await dialog.getByLabel("Image description", { exact: true }).fill(alt)
  await dialog.getByRole("button", { name: "Insert image", exact: true }).click()
  await expect(dialog).toBeHidden()
}
const picture = (page: Page, alt: string) => frame(page).getByRole("img", { name: alt, exact: true })
/** Nobody else's picture has the name of one in a live note. */
const RED = /^images\/red-[0-9a-f]{8}\.png$/
const images = ({ fake, id }: LiveProject) => [...fake.server.projects.get(id)!.files.keys()].filter((path) => path.startsWith("images/"))

test("a picture put in a Live note is with everyone at once, where it was put, while others write", async ({ page, browser }) => {
  const project = await liveProject(page, { [PATH]: NOTE })
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  const other = await join(browser, project, PATH)
  const dialog = await choose(page)
  // Others write above the place, and just below it, while the picture is described.
  await theyType(project, PATH, "First", "Above. ")
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Typed below.")
  await expect.poll(() => shared(project, PATH)).toContain("Typed below.")
  await dialog.getByLabel("Image description", { exact: true }).fill("A red pixel")
  await dialog.getByRole("button", { name: "Insert image", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(picture(page, "A red pixel")).toHaveAttribute("src", /^data:image/)
  // Nobody chose Save.
  await expect(picture(other.page, "A red pixel")).toHaveAttribute("src", /^data:image/, { timeout: 20_000 })
  await expect.poll(() => shared(project, PATH)).toMatch(/^# Plan\n\nAbove\. First paragraph\.\n\n!\[A red pixel\]\(images\/red-[0-9a-f]{8}\.png\)\n\n\n\nSecond paragraph\. Typed below\.\n\nThird paragraph\.\n$/)
  expect(images(project)).toEqual([expect.stringMatching(RED)])
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
  // Undo takes the picture out for everyone, and nothing that others wrote.
  await rendered(page).getByText("Third paragraph.").click()
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(() => shared(project, PATH)).toBe("# Plan\n\nAbove. First paragraph.\n\nSecond paragraph. Typed below.\n\nThird paragraph.\n")
  await expect(picture(other.page, "A red pixel")).toHaveCount(0)
  await other.close()
})

// What a browser calls every pasted picture, and a name that two computers give to different ones.
for (const name of ["image.png", "Screenshot.png"]) test(`two people who add a different ${name} at the same moment each have their own`, async ({ page, browser }) => {
  const project = await liveProject(page, { [PATH]: NOTE })
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  const other = await join(browser, project, PATH)
  const mine = await choose(page, name), theirs = await choose(other.page, name)
  await mine.getByLabel("Image description", { exact: true }).fill("Mine")
  await theirs.getByLabel("Image description", { exact: true }).fill("Theirs")
  await Promise.all([mine, theirs].map((dialog) => dialog.getByRole("button", { name: "Insert image", exact: true }).click()))
  for (const on of [page, other.page]) for (const alt of ["Mine", "Theirs"]) await expect(picture(on, alt)).toHaveAttribute("src", /^data:image/, { timeout: 20_000 })
  expect(images(project)).toHaveLength(2)
  const paths = [...shared(project, PATH).matchAll(/\((images\/[^)]+)\)/g)].map((match) => match[1])
  expect(paths.toSorted()).toEqual(images(project).toSorted())
  await other.close()
})

test("a picture in a private draft is this person's until Save, and then everyone's", async ({ page }) => {
  const project = await liveProject(page, { [PATH]: NOTE }, { live: "manual" })
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  await insert(page, "A red pixel")
  await expect(picture(page, "A red pixel")).toHaveAttribute("src", /^data:image/)
  await page.waitForTimeout(3000)
  expect(images(project)).toEqual([])
  expect(shared(project, PATH)).toBe(NOTE)
  await rendered(page).getByText("Third paragraph.").click()
  await save(page)
  await expect.poll(() => shared(project, PATH)).toMatch(/!\[A red pixel\]\(images\/red-[0-9a-f]{8}\.png\)/)
  await expect.poll(() => images(project)).toEqual([expect.stringMatching(RED)])
})

test("a picture the server refuses says so, and takes nothing else out of a Live note", async ({ page, appErrors }) => {
  appErrors.expect("The project owner has reached the 256 MiB image limit")
  const project = await liveProject(page, { [PATH]: NOTE })
  await page.route("**/functions/v1/images**", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 409, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error: "The project owner has reached the 256 MiB image limit, including image history and pending uploads" }) })
    : route.fallback())
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  await insert(page, "A red pixel")
  await expect(page.getByRole("alert").filter({ hasText: "The project owner has reached the 256 MiB image limit" })).toBeVisible({ timeout: 20_000 })
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" Still typed.")
  await theyType(project, PATH, "Third", "Theirs. ")
  await expect.poll(() => shared(project, PATH)).toMatch(/^# Plan\n\nFirst paragraph\.\n\n!\[A red pixel\]\(images\/red-[0-9a-f]{8}\.png\)\n\n\n\nSecond paragraph\. Still typed\.\n\nTheirs\. Third paragraph\.\n$/)
  await expect(rendered(page)).toContainText("Theirs. Third paragraph.")
  await expect(picture(page, "A red pixel")).toHaveAttribute("src", /^data:image/)
  await page.screenshot({ path: test.info().outputPath("refused.png") })
})

test("a picture put in while offline goes out with the words when the network is back", async ({ page }) => {
  const project = await liveProject(page, { [PATH]: NOTE })
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  await insert(page, "Warm up")
  await expect.poll(() => images(project)).toEqual([expect.stringMatching(RED)])
  project.fake.offline = true
  await insert(page, "Away", "away.png")
  await expect(picture(page, "Away")).toHaveAttribute("src", /^data:image/)
  await expect(page.getByText("You are offline. Your changes are kept on this device")).toBeVisible({ timeout: 20_000 })
  project.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect.poll(() => shared(project, PATH), { timeout: 20_000 }).toMatch(/!\[Away\]\(images\/away-[0-9a-f]{8}\.png\)/)
  await expect.poll(() => images(project), { timeout: 20_000 }).toEqual([expect.stringMatching(RED), expect.stringMatching(/^images\/away-/)])
})

/** The image service is out of reach for the first `times` uploads, or as long as `down` says: a gateway answers for it. */
async function unavailable(page: Page, times: number) {
  const seen = { uploads: 0, down: false }
  await page.route("**/functions/v1/images**", (route) => {
    if (route.request().method() !== "POST" || (++seen.uploads > times && !seen.down)) return route.fallback()
    return route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ message: "Service Unavailable" }) })
  })
  return seen
}

test("a picture the server could not take for a moment is with everyone soon, and nobody hears of it", async ({ page, browser }) => {
  const project = await liveProject(page, { [PATH]: NOTE }), seen = await unavailable(page, 1)
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  const other = await join(browser, project, PATH)
  await insert(page, "A red pixel")
  await expect(picture(other.page, "A red pixel")).toHaveAttribute("src", /^data:image/, { timeout: 20_000 })
  expect(seen.uploads).toBe(2)
  await expect(page.getByRole("alert").filter({ hasText: /refused|uploaded/ })).toHaveCount(0)
  await other.close()
})

test("a picture that does not go is named, and goes by itself later, with what waited behind it", async ({ page, appErrors }) => {
  appErrors.expect("is not uploaded yet")
  const project = await liveProject(page, { [PATH]: NOTE, "other.md": "Other\n" })
  const seen = await unavailable(page, 1)
  seen.down = true
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  await insert(page, "A red pixel")
  const waiting = page.getByRole("alert").filter({ hasText: /images\/red-[0-9a-f]{8}\.png is not uploaded yet, because the server did not answer\. It is kept on this device and tried again by itself\./ })
  await expect(waiting).toBeVisible({ timeout: 20_000 })
  await fileMenu(page, "other.md", "Duplicate")
  await expect(fileList(page).getByText("other copy.md")).toBeVisible()
  expect(file(project, "other copy.md")).toBeUndefined()
  seen.down = false
  await expect.poll(() => images(project), { timeout: 70_000 }).toEqual([expect.stringMatching(RED)])
  await expect(waiting).toHaveCount(0)
  await expect.poll(() => file(project, "other copy.md"), { timeout: 20_000 }).toBe("Other\n")
})

test("a pasted picture goes after the block it was pasted in, also when others write above while it is read", async ({ page }) => {
  const project = await liveProject(page, { [PATH]: NOTE })
  await openNote(page, project, PATH, "Rendered")
  await isLive(project, PATH)
  await rendered(page).getByText("Second paragraph.").click()
  await rendered(page).evaluate((editor, bytes) => {
    const file = new File([new Uint8Array(bytes)], "image.png", { type: "image/png" })
    // Reading the picture waits until others have written.
    const read = file.arrayBuffer.bind(file)
    file.arrayBuffer = async () => {
      while (!editor.textContent.includes("New above.")) await new Promise((resolve) => setTimeout(resolve, 20))
      return read()
    }
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [], types: ["Files"], getData: () => "" } })
    window.getSelection()!.anchorNode!.parentElement!.dispatchEvent(event)
  }, [...png])
  await theyType(project, PATH, "First", "New above.\n\nAnd more. ")
  const dialog = page.getByRole("dialog", { name: "Insert image", exact: true })
  await dialog.getByLabel("Image description", { exact: true }).fill("Pasted")
  await dialog.getByRole("button", { name: "Insert image", exact: true }).click()
  await expect(picture(page, "Pasted")).toHaveAttribute("src", /^data:image/)
  await expect.poll(() => shared(project, PATH)).toMatch(/And more\. First paragraph\.\n\nSecond paragraph\.\n\n!\[Pasted\]\(images\/image-[0-9a-f]{8}\.png\)\s+Third paragraph\.\n$/)
})
