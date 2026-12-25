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
