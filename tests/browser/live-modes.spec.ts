import type { Locator, Page, Route } from "@playwright/test"
import AxeBuilder from "./axe.ts"
import { fakeSupabase, person, quiet, signedIn, somebodyElse } from "./fake-supabase.ts"
import { expect, test } from "./fixtures.ts"
import {
  agentWrites,
  caretAfter,
  changes,
  chooseMode,
  isHere,
  joinNote,
  liveProject,
  menu,
  NOTE,
  openNote,
  people,
  rendered,
  savedText,
  sharedText,
  source,
  state,
  theyType,
  word,
  type LiveNote,
} from "./live-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// What a live note says of itself: how it is saved, who is in it, what others
// changed since the person last looked, and what stops them.

test.describe.configure({ timeout: 120_000 })

const OTHER = "other@example.com"
const noViolations = async (page: Page, selector: string) =>
  expect((await new AxeBuilder({ page }).include(selector).analyze()).violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html).join(" ")}`)).toEqual([])
const panel = (page: Page) => page.getByRole("complementary", { name: "What changed" }).or(page.getByRole("dialog", { name: "What changed" }))
const passages = (page: Page) => panel(page).locator("[data-live-passage]")
const phone = (page: Page) => page.viewportSize()!.width <= 650
/** Opens a menu entry of a phone's or a desktop's changes button. */
async function openChanges(page: Page) {
  await changes(page).click()
  await expect(panel(page)).toBeVisible()
}
const say = (page: Page, change: () => void) => (change(), page.evaluate(() => window.dispatchEvent(new Event("focus"))))
/** What the project says to someone who is out of it. */
const OUT = "You can no longer change this project. Your work stays on this device."
/** The person's role, as someone else changes it. */
const share = ({ fake, id }: LiveNote, role: "viewer" | "editor") => fake.server.share(id, person.id, role)

test("one button says how the note is saved, and changes it", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  await expect(word(page)).toHaveText("Live")
  await state(page).click()
  await expect(menu(page)).toContainText("Saved for everyone in the project.")
  await expect(menu(page).getByRole("menuitemradio", { name: "Live", exact: true })).toBeChecked()
  await expect(menu(page).getByRole("menuitemradio", { name: "Live", exact: true })).toHaveAccessibleDescription("What you type is saved and shown to everyone as you type.")
  // Nothing that does nothing now.
  await expect(menu(page).getByRole("menuitem")).toHaveCount(0)
  await noViolations(page, '[role="menu"]')
  await menu(page).getByRole("menuitemradio", { name: "Save by hand", exact: true }).click()
  await expect(menu(page)).toContainText("What you type next is private until you save.")
  await expect(word(page)).toHaveText("Saved")
  await page.keyboard.press("Escape")
  await expect(state(page)).toBeFocused()

  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await expect(word(page)).toHaveText("Private draft")
  await theyType(note, "Third", "Theirs. ")
  await expect(source(page)).toContainText("Theirs. Third")
  await page.waitForTimeout(3000)
  expect(sharedText(note)).not.toContain("Private.")
  await page.getByRole("button", { name: /^Save(, unsaved changes)?$/ }).click()
  await expect.poll(() => sharedText(note)).toContain("First paragraph. Private.")
  await expect(word(page)).toHaveText("Saved")

  // The choice is there again after a reload.
  await page.reload()
  await expect(word(page)).toHaveText("Saved", { timeout: 30_000 })
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" Draft.")
  await expect(word(page)).toHaveText("Private draft")
  await chooseMode(page, "Live")
  const question = page.getByRole("alertdialog", { name: "Share your draft now?" })
  await noViolations(page, '[role="alertdialog"]')
  await question.getByRole("button", { name: "Keep it private" }).click()
  await expect(word(page)).toHaveText("Private draft")
  expect(sharedText(note)).not.toContain("Draft.")
  await page.waitForTimeout(600)
  await chooseMode(page, "Live")
  await question.getByRole("button", { name: "Share and go live" }).click()
  await expect.poll(() => sharedText(note), { timeout: 10_000 }).toContain("Draft.")
  await expect(word(page)).toHaveText("Live")
  await expect(page.getByRole("button", { name: /^Save(, unsaved changes)?$/ })).toHaveCount(0)
})

test("a way of saving for all notes, and one for this note alone", async ({ page }) => {
  const note = await liveProject(page)
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "second.md", content: NOTE }])
  await openNote(page, note)
  await isHere(note)
  await state(page).click()
  await menu(page).getByRole("menuitemradio", { name: "Save by hand", exact: true }).click()
  await menu(page).getByRole("menuitemcheckbox", { name: "Use for all notes" }).click()
  await expect(menu(page).getByRole("menuitemcheckbox", { name: "Use for all notes" })).toBeChecked()
  await page.keyboard.press("Escape")
  await openNote(page, { ...note, path: "second.md" })
  await expect(word(page)).toHaveText("Saved", { timeout: 30_000 })
  await chooseMode(page, "Live")
  await expect(word(page)).toHaveText("Live")
  await openNote(page, note)
  await expect(word(page)).toHaveText("Saved", { timeout: 30_000 })
  await openNote(page, { ...note, path: "second.md" })
  await expect(word(page)).toHaveText("Live", { timeout: 30_000 })
})

test("a choice for all notes reaches the ones that are open, also in another tab, and never shares a draft", async ({ page, context }) => {
  const note = await liveProject(page)
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "second.md", content: NOTE }])
  await openNote(page, note)
  await isHere(note)
  const second = { ...note, path: "second.md" },
    tab = await context.newPage()
  await fakeSupabase(tab, { server: note.fake.server, live: true })
  await signedIn(tab)
  await openNote(tab, second)
  await expect(word(tab)).toHaveText("Live", { timeout: 30_000 })
  const forAll = async () => {
    await state(page).click()
    await menu(page).getByRole("menuitemcheckbox", { name: "Use for all notes" }).click()
    await page.keyboard.press("Escape")
  }
  await page.bringToFront()
  await chooseMode(page, "Save by hand")
  await page.keyboard.press("Escape")
  await expect(menu(page)).toHaveCount(0)
  await forAll()
  await expect(word(tab)).toHaveText("Saved")

  await tab.bringToFront()
  await caretAfter(tab, "First paragraph.")
  await tab.keyboard.type(" Private.")
  await expect(word(tab)).toHaveText("Private draft")
  await page.bringToFront()
  await forAll()
  await tab.bringToFront()
  // Live for all notes again: this one keeps its draft, after a reload too, and stays as its menu says once that is saved.
  await tab.reload()
  await expect(word(tab)).toHaveText("Private draft", { timeout: 30_000 })
  await expect(source(tab)).toContainText("Private.")
  await tab.waitForTimeout(3_000)
  expect(sharedText(second)).not.toContain("Private.")
  await tab.getByRole("button", { name: /^Save(, unsaved changes)?$/ }).click()
  await expect.poll(() => sharedText(second)).toContain("First paragraph. Private.")
  await expect(word(tab)).toHaveText("Saved")
  await state(tab).click()
  await expect(menu(tab).getByRole("menuitemradio", { name: "Save by hand", exact: true })).toBeChecked()
})

test("text typed in Live is no draft: it goes out, also when the person saves by hand from then on", async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  const network = (on: boolean) => {
    note.fake.offline = !on
    return page.evaluate((name) => window.dispatchEvent(new Event(name)), on ? "online" : "offline")
  }
  // Nobody has to type to learn that the network is gone.
  await network(false)
  await expect(word(page)).toHaveText("Offline", { timeout: 5_000 })
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" For everyone.")
  await chooseMode(page, "Save by hand")
  await expect(menu(page)).toContainText("Your changes are kept on this device and sent when you are back online.")
  await expect(menu(page).getByRole("menuitem", { name: "Discard draft…" })).toHaveCount(0)
  await page.keyboard.press("Escape")

  // What is typed after that is private, and all that Discard takes away.
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" For me.")
  await state(page).click()
  await expect(menu(page)).toContainText("Your draft is kept on this device. Save it when you are back online.")
  await menu(page).getByRole("menuitem", { name: "Discard draft…" }).click()
  await page.getByRole("alertdialog", { name: "Discard your draft?" }).getByRole("button", { name: "Discard draft" }).click()
  await expect(source(page)).not.toContainText("For me.")
  await expect(source(page)).toContainText("For everyone.")
  await network(true)
  await expect.poll(() => sharedText(note), { timeout: 20_000 }).toContain("First paragraph. For everyone.")
  await expect(word(page)).toHaveText("Saved")
  expect(sharedText(note)).not.toContain("For me.")
})

test("a private draft can be thrown away, and Undo brings it back", async ({ page }) => {
  const note = await liveProject(page, { live: "manual" })
  await openNote(page, note)
  await isHere(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Not good.")
  await expect(word(page)).toHaveText("Private draft")
  await state(page).click()
  await menu(page).getByRole("menuitem", { name: "Discard draft…" }).click()
  await page.getByRole("alertdialog", { name: "Discard your draft?" }).getByRole("button", { name: "Discard draft" }).click()
  await expect(source(page)).not.toContainText("Not good.")
  await expect(word(page)).toHaveText("Saved")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.press("ControlOrMeta+z")
  await expect(source(page)).toContainText("Not good.")
})

test("in a narrow window the name of the file, the state and Save are beside each other, also after the panel was open", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 })
  const note = await liveProject(page, { live: "manual" })
  await openNote(page, note, "Split")
  await isHere(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await expect(word(page)).toHaveText("Private draft")
  await theyType(note, "Third", "Theirs. ")
  await expect(changes(page)).toBeVisible()
  const row = async (parts: Locator[]) => {
    const boxes = await Promise.all(parts.map((part) => part.boundingBox()))
    for (const [index, box] of boxes.entries()) if (index) expect(box!.x).toBeGreaterThanOrEqual(boxes[index - 1]!.x + boxes[index - 1]!.width - 1)
  }
  const save = page.getByRole("button", { name: /^Save(, unsaved changes)?$/ })
  await row([page.getByRole("tab", { name: /^note\.md/ }), changes(page), state(page), save])
  await openChanges(page)
  await page.keyboard.press("Escape")
  await expect(panel(page)).toHaveCount(0)
  // The keyboard goes to a control of the header, not to nowhere.
  await expect(page.locator("[data-live-changes]:focus, [data-live-state]:focus")).toHaveCount(1)
})

/** What lies over something else in the header, or beyond its edge. */
const wrongInLine = (page: Page) =>
  page.locator('[data-slot="editor-header"]').evaluate((header) => {
    const end = header.getBoundingClientRect().right
    const line = [...header.querySelectorAll<HTMLElement>("button, [role=tab]")]
      .filter((one) => one.checkVisibility() && !one.matches("[data-clipped], [data-tab-actions]"))
      .map((one) => ({ name: one.getAttribute("aria-label") ?? one.innerText, box: one.getBoundingClientRect() }))
      .sort((a, b) => a.box.left - b.box.left)
    return line.flatMap(({ name, box }, index) => (box.right > (line[index + 1]?.box.left ?? end) + 0.5 ? [`${name} over ${line[index + 1]?.name ?? "the edge"}`] : []))
  })
for (const hasTouch of [false, true])
  test.describe(`beside an open panel in a small window${hasTouch ? " with a touch screen" : ""}`, () => {
    test.use({ viewport: { width: 900, height: 700 }, hasTouch })

    for (const beside of ["What changed", "Comments"] as const)
      test(`nothing in the header lies over anything else, with ${beside}`, async ({ page }) => {
        const note = await liveProject(page, { live: "manual" })
        await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "another-note.md", content: "# Another\n" }])
        await openNote(page, note)
        await isHere(note)
        await page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "another-note.md", exact: true }).click()
        await expect(source(page)).toContainText("Another")
        await page.getByRole("tab", { name: /^note\.md/ }).click()
        await caretAfter(page, "First paragraph.")
        await page.keyboard.type(" Mine.")
        await expect(word(page)).toHaveText("Private draft")
        await theyType(note, "Third", "Theirs. ")
        if (beside === "What changed") await openChanges(page)
        else await page.getByRole("button", { name: /^Comments/ }).first().click()
        await expect(page.getByRole("complementary", { name: beside })).toBeVisible()
        const others = page.getByRole("button", { name: "2 more open files" })
        await expect(others).toBeVisible()
        expect(await wrongInLine(page)).toEqual([])
        await page.getByRole("button", { name: /^Save(, unsaved changes)?$/ }).click()
        await expect(word(page)).toHaveText("Saved")
        expect(await wrongInLine(page)).toEqual([])
        await others.click()
        await page.getByRole("menuitem", { name: /another-note\.md/ }).click()
        await expect(source(page)).toContainText("Another")
      })
  })

test("steady typing changes the word twice, not at every key", async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  await expect(word(page)).toHaveText("Live")
  await word(page).evaluate((element) => {
    const said: string[] = []
    Object.assign(window, { said })
    new MutationObserver(() => said.push(element.textContent ?? "")).observe(element, { characterData: true, childList: true, subtree: true })
  })
  await caretAfter(page, "First paragraph.")
  const place = await page.getByRole("group", { name: "Editor mode" }).or(page.getByRole("radiogroup", { name: "Editor mode" })).first().boundingBox()
  for (let key = 0; key < 60; key++) {
    await page.keyboard.type("a")
    await page.waitForTimeout(100)
  }
  await expect(word(page)).toHaveText("Live", { timeout: 15_000 })
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(["Saving…", "Live"])
  // Nothing beside it moved.
  expect(await page.getByRole("group", { name: "Editor mode" }).or(page.getByRole("radiogroup", { name: "Editor mode" })).first().boundingBox()).toEqual(place)
})

test("who is in the note, and who is writing", { tag: "@mobile-parity" }, async ({ page, browser }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  // Alone there is nobody to show.
  await expect(people(page)).toHaveCount(0)
  const other = await joinNote(browser, note)
  await expect(people(page)).toHaveAccessibleName("People in this note: 1")
  const news = page.locator("[data-live-news]")
  await expect(news).toHaveText(`${OTHER} is here.`)
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Theirs.")
  await expect(people(page)).toHaveAccessibleName(`People in this note: 1. Writing now: ${OTHER}`)
  await agentWrites(note, "Third paragraph.", "Third paragraph, by an agent.")
  await expect(people(page)).toHaveAccessibleName(/^People in this note: 2\. Writing now: .*Claude, for other@example\.com/)
  await people(page).click()
  const list = page.getByRole("dialog", { name: "Also in this note" })
  await expect(list.getByRole("listitem")).toHaveCount(2)
  await expect(list).toContainText("Writing now")
  await noViolations(page, '[data-slot="popover-content"]')
  // The news comes every ten seconds at most, and tells of those who are still writing then.
  await expect(async () => {
    await other.page.keyboard.type(".")
    await expect(news).toContainText(/Claude, for other@example\.com is here\. .* writing\.$/, { timeout: 800 })
  }).toPass({ timeout: 25_000 })
  // They stop, and that shows by itself.
  await expect(list.getByRole("listitem").filter({ hasText: /^.*O?other@example\.comWrote/ }).first()).toContainText("Wrote just now", { timeout: 20_000 })
  await page.keyboard.press("Escape")
  await other.close()
})

test("when it cannot be told who is here, nobody is shown and nothing is wrong", async ({ page, browser }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  const other = await joinNote(browser, note)
  await expect(people(page)).toBeVisible()
  await page.route("**/rpc/*_presence", (route) => route.fulfill({ status: 503, body: "{}" }))
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(people(page)).toHaveCount(0)
  await expect(word(page)).toHaveText("Live")
  await other.close()
})

test("what others changed since the person last looked, passage by passage", { tag: "@mobile-parity" }, async ({ page, browser }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  await expect(changes(page)).toHaveCount(0)
  const other = await joinNote(browser, note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Theirs.")
  await expect(changes(page)).toHaveAccessibleName(`${OTHER} changed 1 passage since you last looked`, { timeout: 10_000 })
  await agentWrites(note, "Third paragraph.", "The last paragraph.")
  await expect(changes(page)).toHaveAccessibleName("2 changes since you last looked", { timeout: 10_000 })
  await openChanges(page)
  await expect(passages(page)).toHaveCount(2)
  await expect(passages(page).nth(0)).toContainText(OTHER)
  await expect(passages(page).nth(0).locator("ins")).toContainText("Theirs.")
  await expect(passages(page).nth(1)).toContainText(`Claude, for ${OTHER}`)
  await expect(passages(page).nth(1).locator("del")).toContainText("Third")
  await expect(passages(page).nth(1).locator("ins")).toContainText("The last")
  await expect(panel(page)).not.toContainText("Mine.")
  await noViolations(page, phone(page) ? '[role="dialog"]' : "aside")
  await passages(page).nth(1).getByRole("button", { name: /^Show in note/ }).click()
  await expect(page.locator(".comment-highlight-flash").first()).toContainText("The last")
  if (phone(page)) await openChanges(page)

  // Verify the automatic version as well as the change list. Reloading
  // during its request aborts the intercepted response in WebKit.
  await expect.poll(() => note.fake.requests.some(request => new URL(request.url()).pathname.endsWith("/rpc/save_live_note")), { timeout: 30_000 }).toBe(true)
  await expect.poll(() => savedText(note)).toContain("First paragraph. Mine.")
  // After typing stops, presence reads once more to clear the writing
  // indicator. Reloading during that read aborts the intercepted response
  // in WebKit. The changes sheet can make the underlying header inert.
  await expect(page.locator('button[aria-label^="People in this note: "][aria-label*="Writing now:"]')).toHaveCount(0, { timeout: 20_000 })
  await quiet(note.fake)
  await page.reload()
  await expect(changes(page)).toHaveAccessibleName("2 changes since you last looked", { timeout: 30_000 })
  await openChanges(page)
  await expect(passages(page).nth(0)).toContainText(OTHER)
  await expect(passages(page).nth(1)).toContainText(`Claude, for ${OTHER}`)
  await panel(page).getByRole("button", { name: "Mark as seen" }).click()
  await expect(panel(page)).toHaveCount(0)
  await expect(changes(page)).toHaveCount(0)
  await theyType(note, "The last", "Now: ")
  await expect(changes(page)).toHaveAccessibleName(`${OTHER} changed 1 passage since you last looked`, { timeout: 10_000 })
  await other.close()
})

// Presence may arrive before the first read. Give the shared text a
// distinct heading so the list starts from a version we have actually
// seen before the changes to be counted arrive.
async function openBeforeChanges(page: Page, note: LiveNote) {
  await theyType(note, "Plan", "Shared ")
  await openNote(page, note)
  await isHere(note)
  await expect(source(page)).toContainText("Shared Plan")
  await expect(changes(page)).toHaveCount(0)
}

test("a list longer than the screen scrolls in its panel, and offers the version history", { tag: "@mobile-parity" }, async ({ page }) => {
  const lines = Array.from({ length: 110 }, (_, line) => `Line ${line} of the note.`)
  const note = await liveProject(page, { content: `# Plan\n\n${lines.join("\n\n")}\n` })
  await openBeforeChanges(page, note)
  for (let line = 0; line < lines.length; line++) await theyType(note, `Line ${line} of`, "New. ")
  await expect(changes(page)).toHaveAttribute("aria-label", / changed 110 passages since you last looked$/, { timeout: 30_000 })
  await openChanges(page)
  await expect(panel(page)).toContainText("110 passages changed. The first 100 are here.")
  await expect(passages(page)).toHaveCount(100)
  for (const button of ["Close", "Mark as seen", "Open the version history"]) await expect(panel(page).getByRole("button", { name: button, exact: true })).toBeInViewport({ ratio: 1 })
  await passages(page).last().scrollIntoViewIfNeeded()
  await expect(panel(page).getByRole("button", { name: "Close", exact: true })).toBeInViewport({ ratio: 1 })
  await panel(page).getByRole("button", { name: "Mark as seen" }).click()
  await expect(changes(page)).toHaveCount(0)
})

test("the list begins again when the person has looked and goes to another file", async ({ page }) => {
  const note = await liveProject(page)
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "second.md", content: NOTE }])
  await openBeforeChanges(page, note)
  await theyType(note, "Third", "Early. ")
  await expect(changes(page)).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(3500)
  const files = page.getByRole("navigation", { name: "Workspace files" }).first()
  await files.getByRole("button", { name: "second.md", exact: true }).click()
  await expect(page.getByRole("tab", { name: "second.md" })).toHaveAttribute("aria-selected", "true")
  await theyType(note, "Second", "Later. ")
  await page.getByRole("tab", { name: "note.md" }).click()
  await expect(changes(page)).toBeVisible({ timeout: 10_000 })
  await openChanges(page)
  await expect(passages(page)).toHaveCount(1)
  await expect(passages(page).locator("ins")).toContainText("Later.")
  // Only one panel is beside the note.
  await page.getByRole("button", { name: /^Comments/ }).click()
  await expect(panel(page)).toHaveCount(0)
})

test("what others write a moment after the note's tab was closed is listed when it is opened again", async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  await page.waitForTimeout(3500)
  const tab = page.getByRole("tab", { name: /^note\.md/ })
  await tab.locator('[data-slot="tab-close"]').click()
  await expect(tab).toHaveCount(0)
  await theyType(note, "Third", "Later. ")
  // The note is let go of some seconds after its tab.
  await page.waitForTimeout(7000)
  await page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: "note.md", exact: true }).click()
  await expect(changes(page)).toBeVisible({ timeout: 10_000 })
  await openChanges(page)
  await expect(passages(page).locator("ins")).toContainText("Later.")
})

test("what the person did themselves on another device is not in the list", async ({ page }) => {
  const note = await liveProject(page)
  note.fake.server.names.set(somebodyElse.id, "Ana")
  const saves = (user: string, before: string, after: string) =>
    note.fake.server.remote(user).saveFiles(note.id, crypto.randomUUID(), [
      { op: "put", path: note.path, base_version: note.fake.live.note(note.id, note.path).version, content: savedText(note)!.replace(before, after) },
    ])
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "second.md", content: NOTE }])
  await openNote(page, note)
  await isHere(note)
  const leaves = async () => {
    await page.waitForTimeout(3500)
    await page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: "second.md", exact: true }).click()
    await expect(page.getByRole("tab", { name: "second.md" })).toHaveAttribute("aria-selected", "true")
    await page.getByRole("tab", { name: "note.md" }).locator('[data-slot="tab-close"]').click()
    await expect(page.getByRole("tab", { name: "note.md" })).toHaveCount(0)
  }
  await leaves()
  // Long unused, so there is no live text that could say who wrote what: only the versions do.
  note.fake.live.note(note.id, note.path).room = null
  await saves(person.id, "First paragraph.\n\n", "")
  await saves(somebodyElse.id, "Second paragraph.", "Second paragraph, by Ana.")
  await saves(person.id, "Third paragraph.", "Third paragraph. Mine.")
  await openNote(page, note)
  await expect(source(page)).toContainText("by Ana.")
  await expect(changes(page)).toHaveAccessibleName("Ana changed 1 passage since you last looked", { timeout: 30_000 })
  await openChanges(page)
  await expect(passages(page)).toHaveCount(1)
  await expect(passages(page).locator("ins")).toHaveText("Added: , by Ana")
  await panel(page).getByRole("button", { name: "Mark as seen" }).click()
  await leaves()
  note.fake.live.note(note.id, note.path).room = null
  await saves(person.id, "# Plan", "# My Plan")
  await openNote(page, note)
  await isHere(note)
  await expect(source(page)).toContainText("My Plan")
  await page.waitForTimeout(2000)
  await expect(changes(page)).toHaveCount(0)
})

test("with changes taken in by hand nothing moves until it is asked for, and the draft stays private", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  await chooseMode(page, "Save by hand, and take in changes by hand")
  await page.keyboard.press("Escape")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await theyType(note, "Third", "Theirs. ")
  await agentWrites(note, "Second paragraph.", "Second paragraph, by an agent.")
  await expect(changes(page)).toHaveAccessibleName("2 changes waiting for you to take them in", { timeout: 10_000 })
  await expect(source(page)).not.toContainText("Theirs.")
  await openChanges(page)
  await expect(passages(page)).toHaveCount(2)
  await expect(passages(page).getByRole("button", { name: /^Show in note/ })).toHaveCount(0)
  await noViolations(page, phone(page) ? '[role="dialog"]' : "aside")
  await panel(page).getByRole("button", { name: "Take in changes" }).focus()
  await page.keyboard.press("Enter")
  await expect(passages(page).getByRole("button", { name: /^Show in note/ })).toHaveCount(2)
  // The button is gone, and the keyboard is still in the panel.
  await page.keyboard.press("Escape")
  await expect(panel(page)).toHaveCount(0)
  await expect(source(page)).toContainText("Theirs.")
  await expect(source(page)).toContainText("by an agent")
  await expect(source(page)).toContainText("Private.")
  await expect(word(page)).toHaveText("Private draft")
  expect(sharedText(note)).not.toContain("Private.")
})

test("offline, a draft is saved once, and changes that cannot be taken in say why", async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  await chooseMode(page, "Save by hand, and take in changes by hand")
  await page.keyboard.press("Escape")
  await theyType(note, "Third", "Theirs. ")
  await expect(changes(page)).toHaveAccessibleName(/^1 change from .+ waiting for you to take it in$/, { timeout: 10_000 })
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await expect(word(page)).toHaveText("Private draft")
  note.fake.offline = true
  await page.evaluate(() => window.dispatchEvent(new Event("offline")))
  const save = page.getByRole("button", { name: /^Save(, unsaved changes)?$/ })
  await save.click()
  await expect(word(page)).toHaveText("Offline", { timeout: 20_000 })
  // It goes out by itself. Until then there is nothing more to press, and the keyboard is where it was.
  await expect(save).toHaveCount(0)
  await state(page).click()
  await expect(menu(page)).toContainText("Your changes are kept on this device and sent when you are back online.")
  await page.keyboard.press("Escape")
  await openChanges(page)
  await panel(page).getByRole("button", { name: "Take in changes" }).click()
  await expect(panel(page).getByRole("status")).toHaveText("The changes could not be loaded. Try again when you are online.")
  await expect(passages(page)).toHaveCount(1)
  note.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect.poll(() => sharedText(note), { timeout: 20_000 }).toContain("First paragraph. Mine.")
  await panel(page).getByRole("button", { name: "Take in changes" }).click()
  await expect(source(page)).toContainText("Theirs.")
})

test("words that arrive are marked for a moment, in Source and in Rendered", async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note, "Split")
  await isHere(note)
  await theyType(note, "Third", "Fresh. ")
  await expect(page.locator(".monaco-editor .outside-change").first()).toContainText("Fresh.")
  await expect(rendered(page).locator(".outside-change")).toContainText("Fresh.")
  await expect(page.locator(".monaco-editor .outside-change")).toHaveCount(0, { timeout: 5000 })
  await expect(rendered(page).locator(".outside-change")).toHaveCount(0)
})

test("a passage of the person's that is not in the note stays until they choose, also after a reload", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  note.fake.offline = true
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.type("Written again, by me.")
  await expect(word(page)).toHaveText("Offline", { timeout: 20_000 })
  for (;;) {
    const { content, version } = note.fake.server.projects.get(note.id)!.files.get(note.path)!
    const saved = await note.fake.server
      .remote(somebodyElse.id)
      .saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: note.path, content: content.replace("Second paragraph.", "Written again, by someone else."), base_version: version }])
    if (saved.status !== "conflict") break
  }
  note.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(source(page)).toContainText("by someone else.", { timeout: 20_000 })
  await expect(word(page)).toHaveText("1 left out")
  // The reconnect refreshes the project list as well. Check that it
  // finishes without sharing the unresolved text before the reload.
  await quiet(note.fake)
  expect(sharedText(note)).toContain("Written again, by someone else.")
  expect(sharedText(note)).not.toContain("Written again, by me.")
  await page.reload()
  await expect(word(page)).toHaveText("1 left out", { timeout: 30_000 })
  await state(page).click()
  await expect(menu(page)).toContainText("1 passage of yours is not in the note.")
  await menu(page).getByRole("menuitem", { name: "Show your passage" }).click()
  const kept = panel(page).locator("[data-live-kept]")
  await expect(kept).toContainText("Written again, by me")
  await expect(kept).toContainText("by someone else")
  await noViolations(page, phone(page) ? '[role="dialog"]' : "aside")
  await kept.getByRole("button", { name: "Use mine" }).click()
  await expect(kept).toHaveCount(0)
  await expect.poll(() => sharedText(note), { timeout: 15_000 }).toContain("Written again, by me")
  expect(sharedText(note)).not.toContain("by someone else")
  if (phone(page)) await page.keyboard.press("Escape")
  await expect(word(page)).toHaveText("Live")
})

async function switchOffWithConflicts(page: Page, interrupt = false) {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  note.fake.offline = true
  await caretAfter(page, "First paragraph.")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.type("One, by me.")
  await caretAfter(page, "Third paragraph.")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.type("Three, by me.")
  await expect(word(page)).toHaveText("Offline", { timeout: 20_000 })
  for (;;) {
    const { content, version } = note.fake.server.projects.get(note.id)!.files.get(note.path)!
    const theirs = content.replace("First paragraph.", "One, by someone else.").replace("Third paragraph.", "Three, by someone else.")
    const saved = await note.fake.server.remote(somebodyElse.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: note.path, content: theirs, base_version: version }])
    if (saved.status !== "conflict") break
  }
  // Interrupt the final transaction, after the passages were kept but
  // before the journal could be removed. A reload restores the browser's
  // own delete method, so the next attempt can finish.
  if (interrupt) await page.evaluate(() => {
    const remove = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (key) {
      const request = remove.call(this, key)
      if (this.transaction.db.name === "elaborating-live-notes" && this.name === "rooms") {
        this.transaction.abort()
        document.documentElement.dataset.interrupted = "yes"
      }
      return request
    }
  })
  note.fake.live.enabled = false
  note.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(page.locator('[data-live-notice="off"]')).toBeVisible({ timeout: 30_000 })
  await expect(source(page)).toContainText("One, by someone else.")
  await expect(changes(page)).toHaveAccessibleName("2 passages of yours are not in the note")
  return note
}

test("a reload before journal cleanup keeps each conflicting passage exactly once", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await switchOffWithConflicts(page, true)
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.interrupted)).toBe("yes")
  await quiet(note.fake)
  await page.reload()
  await expect(source(page)).toContainText("One, by someone else.", { timeout: 30_000 })
  // Wait until both steps have finished, past the first paint of the old list.
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("live-on:"))), { timeout: 15_000 }).toBe(false)
  await expect(changes(page)).toHaveAccessibleName("2 passages of yours are not in the note")
  await openChanges(page)
  const kept = panel(page).locator("[data-live-kept]")
  await expect(kept).toHaveCount(2)
  await expect(kept.filter({ hasText: "One, by me" })).toHaveCount(1)
  await expect(kept.filter({ hasText: "Three, by me" })).toHaveCount(1)
  expect((await kept.allInnerTexts()).join(" ").match(/by me/g)).toHaveLength(2)
  expect(savedText(note)).not.toContain("by me")
})

test("a passage that waits when live editing is switched off waits on after a reload, and goes in or out as they choose", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await switchOffWithConflicts(page)
  // Finish the project and presence requests from the switch before reloading.
  // WebKit reports an interrupted response as a failed cross-origin read.
  await quiet(note.fake)
  await page.reload()
  await expect(source(page)).toContainText("One, by someone else.", { timeout: 30_000 })
  await expect(changes(page)).toHaveAccessibleName("2 passages of yours are not in the note", { timeout: 30_000 })
  if (phone(page)) await expect(page.locator('[data-slot="phone-header"]:visible')).toContainText("note.md")
  await openChanges(page)
  const kept = panel(page).locator("[data-live-kept]")
  await expect(kept).toHaveCount(2)
  await noViolations(page, phone(page) ? '[role="dialog"]' : "aside")
  await kept.filter({ hasText: "One, by me" }).getByRole("button", { name: "Use mine" }).click()
  await expect(kept).toHaveCount(1)
  // A dismissed browser confirmation must leave the passage recoverable.
  const questions: string[] = []
  page.once("dialog", dialog => { questions.push(dialog.message()); void dialog.dismiss() })
  await kept.getByRole("button", { name: "Leave it out" }).click()
  const question = "Leave your words out of the note? They are kept nowhere else."
  await expect.poll(() => questions).toEqual([question])
  await expect(kept).toHaveCount(1)
  await expect(kept).toContainText("Three, by me")
  page.once("dialog", dialog => { questions.push(dialog.message()); void dialog.accept() })
  await kept.getByRole("button", { name: "Leave it out" }).click()
  await expect.poll(() => questions).toEqual([question, question])
  await expect(kept).toHaveCount(0)
  if (phone(page)) await page.keyboard.press("Escape")
  await expect(source(page)).toContainText("One, by me")
  await expect(source(page)).not.toContainText("One, by someone else")
  await expect(source(page)).toContainText("Three, by someone else.")
  // An ordinary note now: their choice is an edit like any other, until they save it.
  expect(savedText(note)).toContain("One, by someone else.")
  await page.getByRole("button", { name: /^Save(, unsaved changes)?$/ }).click()
  await expect.poll(() => savedText(note), { timeout: 15_000 }).toContain("One, by me")
  await page.reload()
  await expect(source(page)).toContainText("One, by me", { timeout: 30_000 })
  await expect(changes(page)).toHaveCount(0)
})

test("what stops the person is said once, over the note, and no line of it moves", async ({ page }) => {
  const note = await liveProject(page, { role: "editor" })
  await openNote(page, note)
  await isHere(note)
  const notice = page.locator("[data-live-notice]")
  const top = async () => (await source(page).getByText("First paragraph.").first().boundingBox())!.y
  await theyType(note, "Third", "Theirs. ")
  await expect(source(page)).toContainText("Theirs.")
  const before = await top()
  await say(page, () => share(note, "viewer"))
  await expect(notice).toHaveText(/You cannot change this note any more\./, { timeout: 20_000 })
  await expect(word(page)).toHaveText("View only")
  expect(await top()).toBe(before)
  await noViolations(page, "[data-live-notice]")
  await notice.getByRole("button", { name: "Hide this message" }).click()
  await expect(notice).toHaveCount(0)
  await say(page, () => share(note, "editor"))
  await expect(word(page)).toHaveText("Live", { timeout: 20_000 })
  await say(page, () => share(note, "viewer"))
  await expect(notice).toBeVisible({ timeout: 20_000 })
})

test("a role that is lost in a note nobody has typed in is said too", async ({ page }) => {
  const note = await liveProject(page, { role: "editor" })
  await openNote(page, note)
  await isHere(note)
  // Presence starts before the controls load. First verify that the person
  // actually sees an editable live note, then take that role away.
  await expect(word(page)).toHaveText("Live")
  await say(page, () => share(note, "viewer"))
  await expect(page.locator("[data-live-notice]")).toHaveText("You cannot change this note any more.", { timeout: 20_000 })
  await expect(page.getByRole("button", { name: /^Save(, unsaved changes)?$/ })).toHaveCount(0)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type("Not taken")
  await expect(source(page)).not.toContainText("Not taken")
})

for (const [what, happens, says, copies] of [
  ["the project is archived", ({ fake, id }: LiveNote) => fake.server.remote(person.id).archiveProject(id), "This project is archived. Unarchive it to make changes.", false],
  ["the person is taken out of the project", ({ fake, id }: LiveNote) => fake.server.remote(person.id).leaveProject(id), null, false],
  [
    "the note is deleted",
    ({ fake, id, path }: LiveNote) => fake.server.remote(somebodyElse.id).saveFiles(id, crypto.randomUUID(), [{ op: "delete", path, base_version: fake.server.projects.get(id)!.files.get(path)!.version }]),
    "This note was deleted, or you no longer have access to it. Its text is still here.",
    true,
  ],
] as const)
  test(`when ${what} the person hears it, and the note stays on screen and takes no more`, async ({ page, appErrors }) => {
    appErrors.expect("This note was deleted")
    // The project says it too, and that it is not kept up to date any more.
    appErrors.expect("You can no longer change this project.")
    appErrors.expect("You no longer have access")
    const note = await liveProject(page, what === "the project is archived" ? {} : { role: "editor" })
    await openNote(page, note)
    await isHere(note)
    await theyType(note, "Third", "Theirs. ")
    await expect(source(page)).toContainText("Theirs.")
    // A note with text in no version cannot be deleted.
    if (what === "the note is deleted") {
      await caretAfter(page, "Second paragraph.")
      await page.keyboard.type(" Mine.")
      await expect.poll(() => savedText(note), { timeout: 60_000 }).toContain("Mine.")
    }
    await happens(note)
    await say(page, () => {})
    const notice = page.locator("[data-live-notice]")
    if (says) await expect(notice.locator("p")).toContainText(says, { timeout: 20_000 })
    // The project says this one.
    else await expect(page.getByText(OUT)).toBeVisible({ timeout: 20_000 })
    await expect(notice).toHaveCount(says ? 1 : 0)
    await expect(notice.getByRole("button", { name: "Export a copy" })).toHaveCount(copies ? 1 : 0)
    await expect(word(page)).toHaveText("View only")
    await expect(source(page)).toContainText("Theirs. Third")
    await caretAfter(page, "First paragraph.")
    await page.keyboard.type("Not taken")
    await expect(source(page)).not.toContainText("Not taken")
  })

for (const [where, width] of [["on a desktop", 1280], ["on a phone", 390]] as const)
  test(`someone who is taken out of the project while they type is told once ${where}`, async ({ page, appErrors }) => {
    appErrors.expect(OUT)
    appErrors.expect("You no longer have access")
    await page.setViewportSize({ width, height: 844 })
    const note = await liveProject(page, { role: "editor" })
    await openNote(page, note)
    await isHere(note)
    // Not for a moment either.
    await page.evaluate(() =>
      new MutationObserver(() => document.querySelector("[data-live-notice]") && Object.assign(window, { said: true })).observe(document.body, { childList: true, subtree: true }))
    await caretAfter(page, "First paragraph.")
    await note.fake.server.remote(person.id).leaveProject(note.id)
    // The note hears it first, as what is typed cannot be sent.
    await page.keyboard.type(" Mine.")
    await expect(page.getByText(OUT)).toBeVisible({ timeout: 20_000 })
    await expect(word(page)).toHaveText("View only")
    await expect(source(page)).toContainText("First paragraph. Mine.")
    expect(await page.evaluate(() => "said" in window)).toBe(false)
    await state(page).click()
    await expect(menu(page).getByRole("menuitem", { name: "Export a copy" })).toBeVisible()
  })

test("where the project cannot be seen the note says that the person is out of it, until the project does", async ({ page, appErrors }) => {
  appErrors.expect(OUT)
  appErrors.expect("You no longer have access")
  appErrors.expect("This note was deleted")
  const note = await liveProject(page, { role: "editor" })
  await openNote(page, note)
  await isHere(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.press("ControlOrMeta+b")
  await expect(page.getByRole("navigation", { name: "Workspace files" })).toHaveCount(0)
  await note.fake.server.remote(person.id).leaveProject(note.id)
  await page.keyboard.type(" Mine.")
  const notice = page.locator("[data-live-notice]")
  await expect(notice.locator("p")).toContainText("This note was deleted, or you no longer have access to it. Its text is still here.", { timeout: 20_000 })
  await expect(page.getByText(OUT)).toHaveCount(0)
  // Once the project has said it, it is no news any more.
  for (const told of [true, false]) {
    await page.keyboard.press("ControlOrMeta+b")
    await expect(page.getByText(OUT)).toHaveCount(told ? 1 : 0)
    await expect(notice).toHaveCount(0)
  }
})

test("text that cannot be kept on this device, and a note that is full, say what to do", async ({ page, appErrors }) => {
  appErrors.expect("This note is full")
  appErrors.expect("This project is full")
  appErrors.expect("This browser cannot keep your changes")
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  let code = "too-large"
  const full = (route: Route) =>
    route.request().postData()?.includes('"update"') ? route.fulfill({ status: 413, json: { error: "It is full.", code } }) : route.fallback()
  await page.route("**/functions/v1/live-notes", full)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Too much.")
  const notice = page.locator("[data-live-notice]")
  await expect(notice).toContainText("This note is full, so your last changes are only on this device. Make it shorter, or export a copy.", { timeout: 20_000 })
  await expect(word(page)).toHaveText("Not saved")
  await noViolations(page, "[data-live-notice]")
  const download = page.waitForEvent("download")
  await notice.getByRole("button", { name: "Export a copy" }).click()
  expect((await download).suggestedFilename()).toBe("note.md")
  // The project can be what has no room left.
  code = "limit"
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" And this.")
  await expect(notice).toContainText("This project is full, so your last changes are only on this device. Make room in it, or export a copy.", { timeout: 20_000 })
  await page.unroute("**/functions/v1/live-notes", full)
  await page.evaluate(() => {
    for (const method of ["put", "add"] as const) {
      const write = IDBObjectStore.prototype[method]
      IDBObjectStore.prototype[method] = function (...args: Parameters<IDBObjectStore["put"]>) {
        if (this.transaction.db.name === "elaborating-live-notes") throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
        return write.apply(this, args)
      }
    }
  })
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" And not kept.")
  await expect(notice).toContainText("This browser cannot keep your changes on this device. Keep this page open until they are saved.", { timeout: 20_000 })
  await expect(notice.getByRole("button", { name: "Export a copy" })).toBeVisible()
})

test("an embedded live note says so in a word, and has no Save of its own", async ({ page }) => {
  const note = await liveProject(page, { path: "child.md" })
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "parent.mdx", content: '# Parent Plan\n\n<Document src="child.md" />\n' }])
  await page.goto(new URL(`projects/${note.id}/parent.mdx`, APP_URL).href)
  await showView(page, "Rendered")
  const child = rendered(page).locator('[data-document-embed="child.md"]')
  await isHere(note)
  await expect(child.locator(".document-embed-status")).toHaveText("Live")
  await expect(child.getByRole("button", { name: "Save document" })).toHaveCount(0)
  await child.frameLocator("iframe").locator(".ProseMirror").getByText("First paragraph.").click()
  await page.keyboard.press("End")
  await page.keyboard.type(" From here.")
  await expect.poll(() => sharedText(note), { timeout: 15_000 }).toContain("From here.")
  await expect(child.locator(".document-embed-status")).toHaveText("Live")
  await expect(page.getByRole("button", { name: /^Save(, unsaved changes)?$/ })).toHaveCount(0)
})

test("someone who could only ever read is told nothing", async ({ page }) => {
  const note = await liveProject(page, { role: "viewer" })
  await theyType(note, "Third", "Live. ")
  // Also while the server's answer takes its time: never a word of editing first.
  await page.route("**/rpc/read_live_note", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    await route.fallback()
  })
  await page.addInitScript(() => {
    if (window !== window.top) return
    const said = new Set<string>()
    Object.assign(window, { said })
    new MutationObserver(() => {
      const word = document.querySelector("[data-live-word]")?.textContent
      if (word) said.add(word)
    }).observe(document, { childList: true, characterData: true, subtree: true })
  })
  await openNote(page, note, "Rendered")
  await expect(word(page)).toHaveText("View only", { timeout: 30_000 })
  await page.waitForTimeout(3000)
  expect(await page.evaluate(() => [...(window as unknown as { said: Set<string> }).said])).toEqual(["View only"])
  await expect(page.locator("[data-live-notice]")).toHaveCount(0)
  await state(page).click()
  await expect(menu(page).getByRole("menuitemradio")).toHaveText([/^Live/, /^Take in changes by hand/])
})

test("live editing that is switched off is said once, and saving is as it was", async ({ page }) => {
  const note = await liveProject(page)
  await openNote(page, note)
  await isHere(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Typed.")
  await say(page, () => {
    note.fake.live.enabled = false
  })
  const notice = page.locator("[data-live-notice]")
  await expect(notice).toHaveText("Live editing is off for now. Save as usual.", { timeout: 30_000 })
  await expect(state(page)).toHaveCount(0)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" And on.")
  await page.getByRole("button", { name: /^Save(, unsaved changes)?$/ }).click()
  await expect.poll(() => savedText(note), { timeout: 15_000 }).toContain("Second paragraph. And on.")
})

test("closing the tab of a private draft says once where it is", async ({ page }) => {
  const note = await liveProject(page, { live: "manual" })
  await openNote(page, note)
  await isHere(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await expect(word(page)).toHaveText("Private draft")
  await page.getByRole("tab", { name: /^note\.md/ }).locator('[data-slot="tab-close"]').click()
  await expect(page.getByText("Your draft is kept on this device.")).toBeVisible()
  await openNote(page, note)
  await expect(source(page)).toContainText("Private.", { timeout: 30_000 })
  await expect(word(page)).toHaveText("Private draft")
})

test("the phone app, whose header is its own, opens the same menu from the file's actions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.addInitScript(() => {
    if (window !== window.top) return
    const mark = () => document.documentElement?.setAttribute("data-native-chrome", "1")
    mark()
    new MutationObserver(mark).observe(document, { childList: true })
    window.addEventListener("elaborating:chrome-state:v1", (event) => Object.assign(window, { chrome_: (event as CustomEvent).detail }))
  })
  const note = await liveProject(page, { live: "manual" })
  await page.goto(new URL(`projects/${note.id}/${note.path}`, APP_URL).href)
  await expect(rendered(page)).toContainText("Plan", { timeout: 30_000 })
  await isHere(note)
  await expect(state(page)).toHaveCount(0)
  const command = () =>
    page.evaluate((label) => {
      const { scope, actions } = (window as unknown as { chrome_: { scope: string; actions: { id: string; label: string }[] } }).chrome_
      const id = actions.find((action) => action.label === label)?.id
      if (id) window.dispatchEvent(new CustomEvent("elaborating:chrome-command:v1", { detail: { scope, id } }))
      return id !== undefined
    }, "Saving and updates")
  await expect.poll(command).toBe(true)
  await expect(menu(page)).toContainText("What you type next is private until you save.")
  await noViolations(page, '[role="menu"]')
  await menu(page).getByRole("menuitemradio", { name: "Live", exact: true }).click()
  await page.keyboard.press("Escape")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" From the app.")
  await expect.poll(() => sharedText(note), { timeout: 15_000 }).toContain("From the app.")
  // The app's header has no word for this, so the note says it.
  note.fake.offline = true
  await page.keyboard.type(" Offline.")
  await expect(page.locator("[data-live-notice]")).toContainText("Offline. Your changes are kept on this device", { timeout: 20_000 })
})

test("with live editing off a note has none of this, and asks for none of it", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await liveProject(page, { live: false })
  const asked: string[] = []
  page.on("request", (request) => asked.push(new URL(request.url()).pathname))
  await openNote(page, note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Typed.")
  await expect(page.getByRole("button", { name: /^Save(, unsaved changes)?$/ })).toBeVisible()
  await page.waitForTimeout(2000)
  for (const mark of [state(page), changes(page), people(page), page.locator("[data-live-notice]")]) await expect(mark).toHaveCount(0)
  expect(asked.filter((path) => /LiveControls|openLive|_presence|live-notes/.test(path))).toEqual([])
})

test("files that are not notes show none of it", async ({ page }) => {
  const note = await liveProject(page)
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "flow.d2", content: "a -> b\n" }])
  await page.goto(new URL(`projects/${note.id}/flow.d2`, APP_URL).href)
  await expect(page.getByRole("tab", { name: "flow.d2" })).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1500)
  for (const mark of [state(page), changes(page), people(page)]) await expect(mark).toHaveCount(0)
})

for (const control of ["state", "people", "changes", "seen"] as const)
  test(`continue typing after closing the ${control} control`, async ({ page, browser }) => {
    const note = await liveProject(page)
    const needsChange = control === "changes" || control === "seen"
    // Presence can arrive before the first shared text. That text is
    // the starting point for changes, so make it distinguishable from
    // the saved file and wait for it before the other person types again.
    if (needsChange) await theyType(note, "Second", "Earlier. ")
    await openNote(page, note)
    await isHere(note)
    const other = control === "people" ? await joinNote(browser, note) : null
    try {
      if (needsChange) {
        await expect(source(page)).toContainText("Earlier. Second")
        await expect(changes(page)).toHaveCount(0)
        await theyType(note, "Third", "Theirs. ")
        await expect(source(page)).toContainText("Theirs. Third")
      }
      await caretAfter(page, "First paragraph.")
      await page.keyboard.type(" One")
      if (control === "state") {
        await state(page).click()
        await expect(menu(page)).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(menu(page)).toHaveCount(0)
      } else if (control === "people") {
        await people(page).click()
        await expect(page.getByRole("dialog", { name: "Also in this note" })).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(page.getByRole("dialog", { name: "Also in this note" })).toHaveCount(0)
      } else {
        await changes(page).click()
        await panel(page).getByRole("button", { name: control === "seen" ? "Mark as seen" : "Close", exact: true }).click()
        await expect(panel(page)).toHaveCount(0)
      }
      await page.keyboard.type(" and two.")
      await expect.poll(() => sharedText(note), { timeout: 15_000 }).toContain("First paragraph. One and two.")
      await expect(word(page)).toHaveText("Live")
    } finally {
      await other?.close()
    }
  })

test("a narrow private draft keeps its save menu and regains its tab after changes close", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 760 })
  const note = await liveProject(page, { live: "manual" })
  await openNote(page, note)
  await isHere(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await theyType(note, "Third", "Theirs. ")
  await openChanges(page)
  await expect(panel(page)).toBeVisible()
  await expect(state(page)).toBeVisible()
  await expect(state(page)).toHaveAccessibleName(/Private/)
  await state(page).click()
  await expect(menu(page).getByRole("menuitemradio", { name: "Save by hand", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu(page)).toHaveCount(0)
  // Holding the press while the panel closes moves the button out from
  // under the mouse. Releasing at the same spot must leave the menu open.
  await openChanges(page)
  await expect(panel(page)).toBeVisible()
  await state(page).click({ delay: 250 })
  await expect(menu(page).getByRole("menuitemradio", { name: "Save by hand", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu(page)).toHaveCount(0)
  // Opening another live control closes the panel. Reopen and close
  // the panel itself to cover the change in available tab width.
  await expect(panel(page)).toHaveCount(0)
  await openChanges(page)
  await panel(page).getByRole("button", { name: "Close", exact: true }).click()
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole("tab", { name: /^note\.md/ })).toBeVisible()
  // Reserve room for the tab even on platforms with a long shortcut.
  const save = page.getByRole("button", { name: "Save", exact: true })
  await expect(save).toBeVisible()
  await expect(save.locator("span[aria-hidden=true]")).toHaveCount(1)
  await expect(save.locator("span[aria-hidden=true]")).toBeHidden()
  await expect(page.getByRole("button", { name: "1 more open file" })).toHaveCount(0)
  expect(await wrongInLine(page)).toEqual([])
  expect(sharedText(note)).not.toContain("Mine.")
})

test.describe("phone file actions", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("Version history stays under the same finger when a live note finishes opening", { tag: "@mobile-parity" }, async ({ page }) => {
    const note = await liveProject(page, { live: "manual" })
    let release!: () => void
    const ready = new Promise<void>((resolve) => { release = resolve })
    await page.route("**/rest/v1/rpc/read_live_note", async (route) => {
      await ready
      await route.fallback()
    })
    try {
      await page.goto(new URL(`projects/${note.id}/${note.path}`, APP_URL).href)
      const actions = page.getByRole("button", { name: "File actions", exact: true })
      await actions.click()
      const history = page.getByRole("menuitem", { name: "Version history", exact: true })
      await expect(history).toBeInViewport()
      const reload = page.getByRole("menuitem", { name: "Reload", exact: true })
      await expect(reload).toBeVisible()
      const before = (await history.boundingBox())!
      release()
      await isHere(note)
      await expect(page.locator("[data-live-word]").first()).toBeVisible()
      await quiet(note.fake)
      await expect(reload).toBeDisabled()
      await expect(page.getByRole("menuitem", { name: "Suggest changes", exact: true })).toBeEnabled()
      const after = (await history.boundingBox())!
      expect(Math.abs(after.y - before.y)).toBeLessThan(2)
      await page.touchscreen.tap(before.x + before.width / 2, before.y + before.height / 2)
      const dialog = page.getByRole("dialog", { name: "Version history", exact: true })
      await expect(dialog).toBeVisible()
      await expect(dialog.locator("summary").first()).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(dialog).toBeHidden()
      await actions.click()
      await expect(history).toBeVisible()
      await expect(reload).toHaveCount(0)
    } finally {
      release()
    }
  })
})

test("an incoming edit keeps the last arrow movement even before the browser reports it", async ({ page }) => {
  const note = await liveProject(page, { content: "# Plan\n\nAnn:\n\nBen: previous words\n" })
  await openNote(page, note, "Rendered")
  await isHere(note)
  const editor = rendered(page)
  const line = editor.getByText("Ben: previous words", { exact: true })
  await line.click()
  await line.evaluate((element) => {
    const selection = document.getSelection()!
    selection.collapse(element.firstChild, 3)
    document.dispatchEvent(new Event("selectionchange"))
    // Leave the native arrow movement waiting for its selectionchange.
    const hold = (event: Event) => event.stopImmediatePropagation()
    window.addEventListener("selectionchange", hold, true)
    window.addEventListener("resume-selection", () => {
      window.removeEventListener("selectionchange", hold, true)
      document.dispatchEvent(new Event("selectionchange"))
    }, { once: true })
  })
  await page.keyboard.press("ArrowRight")
  const place = () => editor.evaluate(() => {
    const caret = document.getSelection()!
    return caret.focusNode?.textContent?.slice(0, caret.focusOffset)
  })
  expect(await place()).toBe("Ben:")
  await theyType(note, "Ann:", "Also ")
  await expect(editor).toContainText("Also Ann:")
  expect(await place()).toBe("Ben:")
  await editor.evaluate(() => window.dispatchEvent(new Event("resume-selection")))
  await page.keyboard.type(" New")
  await expect(editor).toContainText("Ben: New previous words")
  await expect.poll(() => sharedText(note), { timeout: 20_000 }).toContain("Ben: New previous words")
})
