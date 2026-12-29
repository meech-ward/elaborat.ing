import AxeBuilder from "./axe.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, session, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL, HARNESS_URL } from "./urls.ts"

test.describe.configure({ timeout: 60_000 })


async function project(fake: FakeSupabase, title: string) {
  const id = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, title)
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "readme.md", content: `# ${title}\n` }])
  return id
}

function category(fake: FakeSupabase, name: string, parent: string | null = null, projects: string[] = []) {
  const id = crypto.randomUUID()
  fake.categories.call(person.id, "create_project_category", { category_id: id, name, parent_id: parent })
  for (const projectId of projects) fake.categories.call(person.id, "set_project_category_membership", { category_id: id, project_id: projectId, included: true })
  return id
}

async function home(page: Page, selection?: string) {
  await page.goto(new URL(selection ? `?category=${encodeURIComponent(selection)}` : "", APP_URL).href)
  await expect(page.getByRole("heading", { name: "Your projects", exact: true })).toBeVisible()
}

const notice = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text })
const card = (page: Page, name: string) => page.getByRole("listitem").filter({ has: page.getByRole("link", { name, exact: true }) })
const trail = (page: Page) => page.getByRole("navigation", { name: "Breadcrumb", exact: true })
const parentOf = (fake: FakeSupabase, id: string) => fake.categories.categories.get(id)!.parent

async function categoryAction(page: Page, name: string, action: string) {
  await page.getByRole("button", { name: `Actions for category ${name}`, exact: true }).click()
  await page.getByRole("menuitem", { name: action, exact: true }).click()
}

async function newCategory(page: Page, name: string, title: string) {
  await page.getByRole("button", { name: "New category", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: title, exact: true })
  await dialog.getByLabel("Category name", { exact: true }).fill(name)
  await dialog.getByRole("button", { name: "Create category", exact: true }).click()
  await expect(dialog).toBeHidden()
}

test("categories go inside each other, and Back and the breadcrumb lead out again", async ({ page }) => {
  const fake = await fakeSupabase(page)
  await signedIn(page)
  await home(page)
  await newCategory(page, "Videos", "New category")
  await page.getByRole("link", { name: "Videos", exact: true }).click()
  await newCategory(page, "Shorts", "New category in Videos")
  await expect(notice(page, "Created Shorts in Videos.")).toBeVisible()
  await page.getByRole("link", { name: "Shorts", exact: true }).click()
  await newCategory(page, "Supabase", "New category in Shorts")
  await page.getByRole("link", { name: "Supabase", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Supabase", exact: true, level: 2 })).toBeVisible()
  await expect(trail(page).getByRole("link")).toHaveText(["Categories", "Videos", "Shorts"])

  // A project made here goes here, not in the categories above.
  await page.getByLabel("New project", { exact: true }).fill("Row level security")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/projects\//)
  const byName = (name: string) => [...fake.categories.categories.values()].find(row => row.name === name)!
  expect(byName("Supabase").projects.size).toBe(1)
  expect(byName("Shorts").projects.size + byName("Videos").projects.size).toBe(0)
  expect([byName("Supabase").parent, byName("Shorts").parent, byName("Videos").parent]).toEqual([byName("Shorts").id, byName("Videos").id, null])

  await page.goBack()
  await expect(page.getByRole("heading", { name: "Supabase", exact: true, level: 2 })).toBeVisible()
  await expect(page.getByRole("link", { name: "Row level security", exact: true })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole("heading", { name: "Shorts", exact: true, level: 2 })).toBeVisible()
  await expect(card(page, "Supabase")).toContainText("1 project")
  await page.goForward()
  await trail(page).getByRole("link", { name: "Videos", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Videos", exact: true, level: 2 })).toBeVisible()
  await expect(card(page, "Shorts")).toContainText("1 category, 1 project")
  await trail(page).getByRole("link", { name: "Categories", exact: true }).click()
  await expect(card(page, "Videos")).toContainText("1 category, 1 project")
  await expect(page.getByRole("link", { name: "Shorts", exact: true })).toHaveCount(0)
})

test("a category counts what is inside it, and its page lists only its own projects", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha"), beta = await project(fake, "Beta"), gamma = await project(fake, "Gamma")
  await project(fake, "Loose")
  const videos = category(fake, "Videos", null, [alpha])
  const shorts = category(fake, "Shorts", videos, [alpha, beta])
  category(fake, "Supabase", shorts, [gamma])
  category(fake, "Talks", videos)
  await signedIn(page)
  await home(page)
  // Alpha is in two of them and counts once.
  await expect(card(page, "Videos")).toContainText("2 categories, 3 projects")
  await expect(card(page, "Uncategorized")).toContainText("1 project")
  await page.getByRole("link", { name: "Videos", exact: true }).click()
  await expect(card(page, "Shorts")).toContainText("1 category, 3 projects")
  await expect(card(page, "Talks")).toContainText("0 projects")
  const own = page.getByRole("list", { name: "Projects", exact: true })
  await expect(own.getByRole("link", { name: "Alpha", exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Beta", exact: true })).toHaveCount(0)
  await expect(page.getByRole("list", { name: "Categories", exact: true }).getByRole("link")).toHaveText(["Shorts", "Talks"])
  // Add projects says which ones are already further in.
  await page.getByRole("button", { name: "Add projects", exact: true }).click()
  const add = page.getByRole("dialog", { name: "Add projects to Videos", exact: true })
  await expect(add.getByRole("checkbox", { name: "Beta (in Shorts)", exact: true })).toBeVisible()
  await expect(add.getByRole("checkbox", { name: "Gamma (in Supabase)", exact: true })).toBeVisible()
  await expect(add.getByRole("checkbox", { name: "Loose", exact: true })).toBeVisible()
  await expect(add.getByRole("checkbox", { name: /^Alpha/ })).toHaveCount(0)
})

test("moving a category takes what is inside it along, and only offers places it can go", async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha")
  const videos = category(fake, "Videos"), shorts = category(fake, "Shorts", videos), inside = category(fake, "Supabase", shorts, [alpha])
  const talks = category(fake, "Talks"), clash = category(fake, "Clash")
  category(fake, "shorts", clash)
  await signedIn(page)
  await home(page, shorts)
  await categoryAction(page, "Shorts", "Move category")
  const move = page.getByRole("dialog", { name: "Move Shorts", exact: true })
  await expect(move.getByRole("radio")).toHaveCount(5)
  // The place it has is chosen and focused, so the arrow keys start from there.
  await expect(move.getByRole("radio", { name: "Videos", exact: true })).toBeChecked()
  await expect(move.getByRole("radio", { name: "Videos", exact: true })).toBeFocused()
  await expect(move.getByRole("radio", { name: /Supabase/ })).toHaveCount(0)
  await expect(move.getByRole("button", { name: "Move category", exact: true })).toBeDisabled()
  // A name already there is refused, and nothing moves.
  appErrors.expect("A category with that name is already there.")
  await move.getByRole("radio", { name: "Clash", exact: true }).check()
  await move.getByRole("button", { name: "Move category", exact: true }).click()
  await expect(move.getByRole("alert")).toHaveText("A category with that name is already there. Rename one of them first.")
  expect(parentOf(fake, shorts)).toBe(videos)
  await move.getByRole("radio", { name: "Talks", exact: true }).check()
  await move.getByRole("button", { name: "Move category", exact: true }).click()
  await expect(move).toBeHidden()
  await expect(notice(page, "Moved Shorts to Talks.")).toBeVisible()
  await expect(trail(page).getByRole("link")).toHaveText(["Categories", "Talks"])
  expect([parentOf(fake, shorts), parentOf(fake, inside)]).toEqual([talks, shorts])
  expect(fake.categories.categories.get(inside)!.projects).toEqual(new Set([alpha]))

  // Back to the top with the keyboard alone.
  await page.getByRole("button", { name: "Actions for category Shorts", exact: true }).press("Enter")
  await page.getByRole("menuitem", { name: "Move category", exact: true }).press("Enter")
  await move.getByRole("radio", { name: "Talks", exact: true }).focus()
  for (let i = 0; i < 10 && !(await move.getByRole("radio", { name: "Top level", exact: true }).isChecked()); i++) await page.keyboard.press("ArrowUp")
  await expect(move.getByRole("radio", { name: "Top level", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(move).toBeHidden()
  await expect(notice(page, "Moved Shorts to the top level.")).toBeVisible()
  await expect(trail(page).getByRole("link")).toHaveText(["Categories"])
  await expect(page.getByRole("heading", { name: "Shorts", exact: true, level: 2 })).toBeFocused()
  expect(parentOf(fake, shorts)).toBeNull()
})

test("categories stop at five levels", async ({ page }) => {
  const fake = await fakeSupabase(page)
  let parent: string | null = null
  const ids: string[] = []
  for (const name of ["One", "Two", "Three", "Four"]) ids.push(parent = category(fake, name, parent))
  const other = category(fake, "Other")
  category(fake, "Held", other)
  await signedIn(page)
  await home(page, ids[3])
  await newCategory(page, "Five", "New category in Four")
  await page.getByRole("link", { name: "Five", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Five", exact: true, level: 2 })).toBeVisible()
  await expect(page.getByRole("button", { name: "Add projects", exact: true })).toBeEnabled()
  await expect(page.getByRole("button", { name: "New category", exact: true })).toHaveCount(0)
  // Other holds one level, so it fits three deep and no further.
  await home(page, other)
  await categoryAction(page, "Other", "Move category")
  const move = page.getByRole("dialog", { name: "Move Other", exact: true })
  await expect(move.getByRole("radio", { name: "Three (in Two, in One)", exact: true })).toBeVisible()
  await expect(move.getByRole("radio", { name: /^F/ })).toHaveCount(0)
  await expect(move).toContainText("Categories go 5 levels deep, so places too far down are not listed.")
})

test("a category with nowhere else to go says so", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const videos = category(fake, "Videos")
  category(fake, "Shorts", videos)
  await signedIn(page)
  await home(page)
  await categoryAction(page, "Videos", "Move category")
  const move = page.getByRole("dialog", { name: "Move Videos", exact: true })
  await expect(move.getByRole("radio")).toHaveCount(1)
  await expect(move.getByRole("radio", { name: "Top level", exact: true })).toBeChecked()
  await expect(move).toContainText("There is no other category to put it in yet.")
  await expect(move.getByRole("button", { name: "Move category", exact: true })).toBeDisabled()
})

test("a project's categories are listed as they sit inside each other, and saving keeps each one", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha")
  const videos = category(fake, "Videos"), shorts = category(fake, "Shorts", videos), first = category(fake, "Supabase", shorts, [alpha])
  const talks = category(fake, "Talks"), second = category(fake, "Supabase", talks)
  await signedIn(page)
  await home(page, "all")
  await page.getByRole("button", { name: "Actions for Alpha", exact: true }).click()
  await page.getByRole("menuitem", { name: "Categories…", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Categories for Alpha", exact: true })
  await expect(dialog.getByRole("checkbox")).toHaveCount(5)
  await expect(dialog.getByRole("checkbox", { name: "Supabase (in Shorts, in Videos)", exact: true })).toBeChecked()
  await expect(dialog.getByRole("checkbox", { name: "Videos", exact: true })).not.toBeChecked()
  const x = async (name: string) => (await dialog.getByRole("checkbox", { name, exact: true }).boundingBox())!.x
  expect(await x("Shorts (in Videos)")).toBeGreaterThan(await x("Videos"))
  expect(await x("Supabase (in Shorts, in Videos)")).toBeGreaterThan(await x("Shorts (in Videos)"))
  expect(await x("Talks")).toBe(await x("Videos"))
  await dialog.getByRole("checkbox", { name: "Supabase (in Talks)", exact: true }).check()
  await dialog.getByRole("button", { name: "Save categories", exact: true }).click()
  await expect(dialog).toBeHidden()
  const holders = [...fake.categories.categories.values()].filter(row => row.projects.has(alpha)).map(row => row.id)
  expect(new Set(holders)).toEqual(new Set([first, second]))
})

test("archiving a category hides what is inside it, and restoring brings back the same ones", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha")
  const videos = category(fake, "Videos"), shorts = category(fake, "Shorts", videos, [alpha]), old = category(fake, "Old", videos)
  category(fake, "Supabase", shorts)
  category(fake, "Talks")
  fake.categories.call(person.id, "set_project_category_archived", { category_id: old, archived: true })
  await signedIn(page)
  await home(page)
  await expect(card(page, "Uncategorized")).toContainText("0 projects")
  await categoryAction(page, "Videos", "Archive category")
  const archive = page.getByRole("dialog", { name: "Archive Videos", exact: true })
  await expect(archive).toContainText("This hides the category and the 2 categories inside it from your home page. Their projects and their sharing stay as they are.")
  await archive.getByRole("button", { name: "Archive category", exact: true }).click()
  await expect(archive).toBeHidden()
  await expect(notice(page, "Archived category Videos and 2 categories inside it.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Videos", exact: true })).toHaveCount(0)
  await expect(card(page, "Uncategorized")).toContainText("1 project")

  // Its own page does not say that it is empty.
  await home(page, videos)
  await expect(page.getByText("This category is archived. Restore it from Archived categories", { exact: false })).toBeVisible()
  await expect(page.getByText("No projects in this category yet.", { exact: false })).toHaveCount(0)

  // The page of one inside it says which to restore.
  await home(page, shorts)
  await expect(page.getByText("This category is inside Videos, which is archived. Restore Videos from Archived categories first.", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Add projects", exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "Archived categories", exact: true }).click()
  const archived = page.getByRole("dialog", { name: "Archived categories", exact: true })
  await expect(archived.getByRole("listitem")).toHaveText(["Videos with 2 inside itRenameRestore"])
  await archived.getByRole("button", { name: "Restore Videos", exact: true }).click()
  // Old was archived by itself before, so it is still archived and can now be restored by itself.
  await expect(archived.getByRole("listitem")).toHaveText(["Old (in Videos)RenameRestore"])
  await archived.getByRole("button", { name: "Close", exact: true }).click()
  await expect(trail(page).getByRole("link")).toHaveText(["Categories", "Videos"])
  // The links lead away from this page, so none of them is marked as the current one.
  await expect(trail(page).locator("[aria-current]")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Alpha", exact: true })).toBeVisible()
  await expect(card(page, "Supabase")).toContainText("0 projects")
})

test("a nested category stays readable offline, with its place", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha")
  const videos = category(fake, "Videos"), shorts = category(fake, "Shorts", videos, [alpha])
  await signedIn(page)
  await page.goto(new URL(`projects/${alpha}`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  await home(page)
  await expect(card(page, "Videos")).toContainText("1 category, 1 project")
  await expect(page.getByRole("button", { name: "New category", exact: true })).toBeEnabled()
  fake.offline = true
  await page.reload()
  await page.getByRole("link", { name: "Videos", exact: true }).click()
  await page.getByRole("link", { name: "Shorts", exact: true }).click()
  await expect(page).toHaveURL(new URL(`?category=${shorts}`, APP_URL).href)
  await expect(trail(page).getByRole("link")).toHaveText(["Categories", "Videos"])
  await expect(page.getByRole("link", { name: "Alpha", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "New category", exact: true })).toBeDisabled()
  await page.getByRole("button", { name: "Actions for category Shorts", exact: true }).click()
  for (const action of ["Rename category", "Move category", "Archive category"])
    await expect(page.getByRole("menuitem", { name: action, exact: true })).toBeDisabled()
})

test("a place changed elsewhere shows without reloading", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const videos = category(fake, "Videos"), talks = category(fake, "Talks"), shorts = category(fake, "Shorts", videos)
  await signedIn(page)
  await home(page, shorts)
  await expect(trail(page).getByRole("link")).toHaveText(["Categories", "Videos"])
  fake.categories.call(person.id, "move_project_category", { category_id: shorts, parent_id: talks })
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(trail(page).getByRole("link")).toHaveText(["Categories", "Talks"])
})

test("categories kept by a version from before nesting are used once and left alone", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha")
  const videos = category(fake, "Videos", null, [alpha])
  await signedIn(page)
  await home(page)
  await expect(card(page, "Videos")).toContainText("1 project")
  // What the earlier version kept: its own key and shape, without parents.
  const kept = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(name => name.startsWith("elaborating:project-categories:v2:"))!
    const record = JSON.parse(localStorage.getItem(key)!) as { categories: Record<string, unknown>[] }
    const earlier = JSON.stringify({ ...record, version: 1, categories: record.categories.map(row => Object.fromEntries(Object.entries(row).filter(([name]) => name !== "parent_id"))) })
    localStorage.removeItem(key)
    localStorage.setItem(key.replace(":v2:", ":v1:"), earlier)
    return { v1: key.replace(":v2:", ":v1:"), v2: key, earlier }
  })
  fake.offline = true
  await page.reload()
  await expect(page.getByRole("link", { name: "Videos", exact: true })).toBeVisible()
  fake.offline = false
  category(fake, "Shorts", videos)
  await page.reload()
  await expect(card(page, "Videos")).toContainText("1 category, 1 project")
  expect(await page.evaluate(({ v1, v2 }) => [localStorage.getItem(v1), localStorage.getItem(v2) !== null], kept)).toEqual([kept.earlier, true])
})

test("five levels fit a phone, with a keyboard and no accessibility violations", { tag: "@mobile-parity" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha")
  const ids: string[] = []
  for (const name of ["Videos for the channel", "Shorts and other vertical clips", "Supabase", "Authentication", "Passkeys"]) ids.push(category(fake, name, ids.at(-1) ?? null))
  fake.categories.call(person.id, "set_project_category_membership", { category_id: ids[4], project_id: alpha, included: true })
  await signedIn(page)
  await home(page, ids[4])
  await expect(trail(page).getByRole("link")).toHaveText(["Categories", "Videos for the channel", "Shorts and other vertical clips", "Supabase", "Authentication"])
  await expect(page.getByRole("link", { name: "Alpha", exact: true })).toBeVisible()
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
  expect(await fits()).toBe(true)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
  await trail(page).getByRole("link", { name: "Supabase", exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { name: "Supabase", exact: true, level: 2 })).toBeVisible()
  await expect(card(page, "Authentication")).toContainText("1 category, 1 project")
  expect(await fits()).toBe(true)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
  await categoryAction(page, "Authentication", "Move category")
  const move = page.getByRole("dialog", { name: "Move Authentication", exact: true })
  await expect(move.getByRole("radio", { name: "Supabase (in Shorts and other vertical clips, in Videos for the channel)", exact: true })).toBeChecked()
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([])
  await page.keyboard.press("Escape")
  await expect(move).toBeHidden()
  await page.goto(new URL("?category=all", APP_URL).href)
  await page.getByRole("button", { name: "Actions for Alpha", exact: true }).click()
  await page.getByRole("menuitem", { name: "Categories…", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Categories for Alpha", exact: true })
  await expect(dialog.getByRole("checkbox")).toHaveCount(5)
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([])
})

test("the chat panel browses categories inside categories and changes none", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const alpha = await project(fake, "Alpha")
  const videos = category(fake, "Videos"), shorts = category(fake, "Shorts", videos, [alpha])
  const origin = new URL(APP_URL).origin
  await page.addInitScript(({ origin, stored }) => {
    if (location.origin === origin) localStorage.setItem("sb-127-auth-token", stored)
  }, { origin, stored: JSON.stringify(session()) })
  await page.goto(HARNESS_URL)
  await page.setContent(`<!doctype html><html lang="en"><head><title>Panel</title></head><body><iframe title="elaborat.ing" id="app" width="420" height="700" src="${new URL(`embed?category=${videos}#pass=${fake.mintPanelPass()}`, APP_URL).href}"></iframe></body></html>`)
  const app = page.frameLocator("#app")
  await expect(app.getByRole("heading", { name: "Videos", exact: true })).toBeVisible()
  await app.getByRole("link", { name: "Shorts", exact: true }).click()
  await expect(app.getByRole("link", { name: "Alpha", exact: true })).toBeVisible()
  await expect(app.getByRole("navigation", { name: "Breadcrumb", exact: true }).getByRole("link")).toHaveText(["Categories", "Videos"])
  await expect(app.getByRole("link", { name: "Open in elaborat.ing", exact: true })).toHaveAttribute("href", new URL(`?category=${shorts}`, APP_URL).href)
  await expect(app.getByRole("button", { name: "New category", exact: true })).toHaveCount(0)
  await expect(app.getByRole("button", { name: /^Actions for category/ })).toHaveCount(0)
  await app.getByRole("navigation", { name: "Breadcrumb", exact: true }).getByRole("link", { name: "Videos", exact: true }).click()
  await expect(app.getByRole("link", { name: "Shorts", exact: true })).toBeVisible()
})
