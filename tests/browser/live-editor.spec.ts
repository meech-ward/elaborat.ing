import type { Browser } from "@playwright/test"
import * as Y from "yjs"
import { encodeBytes, hydrateLiveRoom, type LiveRead } from "../../shared/live-note.ts"
import type { SaveChange } from "../../src/features/project-storage/model.ts"
import { fakeSupabase, person, session, signedIn, somebodyElse, type FakeSupabase } from "./fake-supabase.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { recordFrameMessages, releaseTransactions } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// The ordinary note editor on live text, in the whole app: what one person or
// agent types is with everyone else at once, and nothing typed is lost,
// whatever happens to the network, the tab, the file or the person's role.
// Someone else is a page of their own, or requests to the live-notes function.

test.describe.configure({ timeout: 120_000 })

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"
type Role = "viewer" | "commenter" | "editor"
type Note = { fake: FakeSupabase; id: string; path: string }

const source = (page: Page) => page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()
const frame = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]:visible').first()
const rendered = (page: Page) => frame(page).locator(".ProseMirror")

async function project(page: Page, { live = true, content = NOTE, path = "note.md", role }: { live?: boolean | "manual"; content?: string; path?: string; role?: Role } = {}): Promise<Note> {
  const fake = await fakeSupabase(page, { live })
  const id = crypto.randomUUID()
  // With a role, the project belongs to someone else, who shared it.
  const owner = role ? somebodyElse.id : person.id
  await fake.server.remote(owner).createProject(id, "Live notes")
  await fake.server.remote(owner).saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content }])
  if (role) fake.server.share(id, person.id, role)
  else fake.server.share(id, somebodyElse.id, "editor")
  await signedIn(page)
  return { fake, id, path }
}
const address = ({ id, path }: Note, to = path) => new URL(`projects/${id}/${to}`, APP_URL).href
/** The page's note is on live text: someone has it open on the server. */
const isLive = ({ fake, id, path }: Note, user: string = person.id) =>
  expect.poll(async () => ((await fake.live.rpc(user, "read_live_note_presence", keys({ fake, id, path }))) as { actor_id: string }[]).some(({ actor_id }) => actor_id === user), { timeout: 30_000 }).toBe(true)
const keys = ({ fake, id, path }: Note) => ({ project_id: id, file_id: fake.live.note(id, path).fileId })

async function open(page: Page, note: Note, view = "Source") {
  await page.goto(address(note))
  await showView(page, view)
  if (view !== "Rendered") await expect(source(page)).toContainText("Plan", { timeout: 30_000 })
  if (view !== "Source") await expect(rendered(page)).toContainText("Plan", { timeout: 30_000 })
}
/** Another person at the same note, in a browser of their own. */
async function join(browser: Browser, note: Note, view = "Source", as = somebodyElse) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const fake = await fakeSupabase(page, { server: note.fake.server, live: true, as })
  await signedIn(page, session(as))
  await open(page, { ...note, fake }, view)
  await isLive(note, as.id)
  return { page, fake, close: () => context.close() }
}
/** Someone else types without an app: the same function, with the same checks. */
async function theyType(note: Note, before: string, words: string, user = somebodyElse.id) {
  const at = keys(note)
  const room = ((await note.fake.live.request(user, { action: "open", ...at })) as LiveRead).room!
  const doc = hydrateLiveRoom(room), vector = Y.encodeStateVector(doc), text = doc.getText("source")
  const place = text.toString().indexOf(before)
  if (place < 0) throw new Error(`The note has no "${before}"`)
  text.insert(place, words)
  await note.fake.live.request(user, { action: "update", ...at, session_id: room.session_id, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) })
}
const shared = ({ fake, id, path }: Note) => fake.live.note(id, path).source()
const file = ({ fake, id, path }: Note) => fake.server.content(id, path)

/** Put the caret at the end of the line with these words. */
async function caretAfter(page: Page, words: string) {
  const edit = page.getByRole("button", { name: "Edit source", exact: true })
  if (await edit.isVisible()) await edit.click()
  if (await rendered(page).isVisible() && !await source(page).isVisible()) await rendered(page).getByText(words, { exact: false }).first().click()
  else await source(page).getByText(words, { exact: false }).first().click()
  await page.keyboard.press("End")
}

test("two people and an agent write in one note, in Source and in Rendered", async ({ page, browser }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note, "Rendered")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await expect(rendered(other.page)).toContainText("First paragraph. Mine.", { timeout: 10_000 })
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" Theirs.")
  await expect(source(page)).toContainText("Second paragraph. Theirs.", { timeout: 10_000 })
  await note.fake.live.note(note.id, note.path).agent("Third paragraph.", "Third paragraph, by an agent.")
  await expect(source(page)).toContainText("Third paragraph, by an agent.", { timeout: 10_000 })
  await expect(rendered(other.page)).toContainText("Third paragraph, by an agent.", { timeout: 10_000 })
  const all = NOTE.replace("First paragraph.", "First paragraph. Mine.").replace("Second paragraph.", "Second paragraph. Theirs.").replace("Third paragraph.", "Third paragraph, by an agent.")
  await expect.poll(() => shared(note)).toBe(all)
  // Nobody saves: the file has it a moment after the typing stops.
  await expect.poll(() => file(note), { timeout: 30_000 }).toBe(all)
  await other.close()
})

for (const [mine, theirs] of [["Source", "Rendered"], ["Rendered", "Rendered"], ["Split", "Source"]] as const)
  test(`two people type at once, one in ${mine} and one in ${theirs}, and every letter is there once`, async ({ page, browser }) => {
    const seconds = Number(process.env.LIVE_SECONDS ?? 15)
    test.setTimeout(120_000 + seconds * 3000)
    const note = await project(page)
    await open(page, note, mine)
    await isLive(note)
    const other = await join(browser, note, theirs)
    const type = async (on: Page, after: string, letters: string) => {
      await caretAfter(on, after)
      const until = Date.now() + seconds * 1000
      let typed = ""
      while (Date.now() < until) {
        const letter = letters[typed.length % letters.length]
        await on.keyboard.type(letter)
        typed += letter
        await on.waitForTimeout(60)
      }
      return typed
    }
    const agent = async () => {
      let count = 0
      const until = Date.now() + seconds * 1000
      while (Date.now() < until) {
        await theyType(note, "Third", `(${++count}) `)
        await page.waitForTimeout(700)
      }
      return Array.from({ length: count }, (_, index) => `(${index + 1}) `).join("")
    }
    const [one, two, three] = await Promise.all([type(page, "First paragraph.", " mineabcd"), type(other.page, "Second paragraph.", " theirsefg"), agent()])
    expect(one.length).toBeGreaterThan(seconds * 2)
    const all = NOTE.replace("First paragraph.", `First paragraph.${one.trimEnd()}`).replace("Second paragraph.", `Second paragraph.${two.trimEnd()}`).replace("Third", `${three}Third`)
    // A space at the very end may still be held by the rendered view.
    const plain = (text: string | null | undefined) => text?.replace(/ +$/gm, "")
    await expect.poll(() => plain(shared(note)), { timeout: 30_000 }).toBe(all)
    await expect.poll(() => plain(file(note)), { timeout: 30_000 }).toBe(all)
    for (const [on, view] of [[page, mine], [other.page, theirs]] as const) {
      if (view !== "Rendered") for (const words of [one, two]) await expect(source(on)).toContainText(words.trim().slice(-20))
      if (view !== "Source") for (const words of [one, two, three]) await expect(rendered(on)).toContainText(words.trim())
    }
    await other.close()
  })

/** Hold the server's answers to `path` until the returned function is called. */
async function hold(page: Page, path: string) {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/${path}`, async (route) => {
    await held
    await route.fallback()
  })
  return release
}
/** What the header says of the note's text. */
const stateWord = (page: Page) => page.locator("[data-live-word]")
const save = async (page: Page) => page.keyboard.press((await page.evaluate(() => navigator.userAgent.includes("iPhone"))) ? "Meta+s" : "ControlOrMeta+s")
async function menu(page: Page, path: string, item: string) {
  await page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: `Actions for ${path}`, exact: true }).click()
  await page.getByRole("menuitem", { name: item }).click()
}

test("a note goes live under the hands of someone who types, with what they typed and what others did", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await project(page)
  const release = await hold(page, "rpc/read_live_note")
  await open(page, note)
  await theyType(note, "Third", "Live. ")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Typed before")
  await expect(source(page)).toContainText("Typed before")
  expect(note.fake.live.note(note.id, note.path).updates).toBe(1)
  release()
  await page.keyboard.type(" and while it opened, and after that too.", { delay: 40 })
  await expect(source(page)).toContainText("Live. Third paragraph.", { timeout: 20_000 })
  const all = NOTE.replace("First paragraph.", "First paragraph. Typed before and while it opened, and after that too.").replace("Third", "Live. Third")
  await expect.poll(() => shared(note), { timeout: 20_000 }).toBe(all)
  await expect.poll(() => file(note), { timeout: 30_000 }).toBe(all)
})

/** Someone else changes the file itself, as a restore, an agent's write_file, a move or an older app does. */
async function changeFile({ fake, id, path }: Note, change: (file: { content: string; base_version: number }) => SaveChange) {
  for (;;) {
    const known = fake.server.projects.get(id)!.files.get(path)
    const saved = await fake.server.remote(somebodyElse.id).saveFiles(id, crypto.randomUUID(), [change({ content: known?.content ?? "", base_version: known?.version ?? 0 })])
    // What was typed live becomes a version first, and then this one is made from that.
    if (saved.status === "conflict") continue
    for (const page of fake.live.pages) page.signal(id, saved.project.revision)
    return
  }
}

test("an old draft waits for Save, and then the note is live", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await project(page, { live: false })
  await open(page, note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" An old draft.")
  await expect(source(page)).toContainText("An old draft.")
  await page.waitForTimeout(1500)
  note.fake.live.enabled = true
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith("live-on:")) localStorage.removeItem(key)
  })
  page.on("dialog", (dialog) => void dialog.accept())
  await page.reload()
  await isLive(note)
  await expect(page.getByText("You have changes from before that nobody else has seen.")).toBeVisible({ timeout: 20_000 })
  await expect(source(page)).toContainText("An old draft.")
  await theyType(note, "Third", "Theirs. ")
  await expect(source(page)).toContainText("Theirs. Third paragraph.")
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" And more.")
  await page.waitForTimeout(3000)
  expect(shared(note)).not.toContain("An old draft.")
  expect(shared(note)).not.toContain("And more.")
  // The draft stays private until the server has actually received it.
  const release = await hold(page, "functions/v1/live-notes")
  const sending = page.waitForRequest("**/functions/v1/live-notes")
  await save(page)
  await sending
  try {
    await expect(page.getByText("Saving your earlier draft…")).toBeVisible()
    expect(shared(note)).not.toContain("An old draft.")
  } finally {
    release()
  }
  await expect.poll(() => shared(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. An old draft.").replace("Second paragraph.", "Second paragraph. And more.").replace("Third", "Theirs. Third"))
  await expect(page.getByText("You have changes from before that nobody else has seen.")).toHaveCount(0)
  await expect(stateWord(page)).toHaveText("Live")
  // From now on it is live, as this person chose for every note.
  await page.keyboard.type(" Live now.")
  await expect(source(page)).toContainText("And more. Live now.")
  await expect.poll(() => shared(note)).toContain("And more. Live now.")
  await expect.poll(() => file(note)).toContain("An old draft.")
})

test("Save makes a version at once, and closing asks nothing", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Saved.")
  await save(page)
  await expect.poll(() => file(note), { timeout: 5_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Saved."))
  await page.keyboard.type(" Then closed.")
  let asked = 0
  page.on("dialog", (dialog) => (asked++, void dialog.accept()))
  await page.getByRole("tab", { name: "note.md" }).press("Delete")
  await expect(page.getByRole("tab", { name: "note.md" })).toHaveCount(0)
  await expect.poll(() => shared(note), { timeout: 15_000 }).toContain("Saved. Then closed.")
  expect(asked).toBe(0)
  await page.goto(address(note))
  await showView(page, "Source")
  await expect(source(page)).toContainText("Saved. Then closed.", { timeout: 30_000 })
})

for (const live of [true, "manual"] as const)
  test(`Save pressed again while the first is on its way covers what was typed between them, ${live === true ? "in Live" : "in a private draft"}`, async ({ page }) => {
    const note = await project(page, { live })
    await open(page, note)
    await isLive(note)
    await caretAfter(page, "First paragraph.")
    const release = await hold(page, "functions/v1/live-notes")
    await page.keyboard.type(" One.")
    await save(page)
    await page.waitForTimeout(500)
    await page.keyboard.type(" Two.")
    await save(page)
    await page.waitForTimeout(300)
    release()
    await expect.poll(() => file(note), { timeout: 10_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. One. Two."))
    await expect(page.getByRole("tab", { name: "note.md", exact: true })).toBeVisible()
  })

test("what is typed offline is kept, and sent when the network is back", { tag: "@mobile-parity" }, async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  note.fake.offline = true
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Offline words.")
  await expect(stateWord(page)).toHaveText("Offline", { timeout: 20_000 })
  await theyType(note, "Third", "Meanwhile. ")
  note.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  const all = NOTE.replace("First paragraph.", "First paragraph. Offline words.").replace("Third", "Meanwhile. Third")
  await expect.poll(() => shared(note), { timeout: 20_000 }).toBe(all)
  await expect(source(page)).toContainText("Meanwhile. Third paragraph.")
  await expect(stateWord(page)).toHaveText("Live")
})

test("a page that closes in the middle of a word loses nothing", async ({ page, context }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  // Nothing typed here reaches the server from this page.
  await page.route("**/functions/v1/live-notes", (route) => route.abort("failed"))
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Typed and gon")
  await expect(source(page)).toContainText("Typed and gon")
  await page.waitForTimeout(600)
  await page.close({ runBeforeUnload: false })
  expect(shared(note)).toBe(NOTE)
  const again = await context.newPage()
  const fake = await fakeSupabase(again, { server: note.fake.server, live: true })
  await signedIn(again)
  await open(again, { ...note, fake })
  await expect(source(again)).toContainText("Typed and gon")
  await expect.poll(() => shared(note), { timeout: 30_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Typed and gon"))
})

test("two tabs of one person hold the same note, and each has what the other typed", async ({ page, context }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const second = await context.newPage()
  const fake = await fakeSupabase(second, { server: note.fake.server, live: true })
  await signedIn(second)
  await open(second, { ...note, fake })
  await expect.poll(async () => ((await note.fake.live.rpc(person.id, "read_live_note_presence", keys(note))) as unknown[]).length, { timeout: 30_000 }).toBe(2)
  await caretAfter(second, "Second paragraph.")
  await second.keyboard.type(" From the second.")
  await expect(source(page)).toContainText("From the second.")
  await page.bringToFront()
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" From the first.")
  await expect(source(second)).toContainText("From the first.")
  await expect.poll(() => shared(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. From the first.").replace("Second paragraph.", "Second paragraph. From the second."))
})

for (const view of ["Source", "Rendered"])
  test(`live editing is switched off while someone types in ${view}: the text stays, and is saved by hand`, async ({ page }) => {
    const note = await project(page)
    await open(page, note, view)
    await isLive(note)
    await caretAfter(page, "First paragraph.")
    await page.keyboard.type(" Before.")
    await expect.poll(() => shared(note)).toContain("Before.")
    note.fake.live.enabled = false
    await page.keyboard.type(" While it was switched off, typing goes on without a pause until the very end.", { delay: 60 })
    const text = view === "Source" ? source(page) : rendered(page)
    const all = NOTE.replace("First paragraph.", "First paragraph. Before. While it was switched off, typing goes on without a pause until the very end.")
    await expect(text).toContainText("goes on without a pause until the very end.")
    await expect(page.getByText("Live editing is off for now. Save as usual.")).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole("tab", { name: "note.md, unsaved changes" })).toBeVisible()
    // Undo is of what is typed from here, and typing goes on where the caret is.
    await page.keyboard.type(" More.")
    await expect(text).toContainText("until the very end. More.")
    await save(page)
    await expect.poll(() => file(note), { timeout: 20_000 }).toBe(all.replace("very end.", "very end. More."))
    await expect(page.getByRole("tab", { name: "note.md", exact: true })).toBeVisible()
    // Switched on again, the next opening is live.
    note.fake.live.enabled = true
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith("live-on:")) localStorage.removeItem(key)
    })
    await page.reload()
    await isLive(note)
    await expect(view === "Source" ? source(page) : rendered(page)).toContainText("until the very end. More.", { timeout: 30_000 })
  })

test("live editing is switched off while two people type and both save: one message asks what to do, and only again at the next save", async ({ page, browser, appErrors }) => {
  appErrors.expect("was changed elsewhere while you were editing")
  appErrors.expect("Save conflict on note.md")
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  const other = await join(browser, note)
  await caretAfter(page, "First paragraph.")
  await caretAfter(other.page, "Second paragraph.")
  await page.keyboard.type(" Mine.")
  await other.page.keyboard.type(" Theirs.")
  await expect.poll(() => shared(note)).toBe(NOTE.replace("First paragraph.", "First paragraph. Mine.").replace("Second paragraph.", "Second paragraph. Theirs."))
  note.fake.live.enabled = false
  await page.keyboard.type(" Mine after.")
  await other.page.keyboard.type(" Theirs after.")
  for (const at of [page, other.page]) await expect(at.getByText("Live editing is off for now. Save as usual.")).toBeVisible({ timeout: 30_000 })
  await save(other.page)
  await expect.poll(() => file(note), { timeout: 20_000 }).toContain("Theirs after.")
  note.fake.signal(note.id, note.fake.server.projects.get(note.id)!.revision)
  const asked = page.getByRole("alert").filter({ hasText: "note.md" })
  await expect(asked).toContainText("was changed elsewhere while you were editing", { timeout: 20_000 })
  // The refused save has the choice, so its message takes the place of the other one.
  await save(page)
  await expect(asked.filter({ hasText: "Save conflict on note.md" })).toBeVisible({ timeout: 20_000 })
  await expect(asked).toHaveCount(1)
  await page.waitForTimeout(1500)
  await expect(asked).toHaveCount(1)
  await asked.getByRole("button", { name: "Keep editing", exact: true }).click()
  await expect(asked).toHaveCount(0)
  await caretAfter(page, "Third paragraph.")
  await page.keyboard.type(" Mine too.")
  await page.waitForTimeout(1500)
  await expect(asked).toHaveCount(0)
  await save(page)
  await expect(asked).toHaveCount(1)
  await expect(asked).toContainText("Save conflict on note.md")
  await asked.getByRole("button", { name: "Overwrite with my version" }).click()
  await expect.poll(() => file(note), { timeout: 20_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Mine. Mine after.").replace("Second paragraph.", "Second paragraph. Theirs.").replace("Third paragraph.", "Third paragraph. Mine too."))
  await expect(asked).toHaveCount(0)
  await other.close()
})

test("a role that is lost makes the note read only with what was typed, and a role given back sends it", async ({ page }) => {
  const note = await project(page, { role: "editor" })
  await open(page, note)
  await isLive(note)
  const release = await hold(page, "functions/v1/live-notes")
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Too late.")
  await expect(source(page)).toContainText("Too late.")
  // After it: a note that knows of it already takes no typing.
  note.fake.server.share(note.id, person.id, "viewer")
  release()
  await expect(page.getByText("You cannot change this note any more.")).toBeVisible({ timeout: 20_000 })
  await expect(source(page)).toContainText("Too late.")
  expect(shared(note)).not.toContain("Too late.")
  await page.keyboard.type("Not taken")
  await expect(source(page)).not.toContainText("Not taken")
  note.fake.server.share(note.id, person.id, "editor")
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect.poll(() => shared(note), { timeout: 20_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Too late."))
  // The server has it before the page hears so, and until then the note takes no typing.
  await expect(page.getByText("You cannot change this note any more.")).toHaveCount(0)
  await page.keyboard.press("End")
  await page.keyboard.type(" Again.")
  await expect.poll(() => shared(note), { timeout: 20_000 }).toContain("Too late. Again.")
})

test("a viewer follows what others type and writes nothing, and never makes a note live", async ({ page }) => {
  const note = await project(page, { role: "viewer" })
  await open(page, note, "Rendered")
  await page.waitForTimeout(1500)
  expect(note.fake.live.note(note.id, note.path).room).toBeNull()
  // Nobody had typed in it when they opened it: they see it all the same, without a reload.
  await theyType(note, "Third", "Live. ")
  await expect(rendered(page)).toContainText("Live. Third paragraph.", { timeout: 30_000 })
  await page.reload()
  await expect(rendered(page)).toContainText("Live. Third paragraph.", { timeout: 30_000 })
  await theyType(note, "Second", "More. ")
  await expect(rendered(page)).toContainText("More. Second paragraph.", { timeout: 10_000 })
  expect(note.fake.requests.some((request) => /save_files|save_live_note$/.test(request.url()))).toBe(false)
})

test("in a network that lets no signals through, what others type still comes within seconds", async ({ page }) => {
  const note = await project(page)
  // The later handler counts: no connection is ever made.
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, (socket) => void socket.close())
  await open(page, note)
  await isLive(note)
  await theyType(note, "Third", "Unheard. ")
  await expect(source(page)).toContainText("Unheard. Third paragraph.", { timeout: 15_000 })
})

test("a version saved outside comes in place, beside what is typed", async ({ page }) => {
  const note = await project(page)
  await open(page, note, "Split")
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await expect.poll(() => file(note), { timeout: 30_000 }).toContain("Mine.")
  await changeFile(note, ({ content, base_version }) => ({ op: "put", path: "note.md", content: content.replace("Third paragraph.", "Third paragraph, restored."), base_version }))
  await expect(source(page)).toContainText("Third paragraph, restored.", { timeout: 15_000 })
  await expect(rendered(page)).toContainText("Third paragraph, restored.")
  await page.keyboard.type(" And on.")
  await expect.poll(() => shared(note), { timeout: 15_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Mine. And on.").replace("Third paragraph.", "Third paragraph, restored."))
})

test("a note renamed elsewhere and here while someone types keeps its text and its Undo", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Before the move.")
  await changeFile(note, ({ base_version }) => ({ op: "move", path: "note.md", to: "plans.md", base_version }))
  await expect(page.getByRole("tab", { name: "plans.md" })).toBeVisible({ timeout: 20_000 })
  const moved = { ...note, path: "plans.md" }
  await expect(source(page)).toContainText("Before the move.")
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" After it.")
  await expect.poll(() => shared(moved), { timeout: 15_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Before the move.").replace("Second paragraph.", "Second paragraph. After it."))
  // And here, with a word that is not a version yet.
  await page.keyboard.type(" Then renamed here.")
  await menu(page, "plans.md", "Rename")
  const name = page.getByRole("dialog").getByLabel("New file name")
  // Its first focus selects the name without its ending.
  await expect(name).toBeFocused()
  await name.fill("final.md")
  await name.press("Enter")
  await expect(page.getByRole("tab", { name: "final.md" })).toBeVisible({ timeout: 20_000 })
  await expect(source(page)).toContainText("Then renamed here.")
  await expect.poll(() => file({ ...note, path: "final.md" }), { timeout: 30_000 }).toContain("After it. Then renamed here.")
  await caretAfter(page, "Third paragraph.")
  await page.keyboard.type(" End.")
  await expect.poll(() => shared({ ...note, path: "final.md" }), { timeout: 15_000 }).toContain("Third paragraph. End.")
})

test("a note deleted elsewhere stays on screen, read only, to copy or export", async ({ page, appErrors }) => {
  appErrors.expect("This note was deleted")
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Kept.")
  await expect.poll(() => file(note), { timeout: 30_000 }).toContain("Kept.")
  await changeFile(note, ({ base_version }) => ({ op: "delete", path: "note.md", base_version }))
  await expect(page.getByText("This note was deleted, or you no longer have access to it.").first()).toBeVisible({ timeout: 20_000 })
  await expect(source(page)).toContainText("Kept.")
  await expect(page.getByRole("button", { name: "Export a copy" })).toBeVisible()
  await page.waitForTimeout(3000)
  expect(note.fake.server.paths(note.id)).toEqual([])
  await expect(source(page)).toContainText("Kept.")
})

test("an edit on its way from the rendered view when the note is deleted stays in the text, and only the deletion is told", async ({ page, appErrors }) => {
  appErrors.expect("This note was deleted")
  await recordFrameMessages(page)
  const note = await project(page)
  await open(page, note, "Rendered")
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.evaluate(() => {
    window.transactionGate.enabled = true
  })
  await page.keyboard.type(" On its way.")
  await page.waitForFunction(() => window.transactionGate.held.length > 0)
  await changeFile(note, ({ base_version }) => ({ op: "delete", path: "note.md", base_version }))
  await expect(page.getByText("This note was deleted, or you no longer have access to it.").first()).toBeVisible({ timeout: 20_000 })
  await releaseTransactions(page)
  // The rest of the words were waiting in the view for the answer to the first.
  await expect.poll(() => page.evaluate(() => window.frameMessages.filter(({ kind }) => kind === "fluid-pending").at(-1)?.pending)).toBe(false)
  await expect(rendered(page)).toContainText("First paragraph. On its way.")
  await expect(page.getByText("Edit not applied")).toHaveCount(0)
  await showView(page, "Source")
  await expect(source(page)).toContainText("First paragraph. On its way.")
})

/** The field of a rendered note that has the words, and what stands in it as the person types. */
async function typeIn(page: Page, words: string) {
  await rendered(page).getByText(words, { exact: true }).click()
  await rendered(page).evaluate(() => addEventListener("input", ({ target }) => Object.assign(window, { field: (target as HTMLTextAreaElement).value ?? (target as HTMLElement).textContent }), true))
  return () => rendered(page).evaluate(() => (window as unknown as { field: string }).field)
}

for (const [where, block] of [["a table's cell", "| Who |\n| --- |\n| Words |\n"], ["a code block", "```js\nWords\n```\n"]] as const) {
  const typesOn = async (page: Page, gate: boolean) => {
    if (gate) await recordFrameMessages(page)
    const note = await project(page, { content: `${NOTE}\n${block}` })
    await open(page, note, "Rendered")
    await isLive(note)
    return note
  }
  const allThere = async (page: Page, typed: string) => {
    await expect(rendered(page)).toContainText(typed)
    await expect(frame(page).getByText("An edit was interrupted")).toHaveCount(0)
    await expect(page.getByText("Edit not applied")).toHaveCount(0)
    await showView(page, "Source")
    await expect(source(page)).toContainText(typed)
  }

  test(`what is typed in ${where} up to the moment the note is deleted is in its text`, async ({ page, appErrors }) => {
    appErrors.expect("This note was deleted")
    const note = await typesOn(page, false)
    const typed = await typeIn(page, "Words")
    const deleted = page.getByText("This note was deleted, or you no longer have access to it.").first()
    const deleting = changeFile(note, ({ base_version }) => ({ op: "delete", path: "note.md", base_version }))
    // It is sent when the typing pauses, and here it does not.
    for (let letter = 0; !(await deleted.isVisible()); letter++) await page.keyboard.type(String.fromCharCode(97 + (letter % 26)))
    await deleting
    expect(await typed()).toContain("a")
    await allThere(page, await typed())
  })

  test(`what is typed in ${where} while the edit before is on its way is in the text of a note that is deleted`, async ({ page, appErrors }) => {
    appErrors.expect("This note was deleted")
    const note = await typesOn(page, true)
    const typed = await typeIn(page, "Words")
    await page.evaluate(() => {
      window.transactionGate = { enabled: true, everything: true, held: [] }
    })
    await page.keyboard.type("one")
    await page.waitForFunction(() => window.transactionGate.held.some(({ data }) => ["prose-edit", "fluid-transaction"].includes((data as { kind: string }).kind)))
    await page.keyboard.type("two")
    await expect.poll(typed).toContain("onetwo")
    // It arrives as soon as the note is read only.
    const arrives = page.evaluate(async () => {
      while (!document.querySelector('[data-live-state="no-access"]')) await new Promise(requestAnimationFrame)
      window.transactionGate.enabled = false
      for (const { port, data } of window.transactionGate.held.splice(0)) port.dispatchEvent(new MessageEvent("message", { data }))
    })
    await changeFile(note, ({ base_version }) => ({ op: "delete", path: "note.md", base_version }))
    await arrives
    await allThere(page, await typed())
  })
}

for (const view of ["Source", "Rendered"])
  test(`a deleted note that is recovered is live again in place in ${view}, and words that were not sent are its person's to save`, { tag: "@mobile-parity" }, async ({ page, browser, appErrors }) => {
    appErrors.expect("This note was deleted")
    const note = await project(page)
    await open(page, note, view)
    await isLive(note)
    const other = await join(browser, note, view)
    const text = (at: Page) => (view === "Source" ? source(at) : rendered(at))
    await caretAfter(page, "First paragraph.")
    await page.keyboard.type(" Kept.")
    await expect(text(other.page)).toContainText("Kept.")
    await expect.poll(() => file(note), { timeout: 30_000 }).toContain("Kept.")
    const recovered = file(note)!
    const release = await hold(other.page, "functions/v1/live-notes")
    await caretAfter(other.page, "Second paragraph.")
    await other.page.keyboard.type(" Not sent.")
    await expect(text(other.page)).toContainText("Not sent.")
    await changeFile(note, ({ base_version }) => ({ op: "delete", path: "note.md", base_version }))
    release()
    const deleted = (at: Page) => at.getByText("This note was deleted, or you no longer have access to it.")
    for (const at of [page, other.page]) await expect(deleted(at).first()).toBeVisible({ timeout: 30_000 })
    await expect(text(other.page)).toContainText("Not sent.")
    // As from the history: the same text under the same path, and another file.
    await changeFile(note, () => ({ op: "put", path: "note.md", content: recovered }))
    for (const at of [page, other.page]) await expect(deleted(at)).toHaveCount(0, { timeout: 30_000 })
    await isLive(note)
    await isLive(note, somebodyElse.id)
    await caretAfter(page, "Third paragraph.")
    await page.keyboard.type(" Again.")
    await expect(text(other.page)).toContainText("Third paragraph. Again.", { timeout: 15_000 })
    // Nobody shares it for them: they may have typed it as an answer to what is gone.
    await expect(text(other.page)).toContainText("Second paragraph. Not sent.")
    await expect(stateWord(other.page)).toHaveText("Private draft")
    await expect(other.page.getByText("You have changes from before that nobody else has seen.")).toBeVisible()
    expect(shared(note)).not.toContain("Not sent.")
    await caretAfter(other.page, "Second paragraph.")
    await save(other.page)
    await expect(text(page)).toContainText("Second paragraph. Not sent.", { timeout: 15_000 })
    await expect(stateWord(other.page)).toHaveText("Live", { timeout: 15_000 })
    const all = NOTE.replace("First paragraph.", "First paragraph. Kept.").replace("Second paragraph.", "Second paragraph. Not sent.").replace("Third paragraph.", "Third paragraph. Again.")
    await expect.poll(() => file(note), { timeout: 30_000 }).toBe(all)
    await other.close()
  })

test("a note that could not go live is tried again, and is in the ordinary editor until then", async ({ page }) => {
  const note = await project(page)
  let refuse = true
  await page.route("**/rpc/read_live_note", (route) => (refuse ? route.fulfill({ status: 503, body: "{}" }) : route.fallback()))
  await open(page, note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" By hand.")
  await save(page)
  await expect.poll(() => file(note), { timeout: 15_000 }).toContain("By hand.")
  expect(note.fake.live.note(note.id, note.path).room).toBeNull()
  refuse = false
  // Nobody has to leave the window and come back.
  await isLive(note)
  await page.keyboard.type(" Live.")
  await expect.poll(() => shared(note), { timeout: 15_000 }).toContain("By hand. Live.")
})

test("an embedded note is live too, beside a tab that has it open and in two places at once", async ({ page, browser }) => {
  const note = await project(page, { path: "child.md" })
  await note.fake.server.remote(person.id).saveFiles(note.id, crypto.randomUUID(), [{ op: "put", path: "parent.mdx", content: '# Parent\n\n<Document src="child.md" />\n\n<Document src="child.md" />\n' }])
  await page.goto(address(note, "parent.mdx"))
  await showView(page, "Rendered")
  const embedded = (index: number) => frame(page).locator('[data-document-embed="child.md"]').nth(index).frameLocator("iframe").locator(".ProseMirror")
  await expect(embedded(0)).toContainText("First paragraph.", { timeout: 30_000 })
  await isLive(note)
  const other = await join(browser, note)
  await caretAfter(other.page, "Second paragraph.")
  await other.page.keyboard.type(" From a tab.")
  for (const index of [0, 1]) await expect(embedded(index)).toContainText("Second paragraph. From a tab.", { timeout: 15_000 })
  await embedded(0).getByText("First paragraph.").click()
  await page.keyboard.press("End")
  await page.keyboard.type(" From an embed.")
  await expect(source(other.page)).toContainText("From an embed.", { timeout: 15_000 })
  await expect(embedded(1)).toContainText("First paragraph. From an embed.")
  const all = NOTE.replace("First paragraph.", "First paragraph. From an embed.").replace("Second paragraph.", "Second paragraph. From a tab.")
  await expect.poll(() => shared(note)).toBe(all)
  // The parent's Save makes a version of what is embedded in it.
  await save(page)
  await expect.poll(() => file(note), { timeout: 5_000 }).toBe(all)
  expect(file({ ...note, path: "parent.mdx" })).toBe('# Parent\n\n<Document src="child.md" />\n\n<Document src="child.md" />\n')
  await other.close()
})

test("a passage that both changed keeps the shared text, and offers this person's version to copy", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  note.fake.offline = true
  await source(page).getByText("Second paragraph.").first().click()
  await page.keyboard.press("End")
  await page.keyboard.press("Shift+Home")
  await page.keyboard.type("Written again, by me.")
  await expect(stateWord(page)).toHaveText("Offline", { timeout: 20_000 })
  // The other version becomes the file's, as when the note was started again meanwhile.
  await changeFile(note, ({ content, base_version }) => ({ op: "put", path: "note.md", content: content.replace("Second paragraph.", "Written again, by someone else."), base_version }))
  note.fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(source(page)).toContainText("by someone else.", { timeout: 20_000 })
  await expect.poll(() => shared(note)).toContain("by someone else.")
  await expect(stateWord(page)).toHaveText("1 left out")
  await page.getByRole("button", { name: "1 passage of yours is not in the note" }).click()
  await expect(page.getByText("Someone else changed a passage that you changed too.")).toBeVisible()
  // Never the clipboard of whoever runs the tests.
  await page.evaluate(() => {
    const clipboard = { writeText: async (text: string) => void Object.assign(window, { copied: text }) }
    Object.defineProperty(navigator, "clipboard", { value: clipboard })
  })
  await page.getByRole("button", { name: "Copy", exact: true }).click()
  await expect(page.getByText("Copied.")).toBeVisible()
  // Words that are kept nowhere else do not go with one press.
  const asked: string[] = []
  page.once("dialog", (dialog) => (asked.push(dialog.message()), void dialog.dismiss()))
  await page.getByRole("button", { name: "Leave it out" }).click()
  await expect.poll(() => asked).toEqual(["Leave your words out of the note? They are kept nowhere else."])
  await expect(page.getByText("Someone else changed a passage that you changed too.")).toBeVisible()
  page.once("dialog", (dialog) => void dialog.accept())
  await page.getByRole("button", { name: "Leave it out" }).click()
  await expect(page.getByText("Someone else changed a passage that you changed too.")).toHaveCount(0)
  expect(await page.evaluate(() => (window as { copied?: string }).copied)).toContain("Written again, by me")
  expect(await shared(note)).not.toContain("by me.")
})

test("closing a tab with an edit still on its way from the rendered view keeps that edit", async ({ page }) => {
  await recordFrameMessages(page)
  const note = await project(page)
  await open(page, note, "Rendered")
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.evaluate(() => {
    window.transactionGate.enabled = true
  })
  await page.keyboard.type(" On its way.")
  await page.waitForFunction(() => window.transactionGate.held.length > 0)
  let asked = 0
  page.on("dialog", (dialog) => (asked++, void dialog.accept()))
  const tab = page.getByRole("tab", { name: /^note\.md/ })
  await tab.locator('[data-slot="tab-close"]').click()
  await releaseTransactions(page)
  await expect(tab).toHaveCount(0)
  await expect.poll(() => shared(note), { timeout: 15_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. On its way."))
  expect(asked).toBe(0)
})

test("a project's download has what was typed, and asks about a private draft", async ({ page }) => {
  const note = await project(page, { live: "manual" })
  await open(page, note)
  await isLive(note)
  await theyType(note, "Third", "Theirs. ")
  await expect(page.getByRole("tab", { name: "note.md" })).toBeVisible()
  const download = async (drafts?: boolean) => {
    await page.getByRole("button", { name: "Live notes, project menu" }).click()
    const downloading = page.waitForEvent("download")
    await page.getByRole("menu").getByRole("menuitem", { name: "Download project" }).click()
    if (drafts !== undefined) {
      const asking = page.getByRole("dialog", { name: "Download Live notes" })
      await expect(asking).toContainText("1 file has unsaved changes.")
      if (drafts) await asking.getByRole("switch", { name: "Include unsaved changes" }).click()
      await asking.getByRole("button", { name: "Download" }).click()
    }
    const { unzipSync } = await import("fflate")
    const stream = await (await downloading).createReadStream()
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(chunk as Buffer)
    return new TextDecoder().decode(unzipSync(new Uint8Array(Buffer.concat(chunks)))["note.md"])
  }
  expect(await download()).toBe(NOTE.replace("Third", "Theirs. Third"))
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Private.")
  await expect(page.getByRole("tab", { name: "note.md, unsaved changes" })).toBeVisible()
  expect(await download(false)).toBe(NOTE.replace("Third", "Theirs. Third"))
  expect(await download(true)).toBe(NOTE.replace("Third", "Theirs. Third").replace("First paragraph.", "First paragraph. Private."))
})

test("a browser that cannot keep what is typed says so, and it is saved all the same", async ({ page, appErrors }) => {
  appErrors.expect("This browser cannot keep your changes")
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await page.evaluate(() => {
    for (const method of ["put", "add"] as const) {
      const write = IDBObjectStore.prototype[method]
      IDBObjectStore.prototype[method] = function (...args: Parameters<IDBObjectStore["put"]>) {
        if (this.transaction.db.name === "elaborating-live-notes") throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
        return write.apply(this, args)
      }
    }
  })
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Not kept here.")
  await expect(page.getByText("This browser cannot keep your changes on this device.")).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => shared(note), { timeout: 15_000 }).toBe(NOTE.replace("First paragraph.", "First paragraph. Not kept here."))
})

test("opening a rendered note after a close never sends the old file over recovered words", async ({ page, context }) => {
  const note = await project(page)
  await open(page, note, "Rendered")
  await isLive(note)
  await theyType(note, "First", "Before. ")
  await expect(rendered(page)).toContainText("Before. First")
  await page.route("**/functions/v1/live-notes", route => route.abort("failed"))
  await caretAfter(page, "Second paragraph.")
  await page.keyboard.type(" Kept.", { delay: 30 })
  await expect(rendered(page)).toContainText("Second paragraph. Kept.")
  page.once("dialog", dialog => void dialog.accept())
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => page.isClosed()).toBe(true)
  await theyType(note, "Third", "Meanwhile. ")
  await note.fake.live.rpc(somebodyElse.id, "save_live_note", keys(note))
  const again = await context.newPage()
  const fake = await fakeSupabase(again, { server: note.fake.server, live: true })
  await signedIn(again)
  await open(again, { ...note, fake }, "Rendered")
  const all = NOTE.replace("First", "Before. First").replace("Second paragraph.", "Second paragraph. Kept.").replace("Third", "Meanwhile. Third")
  await expect.poll(() => shared(note), { timeout: 15_000 }).toBe(all)
  await expect(rendered(again)).toContainText("Meanwhile. Third")
  await expect(rendered(again)).toContainText("Second paragraph. Kept.")
  await save(again)
  await expect.poll(() => file(note), { timeout: 15_000 }).toBe(all)
  expect(shared(note)).toBe(all)
})

for (const during of [false, true]) test(`typing stays in the code that was clicked while its colours were loading, ${during ? "during" : "after"} the press`, async ({ page }) => {
  const colours = Promise.withResolvers<void>()
  await page.route("**/assets/highlighter-*.js", async route => {
    await colours.promise
    await route.continue()
  })
  const note = await project(page, { content: NOTE + "\n```js\nWords\n```\n\n```js\nOther\n```\n" })
  await open(page, note, "Rendered")
  await isLive(note)
  const blocks = rendered(page).locator(".document-code")
  const first = blocks.first().locator("pre")
  if (during) {
    await first.hover()
    await page.mouse.down()
  } else {
    await first.click()
    await expect(first).toBeFocused()
  }
  colours.resolve()
  await expect(blocks.last().locator(".document-code-highlight")).toHaveText("Other")
  if (during) await page.mouse.up()
  await expect(first).toBeFocused()
  await page.keyboard.press("End")
  await page.keyboard.type(" here")
  await expect.poll(() => shared(note), { timeout: 10_000 }).toContain("Words here")
  await page.keyboard.press("Escape")
  await expect(blocks.first().locator(".document-code-highlight")).toHaveText("Words here")
})

test("a late file list cannot reload the saved version over typing as live editing switches off", async ({ page }) => {
  const note = await project(page)
  await open(page, note)
  await isLive(note)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Shared.")
  const sharedVersion = NOTE.replace("First paragraph.", "First paragraph. Shared.")
  await expect.poll(() => shared(note), { timeout: 20_000 }).toBe(sharedVersion)
  await page.evaluate(() => {
    // The project file list checks which live journals are open. Keep
    // that listing behind the file the editor reads during the switch.
    const query = navigator.locks.query.bind(navigator.locks)
    const held = new Promise<void>((resolve) => {
      window.addEventListener("release-list", () => resolve(), { once: true })
    })
    navigator.locks.query = async () => {
      const info = await query()
      document.documentElement.dataset.listWaiting = "yes"
      await held
      return info
    }
  })
  try {
    note.fake.live.enabled = false
    await page.keyboard.type(" Draft.")
    await expect(page.getByText("Live editing is off for now. Save as usual.")).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.listWaiting)).toBe("yes")
    // Wait for the handover, including the journal removal, before checking the text.
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("live-on:")))).toBe(false)
    expect(file(note)).toBe(sharedVersion)
    await expect(source(page)).toContainText("First paragraph. Shared. Draft.")
    await expect(page.getByRole("tab", { name: /note\.md, unsaved changes/i })).toBeVisible()
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event("release-list")))
  }
  await save(page)
  await expect.poll(() => file(note), { timeout: 20_000 }).toBe(sharedVersion.replace(" Shared.", " Shared. Draft."))
})
