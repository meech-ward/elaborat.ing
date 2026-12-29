import { readFileSync } from "node:fs"
import { strFromU8, unzipSync } from "fflate"
import type { SaveChange } from "../../src/features/project-storage/model.ts"
import { fakeSupabase, person, session, somebodyElse } from "./fake-supabase.ts"
import { expect, test, type Download, type Page } from "./fixtures.ts"
import { address, caretAfter, file, fileList, fileMenu, isLive, liveProject, NOTE, openNote, save, shared, source, theyType, type LiveProject } from "./live-notes-support.ts"
import { word } from "./live-support.ts"
import { APP_URL } from "./urls.ts"

// What was typed in a Live note and did not arrive, when the person goes: they
// sign out, leave or delete the project, take a copy of it, or delete their
// account, right after closing the note or with the note open in another tab.

test.describe.configure({ timeout: 90_000 })

const PLAN = "notes/plan.mdx", GUIDE = "notes/guide.mdx"
const token = (request: { headers(): Record<string, string> }) => request.headers().authorization

/** No edit reaches the server while `on` is true. Everything else does. */
async function holdEdits(page: Page) {
  const held = { on: true, sent: [] as string[] }
  await page.route("**/functions/v1/live-notes", (route) => {
    if (route.request().method() !== "POST" || route.request().postDataJSON()?.action !== "update") return route.fallback()
    if (held.on) return route.abort("failed")
    held.sent.push(token(route.request()))
    return route.fallback()
  })
  return held
}
/** A note in Live with " ZEBRA" typed in it, which cannot arrive. `owner: false`: the project is someone else's. */
async function unsent(page: Page, { owner = true } = {}) {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" })
  if (!owner) await project.fake.server.remote(person.id).transferProject(project.id, somebodyElse.id)
  const held = await holdEdits(page)
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" ZEBRA")
  await expect(source(page)).toContainText("ZEBRA")
  return { project, held }
}
/** To the list of projects, without loading the page again. */
async function allProjects(page: Page) {
  await page.getByRole("button", { name: /, project menu$/ }).click()
  await page.getByRole("menuitem", { name: "All projects" }).click()
}
async function projectAction(page: Page, name: string) {
  await page.getByRole("button", { name: "Actions for Live notes" }).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}
async function secondTab(page: Page, { fake }: LiveProject, url = APP_URL) {
  const tab = await page.context().newPage()
  await fakeSupabase(tab, { server: fake.server, live: true })
  await tab.goto(url)
  return tab
}
const planIn = async (download: Download) => strFromU8(unzipSync(new Uint8Array(readFileSync((await download.path())!)))["notes/plan.mdx"])

/** What the browser keeps of live notes: rows of the database, and names in its storage. */
const kept = (page: Page) => page.evaluate(async () => {
  const opening = indexedDB.open("elaborating-live-notes")
  const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error) })
  const rows = await Promise.all([...db.objectStoreNames].map((name) => new Promise<string[]>((resolve) => {
    const keys = db.transaction(name).objectStore(name).getAllKeys()
    keys.onsuccess = () => resolve(keys.result.map((key) => `${name} ${String(key)}`))
  })))
  db.close()
  // `live-writers` has the random names of journals, and says nothing of whose they were.
  const live = (storage: Storage) => Object.keys(storage).filter((key) => /^live-|unsent-suggestions/.test(key) && key !== "live-writers")
  return { rows: rows.flat(), inStorage: live(localStorage), inTab: live(sessionStorage) }
})
const nothing = { rows: [], inStorage: [], inTab: [] }

/** The person signs out in `from`, and at once someone else signs in there. `page` has the project open. */
async function someoneElseSignsIn(page: Page, from: Page) {
  // Sign-in now answers for the other person.
  await from.route("**/auth/v1/token**", (route) => route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, json: session(somebodyElse) }))
  for (const tab of new Set([page, from]))
    await tab.route("**/auth/v1/user", (route) => (token(route.request()).endsWith(session(somebodyElse).access_token) ? route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, json: somebodyElse }) : route.fallback()))
  if (from === page) await allProjects(page)
  await from.getByRole("banner").getByRole("button", { name: `Signed in as ${person.email}` }).click()
  await from.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(from.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible()
  // The quickest way someone else can sign in: what the form does, without the typing.
  await from.evaluate((next) => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify(next))
    new BroadcastChannel("sb-127-auth-token").postMessage({ event: "SIGNED_IN", session: next })
  }, session(somebodyElse))
}
const notAs = (sent: string[], user = person) => sent.filter((as) => as !== `Bearer ${session(user).access_token}`)

for (const where of ["in another tab", "in the same tab"]) {
  test(`after signing out ${where}, words that did not arrive are never sent with the next person's sign-in`, async ({ page }) => {
    const { project, held } = await unsent(page)
    await someoneElseSignsIn(page, where === "in another tab" ? await secondTab(page, project) : page)
    held.on = false
    await page.waitForTimeout(8_000)
    expect(notAs(held.sent)).toEqual([])
    // It waits here for whoever typed it.
    if (!shared(project, PLAN).includes("ZEBRA")) expect((await kept(page)).rows.filter((row) => row.includes(person.id) && /^(updates|batches)/.test(row))).not.toEqual([])
  })

  test(`after signing out ${where}, a save that did not arrive is never sent with the next person's sign-in`, { tag: "@ordinary-editor" }, async ({ page }) => {
    const project = await liveProject(page, { [PLAN]: NOTE }, { live: false })
    const held = { on: true, sent: [] as string[] }
    await page.route("**/rest/v1/rpc/save_files", (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      if (held.on) return route.abort("failed")
      held.sent.push(token(route.request()))
      return route.fallback()
    })
    await openNote(page, project, PLAN)
    await caretAfter(page, "First paragraph.")
    await page.keyboard.type(" ZEBRA")
    await save(page)
    await expect(page.getByRole("status").filter({ hasText: "Saved on this device, waiting to sync" })).toBeVisible()
    await someoneElseSignsIn(page, where === "in another tab" ? await secondTab(page, project) : page)
    held.on = false
    await page.waitForTimeout(8_000)
    expect(notAs(held.sent)).toEqual([])
  })
}

for (const where of ["right after closing the note", "with the note open in another tab"]) {
  const go = async (page: Page, project: LiveProject) => {
    if (where === "right after closing the note") {
      await allProjects(page)
      return page
    }
    const tab = await secondTab(page, project)
    await expect(tab.getByRole("button", { name: "Actions for Live notes" })).toBeVisible()
    return tab
  }
  test(`${where}, leaving the project is refused while words did not arrive, and works once they did`, async ({ page, appErrors }) => {
    appErrors.expect("Not left: Live notes has changes on this device that have not synced")
    const { project, held } = await unsent(page, { owner: false })
    const home = await go(page, project), asked: string[] = []
    home.on("dialog", (dialog) => { asked.push(dialog.message()); void dialog.accept() })
    await projectAction(home, "Leave project")
    await expect(home.getByRole("alert").filter({ hasText: "Not left:" })).toContainText(PLAN)
    expect(asked).toEqual([])
    held.on = false
    // Coming back to the page sends it, wherever it is.
    for (const tab of [page, home]) await tab.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect.poll(() => shared(project, PLAN), { timeout: 45_000 }).toContain("ZEBRA")
    await projectAction(home, "Leave project")
    await expect(home.getByText("Left Live notes.")).toBeVisible()
    expect(await kept(home)).toMatchObject({ rows: [], inStorage: [] })
  })

  test(`${where}, deleting the project says that words did not arrive`, async ({ page }) => {
    const { project } = await unsent(page)
    const home = await go(page, project)
    await projectAction(home, "Delete permanently")
    await expect(home.getByRole("dialog", { name: "Delete Live notes permanently" })).toContainText("1 file on this device has changes that have not synced.")
  })

  test(`${where}, a download of the project has the words that did not arrive`, async ({ page }) => {
    const { project } = await unsent(page)
    const home = await go(page, project)
    const pending = home.waitForEvent("download")
    await projectAction(home, "Download project")
    expect(await planIn(await pending)).toBe(NOTE.replace("First paragraph.", "First paragraph. ZEBRA"))
  })
}

test("nothing of a deleted account stays on the device, also while another tab types", async ({ page, appErrors }) => {
  // What the other tab can say until it is signed out too: the text it still holds is on this device no more.
  appErrors.expect("This project is not on this device")
  appErrors.expect("This browser cannot keep your changes on this device")
  const project = await liveProject(page, { [PLAN]: NOTE })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  const other = await secondTab(page, project)
  await other.getByRole("banner").getByRole("button", { name: `Signed in as ${person.email}` }).click()
  await other.getByRole("menuitem", { name: "Settings" }).click()
  await other.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Delete account..." }).click()
  const dialog = other.getByRole("alertdialog", { name: "Delete your account?" })
  await dialog.getByLabel(`Type ${person.email} to confirm`).fill(person.email)
  await caretAfter(page, "First paragraph.")
  // The tab types on for as long as it shows the note.
  let typing = true
  const typed = (async () => {
    for (let letter = 0; typing && letter < 200; letter++) await page.keyboard.type("abcdefgh "[letter % 9], { delay: 25 }).catch(() => {})
  })()
  await dialog.getByRole("button", { name: "Delete account" }).click()
  await expect(other.getByText("Your account was deleted, and you are signed out.")).toBeVisible()
  await other.waitForTimeout(9_000)
  typing = false
  await typed
  expect(await kept(other)).toEqual(nothing)
  const names = await page.evaluate((id) => [localStorage, sessionStorage].flatMap((storage) => Object.keys(storage).filter((key) => key.includes(id))), person.id)
  expect(names).toEqual([])
  expect(await page.evaluate(() => sessionStorage.getItem("live-writers"))).toMatch(/^[0-9a-f -]+$/)
})

test("a passage of this person's that is not in the note counts, when they leave or delete the project or take a copy", async ({ page, appErrors }) => {
  appErrors.expect("Not left: Live notes")
  const project = await liveProject(page, { [PLAN]: NOTE })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  project.fake.offline = true
  await source(page).getByText("Second paragraph.").first().click()
  await page.keyboard.press("End")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.type("Written again, by me.")
  await expect(word(page)).toHaveText("Offline", { timeout: 20_000 })
  const { fake, id } = project, remote = fake.server.remote(somebodyElse.id)
  const now = fake.server.projects.get(id)!.files.get(PLAN)!
  const change: SaveChange = { op: "put", path: PLAN, content: now.content.replace("Second paragraph.", "Written again, by someone else."), base_version: now.version }
  await remote.saveFiles(id, crypto.randomUUID(), [change])
  project.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(word(page)).toHaveText("1 left out", { timeout: 20_000 })
  await allProjects(page)
  await projectAction(page, "Delete permanently")
  const dialog = page.getByRole("dialog", { name: "Delete Live notes permanently" })
  await expect(dialog).toContainText("1 file on this device has changes that have not synced.")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await projectAction(page, "Download project")
  const question = page.getByRole("dialog", { name: "Download Live notes" })
  await expect(question).toContainText("1 file has unsaved changes.")
  await question.getByRole("switch", { name: "Include unsaved changes" }).click()
  const pending = page.waitForEvent("download")
  await question.getByRole("button", { name: "Download", exact: true }).click()
  const text = await planIn(await pending)
  expect(text).toContain("Written again, by someone else")
  expect(text).toContain("Written again, by me.")
  await fake.server.remote(person.id).transferProject(id, somebodyElse.id)
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  const asked: string[] = []
  page.on("dialog", (asks) => { asked.push(asks.message()); void asks.accept() })
  await projectAction(page, "Leave project")
  await expect(page.getByRole("alert").filter({ hasText: "Not left:" })).toContainText(PLAN)
  expect(asked).toEqual([])
  // Left out for good, nothing is in the way any more.
  await page.goto(address(project, PLAN))
  await expect(word(page)).toHaveText("1 left out", { timeout: 20_000 })
  const resolve = page.getByRole("button", { name: "1 passage of yours is not in the note" })
  await expect(resolve).toBeVisible()
  await resolve.click()
  await page.getByRole("button", { name: "Leave it out" }).click()
  await expect(word(page)).not.toHaveText("1 left out")
  await page.waitForTimeout(700)
  await allProjects(page)
  await projectAction(page, "Leave project")
  await expect(page.getByText("Left Live notes.")).toBeVisible()
  expect(await kept(page)).toEqual(nothing)
})

test("a note that was just closed is copied and downloaded with the words that were on screen", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE, [GUIDE]: "# Guide\n" })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await theyType(project, PLAN, "Third", "TheirNewWords ")
  await expect(source(page)).toContainText("TheirNewWords Third")
  await page.getByRole("tab", { name: /^notes\/plan\.mdx/ }).press("Delete")
  await expect(page.getByRole("tab", { name: /^notes\/plan\.mdx/ })).toHaveCount(0)
  const words = NOTE.replace("Third", "TheirNewWords Third")
  expect(file(project, PLAN)).toBe(NOTE)
  await fileMenu(page, PLAN, "Duplicate")
  await expect.poll(() => file(project, "notes/plan copy.mdx"), { timeout: 20_000 }).toBe(words)
  await expect(fileList(page).getByText("plan copy.mdx")).toBeVisible()
  const pending = page.waitForEvent("download")
  await page.getByRole("button", { name: /, project menu$/ }).click()
  await page.getByRole("menuitem", { name: "Download project" }).click()
  expect(await planIn(await pending)).toBe(words)
})

test("a project that is left takes its live notes' settings along, also when no text of them was here any more", async ({ page }) => {
  const project = await liveProject(page, { [PLAN]: NOTE }, { live: "manual" })
  await project.fake.server.remote(person.id).transferProject(project.id, somebodyElse.id)
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await page.waitForTimeout(700)
  await page.evaluate((scope) => {
    localStorage.setItem(`live-mode:${JSON.stringify([scope, "a file"])}`, "manual")
    for (const key of Object.keys(localStorage)) if (key.startsWith("live-kept:")) localStorage.removeItem(key)
  }, await page.evaluate(() => Object.keys(localStorage).find((key) => key.startsWith("live-on:"))!.slice("live-on:".length)))
  await page.goto(APP_URL)
  page.on("dialog", (dialog) => void dialog.accept())
  await projectAction(page, "Leave project")
  await expect(page.getByText("Left Live notes.")).toBeVisible()
  expect(await kept(page)).toEqual(nothing)
})
