import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

const path = "notes/long.md"
const text = `# Reading source\n\n${Array.from({ length: 90 }, (_, index) => `Paragraph ${index + 1}: a line that stays in place while another person saves.`).join("\n\n")}\n`
const editor = (page: Page) => page.locator(".monaco-editor:visible, .touch-source:visible .cm-editor").first()

async function scrollSource(page: Page, distance: number) {
  const touch = page.locator(".touch-source:visible .cm-scroller")
  if (await touch.count()) {
    await touch.evaluate((element, amount) => { element.scrollTop += amount }, distance)
    await expect.poll(() => touch.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    return
  }
  if (page.context().browser()?.browserType().name() !== "webkit") {
    await page.mouse.wheel(0, distance)
    return
  }
  // Playwright cannot send wheel input to mobile WebKit. Drag Monaco's
  // scrollbar without moving the text caret or synthesizing editor changes.
  const slider = editor(page).locator(".scrollbar.vertical .slider").first()
  const box = await slider.boundingBox()
  if (!box) throw new Error("Source scrollbar is unavailable")
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 8, { steps: 2 })
  await page.mouse.up()
}

async function selectedSourceText(page: Page) {
  return editor(page).evaluate(element => {
    if (element.classList.contains("cm-editor")) return window.getSelection()?.toString() ?? null
    const native = element.querySelector(".native-edit-context") as (HTMLElement & {
      editContext?: { text: string; selectionStart: number; selectionEnd: number }
    }) | null
    const context = native?.editContext
    if (context) return context.text.slice(context.selectionStart, context.selectionEnd)
    const input = element.querySelector<HTMLTextAreaElement>("textarea.inputarea")
    return input?.value.slice(input.selectionStart, input.selectionEnd) ?? null
  })
}

async function sourceLines(page: Page) {
  return editor(page).evaluate(element => {
    const viewport = (element.querySelector(".cm-scroller") ?? element).getBoundingClientRect()
    return [...element.querySelectorAll(".view-line, .cm-line")].map(line => ({
      text: (line.textContent ?? "").replaceAll("\u00a0", " "),
      top: line.getBoundingClientRect().top - viewport.top,
      bottom: line.getBoundingClientRect().bottom - viewport.top,
    })).filter(line => line.top >= 0 && line.bottom <= viewport.height)
  })
}

async function remoteSave(page: Page, fake: FakeSupabase, id: string, content: string) {
  const version = fake.server.projects.get(id)!.files.get(path)!.version
  const saved = await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content, base_version: version }])
  fake.signal(id, saved.project.revision)
  await expect.poll(() => page.evaluate(async ({ id, path, version }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("elaborating", 3)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const request = db.transaction("files").objectStore("files").getAll()
        request.onsuccess = () => resolve(request.result.some(file => file.projectId === id && file.path === path && file.base?.version === version))
        request.onerror = () => reject(request.error)
      })
    } finally { db.close() }
  }, { id, path, version: saved.project.revision })).toBe(true)
  await quiet(fake)
}

for (const staleCaret of [false, true]) test(`source reading keeps its visible line through remote updates${staleCaret ? " with an old caret above the viewport" : " without taking focus"}`, { tag: "@mobile-parity" }, async ({ page }) => {
  test.setTimeout(60_000)
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Source continuity")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: text }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  await showView(page, "Source")
  await expect(editor(page)).toBeVisible()
  if (staleCaret) {
    const edit = page.getByRole("button", { name: "Edit source", exact: true })
    if (await edit.isVisible()) await edit.click()
    await editor(page).locator(".view-line, .cm-line").filter({ hasText: "# Reading source" }).click()
  }
  await editor(page).hover()
  const deep = async () => (await sourceLines(page)).some(line => /^Paragraph (?:[3-9]\d)/.test(line.text))
  // Monaco advances wheel events in bounded steps instead of using their raw distance.
  for (let step = 0; step < 100 && !await deep(); step++) await scrollSource(page, 200)
  await expect.poll(deep).toBe(true)
  await quiet(fake)
  const anchor = (await sourceLines(page)).find(line => /^Paragraph \d+:/.test(line.text))!
  const node = await editor(page).elementHandle()
  const saves = fake.requests.filter(request => request.url().endsWith("/rpc/save_files")).length
  const beforeFocus = await editor(page).evaluate(element => element.contains(document.activeElement))
  const inserted = text.replace("# Reading source\n\n", "# Reading source\n\nA new introduction.\n\nA second new paragraph.\n\n")
  for (const next of [inserted, text, inserted + "\nAnother person also changed the ending.\n", text + "\nAnother person added an ending.\n"]) {
    await remoteSave(page, fake, id, next)
    await expect.poll(async () => Math.abs(((await sourceLines(page)).find(line => line.text === anchor.text)?.top ?? -10000) - anchor.top)).toBeLessThanOrEqual(2)
    expect(await node!.evaluate(element => element.isConnected)).toBe(true)
    expect(await editor(page).evaluate(element => element.contains(document.activeElement))).toBe(beforeFocus)
  }
  expect(fake.requests.filter(request => request.url().endsWith("/rpc/save_files")).length).toBe(saves)
  await expect(page.getByRole("tab", { name: `${path}, unsaved changes` })).toHaveCount(0)
})

test("source selection stays on unchanged words when a remote save edits both ends", { tag: "@mobile-parity" }, async ({ page }) => {
  test.setTimeout(60_000)
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Source selection")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: text }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  await showView(page, "Source")
  await expect(editor(page)).toBeVisible()
  await editor(page).hover()
  const target = editor(page).locator(".view-line, .cm-line").filter({ hasText: /^Paragraph\s35:/ })
  for (let step = 0; step < 150 && !await target.isVisible(); step++) await scrollSource(page, 100)
  const edit = page.getByRole("button", { name: "Edit source", exact: true })
  if (await edit.isVisible()) await edit.click()
  // Keep the word clear of the floating controls that appear on the first tap.
  // Both taps must land on the text before testing selection across a remote save.
  if (await page.locator(".touch-source:visible").count()) {
    await target.evaluate(line => line.scrollIntoView({ block: "center", behavior: "instant" }))
  }
  // Select the same word using the input supported by each browser.
  // Android's native text input handles Home; iPhone does not send it to
  // Monaco, so use its direct word selection as on desktop.
  if (await page.evaluate(() => /Android/.test(navigator.userAgent))) {
    await target.click()
    await page.keyboard.press("Home")
    for (let step = 0; step < "Paragraph".length; step++) await page.keyboard.press("Shift+ArrowRight")
  } else await target.dblclick({ position: { x: 4, y: 8 } })
  await expect.poll(() => selectedSourceText(page)).toBe("Paragraph")
  const changed = text.replace("# Reading source", "# Updated reading source").replace("Paragraph 90:", "Updated final passage:")
  await remoteSave(page, fake, id, changed)
  await expect.poll(() => selectedSourceText(page)).toBe("Paragraph")
  // Replacing the selection proves that its actual range, not just its
  // appearance or the viewport, stayed on the unchanged words.
  await page.keyboard.insertText("Reading")
  await expect(editor(page).locator(".view-line, .cm-line").filter({ hasText: /^Reading\s35:/ })).toBeVisible()
  await page.getByRole("button", { name: "File actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Save", exact: true }).click()
  await expect.poll(() => fake.server.content(id, path)).toBe(changed.replace("Paragraph 35:", "Reading 35:"))
})
