import * as Y from "yjs"
import { encodeBytes, hydrateLiveRoom, type LiveRead } from "../../shared/live-note.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// What a project where live editing is off sees of it, which is one question,
// and what an ordinary save does beside people who type in the same note live:
// an app that does not know yet that live editing is on, or an older one.
// The editor on live text is in live-editor.spec.ts.

test.describe.configure({ timeout: 60_000 })

const OTHER = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f"
const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n"
const source = (page: Page) => page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()

async function openNote(page: Page, live: boolean) {
  const fake = await fakeSupabase(page, { live })
  // This page asked before live editing was switched on.
  if (live) await page.route("**/rpc/read_live_note", (route) => route.fulfill({ json: { enabled: false }, headers: { "access-control-allow-origin": "*" } }))
  const id = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, "Live notes")
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md", content: NOTE }])
  fake.server.share(id, OTHER, "editor")
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await showView(page, "Source")
  await expect(source(page)).toContainText("First paragraph.", { timeout: 15_000 })
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  return { fake, id }
}
/** Someone else types in the note live. It is not a version of the file yet. */
async function typeLive(fake: FakeSupabase, id: string, before: string, words: string) {
  const keys = { project_id: id, file_id: fake.live.note(id, "note.md").fileId }
  const room = ((await fake.live.request(OTHER, { action: "open", ...keys })) as LiveRead).room!
  const doc = hydrateLiveRoom(room), vector = Y.encodeStateVector(doc), text = doc.getText("source")
  text.insert(text.toString().indexOf(before), words)
  await fake.live.request(OTHER, { action: "update", ...keys, session_id: room.session_id, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) })
}
/** Type at the end of the note and save it. */
async function addAndSave(page: Page, words: string) {
  const edit = page.getByRole("button", { name: "Edit source", exact: true })
  if (await edit.isVisible()) await edit.click()
  await source(page).click()
  // On an iPhone the source editor takes Command, whatever the test runs on.
  const iPhone = await page.evaluate(() => navigator.userAgent.includes("iPhone"))
  await page.keyboard.press(iPhone ? "Meta+End" : "ControlOrMeta+End")
  await page.keyboard.type(words)
  // On a phone Save can come before the last key is in the text (docs/tasks.md).
  await expect(source(page)).toContainText(words)
  await page.keyboard.press("ControlOrMeta+s")
}
const liveCalls = (fake: FakeSupabase) => fake.requests.map((request) => new URL(request.url()).pathname.split("/").pop()!).filter((name) => /live/.test(name))

test("a note opens, saves and closes with one question about live editing while it is off", async ({ page }) => {
  const { fake, id } = await openNote(page, false)
  await addAndSave(page, "Added here.")
  await expect.poll(() => fake.server.content(id, "note.md")).toBe(`${NOTE}Added here.`)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  expect(liveCalls(fake)).toEqual(["read_live_note"])
  expect(fake.live.note(id, "note.md").room).toBeNull()
})

test("a page opened before Live was enabled still saves without joining a room", async ({ page }) => {
  const { fake, id } = await openNote(page, true)
  await addAndSave(page, "Added here.")
  await expect.poll(() => fake.server.content(id, "note.md")).toBe(`${NOTE}Added here.`)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  expect(liveCalls(fake)).toEqual([])
  expect(fake.live.note(id, "note.md").room).toBeNull()
})

test("a save beside someone who types live keeps both, in the file and in the editor", { tag: "@mobile-parity" }, async ({ page }) => {
  const { fake, id } = await openNote(page, true)
  await typeLive(fake, id, "First", "Typed live. ")
  await addAndSave(page, "Added here.")
  const both = `${NOTE.replace("First", "Typed live. First")}Added here.`
  await expect.poll(() => fake.server.content(id, "note.md"), { timeout: 15_000 }).toBe(both)
  await expect(source(page)).toContainText("Typed live. First paragraph.")
  await expect(source(page)).toContainText("Added here.")
  await expect(page.getByRole("alert").filter({ hasText: "was changed on another device too" })).toHaveCount(0)
})

test("the same passage changed live and here asks which to keep, and what was typed live stays", async ({ page, appErrors }) => {
  appErrors.expect("was changed on another device too, so its sync stopped.")
  appErrors.expect("Changed in two places: choose which version to keep")
  const { fake, id } = await openNote(page, true)
  await typeLive(fake, id, "\n\nSecond", " Theirs.")
  await source(page).click()
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type("# Plan\n\nMine instead.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("alert").filter({ hasText: "was changed on another device too" })).toBeVisible({ timeout: 15_000 })
  expect(fake.server.content(id, "note.md")).toBe(NOTE.replace("First paragraph.", "First paragraph. Theirs."))
})

test("version history names stretches of typing, agents' edits, restores and accepted suggestions, and follows a version that grew", async ({ page }) => {
  const { fake, id } = await openNote(page, true)
  fake.server.names.set(OTHER, "Grace")
  const note = fake.live.note(id, "note.md"),
    keys = { project_id: id, file_id: note.fileId },
    versions = () => fake.server.versionsOf(id, note.fileId).map((row) => row.version)
  // After the first version, which has the time of the test.
  let now = Date.UTC(2100, 10, 12, 10)
  note.now = () => now
  const save = () => fake.live.rpc(OTHER, "save_live_note", keys)
  await typeLive(fake, id, "First", "One. ")
  await save()
  now += 60_000
  await typeLive(fake, id, "First", "Two. ")
  await save()
  const typed = versions().at(-1)!
  await note.agent("Second", "Another", OTHER)
  const agents = versions().at(-1)!
  await fake.live.request(OTHER, { action: "restore", ...keys, mutation_id: crypto.randomUUID(), version: typed })
  const restored = versions().at(-1)!
  const review = crypto.randomUUID(),
    base = fake.server.content(id, "note.md")!,
    from = base.indexOf("Second")
  await note.deps(OTHER).rpc("save_note_review", {
    ...keys, review_id: review, mutation_id: crypto.randomUUID(), expected_version: null, base_version: restored,
    payload: { base, suggestions: [{ id: "one", from, to: from + 6, expected: "Second", insert: "Suggested" }] },
  })
  await fake.live.request(OTHER, { action: "accept", ...keys, mutation_id: crypto.randomUUID(), review_id: review, review_version: 1, suggestion_ids: ["one"] })
  const accepted = versions().at(-1)!
  now += 60_000
  await typeLive(fake, id, "First", "Three. ")
  await save()
  const growing = versions().at(-1)!
  // The typing is one version, which has the number it got last.
  expect(versions().slice(1)).toEqual([typed, agents, restored, accepted, growing])
  // More is typed after the list loads and before the text does: the version has another number and newer text by then.
  let more: Promise<unknown> | null = null
  await page.route("**/rest/v1/file_versions?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("version") === `eq.${growing}`)
      await (more ??= (async () => {
        now += 60_000
        await typeLive(fake, id, "First", "Four. ")
        await save()
      })())
    await route.fallback()
  })

  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Version history", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Version history", exact: true })
  const version = (at: number) => dialog.locator("summary").filter({ hasText: new RegExp(`^Version ${at}\\b`) })
  await expect(version(growing)).toHaveText(/ · Grace · .* · Typed live$/)
  await expect(version(typed)).toHaveText(/ · Grace · .* · Typed live$/)
  await expect(version(agents)).toHaveText(/ · Grace \(by an agent\) · .* UTC$/)
  await expect(version(restored)).toHaveText(new RegExp(` · Restored version ${typed}$`))
  await expect(version(accepted)).toHaveText(/ · Accepted suggestions$/)
  await expect(dialog).toContainText("Text typed live is saved as it grows")
  await version(typed).click()
  await expect(version(typed).locator("..")).toContainText("Typed live from Nov 12, 2100, 10:00:00 AM UTC to Nov 12, 2100, 10:01:00 AM UTC")
  await expect(version(typed).locator("..").locator(".editor.modified")).toContainText("One. Two. First paragraph.")

  await version(growing).click()
  const open = version(growing).locator("..")
  await expect(open).toContainText(`Version ${growing} took newer text while people were typing. It is version ${versions().at(-1)} now.`)
  expect(versions().at(-1)).toBeGreaterThan(growing)
  await expect(open.locator(".editor.modified")).toContainText("Three. Four. First paragraph.")
  // Reading a changing note must never propose another person's writing.
  expect(fake.requests.filter(request => request.url().endsWith("/rpc/save_note_review"))).toHaveLength(0)
})
