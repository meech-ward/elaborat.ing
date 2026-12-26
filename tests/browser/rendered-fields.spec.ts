import { expect, test, type Dialog, type Locator, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { holdStorage } from "./held-storage.ts"
import { frameOf, pasteText, press } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// The texts, titles and code inside a note's components: whose undo is next,
// where the keyboard is after the component is shown again, and what Save
// does with a word, a block or another Save that is not finished yet.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 90_000 })

const CODE = "```js\nconst a = 1\n```"
const CALLOUT = '<Callout tone="info" title="Heading">Body</Callout>'
const NOTE = `Top\n\n${CODE}\n\nMiddle\n\n${CALLOUT}\n\nSecond\n\n<Counter initial={7} />\n\nEnd\n`

const note = (page: Page) => frameOf(page)
const line = (page: Page, text: string | RegExp) => note(page).locator(".ProseMirror > p").filter({ hasText: text })
const codeEditor = (page: Page) => note(page).locator("textarea.document-code-editor")
const shownCode = (page: Page) => note(page).locator(".document-code pre")
const title = (page: Page) => note(page).getByRole("textbox", { name: "title", exact: true })
const body = (page: Page) => note(page).getByRole("textbox", { name: "Edit component text" })
const number = (page: Page) => note(page).getByRole("textbox", { name: "initial" })
const tone = (page: Page) => note(page).getByRole("combobox", { name: "tone" })
const unsaved = (page: Page) => page.getByText("Unsaved changes", { exact: true })
const undo = (page: Page) => press(page, "ControlOrMeta+z")
const redo = (page: Page) => press(page, "ControlOrMeta+Shift+z")
const save = (page: Page) => press(page, "ControlOrMeta+s")

/** Open a note signed in: what the server has of it, and someone else's save. */
async function open(page: Page, text = NOTE) {
  const fake = await fakeSupabase(page), id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.mdx", content: text }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
  await showView(page, "Rendered")
  await expect(note(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
  return {
    stored: () => fake.server.content(id, "a.mdx"),
    async elsewhere(change: (text: string) => string) {
      const project = fake.server.projects.get(id)!, file = [...project.files.values()].find(({ path }) => path === "a.mdx")!
      await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.mdx", content: change(file.content), base_version: file.version }])
      fake.signal(id, fake.server.projects.get(id)!.revision)
    },
  }
}

/** Put the keyboard at the end of a field of a component, or of the code. */
async function edit(page: Page, field: "title" | "body" | "number" | "code") {
  if (field === "code") {
    await note(page).getByRole("button", { name: "Edit code" }).click()
    await expect(codeEditor(page)).toBeFocused()
    await codeEditor(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length))
    return
  }
  if (field === "title") await note(page).locator(".callout-block").hover()
  const target = { title, body, number }[field](page)
  await target.click()
  await expect(target).toBeFocused()
  await press(page, "End")
}

/** Type at the end of a paragraph, and wait for the note to have it. */
async function write(page: Page, text: string, more: string) {
  await line(page, text).click()
  await press(page, "End")
  // All of it at once: on a slow computer typing key by key can become two undo steps.
  await page.keyboard.insertText(more)
  await expect(line(page, `${text}${more}`)).toBeVisible()
}

/** Hold the note's newer versions on their way to the frame, until `release`. */
async function holdNote(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return
    const gate = { closed: false, held: [] as Array<() => void> }
    Object.assign(window, { gate })
    const send = MessagePort.prototype.postMessage as (this: MessagePort, ...args: unknown[]) => void
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      if (gate.closed && (args[0] as { kind?: unknown } | null)?.kind === "render") gate.held.push(() => send.apply(this, args))
      else send.apply(this, args)
    }
  })
  type Gated = Window & { gate: { closed: boolean; held: Array<() => void> } }
  return {
    close: () => page.evaluate(() => { (window as unknown as Gated).gate.closed = true }),
    waiting: () => expect.poll(() => page.evaluate(() => (window as unknown as Gated).gate.held.length)).toBeGreaterThan(0),
    release: () => page.evaluate(() => {
      const { gate } = window as unknown as Gated
      gate.closed = false
      for (const go of gate.held.splice(0)) go()
    }),
  }
}

test("Save pressed again while the first save is being stored stores what was typed between them", async ({ page }) => {
  const { stored } = await open(page)
  await write(page, "End", " one")
  const release = await holdStorage(page)
  await save(page)
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled()
  await page.keyboard.type(" two")
  await expect(line(page, "End one two")).toBeVisible()
  await save(page)
  await release()
  await expect.poll(stored).toBe(NOTE.replace("End", "End one two"))
  await expect(unsaved(page)).toHaveCount(0)
})

for (const [field, was] of [["title", "Heading"], ["body", "Body"]] as const) {
  test(`Save in the middle of a word composed in a component's ${field} stores the word once, when it is done`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "The composition is made through Chromium's debugging protocol")
    const { stored } = await open(page)
    await edit(page, field)
    await page.keyboard.type(" ab")
    const input = await page.context().newCDPSession(page)
    await input.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 })
    await save(page)
    await page.waitForTimeout(500)
    await input.send("Input.imeSetComposition", { text: "日本", selectionStart: 2, selectionEnd: 2 })
    await input.send("Input.insertText", { text: "日本" })
    const target = { title, body }[field](page)
    await expect(target).toBeFocused()
    await save(page)
    await expect.poll(stored).toBe(NOTE.replace(was, `${was} ab日本`))
    await page.keyboard.type("5")
    await save(page)
    await expect.poll(stored).toBe(NOTE.replace(was, `${was} ab日本5`))
  })
}

for (const [field, was, typed] of [["title", "Heading", "55"], ["body", "Body", "55"], ["number", "7", "5"], ["code", "a = 1", "55"]] as const) {
  test(`undo after a save, in a component's ${field}, takes back what was typed there and leaves the keyboard in it`, async ({ page }) => {
    const { stored } = await open(page)
    await edit(page, field)
    await page.keyboard.type(typed)
    await save(page)
    await expect.poll(stored).toBe(NOTE.replace(was, `${was}${typed}`))
    await undo(page)
    const target = { title, body, number, code: codeEditor }[field](page)
    const text = () => target.evaluate((element) => element instanceof HTMLElement && "value" in element ? String(element.value) : element.textContent)
    // The browser takes code back key by key, or the whole of it at once.
    for (let i = 0; i < 3 && /5$/.test((await text()) ?? ""); i++) await undo(page)
    await expect(target).toBeFocused()
    await page.keyboard.type("4")
    await save(page)
    await expect.poll(stored).toBe(NOTE.replace(was, `${was}4`))
  })
}

for (const field of ["title", "body", "number", "code"] as const) {
  test(`undo past what was typed in a component's ${field} takes back the edit before it, and redo brings that back`, async ({ page }) => {
    await open(page)
    await write(page, "End", " more")
    await write(page, "Middle", " part")
    await edit(page, field)
    const target = { title, body, number, code: codeEditor }[field](page)
    const text = () => target.evaluate((element) => element instanceof HTMLElement && "value" in element ? String(element.value) : element.textContent)
    const was = await text()
    await page.keyboard.type("5")
    await expect.poll(text).toBe(`${was}5`)
    await undo(page)
    await expect.poll(text).toBe(was)
    await expect(line(page, "Middle part")).toBeVisible()
    await undo(page)
    await expect(line(page, /^Middle$/)).toBeVisible()
    await expect(line(page, "End more")).toBeVisible()
    // The keyboard is where the note changed.
    await undo(page)
    await expect(line(page, /^End$/)).toBeVisible()
    await redo(page)
    await expect(line(page, "End more")).toBeVisible()
    await redo(page)
    await expect(line(page, "Middle part")).toBeVisible()
    await expect(line(page, "Second")).toHaveText("Second")
    await expect(note(page).getByText("55")).toHaveCount(0)
  })
}

for (const [field, was] of [["title", "Heading"], ["body", "Body"], ["number", "7"]] as const) {
  test(`undo and redo go back and forth in a component's ${field} once the note has what was typed`, async ({ page }) => {
    const { stored } = await open(page)
    await edit(page, field)
    await page.keyboard.type("5")
    await line(page, "Top").click()
    await edit(page, field)
    const target = { title, body, number }[field](page)
    const shows = (text: string) => field === "body" ? expect(target).toHaveText(text) : expect(target).toHaveValue(text)
    await shows(`${was}5`)
    for (let i = 0; i < 2; i++) {
      await undo(page)
      await shows(was)
      await expect(target).toBeFocused()
      await redo(page)
      await shows(`${was}5`)
      await expect(target).toBeFocused()
    }
    await page.keyboard.type("4")
    await save(page)
    await expect.poll(stored).toBe(NOTE.replace(was, `${was}54`))
  })
}

test("undo and redo with the keyboard on shown code or a button are the note's", async ({ page }) => {
  await open(page)
  await write(page, "End", " more")
  await shownCode(page).click()
  await expect(shownCode(page)).toBeFocused()
  await undo(page)
  await expect(line(page, /^End$/)).toBeVisible()
  await redo(page)
  await expect(line(page, "End more")).toBeVisible()
  await note(page).getByRole("button", { name: "Copy code" }).focus()
  await undo(page)
  await expect(line(page, /^End$/)).toBeVisible()
})

test("undo takes back Tab in code, and a line or a paste in a component's text", async ({ page }) => {
  await open(page)
  await edit(page, "code")
  await page.keyboard.press("Tab")
  await expect(codeEditor(page)).toHaveValue("  const a = 1")
  await undo(page)
  await expect(codeEditor(page)).toHaveValue("const a = 1")
  await page.keyboard.type("0")
  await expect(codeEditor(page)).toHaveValue("const a = 10")

  await edit(page, "body")
  await press(page, "Enter")
  await page.keyboard.type("two")
  await expect(body(page)).toHaveText(/^Body\ntwo\n?$/, { useInnerText: false })
  await undo(page)
  await expect(body(page)).toHaveText(/^Body\n*$/, { useInnerText: false })
  await expect(line(page, "Second")).toHaveText("Second")
  await pasteText(body(page), " pasted")
  await expect(body(page)).toContainText("pasted")
  await undo(page)
  await expect(body(page)).not.toContainText("pasted")
  await expect(line(page, "Second")).toHaveText("Second")
})

test("code and a title stay open while another window has the keyboard, and typing goes on in them", async ({ page }) => {
  const text = `Top\n\n${CODE}\n\n<Note title="Heading">\n  Body\n</Note>\n\nEnd\n`
  const { stored } = await open(page, text)
  /** What a browser tells the page when its window loses the keyboard. The field stays the one in use. */
  const switchWindow = (field: Locator) =>
    field.evaluate((element) => {
      element.dispatchEvent(new FocusEvent("blur"))
      element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    })
  await edit(page, "code")
  await press(page, "ArrowLeft")
  await page.keyboard.type("4")
  await switchWindow(codeEditor(page))
  await expect(unsaved(page).first()).toBeVisible()
  await page.keyboard.type("2")
  await expect(codeEditor(page)).toHaveValue("const a = 421")
  await note(page).getByRole("button", { name: "Edit Note title" }).click()
  const field = note(page).locator("input.source-literal-input")
  await expect(field).toBeFocused()
  await press(page, "End")
  await page.keyboard.type(" and")
  await switchWindow(field)
  // The note has it, and the component is made anew.
  await page.waitForTimeout(300)
  await expect(field).toBeFocused()
  await page.keyboard.type(" more")
  await save(page)
  await expect.poll(stored).toBe(text.replace("a = 1", "a = 421").replace("Heading", "Heading and more"))
})

test("Escape in a component's text keeps what was typed, and one undo takes it back", async ({ page }) => {
  const { stored } = await open(page)
  await edit(page, "body")
  await page.keyboard.insertText(" and more")
  await page.keyboard.press("Escape")
  await expect(body(page)).not.toBeFocused()
  await expect(body(page)).toHaveText("Body and more")
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Body", "Body and more"))
  await undo(page)
  await expect(body(page)).toHaveText("Body")
})

test("Save right after Enter makes a code block stores the block with what was typed meanwhile", async ({ page }) => {
  const held = await holdNote(page)
  const { stored } = await open(page, "Top\n\nEnd\n")
  await line(page, "Top").click()
  await press(page, "End")
  await press(page, "Enter")
  await page.keyboard.type("```js")
  await expect(line(page, "```js")).toBeVisible()
  await expect(unsaved(page).first()).toBeAttached()
  await held.close()
  await press(page, "Enter")
  await held.waiting()
  await page.keyboard.type("let a")
  await save(page)
  await page.waitForTimeout(300)
  await held.release()
  await expect.poll(stored).toBe("Top\n\n```js\nlet a\n```\n\nEnd\n")
  await expect(codeEditor(page)).toBeFocused()
  await expect(codeEditor(page)).toHaveValue("let a")
})

test("Save stores a line that starts with a space in a component's text", async ({ page }) => {
  const { stored } = await open(page)
  await edit(page, "body")
  await press(page, "Enter")
  await page.keyboard.type(" more")
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Body", "Body\n more"))
  await expect(unsaved(page)).toHaveCount(0)
})

test("the keyboard stays on the next control when a component is made anew", async ({ page }) => {
  const { stored } = await open(page)
  await edit(page, "title")
  await page.keyboard.type("5")
  await page.keyboard.press("Tab")
  await expect(title(page)).toHaveValue("Heading5")
  await expect(unsaved(page).first()).toBeAttached()
  await expect(tone(page)).toBeFocused()
  await tone(page).selectOption("error")
  await expect(note(page).locator(".callout-block")).toContainText("Heading5")
  await expect(tone(page)).toHaveValue("error")
  await expect(tone(page)).toBeFocused()
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace('"info" title="Heading"', '"error" title="Heading5"'))
  await expect(tone(page)).toBeFocused()
})

test("someone else's change to a title or code leaves the keyboard in it, at the same place", async ({ page }) => {
  const { stored, elsewhere } = await open(page)
  await edit(page, "title")
  await title(page).evaluate((element: HTMLInputElement) => element.setSelectionRange(4, 4))
  await elsewhere((text) => text.replace("Heading", "Headings"))
  await expect(title(page)).toHaveValue("Headings")
  await expect(title(page)).toBeFocused()
  await page.keyboard.type("5")
  await expect(title(page)).toHaveValue("Head5ings")
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Heading", "Head5ings"))

  await edit(page, "code")
  await elsewhere((text) => text.replace("const a = 1", "// first\nconst a = 1"))
  await expect(note(page).locator(".document-code")).toContainText("// first")
  await page.keyboard.type("5")
  await expect(codeEditor(page)).toHaveValue("// first\nconst a = 15")
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Heading", "Head5ings").replace("const a = 1", "// first\nconst a = 15"))
})

test("loading the saved version asks first about text still being typed in a component", async ({ page, appErrors }) => {
  appErrors.expect(/saved elsewhere|changed elsewhere|saved version|newer version/i)
  const { elsewhere } = await open(page)
  await edit(page, "body")
  await page.keyboard.type(" mine")
  await elsewhere((text) => text.replace("End", "Theirs"))
  const load = page.getByRole("button", { name: "Load the saved version" }), asked: string[] = []
  const answer = (dialog: Dialog) => { asked.push(dialog.message()); return asked.length === 1 ? dialog.dismiss() : dialog.accept() }
  page.on("dialog", answer)
  await load.click()
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0]).toContain("discard your unsaved changes")
  await expect(body(page)).toHaveText("Body mine")
  await expect(note(page).locator("#source-draft-recovery")).toHaveCount(0)
  await load.click()
  await expect(line(page, "Theirs")).toBeVisible()
  expect(asked).toHaveLength(2)
  await expect(body(page)).toHaveText("Body")
  await expect(note(page).locator("#source-draft-recovery")).toHaveCount(0)
})
