import { expect, test, type Locator, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { accepted, clickAt, frameOf, load, openHarness, point, press, revision, selection, source } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Click to write: a click or tap on blank space in the rendered note puts the
// caret where text can go, on a new line where there is none. The note does
// not change until text is typed there. And the keys beside empty lines,
// drawings, tables and dividers: each does something, and loses no text.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })

const FRAME = 'iframe[title="Isolated document preview"]'
const SOMEONE_ELSE = "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f"
const TABLE = "| a | b |\n| - | - |\n| one | two |"
const DRAWING = '<Drawing src="a.excalidraw" />'
const blocks = (page: Page) => frameOf(page).locator(".ProseMirror > *")
const emptyLines = (page: Page) => frameOf(page).locator(".ProseMirror > p").filter({ hasText: /^$/ })
const refused = (page: Page) => page.getByText(/^Edit not applied:/)

/** Load a note that may have no text to wait for. */
async function show(page: Page, text: string) {
  await page.evaluate((text) => window.renderedHarness.load(text, "mdx"), text)
  await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
  await expect.poll(() => source(page)).toBe(text)
}
/** Blank space under the note, above the phone's centered Insert block button. */
async function underNote(page: Page) {
  const frame = (await page.locator(FRAME).boundingBox())!
  return { x: frame.x + frame.width / 2, y: frame.y + frame.height - 96 }
}
async function clickUnder(page: Page) {
  const { x, y } = await underNote(page)
  await page.mouse.click(x, y)
}
/** A place `right` of an element, at half its height. */
async function beside(target: Locator, right: number) {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width + right, y: box.y + box.height / 2 }
}
/** Press as a hand does: the button is down for a while, and the pointer can move, to `to`, before it is up. */
async function hold(page: Page, at: { x: number; y: number }, to = at) {
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.waitForTimeout(100)
  if (to !== at) await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
}
/** The caret is on an empty line, block `index` of the note. */
async function onEmptyLine(page: Page, index: number) {
  await expect(blocks(page).nth(index)).toHaveText("")
  await expect.poll(async () => (await selection(page)).focus).toEqual({ paragraph: "", offset: 0 })
  await expect(frameOf(page).locator(".ProseMirror")).toBeFocused()
}

test.describe("in a note", () => {
  test.beforeEach(async ({ page }) => { await openHarness(page) })

  for (const [name, last] of [
    ["a drawing", DRAWING],
    ["a table", TABLE],
    ["a code block", "```js\nlet a = 1\n```"],
    ["a divider", "***"],
    ["a component", '<Alert title="Note">Careful.</Alert>'],
    ["a picture", "![A photo](photo.png)"],
    ["a list", "- one\n- two"],
    ["a quote", "> said"],
    ["code the note does not show", `${DRAWING}\n\nexport const a = 1`],
  ] as const) {
    test(`a click under ${name} that ends the note opens a line, which the note has once text is typed on it`, async ({ page }) => {
      const note = `${last}\n`
      await show(page, note)
      const count = await blocks(page).count()
      await clickUnder(page)
      await expect(blocks(page)).toHaveCount(count + 1)
      await onEmptyLine(page, count)
      expect(await source(page)).toBe(note)
      await page.keyboard.type("Typed here.")
      await expect.poll(() => source(page)).toBe(`${note}\nTyped here.\n`)
      await expect(refused(page)).toHaveCount(0)
    })
  }

  test("a held line between quoted paragraphs stays in the quote across a save", async ({ page }) => {
    const text = "> First.\n>\n> Second.\n\nEnd.\n"
    await show(page, text)
    await clickAt(page, "First.", 5)
    await press(page, "End")
    await press(page, "Enter")
    const quote = frameOf(page).locator(".ProseMirror blockquote")
    await expect(quote.locator("p")).toHaveCount(3)
    await page.evaluate(text => window.renderedHarness.edit(text), text.replace("End.", "New end."))
    await expect(frameOf(page).getByText("New end.")).toBeVisible()
    await page.keyboard.type("Mine")
    await expect(quote.locator("p")).toHaveText(["First.", "Mine", "Second."])
    await expect.poll(() => source(page)).toContain("> Mine")
  })

  test("a held line above the first drawing stays above it when text arrives below", async ({ page }) => {
    const text = DRAWING + '\n\n<Drawing src="b.excalidraw" />\n'
    await show(page, text)
    const top = (await blocks(page).first().boundingBox())!
    await page.mouse.click(top.x + 300, top.y - 10)
    await onEmptyLine(page, 0)
    const edited = text.replace("\n\n", "\n\nNew words.\n\n")
    await page.evaluate(text => window.renderedHarness.edit(text), edited)
    await expect(frameOf(page).getByText("New words.")).toBeVisible()
    await page.keyboard.type("First.")
    await expect.poll(() => source(page)).toBe("First.\n\n" + edited)
  })

  test("closing the first of two identical code blocks keeps the edited block selected", async ({ page }) => {
    const code = "```js\nlet x = 1\n```"
    await show(page, code + "\n\n" + code + "\n")
    await frameOf(page).getByRole("button", { name: "Edit code" }).first().click()
    await frameOf(page).locator("textarea.document-code-editor").evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(field.value.length, field.value.length))
    await page.keyboard.type("0")
    await page.keyboard.press("Escape")
    await expect.poll(() => source(page)).toContain("let x = 10")
    await expect(frameOf(page).locator(".document-code pre").first()).toHaveText("let x = 10")
    await expect(blocks(page).first()).toHaveClass(/ProseMirror-selectednode/)
    await page.keyboard.press("Backspace")
    await expect.poll(() => source(page)).toBe(code + "\n")
  })

  test("a click between two drawings, over the first or beside one goes where text can go", async ({ page }) => {
    const note = `${DRAWING}\n\n<Drawing src="b.excalidraw" />\n\nWords.\n`
    await show(page, note)
    const top = (await blocks(page).nth(0).boundingBox())!, next = (await blocks(page).nth(1).boundingBox())!
    await page.mouse.click(top.x + 300, (top.y + top.height + next.y) / 2)
    await onEmptyLine(page, 1)
    await page.keyboard.press("Escape")
    await expect(blocks(page)).toHaveCount(3)
    await page.mouse.click(top.x + 300, top.y - 10)
    await onEmptyLine(page, 0)
    await page.keyboard.type("First.")
    await expect.poll(() => source(page)).toBe(`First.\n\n${note}`)
    // Beside a drawing: the drawing. What is typed goes on a line after it.
    const drawing = (await blocks(page).nth(2).boundingBox())!
    await page.mouse.click(drawing.x - 60, drawing.y + drawing.height / 2)
    await expect(blocks(page).nth(2)).toHaveClass(/ProseMirror-selectednode/)
    await page.keyboard.type("After.")
    await expect.poll(() => source(page)).toBe(`First.\n\n${note.replace("\n\nWords.", "\n\nAfter.\n\nWords.")}`)
    await expect(refused(page)).toHaveCount(0)
  })

  test("a line left without text goes, and the note was never changed", async ({ page }) => {
    const note = `Intro words.\n\n${TABLE}\n`
    const mark = await load(page, note, "mdx", "Intro words.")
    for (const leave of [
      () => clickAt(page, "Intro words.", 3),
      () => page.keyboard.press("Escape"),
      () => page.keyboard.press("Backspace"),
      () => page.keyboard.press("ArrowUp"),
      () => frameOf(page).locator("body").evaluate(() => (document.activeElement as HTMLElement).blur()).then(() => clickAt(page, "Intro words.", 3)),
    ]) {
      await clickUnder(page)
      await expect(blocks(page)).toHaveCount(3)
      // A second click there uses the line that is open.
      await clickUnder(page)
      await expect(blocks(page)).toHaveCount(3)
      await leave()
      await expect(blocks(page)).toHaveCount(2)
    }
    expect(await source(page)).toBe(note)
    expect(await revision(page)).toEqual(mark)
  })

  test("a drag, a shift-click, a right-click and a click that closes the block menu open no line", async ({ page }) => {
    const note = `Intro words.\n\n${TABLE}\n`
    await load(page, note, "mdx", "Intro words.")
    const under = await underNote(page)
    const words = (await blocks(page).nth(0).boundingBox())!
    await page.mouse.move(words.x + 5, words.y + 10)
    await page.mouse.down()
    // Small steps: Firefox extends a drag only to the places it passes in the text.
    await page.mouse.move(under.x, under.y, { steps: 25 })
    await page.mouse.up()
    expect((await selection(page)).collapsed).toBe(false)
    await expect(blocks(page)).toHaveCount(2)
    await clickAt(page, "Intro words.", 3)
    await page.keyboard.down("Shift")
    await clickUnder(page)
    await page.keyboard.up("Shift")
    await expect(blocks(page)).toHaveCount(2)
    await page.mouse.click(under.x, under.y, { button: "right" })
    const menu = frameOf(page).getByRole("menu", { name: "Insert block" })
    await expect(menu).toBeVisible()
    await expect(blocks(page)).toHaveCount(2)
    await page.mouse.click(under.x - 260, under.y)
    await expect(menu).toBeHidden()
    await expect(blocks(page)).toHaveCount(2)
    // With the menu gone, the next one is a click to write.
    await clickUnder(page)
    await onEmptyLine(page, 2)
    expect(await source(page)).toBe(note)
  })

  test("a drag into a table keeps its selection when the browser is slow to report it", async ({ page }) => {
    await load(page, `Intro words.\n\n${TABLE}\n`, "mdx", "Intro words.")
    const under = await underNote(page)
    const words = (await blocks(page).nth(0).boundingBox())!
    // A busy browser: the check ProseMirror makes 20 ms after the press runs
    // once the drag is over the table, and only then is the selection reported.
    await frameOf(page).locator("body").evaluate(() => {
      const timer = window.setTimeout
      window.setTimeout = ((run: () => void, ms?: number) => timer(run, ms === 20 ? 500 : ms)) as typeof window.setTimeout
      const hold = (event: Event) => event.stopImmediatePropagation()
      window.addEventListener("selectionchange", hold, true)
      window.addEventListener("pointerdown", () => timer(() => {
        window.removeEventListener("selectionchange", hold, true)
        document.dispatchEvent(new Event("selectionchange"))
      }, 700), { once: true })
    })
    await page.mouse.move(words.x + 5, words.y + 10)
    await page.mouse.down()
    await page.mouse.move(under.x, under.y, { steps: 25 })
    await page.waitForTimeout(900)
    await page.mouse.up()
    await page.waitForTimeout(200)
    expect((await selection(page)).collapsed).toBe(false)
    await expect(blocks(page)).toHaveCount(2)
  })

  for (const [typed, written] of [
    ["## Plan", "## Plan"],
    ["- one", "- one"],
    ["1. one", "1. one"],
    ["1) one", "1) one"],
    ["> said", "> said"],
    ["- [ ] do", "- [ ] do"],
    ["[ ] do", "- [ ] do"],
    ["[] do", "- [ ] do"],
    ["[x] done", "- [x] done"],
    ["> [ ] do", "> - [ ] do"],
  ] as const) {
    test(`"${typed}" typed on the new line is Markdown`, async ({ page }) => {
      await show(page, `${TABLE}\n`)
      await clickUnder(page)
      await page.keyboard.type(typed)
      await expect.poll(() => source(page)).toBe(`${TABLE}\n\n${written}\n`)
      await expect(refused(page)).toHaveCount(0)
    })
  }

  test("marks typed in front of a heading's words, or on a heading with none, set its level", async ({ page }) => {
    const heading = (level: number) => frameOf(page).getByRole("heading", { level })
    await load(page, "# Plan *now* or not\n\nBody.\n", "mdx", "Body.")
    await heading(1).click()
    await press(page, "Home")
    await page.keyboard.type("### ")
    await expect(heading(3)).toHaveText("Plan now or not")
    await page.keyboard.type("The ")
    await expect.poll(() => source(page)).toBe("### The Plan *now* or not\n\nBody.\n")
    // Marks further on are text.
    await press(page, "End")
    await page.keyboard.type(" # 1")
    await expect.poll(() => source(page)).toMatch(/^### The Plan \*now\* or not \\?# 1\n/)
    await show(page, `${TABLE}\n`)
    await clickUnder(page)
    await page.keyboard.type("# ## Later")
    await expect.poll(() => source(page)).toBe(`${TABLE}\n\n## Later\n`)
    await expect(refused(page)).toHaveCount(0)
  })

  test("Enter after a heading goes to the empty line under it", async ({ page }) => {
    const note = "# Title\n\n\n\nBody.\n"
    await load(page, note, "mdx", "Body.")
    await frameOf(page).getByRole("heading", { name: "Title" }).click()
    await press(page, "End")
    await press(page, "Enter")
    await onEmptyLine(page, 1)
    await expect(blocks(page)).toHaveCount(3)
    await page.keyboard.type("Words.")
    await expect.poll(() => source(page)).toBe("# Title\n\nWords.\n\nBody.\n")
  })

  test("a paragraph the source wraps takes words at either end of a line, and Enter at its end", async ({ page }) => {
    const note = "First line\nsecond line.\n\nEnd.\n"
    for (const [steps, written] of [
      [["ArrowUp", "End", " and", " more"], "First line and more\nsecond line.\n\nEnd.\n"],
      [["ArrowUp", "End", "Enter", "new"], "First line\n\nnewsecond line.\n\nEnd.\n"],
      [["Home", " ", "new"], "First line\nnewsecond line.\n\nEnd.\n"],
      // Taking out all of the last line's words, or the first's, leaves its line to write on.
      [["End", ..."<".repeat("second line.".length), "new last"], "First line\nnew last\n\nEnd.\n"],
      [["ArrowUp", "End", ..."<".repeat("First line".length), "new first"], "new first\nsecond line.\n\nEnd.\n"],
      [["ArrowUp", "Home", "# "], "# First line second line.\n\nEnd.\n"],
    ] as const) {
      await load(page, note, "mdx", "second line.")
      await clickAt(page, "First line", note.indexOf("cond line"))
      for (const step of steps) {
        if (["ArrowUp", "End", "Home", "Enter"].includes(step)) await press(page, step)
        else if (step === "<") await press(page, "Backspace")
        else await page.keyboard.type(step, { delay: 30 })
      }
      await expect.poll(() => source(page)).toBe(written)
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("a list typed after a nested one, on its item or in a quote, is written", async ({ page }) => {
    for (const [note, text, keys, typed, written] of [
      ["- one\n  - deep\n", "deep", 2, "- more", /^- one\n {2}- deep\n {2}- more\n$/],
      ["1. one\n   - deep\n", "deep", 2, "- more", /^1\. one\n {3}- deep\n {3}- more\n$/],
      ["- one\n  1. deep\n", "deep", 2, "1. more", /^- one\n {2}1\. deep\n {2}2\. more\n$/],
      ["1. one\n2. two\n3. three\n", "one", 2, "1. more", /^1\. one\n2\. more\n3\. two\n4\. three\n$/],
      ["> - one\n", "one", 2, "- more", /^> - one\n> - more\n$/],
      ["> One.\n>\n> Two.\n", "One.", 1, "- more", /^> One\.\n> ?\n> - more\n> ?\n> Two\.\n$/],
    ] as const) {
      await load(page, note, "mdx", text)
      await clickAt(page, text, 1)
      await press(page, "End")
      await press(page, "Enter", keys)
      await page.keyboard.type(typed)
      await expect.poll(() => source(page)).toMatch(written)
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("bold and italics turned on before a space, and off after punctuation, keep every letter", async ({ page }) => {
    for (const [typed, written] of [
      [["ControlOrMeta+b", " bold words", "ControlOrMeta+b", " end"], "Hello **bold words** end\n"],
      [[" ", "ControlOrMeta+b", "bold ", "ControlOrMeta+b", "plain"], "Hello **bold** plain\n"],
      [[" ", "ControlOrMeta+b", "bold?", "ControlOrMeta+b", "plain"], "Hello **bold?**&#112;lain\n"],
      [[" ", "ControlOrMeta+i", "(it)", "ControlOrMeta+i", ", plain"], "Hello *(it)*, plain\n"],
    ] as const) {
      await load(page, "Hello\n", "mdx", "Hello")
      await clickAt(page, "Hello", 2)
      await press(page, "End")
      for (const keys of typed) {
        if (keys.startsWith("ControlOrMeta")) await press(page, keys)
        else await page.keyboard.type(keys)
      }
      await expect.poll(() => source(page)).toBe(written)
      await expect(refused(page)).toHaveCount(0)
    }
  })

  test("Enter leaves a quote from an empty line at its end", async ({ page }) => {
    const note = "> said\n"
    await load(page, note, "mdx", "said")
    await clickAt(page, "said", 1)
    await press(page, "End")
    await press(page, "Enter")
    await expect(frameOf(page).locator("blockquote > p")).toHaveText(["said", ""])
    expect(await source(page)).toBe(note)
    await press(page, "Enter")
    await expect(frameOf(page).locator("blockquote > p")).toHaveText(["said"])
    await page.keyboard.type("After.")
    // As after any Enter at the end of a note, its last line break is still there.
    await expect.poll(() => source(page)).toBe("> said\n\nAfter.\n")
    await expect(refused(page)).toHaveCount(0)
  })

  test("Backspace after a drawing selects it, and the text of a paragraph beside an empty line can be deleted", async ({ page }) => {
    await load(page, `${DRAWING}\n\nWords.\n\n\n\nMore.\n`, "mdx", "Words.")
    await clickAt(page, "Words.", 1)
    await press(page, "Home")
    await press(page, "Backspace")
    await expect(blocks(page).nth(0)).toHaveClass(/ProseMirror-selectednode/)
    const mark = await revision(page)
    await clickAt(page, "Words.", 1)
    await press(page, "Shift+End")
    await press(page, "Shift+Home")
    await clickAt(page, "Words.", 1)
    await page.mouse.click((await blocks(page).nth(1).boundingBox())!.x + 10, (await blocks(page).nth(1).boundingBox())!.y + 10, { clickCount: 3 })
    await press(page, "Backspace")
    await accepted(page, mark)
    await expect.poll(() => source(page)).not.toContain("Words.")
    await page.keyboard.type("New.")
    await expect.poll(() => source(page)).toBe(`${DRAWING}\n\nNew.\n\n\n\nMore.\n`)
    await expect(refused(page)).toHaveCount(0)
  })

  test("three slow clicks, or four quick ones, select one line's text and nothing of the next", async ({ page }) => {
    await load(page, "One.\n\nTwo words.\n\nThree.\n", "md", "Two words.")
    const at = await point(page, "Two words.", 1)
    await page.mouse.move(at.x, at.y)
    // As where the system waits longer than ProseMirror does for the next click.
    for (const clickCount of [1, 2, 3]) {
      if (clickCount > 1) await page.waitForTimeout(600)
      await page.mouse.down({ clickCount })
      await page.mouse.up({ clickCount })
    }
    await page.keyboard.type("Slow.")
    await expect.poll(() => source(page)).toBe("One.\n\nSlow.\n\nThree.\n")
    await page.mouse.click(at.x, at.y, { clickCount: 4 })
    await press(page, "Backspace")
    await expect.poll(() => source(page)).not.toContain("Slow.")
    await page.keyboard.type("Quick.")
    await expect.poll(() => source(page)).toBe("One.\n\nQuick.\n\nThree.\n")
    await expect(refused(page)).toHaveCount(0)
  })

  test("a click anywhere in a table's cell is for its text, and an emptied cell stays one to write in", async ({ page }) => {
    const table = (cell: string) => `Words.\n\n| Name | Role |\n| ---- | ---- |\n| ${cell} | x    |\n|      | y    |\n`
    const note = table("Ann ")
    await show(page, note)
    const cells = frameOf(page).locator("td")
    // Beside the text, not on it.
    const box = (await cells.first().boundingBox())!
    await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2)
    await page.keyboard.type("a")
    await expect.poll(() => source(page)).toBe(table("Anna "))
    // All of it deleted, a pause long enough to save that, then a new name.
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.press("Backspace")
    await expect.poll(() => source(page)).toBe(table(" "))
    await expect(cells.first()).toHaveText("")
    await page.keyboard.type("Bo")
    await expect.poll(() => source(page)).toBe(table("Bo "))
    // A cell that was empty all along.
    await cells.nth(2).click()
    await page.keyboard.type("Cy")
    await expect.poll(() => source(page)).toBe(table("Bo ").replace("|      |", "| Cy     |"))
    await expect(refused(page)).toHaveCount(0)
  })

  test("a click beside a component's number puts the caret in its field, and the note goes on taking text", async ({ page }) => {
    await show(page, "One\n\n<Counter initial={7} />\n\nEnd\n")
    const counter = frameOf(page).locator(".ProseMirror > [data-fluid-object]"), field = counter.locator("input")
    for (const [index, side] of (["middle", "right"] as const).entries()) {
      const box = (await counter.boundingBox())!, at = (await field.boundingBox())!
      await page.mouse.click(side === "middle" ? box.x + box.width / 2 : box.x + box.width - 20, at.y + at.height / 2)
      await expect(field).toBeFocused()
      await page.keyboard.type("5")
      await expect(field).toHaveValue(`7${"5".repeat(index + 1)}`)
      await page.waitForTimeout(600)
    }
    await clickAt(page, "End", 2)
    await page.keyboard.type("x")
    await expect.poll(() => source(page)).toBe("One\n\n<Counter initial={755} />\n\nEnxd\n")
    await expect(page.getByText(/^Preview failed/)).toHaveCount(0)
  })

  test("a slow press beside a component's text gives it the caret, also right after typing in the component", async ({ page }) => {
    // The press takes the keyboard out of the field, which sends its text: the
    // component is then made anew before the button is up.
    const counter = "One\n\n<Counter initial={7} />\n\nEnd\n"
    const field = (name: string) => frameOf(page).getByRole("textbox", { name, exact: true })
    await show(page, counter)
    for (const [index, typed] of ["1", "2", "3"].entries()) {
      await hold(page, await beside(field("initial"), 40))
      await page.keyboard.type(typed)
      await expect(field("initial")).toHaveValue("7123".slice(0, index + 2))
      await page.waitForTimeout(400)
    }
    await clickAt(page, "End", 2)
    await expect.poll(() => source(page)).toBe(counter.replace("7", "7123"))
    // Beside another field, or another text, of the same component.
    await show(page, counter.replace("{7}", "{7} step={2}"))
    await field("initial").click()
    await press(page, "End")
    await page.keyboard.type("1")
    await hold(page, await beside(field("step"), 40))
    await page.keyboard.type("5")
    await clickAt(page, "End", 2)
    await expect.poll(() => source(page)).toBe(counter.replace("{7}", "{71} step={25}"))
    const callout = 'One\n\n<Callout tone="info" title="Heading">Body</Callout>\n\nEnd\n'
    await show(page, callout)
    await frameOf(page).locator(".callout-block").hover()
    await field("title").click()
    await press(page, "End")
    await page.keyboard.type(" one")
    await hold(page, await beside(field("Edit component text"), 60))
    await page.keyboard.type(" two")
    await clickAt(page, "End", 2)
    await expect.poll(() => source(page)).toBe(callout.replace("Heading", "Heading one").replace("Body", "Body two"))
    // A table is made anew with the text of its cells.
    await show(page, `One\n\n${TABLE}\n\nEnd\n`)
    for (const [index, typed] of [[0, "x"], [0, "y"], [1, "z"]] as const) {
      await hold(page, await beside(frameOf(page).locator("td").nth(index), -5))
      await page.keyboard.type(typed)
    }
    await clickAt(page, "End", 2)
    await expect.poll(() => source(page)).toBe(`One\n\n${TABLE.replace("one | two", "onexy | twoz")}\n\nEnd\n`)
    await expect(refused(page)).toHaveCount(0)
  })

  test("a double-click beside a component's text, or a press there that moves, gives it the caret", async ({ page }) => {
    const note = `One\n\n<Counter initial={7} />\n\n<Callout tone="info" title="Heading">Body words</Callout>\n\n${TABLE}\n\nEnd\n`
    await show(page, note)
    const number = frameOf(page).getByRole("textbox", { name: "initial" }), body = frameOf(page).getByRole("textbox", { name: "Edit component text" })
    const { x, y } = await beside(number, 40)
    await page.mouse.dblclick(x, y)
    await page.keyboard.type("1")
    await expect(number).toHaveValue("71")
    for (const [right, value] of [[8, "712"], [20, "7123"], [60, "71234"]] as const) {
      const at = await beside(number, 40)
      await hold(page, at, { x: at.x + right, y: at.y + 2 })
      await page.keyboard.type(value.at(-1)!)
      await expect(number).toHaveValue(value)
    }
    // In a component that is selected, a press that slips is a short drag of it to the browser.
    const counter = (await frameOf(page).locator(".ProseMirror > [data-fluid-object]").first().boundingBox())!
    await page.mouse.click(counter.x - 24, counter.y + counter.height / 2)
    const at = await beside(number, 40)
    await hold(page, at, { x: at.x + 7, y: at.y })
    await page.keyboard.type("5")
    await expect(number).toHaveValue("712345")
    const words = await beside(body, 60)
    await hold(page, words, { x: words.x + 8, y: words.y })
    await page.keyboard.type(" on")
    await expect(body).toHaveText("Body words on")
    // Drawn over the text, it is selected. Drawn to the next cell, the first one's text still has the caret.
    const cell = frameOf(page).locator("td").first(), blank = await beside(cell, -5)
    await hold(page, blank, { x: (await cell.boundingBox())!.x + 2, y: blank.y })
    await page.keyboard.type("new")
    await expect(cell).toHaveText("new")
    await hold(page, await beside(cell, -5), await beside(cell, 30))
    await page.keyboard.type("er")
    await expect(cell).toHaveText("newer")
    await clickAt(page, "End", 2)
    await expect.poll(() => source(page)).toBe(note.replace("{7}", "{712345}").replace("words", "words on").replace("| one", "| newer"))
    await expect(refused(page)).toHaveCount(0)
  })

  test("a click on the bar of a code block selects the block, and what is typed goes on a line after it", async ({ page }) => {
    const note = "Words.\n\n```js\nlet a = 1\n```\n\nMore.\n"
    await load(page, note, "mdx", "More.")
    await clickAt(page, "Words.", 2)
    await frameOf(page).locator(".document-code-label").click()
    await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
    await page.keyboard.type("After.")
    await expect.poll(() => source(page)).toBe(note.replace("More.", "After.\n\nMore."))
    await expect(refused(page)).toHaveCount(0)
  })

  test("a click right of a callout's options selects the callout, and opens no line above it", async ({ page }) => {
    const note = 'Words.\n\n<Callout tone="info" title="Heading">Body</Callout>\n\nMore.\n'
    await load(page, note, "mdx", "More.")
    // The options are half over the callout's top edge, and their middle is in the pixel that has it.
    for (const right of [4, 20]) {
      await clickAt(page, "Words.", 2)
      await blocks(page).nth(1).hover()
      const { x, y } = await beside(frameOf(page).getByRole("combobox", { name: "tone" }), right)
      await page.mouse.click(x, y)
      await expect(blocks(page)).toHaveCount(3)
      await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
    }
    await page.keyboard.type("After.")
    await expect.poll(() => source(page)).toBe(note.replace("More.", "After.\n\nMore."))
    await expect(refused(page)).toHaveCount(0)
  })

  for (const [place, format, before, after] of [
    ["in a quote", "mdx", "> said\n>\n> ```js\n> let a = 1\n> ```\n>\n> more\n", "> said\n>\n> ```js\n> let b = 2\n>\n> let c\n> ```\n>\n> more\n"],
    ["in a quote's list", "md", "> - said\n>\n>   ```\n>   let a = 1\n>   ```\n>\n> more\n", "> - said\n>\n>   ```\n>   let b = 2\n>\n>   let c\n>   ```\n>\n> more\n"],
    ["right after a list's mark", "mdx", "- ```js\n  let a = 1\n  ```\n- more\n", "- ```js\n  let b = 2\n\n  let c\n  ```\n- more\n"],
  ] as const) {
    test(`code ${place} is typed in where it is clicked, and stays there`, async ({ page }) => {
      await load(page, before, format, "more")
      const code = frameOf(page).locator(".document-code")
      await code.getByText("let").click()
      await page.keyboard.type("x")
      await expect(code.getByRole("textbox")).toBeFocused()
      await page.keyboard.press("ControlOrMeta+a")
      await page.keyboard.type("let b = 2\n\nlet c")
      await expect.poll(() => source(page)).toBe(after)
      await clickAt(page, "more", 2)
      await page.keyboard.type("x")
      await expect.poll(() => source(page)).toBe(after.replace("more", "moxre"))
      await expect(refused(page)).toHaveCount(0)
    })
  }

  test("a click in the words of a link in a table's cell puts the caret there, and a double-click takes the word", async ({ page }) => {
    const table = (name: string, address: string) => `Words.\n\n| Site | More |\n| - | - |\n| [${name}](https://example.com) | x |\n| ${address} | y |\n`
    await show(page, table("the long words", "https://example.com/path"))
    const cells = frameOf(page).locator("td")
    const selected = () => frameOf(page).locator("body").evaluate(() => document.getSelection()?.toString().trim())
    const caret = () => frameOf(page).locator("body").evaluate(() => document.getSelection()?.isCollapsed ? document.getSelection()!.focusOffset : -1)
    for (const [cell, text, offset] of [[0, "the long words", 7], [2, "https://example.com/path", 12]] as const) {
      const words = cells.nth(cell).getByText(text, { exact: true })
      const box = (await words.boundingBox())!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      expect(Math.abs((await caret()) - offset)).toBeLessThan(3)
      await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
      await expect.poll(selected).toBe(cell ? "example" : "long")
    }
    await cells.nth(0).getByText("the long words").dblclick()
    await page.keyboard.type("short")
    await expect.poll(() => source(page)).toBe(table("the short words", "https://example.com/path"))
    await expect(refused(page)).toHaveCount(0)
  })

  test("punctuation typed at the end of bold text that touches a letter is kept", async ({ page }) => {
    await load(page, "Some **bold words**here.\n", "mdx", "bold words")
    await clickAt(page, "here", 16)
    await press(page, "ArrowLeft")
    await page.keyboard.type("?!")
    await expect(frameOf(page).locator("strong")).toHaveText("bold words?!")
    await expect.poll(() => source(page)).toMatch(/^Some \*\*bold words\?\\?!\*\*&#104;ere\.\n$/)
    await expect(refused(page)).toHaveCount(0)
  })

  test("text is typed after a drawing that has three line breaks under it", async ({ page }) => {
    await show(page, `${DRAWING}\n\n\n`)
    await clickUnder(page)
    await page.keyboard.type("Typed here.")
    await expect.poll(() => source(page)).toMatch(/^<Drawing src="a\.excalidraw" \/>\n\n+Typed here\.\n*$/)
    await expect(refused(page)).toHaveCount(0)
  })

  test("an input method composes on a new line, and after a selected table", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "The input method is driven through Chromium's own protocol.")
    const session = await page.context().newCDPSession(page)
    const compose = async (parts: string[], text: string) => {
      for (const part of parts) {
        await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", windowsVirtualKeyCode: 229, key: "Process", code: "KeyN" })
        await session.send("Input.imeSetComposition", { text: part, selectionStart: part.length, selectionEnd: part.length })
      }
      await session.send("Input.insertText", { text })
    }
    await show(page, `Intro.\n\n${TABLE}\n\nTail.\n\n***\n`)
    await clickUnder(page)
    await onEmptyLine(page, 4)
    await compose(["n", "に", "にほ", "にほん"], "日本")
    await page.keyboard.type(" ok")
    await expect.poll(() => source(page)).toBe(`Intro.\n\n${TABLE}\n\nTail.\n\n***\n\n日本 ok\n`)
    // With the table selected, the text goes on a line after it.
    await clickAt(page, "Intro.", 3)
    await press(page, "ArrowDown")
    await expect(blocks(page).nth(1)).toHaveClass(/ProseMirror-selectednode/)
    await compose(["n", "に", "にほ"], "日")
    await expect.poll(() => source(page)).toBe(`Intro.\n\n${TABLE}\n\n日\n\nTail.\n\n***\n\n日本 ok\n`)
    await expect(refused(page)).toHaveCount(0)
  })

  test("the component list opens on the new line, and what is chosen takes its place", async ({ page }) => {
    await page.evaluate(() => window.renderedHarness.setResourcePaths(["art/flow.excalidraw"]))
    await show(page, `Intro.\n\n${TABLE}\n`)
    await clickUnder(page)
    await page.keyboard.type("<Draw")
    await expect(frameOf(page).getByRole("listbox", { name: "Components" })).toBeVisible()
    await page.keyboard.press("Enter")
    await expect(frameOf(page).getByRole("listbox", { name: "Project drawings" })).toBeVisible()
    await page.keyboard.press("Enter")
    await expect(blocks(page)).toHaveCount(4)
    await page.keyboard.type("After.")
    await expect.poll(() => source(page)).toMatch(/^Intro\.\n\n\| a \| b \|\n\| - \| - \|\n\| one \| two \|\n\n<Drawing src="art\/flow\.excalidraw" \/>\n\nAfter\.\n*$/)
    await expect(refused(page)).toHaveCount(0)
  })

  test("an empty note says where to write, and its blank space takes a click", async ({ page }) => {
    await show(page, "")
    const editor = frameOf(page).getByRole("textbox", { name: "Rendered document" })
    await expect(editor).toHaveAttribute("aria-placeholder", "Write something…")
    await clickUnder(page)
    await page.keyboard.type("# Trip")
    await expect.poll(() => source(page)).toBe("# Trip")
    await expect(editor).not.toHaveAttribute("aria-placeholder", /./)
  })
})

test.describe("in the app", () => {
  test.describe.configure({ timeout: 60_000 })
  // In WebKit, requests pass the fake server by once a service worker has the page.
  test.use({ serviceWorkers: "block" })
  const NOTE = `# Title\n\n${TABLE}\n`

  async function open(page: Page, viewer = false, note = NOTE) {
    const fake = await fakeSupabase(page), id = crypto.randomUUID()
    const remote = fake.server.remote(viewer ? SOMEONE_ELSE : person.id)
    await remote.createProject(id, "Notes")
    await remote.saveFiles(id, crypto.randomUUID(), [
      { op: "put", path: "a.mdx", content: note },
      { op: "put", path: "a.excalidraw", content: '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}' },
    ])
    if (viewer) fake.server.share(id, person.id, "viewer")
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
    await showView(page, "Rendered")
    await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", viewer ? "false" : "true", { timeout: 15_000 })
    return { fake, id }
  }
  const saves = (fake: Awaited<ReturnType<typeof fakeSupabase>>) => fake.requests.filter((request) => request.url().endsWith("/rpc/save_files")).length
  const unsaved = (page: Page) => page.getByText("Unsaved changes", { exact: true })

  test.describe("on a touch screen", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test("a tap under a drawing opens a line, and a tap at the screen's edge does not", { tag: ["@mobile-parity", "@private-draft"] }, async ({ page }) => {
      const note = `Intro words.\n\n${DRAWING}\n`
      const { fake, id } = await open(page, false, note)
      const editor = frameOf(page).locator(".ProseMirror")
      await expect(blocks(page)).toHaveCount(2)
      const frame = (await page.locator(FRAME).boundingBox())!, under = await underNote(page)
      await page.touchscreen.tap(frame.x + 5, under.y)
      await page.waitForTimeout(300)
      await expect(blocks(page)).toHaveCount(2)
      await expect(editor).not.toBeFocused()
      await page.touchscreen.tap(under.x, under.y)
      await onEmptyLine(page, 2)
      await expect(unsaved(page)).toHaveCount(0)
      await page.keyboard.type("Typed here.")
      await expect(unsaved(page).first()).toBeAttached()
      await page.keyboard.press("ControlOrMeta+s")
      await expect.poll(() => fake.server.content(id, "a.mdx")).toBe(`${note}\nTyped here.\n`)
    })
  })

  test("a click under the note leaves it saved, and one undo takes back the line with its text", { tag: "@private-draft" }, async ({ page }) => {
    const { fake, id } = await open(page)
    const saved = saves(fake)
    await clickUnder(page)
    await onEmptyLine(page, 2)
    await page.keyboard.press("ControlOrMeta+s")
    await page.waitForTimeout(1500)
    await expect(unsaved(page)).toHaveCount(0)
    expect(saves(fake)).toBe(saved)
    await page.keyboard.type("Typed here.")
    await expect(unsaved(page).first()).toBeAttached()
    await page.keyboard.press("ControlOrMeta+z")
    await expect(blocks(page)).toHaveCount(2)
    await expect(unsaved(page)).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await expect(blocks(page).nth(2)).toHaveText("Typed here.")
    await page.keyboard.press("ControlOrMeta+s")
    await expect.poll(() => fake.server.content(id, "a.mdx")).toBe(`${NOTE}\nTyped here.\n`)
  })

  test("a viewer's click under the note does nothing", async ({ page }) => {
    const { fake, id } = await open(page, true)
    await clickUnder(page)
    await page.keyboard.type("x")
    await page.waitForTimeout(300)
    await expect(blocks(page)).toHaveCount(2)
    await expect(emptyLines(page)).toHaveCount(0)
    expect(fake.server.content(id, "a.mdx")).toBe(NOTE)
  })
})
