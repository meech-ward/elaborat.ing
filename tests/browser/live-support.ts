import type { Browser, Locator, Page } from "@playwright/test"
import * as Y from "yjs"
import { encodeBytes, hydrateLiveRoom, type LiveRead } from "../../shared/live-note.ts"
import { fakeSupabase, person, session, signedIn, somebodyElse, type FakeSupabase } from "./fake-supabase.ts"
import { expect } from "./fixtures.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

/** A hosted note with live editing, and other people and agents at work in it, for the specs of what a live note shows. */
export const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"
export type LiveNote = { fake: FakeSupabase; id: string; path: string }

export const source = (page: Page) => page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()
export const rendered = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]:visible').first().locator(".ProseMirror")

export async function liveProject(
  page: Page,
  { live = true, content = NOTE, path = "note.md", role }: { live?: boolean | "manual"; content?: string; path?: string; role?: "viewer" | "commenter" | "editor" } = {},
): Promise<LiveNote> {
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
const keys = ({ fake, id, path }: LiveNote) => ({ project_id: id, file_id: fake.live.note(id, path).fileId })
export const isHere = (note: LiveNote, user: string = person.id) =>
  expect
    .poll(async () => ((await note.fake.live.rpc(user, "read_live_note_presence", keys(note))) as { actor_id: string }[]).some(({ actor_id }) => actor_id === user), { timeout: 30_000 })
    .toBe(true)

export async function openNote(page: Page, note: LiveNote, view = "Source") {
  await page.goto(new URL(`projects/${note.id}/${note.path}`, APP_URL).href)
  await showView(page, view)
  if (view !== "Rendered") await expect(source(page)).toContainText("Plan", { timeout: 30_000 })
  if (view !== "Source") await expect(rendered(page)).toContainText("Plan", { timeout: 30_000 })
}
/** Another person at the same note, in a browser of their own. */
export async function joinNote(browser: Browser, note: LiveNote, view = "Source", as = somebodyElse) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const fake = await fakeSupabase(page, { server: note.fake.server, live: true, as })
  await signedIn(page, session(as))
  await openNote(page, { ...note, fake }, view)
  await isHere(note, as.id)
  return { page, fake, close: () => context.close() }
}
/** Someone types without an app: the same function, with the same checks. */
export async function theyType(note: LiveNote, before: string, words: string, user = somebodyElse.id) {
  const at = keys(note)
  const room = ((await note.fake.live.request(user, { action: "open", ...at })) as LiveRead).room!
  const doc = hydrateLiveRoom(room),
    vector = Y.encodeStateVector(doc),
    text = doc.getText("source")
  const place = text.toString().indexOf(before)
  if (place < 0) throw new Error(`The note has no "${before}"`)
  text.insert(place, words)
  await note.fake.live.request(user, { action: "update", ...at, session_id: room.session_id, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) })
}
/** Their agent changes a passage. */
export const agentWrites = (note: LiveNote, before: string, after: string, user = somebodyElse.id) => note.fake.live.note(note.id, note.path).agent(before, after, user)
export const sharedText = ({ fake, id, path }: LiveNote) => fake.live.note(id, path).source()
export const savedText = ({ fake, id, path }: LiveNote) => fake.server.content(id, path)

/** Put the caret at the end of the line with these words. */
export async function caretAfter(page: Page, words: string) {
  const edit = page.getByRole("button", { name: "Edit source", exact: true })
  if (await edit.isVisible()) await edit.click()
  await expect.poll(async () => (await source(page).isVisible()) || (await rendered(page).isVisible()), { timeout: 30_000 }).toBe(true)
  const on: Locator = (await source(page).isVisible()) ? source(page) : rendered(page)
  await on.getByText(words, { exact: false }).first().click()
  await page.keyboard.press("End")
}

/** The button that says how the note is saved. */
export const state = (page: Page) => page.getByRole("button", { name: /, saving and updates$/ })
export const menu = (page: Page) => page.getByRole("menu", { name: "Saving and updates" })
export const word = (page: Page) => state(page).locator("[data-live-word]")
/** How the note is saved, chosen as a person does. */
export async function chooseMode(page: Page, name: string) {
  await state(page).click()
  await menu(page).getByRole("menuitemradio", { name, exact: true }).click()
}
export const changes = (page: Page) => page.locator("[data-live-changes]")
export const people = (page: Page) => page.getByRole("button", { name: /^People in this note/ })
