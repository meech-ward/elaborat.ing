import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { clickAt, holdNote, press, recordFrameMessages, settled } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// A rendered edit changes the note's source, and the Source editor records it
// in its own undo history, so both views share one history: Ctrl+Z in Source
// undoes a rendered edit, and Ctrl+Z in the rendered prose asks that same
// history, one edit at a time.

test.describe.configure({ timeout: 60_000 })

const FRAME = 'iframe[title="Isolated document preview"]'
const PATH = "notes/undo.md"
const FIRST = "The first paragraph takes one edit."
const SECOND = "The second paragraph takes another."
const NOTE = `# Undo across views\n\n${FIRST}\n\n${SECOND}\n\nThe last paragraph is never edited.\n`

const projectUrl = (id: string, path?: string) => new URL(`projects/${id}${path ? `/${path}` : ""}`, APP_URL).href
const frameOf = (page: Page) => page.frameLocator(FRAME)
const first = (page: Page) => frameOf(page).locator("p").filter({ hasText: "The first paragraph" })
const second = (page: Page) => frameOf(page).locator("p").filter({ hasText: "The second paragraph" })
const sourceText = (page: Page) => page.locator(".monaco-editor:visible .view-lines")

async function openNote(page: Page, note = NOTE, shown = (page: Page) => expect(first(page)).toHaveText(FIRST, { timeout: 15_000 }), live?: boolean) {
  const fake = await fakeSupabase(page, { live })
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: PATH, content: note }])
  await signedIn(page)
  await page.goto(projectUrl(id, PATH))
  await showView(page, "Rendered")
  await shown(page)
  return { fake, id }
}

/** Click a rendered paragraph and type at its end. */
async function typeAtEnd(page: Page, paragraph: ReturnType<typeof first>, text: string) {
  await paragraph.click()
  await page.keyboard.press("End")
  await page.keyboard.type(text)
}

/** Show Source and put the keyboard in it. */
async function toSource(page: Page) {
  await page.getByRole("button", { name: "Source" }).click()
  await expect(sourceText(page)).toBeVisible()
  await sourceText(page).click()
}

async function toRendered(page: Page) {
  await page.getByRole("button", { name: "Rendered" }).click()
  await expect(page.locator(FRAME)).toBeVisible()
}

/**
 * Save, and return the server's copy once the save has synced. The app syncs
 * a second after a save, and sends nothing when the text equals the server's
 * copy, so wait for a quiet spell longer than that second, not for a request.
 */
async function saved(page: Page, fake: FakeSupabase, id: string) {
  await page.getByRole("button", { name: "File actions" }).click()
  await page.getByRole("menuitem", { name: "Save" }).click()
  await expect(page.getByRole("main").getByText("Unsaved changes", { exact: true })).toHaveCount(0)
  await quiet(fake, 1_500)
  return fake.server.content(id, PATH)
}

test("Ctrl+Z in Source undoes a rendered edit exactly, and Ctrl+Shift+Z brings it back in both views", async ({ page }) => {
  const { fake, id } = await openNote(page)
  await typeAtEnd(page, first(page), " EDITED")
  await expect(first(page)).toHaveText(`${FIRST} EDITED`)

  await toSource(page)
  await expect(sourceText(page)).toContainText(`${FIRST} EDITED`)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(sourceText(page)).not.toContainText("EDITED")
  await expect(sourceText(page)).toContainText(FIRST)
  // The exact original bytes: saving now stores the note as it was.
  expect(await saved(page, fake, id)).toBe(NOTE)
  await toRendered(page)
  await expect(first(page)).toHaveText(FIRST)

  await toSource(page)
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(sourceText(page)).toContainText(`${FIRST} EDITED`)
  await toRendered(page)
  await expect(first(page)).toHaveText(`${FIRST} EDITED`)
  expect(await saved(page, fake, id)).toBe(NOTE.replace(FIRST, `${FIRST} EDITED`))
})

test("two rendered edits in a row undo one at a time in Source, newest first", async ({ page }) => {
  const { fake, id } = await openNote(page)
  await typeAtEnd(page, first(page), " ONE")
  await typeAtEnd(page, second(page), " TWO")
  await expect(second(page)).toHaveText(`${SECOND} TWO`)

  await toSource(page)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(sourceText(page)).not.toContainText("TWO")
  await expect(sourceText(page)).toContainText(`${FIRST} ONE`)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(sourceText(page)).not.toContainText("ONE")
  expect(await saved(page, fake, id)).toBe(NOTE)
})

test("Ctrl+Z in the rendered prose undoes the same way, newest first, and Ctrl+Shift+Z redoes", async ({ page }) => {
  const { fake, id } = await openNote(page)
  await typeAtEnd(page, first(page), " ONE")
  await typeAtEnd(page, second(page), " TWO")
  await expect(second(page)).toHaveText(`${SECOND} TWO`)

  await page.keyboard.press("ControlOrMeta+z")
  await expect(second(page)).toHaveText(SECOND)
  await expect(first(page)).toHaveText(`${FIRST} ONE`)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(first(page)).toHaveText(FIRST)
  // The exact original bytes, as Ctrl+Z in Source gives.
  expect(await saved(page, fake, id)).toBe(NOTE)

  // Back in the prose, redo brings the edits back, oldest first.
  await first(page).click()
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(first(page)).toHaveText(`${FIRST} ONE`)
  await expect(second(page)).toHaveText(SECOND)
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(second(page)).toHaveText(`${SECOND} TWO`)

  // Source holds the same history: one Ctrl+Z there undoes TWO again.
  await toSource(page)
  await expect(sourceText(page)).toContainText(`${SECOND} TWO`)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(sourceText(page)).not.toContainText("TWO")
  await expect(sourceText(page)).toContainText(`${FIRST} ONE`)
  expect(await saved(page, fake, id)).toBe(NOTE.replace(FIRST, `${FIRST} ONE`))
})

test("Save pressed right after undo saves the note as undo left it, with what was typed since", async ({ page }) => {
  const filler = Array.from({ length: 200 }, (_, n) => `Filler ${n} with **bold** text and a [link](https://example.com/${n}).`).join("\n\n")
  const note = `${NOTE}\n${filler}\n`
  const { fake, id } = await openNote(page, note)
  await typeAtEnd(page, first(page), " Undone.")
  await expect(first(page)).toHaveText(`${FIRST} Undone.`)
  await page.waitForTimeout(800) // Typing after 750 ms is an edit of its own.
  await page.keyboard.type(" Undone too.")
  await expect(first(page)).toHaveText(`${FIRST} Undone. Undone too.`)
  await page.keyboard.press("ControlOrMeta+z")
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, PATH)).toBe(note.replace(FIRST, `${FIRST} Undone.`))
  await page.keyboard.press("ControlOrMeta+z")
  await page.keyboard.type(" Kept.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, PATH)).toBe(note.replace(FIRST, `${FIRST} Kept.`))
})

test("undo and redo show the place they changed, wherever the note was scrolled to", async ({ page }) => {
  const rest = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} of a long note.`).join("\n\n")
  await openNote(page, `${FIRST}\n\n${rest}\n`)
  await typeAtEnd(page, first(page), " Undone.")
  await expect(first(page)).toHaveText(`${FIRST} Undone.`)
  const last = frameOf(page).getByText("Paragraph 79 of a long note.")
  for (const [key, text] of [["ControlOrMeta+z", FIRST], ["ControlOrMeta+Shift+z", `${FIRST} Undone.`]] as const) {
    await last.evaluate((element) => element.scrollIntoView())
    await expect(first(page)).not.toBeInViewport()
    await page.keyboard.press(key)
    await expect(first(page)).toHaveText(text)
    await expect(first(page)).toBeInViewport()
  }
})

test("undo and redo pressed faster than a long note is checked each take one step", async ({ page }) => {
  const filler = Array.from({ length: 200 }, (_, n) => `Filler ${n} with **bold** text and a [link](https://example.com/${n}).`).join("\n\n")
  await openNote(page, `${NOTE}\n${filler}\n`)
  await first(page).click()
  await press(page, "End")
  for (const word of [" one", " two", " three", " four", " five"]) {
    await page.keyboard.type(word)
    await page.waitForTimeout(800) // Typing after 750 ms is an edit of its own.
  }
  await expect(first(page)).toHaveText(`${FIRST} one two three four five`)
  for (let step = 0; step < 4; step++) await page.keyboard.press("ControlOrMeta+z")
  await expect(first(page)).toHaveText(`${FIRST} one`)
  for (let step = 0; step < 3; step++) await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(first(page)).toHaveText(`${FIRST} one two three four`)
})

for (const live of [undefined, true])
  test(`letters typed right after undo and redo go in the note that redo makes${live ? " in Live" : ""}`, async ({ page }) => {
    await recordFrameMessages(page)
    const held = await holdNote(page)
    const { fake, id } = await openNote(page, NOTE, undefined, live)
    await typeAtEnd(page, first(page), "")
    await page.keyboard.insertText(" Pl") // One step for undo, however slow the computer is.
    await page.waitForFunction(() => window.frameMessages.some((message) => message.kind === "fluid-transaction"))
    await settled(page)
    await held.close()
    await page.keyboard.press("ControlOrMeta+z")
    await held.whole(1)
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await held.whole(2)
    // The note as undo made it shows first, and the letters are typed before the one redo made does.
    await held.next()
    await expect(first(page)).toHaveText(FIRST)
    await page.keyboard.type("an")
    await held.release()
    await expect(first(page)).toHaveText(`${FIRST} Plan`)
    await page.keyboard.type("s")
    await expect(first(page)).toHaveText(`${FIRST} Plans`)
    await expect(page.getByText(/^Edit not applied:/)).toHaveCount(0)
    expect(await saved(page, fake, id)).toBe(NOTE.replace(FIRST, `${FIRST} Plans`))
  })

for (const key of ["Backspace", "Space"])
  test(`one undo brings back the only word of a quote's line after ${key} over it`, { tag: "@private-draft" }, async ({ page }) => {
    // Markdown has no empty line there: the line that is left waits for text.
    const note = "Top\n\n> Alpha\n>\n> more\n\nEnd\n"
    const word = frameOf(page).locator("p").filter({ hasText: /^Alpha$/ })
    const { fake, id } = await openNote(page, note, () => expect(word).toBeVisible())
    await word.dblclick({ position: { x: 12, y: 10 } })
    await page.keyboard.press(key)
    await expect(word).toHaveCount(0)
    await expect(page.getByText("Unsaved changes", { exact: true }).first()).toBeAttached()
    await page.keyboard.press("ControlOrMeta+z")
    await expect(word).toBeVisible()
    await expect(page.getByText(/^Edit not applied:/)).toHaveCount(0)
    expect(await saved(page, fake, id)).toBe(note)
  })

for (const delimiter of [".", ")"]) {
  test(`ordered ${delimiter} list Enter keeps exact source through rendered Undo and Redo`, async ({ page }) => {
    const note = `# Numbered steps\n\n12${delimiter} first\n13${delimiter} second\n14${delimiter} third\n\nUntouched **tail**.\n`
    const item = (text: string) => frameOf(page).locator("p").filter({ hasText: new RegExp(`^${text}$`) })
    const items = frameOf(page).locator("li")
    const { fake, id } = await openNote(page, note, () => expect(item("second")).toBeVisible())
    await item("second").click()
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    await expect(items).toHaveCount(4)
    await expect(page.getByText(/^Edit not applied:/)).toHaveCount(0)
    // The new item takes the next number, and the item after it counts on.
    const added = note.replace(`13${delimiter} second\n14${delimiter} third`, `13${delimiter} second\n14${delimiter} \n15${delimiter} third`)
    expect(await saved(page, fake, id)).toBe(added)

    await item("second").click()
    await page.keyboard.press("ControlOrMeta+z")
    await expect(items).toHaveCount(3)
    expect(await saved(page, fake, id)).toBe(note)

    await item("second").click()
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await expect(items).toHaveCount(4)
    expect(await saved(page, fake, id)).toBe(added)
    await expect(page.getByText(/^Edit not applied:/)).toHaveCount(0)
  })
}

test("Ctrl+Z on a new line with nothing on it takes back the edit before it", async ({ page }) => {
  await openNote(page, `${NOTE}\n***\n`)
  await typeAtEnd(page, first(page), " ONE")
  await expect(first(page)).toHaveText(`${FIRST} ONE`)
  // A click under the last block opens a line, which is not an edit.
  const lines = frameOf(page).locator(".ProseMirror > *")
  const count = await lines.count()
  const box = (await page.locator(FRAME).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 60)
  await expect(lines).toHaveCount(count + 1)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(first(page)).toHaveText(FIRST)
  await expect(lines).toHaveCount(count)
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(first(page)).toHaveText(`${FIRST} ONE`)
})

test("with the code editor loaded and hidden, Ctrl+Z in the rendered prose puts the caret where each undone edit was", async ({ page }) => {
  await openNote(page)
  // Source loads once, then hides.
  await toSource(page)
  await toRendered(page)
  await typeAtEnd(page, first(page), " ONE")
  await typeAtEnd(page, second(page), " TWO")
  await expect(second(page)).toHaveText(`${SECOND} TWO`)

  await page.keyboard.press("ControlOrMeta+z")
  await expect(second(page)).toHaveText(SECOND)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(first(page)).toHaveText(FIRST)
  // Typing goes where ONE was, not where the code editor's cursor is.
  await page.keyboard.type(" AGAIN")
  await expect(first(page)).toHaveText(`${FIRST} AGAIN`)
  await expect(second(page)).toHaveText(SECOND)
})

test("with the code editor loaded and hidden, undo takes away a new last line it still has its cursor on", async ({ page }) => {
  await openNote(page)
  const blocks = frameOf(page).locator(".ProseMirror > *"), before = await blocks.allTextContents()
  await clickAt(page, "The last paragraph", 4)
  await press(page, "End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("abc")
  await expect(blocks).toHaveText([...before, "abc"])
  // An error in the hidden editor fails the test (fixtures.ts).
  await page.keyboard.press("ControlOrMeta+z")
  await expect(blocks).toHaveText([...before, ""])
  await page.keyboard.press("ControlOrMeta+z")
  await expect(blocks).toHaveText(before)
})

for (const loaded of [false, true]) {
  test(`Ctrl+Z after a line typed under a last table selects the table, and typing goes on under it, with the code editor ${loaded ? "loaded" : "not loaded"}`, async ({ page }) => {
    const note = "# Kid\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n"
    const { fake, id } = await openNote(page, note, (page) => expect(frameOf(page).locator("td").first()).toHaveText("1", { timeout: 15_000 }))
    if (loaded) {
      await toSource(page)
      await toRendered(page)
    }
    const lines = frameOf(page).locator(".ProseMirror > p")
    const frame = (await page.locator(FRAME).boundingBox())!
    await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height - 60)
    await page.keyboard.type("Below")
    await expect(lines).toHaveText(["Below"])
    await press(page, "ControlOrMeta+z")
    await expect(lines).toHaveCount(0)
    await expect(frameOf(page).locator(".ProseMirror-selectednode table")).toBeVisible()
    await page.keyboard.type("Q")
    await expect(lines).toHaveText(["Q"])
    await expect(frameOf(page).getByRole("heading", { level: 1 })).toHaveText("Kid")
    expect(await saved(page, fake, id)).toBe(`${note}\nQ\n`)
  })

  for (const live of [undefined, true])
    test(`with nothing to undo, Ctrl+Z leaves the caret where it is, with the code editor ${loaded ? "loaded" : "not loaded"}${live ? " in Live" : ""}`, async ({ page }) => {
      await openNote(page, NOTE, undefined, live)
      if (loaded) {
        await toSource(page)
        await toRendered(page)
      }
      await second(page).click()
      await press(page, "End")
      await press(page, "ControlOrMeta+z")
      await page.waitForTimeout(300)
      await page.keyboard.type(" MORE")
      await expect(second(page)).toHaveText(`${SECOND} MORE`)
    })
}

test("a note opened in Rendered edits and undoes without loading the code editor, and Source takes its history over", async ({ page }) => {
  const { fake, id } = await openNote(page)
  // Opened again, the note shows Rendered, the view it was left in.
  await page.reload()
  await expect(first(page)).toHaveText(FIRST, { timeout: 15_000 })
  await typeAtEnd(page, first(page), " ONE")
  await typeAtEnd(page, second(page), " TWO")
  await expect(second(page)).toHaveText(`${SECOND} TWO`)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(second(page)).toHaveText(SECOND)
  await expect(first(page)).toHaveText(`${FIRST} ONE`)
  // The code editor loads only when Source shows.
  await expect(page.locator(".monaco-editor")).toHaveCount(0)

  // Source has the same history: TWO can be redone, then both undone in turn.
  await toSource(page)
  await expect(sourceText(page)).toContainText(`${FIRST} ONE`)
  await expect(sourceText(page)).not.toContainText("TWO")
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(sourceText(page)).toContainText(`${SECOND} TWO`)
  await page.keyboard.press("ControlOrMeta+z")
  await expect(sourceText(page)).not.toContainText("TWO")
  await page.keyboard.press("ControlOrMeta+z")
  await expect(sourceText(page)).not.toContainText("ONE")
  expect(await saved(page, fake, id)).toBe(NOTE)
})

test("```js and Enter in the rendered prose make a code block for the code: Ctrl+Z turns it back, and Source shows the fence", async ({ page }) => {
  const { fake, id } = await openNote(page)
  const opening = frameOf(page).locator("p").filter({ hasText: /^```js$/ })
  const code = frameOf(page).getByRole("textbox", { name: "Edit js code" })
  await typeAtEnd(page, first(page), "")
  await page.keyboard.press("Enter")
  await page.keyboard.type("```js")
  await expect(opening).toBeVisible()
  await page.keyboard.press("Enter")
  await expect(code).toBeFocused()
  await expect(opening).toHaveCount(0)

  // Undo right away brings the typed opening back, and Enter makes the block again.
  await page.keyboard.press("ControlOrMeta+z")
  await expect(opening).toBeVisible()
  await expect(code).toHaveCount(0)
  await page.keyboard.press("Enter")
  // Typed straight after Enter, the code goes in the block.
  await page.keyboard.type("const x = 1;")
  await expect(code).toHaveValue("const x = 1;")

  await toSource(page)
  await expect(sourceText(page)).toContainText("```js")
  expect(await saved(page, fake, id)).toBe(NOTE.replace(FIRST, `${FIRST}\n\n\`\`\`js\nconst x = 1;\n\`\`\``))
})

test("a task's box ticks in Rendered, by click or Space: Source shows [x], it saves, and Ctrl+Z unticks it", async ({ page }) => {
  const TASKS = "# Packing\n\n- [ ] Pack the charger\n- [x] Book the train\n"
  const pack = frameOf(page).getByRole("checkbox", { name: "Pack the charger" })
  const { fake, id } = await openNote(page, TASKS, () => expect(pack).toBeVisible({ timeout: 15_000 }))
  await expect(pack).not.toBeChecked()
  await expect(frameOf(page).getByRole("checkbox", { name: "Book the train" })).toBeChecked()

  await pack.click()
  await expect(pack).toBeChecked()
  await toSource(page)
  await expect(sourceText(page)).toContainText("- [x] Pack the charger")
  const ticked = TASKS.replace("- [ ] Pack", "- [x] Pack")
  expect(await saved(page, fake, id)).toBe(ticked)

  // From the heading, Escape then Tab reaches the first box (Tab alone stays
  // in the text), and Space unticks it.
  await toRendered(page)
  await expect(pack).toBeChecked()
  await frameOf(page).getByRole("heading", { name: "Packing" }).click()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Tab")
  await expect(pack).toBeFocused()
  await page.keyboard.press("Space")
  await expect(pack).not.toBeChecked()
  // Ctrl+Z from the box ticks it again, and once more brings the note back as it was.
  await page.keyboard.press("ControlOrMeta+z")
  await expect(pack).toBeChecked()
  await page.keyboard.press("ControlOrMeta+z")
  await expect(pack).not.toBeChecked()
  expect(await saved(page, fake, id)).toBe(TASKS)
})

test("Enter after a task makes another, and [ ] typed at the start of an item gives it a box", async ({ page }) => {
  const TASKS = "# Packing\n\n- [x] Book the train\n- Snacks\n"
  const box = (name: string) => frameOf(page).getByRole("checkbox", { name })
  const { fake, id } = await openNote(page, TASKS, () => expect(box("Book the train")).toBeVisible({ timeout: 15_000 }))
  await typeAtEnd(page, frameOf(page).locator("p").filter({ hasText: "Book the train" }), "")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Water")
  await expect(box("Water")).not.toBeChecked()

  await frameOf(page).locator("p").filter({ hasText: "Snacks" }).click()
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home")
  await page.keyboard.type("[ ] ")
  await expect(box("Snacks")).not.toBeChecked()
  expect(await saved(page, fake, id)).toBe("# Packing\n\n- [x] Book the train\n- [ ] Water\n- [ ] Snacks\n")
})

test("a web address typed in the rendered prose becomes a link and is saved as typed, and Ctrl+Z takes it back", { tag: "@mobile-parity" }, async ({ page }) => {
  const { fake, id } = await openNote(page)
  const link = frameOf(page).locator(".ProseMirror a")
  const address = "https://my-site.example.com/a_b?c=1&d=2"
  await first(page).click()
  await press(page, "End")
  await page.keyboard.type(` See ${address} now.`, { delay: 30 })
  await expect(first(page)).toHaveText(`${FIRST} See ${address} now.`)
  await expect(link).toHaveAttribute("href", address)
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, PATH)).toBe(NOTE.replace(FIRST, `${FIRST} See ${address} now.`))
  await page.keyboard.press("ControlOrMeta+z")
  await expect(first(page)).toHaveText(FIRST)
  await expect(link).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+Shift+z")
  await expect(link).toHaveAttribute("href", address)
})
