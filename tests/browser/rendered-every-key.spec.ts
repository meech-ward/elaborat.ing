import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { accepted, clickAt, frameOf, holdSelection, load, openHarness, paragraph, pasteText, pointIn, press, releaseTransactions, revision, selection, source } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Every key counts: nothing typed, pasted or pressed in the rendered note is
// lost, refused or put somewhere else in the ordinary course of writing. In a
// word with underscores, in a table's cell, in and around a code block, with a
// drawing selected, and while someone else's save arrives.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })

const FRAME = 'iframe[title="Isolated document preview"]'
const TABLE = "| a | b |\n| - | - |\n| one | two |"
const DRAWING = '<Drawing src="a.excalidraw" />'
const blocks = (page: Page) => frameOf(page).locator(".ProseMirror > *")
const cells = (page: Page) => frameOf(page).locator("td")
const refused = (page: Page) => page.getByText(/^Edit not applied:/)
const codeEditor = (page: Page) => frameOf(page).locator("textarea.document-code-editor")
/** The line under a note that says text typed in a table, a component or code has nowhere to go. */
const interrupted = (page: Page) => frameOf(page).locator("#source-draft-recovery")

async function show(page: Page, text: string) {
  await page.evaluate((text) => window.renderedHarness.load(text, "mdx"), text)
  await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
  await expect.poll(() => source(page)).toBe(text)
}
/** Click under the note, above the phone's centered Insert block button. */
async function clickUnder(page: Page) {
  const frame = (await page.locator(FRAME).boundingBox())!
  await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height - 96)
}
/** Longer than a cell waits after a key to save itself. */
const pause = (page: Page) => page.waitForTimeout(700)
/** Click in a table's cell beside its text and go to the end of it. */
async function inCell(page: Page, index: number) {
  const box = (await cells(page).nth(index).boundingBox())!
  await page.mouse.click(box.x + box.width - 5, box.y + box.height / 2)
}
/** What the cells of the table's rows hold in the note's source, however the table is laid out. */
const rows = async (page: Page) =>
  (await source(page)).split("\n").filter((line) => line.startsWith("|")).slice(2).map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()))

test.describe("in a note", () => {
  test.describe.configure({ timeout: 60_000 })
  test.beforeEach(async ({ page }) => { await openHarness(page) })
  test.afterEach(async ({ page }) => { await expect(interrupted(page)).toHaveCount(0) })

  for (const [format, field] of [["mdx", '<input type="checkbox" /> Done'], ["md", '<a name="x"></a> Title']] as const) {
    test(`untouched ${format} cell keeps a space beside a textless element`, async ({ page }) => {
      const table = TABLE.replace("one", field)
      await load(page, `Top\n\n${table}\n\nEnd\n`, format, "End")
      await expect(cells(page).first()).toContainText(format === "md" ? "Title" : "Done")
      await clickAt(page, "End", 1)
      await press(page, "End")
      await page.keyboard.type("!")
      await pause(page)
      await expect.poll(() => source(page)).toBe(`Top\n\n${table}\n\nEnd!\n`)
    })
  }

  test("a callout keeps the word separator before an added line break", async ({ page }) => {
    const callout = '<Alert title="Note">Read **this**</Alert>'
    await load(page, `Top\n\n${callout}\n\nEnd\n`, "mdx", "End")
    await frameOf(page).getByText("Read", { exact: true }).click()
    await press(page, "End")
    await press(page, "Enter")
    await clickAt(page, "End", 1)
    await press(page, "End")
    await page.keyboard.type("!")
    await pause(page)
    await expect.poll(() => source(page)).toBe(`Top\n\n${callout}\n\nEnd!\n`)
  })

  for (const [body,word,offset] of [["Read **this**", "Read", 4], ["**Read** this", "this", 1]] as const) {
    test(`a callout separator stays on either side of a break in ${body}`, async ({ page }) => {
      const note = `<Alert title="Note">${body}</Alert>\n\nEnd\n`
      await load(page, note, "mdx", "End")
      const field = frameOf(page).getByText(word, { exact: true })
      await field.click()
      await field.evaluate((el, offset) => window.getSelection()?.collapse(el.firstChild!, offset), offset)
      await press(page, "Enter")
      await clickAt(page, "End", 1)
      await press(page, "End")
      await page.keyboard.type("!")
      await pause(page)
      await expect.poll(() => source(page)).toBe(note.replace("End", "End!"))
    })
  }

  test("a new space before a break inside bold does not turn its marks into text", async ({ page }) => {
    const note = '<Alert title="Note">Read **this**</Alert>\n\nEnd\n'
    await load(page, note, "mdx", "End")
    const field = frameOf(page).locator('strong [data-authoring-value="this"]')
    await field.click()
    await field.evaluate(el => window.getSelection()?.collapse(el.firstChild!, 4))
    await press(page, "Space")
    await press(page, "Enter")
    await clickAt(page, "End", 1)
    await pause(page)
    await expect.poll(() => source(page)).toBe(note)
    await expect(frameOf(page).locator("strong", { hasText: "this" })).toBeVisible()
  })

  test("a space typed between a checkbox and its label is content", async ({ page }) => {
    const checkbox = '<input type="checkbox" />'
    await show(page, TABLE.replace("one", checkbox + "Done"))
    const label = cells(page).first().getByText("Done", { exact: true })
    await label.click()
    await label.evaluate(el => window.getSelection()?.collapse(el.firstChild!, 0))
    await press(page, "Space")
    await inCell(page, 1)
    await pause(page)
    await expect.poll(() => source(page)).toContain(checkbox + " Done")
  })

  test("the space after correcting a pending shortcut survives the next word", async ({ page }) => {
    await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
    await inCell(page, 0)
    await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
    await page.keyboard.type(" **red**")
    await pause(page)
    await press(page, "Backspace", 2)
    await press(page, "Space")
    await releaseTransactions(page)
    await pause(page)
    await page.keyboard.type("wine")
    await pause(page)
    await expect(cells(page).first()).toHaveText("one **red wine")
  })

  for (const delay of [0, 60]) {
    test(`names and addresses with underscores are typed as they are, a key every ${delay} ms`, async ({ page }) => {
      for (const [typed, written] of [
        [" see https://en.wikipedia.org/wiki/List_of_cities_in_Spain for more", "Words see https://en.wikipedia.org/wiki/List_of_cities_in_Spain for more\n"],
        [" use MY_ENV_VAR here", /^Words use MY\\?_ENV\\?_VAR here\n$/],
        [" in my_config_file.ts now", /^Words in my\\?_config\\?_file\.ts now\n$/],
        [" call __init__ or _private_name", /^Words call __init__ or \\?_private\\?_name\n$/],
        [" and _this_ too", "Words and _this_ too\n"],
      ] as const) {
        await load(page, "Words\n", "mdx", "Words")
        await clickAt(page, "Words", 2)
        await press(page, "End")
        await page.keyboard.type(typed, { delay })
        if (typeof written === "string") await expect.poll(() => source(page)).toBe(written)
        else await expect.poll(() => source(page)).toMatch(written)
        await expect(refused(page)).toHaveCount(0)
      }
    })
  }

  test("a pause after a space in a table's cell keeps the keyboard there", async ({ page }) => {
    for (const [cell, parts, written] of [
      [0, [" alpha ", "beta"], "one alpha beta"],
      [2, ["alpha ", "beta"], "alpha beta"],
      [2, [" ", "alpha", " ", "beta"], "alpha beta"],
    ] as const) {
      await show(page, `Top\n\n${TABLE}\n|  | x |\n\nEnd\n`)
      await inCell(page, cell)
      for (const part of parts) {
        await page.keyboard.type(part)
        await pause(page)
      }
      await expect.poll(async () => (await rows(page))[cell / 2][0]).toBe(written)
      await expect(cells(page).nth(cell)).toHaveText(written)
      await expect(refused(page)).toHaveCount(0)
      expect(await source(page)).toMatch(/^Top\n[^]*\nEnd\n$/)
    }
  })

  test("leaving the frame with a space at the end of a cell preserves its caret", async ({ page }) => {
    await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
    await inCell(page, 0)
    await page.keyboard.type(" word ")
    await expect.poll(() => rows(page)).toEqual([["one word", "two"]])
    await pause(page)
    const cell = cells(page).first().locator("[contenteditable]").first()
    await expect(cell).toBeFocused()
    await page.evaluate(() => {
      const button = document.createElement("button")
      document.body.append(button)
      button.focus()
    })
    await expect.poll(() => cell.evaluate(el => el.textContent?.replace(/\u00a0/g, " "))).toBe("one word ")
    await cell.focus()
    await page.keyboard.type("next")
    await expect.poll(() => rows(page)).toEqual([["one word next", "two"]])
  })

  test("leaving the frame before the cell saves also preserves the space and caret", async ({ page }) => {
    await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
    await inCell(page, 0)
    await page.keyboard.type(" early ")
    await page.evaluate(() => {
      const button = document.createElement("button")
      document.body.append(button)
      button.focus()
    })
    await expect.poll(() => rows(page)).toEqual([["one early", "two"]])
    await pause(page)
    const cell = cells(page).first().locator("[contenteditable]").first()
    await expect(cell).not.toBeFocused()
    await cell.focus()
    await page.keyboard.type("next")
    await expect.poll(() => rows(page)).toEqual([["one early next", "two"]])
  })

  test("a correction while a table shortcut is pending stays in the same cell", async ({ page }) => {
    await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
    await inCell(page, 0)
    await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
    await page.keyboard.type(" **red**")
    await pause(page)
    await page.keyboard.press("Backspace")
    await releaseTransactions(page)
    await expect.poll(() => rows(page)).toEqual([["one \\*\\*red\\*", "two"]])
    await expect(cells(page).first()).toHaveText("one **red*")
    await page.keyboard.type("!")
    await expect.poll(() => rows(page)).toEqual([["one \\*\\*red\\*\\!", "two"]])
  })

  test("a shortcut corrected next to punctuation preserves the earlier emphasis", async ({ page }) => {
    await show(page, `Top\n\n${TABLE.replace("one", "**what!**")}\n\nEnd\n`)
    await inCell(page, 0)
    await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
    await page.keyboard.type("~~x~~")
    await pause(page)
    await press(page, "Backspace", 5)
    await page.keyboard.type("b")
    await releaseTransactions(page)
    await expect.poll(() => rows(page)).toEqual([["**what!**&#98;", "two"]])
    await expect(cells(page).first().locator("strong")).toHaveText("what!")
  })

  test("a prefix corrected during a table shortcut keeps the bold word and caret", async ({ page }) => {
    await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
    await inCell(page, 0)
    await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
    await page.keyboard.type(" **red**")
    await pause(page)
    await cells(page).first().locator("[contenteditable]").first().evaluate(el => {
      window.getSelection()?.collapse(el.firstChild!, 0)
    })
    await page.keyboard.type("My ")
    await releaseTransactions(page)
    await expect.poll(() => rows(page)).toEqual([["My one **red**", "two"]])
    await expect(cells(page).first().locator("strong")).toHaveText("red")
    await page.keyboard.type("new ")
    await expect.poll(() => rows(page)).toEqual([["My new one **red**", "two"]])
  })

  test("a pipe in inline code inside a component leaves the second cell in place", async ({ page }) => {
    await show(page, `<Card>\n\n${TABLE}\n\n</Card>\n`)
    await inCell(page, 0)
    await page.keyboard.type(" `x|y`")
    await inCell(page, 1)
    await expect.poll(() => source(page)).toContain("one `x\\|y` | two")
    await expect(cells(page)).toHaveText(["one x|y", "two"])
  })

  for (const edit of ["restore the final star", "insert before bold", "change both cells", "type a variable"]) {
    test(`correcting a pending cell shortcut: ${edit}`, async ({ page }) => {
      await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
      await inCell(page, 0)
      await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
      await page.keyboard.type(" **red**")
      await pause(page)
      const first = cells(page).first()
      if (edit === "restore the final star") {
        await page.keyboard.press("Backspace")
        await releaseTransactions(page)
        await expect(first).toHaveText("one **red*")
        await page.keyboard.type("*")
        await pause(page)
        await page.keyboard.type(" later")
        await page.keyboard.press("Enter")
        await expect.poll(() => rows(page)).toEqual([["one **red** later", "two"]])
        return
      }
      await first.locator("[contenteditable]").first().evaluate((el, offset) => {
        window.getSelection()?.collapse(el.firstChild!, offset)
      }, edit === "insert before bold" ? 4 : 0)
      await page.keyboard.type(edit === "type a variable" ? "test_value " : "new ")
      if (edit === "change both cells") {
        await inCell(page, 1)
        await page.keyboard.type(" later")
        await page.keyboard.press("Enter")
      }
      await releaseTransactions(page)
      if (edit === "change both cells") {
        await expect.poll(() => rows(page)).toEqual([["new one **red**", "two later"]])
      } else if (edit === "insert before bold") {
        await expect.poll(() => rows(page)).toEqual([["one new **red**", "two"]])
        await page.keyboard.type("again ")
        await expect.poll(() => rows(page)).toEqual([["one new again **red**", "two"]])
      } else {
        await expect(first).toHaveText("test_value one red")
        await expect(first.locator("strong")).toHaveText("red")
      }
    })
  }

  test("Escape in a table's cell keeps what was typed and selects the table", async ({ page }) => {
    await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
    await inCell(page, 0)
    await page.keyboard.type(" alpha")
    await page.keyboard.press("Escape")
    await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
    await expect.poll(() => rows(page)).toEqual([["one alpha", "two"]])
    await page.keyboard.type("Under")
    await expect.poll(() => source(page)).toMatch(/\n\nUnder\n\nEnd\n$/)
    await expect(refused(page)).toHaveCount(0)
  })

  test("a word deleted from a table's cell leaves its space to write on after", async ({ page }) => {
    await show(page, `Top\n\n| a | b |\n| - | - |\n| one two | x |\n\nEnd\n`)
    await inCell(page, 0)
    await press(page, "Backspace", 3)
    await pause(page)
    await page.keyboard.type("three")
    await expect.poll(() => rows(page)).toEqual([["one three", "x"]])
    // A space alone is nothing to save, and leaving the cell takes it away.
    await page.keyboard.type(" ")
    await pause(page)
    await frameOf(page).getByText("Top", { exact: true }).click()
    await expect.poll(() => cells(page).first().evaluate((cell) => cell.textContent)).toBe("one three")
    await expect(page.getByText(/was not saved|could not be saved/i)).toHaveCount(0)
  })

  for (const [typed, shown, written] of [
    ["**bold**", "bold", "**bold**"],
    ["`code`", "code", "`code`"],
    ["_soft_", "soft", "*soft*|_soft_"],
    ["my_var_name", "my_var_name", "my\\\\?_var\\\\?_name"],
    ["https://example.com/a_b_c", "https://example.com/a_b_c", "https://example\\.com/a_b_c"],
  ] as const) {
    test(`${typed} typed in a table's cell keeps the caret after it`, async ({ page }) => {
      await show(page, `Top\n\n${TABLE}\n\nEnd\n`)
      await inCell(page, 0)
      await page.keyboard.type(` ${typed}`)
      await pause(page)
      await page.keyboard.type(" more")
      await pause(page)
      await page.keyboard.type(" words")
      await expect(cells(page).first()).toHaveText(`one ${shown} more words`)
      const form = new RegExp(`^one (?:${written.replace(/^\*\*bold\*\*$/, "\\*\\*bold\\*\\*").replace(/^\*soft\*\|_soft_$/, "\\*soft\\*|_soft_")}) more words$`)
      await expect.poll(async () => (await rows(page))[0][0]).toMatch(form)
      await expect(frameOf(page).getByText("End", { exact: true })).toBeVisible()
      await expect(refused(page)).toHaveCount(0)
    })
  }

  for (const key of ["Enter", "Shift+Enter"]) {
    test(`${key} at the end of a callout's text never breaks the note`, async ({ page }) => {
      const callout = '<Alert title="Note">Careful.</Alert>'
      await load(page, `Top\n\n${callout}\n\nEnd\n`, "mdx", "End")
      await frameOf(page).getByText("Careful.").click()
      await press(page, "End")
      await press(page, key)
      await pause(page)
      await clickAt(page, "End", 1)
      await press(page, "End")
      await page.keyboard.type(" typed")
      await expect.poll(() => source(page)).toBe(`Top\n\n${callout}\n\nEnd typed\n`)
      await expect(page.getByText(/Render error/)).toHaveCount(0)
      // With words after it, the line is one.
      await frameOf(page).getByText("Careful.").click()
      await press(page, "End")
      await press(page, key)
      await page.keyboard.type("Again.")
      await clickAt(page, "End typed", 1)
      await expect.poll(() => source(page)).toMatch(/Careful\.\n+Again\./)
      await expect(frameOf(page).getByText("Again.")).toBeVisible()
      await press(page, "End")
      await page.keyboard.type(" more")
      await expect.poll(() => source(page)).toMatch(/End typed more\n$/)
      await expect(page.getByText(/Render error/)).toHaveCount(0)
      await expect(refused(page)).toHaveCount(0)
    })
  }

  test("the keyboard leaves a code block just typed, and keeps the code", async ({ page }) => {
    const write = async () => {
      await show(page, "Top\n")
      await frameOf(page).getByText("Top", { exact: true }).click()
      await press(page, "End")
      await press(page, "Enter")
      await page.keyboard.type("```js")
      await page.keyboard.press("Enter")
      await expect(codeEditor(page)).toBeFocused()
      await page.keyboard.type("let a = 1")
    }
    for (const leave of ["ArrowDown", "ControlOrMeta+Enter"]) {
      await write()
      await page.keyboard.press(leave)
      await page.keyboard.type("After.")
      await expect.poll(() => source(page)).toMatch(/^Top\n\n+```js\nlet a = 1\n```\n\nAfter\.\n*$/)
      await expect(refused(page)).toHaveCount(0)
    }
    await write()
    await page.keyboard.press("Escape")
    await expect.poll(() => source(page)).toMatch(/^Top\n\n+```js\nlet a = 1\n```\n*$/)
    await expect(frameOf(page).locator(".ProseMirror")).toBeFocused()
    await expect(frameOf(page).locator(".ProseMirror-selectednode .document-code")).toBeVisible()
    await page.keyboard.type("After.")
    await expect.poll(() => source(page)).toMatch(/^Top\n\n+```js\nlet a = 1\n```\n\nAfter\.\n*$/)
    await expect(refused(page)).toHaveCount(0)
  })

  test("code typed in a second block before the first one's is in the note is kept in both", async ({ page }) => {
    const note = "Top\n\n```js\nlet a\n```\n\n```js\nlet b\n```\n\nEnd\n"
    await load(page, note, "mdx", "End")
    await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
    for (const [i, leave] of (["Escape", "ControlOrMeta+Enter"] as const).entries()) {
      await frameOf(page).locator(".document-code").nth(i).getByRole("button", { name: "Edit code" }).click()
      await expect(codeEditor(page)).toBeFocused()
      await press(page, "End")
      await page.keyboard.type(" = 1")
      await page.keyboard.press(leave)
    }
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe(note.replace("let a", "let a = 1").replace("let b", "let b = 1"))
    await expect(refused(page)).toHaveCount(0)
  })

  test("Down on a code block's last line goes to the text under it, and on another line stays in the code", async ({ page }) => {
    await load(page, "Top\n\n```js\none\ntwo\n```\n\nEnd\n", "mdx", "End")
    await frameOf(page).getByRole("button", { name: "Edit code" }).click()
    await expect(codeEditor(page)).toBeFocused()
    await codeEditor(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(1, 1))
    await page.keyboard.press("ArrowDown")
    await page.keyboard.type("x")
    await expect(codeEditor(page)).toHaveValue("one\ntxwo")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.type("The ")
    await expect.poll(() => source(page)).toBe("Top\n\n```js\none\ntxwo\n```\n\nThe End\n")
    await expect(refused(page)).toHaveCount(0)
  })

  test("a letter typed after a click in shown code goes in the code, where the click was", async ({ page }) => {
    const note = "Top\n\n```js\nlet alpha = 1\nlet beta = 2\n```\n\nEnd\n"
    await load(page, note, "mdx", "End")
    const line = frameOf(page).locator(".document-code code")
    // Highlighting makes the code again.
    await expect(frameOf(page).locator(".document-code .shiki")).toBeVisible()
    // The code shown can still be selected, to copy it.
    await line.dblclick({ position: { x: 60, y: 10 } })
    await expect.poll(async () => (await selection(page)).text?.trim()).toBeTruthy()
    await expect(codeEditor(page)).toHaveCount(0)
    const box = (await line.boundingBox())!
    await page.mouse.click(box.x + box.width - 4, box.y + 10)
    await page.keyboard.type("0;")
    await expect(codeEditor(page)).toHaveValue("let alpha = 10;\nlet beta = 2")
    await clickAt(page, "End", 1)
    await expect.poll(() => source(page)).toBe(note.replace("= 1\n", "= 10;\n"))
    // Pasted text too.
    await page.mouse.click(box.x + box.width - 4, box.y + 10)
    await pasteText(frameOf(page).locator(".document-code code"), " // ten")
    await expect(codeEditor(page)).toHaveValue("let alpha = 10; // ten\nlet beta = 2")
    await clickAt(page, "End", 1)
    await expect.poll(() => source(page)).toBe(note.replace("= 1\n", "= 10; // ten\n"))
    await expect(refused(page)).toHaveCount(0)
  })

  test("code that is the first thing clicked in a note takes the letters typed on it", async ({ page }) => {
    const note = "Top\n\n```js\nlet alpha = 1\n```\n\nEnd\n"
    await show(page, note)
    const code = frameOf(page).locator(".document-code .shiki code")
    await expect(code).toBeVisible()
    const box = (await code.boundingBox())!
    await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2)
    await page.keyboard.type("0;")
    await expect(codeEditor(page)).toHaveValue("let alpha = 10;")
    await expect.poll(() => source(page)).toBe(note.replace("= 1", "= 10;"))
  })

  test("Home and End work on a line that starts with a picture or a value, and what is typed goes there", async ({ page }) => {
    for (const object of ["{1 + 1}", "![a](a.png)"])
      for (const [keys, line] of [
        [["Home"], `X${object} words after`],
        [["Home", "ArrowRight"], `${object}X words after`],
        [["Shift+Home"], "Xords after"],
        // A browser takes the line to end beside a picture, on either side of it.
        [["Home", "Shift+End"], "X"],
        [["Home", "End"], `${object} words afterX`],
      ] as const) {
        await load(page, `Top\n\n${object} words after\n\nEnd\n`, "mdx", "End")
        const words = frameOf(page).locator("p").filter({ hasText: "words after" })
        // The object has text of its own, some of it hidden. The words are the last.
        const at = await pointIn(page, words, (await words.evaluate((node) => node.textContent!.length)) - "ords after".length)
        await page.mouse.click(at.x, at.y)
        for (const key of keys) await press(page, key)
        await page.keyboard.type("X")
        await expect.poll(() => source(page), { message: `${object} ${keys.join(" ")}` }).toBe(`Top\n\n${line}\n\nEnd\n`)
      }
  })

  test("Home and End go past every picture and value on the line, and no further than the line on screen", async ({ page }) => {
    const image = "![a](a.png)"
    for (const [line, keys, result] of [
      [`Words ${image}`, ["End"], `Words ${image}X`],
      [`Words ${image}`, ["End", "Shift+Home"], "X"],
      [`Words {1 + 1}${image} more`, ["Home", "End"], `Words {1 + 1}${image} moreX`],
      [`Words {1 + 1}${image} more`, ["End", "Home"], `XWords {1 + 1}${image} more`],
      [`Words {1 + 1}${image} more`, ["Home", "Shift+End"], "X"],
    ] as const) {
      await load(page, `Top\n\n${line}\n\nEnd\n`, "mdx", "End")
      await clickAt(page, "Words", 2)
      for (const key of keys) await press(page, key)
      await page.keyboard.type("X")
      await expect.poll(() => source(page), { message: `${line}: ${keys.join(" ")}` }).toBe(`Top\n\n${result}\n\nEnd\n`)
    }
    // Words that fill three lines or more, with a picture first on one of them.
    const words = "Some plain words to fill a line with. ".repeat(4)
    await load(page, `Top\n\n${words}${image} ${words}\n\nEnd\n`, "mdx", "End")
    await clickAt(page, "Some plain", 2)
    await press(page, "End")
    await page.keyboard.type("X")
    await expect.poll(async () => (await source(page)).indexOf("X")).toBeGreaterThan(20)
    expect((await source(page)).indexOf("X")).toBeLessThan(`Top\n\n${words}`.length)
  })

  for (const [name, object] of [["value", "{1 + 1}"], ["picture", "![a](a.png)"]] as const)
    for (const [kind, lineBreak] of [["a line break", "\\\n"], ["a line of the source", "\n"]] as const)
      test(`Home and End stay on the line that a ${name} starts or ends, beside ${kind}`, async ({ page }) => {
        const under = `first${lineBreak}${object} some words`, over = `first ${object}${lineBreak}some words`
        for (const [line, keys, result] of [
          [under, ["Home"], `first${lineBreak}X${object} some words`],
          [under, ["Home", "Home"], `first${lineBreak}X${object} some words`],
          [under, ["Shift+Home"], `first${lineBreak}Xme words`],
          [under, ["Home", "Shift+End"], `first${lineBreak}X`],
          [under, ["End", "Shift+Home"], `first${lineBreak}X`],
          [under, ["Home", "End"], `${under}X`],
          [over, ["End"], `first ${object}X${lineBreak}some words`],
          [over, ["End", "End"], `first ${object}X${lineBreak}some words`],
          [over, ["Home", "Shift+End"], `X${lineBreak}some words`],
          [over, ["End", "Shift+Home"], `X${lineBreak}some words`],
        ] as const) {
          await load(page, `Top\n\n${line}\n\nEnd\n`, "mdx", "End")
          if (line === under) {
            // The object has text of its own, some of it hidden: the words are the last.
            const words = blocks(page).nth(1)
            const at = await pointIn(page, words, (await words.evaluate((node) => node.textContent!.length)) - "me words".length)
            await page.mouse.click(at.x, at.y)
          } else await clickAt(page, "first", 2)
          for (const key of keys) await press(page, key)
          await page.keyboard.type("X")
          await expect.poll(() => source(page), { message: `${JSON.stringify(line)}: ${keys.join(" ")}` }).toBe(`Top\n\n${result}\n\nEnd\n`)
        }
      })

  test("Home and End stay on a row that starts with a picture where the line is full, and typing over a row adds no line break", async ({ page }) => {
    const [first, second] = ["one two ![a](a.png) three four ", "![b](b.png) five six"]
    for (const [word, keys, result] of [
      ["five", ["Home"], `${first}X${second}`],
      ["five", ["Home", "Home"], `${first}X${second}`],
      ["five", ["Home", "Shift+End"], `${first}X`],
      ["five", ["End", "Shift+Home"], `${first}X`],
      ["five", ["Home", "End"], `${first}${second}X`],
      ["three", ["End"], `${first}X${second}`],
      ["three", ["End", "End"], `${first}X${second}`],
      ["three", ["End", "Home"], `X${first}${second}`],
      ["three", ["End", "Shift+Home"], `X${second}`],
      ["three", ["Home", "Shift+End"], `X${second}`],
    ] as const) {
      await load(page, `Top\n\n${first}${second}\n\nEnd\n`, "mdx", "End")
      const words = blocks(page).nth(1), text = await words.evaluate((node) => node.textContent!)
      const [before, at] = [await pointIn(page, words, text.indexOf("three") + 2), await pointIn(page, words, text.indexOf(word) + 2)]
      if (word === "five") expect(at.y).toBeGreaterThan(before.y + 10)
      await page.mouse.click(at.x, at.y)
      for (const key of keys) await press(page, key)
      await page.keyboard.type("X")
      await expect.poll(() => source(page), { message: `${word}: ${keys.join(" ")}` }).toBe(`Top\n\n${result}\n\nEnd\n`)
    }
  })

  test("Select all in shown code takes all of it, and the next key deletes or replaces that", async ({ page }) => {
    const code = "let alpha = 1\nlet beta = 2"
    const note = `Top\n\n\`\`\`js\n${code}\n\`\`\`\n\nEnd\n`
    const shown = frameOf(page).locator(".document-code .shiki code")
    for (const [key, left] of [["Backspace", ""], ["x", "x"]] as const) {
      await load(page, note, "mdx", "End")
      await shown.click({ position: { x: 30, y: 10 } })
      await press(page, "ControlOrMeta+a")
      await expect.poll(async () => (await selection(page)).text).toBe(code)
      await page.keyboard.press(key)
      await expect(codeEditor(page)).toHaveValue(left)
      await expect.poll(() => source(page)).toBe(note.replace(code, left))
    }
  })

  test("words selected with a drag that ends outside their cell or code stay selected, and the next key replaces them", async ({ page }) => {
    const note = "Top\n\n| Alpha beta | Two |\n| - | - |\n| 1 | 2 |\n\nWords.\n\n```js\nlet alpha = 1\nlet beta = 2\n```\n\nEnd\n"
    const cell = frameOf(page).locator("th").first(), code = frameOf(page).locator(".document-code .shiki code")
    for (const [from, at, to, left] of [
      [cell, "Alpha ".length, frameOf(page).locator("th").nth(1), note.replace("Alpha beta", "Alpha x")],
      [cell, "Alpha ".length, paragraph(page, "Words."), note.replace("Alpha beta", "Alpha x")],
      [code, "let alpha = 1\nlet ".length, paragraph(page, "End"), note.replace("beta = 2", "x")],
    ] as const) {
      await load(page, note, "mdx", "End")
      await expect(code).toBeVisible()
      const start = await pointIn(page, from, at), end = (await to.boundingBox())!
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + 12, start.y, { steps: 3 })
      await page.mouse.move(end.x + end.width - 6, end.y + end.height / 2, { steps: 5 })
      await page.mouse.up()
      await page.keyboard.press("x")
      await expect.poll(() => source(page)).toBe(left)
    }
  })

  test("a table selected with Backspace no longer looks selected once the keyboard is in code or in its own text", async ({ page }) => {
    await load(page, `Top\n\n${TABLE}\n\nWords.\n\n\`\`\`js\nlet a = 1\n\`\`\`\n`, "mdx", "Words.")
    const outline = () => blocks(page).nth(1).evaluate((element) => getComputedStyle(element).outlineStyle)
    for (const inside of [frameOf(page).locator(".document-code .shiki code"), cells(page).first()]) {
      await clickAt(page, "Words.", 1)
      await press(page, "Home")
      await press(page, "Backspace")
      await expect.poll(outline).toBe("solid")
      await inside.click()
      await expect.poll(outline).toBe("none")
    }
  })

  for (const [name, object] of [["drawing", DRAWING], ["table", TABLE], ["component", '<Alert title="Note">Careful.</Alert>']] as const) {
    test(`Backspace at the start of the text under a ${name} selects it, and again deletes it`, async ({ page }) => {
      const note = `Top\n\n${object}\n\nWords.\n`
      await load(page, note, "mdx", "Words.")
      await clickAt(page, "Words.", 1)
      await press(page, "Home")
      await press(page, "Backspace")
      await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
      expect(await source(page)).toBe(note)
      await press(page, "Backspace")
      await expect.poll(() => source(page)).toBe("Top\n\nWords.\n")
      await expect(refused(page)).toHaveCount(0)
      // The caret is where it was, on a line of its own.
      await page.keyboard.type("New.")
      await expect.poll(() => source(page)).toBe("Top\n\nNew.\n\nWords.\n")
    })
  }

  for (const [name, object] of [["picture", "![p](a.png)"], ["value", "{1 + 1}"]] as const) {
    test(`Backspace after a ${name} in a line, or Delete before it, selects it, and again deletes it`, async ({ page }) => {
      for (const [key, note] of [["Backspace", `Top\n\n${object}after it\n`], ["Delete", `Top\n\nWords${object}\n`]] as const) {
        await load(page, note, "mdx", "Top")
        // Beside the object, whose own text, some of it hidden, comes first in the line.
        const line = blocks(page).nth(1)
        const at = key === "Delete" ? await pointIn(page, line, "Word".length) : await pointIn(page, line, (await line.evaluate((node) => node.textContent!.length)) - "fter it".length)
        await page.mouse.click(at.x, at.y)
        await press(page, key === "Backspace" ? "ArrowLeft" : "ArrowRight")
        await expect(frameOf(page).locator("p .ProseMirror-selectednode")).toHaveCount(0)
        await press(page, key)
        await expect(frameOf(page).locator("p .ProseMirror-selectednode")).toHaveCount(1)
        expect(await source(page)).toBe(note)
        await press(page, key)
        await expect.poll(() => source(page)).toBe(note.replace(object, ""))
        await expect(refused(page)).toHaveCount(0)
        await page.keyboard.type("X")
        await expect.poll(() => source(page)).toBe(note.replace(object, "X"))
      }
    })
  }

  test("Backspace held down in the text under a drawing stops at the drawing", async ({ page }) => {
    const note = `Top\n\n${DRAWING}\n`
    await show(page, note)
    await clickUnder(page)
    await page.keyboard.type("abc")
    await expect.poll(() => source(page)).toContain("abc")
    for (let i = 0; i < 12; i++) await page.keyboard.down("Backspace")
    await page.keyboard.up("Backspace")
    await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
    await expect.poll(() => source(page)).toContain(DRAWING)
    await expect(refused(page)).toHaveCount(0)
  })

  test("a picture among words, and a note's only block, are deleted when selected", async ({ page }) => {
    await show(page, `${TABLE}\n`)
    await frameOf(page).locator(".ProseMirror").press("ArrowDown")
    const box = (await blocks(page).nth(0).boundingBox())!
    await page.mouse.click(box.x - 30, box.y + box.height / 2)
    await expect(blocks(page).nth(0)).toHaveClass(/ProseMirror-selectednode/)
    await press(page, "Delete")
    await expect.poll(() => source(page)).not.toContain("|")
    await page.keyboard.type("New.")
    await expect.poll(async () => (await source(page)).trim()).toBe("New.")
    await expect(refused(page)).toHaveCount(0)
  })

  test("taking out the last word of a line that ends in a space leaves the line to type on, and a selected picture there goes too", async ({ page }) => {
    await show(page, "Words.\n")
    await clickAt(page, "Words.", 5)
    await press(page, "End")
    await press(page, "Shift+Enter")
    await page.keyboard.type("b ")
    await expect.poll(() => source(page)).toContain("b")
    await press(page, "ArrowLeft")
    await press(page, "Backspace")
    await expect.poll(() => source(page)).not.toContain("b")
    await page.keyboard.type("new")
    await expect.poll(() => source(page)).toBe("Words.\\\nnew\n")
    await expect(refused(page)).toHaveCount(0)

    await show(page, "Words\n![A](a.png)\nand more.\n\nOne\n![B](b.png)\n")
    for (const left of ["![B]", "and more."]) {
      const picture = frameOf(page).locator(".ProseMirror [data-fluid-object]").first()
      await picture.click()
      await expect(picture).toHaveClass(/ProseMirror-selectednode/)
      await press(page, "Delete")
      await expect(frameOf(page).locator(".ProseMirror [data-fluid-object]")).toHaveCount(left === "![B]" ? 1 : 0)
      await expect.poll(() => source(page)).not.toContain(left === "![B]" ? "![A]" : "![B]")
      expect(await source(page)).toContain(left)
    }
    await expect(refused(page)).toHaveCount(0)
  })

  test("Select All, then a letter, a paste or Backspace, takes the whole note, with its drawings, tables and code", async ({ page }) => {
    const note = `${DRAWING}\n\n# Plan\n\n${TABLE}\n\n- one\n\n  \`\`\`js\n  a\n  \`\`\`\n\nWords.\n\n${DRAWING}\n`
    const body = frameOf(page).locator(".ProseMirror")
    for (const [how, written] of [["letter", "New note\n"], ["paste", "Pasted\n"], ["Backspace", "Typed after\n"]] as const) {
      await show(page, note)
      await clickAt(page, "Words.", 1)
      await press(page, "ControlOrMeta+a")
      if (how === "letter") await page.keyboard.type("New note")
      else if (how === "paste") await pasteText(body, "Pasted")
      else {
        await press(page, "Backspace")
        await expect.poll(async () => (await source(page)).trim()).toBe("")
        await page.keyboard.type("Typed after")
      }
      await expect.poll(async () => (await source(page)).trim(), { message: how }).toBe(written.trim())
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("after Select All and a click, only the place clicked gets what is typed, even when the click is reported late", async ({ page }) => {
    const note = `First.\n\n${DRAWING}\n\n${TABLE}\n\nLast.\n`
    for (const [key, left] of [["x", "Laxst."], ["Backspace", "Lst."], ["Enter", "La\n\nst."]] as const) {
      await show(page, note)
      await clickAt(page, "First.", 1)
      await press(page, "ControlOrMeta+a")
      const release = await holdSelection(page)
      await clickAt(page, "Last.", 2)
      await press(page, key)
      await release()
      await expect.poll(() => source(page), { message: key }).toBe(note.replace("Last.", left))
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("with a drawing selected, a click elsewhere takes the keys that follow, even when it is reported late", async ({ page }) => {
    const note = `First.\n\n${DRAWING}\n\n- one\n- two\n`
    for (const [key, left] of [["x", "- onxe"], ["Backspace", "- oe"], ["Enter", "- on\n- e"]] as const) {
      await show(page, note)
      await clickAt(page, "First.", 1)
      await press(page, "End")
      await press(page, "ArrowRight")
      await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
      const release = await holdSelection(page)
      await clickAt(page, "one", 2)
      await press(page, key)
      await release()
      await expect.poll(() => source(page), { message: key }).toBe(note.replace("- one", left))
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("a selection over a table and a drawing is deleted, and typing goes on there", async ({ page }) => {
    await show(page, `First line.\n\n${TABLE}\n\n${DRAWING}\n\nLast line.\n`)
    await clickAt(page, "First line.", 1)
    await press(page, "End")
    await press(page, "ArrowLeft", " line.".length)
    // With Shift, a click selects from the caret to where it is.
    await page.keyboard.down("Shift")
    await clickAt(page, "Last line.", 4)
    await page.keyboard.up("Shift")
    await press(page, "Backspace")
    await expect.poll(() => source(page)).toBe("First line.\n")
    await page.keyboard.type("+last")
    await expect.poll(() => source(page)).toBe("First+last line.\n")
    await expect(refused(page)).toHaveCount(0)
  })

  test("of two drawings alike, one goes with the text around it, and the other can be deleted after it", async ({ page }) => {
    await show(page, `First\n\n${DRAWING}\n\nMiddle\n\n${DRAWING}\n\nLast\n`)
    await clickAt(page, "First", 2)
    await page.keyboard.down("Shift")
    await clickAt(page, "Middle", 3)
    await page.keyboard.up("Shift")
    await press(page, "Delete")
    await expect.poll(() => source(page)).toBe(`Fidle\n\n${DRAWING}\n\nLast\n`)
    await clickAt(page, "Last", 2)
    await press(page, "Home")
    await press(page, "Backspace", 2)
    await expect.poll(() => source(page)).toBe("Fidle\n\nLast\n")
    await expect(refused(page)).toHaveCount(0)
  })

  test("a code block in a list or a quote is deleted when selected, with a line to write on in its place", async ({ page }) => {
    for (const [note, below, left, typed] of [
      ["- one\n\n  ```js\n  a\n  ```\n\n  more\n- two\n", "more", "- one\n\n  more\n- two\n", "- one\n\n  New\n\n  more\n- two\n"],
      ["> before\n>\n> ```js\n> a\n> ```\n>\n> after\n", "after", "> before\n>\n> after\n", "> before\n>\n> New\n>\n> after\n"],
    ]) {
      await show(page, note)
      await clickAt(page, below, 1)
      await press(page, "Home")
      await press(page, "Backspace", 2)
      await expect.poll(() => source(page)).toBe(left)
      await page.keyboard.type("New")
      await expect.poll(() => source(page)).toBe(typed)
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("ticking a task while writing leaves the caret where it was, and the keyboard with it", async ({ page }) => {
    await show(page, "- [ ] one\n- [ ] two\n\nWords.\n")
    const box = (name: string) => frameOf(page).getByRole("checkbox", { name })
    await clickAt(page, "Words.", 1)
    await press(page, "End")
    await page.keyboard.type(" A")
    await box("one").click()
    await page.keyboard.type("B")
    await expect.poll(() => source(page)).toBe("- [x] one\n- [ ] two\n\nWords. AB\n")
    // Beside the box, where its label takes the click.
    const place = (await box("two").locator("xpath=..").boundingBox())!
    await page.mouse.click(place.x + 1, place.y + 1)
    await page.keyboard.type("C")
    await expect.poll(() => source(page)).toBe("- [x] one\n- [x] two\n\nWords. ABC\n")
    // From the keyboard, the box has it, and undo works there.
    await box("one").focus()
    await page.keyboard.press("Space")
    await expect.poll(() => source(page)).toBe("- [ ] one\n- [x] two\n\nWords. ABC\n")
    await expect(box("one")).toBeFocused()
    await expect(refused(page)).toHaveCount(0)
  })

  test("text pasted, or put in without a key, goes on a line after a selected table, drawing or divider", async ({ page }) => {
    for (const object of [TABLE, DRAWING, "***"])
      for (const how of ["paste", "insert"]) {
        await load(page, `Top\n\n${object}\n\nEnd\n`, "mdx", "End")
        const box = (await blocks(page).nth(1).boundingBox())!
        await page.mouse.click(box.x - 30, box.y + box.height / 2)
        await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
        if (how === "paste") await pasteText(frameOf(page).locator(".ProseMirror"), "Added words")
        else await page.keyboard.insertText("\u{1f642} Added words")
        await expect.poll(() => source(page)).toBe(`Top\n\n${object}\n\n${how === "paste" ? "" : "\u{1f642} "}Added words\n\nEnd\n`)
        await page.keyboard.type(" more")
        await expect.poll(() => source(page)).toContain("Added words more\n")
        await expect(refused(page)).toHaveCount(0)
      }
  })

  test("a list in a quote left with Enter twice ends there, whatever is done next", async ({ page }) => {
    const note = "Top\n\n> - in quote\n> - more\n"
    await load(page, note, "mdx", "more")
    await clickAt(page, "more", 2)
    await press(page, "End")
    await press(page, "Enter")
    await expect(frameOf(page).locator("li")).toHaveCount(3)
    await press(page, "Enter")
    await expect(frameOf(page).locator("li")).toHaveCount(2)
    await clickAt(page, "Top", 1)
    await expect(frameOf(page).locator("li")).toHaveCount(2)
    await expect.poll(async () => (await source(page)).trimEnd()).toBe(note.trimEnd())
    await expect(refused(page)).toHaveCount(0)
  })

  test("typing at once after a table's cell or a code block goes where the click was", async ({ page }) => {
    // A long note takes a moment to check: the letters are typed meanwhile.
    const rest = Array.from({ length: 1500 }, (_, i) => `Paragraph ${i} with some words, **bold** ones and [a link](https://example.com/${i}).`).join("\n\n")
    for (const object of ["cell", "code"] as const) {
      await load(page, `Top\n\n${TABLE}\n\n\`\`\`js\nlet a = 1\n\`\`\`\n\nEnd\n\n${rest}\n`, "mdx", "Top")
      await expect(frameOf(page).getByRole("button", { name: "Edit code" })).toBeVisible()
      if (object === "cell") await inCell(page, 0)
      else {
        await frameOf(page).getByRole("button", { name: "Edit code" }).click()
        await expect(codeEditor(page)).toBeFocused()
      }
      await page.keyboard.type("X")
      const mark = await revision(page)
      await clickAt(page, "Top", 1)
      await page.keyboard.type("Mine")
      await accepted(page, mark)
      await expect.poll(() => source(page)).toMatch(/^TMineop\n/)
      expect(await source(page)).toContain(object === "cell" ? "| oneX | two |" : "Xlet a = 1")
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("typing at once on a new line after a table's cell goes there", async ({ page }) => {
    for (let i = 0; i < 4; i++) {
      await show(page, `Top\n\n${TABLE}\n`)
      await inCell(page, 0)
      await page.keyboard.type("X")
      await clickUnder(page)
      await page.keyboard.type("Mine")
      await expect.poll(() => source(page)).toBe(`Top\n\n${TABLE.replace("one", "oneX")}\n\nMine\n`)
      await expect(refused(page)).toHaveCount(0)
    }
  })
})

test.describe("in the app", () => {
  test.describe.configure({ timeout: 90_000 })
  // In WebKit, requests pass the fake server by once a service worker has the page.
  test.use({ serviceWorkers: "block" })

  async function open(page: Page, note: string) {
    const fake = await fakeSupabase(page), id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Notes")
    await remote.saveFiles(id, crypto.randomUUID(), [
      { op: "put", path: "a.mdx", content: note },
      { op: "put", path: "a.excalidraw", content: '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}' },
    ])
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
    await showView(page, "Rendered")
    await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
    return {
      /** An agent, or another device, saves the note. */
      elsewhere: async (text: string) => {
        await fake.agentChanges.save(person.id, id, "a.mdx", text)
        fake.signal(id, fake.server.projects.get(id)!.revision)
      },
      saved: async () => {
        await press(page, "ControlOrMeta+s")
        return fake.server.content(id, "a.mdx")
      },
    }
  }

  for (const [name, note, line, changed, written] of [
    ["under a table that ends the note", `Top\n\n${TABLE}\n`, "under", `Top changed\n\n${TABLE}\n`, `Top changed\n\n${TABLE}\n\nMine\n`],
    ["under a drawing, with text added at the end", `Top\n\n${DRAWING}\n`, "under", `Top changed\n\n${DRAWING}\n\nAdded.\n`, `Top changed\n\n${DRAWING}\n\nMine\n\nAdded.\n`],
    ["between two tables", `Top\n\n${TABLE}\n\n***\n\n${TABLE}\n\nEnd\n`, "after 1", `Top changed\n\n${TABLE}\n\n***\n\n${TABLE}\n\nEnd\n`, `Top changed\n\n${TABLE}\n\nMine\n\n***\n\n${TABLE}\n\nEnd\n`],
    ["at the end of a quote", "Top\n\n> said\n\nEnd\n", "quote", "Top changed\n\n> said\n\nEnd\n", "Top changed\n\n> said\n>\n> Mine\n\nEnd\n"],
  ] as const) {
    test(`a line open ${name} stays open when a save arrives from elsewhere, and what is typed goes on it`, line === "under" ? { tag: "@mobile-parity" } : {}, async ({ page }) => {
      const { elsewhere, saved } = await open(page, note)
      if (line === "under") await clickUnder(page)
      else if (line === "quote") {
        await clickAt(page, "said", 2)
        await press(page, "End")
        await press(page, "Enter")
      } else {
        const box = (await blocks(page).nth(1).boundingBox())!, next = (await blocks(page).nth(2).boundingBox())!
        await page.mouse.click(box.x + 200, (box.y + box.height + next.y) / 2)
      }
      await expect.poll(async () => (await selection(page)).focus).toEqual({ paragraph: "", offset: 0 })
      await elsewhere(changed)
      await expect(frameOf(page).getByText("Top changed")).toBeVisible()
      await expect.poll(async () => (await selection(page)).focus).toEqual({ paragraph: "", offset: 0 })
      await page.keyboard.type("Mine")
      await expect(frameOf(page).getByText("Mine", { exact: true })).toBeVisible()
      await expect.poll(saved).toBe(written)
      await expect(refused(page)).toHaveCount(0)
    })
  }

  test("undo and redo in a table's cell step through the note's history, and the keyboard stays in the cell", async ({ page }) => {
    const note = `Top\n\n${TABLE}\n\nEnd\n`
    const { saved } = await open(page, note)
    await inCell(page, 0)
    await page.keyboard.type("X")
    await pause(page)
    await expect(cells(page).first()).toHaveText("oneX")
    await press(page, "ControlOrMeta+z")
    await expect(cells(page).first()).toHaveText("one")
    await expect(cells(page).first().locator("[contenteditable]")).toBeFocused()
    await press(page, "ControlOrMeta+Shift+z")
    await expect(cells(page).first()).toHaveText("oneX")
    await page.keyboard.type("Y")
    await expect.poll(saved).toBe(note.replace("one", "oneXY"))
    // What an undo from a cell takes back in another place shows there.
    await clickAt(page, "End", 1)
    await press(page, "End")
    await page.keyboard.type(" more")
    await expect.poll(saved).toBe(note.replace("one", "oneXY").replace("End", "End more"))
    await inCell(page, 1)
    await press(page, "ControlOrMeta+z")
    await expect.poll(saved).toBe(note.replace("one", "oneXY"))
    await expect(refused(page)).toHaveCount(0)
  })

  test("a deleted drawing comes back with undo", async ({ page }) => {
    const note = `Top\n\n${DRAWING}\n\nWords.\n`
    const { saved } = await open(page, note)
    await clickAt(page, "Words.", 1)
    await press(page, "Home")
    await press(page, "Backspace", 2)
    await expect.poll(saved).toBe("Top\n\nWords.\n")
    await press(page, "ControlOrMeta+z")
    await expect.poll(saved).toBe(note)
    await expect(blocks(page)).toHaveCount(3)
    await expect(refused(page)).toHaveCount(0)
  })

  test("a whole note typed over, with a table and two drawings alike in it, comes back with one undo", async ({ page }) => {
    const note = `Top\n\n${DRAWING}\n\n${TABLE}\n\n${DRAWING}\n\nWords.\n`
    const { saved } = await open(page, note)
    await clickAt(page, "Words.", 1)
    await press(page, "ControlOrMeta+a")
    await page.keyboard.type("New")
    await expect.poll(async () => (await saved())?.trim()).toBe("New")
    await press(page, "ControlOrMeta+z")
    await expect.poll(saved).toBe(note)
    await expect(blocks(page)).toHaveCount(5)
    await expect(refused(page)).toHaveCount(0)
  })

  test("text that arrives in an empty note goes above what the person there is about to type", async ({ page }) => {
    const { elsewhere, saved } = await open(page, "")
    await clickUnder(page)
    await expect(frameOf(page).locator(".ProseMirror")).toBeFocused()
    await elsewhere("Theirs.\n")
    await expect(frameOf(page).getByText("Theirs.")).toBeVisible()
    await page.keyboard.type("Mine")
    await expect.poll(saved).toBe("Theirs.\n\nMine\n")
    await expect(refused(page)).toHaveCount(0)
  })

  test("letters typed just as a save arrives from elsewhere all go on the open line", async ({ page }) => {
    const { elsewhere, saved } = await open(page, `Top\n\n${TABLE}\n`)
    await clickUnder(page)
    await expect.poll(async () => (await selection(page)).focus).toEqual({ paragraph: "", offset: 0 })
    const arrives = elsewhere(`Top changed\n\n${TABLE}\n`)
    await arrives
    await expect(frameOf(page).getByText("Top changed")).toBeVisible()
    await page.keyboard.type("Mine all of it")
    await expect.poll(saved).toBe(`Top changed\n\n${TABLE}\n\nMine all of it\n`)
    await expect(refused(page)).toHaveCount(0)
  })
})
