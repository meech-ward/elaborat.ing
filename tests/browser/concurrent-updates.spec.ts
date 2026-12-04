import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

test.describe.configure({ timeout: 60_000 })

const PATH = "reading.md"
const FRAME = 'iframe[title="Isolated document preview"]'
const paragraph = (n: number) => `Passage ${n}. This is a stable place to read while someone else improves another part of the document.`
const NOTE = `# Reading together\n\n${Array.from({ length: 70 }, (_, n) => paragraph(n + 1)).join("\n\n")}\n`
const frame = (page: Page) => page.frameLocator(FRAME)

async function openNote(page: Page, path = PATH, content = NOTE) {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Concurrent updates")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  await showView(page, "Rendered")
  await expect(frame(page).getByText(paragraph(70), { exact: true })).toBeAttached()
  await quiet(fake)
  return { fake, id }
}

async function saveElsewhere(fake: FakeSupabase, id: string, content: string, path = PATH) {
  await fake.agentChanges.save(person.id, id, path, content)
  fake.signal(id, fake.server.projects.get(id)!.revision)
}

/** Watch every painted frame, so a later scroll correction cannot hide a jump. */
async function watchReadingPosition(page: Page, text = paragraph(35)) {
  const anchor = frame(page).getByText(text, { exact: true })
  await anchor.evaluate(element => {
    scrollBy(0, element.getBoundingClientRect().top - 120)
  })
  await expect.poll(() => anchor.evaluate(element => Math.abs(element.getBoundingClientRect().top - 120))).toBeLessThanOrEqual(2)
  await anchor.evaluate((element, text) => {
    const watch = { top: element.getBoundingClientRect().top, samples: [] as number[], missing: 0, stopped: false }
    Object.assign(window, { __readingWatch: watch })
    const sample = () => {
      if (watch.stopped) return
      const current = Array.from(document.querySelectorAll("p")).find(node => node.textContent === text)
      if (current) watch.samples.push(current.getBoundingClientRect().top)
      else watch.missing++
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }, text)
}

async function expectUninterruptedReading(page: Page, focused = false) {
  // Include frames after the authoritative content appears, not just sync completion.
  await expect.poll(() => frame(page).locator("body").evaluate(() => {
    return (window as unknown as { __readingWatch: { samples: number[] } }).__readingWatch.samples.length
  })).toBeGreaterThan(15)
  const observation = await frame(page).locator("body").evaluate(() => {
    const watch = (window as unknown as { __readingWatch: { top: number; samples: number[]; missing: number; stopped: boolean } }).__readingWatch
    watch.stopped = true
    return {
      missing: watch.missing,
      largestJump: Math.max(...watch.samples.map(top => Math.abs(top - watch.top))),
      focused: document.hasFocus() && document.activeElement?.closest('[contenteditable="true"]') !== null,
    }
  })
  expect(observation.missing).toBe(0)
  expect(observation.largestJump).toBeLessThanOrEqual(2)
  expect(observation.focused).toBe(focused)
}

test("incoming edits above the viewport preserve the passage being read @mobile-parity", async ({ page }) => {
  const { fake, id } = await openNote(page)
  const retainedFrame = await page.locator(FRAME).elementHandle()
  await watchReadingPosition(page)
  const addition = "A new introduction supplied by another editor.\n\n".repeat(10)
  const inserted = NOTE.replace("# Reading together\n\n", `# Reading together\n\n${addition}`)
  await saveElsewhere(fake, id, inserted)
  await expect(frame(page).getByText("A new introduction supplied by another editor.", { exact: true })).toHaveCount(10)
  await quiet(fake)
  await expectUninterruptedReading(page)
  expect(await retainedFrame!.evaluate(element => element.isConnected)).toBe(true)

  // Removing the same offscreen material must preserve the same passage too.
  await watchReadingPosition(page)
  await saveElsewhere(fake, id, NOTE)
  await expect(frame(page).getByText("A new introduction supplied by another editor.", { exact: true })).toHaveCount(0)
  await quiet(fake)
  await expectUninterruptedReading(page)
})

test("incoming edits below the viewport do not disturb reading @mobile-parity", async ({ page }) => {
  const { fake, id } = await openNote(page)
  await watchReadingPosition(page)
  const updated = NOTE.replace(paragraph(60), "A revised conclusion that stays below the reader's viewport.")
  await saveElsewhere(fake, id, updated)
  await expect(frame(page).getByText("A revised conclusion that stays below the reader's viewport.", { exact: true })).toBeAttached()
  await quiet(fake)
  await expectUninterruptedReading(page)
})

test("incoming text within the viewport appears without moving its surrounding prose @mobile-parity", async ({ page }) => {
  const { fake, id } = await openNote(page)
  await watchReadingPosition(page)
  const next = "Passage 36 now includes the other editor's correction."
  await saveElsewhere(fake, id, NOTE.replace(paragraph(36), next))
  await expect(frame(page).getByText(next, { exact: true })).toBeVisible()
  await quiet(fake)
  await expectUninterruptedReading(page)
  await expect(page.getByRole("tab", { name: /unsaved changes/ })).toHaveCount(0)
})

test("a caret left above the viewport does not pull a reader away from MDX prose @mobile-parity", async ({ page }) => {
  const path = "reading.mdx"
  const note = NOTE.replace("# Reading together\n\n", '# Reading together\n\n<Note title="Shared context">This component remains above the reading position.</Note>\n\n')
  const { fake, id } = await openNote(page, path, note)
  await expect(frame(page).getByText("This component remains above the reading position.", { exact: true })).toBeVisible()
  // A reader may click in a note and then scroll elsewhere without moving the caret.
  await frame(page).getByText(paragraph(1), { exact: true }).click()
  await watchReadingPosition(page)
  const updated = note.replace(paragraph(5), `${paragraph(5)}\n\n${"New offscreen context.\n\n".repeat(8)}`)
    .replace(paragraph(65), "An independently revised ending.")
  await saveElsewhere(fake, id, updated, path)
  await expect(frame(page).getByText("An independently revised ending.", { exact: true })).toBeAttached()
  await expect(frame(page).getByText("New offscreen context.", { exact: true })).toHaveCount(8)
  await quiet(fake)
  await expectUninterruptedReading(page, true)
  await expect(page.getByRole("tab", { name: /unsaved changes/ })).toHaveCount(0)
  expect(fake.requests.filter(request => request.url().endsWith("/rpc/save_files"))).toHaveLength(0)
})

test("a read-only collaborator keeps their place when the owner updates the note @mobile-parity", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const owner = fake.server.remote("5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f")
  const id = crypto.randomUUID()
  await owner.createProject(id, "Shared reading")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: PATH, content: NOTE }])
  fake.server.share(id, person.id, "viewer")
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${PATH}`, APP_URL).href)
  await showView(page, "Rendered")
  await expect(frame(page).getByRole("textbox", { name: "Rendered document" })).toHaveAttribute("contenteditable", "false")
  await expect(frame(page).getByText(paragraph(70), { exact: true })).toBeAttached()
  await quiet(fake)
  await watchReadingPosition(page)
  const version = fake.server.projects.get(id)!.files.get(PATH)!.version
  const saved = await owner.saveFiles(id, crypto.randomUUID(), [{
    op: "put", path: PATH, base_version: version,
    content: NOTE.replace(paragraph(5), `${paragraph(5)}\n\n${"The owner added context.\n\n".repeat(10)}`),
  }])
  fake.signal(id, saved.project.revision)
  await expect(frame(page).getByText("The owner added context.", { exact: true })).toHaveCount(10)
  await quiet(fake)
  await expectUninterruptedReading(page)
  await expect(frame(page).getByRole("textbox", { name: "Rendered document" })).toHaveAttribute("contenteditable", "false")
  expect(fake.requests.filter(request => request.url().endsWith("/rpc/save_files"))).toHaveLength(0)
})
