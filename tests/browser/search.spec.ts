import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"

// Search across projects: Back from a result finds the search as it was left.

test.describe.configure({ timeout: 60_000 })

const field = (page: Page) => page.getByRole("searchbox", { name: "Search projects and documents" })
const documents = (page: Page) => page.getByRole("region", { name: "Matching documents" })

async function openSearch(page: Page) {
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const [notes, tides] = [crypto.randomUUID(), crypto.randomUUID()]
  await remote.createProject(notes, "Field notes")
  await remote.createProject(tides, "Tide research")
  await remote.saveFiles(notes, crypto.randomUUID(), Array.from({ length: 40 }, (_, i) => ({
    op: "put" as const, path: `note-${String(i).padStart(2, "0")}.md`, content: `# Entry ${i}\n`,
  })))
  await signedIn(page)
  await page.goto(new URL("search", APP_URL).href)
  await expect(page.getByRole("region", { name: "Matching projects" }).getByRole("link", { name: "Tide research" })).toBeVisible({ timeout: 15_000 })
  return { notes, tides }
}

for (const { width, phone } of [{ width: 1280, phone: false }, { width: 390, phone: true }]) {
  test.describe(`${width} wide`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: phone })

    test("Back from a result restores the search and its place in the results, and a reload keeps the search", { tag: "@mobile-parity" }, async ({ page }) => {
      await openSearch(page)
      const entries = await page.evaluate(() => history.length)
      await field(page).pressSequentially("note", { delay: 30 })
      const result = documents(page).getByRole("link", { name: /note-25.md/ })
      await expect(result).toBeAttached()
      await expect(page.getByText("Searching…", { exact: true })).toHaveCount(0)
      await expect(page).toHaveURL(new URL("search?q=note", APP_URL).href)
      // Typing changes the entry it is in: Back leaves search rather than undoing letters.
      expect(await page.evaluate(() => history.length)).toBe(entries)

      await result.evaluate((node) => node.scrollIntoView({ block: "center" }))
      const before = await page.evaluate(() => scrollY)
      expect(before).toBeGreaterThan(500)
      await result.click()
      await expect(page.getByRole("tabpanel", { name: "note-25.md" })).toBeVisible({ timeout: 15_000 })
      await page.goBack()
      await expect(field(page)).toHaveValue("note")
      await expect(result).toBeVisible()
      await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(3)
      // The keyboard would cover the results on a phone.
      await expect(field(page)).not.toBeFocused()

      await page.reload()
      await expect(field(page)).toHaveValue("note")
      await expect(result).toBeAttached()
      await page.getByRole("button", { name: "Clear search" }).click()
      await expect(page).toHaveURL(new URL("search", APP_URL).href)
    })
  })
}

test("a link followed before typing pauses is not undone by the search's own address", async ({ page }) => {
  const { tides } = await openSearch(page)
  // The next page's code is slow, so search stays drawn well after the click.
  await page.route("**/assets/*.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    await route.fallback()
  })
  await field(page).fill("tide")
  await page.getByRole("region", { name: "Matching projects" }).getByRole("link", { name: "Tide research" }).click()
  await expect(page.getByRole("navigation", { name: "Workspace files" })).toBeVisible({ timeout: 20_000 })
  await expect(page).toHaveURL(new RegExp(`/projects/${tides}`))
  await page.goBack()
  await expect(field(page)).toHaveValue("tide")

  await field(page).fill("tides")
  await page.getByRole("link", { name: "‹ Home" }).click()
  await expect(page.getByRole("heading", { name: "Your projects" })).toBeVisible({ timeout: 20_000 })
  await expect(page).toHaveURL(APP_URL)
})

for (const width of [1280, 390]) test.describe(`return destinations at ${width}`, () => {
  const phone = width === 390
  test.use({ viewport: { width, height: 844 }, hasTouch: phone })

  test("replacing the result keeps Search as the previous destination", { tag: "@mobile-parity" }, async ({ page }) => {
    await openSearch(page)
    await field(page).fill("note")
    const result = documents(page).getByRole("link", { name: /note-25.md/ })
    await result.evaluate(node => node.scrollIntoView({ block: "center" }))
    const before = await page.evaluate(() => scrollY)
    await result.click()
    await expect(page.getByRole("tabpanel", { name: "note-25.md" })).toBeVisible()
    const entries = await page.evaluate(() => history.length)
    await page.keyboard.press("ControlOrMeta+p")
    const search = page.getByLabel("Search files").first()
    await search.fill("note-19")
    await search.press("Enter")
    await expect(page).toHaveURL(/note-19.md$/)
    await expect(page.getByRole("tabpanel", { name: "note-19.md" })).toBeVisible()
    expect(await page.evaluate(() => history.length)).toBe(entries)
    await page.goBack()
    await expect(field(page)).toHaveValue("note")
    await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(3)
  })

  test("the files panel keeps a project query after a result opens", async ({ page }) => {
    const { notes } = await openSearch(page)
    await page.goto(new URL(`projects/${notes}/note-01.md`, APP_URL).href)
    const back = page.getByRole("button", { name: "Back to files and projects" })
    if (phone) await back.click()
    const search = page.getByRole("searchbox", { name: "Search notes, drawings and diagrams" })
    await search.fill("Entry 25")
    const result = page.getByRole("region", { name: "Search results" }).getByRole("button", { name: /note-25.md/ })
    await result.click()
    await expect(page).toHaveURL(/note-25.md$/)
    if (phone) await back.click()
    await expect(search).toHaveValue("Entry 25")
    await expect(result).toBeVisible()
  })

  test("Back from a project restores its place in the project list", async ({ page }) => {
    const fake = await fakeSupabase(page)
    const remote = fake.server.remote(person.id)
    for (let i = 0; i < 48; ++i) await remote.createProject(crypto.randomUUID(), `Notebook ${i}`)
    await signedIn(page)
    await page.goto(APP_URL)
    const target = page.getByRole("link", { name: /^Notebook / }).last()
    await target.evaluate(node => node.scrollIntoView({ block: "center" }))
    const before = await page.evaluate(() => scrollY)
    expect(before).toBeGreaterThan(0)
    await target.click()
    await expect(page.getByRole("navigation", { name: "Workspace files" }).first()).toBeVisible()
    await page.goBack()
    await expect(target).toBeVisible()
    await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(3)
  })
})

test.describe("phone file list", () => {
  test.use({ viewport: { width: 390, height: 660 }, hasTouch: true })

  test("returning from a file keeps the scrolled list and folder", async ({ page }) => {
    const fake = await fakeSupabase(page)
    const remote = fake.server.remote(person.id)
    const id = crypto.randomUUID()
    await remote.createProject(id, "Reading")
    await remote.saveFiles(id, crypto.randomUUID(), Array.from({ length: 40 }, (_, i) => ({
      op: "put" as const, path: `reading/page-${i}.md`, content: `# Entry ${i}\n`,
    })))
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/reading/page-1.md`, APP_URL).href)
    const back = page.getByRole("button", { name: "Back to files and projects" })
    await back.click()
    const files = page.getByRole("region", { name: "Files and projects" })
    const folder = files.getByRole("button", { name: "reading", exact: true })
    if (await folder.getAttribute("aria-expanded") === "false") await folder.click()
    const entry = files.getByRole("button", { name: "reading/page-30.md", exact: true })
    await entry.evaluate(el => el.scrollIntoView({ block: "center" }))
    const top = (await entry.boundingBox())!.y
    expect(top).toBeLessThan(620)
    await entry.click()
    await expect(page).toHaveURL(/page-30.md$/)
    await back.click()
    await expect(folder).toHaveAttribute("aria-expanded", "true")
    await expect.poll(async () => Math.abs((await entry.boundingBox())!.y - top)).toBeLessThan(3)
  })
})

test.describe("long project search", () => {
  test.use({ viewport: { width: 390, height: 660 }, hasTouch: true })

  test("a late project result reopens at the same scroll position after the search completes", async ({ page }) => {
    const { notes } = await openSearch(page)
    await page.goto(new URL(`projects/${notes}/note-01.md`, APP_URL).href)
    const back = page.getByRole("button", { name: "Back to files and projects" })
    await back.click()
    const search = page.getByRole("searchbox", { name: "Search notes, drawings and diagrams" })
    await search.fill("Entry")
    const result = page.getByRole("region", { name: "Search results" }).getByRole("button", { name: /note-31.md/ })
    await result.evaluate(el => el.scrollIntoView({ block: "center" }))
    const top = (await result.boundingBox())!.y
    expect(top).toBeLessThan(600)
    await result.click()
    await expect(page).toHaveURL(/note-31.md$/)
    await back.click()
    await expect(search).toHaveValue("Entry")
    await expect(result).toBeAttached()
    await expect.poll(async () => Math.abs((await result.boundingBox())!.y - top)).toBeLessThan(3)
  })
})
