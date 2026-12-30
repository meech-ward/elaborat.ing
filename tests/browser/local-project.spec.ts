import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, liveEverywhere, person, quiet, type FakeSupabase } from "./fake-supabase.ts"
import { showView } from "./views.ts"
import { press } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"

// Without an account: one local project kept in this browser, what needs an
// account shown locked, and on signing in the local project moves to the
// account, against the stand-in Supabase.

test.describe.configure({ timeout: 60_000 })

const editorText = (page: Page) => page.locator(".monaco-editor:visible .view-lines").first()
const creates = (fake: FakeSupabase) => fake.requests.filter((request) => new URL(request.url()).pathname.endsWith("/rpc/create_project")).length

async function startWriting(page: Page) {
  await page.goto(APP_URL)
  await expect(page.getByText("saved in this browser only")).toBeVisible()
  await page.getByRole("banner").getByRole("link", { name: "Start writing" }).click()
  await expect(page.getByRole("heading", { level: 1, name: "Local project" })).toBeVisible({ timeout: 15_000 })
}

/** Make a note named `name` holding `text`, and save it. */
async function writeNote(page: Page, name: string, text: string) {
  // From the New file menu: the local project starts with the welcome note, so it is not empty.
  await page.getByRole("button", { name: "New file" }).click()
  await page.getByRole("menuitem", { name: "New note", exact: true }).click()
  await expect(page.getByRole("textbox", { name: /^Name of the new note in / })).toBeFocused()
  await page.keyboard.type(name)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("tab", { name: `${name}.mdx`, exact: true })).toBeVisible()
  await editorText(page).click()
  await page.keyboard.type(text)
  // Saved only once the tab has shown the change and then lost its mark.
  const unsaved = page.getByRole("tab", { name: `${name}.mdx, unsaved changes`, exact: true })
  await expect(unsaved).toBeVisible()
  await page.keyboard.press("ControlOrMeta+s")
  await expect(unsaved).toHaveCount(0)
}

async function signIn(page: Page) {
  await page.goto(new URL("sign-in", APP_URL).href)
  await page.getByRole("button", { name: "Use a password instead" }).click()
  await page.getByLabel("Email", { exact: true }).fill(person.email)
  await page.getByLabel("Password", { exact: true }).fill("a password")
  await page.getByRole("button", { name: "Sign in" }).click()
}

test("without an account, the local project keeps a note across a reload, and what needs an account says sign up", async ({ page }) => {
  const fake = await fakeSupabase(page)
  await startWriting(page)
  await expect(page.getByRole("status").filter({ hasText: "Saved in this browser" }).first()).toBeVisible()
  await expect(page.getByRole("link", { name: "Sign up to create projects" })).toHaveAttribute("href", "/sign-up")
  await expect(page.getByRole("link", { name: "Sign up to share" })).toHaveAttribute("href", "/sign-up")
  await expect(page.getByRole("link", { name: "Sign up to connect agents" })).toHaveAttribute("href", "/sign-up")

  await writeNote(page, "ideas", "Kept in this browser.")
  await page.reload()
  await expect(page.getByRole("tab", { name: "ideas.mdx" })).toBeVisible({ timeout: 15_000 })
  await expect(editorText(page)).toContainText("Kept in this browser.")
  expect(creates(fake)).toBe(0)

  // Comments need an account too.
  await page.getByRole("button", { name: "Comments", exact: true }).click()
  await expect(page.getByRole("complementary", { name: "Comments" }).getByRole("link", { name: "Sign up to comment" })).toHaveAttribute("href", "/sign-up")
})

// A link to another page leaves the local project on screen until that
// page's code has arrived (routes/__root.tsx), never a request to sign in in
// its place. The test holds the sign-up page's code, and stops the page's
// clock to look at the moment before the loading state shows.
test("following a link away leaves the local project on screen while the next page loads, with no request to sign in", async ({ page }) => {
  await fakeSupabase(page)
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/sign-up-[\w-]+\.js$/, async (route) => {
    await released
    await route.continue()
  })
  await page.clock.install()
  await startWriting(page)

  // The clock runs until the pause reaches the page, and pauseAt refuses a
  // time the clock has passed, as a second ahead could be on a busy machine.
  // An hour ahead of the page's own time, it cannot be: the test times out
  // after a minute.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60 * 60_000))
  await page.getByRole("link", { name: "Sign up to share" }).click()
  await expect(page).toHaveURL(new URL("sign-up", APP_URL).href)
  await expect(page.getByRole("heading", { level: 1, name: "Local project" })).toBeVisible()
  await expect(page.getByText("Sign in to open this project.")).toHaveCount(0)

  release()
  await page.clock.resume()
  await expect(page.getByRole("heading", { level: 1, name: "Sign up" })).toBeVisible()
})

test("signing in uploads the local project once, as Local project, and opens it", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const earlier = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(earlier, "Earlier")
  await startWriting(page)
  const localId = new URL(page.url()).pathname.split("/")[2]
  await writeNote(page, "ideas", "Written before signing up.")

  await signIn(page)
  // A new project, not the local one; the page may already have opened a file,
  // so the URL can end in its path.
  const projectId = (url: URL) => /^\/projects\/([0-9a-f-]{36})(\/|$)/.exec(url.pathname)?.[1]
  await expect(page).toHaveURL((url) => projectId(url) !== undefined && projectId(url) !== localId)
  const id = projectId(new URL(page.url())) ?? ""
  await expect(page.getByRole("heading", { level: 1, name: "Local project" })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => fake.server.content(id, "ideas.mdx"), { timeout: 30_000 }).toBe("Written before signing up.")
  expect(fake.server.projects.get(id)?.title).toBe("Local project")

  await page.goto(APP_URL)
  await expect(page.getByRole("link", { name: "Local project" })).toHaveCount(1)
  await expect(page.getByRole("link", { name: "Earlier" })).toBeVisible()
  await quiet(fake)
  expect(creates(fake)).toBe(1)
  expect([...fake.server.projects.values()].map((project) => project.title).sort()).toEqual(["Earlier", "Local project"])
})

/** A note with a suggestion made before signing in, open again in the project it was moved to. */
async function suggestThenSignIn(page: Page, fake: FakeSupabase, accepted: string) {
  await startWriting(page)
  const localId = new URL(page.url()).pathname.split("/")[2]
  await writeNote(page, "field", accepted)
  await showView(page, "Rendered")
  const paragraph = page.frameLocator('iframe[title="Isolated document preview"]:visible').getByText(accepted, { exact: true })
  await expect(paragraph).toBeVisible()
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Suggest changes locally", exact: true }).click()
  await expect(page.frameLocator('iframe[title="Isolated document preview"]:visible').locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
  await paragraph.click()
  await press(page, "End")
  await page.keyboard.type(" Birds sing.")
  const local = page.getByRole("region", { name: "Local suggestions", exact: true })
  await expect(local.getByRole("button", { name: "Accept suggestion", exact: true })).toBeEnabled()
  await expect(local.getByRole("status")).toContainText("browser")

  await signIn(page)
  await expect(page).toHaveURL(url => /^\/projects\/[0-9a-f-]{36}/.test(url.pathname) && url.pathname.split("/")[2] !== localId)
  const id = new URL(page.url()).pathname.split("/")[2]!
  await expect.poll(() => fake.server.content(id, "field.mdx"), { timeout: 30_000 }).toBe(accepted)
  await page.goto(new URL(`projects/${id}/field.mdx`, APP_URL).href)
  const transfer = page.getByRole("region", { name: "Transferred suggestions" })
  await expect(transfer.getByRole("button", { name: "Export transferred suggestions" })).toBeVisible()
  return { id, transfer }
}

for (const [failure, suffix] of [
  ["none", ""],
  ["offline", " after retrying a failed save"],
  ["storage", " with storage unavailable during cleanup"],
] as const) test("signing in keeps local proposals private until restored to the transferred note's shared review" + suffix, async ({ page, appErrors }) => {
  test.skip(liveEverywhere && failure !== "none", "A live note saves restored suggestions in another way")
  const retry = failure === "offline"
  const blocked = failure === "storage"
  const fake = await fakeSupabase(page)
  const accepted = "A quiet morning."
  const { id, transfer } = await suggestThenSignIn(page, fake, accepted)
  expect(fake.requests.some(request => new URL(request.url()).pathname.endsWith("/rpc/save_note_review"))).toBe(false)
  // In a live note they go into its own suggestions.
  if (liveEverywhere) await expect(page.locator("[data-live-word]").first()).toBeVisible()
  if (blocked) {
    appErrors.expect("This browser cannot safely save suggestions across tabs.")
    await page.evaluate(() => { Object.defineProperty(navigator, "locks", { value: undefined }) })
  }
  let disconnected = retry
  if (retry) {
    appErrors.expect("The shared review could not be reached.")
    await page.route("**/rest/v1/rpc/save_note_review", route =>
      disconnected && route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback())
  }
  await transfer.getByRole("button", { name: "Restore transferred suggestions" }).click()
  const suggestions = page.getByRole("region", { name: "Suggestions", exact: true })
  if (retry) {
    const again = suggestions.getByRole("button", { name: "Try saving suggestions again" })
    await expect(again).toBeEnabled()
    await expect(transfer).toBeVisible()
    disconnected = false
    await again.click()
  }
  // A live note folds its suggestions while nobody suggests here.
  if (liveEverywhere) {
    await expect(page.getByText("Suggestions imported and saved to the project. The note has not changed.")).toBeVisible()
    await suggestions.getByRole("button", { name: "Show suggestions", exact: true }).click()
  } else await expect(suggestions.getByRole("status")).toHaveText("Suggestions saved to the project.")
  if (blocked) {
    await expect(transfer).toBeVisible()
    await expect(page.getByText(/This browser cannot safely save suggestions across tabs/)).toBeVisible()
    return
  }
  await expect(transfer).toHaveCount(0)
  expect(fake.server.content(id, "field.mdx")).toBe(accepted)
  await suggestions.getByRole("button", { name: liveEverywhere ? "Accept" : "Accept suggestion", exact: true }).click()
  await expect.poll(() => fake.server.content(id, "field.mdx")).toBe(accepted + " Birds sing.")
})

test("suggestions from before signing in are restored also when that is pressed as their note goes live", async ({ page }) => {
  const fake = await fakeSupabase(page, { live: true })
  // The note can go live from the press on, and what the press needs loads after that.
  let goLive = () => {}
  let load = () => {}
  const going = new Promise<void>((resolve) => (goLive = resolve))
  const loading = new Promise<void>((resolve) => (load = resolve))
  await page.route(/\/rpc\/read_live_note$/, (route) => going.then(() => route.fallback()).catch(() => {}))
  await page.route(/\/assets\/portable-[\w-]+\.js$/, (route) => loading.then(() => route.continue()).catch(() => {}))
  const accepted = "A quiet morning."
  const { id, transfer } = await suggestThenSignIn(page, fake, accepted)
  await transfer.getByRole("button", { name: "Restore transferred suggestions" }).click()
  goLive()
  await page.waitForTimeout(1500)
  load()
  await expect(page.getByText(/^Suggestions imported and saved to the project\./)).toBeVisible()
  await expect(transfer).toHaveCount(0)
  await expect(page.locator("[data-live-word]").first()).toHaveText("Live")
  const suggestions = page.getByRole("region", { name: "Suggestions", exact: true })
  await suggestions.getByRole("button", { name: "Show suggestions", exact: true }).click()
  await suggestions.getByRole("button", { name: "Accept", exact: true }).click()
  await expect.poll(() => fake.server.content(id, "field.mdx")).toBe(accepted + " Birds sing.")
})

test("the first local project opens a welcome note, rendered, with a drawing and a diagram", async ({ page }) => {
  await fakeSupabase(page)
  await startWriting(page)
  await expect(page.getByRole("tab", { name: "welcome.mdx", exact: true })).toHaveAttribute("aria-selected", "true")
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(frame.getByRole("heading", { level: 1, name: "Welcome to elaborat.ing" })).toBeVisible({ timeout: 30_000 })
  await expect(frame.locator('[data-resource-pixels="sketch.excalidraw"] svg')).toBeVisible({ timeout: 30_000 })
  await expect(frame.locator('[data-resource-pixels="flow.d2"] svg')).toBeVisible({ timeout: 30_000 })
  // Inline code reads as code: the library's mono type at regular weight, with no backticks around it.
  const code = frame.locator("p code").first()
  await expect(code).toHaveText("sketch.excalidraw")
  expect(
    await code.evaluate((element) => {
      const style = getComputedStyle(element)
      return { font: style.fontFamily.split(",")[0], weight: style.fontWeight, before: getComputedStyle(element, "::before").content, after: getComputedStyle(element, "::after").content }
    }),
  ).toEqual({ font: '"JetBrains Mono Variable"', weight: "400", before: "none", after: "none" })
  // The diagram's generated files stay out of the list, as for any diagram.
  const files = page.getByRole("navigation", { name: "Workspace files" })
  for (const name of ["welcome.mdx", "sketch.excalidraw", "flow.d2"]) await expect(files.getByRole("button", { name, exact: true })).toBeVisible()
  await expect(files.getByRole("button", { name: "flow.excalidraw", exact: true })).toHaveCount(0)
})

test("a local project with only the untouched welcome uploads nothing, and the welcome is made once", async ({ page }) => {
  const fake = await fakeSupabase(page)
  await startWriting(page)
  await expect(page.getByRole("tab", { name: "welcome.mdx", exact: true })).toBeVisible()
  await signIn(page)
  await expect(page.getByRole("heading", { name: "Your projects" })).toBeVisible()
  await expect(page.getByText("No projects yet.")).toBeVisible()
  await quiet(fake)
  expect(creates(fake)).toBe(0)
  expect(new URL(page.url()).pathname).toBe("/")

  // Signed out again, a new local project starts empty.
  await page.getByRole("banner").getByRole("button", { name: `Signed in as ${person.email}` }).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await startWriting(page)
  await expect(page.getByText("No files yet. Create one to start.")).toBeVisible()
})
