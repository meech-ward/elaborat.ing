import { fakeSupabase, person, quiet, session, signedIn, somebodyElse } from "./fake-supabase.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { address, caretAfter, file, fileList, fileMenu, isLive, join, liveProject, NOTE, openFileAction, openNote, rendered, save, shared, source, theyType, type LiveProject } from "./live-notes-support.ts"
import { chooseMode, word } from "./live-support.ts"
import { APP_URL } from "./urls.ts"

// What works with a project's files, where its notes are on live text: the
// list, moves, deletes, copies and downloads know the newest text of a note,
// open or not.

// Each does what several people do, one after the other.
test.describe.configure({ timeout: 90_000 })

const PLAN = "notes/plan.mdx", GUIDE = "notes/guide.mdx"
const LINKED = "# Plan\n\nRead [the guide](notes/guide.mdx).\n\nLast words.\n"
const unsavedMark = (page: Page) => fileList(page).locator('[data-slot="dirty-dot"]')

// openNote makes a full navigation. Playwright automatically accepts the
// browser's warning, even if the most recent keys are still being written.
const safeToLeave = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))

test("leaving asks while a private edit is being recorded and stops asking only once it can be reopened", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  // Hold a transaction ahead of the writer so even a fast device exercises
  // the interval between the edit and the commit. No stored data changes.
  const release = await page.evaluateHandle(async () => {
    const opening = indexedDB.open("elaborating-live-notes")
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      opening.onsuccess = () => resolve(opening.result)
      opening.onerror = () => reject(opening.error)
    })
    const tx = db.transaction("updates", "readonly")
    let held = true
    const read = () => {
      if (held) tx.objectStore("updates").count().onsuccess = read
    }
    read()
    db.close()
    return () => { held = false }
  })
  try {
    await page.keyboard.type(" Private.")
    await expect(source(page)).toContainText("First paragraph. Private.")
    expect(await safeToLeave(page)).toBe(false)
  } finally {
    await release.evaluate((finish) => finish())
  }
  await expect.poll(() => safeToLeave(page)).toBe(true)
  await openNote(page, project, GUIDE)
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await openNote(page, project, PLAN)
  await expect(source(page)).toContainText("First paragraph. Private.")
  expect(shared(project, PLAN)).not.toContain("Private.")
})

test("a private draft is marked in the file list, also when its note is closed, and opens with its words", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await expect.poll(() => safeToLeave(page)).toBe(true)
  // Someone else goes on in the same note while it is closed here.
  await openNote(page, project, GUIDE)
  await theyType(project, PLAN, "Third", "Theirs. ")
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await openNote(page, project, PLAN)
  await expect(source(page)).toContainText("First paragraph. Private.")
  await expect(source(page)).toContainText("Theirs. Third")
  expect(shared(project, PLAN)).not.toContain("Private.")
})

/** The same person has the note open in another tab too, types something private in it and closes the tab. */
async function typedInAnotherTab(page: Page, project: LiveProject, after: string, words: string) {
  const tab = await page.context().newPage()
  await fakeSupabase(tab, { server: project.fake.server, live: true })
  await signedIn(tab)
  await openNote(tab, project, PLAN)
  await expect(word(tab)).toBeVisible({ timeout: 30_000 })
  await chooseMode(tab, "Save by hand")
  await tab.keyboard.press("Escape")
  await caretAfter(tab, after)
  await tab.keyboard.type(words)
  await expect(word(tab)).toHaveText("Private draft")
  // Only the tab where it was typed says so while that is open.
  await expect(source(page)).not.toContainText(words)
  await tab.waitForTimeout(700)
  return async () => {
    await tab.close()
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  }
}

test("a private draft that a closed tab left is in the tab that has the note open, and in one that is loaded again", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await (await typedInAnotherTab(page, project, "First paragraph.", " From another tab."))()
  await expect(source(page)).toContainText("First paragraph. From another tab.", { timeout: 15_000 })
  await expect(page.getByText("You have changes from before that nobody else has seen.")).toBeVisible()
  await expect(unsavedMark(page)).toHaveCount(1)
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" From this one.")
  expect(shared(project, PLAN)).toBe(NOTE)
  await save(page)
  const both = NOTE.replace("First paragraph.", "First paragraph. From another tab.").replace("Second paragraph.", "Second paragraph. From this one.")
  await expect.poll(() => file(project, PLAN), { timeout: 15_000 }).toBe(both)
  await expect(unsavedMark(page)).toHaveCount(0)
  // Nobody comes back to this tab: it is loaded again.
  const close = await typedInAnotherTab(page, project, "Third paragraph.", " Once more.")
  await page.goto(APP_URL)
  await close()
  await openNote(page, project, PLAN)
  await expect(source(page)).toContainText("Third paragraph. Once more.", { timeout: 30_000 })
  await expect(unsavedMark(page)).toHaveCount(1)
  expect(shared(project, PLAN)).toBe(both)
})

test("a private draft that a closed tab left stays private in a tab where the note is live, until it is saved", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  const close = await typedInAnotherTab(page, project, "First paragraph.", " Mine alone.")
  // The other tab changed how this one saves too.
  await chooseMode(page, "Live")
  await page.keyboard.press("Escape")
  await expect(word(page)).toHaveText("Live")
  await close()
  await expect(source(page)).toContainText("First paragraph. Mine alone.", { timeout: 15_000 })
  await expect(word(page)).toHaveText("Private draft")
  await page.waitForTimeout(3000)
  expect(shared(project, PLAN)).toBe(NOTE)
  await page.locator("[data-live-notice]").getByRole("button", { name: "Save" }).click()
  await expect.poll(() => shared(project, PLAN), { timeout: 15_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Mine alone."))
  await expect(word(page)).toHaveText("Live", { timeout: 15_000 })
})

/** Someone else deletes a file, and the page has heard of it: it has the file they made with that. */
async function theyDelete(page: Page, { fake, id }: LiveProject, path: string) {
  const known = fake.server.projects.get(id)!.files.get(path)!
  const saved = await fake.server.remote(somebodyElse.id).saveFiles(id, crypto.randomUUID(), [{ op: "delete", path, base_version: known.version }, { op: "put", path: "notes/theirs.mdx", content: "# Theirs\n" }])
  if (saved.status === "conflict") throw new Error(`${path} changed meanwhile`)
  fake.signal(id, saved.project.revision)
  await expect(fileList(page).getByText("theirs.mdx")).toBeVisible({ timeout: 20_000 })
}

test("a private draft of a closed note that someone deletes is a file of its own, to open, save or discard", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await expect.poll(() => safeToLeave(page)).toBe(true)
  await openNote(page, project, GUIDE)
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await theyDelete(page, project, PLAN)
  await expect(unsavedMark(page)).toHaveCount(1)
  await fileList(page).getByText("plan.mdx").click()
  await expect(source(page)).toContainText("First paragraph. Private.")
  await expect(source(page)).toContainText("Third paragraph.")
  // It is a new file now, and nobody else sees it before it is saved.
  expect(file(project, PLAN) ?? null).toBeNull()
  await save(page)
  await expect.poll(() => file(project, PLAN), { timeout: 20_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Private."))
  await expect(unsavedMark(page)).toHaveCount(0)
})

test("what was typed in an open note that someone deleted is a file of its own once its tab is closed", async ({ page, appErrors }) => {
  appErrors.expect("This note was deleted")
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await theyDelete(page, project, PLAN)
  await expect(page.getByText("This note was deleted, or you no longer have access to it.").first()).toBeVisible({ timeout: 20_000 })
  await expect(source(page)).toContainText("First paragraph. Private.")
  await expect(fileList(page).getByText("plan.mdx")).toHaveCount(0)
  const tab = page.getByRole("tab", { name: /plan\.mdx/ })
  await tab.press("Delete")
  await expect(tab).toHaveCount(0)
  await fileList(page).getByText("plan.mdx").click({ timeout: 20_000 })
  await expect(source(page)).toContainText("First paragraph. Private.")
  await expect(unsavedMark(page)).toHaveCount(1)
})

test("leaving a project is refused while a note that someone deleted has words that are only here", async ({ page, appErrors }) => {
  appErrors.expect("This note was deleted")
  appErrors.expect("Not left: Live notes has changes on this device that have not synced (notes/plan.mdx).")
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await project.fake.server.remote(person.id).transferProject(project.id, somebodyElse.id)
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Only here.")
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await theyDelete(page, project, PLAN)
  await expect(page.getByText("This note was deleted, or you no longer have access to it.").first()).toBeVisible({ timeout: 20_000 })
  // The note stays open in this tab. Another one leaves the project.
  const other = await page.context().newPage()
  await fakeSupabase(other, { server: project.fake.server, live: "manual" })
  await signedIn(other)
  await other.goto(APP_URL)
  other.on("dialog", (dialog) => void dialog.accept())
  await other.getByRole("button", { name: "Actions for Live notes" }).click()
  await other.getByRole("menuitem", { name: "Leave project" }).click()
  await expect(other.getByRole("alert").filter({ hasText: "Not left:" })).toContainText("notes/plan.mdx")
  await other.close()
  await expect(source(page)).toContainText("Only here.")
})

test("a rename rewrites links in the live text, keeps others' words, and takes a private link along", async ({ page, browser }) => {
  const project = await liveProject(page, { [PLAN]: LINKED, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  const they = await join(browser, project, PLAN)
  await caretAfter(page, "Last words.")
  await page.keyboard.type(" See [mine](notes/guide.mdx).")
  await caretAfter(they.page, "Last words.")
  await they.page.keyboard.type(" Theirs before.")
  await expect.poll(() => shared(project, PLAN)).toContain("Theirs before.")
  const typing = (async () => {
    for (const word of ["one ", "two ", "three ", "four ", "five "]) {
      await theyType(project, PLAN, "Last words", word)
      await page.waitForTimeout(150)
    }
  })()
  await fileMenu(page, GUIDE, "Rename")
  const dialog = page.getByRole("dialog")
  const name = dialog.getByRole("textbox")
  await expect(name).toBeFocused()
  await name.fill("handbook.mdx")
  await dialog.getByRole("button", { name: /Rename/ }).click()
  await typing
  await expect(fileList(page).getByText("handbook.mdx")).toBeVisible()
  await expect.poll(() => shared(project, PLAN), { timeout: 20_000 }).toContain("[the guide](notes/handbook.mdx)")
  expect(shared(project, PLAN)).toContain("one two three four five Last words.")
  expect(shared(project, PLAN)).toContain("Theirs before.")
  expect(shared(project, PLAN)).not.toContain("[mine]")
  await expect(source(page)).toContainText("[mine](notes/handbook.mdx)")
  await expect(source(page)).toContainText("[the guide](notes/handbook.mdx)")
  await expect(rendered(they.page)).toContainText("five Last words. Theirs before.")
  await save(page)
  await expect.poll(() => shared(project, PLAN)).toContain("[mine](notes/handbook.mdx)")
  await they.close()
})

test("a note is copied as it is on screen, right after someone else's change", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await theyType(project, PLAN, "Third", "Theirs. ")
  await expect(source(page)).toContainText("Theirs. Third")
  await openFileAction(page, PLAN, "Duplicate")
  await expect.poll(() => file(project, "notes/plan copy.mdx"), { timeout: 20_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Mine.").replace("Third", "Theirs. Third"))
})

test("a folder with a live note in it is renamed while others write, and is deleted like any other", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, "other.mdx": "# Other\n" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await fileMenu(page, "folder notes", "Rename")
  const dialog = page.getByRole("dialog"), name = dialog.getByRole("textbox")
  await expect(name).toBeFocused()
  await name.fill("plans")
  await theyType(project, PLAN, "Third", "Theirs. ")
  await dialog.getByRole("button", { name: /Rename/ }).click()
  await expect(page).toHaveURL(/plans\/plan\.mdx/)
  await expect.poll(() => file(project, "plans/plan.mdx") ?? null, { timeout: 15_000 }).not.toBeNull()
  await theyType(project, "plans/plan.mdx", "Second", "Later. ")
  const all = NOTE.replace("First paragraph.", "First paragraph. Mine.").replace("Second", "Later. Second").replace("Third", "Theirs. Third")
  await expect.poll(() => shared(project, "plans/plan.mdx"), { timeout: 20_000 }).toBe(all)
  await expect(source(page)).toContainText("Later. Second")
  await fileMenu(page, "folder plans", "Delete")
  await page.getByRole("dialog").or(page.getByRole("alertdialog")).getByRole("button", { name: /^Delete/ }).click()
  await expect.poll(() => file(project, "plans/plan.mdx") ?? null, { timeout: 20_000 }).toBeNull()
})

test("a note with text that was not sent opens with it, never with the older text first", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await expect(page.getByRole("tab", { name: /plan\.mdx, unsaved changes/ })).toBeVisible()
  await page.waitForTimeout(700)
  await page.addInitScript(() => {
    const seen: string[] = []
    Object.assign(window, { linesSeen: seen })
    new MutationObserver(() => {
      const text = document.querySelector(".monaco-editor .view-lines, .touch-source .cm-content")?.textContent?.replaceAll("\u00a0", " ")
      if (text?.includes("First paragraph.") && seen.at(-1) !== text) seen.push(text)
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  await page.goto(address(project, PLAN))
  await signedIn(page)
  await expect(source(page)).toContainText("First paragraph. Private.")
  const seen = await page.evaluate(() => (window as unknown as { linesSeen: string[] }).linesSeen)
  expect(seen.length).toBeGreaterThan(0)
  expect(seen.filter((text) => !text.includes("Private."))).toEqual([])
})

test("what was typed offline goes out when the app opens again, without opening its note", { tag: "@mobile-parity" }, async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  project.fake.offline = true
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Typed on a train.")
  await expect(source(page)).toContainText("Typed on a train.")
  await page.waitForTimeout(700)
  const later = await page.context().newPage()
  await page.close()
  expect(shared(project, PLAN)).not.toContain("train")
  await theyType(project, PLAN, "Third", "Theirs. ")
  await fakeSupabase(later, { server: project.fake.server, live: true })
  await signedIn(later)
  await later.goto(address(project, GUIDE))
  await expect.poll(() => shared(project, PLAN), { timeout: 30_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Typed on a train.").replace("Third", "Theirs. Third"))
  await expect(unsavedMark(later)).toHaveCount(0)
})

test("a private draft waits for its person: another account on the same device never sees it", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Only mine.")
  await expect(unsavedMark(page)).toHaveCount(1, { timeout: 10_000 })
  await page.waitForTimeout(700)
  // Someone else signs in on this device, in the same browser.
  const other = await page.context().newPage()
  await page.close()
  await fakeSupabase(other, { server: project.fake.server, live: "manual", as: somebodyElse })
  await signedIn(other, session(somebodyElse))
  await openNote(other, project, PLAN)
  await expect(source(other)).toContainText("Second paragraph.")
  await isLive({ ...project, as: somebodyElse.id }, PLAN)
  await expect(source(other)).not.toContainText("Only mine.")
  await expect(unsavedMark(other)).toHaveCount(0)
  expect(shared(project, PLAN)).not.toContain("Only mine.")
  // And the first person again: it is still there, and still private.
  const back = await other.context().newPage()
  await other.close()
  await fakeSupabase(back, { server: project.fake.server, live: "manual" })
  await signedIn(back)
  await openNote(back, project, GUIDE)
  await expect(unsavedMark(back)).toHaveCount(1, { timeout: 10_000 })
  await openNote(back, project, PLAN)
  await expect(source(back)).toContainText("First paragraph. Only mine.")
})

test("offline, a live note opens with its newest text, and what is typed then goes out later", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await theyType(project, PLAN, "Third", "Theirs. ")
  await expect(source(page)).toContainText("Theirs. Third")
  await page.waitForTimeout(700)
  project.fake.offline = true
  await openNote(page, project, PLAN)
  await expect(source(page)).toContainText("Theirs. Third", { timeout: 15_000 })
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Typed offline.")
  await expect(source(page)).toContainText("Typed offline.")
  await page.waitForTimeout(700)
  project.fake.offline = false
  await expect.poll(() => shared(project, PLAN), { timeout: 45_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Typed offline.").replace("Third", "Theirs. Third"))
})

test("Format goes on while others write, and is one step to undo", async ({ page }) => {
  const messy = "# Plan\n\n\n\n*  one\n*  two\n\nLast   words.\n"
  const project = await liveProject(page, { [PLAN]: messy })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  const typing = (async () => {
    for (const word of ["a ", "b ", "c ", "d ", "e "]) {
      await theyType(project, PLAN, "words", word)
      await page.waitForTimeout(60)
    }
  })()
  await openFileAction(page, PLAN, "Format")
  await expect(page.getByText("Formatted with Prettier.")).toBeVisible({ timeout: 15_000 })
  await typing
  await expect.poll(() => shared(project, PLAN), { timeout: 15_000 }).toBe("# Plan\n\n- one\n- two\n\nLast a b c d e words.\n")
  await source(page).getByText("# Plan").click()
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(() => shared(project, PLAN)).toBe("# Plan\n\n\n\n*  one\n*  two\n\nLast   a b c d e words.\n")
})

test("versions with only typing in them are fetched once in a while, and before something needs the files", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" })
  await openNote(page, project, GUIDE)
  await isLive(project, GUIDE)
  const pulls = () => project.fake.requests.filter((request) => request.url().includes("/rpc/list_projects")).length
  await page.waitForTimeout(3000)
  const before = pulls()
  for (let count = 0; count < 12; count++) {
    await theyType(project, PLAN, "Third", `${count} `)
    project.fake.live.note(project.id, PLAN).saveLive()
    await page.waitForTimeout(100)
  }
  // One fetch, which may ask for the list before and after.
  expect(pulls() - before).toBeLessThanOrEqual(2)
  await fileMenu(page, PLAN, "Duplicate")
  await expect.poll(() => file(project, "notes/plan copy.mdx"), { timeout: 20_000 }).toBe(NOTE.replace("Third", "0 1 2 3 4 5 6 7 8 9 10 11 Third"))
})

test("leaving a project is refused while a closed note has text that is only here, and leaves nothing of it behind", async ({ page, appErrors }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  // The other person owns it, so this one can leave.
  await project.fake.server.remote(person.id).transferProject(project.id, somebodyElse.id)
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Only here.")
  await page.waitForTimeout(700)
  const home = async () => {
    await page.goto(APP_URL)
    await page.getByRole("button", { name: "Actions for Live notes" }).click()
    await page.getByRole("menuitem", { name: "Leave project" }).click()
  }
  page.on("dialog", (dialog) => void dialog.accept())
  appErrors.expect("Not left: Live notes has changes on this device that have not synced (notes/plan.mdx).")
  await home()
  await expect(page.getByRole("alert").filter({ hasText: "Not left:" })).toContainText("notes/plan.mdx")
  await openNote(page, project, PLAN)
  await expect(source(page)).toContainText("Only here.")
  await save(page)
  await expect.poll(() => file(project, PLAN)).toContain("Only here.")
  await expect(unsavedMark(page)).toHaveCount(0)
  await home()
  await expect(page.getByText("Left Live notes.")).toBeVisible()
  const kept = await page.evaluate(async () => {
    const opening = indexedDB.open("elaborating-live-notes")
    const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error) })
    const counts = await Promise.all([...db.objectStoreNames].map((name) => new Promise<number>((resolve) => {
      const count = db.transaction(name).objectStore(name).count()
      count.onsuccess = () => resolve(count.result)
    })))
    db.close()
    return { inDatabase: counts.reduce((sum, count) => sum + count, 0), inStorage: Object.keys(localStorage).filter((key) => /^live-(mode|on|kept):|unsent-suggestions/.test(key)) }
  })
  expect(kept).toEqual({ inDatabase: 0, inStorage: [] })
})

test("a private draft goes on in the ordinary editor when live editing was switched off meanwhile", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: "manual" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Still mine.")
  await page.waitForTimeout(700)
  project.fake.live.enabled = false
  const later = await page.context().newPage()
  await page.close()
  await fakeSupabase(later, { server: project.fake.server, live: false })
  await signedIn(later)
  await openNote(later, project, PLAN)
  await expect(source(later)).toContainText("First paragraph. Still mine.")
  await expect(unsavedMark(later)).toHaveCount(1, { timeout: 15_000 })
  await caretAfter(later, "Third paragraph.")
  await later.keyboard.type(" After.")
  await save(later)
  await expect.poll(() => file(project, PLAN), { timeout: 20_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Still mine.").replace("Third paragraph.", "Third paragraph. After."))
})

test("with live editing off, nothing of it loads, asks or stays in the browser, whatever is done with the files", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" }, { live: false })
  const scripts: string[] = []
  page.on("request", (request) => { if (request.resourceType() === "script") scripts.push(new URL(request.url()).pathname) })
  await openNote(page, project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await expect(unsavedMark(page)).toHaveCount(1)
  await save(page)
  await expect.poll(() => file(project, PLAN)).toContain("Mine.")
  await fileMenu(page, PLAN, "Duplicate")
  await expect.poll(() => file(project, "notes/plan copy.mdx") ?? "").toContain("Mine.")
  await openNote(page, project, GUIDE)
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.goto(APP_URL)
  await expect(page.getByRole("button", { name: "Actions for Live notes" })).toBeVisible()
  await quiet(project.fake)
  expect(scripts.filter((path) => /(leftText|recovery|openLive|journal|session-live|privateLinks)-/.test(path))).toEqual([])
  const asked = project.fake.requests.map((request) => new URL(request.url()).pathname.split("/").pop()!).filter((name) => /live/.test(name))
  // Once for each page that opened a note.
  expect(asked).toEqual(asked.map(() => "read_live_note"))
  expect(asked.length).toBeLessThanOrEqual(2)
  const kept = await page.evaluate(async () => ({ databases: (await indexedDB.databases()).map(({ name }) => name).filter((name) => name?.includes("live")), keys: Object.keys(localStorage).filter((key) => /^live-/.test(key)) }))
  expect(kept).toEqual({ databases: [], keys: [] })
})
