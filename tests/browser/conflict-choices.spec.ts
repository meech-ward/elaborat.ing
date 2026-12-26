import type { Locator } from "@playwright/test"
import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Choosing between two versions of a file loses no keystroke and no shape:
// not one typed while the choice is stored, not one still in an open code
// block, table cell or label, and not one typed while the choice is sent.
// Saves and storage are held back until the test lets go, so no test depends
// on how fast anything is.

test.describe.configure({ timeout: 90_000 })

// Each test makes the conflict on purpose: its banners, and the sync status.
test.beforeEach(({ appErrors }) => {
  appErrors.expect(/on another device|Another device made a file|this diagram is kept in|The project already has another file/)
  appErrors.expect("Changed in two places: choose which version to keep")
  appErrors.expect(/was changed elsewhere while you were editing|was saved somewhere else while you were editing|changed after you started editing/)
})

const NOTE = "# Plan\n\n```js\nlet a = 1\n```\n\n| Name | Size |\n| --- | --- |\n| Oak | tall |\n\nShared line\n"
const box = (id: string, x: number) => ({
  id, type: "rectangle", x, y: 0, width: 160, height: 80, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
  strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1, version: 1,
  versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
})
const scene = (...elements: object[]) => `${JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} }, null, 2)}\n`
const SCENE = scene(box("box-1", 0))
const THEIR_SCENE = scene({ ...box("box-1", 60), version: 2, versionNonce: 2 })

const conflict = (page: Page) => page.getByRole("alert").filter({ hasText: /so its sync stopped|can't sync under that name/ })
const source = (page: Page) => page.locator(".monaco-editor:visible .view-lines, .touch-source:visible .cm-content").first()
const frame = (page: Page) => page.frameLocator('iframe[title="Isolated document preview"]')
const saveButton = (page: Page) => page.getByRole("button", { name: "Save", exact: true })
const tabs = (page: Page) => page.getByRole("tab").evaluateAll((all) => all.map((tab) => tab.getAttribute("aria-label") ?? tab.textContent))

async function openProject(page: Page, files: Record<string, string>, file: string) {
  // A live note takes both changes in, and never asks which version to keep (live-editor.spec.ts).
  const fake = await fakeSupabase(page, { live: false })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Conflicts")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries(files).map(([path, content]) => ({ op: "put" as const, path, content })))
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${file}`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 30_000 })
  return { fake, id }
}

/** Save files on the server, or delete them (null), as another device would. */
async function onServer(fake: FakeSupabase, id: string, files: Record<string, string | null>) {
  const known = fake.server.projects.get(id)!.files
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), Object.entries(files).map(([path, content]) => {
    const base = known.has(path) ? { base_version: known.get(path)!.version } : {}
    return content === null ? { op: "delete" as const, path, base_version: known.get(path)!.version } : { op: "put" as const, path, content, ...base }
  }))
}

async function reconnect(page: Page, fake: FakeSupabase) {
  fake.offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(conflict(page)).toBeVisible({ timeout: 30_000 })
}

async function toEnd(page: Page) {
  // On an iPhone the source editor takes Command, whatever the test runs on.
  const iPhone = await page.evaluate(() => navigator.userAgent.includes("iPhone"))
  await page.keyboard.press(iPhone ? "Meta+End" : "ControlOrMeta+End")
}

async function typeAtEnd(page: Page, text: string) {
  await expect(source(page)).toBeVisible({ timeout: 20_000 })
  const touch = page.getByRole("button", { name: "Edit source", exact: true })
  if (await touch.isVisible()) await touch.click()
  await source(page).click()
  await toEnd(page)
  // Keys, since Firefox can put inserted text into Source twice (docs/tasks.md).
  await page.keyboard.type(text)
}

async function newFile(page: Page, item: string, path: string) {
  await page.getByRole("button", { name: "New file", exact: true }).click()
  await page.getByRole("menuitem", { name: item, exact: true }).click()
  const name = page.getByRole("textbox", { name: /^Name of the new / })
  await name.fill(path)
  await name.press("Enter")
}

/** a.md with "My line" saved here and "Their line" on the server. */
async function noteInConflict(page: Page) {
  const { fake, id } = await openProject(page, { "a.md": NOTE }, "a.md")
  await showView(page, "Source")
  fake.offline = true
  await typeAtEnd(page, "My line\n")
  // Under Android's profile, Save can come before the last key is in the text (docs/tasks.md).
  await expect.poll(() => textOf(page, "a.md")).toBe(`${NOTE}My line\n`)
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("tab", { name: "a.md, unsaved changes" })).toHaveCount(0)
  await onServer(fake, id, { "a.md": `${NOTE}Their line\n` })
  return { fake, id }
}

/** Hold every save the page sends until `release`. */
async function holdSaves(page: Page) {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let waiting = 0
  await page.route("**/rest/v1/rpc/save_files", async (route) => {
    if (route.request().method() === "POST") {
      waiting += 1
      await released
    }
    await route.fallback()
  })
  return { release, sending: () => expect.poll(() => waiting).toBeGreaterThan(0) }
}

/** What this device stores from now on under one name: whether it had a saved copy, and unsaved edits. */
async function recordWrites(page: Page, path: string) {
  await page.evaluate((path) => {
    const written: string[] = []
    const { put } = IDBObjectStore.prototype
    IDBObjectStore.prototype.put = function (value: { path?: string; content?: string | null; draft?: unknown }, ...rest) {
      if (this.name === "files" && value.path === path) written.push(`${value.draft ? "unsaved" : "saved"}, ${value.content === null ? "without" : "with"} a saved copy`)
      return put.call(this, value, ...rest)
    }
    Object.assign(window, { written })
  }, path)
  return () => page.evaluate(() => (window as unknown as { written: string[] }).written)
}

/** Hold this device's file storage, so nothing the page stores finishes until `release`. */
async function holdStorage(page: Page) {
  await page.evaluate(async () => {
    const releases: Array<() => void> = []
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open(name)
        opening.onsuccess = () => resolve(opening.result)
        opening.onerror = () => reject(opening.error)
      })
      if (!db.objectStoreNames.contains("files")) {
        db.close()
        continue
      }
      const tx = db.transaction("files", "readwrite")
      const store = tx.objectStore("files")
      let held = true
      // A transaction lives while it has requests, and others on its store wait for it.
      const next = () => { if (held) store.count().onsuccess = next }
      await new Promise<void>((resolve) => { store.count().onsuccess = () => { resolve(); next() } })
      tx.oncomplete = () => db.close()
      releases.push(() => { held = false })
    }
    Object.assign(window, { releaseStorage: () => { for (const release of releases) release() } })
  })
  return () => page.evaluate(() => (window as unknown as { releaseStorage(): void }).releaseStorage())
}

type Row = { path: string; saved: string | null; draft: string | null; conflict: boolean }
/** The files on this device, as stored. */
const stored = (page: Page): Promise<Row[]> => page.evaluate(async () => {
  const rows: Row[] = []
  for (const { name } of await indexedDB.databases()) {
    if (!name) continue
    const db = await new Promise<IDBDatabase>((resolve) => { const opening = indexedDB.open(name); opening.onsuccess = () => resolve(opening.result) })
    if (db.objectStoreNames.contains("files")) {
      const files = await new Promise<Array<{ path: string; content: string | null; draft: { content: string } | null; conflict: unknown }>>((resolve) => {
        const all = db.transaction("files").objectStore("files").getAll()
        all.onsuccess = () => resolve(all.result)
      })
      rows.push(...files.map((file) => ({ path: file.path, saved: file.content, draft: file.draft?.content ?? null, conflict: Boolean(file.conflict) })))
    }
    db.close()
  }
  return rows
})
/** What the file is here: its unsaved edits, or its saved text. */
const textOf = async (page: Page, path: string) => {
  const row = (await stored(page)).find((file) => file.path === path)
  return row?.draft ?? row?.saved ?? null
}
const shapes = (text: string | null | undefined) => text ? (JSON.parse(text).elements as Array<{ type: string; isDeleted?: boolean; text?: string }>).filter((element) => !element.isDeleted) : []

async function drawRectangle(page: Page, dx: number, dy: number) {
  const area = (await page.locator(".excalidraw:visible canvas").first().boundingBox())!
  const [x, y] = [area.x + area.width / 2 + dx, area.y + area.height / 2 + dy]
  await page.mouse.click(area.x + area.width / 2 + 220, area.y + area.height / 2 + 140)
  await page.keyboard.press("2")
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 90, y + 60, { steps: 6 })
  await page.mouse.up()
}

for (const choice of ["Keep mine", "Keep theirs", "Keep both"]) {
  test(`${choice} in a note is done at once on a slow connection, and typing goes on`, async ({ page }) => {
    const { fake, id } = await noteInConflict(page)
    await reconnect(page, fake)
    const saves = await holdSaves(page)
    await conflict(page).getByRole("button", { name: choice }).click()
    await saves.sending()
    await expect(conflict(page)).toHaveCount(0)
    await expect(source(page)).toContainText(choice === "Keep mine" ? "My line" : "Their line")
    await typeAtEnd(page, "While sending\n")
    await expect(source(page)).toContainText("While sending")
    await expect.poll(() => textOf(page, "a.md")).toContain("While sending")

    saves.release()
    const copy = choice === "Keep mine" ? "a (other copy).md" : "a (my copy).md"
    await expect.poll(() => fake.server.content(id, copy)).toContain(choice === "Keep mine" ? "Their line" : "My line")
    await expect(page.getByRole("status").filter({ hasText: /Synced|Unsaved/ }).first()).toBeVisible()
    await expect(source(page)).toContainText("While sending")
    expect(await textOf(page, "a.md")).toBe(`${NOTE}${choice === "Keep mine" ? "My" : "Their"} line\nWhile sending\n`)
  })

  test(`${choice} in a note keeps what is typed while the choice is stored`, { tag: "@mobile-parity" }, async ({ page }) => {
    const { fake } = await noteInConflict(page)
    await reconnect(page, fake)
    const release = await holdStorage(page)
    await conflict(page).getByRole("button", { name: choice }).click()
    await typeAtEnd(page, "Last words\n")
    await expect(source(page)).toContainText("Last words")
    await release()

    await expect(conflict(page)).toHaveCount(0)
    // They came after the text the copy was made from, so they are unsaved edits in the note.
    await expect.poll(() => textOf(page, "a.md")).toBe(`${NOTE}My line\nLast words\n`)
    await expect(source(page)).toContainText("Last words")
    if (choice === "Keep mine") return
    await expect(page.getByRole("alert").filter({ hasText: "was changed elsewhere while you were editing" })).toBeVisible()
    expect((await stored(page)).find((file) => file.path === "a.md")?.saved).toBe(`${NOTE}Their line\n`)
    await expect.poll(() => fake.server.projects.get([...fake.server.projects.keys()][0])!.files.get("a (my copy).md")?.content).toBe(`${NOTE}My line\n`)
  })
}

test.describe("with touch", () => {
  test.use({ hasTouch: true })

  const places: Array<{ name: string; open?: true; edit: (page: Page) => Promise<void> }> = [
    {
      name: "a code block",
      open: true,
      edit: async (page) => {
        await frame(page).getByRole("button", { name: "Edit code" }).click()
        await frame(page).locator("textarea").click()
        await toEnd(page)
        await page.keyboard.insertText(" + 41")
      },
    },
    {
      name: "a table cell",
      edit: async (page) => {
        const cell = frame(page).locator("[data-authoring-cell]").filter({ hasText: "tall" })
        await cell.click()
        await page.keyboard.press("End")
        await page.keyboard.insertText(" + 41")
      },
    },
    {
      name: "prose",
      edit: async (page) => {
        await frame(page).getByText("Shared line").click()
        await page.keyboard.press("End")
        await page.keyboard.insertText(" + 41")
      },
    },
  ]
  for (const { name, open, edit } of places) {
    for (const choice of ["Keep mine", "Keep both"]) {
      test(`${choice} ${choice === "Keep mine" ? "goes on with" : "finishes"} what is typed in ${name}${choice === "Keep mine" ? "" : " first"}`, { tag: "@mobile-parity" }, async ({ page }) => {
        const { fake } = await noteInConflict(page)
        await showView(page, "Rendered")
        await expect(frame(page).getByText("Shared line")).toBeVisible({ timeout: 30_000 })
        await reconnect(page, fake)
        await edit(page)
        // A tap takes the choice without the open text losing the keyboard first.
        await conflict(page).getByRole("button", { name: choice }).dispatchEvent("click")
        await expect(conflict(page)).toHaveCount(0)
        if (choice === "Keep mine") {
          // The choice changes nothing here, so the next keys go where the ones before went.
          await page.keyboard.insertText(" + 1")
          // An open code block sends its text when it is left.
          if (open) await frame(page).getByText("Shared line").click()
          // Prose escapes a plus sign.
          await expect.poll(() => textOf(page, "a.md")).toMatch(/\+ 41 \\?\+ 1/)
          await expect(frame(page).locator("#source-draft-recovery")).toHaveCount(0)
          await expect(page.getByText("The text you were typing in was closed.")).toHaveCount(0)
          return
        }
        await expect.poll(() => textOf(page, "a (my copy).md")).toContain("+ 41")
        await expect(frame(page).locator("#source-draft-recovery")).toHaveCount(0)
        await expect.poll(() => textOf(page, "a.md")).toBe(`${NOTE}Their line\n`)
        await expect(frame(page).getByText("Their line")).toBeVisible()
        const stopped = page.getByText("The text you were typing in was closed. Open it again to type on.")
        if (name === "prose") return expect(stopped).toHaveCount(0)
        await expect(stopped).toBeVisible()
        // Keys that come after it land nowhere, not in another paragraph.
        await page.keyboard.type("stray")
        await expect.poll(() => textOf(page, "a.md")).toBe(`${NOTE}Their line\n`)
        await expect(frame(page).getByText("stray")).toHaveCount(0)
      })
    }
  }
})

/** sketch.excalidraw with one more box saved here, and changed on the server too (null: deleted there). */
async function drawingInConflict(page: Page, theirs: string | null) {
  const { fake, id } = await openProject(page, { "sketch.excalidraw": SCENE, "b.md": "# B\n" }, "sketch.excalidraw")
  await expect(page.locator(".excalidraw canvas").first()).toBeVisible()
  fake.offline = true
  await drawRectangle(page, 0, 0)
  await expect(saveButton(page)).toBeVisible()
  await page.keyboard.press("ControlOrMeta+s")
  await expect(saveButton(page)).toHaveCount(0)
  await onServer(fake, id, { "sketch.excalidraw": theirs })
  return { fake, id }
}

for (const choice of ["Keep mine", "Keep theirs", "Keep both"]) {
  test(`${choice} in a drawing keeps a shape drawn while the choice is stored`, async ({ page }) => {
    const { fake } = await drawingInConflict(page, THEIR_SCENE)
    await reconnect(page, fake)
    const release = await holdStorage(page)
    await conflict(page).getByRole("button", { name: choice }).click()
    await drawRectangle(page, -60, 90)
    await release()
    await expect(conflict(page)).toHaveCount(0)
    await expect.poll(async () => shapes(await textOf(page, "sketch.excalidraw")).length).toBe(3)
    if (choice === "Keep mine") return
    await expect(page.getByRole("alert").filter({ hasText: "was saved somewhere else while you were editing it" })).toBeVisible()
    expect(shapes(await textOf(page, "sketch (my copy).excalidraw"))).toHaveLength(2)
    expect((await stored(page)).find((file) => file.path === "sketch.excalidraw")?.saved).toBe(THEIR_SCENE)
  })
}

test("Keep both in a drawing takes a label still being typed into the copy", async ({ page }) => {
  const { fake } = await drawingInConflict(page, THEIR_SCENE)
  await reconnect(page, fake)
  const area = (await page.locator(".excalidraw canvas").first().boundingBox())!
  await page.mouse.click(area.x + area.width / 2 + 220, area.y + area.height / 2 + 140)
  await page.keyboard.press("8")
  await page.mouse.click(area.x + area.width / 2 + 20, area.y + area.height / 2 + 140)
  await expect(page.locator("textarea.excalidraw-wysiwyg")).toBeVisible()
  await page.keyboard.type("Half a label")
  await conflict(page).getByRole("button", { name: "Keep both" }).dispatchEvent("click")
  await expect(conflict(page)).toHaveCount(0)
  await expect.poll(async () => shapes(await textOf(page, "sketch (my copy).excalidraw")).map((shape) => shape.text)).toContain("Half a label")
  await expect.poll(async () => textOf(page, "sketch.excalidraw")).toBe(THEIR_SCENE)
})

for (const choice of ["Keep theirs", "Keep both"]) {
  test(`${choice} closes a drawing deleted on another device, and it stays deleted`, async ({ page }) => {
    const { fake, id } = await drawingInConflict(page, null)
    await drawRectangle(page, -60, 90)
    await expect(saveButton(page)).toBeVisible()
    await reconnect(page, fake)
    await expect(conflict(page)).toContainText("sketch.excalidraw was deleted on another device and changed here, so its sync stopped.")
    const written = await recordWrites(page, "sketch.excalidraw")
    await conflict(page).getByRole("button", { name: choice }).click()
    await expect(page.getByRole("tab", { name: /sketch\.excalidraw/ })).toHaveCount(0)
    await expect(page.locator(".wb-notice").filter({ hasText: "Your version is in sketch (my copy).excalidraw." })).toBeVisible()
    await expect.poll(() => fake.server.paths(id)).toEqual(["b.md", "sketch (my copy).excalidraw"])
    // The copy has the shape that was not saved yet, still unsaved.
    expect(shapes(await textOf(page, "sketch (my copy).excalidraw"))).toHaveLength(3)
    expect((await stored(page)).map((file) => file.path).sort()).toEqual(["b.md", "sketch (my copy).excalidraw"])
    // Nothing kept the unsaved shape under the old name once the choice had taken it, not even for a moment.
    expect(await written()).not.toContain("unsaved, without a saved copy")
  })
}

test("a note deleted on another device closes, unless something was typed while the choice was stored", async ({ page }) => {
  const { fake, id } = await openProject(page, { "a.md": NOTE, "b.md": "# B\n" }, "a.md")
  await showView(page, "Source")
  fake.offline = true
  await typeAtEnd(page, "My line\n")
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("tab", { name: "a.md, unsaved changes" })).toHaveCount(0)
  await onServer(fake, id, { "a.md": null })
  await reconnect(page, fake)
  await expect(conflict(page)).toContainText("Keep mine puts it back.")
  const release = await holdStorage(page)
  await conflict(page).getByRole("button", { name: "Keep theirs" }).click()
  await typeAtEnd(page, "Last words\n")
  await release()
  await expect(conflict(page)).toHaveCount(0)
  await expect(source(page)).toContainText("Last words")
  await expect.poll(async () => (await stored(page)).find((file) => file.path === "a.md")).toMatchObject({ saved: null, draft: `${NOTE}My line\nLast words\n` })
  // It is a new note now, and saves as one.
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, "a.md")).toBe(`${NOTE}My line\nLast words\n`)
  expect(fake.server.content(id, "a (my copy).md")).toBe(`${NOTE}My line\n`)
})

test("a name taken on the server offers Keep both, which keeps this file under another name", async ({ page }) => {
  const { fake, id } = await openProject(page, { "b.md": "# B\n", "docs/old.md": "# Old\n" }, "b.md")
  // Another device replaces the folder with a file, while this one adds a note to it.
  fake.offline = true
  await page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: "docs", exact: true }).click()
  await newFile(page, "New note", "deep.mdx")
  await expect(page.getByRole("tab", { name: /docs\/deep\.mdx/ })).toBeVisible()
  await showView(page, "Source")
  await typeAtEnd(page, "Deep words\n")
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("tab", { name: "docs/deep.mdx, unsaved changes" })).toHaveCount(0)
  await onServer(fake, id, { "docs/old.md": null })
  await onServer(fake, id, { docs: "a file named docs" })
  await reconnect(page, fake)
  await expect(conflict(page)).toContainText("The project already has another file or folder with the name of docs/deep.mdx, or of a folder it is in")
  await expect(conflict(page).getByRole("button")).toHaveText(["Keep both"])
  await conflict(page).getByRole("button", { name: "Keep both" }).click()
  await expect.poll(() => fake.server.content(id, "deep (my copy).mdx")).toContain("Deep words")
  await expect(conflict(page)).toHaveCount(0)
})

async function rename(page: Page, path: string, to: string) {
  await page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: `Actions for ${path}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Rename" }).click()
  const name = page.getByRole("dialog").getByLabel("New file name")
  await name.fill(to)
  await name.press("Enter")
}

/** Move files on the server, as another device would. */
async function moveOnServer(fake: FakeSupabase, id: string, moves: Record<string, string>) {
  const known = fake.server.projects.get(id)!.files
  await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), Object.entries(moves).map(([path, to]) => ({ op: "move" as const, path, to, base_version: known.get(path)!.version })))
}

test("a note renamed on another device is said to be renamed, and to what", async ({ page }) => {
  const { fake, id } = await openProject(page, { "a.md": NOTE }, "a.md")
  await showView(page, "Source")
  fake.offline = true
  await typeAtEnd(page, "My line\n")
  await expect.poll(() => textOf(page, "a.md")).toBe(`${NOTE}My line\n`)
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("tab", { name: "a.md, unsaved changes" })).toHaveCount(0)
  await moveOnServer(fake, id, { "a.md": "plans.md" })
  await reconnect(page, fake)
  await expect(conflict(page)).toContainText("a.md was renamed or moved to plans.md on another device and changed here")
  await expect(conflict(page)).not.toContainText("deleted")
  await conflict(page).getByRole("button", { name: "Compare" }).click()
  await expect(page.getByRole("dialog")).toContainText("On another device, a.md was renamed or moved to plans.md. Your version is still on this device.")
  await page.getByRole("dialog").getByRole("button", { name: "Keep mine" }).click()
  await expect(conflict(page)).toHaveCount(0)
  await expect.poll(() => fake.server.content(id, "a.md")).toBe(`${NOTE}My line\n`)
  expect(fake.server.content(id, "plans.md")).toBe(NOTE)
})

test("Keep theirs on a note renamed on another device opens it under its new name", async ({ page }) => {
  const { fake, id } = await openProject(page, { "a.md": NOTE, "b.md": "# B\n" }, "a.md")
  await showView(page, "Source")
  fake.offline = true
  await typeAtEnd(page, "My line\n")
  await expect.poll(() => textOf(page, "a.md")).toBe(`${NOTE}My line\n`)
  await page.keyboard.press("ControlOrMeta+s")
  await expect(page.getByRole("tab", { name: "a.md, unsaved changes" })).toHaveCount(0)
  await moveOnServer(fake, id, { "a.md": "plans.md" })
  await reconnect(page, fake)
  await expect(conflict(page)).toContainText("a.md was renamed or moved to plans.md")
  await conflict(page).getByRole("button", { name: "Keep theirs" }).click()
  await expect.poll(() => tabs(page)).toEqual(["plans.md"])
  await expect(page.locator(".wb-notice").filter({ hasText: "Your version is in a (my copy).md." })).toBeVisible()
  await expect.poll(() => fake.server.paths(id)).toEqual(["a (my copy).md", "b.md", "plans.md"])
})

for (const { name, content } of [{ name: "note", content: NOTE }, { name: "drawing", content: SCENE }]) {
  test(`Keep both on a ${name} that was only renamed opens it under its name on the server, and says so`, async ({ page }) => {
    const [from, to] = name === "note" ? ["a.md", "taken.md"] : ["a.excalidraw", "taken.excalidraw"]
    const { fake, id } = await openProject(page, { [from]: content }, from)
    await expect(page.getByRole("tab", { name: from })).toBeVisible()
    fake.offline = true
    await rename(page, from, to)
    await expect(page.getByRole("tab", { name: to })).toBeVisible()
    await onServer(fake, id, { [to]: name === "note" ? "# Theirs\n" : THEIR_SCENE })
    await reconnect(page, fake)
    await conflict(page).getByRole("button", { name: "Keep both" }).click()
    await expect(page.getByRole("tab", { name: from })).toBeVisible()
    await expect(page.getByText(`Your file is ${from} now, its name on the server.`)).toBeVisible()
    await expect(page.getByText(`Renamed ${from} to ${to}.`)).toHaveCount(0)
    await expect.poll(() => fake.server.paths(id)).toEqual([from, to])
    expect(await textOf(page, from)).toBe(content)
  })
}

test("Keep mine in a full project says where the other version is", async ({ page }) => {
  const { fake, id } = await noteInConflict(page)
  fake.server.maxFiles = 1
  await reconnect(page, fake)
  await conflict(page).getByRole("button", { name: "Keep mine" }).click()
  await expect(page.getByText("This project has no room for a (other copy).md. That version is in the version history of the file you kept.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Open the copy" })).toHaveCount(0)
  await expect.poll(() => fake.server.content(id, "a.md")).toBe(`${NOTE}My line\n`)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  expect(fake.server.paths(id)).toEqual(["a.md"])
})

test.describe("in a diagram", () => {
  // The first compile loads D2's engine, 22 MB of WebAssembly.
  test.describe.configure({ timeout: 150_000 })
  const status = (page: Page): Locator => page.locator(".wb-native-view [aria-live]").first()

  /** flow.d2 with a node added here and another on the server, all three files changed. */
  async function diagramInConflict(page: Page) {
    const { fake, id } = await openProject(page, { "flow.d2": "a -> b\n" }, "flow.d2")
    await expect(status(page)).toContainText("Saved flow.d2 and its generated files.", { timeout: 60_000 })
    await expect.poll(() => fake.server.content(id, "flow.excalidraw")).toBeDefined()
    fake.offline = true
    await page.getByRole("button", { name: "Split", exact: true }).click()
    await typeAtEnd(page, "b -> mine\n")
    await expect(status(page)).toContainText("8 elements", { timeout: 30_000 })
    await page.keyboard.press("ControlOrMeta+s")
    await expect(saveButton(page)).toHaveCount(0)
    const saved = (path: string) => fake.server.content(id, path)!
    await onServer(fake, id, { "flow.d2": "a -> b\nb -> theirs\n", "flow.excalidraw": `${saved("flow.excalidraw")} `, "flow.d2.json": `${saved("flow.d2.json")} ` })
    await reconnect(page, fake)
    return { fake, id }
  }

  for (const choice of ["Keep mine", "Keep both"]) {
    test(`${choice} keeps code typed while the choice is stored`, async ({ page }) => {
      const { fake, id } = await diagramInConflict(page)
      const release = await holdStorage(page)
      await conflict(page).getByRole("button", { name: choice }).click()
      await typeAtEnd(page, "mine -> last\n")
      await release()
      await expect(conflict(page)).toHaveCount(0)
      await expect.poll(() => textOf(page, "flow.d2")).toBe("a -> b\nb -> mine\nmine -> last\n")
      await expect(source(page)).toContainText("last")
      if (choice === "Keep mine") return
      await expect(page.getByRole("alert").filter({ hasText: "changed after you started editing this diagram" })).toBeVisible()
      await expect.poll(() => fake.server.content(id, "flow (my copy).d2")).toBe("a -> b\nb -> mine\n")
      expect((await stored(page)).find((file) => file.path === "flow.d2")?.saved).toBe("a -> b\nb -> theirs\n")
    })
  }

  test("Keep both keeps a shape drawn on the canvas while the choice is stored", async ({ page }) => {
    await diagramInConflict(page)
    await page.getByRole("button", { name: "Canvas", exact: true }).click()
    const before = shapes(await textOf(page, "flow.excalidraw")).length
    const release = await holdStorage(page)
    await conflict(page).getByRole("button", { name: "Keep both" }).click()
    await drawRectangle(page, 200, 120)
    await release()
    await expect(conflict(page)).toHaveCount(0)
    await expect.poll(async () => shapes(await textOf(page, "flow.excalidraw")).length).toBe(before + 1)
    expect(shapes(await textOf(page, "flow (my copy).excalidraw"))).toHaveLength(before)
  })

  test("Keep mine copies a drawing another device made with the name of the diagram's canvas", async ({ page }) => {
    const { fake, id } = await openProject(page, { "b.md": "# B\n" }, "b.md")
    fake.offline = true
    await newFile(page, "New diagram", "flow.d2")
    await expect(page.locator(".excalidraw canvas").first()).toBeVisible({ timeout: 60_000 })
    await page.keyboard.press("ControlOrMeta+s")
    await expect.poll(async () => (await stored(page)).some((file) => file.path === "flow.excalidraw" && file.saved !== null)).toBe(true)
    await onServer(fake, id, { "flow.excalidraw": THEIR_SCENE })
    await reconnect(page, fake)
    await expect(conflict(page)).toContainText("Another device made a file with the name of this diagram's canvas or layout, so its sync stopped.")
    await conflict(page).getByRole("button", { name: "Keep mine" }).click()
    await expect.poll(() => fake.server.content(id, "flow (other copy).excalidraw")).toBe(THEIR_SCENE)
    await expect.poll(() => fake.server.content(id, "flow.d2")).toBeDefined()
    await expect.poll(() => fake.server.content(id, "flow.excalidraw")).not.toBe(THEIR_SCENE)
  })

  for (const choice of ["Keep mine", "Keep theirs", "Keep both"]) {
    test(`${choice} settles a diagram deleted on another device after its canvas changed here`, async ({ page }) => {
      const { fake, id } = await openProject(page, { "flow.d2": "a -> b\n", "b.md": "# B\n" }, "flow.d2")
      await expect(status(page)).toContainText("Saved flow.d2 and its generated files.", { timeout: 60_000 })
      await expect.poll(() => fake.server.content(id, "flow.excalidraw")).toBeDefined()
      const before = shapes(fake.server.content(id, "flow.excalidraw")!).length
      fake.offline = true
      await page.getByRole("button", { name: "Canvas", exact: true }).click()
      await drawRectangle(page, 200, 120)
      await expect(saveButton(page)).toBeVisible()
      await page.keyboard.press("ControlOrMeta+s")
      await expect(saveButton(page)).toHaveCount(0)
      await onServer(fake, id, { "flow.d2": null, "flow.excalidraw": null, "flow.d2.json": null })
      await reconnect(page, fake)
      await expect(conflict(page)).toContainText("was deleted on another device and changed here")
      await conflict(page).getByRole("button", { name: choice }).click()
      await expect(conflict(page)).toHaveCount(0)
      const name = choice === "Keep mine" ? "flow" : "flow (my copy)"
      await expect.poll(() => fake.server.paths(id)).toEqual(["b.md", `${name}.d2`, `${name}.d2.json`, `${name}.excalidraw`])
      expect(shapes(fake.server.content(id, `${name}.excalidraw`)!)).toHaveLength(before + 1)
      await expect(page.getByRole("tab", { name: /^flow\.d2/ })).toHaveCount(choice === "Keep mine" ? 1 : 0)
    })
  }

  for (const choice of ["Keep mine", "Keep both"]) {
    test(`a canvas left here by a diagram renamed on another device is settled on the diagram's tab: ${choice}`, async ({ page }) => {
      const { fake, id } = await openProject(page, { "flow.d2": "a -> b\n", "b.md": "# B\n" }, "flow.d2")
      await expect(status(page)).toContainText("Saved flow.d2 and its generated files.", { timeout: 60_000 })
      await expect.poll(() => fake.server.content(id, "flow.excalidraw")).toBeDefined()
      const before = shapes(await textOf(page, "flow.excalidraw")).length
      fake.offline = true
      await page.getByRole("button", { name: "Canvas", exact: true }).click()
      await drawRectangle(page, 200, 120)
      await expect(saveButton(page)).toBeVisible()
      await page.keyboard.press("ControlOrMeta+s")
      await expect(saveButton(page)).toHaveCount(0)
      await moveOnServer(fake, id, { "flow.d2": "plan.d2", "flow.excalidraw": "plan.excalidraw", "flow.d2.json": "plan.d2.json" })
      // Longer than an open file waits before it follows a rename, so the tab would go too.
      await page.waitForTimeout(1_200)
      await reconnect(page, fake)
      await expect(conflict(page)).toContainText("renamed or moved to plan.excalidraw on another device")
      await page.waitForTimeout(1_200)
      expect(await tabs(page)).toEqual(["flow.d2"])
      await conflict(page).getByRole("button", { name: choice }).click()
      await expect(conflict(page)).toHaveCount(0)
      // What was kept or taken opens in place of the tab: the canvas, a drawing of its own now, or the diagram under its new name.
      const mine = choice === "Keep mine" ? "flow.excalidraw" : "flow (my copy).excalidraw"
      await expect.poll(() => tabs(page)).toEqual([choice === "Keep mine" ? mine : "plan.d2"])
      await expect.poll(() => fake.server.paths(id)).toEqual(["b.md", mine, "plan.d2", "plan.d2.json", "plan.excalidraw"].sort())
      expect(shapes(fake.server.content(id, mine)!)).toHaveLength(before + 1)
      expect(shapes(fake.server.content(id, "plan.excalidraw")!)).toHaveLength(before)
      await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
    })
  }

  test("a taken name of the canvas alone is named, not the diagram's", async ({ page }) => {
    const { fake, id } = await openProject(page, { "x.d2": "a -> b\n" }, "x.d2")
    await expect(status(page)).toContainText("Saved x.d2 and its generated files.", { timeout: 60_000 })
    await expect.poll(() => fake.server.content(id, "x.d2.json")).toBeDefined()
    fake.offline = true
    await rename(page, "x.d2", "y.d2")
    await expect(page.getByRole("tab", { name: "y.d2" })).toBeVisible()
    await onServer(fake, id, { "y.excalidraw": THEIR_SCENE })
    await reconnect(page, fake)
    await expect(conflict(page)).toContainText("Part of this diagram is kept in y.excalidraw, and the project already has another file or folder with that name")
    await conflict(page).getByRole("button", { name: "Keep both" }).click()
    await expect(conflict(page)).toHaveCount(0)
    await expect.poll(() => fake.server.content(id, "y.excalidraw")).toBe(THEIR_SCENE)
  })
})
