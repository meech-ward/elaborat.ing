import { readFileSync } from "node:fs"
import { strFromU8, unzipSync } from "fflate"
import type { SaveChange } from "../../src/features/project-storage/model.ts"
import { fakeSupabase, person, session, somebodyElse } from "./fake-supabase.ts"
import { expect, test, type Download, type Page } from "./fixtures.ts"
import { address, caretAfter, file, fileList, fileMenu, isLive, liveProject, NOTE, openNote, save, shared, source, theyType, type LiveProject } from "./live-notes-support.ts"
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
