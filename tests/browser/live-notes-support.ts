import type { Browser } from "@playwright/test"
import * as Y from "yjs"
import { encodeBytes, hydrateLiveRoom, type LiveRead } from "../../shared/live-note.ts"
import type { SaveChange } from "../../src/features/project-storage/model.ts"
import { fakeSupabase, person, session, signedIn, somebodyElse, type FakeSupabase } from "./fake-supabase.ts"
import { expect, type Page } from "./fixtures.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// A hosted project whose notes are on live text, for the specs of what the app
// does with such notes: more than one file, and someone else who writes too.

export const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"
export type LiveProject = { fake: FakeSupabase; id: string; as: string }

export async function liveProject(page: Page, files: Record<string, string>, { live = true, folders = [] }: { live?: boolean | "manual"; folders?: string[] } = {}): Promise<LiveProject> {
  const fake = await fakeSupabase(page, { live })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Live notes")
  await remote.saveFiles(id, crypto.randomUUID(), [
    ...folders.map((path): SaveChange => ({ op: "mkdir", path })),
    ...Object.entries(files).map(([path, content]): SaveChange => ({ op: "put", path, content })),
  ])
  fake.server.share(id, somebodyElse.id, "editor")
  await signedIn(page)
  return { fake, id, as: person.id }
}

export const source = (page: Page) => page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()
export const frame = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]:visible').first()
export const rendered = (page: Page) => frame(page).locator(".ProseMirror")
export const address = ({ id }: LiveProject, path = "") => new URL(`projects/${id}/${path}`, APP_URL).href

export const liveKeys = ({ fake, id }: LiveProject, path: string) => ({ project_id: id, file_id: fake.live.note(id, path).fileId })
/** The page's note is on live text: someone has it open on the server. */
export const isLive = (project: LiveProject, path: string) =>
  expect.poll(async () => ((await project.fake.live.rpc(project.as, "read_live_note_presence", liveKeys(project, path))) as { actor_id: string }[]).some(({ actor_id }) => actor_id === project.as), { timeout: 30_000 }).toBe(true)

export async function openNote(page: Page, project: LiveProject, path: string, view = "Source") {
  await page.goto(address(project, path))
  await showView(page, view)
  if (view !== "Rendered") await expect(source(page)).toBeVisible({ timeout: 30_000 })
  if (view !== "Source") await expect(rendered(page)).toBeVisible({ timeout: 30_000 })
}

/** Another person at the same project, in a browser of their own. */
export async function join(browser: Browser, project: LiveProject, path: string, view = "Rendered", as = somebodyElse) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const fake = await fakeSupabase(page, { server: project.fake.server, live: true, as })
  await signedIn(page, session(as))
  const theirs = { ...project, fake, as: as.id }
  await openNote(page, theirs, path, view)
  await isLive(theirs, path)
  return { page, project: theirs, close: () => context.close() }
}

/** Someone else types without an app: the same function, with the same checks. */
export async function theyType(project: LiveProject, path: string, before: string, words: string, user = somebodyElse.id) {
  const at = liveKeys(project, path)
  const room = ((await project.fake.live.request(user, { action: "open", ...at })) as LiveRead).room!
  const doc = hydrateLiveRoom(room), vector = Y.encodeStateVector(doc), text = doc.getText("source")
  const place = text.toString().indexOf(before)
  if (place < 0) throw new Error(`The note has no "${before}"`)
  text.insert(place, words)
  await project.fake.live.request(user, { action: "update", ...at, session_id: room.session_id, mutation_id: crypto.randomUUID(), update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)) })
}
/** The text everyone shares now, and the newest saved version of the file. */
export const shared = ({ fake, id }: LiveProject, path: string) => fake.live.note(id, path).source()
export const file = ({ fake, id }: LiveProject, path: string) => fake.server.content(id, path)

/** Put the caret at the end of the line with these words. */
export async function caretAfter(page: Page, words: string) {
  const edit = page.getByRole("button", { name: "Edit source", exact: true })
  if (await edit.isVisible()) await edit.click()
  if (await rendered(page).isVisible() && !await source(page).isVisible()) await rendered(page).getByText(words, { exact: false }).first().click()
  else await source(page).getByText(words, { exact: false }).first().click()
  await page.keyboard.press("End")
}
export const save = async (page: Page) => page.keyboard.press((await page.evaluate(() => navigator.userAgent.includes("iPhone"))) ? "Meta+s" : "ControlOrMeta+s")
export const fileList = (page: Page) => page.getByRole("navigation", { name: "Workspace files" }).first()
export async function fileMenu(page: Page, path: string, item: string) {
  await fileList(page).getByRole("button", { name: `Actions for ${path}`, exact: true }).click()
  await page.getByRole("menuitem", { name: item, exact: true }).click()
}
/** The commands of the open file: its tab's menu on a desktop, "..." on a phone. */
export async function openFileAction(page: Page, path: string, item: string) {
  const more = page.locator('[data-slot="phone-header"]:visible').getByRole("button", { name: "File actions" })
  if (await more.isVisible()) await more.click()
  else await page.getByRole("tab", { name: new RegExp(`^${path.replaceAll(".", "\\.")}(,|$)`) }).click({ button: "right" })
  await page.getByRole("menuitem", { name: item, exact: true }).click()
}
