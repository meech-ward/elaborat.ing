import type { Locator, Page, Route } from "@playwright/test"
import AxeBuilder from "./axe.ts"
import { person, somebodyElse } from "./fake-supabase.ts"
import { expect, test } from "./fixtures.ts"
import { agentWrites, caretAfter, changes, chooseMode, isHere, joinNote, liveProject, NOTE, openNote, rendered, savedText, sharedText, source, theyType, word, type LiveNote } from "./live-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Restore in the version history, and Revert of an agent's change, in a note
// that people are typing in. The server does both, in the text as it is then.

test.describe.configure({ timeout: 120_000 })

const DESKTOP = { width: 1280, height: 900 }
const PHONE = { width: 390, height: 844 }
/** The phone profiles run the second one. */
const WIDTHS = [["", DESKTOP, []], [", on a phone's width", PHONE, ["@mobile-parity"]]] as const
/** The second version of the note. The first is NOTE. */
const LATER = NOTE.replace("Third", "The third")

const fileOf = (note: LiveNote) => ({ project_id: note.id, file_id: note.fake.live.note(note.id, note.path).fileId })
const versionsOf = (note: LiveNote) => note.fake.server.versionsOf(note.id, fileOf(note).file_id)
const newest = (note: LiveNote) => versionsOf(note).at(-1)!.version
/** The versions that were made by a restore, or by undoing an agent's change. */
const made = (note: LiveNote, origin: "restore" | "revert") => versionsOf(note).filter((version) => version.origin === origin)
const saveTyped = (note: LiveNote) => note.fake.live.rpc(somebodyElse.id, "save_live_note", fileOf(note))
const actionOf = (route: Route) => (route.request().postDataJSON() as { action?: string } | null)?.action
/** How often the page asked the service for this. */
const asked = (note: LiveNote, action: string) =>
  note.fake.requests.filter((request) => request.url().endsWith("/functions/v1/live-notes") && (request.postDataJSON() as { action?: string } | null)?.action === action).length

/** A note with two versions, which somebody else can change too. */
async function twoVersions(page: Page, options: Parameters<typeof liveProject>[1] = {}, later = LATER): Promise<{ note: LiveNote; second: number }> {
  const note = await liveProject(page, options)
  note.fake.server.names.set(somebodyElse.id, "Grace")
  await note.fake.server.remote(options.role ? somebodyElse.id : person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: note.path, content: later, base_version: 1 }])
  return { note, second: newest(note) }
}
/** Somebody else types a word every moment, and the server makes versions of it, until they stop. Then it says how many words. */
function typing(note: LiveNote, before: string) {
  let on = true,
    words = 0
  const done = (async () => {
    while (on) {
      await theyType(note, before, `w${words++} `)
      if (words % 3 === 0) await saveTyped(note)
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
  })()
  return { words: () => words, stop: async () => ((on = false), await done, words) }
}

const history = (page: Page) => page.getByRole("dialog", { name: "Version history", exact: true })
const row = (page: Page, version: number) => history(page).locator("summary").filter({ hasText: new RegExp(`^Version ${version}\\b`) }).locator("..")
async function openHistory(page: Page) {
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Version history", exact: true }).click()
  await expect(history(page).locator("summary").filter({ hasText: /^Version/ }).first()).toBeVisible()
}
/** Opens one version of the list, which has its text and its button then. */
async function show(page: Page, version: number): Promise<Locator> {
  const details = row(page, version)
  await details.locator(":scope > summary").click()
  await expect(details.locator(".view-lines").last()).toBeVisible({ timeout: 30_000 })
  return details
}
const restore = (details: Locator, version: number) => details.getByRole("button", { name: `Restore version ${version}`, exact: true })
const says = (details: Locator) => details.getByRole("status")

/** A project with another file, for when the note is not open. */
async function withAnother(page: Page, options: Parameters<typeof liveProject>[1] = {}): Promise<LiveNote> {
  const note = await liveProject(page, options)
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "other.d2", content: "a -> b\n" }])
  return note
}
async function openAnother(page: Page, note: LiveNote) {
  await page.goto(new URL(`projects/${note.id}/other.d2`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 30_000 })
}
/** Nobody hears whether the notes are live until `answer`. */
async function holdTheAnswer(page: Page) {
  let questions = 0,
    answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route("**/rest/v1/rpc/read_live_note", async (route) => {
    questions++
    await held
    await route.fallback()
  })
  return { questions: () => questions, answer: () => answer() }
}
/** What the page asked about live notes, by name. */
const liveRequests = (note: LiveNote) => note.fake.requests.map((request) => new URL(request.url()).pathname.split("/").pop()!).filter((name) => /live/.test(name))

const agentsView = (page: Page) => page.getByRole("dialog", { name: "Agent changes", exact: true })
async function openAgents(page: Page): Promise<Locator> {
  // A phone has it with the project's files.
  const back = page.getByRole("button", { name: "Back to files and projects" })
  if (await back.isVisible()) await back.click()
  await page.getByRole("button", { name: /^Agent changes/ }).click()
  const change = agentsView(page).getByRole("article").first()
  await expect(change).toBeVisible()
  return change
}
/** The newest change, once it is not new any more. */
async function openEarlier(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: /^Agent changes/ }).click()
  await agentsView(page).getByRole("button", { name: "Show earlier", exact: true }).click()
  return agentsView(page).getByRole("article").first()
}
const revert = (change: Locator) => change.getByRole("button", { name: "Revert", exact: true })

/** Three presses in half a second, as an impatient person's. */
async function pressThreeTimes(page: Page, button: Locator) {
  const { x, y, width, height } = (await button.boundingBox())!
  await page.mouse.move(x + width / 2, y + height / 2)
  for (let press = 0; press < 3; press++) {
    await page.mouse.down()
    await page.waitForTimeout(60)
    await page.mouse.up()
    await page.waitForTimeout(90)
  }
}
const noViolations = async (page: Page) =>
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html).join(" ")}`)).toEqual([])
/** Closes the menu that stays open after a choice. */
async function choose(page: Page, mode: string) {
  await chooseMode(page, mode)
  for (let times = 0; times < 3 && (await page.getByRole("menu").count()); times++) await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
}

test.describe("Restore", () => {
  for (const [where, viewport, tag] of WIDTHS)
    test(`a version is restored while somebody else types, once however often it is pressed${where}`, { tag: [...tag] }, async ({ page }) => {
      await page.setViewportSize(viewport)
      const { note, second } = await twoVersions(page)
      await openNote(page, note)
      await isHere(note)
      const theirs = typing(note, "Second")
      await openHistory(page)
      const loaded = newest(note)
      const first = await show(page, 1),
        button = restore(first, 1),
        restored = first.getByRole("button", { name: "Restored", exact: true })
      // The note got newer versions since the list loaded.
      await expect.poll(() => newest(note)).toBeGreaterThan(loaded + 2)
      await expect(button).toBeEnabled()
      await button.scrollIntoViewIfNeeded()
      const place = (await button.boundingBox())!
      await pressThreeTimes(page, button)

      await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
      await expect(restored).toBeDisabled()
      expect(made(note, "restore").map(({ originVersion }) => originVersion)).toEqual([1])
      expect(asked(note, "restore")).toBe(1)
      // The list has it without being opened again, and what was pressed is where it was.
      await expect(row(page, made(note, "restore")[0].version).locator("summary")).toContainText("Restored version 1")
      await expect.poll(async () => Math.abs((await restored.boundingBox())!.y - place.y)).toBeLessThanOrEqual(1)
      await noViolations(page)

      // Whoever types goes on in the restored text.
      const then = theirs.words()
      await expect.poll(() => theirs.words()).toBeGreaterThan(then + 1)
      const words = await theirs.stop()
      expect(sharedText(note)).toMatch(/^# Plan\n\nFirst paragraph\.\n\n(w\d+ )+Second paragraph\.\n\nThird paragraph\.\n$/)
      expect(sharedText(note)).toContain(`w${words - 1} Second`)

      // Another version can be restored right away. Only the last one is spoken of.
      const other = await show(page, second)
      await restore(other, second).click()
      await expect(says(other)).toHaveText(`Version ${second} is restored for everyone.`)
      await expect(restore(first, 1)).toBeEnabled()
      await expect(says(first)).toHaveText("")
      expect(made(note, "restore").map(({ originVersion }) => originVersion)).toEqual([1, second])
      expect(sharedText(note)).toBe(LATER)
      await page.keyboard.press("Escape")
      await expect(history(page)).toHaveCount(0)
      await expect(source(page)).toContainText("The third paragraph.")
    })

  test("the button stays where it is in a list that ends on the screen too", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1900 })
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    await openHistory(page)
    const first = await show(page, 1),
      place = (await restore(first, 1).boundingBox())!
    await theyType(note, "Second", "Theirs. ")
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    await expect(row(page, made(note, "restore")[0].version)).toBeVisible()
    await expect.poll(async () => Math.abs((await first.getByRole("button", { name: "Restored", exact: true }).boundingBox())!.y - place.y)).toBeLessThanOrEqual(1)
    // The combined comparison gains another line just as the person
    // presses the same spot, before the browser has delivered its resize.
    const restored = first.getByRole("button", { name: "Restored", exact: true })
    await first.evaluate(row => {
      document.addEventListener("pointerdown", () => { row.style.marginTop = "24px" }, { capture: true, once: true })
    })
    await page.mouse.click(place.x + 12, place.y + place.height / 2)
    await expect.poll(async () => Math.abs((await restored.boundingBox())!.y - place.y)).toBeLessThanOrEqual(1)
    expect(asked(note, "restore")).toBe(1)
    // A line can disappear and return during the same press. The browser
    // clamps the scroll position as soon as it lays out the shorter list,
    // before the scroll or resize listener has a chance to run.
    await first.evaluate(row => {
      document.addEventListener("pointerdown", () => {
        row.style.marginTop = "0px"
        row.getBoundingClientRect()
        row.style.marginTop = "24px"
      }, { capture: true, once: true })
    })
    await page.mouse.click(place.x + 12, place.y + place.height / 2)
    await expect.poll(async () => Math.abs((await restored.boundingBox())!.y - place.y)).toBeLessThanOrEqual(1)
    expect(asked(note, "restore")).toBe(1)
    // Something else is pressed, and the list goes on as ever.
    await show(page, made(note, "restore")[0].version)
    await expect(first.getByRole("button", { name: "Restored", exact: true })).toBeVisible()
  })

  test("everyone in the note sees a restored version as one change, in place", async ({ page, browser }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    const grace = await joinNote(browser, note)
    await caretAfter(grace.page, "First paragraph.")
    await grace.page.keyboard.type(" Grace")
    await expect.poll(() => sharedText(note)).toContain("First paragraph. Grace")

    await openHistory(page)
    const first = await show(page, 1)
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    await expect(source(grace.page)).toContainText("Third paragraph.")
    await expect(source(grace.page)).not.toContainText("The third")
    await expect(changes(grace.page)).toHaveAccessibleName("person@example.com changed most of the note since you last looked")
    // It is their own change, for the person who did it.
    await expect(changes(page)).toHaveCount(0)
    // Grace still has the caret where she was, and types on there.
    await grace.page.keyboard.type(" goes on.")
    await expect.poll(() => sharedText(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. goes on."))
    expect(made(note, "restore")).toHaveLength(1)
    await grace.close()
  })

  test("somebody who reads a long note in Rendered keeps their place", async ({ page, browser }) => {
    const long = (third: string) => `# Plan\n\n${third}\n\n${Array.from({ length: 60 }, (_, at) => `Line ${at} of a long note.`).join("\n\n")}\n`
    const { note } = await twoVersions(page, { content: long("There was more here.\n\nAnd here.\n\nThird paragraph.") }, long("The third paragraph."))
    await openNote(page, note)
    await isHere(note)
    const grace = await joinNote(browser, note, "Rendered"),
      line = rendered(grace.page).getByText("Line 30 of")
    await line.scrollIntoViewIfNeeded()
    await rendered(grace.page).evaluate((element) => element.setAttribute("data-same", ""))
    await grace.page.waitForTimeout(500)
    const place = (await line.boundingBox())!
    await openHistory(page)
    const first = await show(page, 1)
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    await expect(rendered(grace.page)).toContainText("There was more here.")
    await expect.poll(async () => Math.abs((await line.boundingBox())!.y - place.y)).toBeLessThanOrEqual(1)
    await expect(rendered(grace.page)).toHaveAttribute("data-same", "")
    await grace.close()
  })

  test("Live: what was typed and did not arrive yet goes first, and is in the version before", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    let arrive = () => {}
    const slow = new Promise<void>((resolve) => (arrive = resolve))
    await page.route("**/functions/v1/live-notes", async (route) => {
      if (actionOf(route) === "update") await slow
      await route.fallback()
    })
    await caretAfter(page, "First paragraph.")
    await page.keyboard.type(" Typed just now.")
    await openHistory(page)
    const first = await show(page, 1)
    await restore(first, 1).click()
    await expect(first.getByRole("button", { name: "Restoring…", exact: true })).toBeDisabled()
    await page.waitForTimeout(1_000)
    expect(asked(note, "restore")).toBe(0)
    arrive()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    const [before, restored] = versionsOf(note).slice(-2)
    expect(before).toMatchObject({ origin: "save", content: LATER.replace("First paragraph.", "First paragraph. Typed just now.") })
    expect(restored).toMatchObject({ origin: "restore", originVersion: 1, content: NOTE })
    // It can be read in the list, and restored from there.
    const typed = await show(page, before.version)
    await expect(typed.locator(".editor.modified")).toContainText("Typed just now.")
    await expect(restore(typed, before.version)).toBeEnabled()
    // Undo in the note is for what was typed in it.
    await page.keyboard.press("Escape")
    await caretAfter(page, "First paragraph.")
    await page.keyboard.press("ControlOrMeta+z")
    await page.waitForTimeout(700)
    expect(sharedText(note)).toBe(NOTE)
  })

  for (const mode of ["Save by hand", "Save by hand, and take in changes by hand"] as const)
    test(`${mode}: a private draft stays private, on top of the restored text`, async ({ page }) => {
      const { note } = await twoVersions(page)
      await openNote(page, note)
      await isHere(note)
      await choose(page, mode)
      await caretAfter(page, "First paragraph.")
      await page.keyboard.type(" Private words.")
      await expect(word(page)).toHaveText("Private draft")
      // Somebody else's text comes meanwhile. With changes taken in by hand it waits.
      await theyType(note, "Second", "Theirs. ")
      await saveTyped(note)
      if (mode === "Save by hand") await expect(source(page)).toContainText("Theirs. Second")
      else await expect(changes(page)).toBeVisible()

      await openHistory(page)
      await expect(history(page)).toContainText("Your private draft stays too, on top of that text.")
      const first = await show(page, 1)
      await restore(first, 1).click()
      await expect(says(first)).toHaveText("Version 1 is restored for everyone. Your private draft is still here, on top of that text.")
      expect(sharedText(note)).toBe(NOTE)
      expect(made(note, "restore")).toHaveLength(1)
      await noViolations(page)
      await page.keyboard.press("Escape")
      // Whoever restored it sees it, and nothing waits any more.
      await expect(source(page)).toContainText("First paragraph. Private words.")
      await expect(source(page)).toContainText("Third paragraph.")
      await expect(source(page)).not.toContainText("The third")
      await expect(source(page)).not.toContainText("Theirs.")
      await expect(word(page)).toHaveText("Private draft")
      await expect(changes(page)).toHaveCount(0)
      await page.keyboard.press("ControlOrMeta+s")
      await expect.poll(() => sharedText(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. Private words."))
    })

  test("a version that people typed on in is not restored unseen: the list shows its newer text", async ({ page }) => {
    const { note } = await twoVersions(page)
    await theyType(note, "Second", "One. ")
    await saveTyped(note)
    const old = newest(note)
    await openNote(page, note)
    await isHere(note)
    await openHistory(page)
    const typed = await show(page, old)
    await expect(typed.locator(".editor.modified")).toContainText("One. Second")
    await theyType(note, "Second", "Two. ")
    await saveTyped(note)
    const now = newest(note)
    expect(now).toBeGreaterThan(old)
    await restore(typed, old).click()
    const grown = row(page, now)
    await expect(says(grown)).toHaveText(`Not restored: people typed on in version ${old}. It is version ${now} now, with newer text. Look at it again before you restore it.`)
    expect(made(note, "restore")).toEqual([])
    // Still open, with the text it has now.
    await expect(row(page, old)).toHaveCount(0)
    await expect(grown.locator(".editor.modified")).toContainText("One. Two. Second")
    await agentWrites(note, "First paragraph.", "The agent's paragraph.")
    await restore(grown, now).click()
    await expect(says(grown)).toHaveText(`Version ${now} is restored for everyone.`)
    expect(sharedText(note)).toBe(LATER.replace("Second", "One. Two. Second"))
  })

  test("without an answer it is not certain, and pressed again it still happens once", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    // One answer that is lost is asked for again by itself.
    note.fake.live.dropNextReply = true
    await openHistory(page)
    const first = await show(page, 1)
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    expect(asked(note, "restore")).toBe(2)
    expect(made(note, "restore")).toHaveLength(1)

    let lost = true
    await page.route("**/functions/v1/live-notes", async (route) => {
      if (!lost || actionOf(route) !== "restore") return route.fallback()
      await note.fake.live.request(person.id, route.request().postDataJSON() as Record<string, unknown>)
      await route.abort("failed")
    })
    const second = versionsOf(note)[1].version,
      other = await show(page, second)
    await restore(other, second).click()
    await expect(says(other)).toHaveText(`The server did not answer, so it is not certain that version ${second} is restored. Press Restore again: it happens only once.`, { timeout: 30_000 })
    await theyType(note, "Second", "Theirs. ")
    lost = false
    await restore(other, second).click()
    await expect(says(other)).toHaveText(`Version ${second} is restored for everyone.`)
    expect(made(note, "restore").map(({ originVersion }) => originVersion)).toEqual([1, second])
    // What somebody typed after it happened is still there.
    expect(sharedText(note)).toBe(LATER.replace("Second", "Theirs. Second"))
  })

  test("offline, and with nothing to change, it says so", async ({ page }) => {
    const { note, second } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    await openHistory(page)
    const latest = await show(page, second),
      first = await show(page, 1),
      offline = "Not restored: there is no connection. Try again when you are online."
    // The browser knows that it is offline.
    await page.context().setOffline(true)
    await restore(first, 1).click()
    await expect(says(first)).toHaveText(offline)
    await page.context().setOffline(false)
    await restore(latest, second).click()
    await expect(says(latest)).toHaveText(`The note has the text of version ${second} already.`)
    await expect(says(first)).toHaveText("")
    expect(asked(note, "restore")).toBe(1)
    // It does not know, and nothing arrives.
    note.fake.offline = true
    await restore(first, 1).click()
    await expect(says(first)).toHaveText(offline)
    expect(asked(note, "restore")).toBe(1)
    note.fake.offline = false
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    expect(made(note, "restore")).toHaveLength(1)
  })

  for (const [what, happens, why] of [
    ["the person may only read now", (note: LiveNote) => note.fake.server.share(note.id, person.id, "viewer"), "you cannot change this note any more."],
    ["the project is archived", (note: LiveNote) => note.fake.server.remote(somebodyElse.id).archiveProject(note.id), "this project is archived. Nobody can change its notes."],
  ] as const)
    test(`when ${what}, Restore says so`, async ({ page, appErrors }) => {
      // The note and its project say it too.
      appErrors.expect("You can no longer change this project.")
      const { note } = await twoVersions(page, { role: "editor" })
      await openNote(page, note)
      await isHere(note)
      await openHistory(page)
      const first = await show(page, 1)
      await expect(restore(first, 1)).toBeEnabled()
      await happens(note)
      await restore(first, 1).click()
      await expect(says(first)).toHaveText(`Not restored: ${why}`)
      expect(made(note, "restore")).toEqual([])
      // Once the project knows it, there is no button any more. The sentence stays.
      await page.evaluate(() => window.dispatchEvent(new Event("focus")))
      await expect(first.getByRole("button", { name: /^Restore/ })).toHaveCount(0, { timeout: 20_000 })
      await expect(says(first)).toHaveText(`Not restored: ${why}`)
    })

  test("a note that changes too quickly says so, and is asked for again first", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    let busy = true
    await page.route("**/functions/v1/live-notes", (route) =>
      busy && actionOf(route) === "restore" ? route.fulfill({ status: 409, json: { error: "This note is changing quickly. Try again.", code: "busy" } }) : route.fallback())
    await openHistory(page)
    const first = await show(page, 1)
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Not restored: this note is changing quickly. Try again in a moment.", { timeout: 30_000 })
    busy = false
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    expect(made(note, "restore")).toHaveLength(1)
  })

  test("switched off meanwhile, it says so, and then it is an ordinary save", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    await openHistory(page)
    await page.route("**/functions/v1/live-notes", async (route) => {
      if (actionOf(route) === "restore") note.fake.live.enabled = false
      await route.fallback()
    })
    const first = await show(page, 1)
    await restore(first, 1).click()
    await expect(says(first)).toHaveText("Not restored: live editing was switched off just now. Close this list and open it again, then restore the version.")
    expect(savedText(note)).toBe(LATER)
    await page.keyboard.press("Escape")
    await openHistory(page)
    const again = await show(page, 1)
    await restore(again, 1).click()
    await expect(says(again)).toHaveText("Version 1 saved on this device as a new save. Sync checks the server revision.")
    await expect.poll(() => savedText(note)).toBe(NOTE)
    expect(asked(note, "restore")).toBe(1)
  })

  test("with the keyboard the focus stays on the button", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    await openHistory(page)
    const first = await show(page, 1)
    await restore(first, 1).focus()
    await page.keyboard.press("Enter")
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    await expect(first.getByRole("button", { name: "Restored", exact: true })).toBeFocused()
    await page.keyboard.press("Enter")
    await page.waitForTimeout(500)
    expect(asked(note, "restore")).toBe(1)
  })
})

test.describe("Revert", () => {
  for (const [where, viewport, tag] of WIDTHS)
    test(`an agent's change is undone while somebody else types, and what they wrote stays${where}`, { tag: [...tag] }, async ({ page }) => {
      await page.setViewportSize(viewport)
      const note = await liveProject(page)
      note.fake.server.names.set(somebodyElse.id, "Grace")
      await openNote(page, note)
      await isHere(note)
      await agentWrites(note, "Third paragraph.", "The agent's third paragraph.")
      const written = newest(note)
      const theirs = typing(note, "Second")
      await expect.poll(() => newest(note)).toBeGreaterThan(written + 2)
      const change = await openAgents(page)
      await expect(change).toContainText(`changed, version ${written}`)
      await expect(revert(change)).toBeEnabled()
      await expect(change.getByText("Changed again since")).toHaveCount(0)
      await revert(change).scrollIntoViewIfNeeded()
      await pressThreeTimes(page, revert(change))

      await expect(says(change)).toHaveText("Reverted for everyone. Nothing else in the note changed.")
      await expect(revert(change)).toBeDisabled()
      expect(made(note, "revert").map(({ originVersion }) => originVersion)).toEqual([written])
      expect(asked(note, "revert")).toBe(1)
      await noViolations(page)
      const words = await theirs.stop()
      expect(sharedText(note)).toMatch(/^# Plan\n\nFirst paragraph\.\n\nw0 (w\d+ )+Second paragraph\.\n\nThird paragraph\.\n$/)
      expect(sharedText(note)).toContain(`w${words - 1} Second`)
    })

  test("with the keyboard the focus stays on its button", async ({ page }) => {
    const note = await liveProject(page)
    await openNote(page, note)
    await isHere(note)
    await agentWrites(note, "Third paragraph.", "The agent's third paragraph.")
    const change = await openAgents(page)
    await revert(change).focus()
    await page.keyboard.press("Enter")
    await expect(says(change)).toHaveText("Reverted for everyone. Nothing else in the note changed.")
    await expect(revert(change)).toBeFocused()
    await page.keyboard.press("Enter")
    await page.waitForTimeout(500)
    expect(asked(note, "revert")).toBe(1)
  })

  test("it is refused only when the same text was changed since", async ({ page }) => {
    const note = await liveProject(page)
    await openNote(page, note)
    await isHere(note)
    await agentWrites(note, "Third paragraph.", "The agent's third paragraph.")
    const change = await openAgents(page)
    await expect(revert(change)).toBeEnabled()
    await theyType(note, "third paragraph", "own ")
    await revert(change).click()
    await expect(says(change)).toHaveText("Not reverted: someone changed the same text since. Change it back by hand, or restore an earlier version from the version history.")
    expect(made(note, "revert")).toEqual([])
    expect(sharedText(note)).toContain("The agent's own third paragraph.")
    await expect(revert(change)).toBeEnabled()
    // By hand, and then there is nothing left to undo.
    await note.fake.live.request(somebodyElse.id, { action: "restore", ...fileOf(note), mutation_id: crypto.randomUUID(), version: 1 })
    await revert(change).click()
    await expect(says(change)).toHaveText("The note does not have this change any more.")
    await expect(revert(change)).toBeDisabled()
  })

  test("with changes taken in by hand, it waits with the others that wait", async ({ page }) => {
    const note = await liveProject(page)
    note.fake.server.names.set(somebodyElse.id, "Grace")
    await agentWrites(note, "Third paragraph.", "The agent's third paragraph.")
    await openNote(page, note)
    await isHere(note)
    await choose(page, "Save by hand, and take in changes by hand")
    await caretAfter(page, "First paragraph.")
    await page.keyboard.type(" Private words.")
    await theyType(note, "Second", "Theirs. ")
    await expect(changes(page)).toBeVisible()
    const change = await openAgents(page)
    await revert(change).click()
    await expect(says(change)).toHaveText("Reverted for everyone. Nothing else in the note changed. You see it when you take in changes.")
    expect(sharedText(note)).toBe(NOTE.replace("Second", "Theirs. Second"))
    await page.keyboard.press("Escape")
    await expect(source(page)).toContainText("The agent's third paragraph.")
    await expect(source(page)).toContainText("Private words.")
    await expect(source(page)).not.toContainText("Theirs.")
  })

  test("a note that is not open here is reverted too, and its project is asked once whether its notes are live", async ({ page }) => {
    const note = await withAnother(page)
    await agentWrites(note, "Third paragraph.", "The agent's third paragraph.")
    await theyType(note, "Second", "Theirs. ")
    await saveTyped(note)
    const { questions, answer } = await holdTheAnswer(page)
    await openAnother(page, note)
    const change = await openAgents(page)
    await expect.poll(questions).toBe(1)
    // Until it is known nothing is said that the answer would take back.
    await expect(revert(change)).toBeDisabled()
    await expect(change.getByText("Changed again since")).toHaveCount(0)
    answer()
    await expect(revert(change)).toBeEnabled()
    await revert(change).click()
    await expect(says(change)).toHaveText("Reverted for everyone. Nothing else in the note changed.")
    expect(sharedText(note)).toBe(NOTE.replace("Second", "Theirs. Second"))
    expect(made(note, "revert")).toHaveLength(1)
    expect(questions()).toBe(1)
  })

  for (const live of [true, false])
    test(`pressed before it is known whether notes are live, it waits for the answer: ${live ? "they are" : "they are not"}`, async ({ page }) => {
      const note = await withAnother(page, { live })
      await note.fake.agentChanges.save(person.id, note.id, note.path, LATER)
      const { questions, answer } = await holdTheAnswer(page)
      await openAnother(page, note)
      const change = await openAgents(page)
      await expect.poll(questions).toBe(1)
      // The agent's version is the newest, so nothing is in the way of either.
      await expect(revert(change)).toBeEnabled()
      await revert(change).click()
      await expect(change.getByRole("button", { name: "Reverting…", exact: true })).toBeDisabled()
      await page.waitForTimeout(500)
      expect(savedText(note)).toBe(LATER)
      answer()
      await expect(says(change)).toHaveText(live ? "Reverted for everyone. Nothing else in the note changed." : "Reverted: version 1's text is saved as a new version.")
      await expect.poll(() => savedText(note)).toBe(NOTE)
      expect(made(note, "revert")).toHaveLength(live ? 1 : 0)
      expect(questions()).toBe(1)
    })

  test("a draft from before the note was live goes into it first, and stays on top of the text", async ({ page }) => {
    const note = await withAnother(page, { live: false })
    // An ordinary save, by the agent of someone who has no page open.
    await note.fake.agentChanges.save(person.id, note.id, note.path, NOTE.replace("Third", "The agent's third"))
    await openNote(page, note)
    await caretAfter(page, "First paragraph.")
    await page.keyboard.type(" An old draft.")
    await expect(source(page)).toContainText("An old draft.")
    await page.waitForTimeout(1_500)
    note.fake.live.enabled = true
    page.on("dialog", (dialog) => void dialog.accept())
    await openAnother(page, note)
    const change = await openAgents(page)
    await expect(change).toContainText("Unsynced edits on this device. Open the note first.")
    await expect(revert(change)).toBeDisabled()
    await change.getByRole("button", { name: "Open", exact: true }).click()
    await showView(page, "Source")
    await isHere(note)
    await expect(page.getByText("You have changes from before that nobody else has seen.")).toBeVisible({ timeout: 20_000 })
    const again = await openEarlier(page)
    await revert(again).click()
    await expect(says(again)).toHaveText("Reverted for everyone. Nothing else in the note changed.")
    expect(sharedText(note)).toBe(NOTE)
    await page.keyboard.press("Escape")
    await expect(source(page)).toContainText("First paragraph. An old draft.")
    await expect(source(page)).toContainText("Third paragraph.")
    await expect(source(page)).not.toContainText("The agent's third")
    expect(sharedText(note)).toBe(NOTE)
  })

  test("a file that an agent made is deleted by an ordinary save, as before", async ({ page }) => {
    const note = await liveProject(page)
    await note.fake.agentChanges.save(person.id, note.id, "made.md", "# Made by an agent\n")
    await openNote(page, note)
    await isHere(note)
    const change = await openAgents(page)
    await expect(change).toContainText("made.md")
    await revert(change).click()
    await expect(says(change)).toHaveText("Reverted: made.md is deleted, as it was before.")
    await expect.poll(() => note.fake.server.projects.get(note.id)!.files.has("made.md")).toBe(false)
    expect(asked(note, "revert")).toBe(0)
  })
})

test.describe("with a finger", () => {
  test.use({ viewport: PHONE, hasTouch: true })

  /** How many pixels of its height a finger can press. */
  const height = (button: Locator) =>
    button.evaluate((element) => {
      element.scrollIntoView({ block: "center" })
      const { left, width, top, bottom } = element.getBoundingClientRect()
      const hits = (y: number) => element.contains(document.elementFromPoint(left + width / 2, y))
      let from = Math.round((top + bottom) / 2),
        to = from
      while (hits(from - 1)) from--
      while (hits(to + 1)) to++
      return to - from + 1
    })

  test("both buttons are large enough, and a tap does it", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    await agentWrites(note, "First paragraph.", "The agent's first paragraph.")
    const change = await openAgents(page)
    if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) expect(await height(revert(change))).toBeGreaterThanOrEqual(44)
    await revert(change).tap()
    await expect(says(change)).toHaveText("Reverted for everyone. Nothing else in the note changed.")
    expect(sharedText(note)).toBe(LATER)

    await openNote(page, note)
    await openHistory(page)
    const first = await show(page, 1)
    if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) expect(await height(restore(first, 1))).toBeGreaterThanOrEqual(44)
    await restore(first, 1).tap()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    expect(sharedText(note)).toBe(NOTE)
  })

  test("what they say comes onto the screen, also when the button is at its end", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    await openHistory(page)
    const first = await show(page, 1),
      toTheEnd = (button: Locator) => button.evaluate((element) => element.scrollIntoView({ block: "end" }))
    note.fake.offline = true
    await toTheEnd(restore(first, 1))
    await expect(says(first)).not.toBeInViewport()
    await restore(first, 1).tap()
    await expect(says(first)).toHaveText("Not restored: there is no connection. Try again when you are online.")
    await expect(says(first)).toBeInViewport({ ratio: 1 })
    note.fake.offline = false
    // With new versions coming into the list above it too.
    await toTheEnd(restore(first, 1))
    await expect(says(first)).not.toBeInViewport()
    await restore(first, 1).tap()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    await expect(row(page, made(note, "restore")[0].version)).toBeAttached()
    await expect(says(first)).toBeInViewport({ ratio: 1 })
    await page.waitForTimeout(500)
    await expect(says(first)).toBeInViewport({ ratio: 1 })
    await page.keyboard.press("Escape")

    await agentWrites(note, "First paragraph.", "The agent's first paragraph.")
    await theyType(note, "first paragraph", "own ")
    const change = await openAgents(page)
    await expect(change.locator(".view-lines").last()).toBeVisible({ timeout: 30_000 })
    await toTheEnd(revert(change))
    await revert(change).tap()
    await expect(says(change)).toHaveText(/^Not reverted: someone changed the same text since\./)
    await expect(says(change)).toBeInViewport({ ratio: 1 })
  })

  test("whoever went on elsewhere in the list is not taken back", async ({ page }) => {
    const { note } = await twoVersions(page)
    await openNote(page, note)
    await isHere(note)
    let answer = () => {}
    const slow = new Promise<void>((resolve) => (answer = resolve))
    await page.route("**/functions/v1/live-notes", async (route) => {
      if (actionOf(route) === "restore") await slow
      await route.fallback()
    })
    await openHistory(page)
    const first = await show(page, 1)
    await restore(first, 1).tap()
    const title = history(page).getByText(/^Restore brings the text/)
    await title.evaluate((element) => element.scrollIntoView({ block: "start" }))
    await expect(restore(first, 1)).toHaveCount(0)
    const place = (await title.boundingBox())!
    answer()
    await expect(says(first)).toHaveText("Version 1 is restored for everyone.")
    await page.waitForTimeout(500)
    expect(Math.abs((await title.boundingBox())!.y - place.y)).toBeLessThanOrEqual(1)
  })
})

for (const role of ["viewer", "commenter"] as const)
  test(`a ${role} of a live note has no Restore and no Revert`, async ({ page }) => {
    const { note } = await twoVersions(page, { role })
    await agentWrites(note, "First paragraph.", "The agent's first paragraph.")
    await openNote(page, note)
    await isHere(note)
    await openHistory(page)
    const first = await show(page, 1)
    await expect(first.getByRole("button", { name: /^Restore/ })).toHaveCount(0)
    await expect(history(page)).not.toContainText("Restore brings")
    await page.keyboard.press("Escape")
    const change = await openAgents(page)
    await expect(change.getByRole("button", { name: "Open", exact: true })).toBeVisible()
    await expect(revert(change)).toHaveCount(0)
  })

test("with live editing off both are ordinary saves, and nothing else is asked", async ({ page }) => {
  const { note, second } = await twoVersions(page, { live: false })
  await note.fake.agentChanges.save(person.id, note.id, note.path, LATER.replace("First", "The agent's first"))
  await openNote(page, note)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 30_000 })
  const saves = () => note.fake.requests.filter((request) => request.url().endsWith("/rpc/save_files")).map((request) => (request.postDataJSON() as { changes: unknown }).changes)
  const written = newest(note)
  const change = await openAgents(page)
  await revert(change).click()
  await expect(says(change)).toHaveText(`Reverted: version ${second}'s text is saved as a new version.`)
  await expect.poll(saves).toEqual([[{ op: "put", path: note.path, content: LATER, base_version: written }]])
  await page.keyboard.press("Escape")
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 30_000 })
  await openHistory(page)
  await expect(history(page)).toContainText("Restore copies a save’s content to the current path as a new revision-checked save.")
  const first = await show(page, 1),
    reverted = newest(note)
  await restore(first, 1).click()
  await expect(says(first)).toHaveText("Version 1 saved on this device as a new save. Sync checks the server revision.")
  await expect(history(page)).toContainText("Restored. Close and reopen history to see the new save after sync.")
  await expect.poll(() => saves().at(-1)).toEqual([{ op: "put", path: note.path, content: NOTE, base_version: reverted }])
  expect(liveRequests(note)).toEqual(["read_live_note"])
})

test("with live editing off, the agents' changes ask for a project where no note was opened yet, and the note asks nothing more", async ({ page }) => {
  const note = await withAnother(page, { live: false })
  await note.fake.agentChanges.save(person.id, note.id, note.path, LATER)
  const written = newest(note)
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: note.path, content: LATER.replace("First", "My first"), base_version: written }])
  await openAnother(page, note)
  const change = await openAgents(page)
  await expect(change).toContainText("Changed again since")
  await expect(revert(change)).toBeDisabled()
  await change.getByRole("button", { name: "Open", exact: true }).click()
  await showView(page, "Source")
  await expect(source(page)).toContainText("My first paragraph.", { timeout: 30_000 })
  await page.waitForTimeout(1_500)
  expect(liveRequests(note)).toEqual(["read_live_note"])
})
