import { expect, test, type Dialog, type Locator, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { holdStorage } from "./held-storage.ts"
import { frameOf, holdNote, pasteText, press } from "./rendered-support.ts"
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

test("Save pressed again while the first save is being stored stores what was typed between them", { tag: "@ordinary-editor" }, async ({ page }) => {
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

for (const [field, was] of [["title", "Heading"], ["body", "Body"], ["number", "7"]] as const) {
  test(`two quick presses of undo in a component's ${field} take back two edits of it, and the keyboard stays there`, async ({ page }) => {
    const { stored } = await open(page)
    const target = { title, body, number }[field](page)
    const text = () => target.evaluate((element) => element instanceof HTMLElement && "value" in element ? String(element.value) : element.textContent)
    for (const more of ["5", "6"]) {
      await edit(page, field)
      await page.keyboard.type(more)
      await line(page, "Top").click()
      // Longer than edits in a row are one step.
      await page.waitForTimeout(900)
    }
    await edit(page, field)
    const key = process.platform === "darwin" ? "Meta+z" : "Control+z"
    await page.keyboard.press(key)
    await page.keyboard.press(key)
    await expect.poll(text).toBe(was)
    await expect(target).toBeFocused()
    // The note is prepared again after an edit of a component with a value: the keyboard stays then too.
    await page.waitForTimeout(700)
    await expect(target).toBeFocused()
    await page.keyboard.type("4")
    await save(page)
    await expect.poll(stored).toBe(NOTE.replace(was, `${was}4`))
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

test("undo takes back Tab in code", async ({ page }) => {
  await open(page)
  await edit(page, "code")
  await page.keyboard.press("Tab")
  await expect(codeEditor(page)).toHaveValue("  const a = 1")
  await undo(page)
  await expect(codeEditor(page)).toHaveValue("const a = 1")
  await page.keyboard.type("0")
  await expect(codeEditor(page)).toHaveValue("const a = 10")
})

// In a note of its own: while the change of another field is still being answered, a word can become two undo steps.
test("undo takes back a line or a paste in a component's text", async ({ page }) => {
  await open(page)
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

test("Save right after Enter makes a code block stores the block with what was typed meanwhile", { tag: "@private-draft" }, async ({ page }) => {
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

test("the keyboard stays on the next control when a component is made anew", { tag: "@private-draft" }, async ({ page }) => {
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

for (const held of [0, 100]) {
  test(`a component's button pressed for ${held} ms right after typing in one of its fields does what it says`, async ({ page }) => {
    // The press sends what was typed, and the component is made anew with it: before the button is up, or after.
    const { stored } = await open(page, NOTE.replace(CALLOUT, `<Note title="Nt">\n\n${CODE}\n\n</Note>`))
    const hold = async (name: string) => {
      const box = (await note(page).getByRole("button", { name, exact: true }).last().boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.waitForTimeout(held)
      await page.mouse.up()
    }
    const count = note(page).locator("output")
    await edit(page, "number")
    await page.keyboard.type("1")
    await hold("Increment")
    await expect(count).toHaveText("72")
    await hold("Increment")
    await expect(count).toHaveText("73")
    await edit(page, "number")
    await page.keyboard.type("5")
    await hold("Decrement")
    await expect(count).toHaveText("714")
    // Code in a Note, after its title.
    await note(page).getByRole("button", { name: "Edit Note title" }).click()
    await press(page, "End")
    await page.keyboard.type(" one")
    await hold("Edit code")
    await expect(codeEditor(page)).toBeFocused()
    await page.keyboard.type("//")
    await save(page)
    await expect.poll(stored).toBe(NOTE.replace(CALLOUT, `<Note title="Nt one">\n\n${CODE.replace("const", "//const")}\n\n</Note>`).replace("{7}", "{715}"))
  })
}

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

test("loading the saved version asks first about text still being typed in a component", { tag: "@ordinary-editor" }, async ({ page, appErrors }) => {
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

const TABS = '<Tabs>\n  <Tab label="One">\n\n    Tab words\n\n  </Tab>\n</Tabs>'
for (const [name, block, was] of [
  ["a note", '<Note title="Nt">\n\nNote body\n\n</Note>', "Note body"],
  ["a tab", TABS, "Tab words"],
  ["a callout", '<Callout tone="info">\nCallout words\n\n</Callout>', "Callout words"],
] as const) {
  test(`what is typed in ${name} whose text was cleared and saved stands where that text was`, async ({ page }) => {
    const source = `Top\n\n${block}\n\nEnd\n`
    const { stored } = await open(page, source)
    await expect(body(page)).toHaveText(was)
    await body(page).click()
    await press(page, "ControlOrMeta+a")
    await page.keyboard.press("Backspace")
    await save(page)
    await expect.poll(stored).toBe(source.replace(was, ""))
    await page.keyboard.type("new words")
    await expect(body(page)).toHaveText("new words")
    await save(page)
    await expect.poll(stored).toBe(source.replace(was, "new words"))

    // Cleared, left, and typed in later.
    await press(page, "ControlOrMeta+a")
    await page.keyboard.press("Backspace")
    await line(page, "Top").click()
    await body(page).click()
    await page.keyboard.type("later")
    await save(page)
    await expect.poll(stored).toBe(source.replace(was, "later"))
    await expect(body(page)).toHaveText("later")
    await expect(note(page).locator("#source-draft-recovery")).toHaveCount(0)
  })
}

test("text typed in a component that had none is on a line of its own where its tags are on theirs", async ({ page }) => {
  const source = 'Top\n\n<Note title="A">\n\n</Note>\n\n<Note title="B">\n</Note>\n\n<Note title="C"></Note>\n\n- item\n\n  <Note title="D">\n\n  </Note>\n\nEnd\n'
  const { stored } = await open(page, source)
  await expect(body(page)).toHaveCount(4)
  for (const [index, text] of ["one", "two", "three", "four"].entries()) {
    await body(page).nth(index).click()
    await page.keyboard.type(text)
  }
  await save(page)
  await expect.poll(stored).toBe('Top\n\n<Note title="A">\none\n</Note>\n\n<Note title="B">\ntwo\n</Note>\n\n<Note title="C">three</Note>\n\n- item\n\n  <Note title="D">\n  four\n  </Note>\n\nEnd\n')
  await expect(body(page)).toHaveText(["one", "two", "three", "four"])
})

const TABLE = "| a | b |\n| - | - |\n| cell | d |"
for (const [field, was] of [["title", "Heading"], ["body", "Body"], ["number", "7"], ["code", "const a = 1"], ["cell", "cell"]] as const) {
  test(`redo brings back what was typed in a component's ${field} after undo went on to the edit before it`, async ({ page }) => {
    const { stored } = await open(page, NOTE.replace("Second", TABLE))
    await write(page, "Middle", " part")
    const target = { title, body, number, code: codeEditor, cell: (page: Page) => note(page).getByRole("textbox", { name: "Edit prose in source" }).filter({ hasText: "cell" }) }[field](page)
    if (field === "cell") {
      await target.click()
      await press(page, "End")
    } else await edit(page, field)
    await page.keyboard.type("55")
    const written = NOTE.replace("Second", TABLE).replace("Middle", "Middle part").replace(new RegExp(`(?<=[ "{>\n])${was}(?=[ "}<\n])`), `${was}55`)
    for (let i = 0; i < 5 && await line(page, "Middle part").count(); i++) {
      await undo(page)
      await page.waitForTimeout(300)
    }
    await expect(line(page, /^Middle$/)).toBeVisible()
    for (let i = 0; i < 4; i++) {
      await redo(page)
      await page.waitForTimeout(300)
    }
    await expect(line(page, "Middle part")).toBeVisible()
    await save(page)
    await expect.poll(stored).toBe(written)
    await expect(note(page).locator("#source-draft-recovery")).toHaveCount(0)
  })
}

test("redo brings code back when undo was pressed while the note was still taking it in", async ({ page }) => {
  const held = await holdNote(page)
  const { stored } = await open(page)
  await write(page, "Middle", " part")
  await edit(page, "code")
  await page.keyboard.insertText("5")
  // Longer than the pause after which the note gets the code.
  await page.waitForTimeout(900)
  await held.close()
  await undo(page)
  await held.waiting()
  await undo(page)
  await held.release()
  await expect(line(page, /^Middle$/)).toBeVisible()
  await redo(page)
  await expect(line(page, "Middle part")).toBeVisible()
  await redo(page)
  await expect(note(page).locator(".document-code")).toContainText("const a = 15")
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Middle", "Middle part").replace("a = 1", "a = 15"))
})

test("a task ticked in the moment the note is prepared after an edit is ticked", { tag: "@ordinary-editor" }, async ({ page }) => {
  const source = NOTE.replace("Second", "- [ ] task\n- [x] done")
  const { stored } = await open(page, source)
  await edit(page, "code")
  await note(page).locator(".ProseMirror").evaluate((root) => {
    new MutationObserver((_changes, observer) => {
      if (root.getAttribute("contenteditable") !== "false") return
      observer.disconnect()
      for (const box of root.querySelectorAll<HTMLInputElement>(".task-list-check")) box.click()
    }).observe(root, { attributes: true })
  })
  await page.keyboard.type("5")
  await expect(note(page).getByRole("checkbox", { name: "task" })).toBeChecked()
  await expect(note(page).getByRole("checkbox", { name: "done" })).not.toBeChecked()
  await page.keyboard.type("6")
  await save(page)
  await expect.poll(stored).toBe(source.replace("[ ] task", "[x] task").replace("[x] done", "[ ] done").replace("a = 1", "a = 156"))
})

test("a second paragraph typed in a component's text is there once, and each is written on in its own place", async ({ page }) => {
  const source = 'Top\n\n<Note title="Nt">\n\nNote body\n\n</Note>\n\nEnd\n'
  const { stored } = await open(page, source)
  await edit(page, "body")
  await press(page, "Enter")
  await press(page, "Enter")
  await page.keyboard.type("para")
  await save(page)
  await expect.poll(stored).toBe(source.replace("body", "body\n\npara"))
  await expect(body(page)).toHaveText(["Note body", "para"])
  await expect(body(page).nth(1)).toBeFocused()
  await page.keyboard.type("graph")
  await save(page)
  await expect.poll(stored).toBe(source.replace("body", "body\n\nparagraph"))
  await body(page).nth(0).click()
  await press(page, "End")
  await page.keyboard.type(" too")
  await line(page, "End").click()
  await press(page, "End")
  await page.keyboard.type(" more")
  await save(page)
  await expect.poll(stored).toBe(source.replace("body", "body too\n\nparagraph").replace("End", "End more"))
  await expect(body(page)).toHaveText(["Note body too", "paragraph"])
  await expect(note(page).locator("#source-draft-recovery")).toHaveCount(0)
})

test("undo in a component's text says nothing of an interrupted edit when a line of it ended in a space", async ({ page }) => {
  const { stored } = await open(page)
  await edit(page, "body")
  await page.keyboard.type(" line ")
  await press(page, "Shift+Enter")
  await page.keyboard.type("second")
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Body", "Body line \nsecond"))
  await page.keyboard.type(" more")
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Body", "Body line \nsecond more"))
  for (let i = 0; i < 4; i++) {
    await undo(page)
    await page.waitForTimeout(300)
    await expect(note(page).locator("#source-draft-recovery")).toHaveCount(0)
  }
  for (let i = 0; i < 4; i++) {
    await redo(page)
    await page.waitForTimeout(300)
  }
  await expect(note(page).locator("#source-draft-recovery")).toHaveCount(0)
  await save(page)
  await expect.poll(stored).toBe(NOTE.replace("Body", "Body line \nsecond more"))
})

for (const [field, was] of [["component's body", "Body"], ["table's cell", "cell"]] as const) {
  test(`Save stores what was typed in a ${field} while an edit of the text beside it was on its way`, async ({ page }) => {
    const source = NOTE.replace("Second", TABLE), held = await holdNote(page)
    const { stored } = await open(page, source)
    const target = field === "table's cell" ? note(page).getByRole("textbox", { name: "Edit prose in source" }).filter({ hasText: was }) : body(page)
    await line(page, "End").click()
    await press(page, "End")
    await held.close()
    await page.keyboard.insertText(" one")
    await held.waiting()
    await target.click()
    await press(page, "End")
    await page.keyboard.type("5")
    await save(page)
    // What the page is asked by then waits there.
    await page.waitForTimeout(100)
    await held.release()
    await expect.poll(stored).toBe(source.replace("End", "End one").replace(new RegExp(`(?<=[ >])${was}(?=[ <])`), `${was}5`))
    await expect(note(page).getByText("An edit was interrupted")).toHaveCount(0)
    await expect(page.getByText(/not applied/i)).toHaveCount(0)
  })
}

test("bold and italics from the keyboard are written in a table's cell, and leave a component's plain text alone", async ({ page }) => {
  const source = NOTE.replace("Second", "| one two | b |\n| - | - |\n| three | d |")
  const { stored } = await open(page, source)
  const cell = (text: string) => note(page).getByRole("textbox", { name: "Edit prose in source" }).filter({ hasText: text })
  const selectAll = async (target: Locator) => {
    await target.click()
    await press(page, "ControlOrMeta+a")
  }
  await cell("three").click()
  await press(page, "End")
  await page.keyboard.type(" four")
  for (let i = 0; i < 4; i++) await press(page, "Shift+ArrowLeft")
  await press(page, "ControlOrMeta+b")
  await expect(note(page).locator("td strong")).toHaveText("four")
  await selectAll(cell("one two"))
  await press(page, "ControlOrMeta+i")
  await expect(note(page).locator("th em")).toHaveText("one two")
  await selectAll(body(page))
  await press(page, "ControlOrMeta+b")
  await press(page, "ControlOrMeta+u")
  await expect(body(page).locator("b,strong,u")).toHaveCount(0)
  await save(page)
  await expect.poll(stored).toBe(source.replace("one two", "*one two*").replace("three", "three **four**"))
  await expect(body(page)).toHaveText("Body")
})

for (const [field, was] of [["title", "Heading"], ["body", "Body"], ["code", "a = 1"], ["cell", "cell"]] as const) {
  test(`ticking a task while writing in a component's ${field} leaves the keyboard there`, async ({ page }) => {
    const source = NOTE.replace("Second", `- [ ] task\n- [ ] other\n\n${TABLE}`)
    const { stored } = await open(page, source)
    if (field === "cell") {
      await note(page).getByRole("textbox", { name: "Edit prose in source" }).filter({ hasText: "cell" }).click()
      await press(page, "End")
    } else await edit(page, field)
    await page.keyboard.type("5")
    await note(page).getByRole("checkbox", { name: "task" }).click()
    await expect(note(page).getByRole("checkbox", { name: "task" })).toBeChecked()
    await page.keyboard.type("6")
    // Beside the box, on its label.
    await note(page).locator(".task-list-box").nth(1).click({ position: { x: 1, y: 1 } })
    await expect(note(page).getByRole("checkbox", { name: "other" })).toBeChecked()
    await page.keyboard.type("7")
    await save(page)
    await expect.poll(stored).toBe(source.replaceAll("[ ]", "[x]").replace(new RegExp(`(?<=[ ">])${was}(?=[ "<\n])`), `${was}567`))
  })
}
