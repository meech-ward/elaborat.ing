import { expect, test, type Page } from "./fixtures.ts"
import * as clips from "./clipboards.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { clickAt, expectNoErrors, frameOf, load, openHarness, paste, pasteText, press, releaseTransactions, selection, settled, source } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// What is pasted in a rendered note comes in as what it is: headings, lists,
// tables, code and links, from Markdown and from what pages and apps copy.
// The parent page reads it into the note (src/features/rendered/paste.ts), so
// what is typed, pasted or undone meanwhile waits in the frame, in order.

test.use({ viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 60_000 })

const editor = (page: Page) => frameOf(page).locator(".ProseMirror")
const notice = (page: Page) => page.getByText(/^Edit not applied|Paste again/)
const hold = (page: Page) => page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
const holds = (page: Page, kind: string) => expect.poll(() => page.evaluate(() => window.transactionGate.held.map(({ data }) => (data as { kind: string }).kind))).toContain(kind)

const MARKDOWN = "# Title\n\nSome *bold* words.\n\n* one\n* two\n\n```js\nlet a = 1;\n\nlet b;\n```\n\n| a | b |\n|:--|--:|\n| `1` | 2 |"

test.describe("in a note", () => {
  // Only the harness uses a worker. In the app, requests must reach the
  // stand-in server even after WebKit has finished loading the editor.
  test.use({ serviceWorkers: "allow" })
  let errors: string[]
  test.beforeEach(async ({ page }) => {
    errors = await openHarness(page)
  })
  test.afterEach(async ({ page }) => {
    await expect(notice(page)).toHaveCount(0)
    expectNoErrors(errors)
  })

  /** Put the caret at the end of "Before", in a note that goes on after it. */
  async function atEnd(page: Page, note = "Before\n\nAfter\n", text = "Before") {
    await load(page, note, "mdx", text)
    await clickAt(page, text, 2)
    await press(page, "End")
  }

  test("Markdown comes in as headings, lists, code and tables, written as it was copied", async ({ page }) => {
    await atEnd(page)
    await pasteText(editor(page), `${MARKDOWN}\n`)
    await expect.poll(() => source(page)).toBe(`Before\n\n${MARKDOWN}\n\nAfter\n`)
    const note = frameOf(page)
    await expect(note.getByRole("heading", { name: "Title", level: 1 })).toBeVisible()
    await expect(note.locator("li")).toHaveText(["one", "two"])
    await expect(note.locator(".document-code")).toContainText("let b;")
    await expect(note.getByRole("table")).toBeVisible()
    // The table is selected: what is typed goes under it.
    await page.keyboard.type("Under")
    await expect.poll(() => source(page)).toBe(`Before\n\n${MARKDOWN}\n\nUnder\n\nAfter\n`)
  })

  for (const [name, clip, written] of [
    ["Google Docs", clips.googleDocs, "# My title\n\nSome **bold** and *italic* text with [a link](https://example.com/a_b).\n\n- first\n- second\n  - deep\n\n1. one\n2. two\n\nLast"],
    ["a Google Docs checklist", clips.googleDocsChecklist, "- [ ] todo\n- [x] done"],
    ["Word", clips.word, "# Plan\n\nSome **bold** text.\n\n- first\n  - deep\n\n1. one\n2. two"],
    ["Google Sheets", clips.googleSheets, "| Name | Age |\n| --- | --: |\n| Ada | 36 |\n| Bob |  |"],
    ["Excel", clips.excel, "| Item | Cost |\n| --- | --- |\n| Tea\\|Mint | 3 |"],
    ["a web page", clips.webPage, "## Install\n\nRun **this**:\n\n```shell\nbun install\n```\n\nThen see the [docs](https://example.com/docs/x.md).\n\n> Quoted\n\n- **fast**\n- [x] small\n\n---"],
    ["a page laid out in tables", clips.layout, "Hi\n\n## Your order\n\n| Item | How many |\n| --- | --- |\n| Tea | 1 |\n\nThanks"],
    ["a chat's page", clips.chatPage, "### Steps\n\n1. First **do** this:\n   ```bash\n   npm i\n   ```\n2. Then that."],
    ["a chat's Copy button", clips.chatAnswer, clips.chatAnswer["text/plain"]],
    ["VS Code", clips.vscodeCode, "```typescript\nconst a = {\n  b: 1,\n};\n```"],
    ["Markdown in VS Code", clips.vscodeMarkdown, "# Plan\n\n- a\n- b"],
    ["another code editor", clips.editorCode, "```\ndef f(x):\n    return x * 2\n\nprint(f(2))\n```"],
    ["Slack", clips.slack, "Hey team, the **deploy** is done.\n\n- first thing\n  - sub thing\n    1. deeper\n- second thing\n\nThanks 😄 :party:"],
    ["one row of a spreadsheet", clips.googleSheetsRow, "| Ada | 36 | London |\n| --- | --- | --- |"],
    ["a page with scripts and pictures", clips.unsafe, "a b c [d](mailto:a@b.co)\n\n\\{e\\} \\<Drawing src=\"x\" />\n\n[A cat](https://example.com/cat.png)"],
  ] as const) {
    test(`what ${name} copies comes in as it looks there`, async ({ page }) => {
      await atEnd(page)
      await paste(editor(page), clip)
      // A first line of text goes on in the caret's line.
      const inLine = /^[a-z]/i.test(written)
      await expect.poll(() => source(page)).toBe(`Before${inLine ? "" : "\n\n"}${written}\n\nAfter\n`)
      await settled(page)
      await page.keyboard.type("x")
      await expect.poll(() => source(page)).toMatch(/x\n\nAfter\n$/)
      // Nothing that was copied ran, in the page or in the frame.
      expect(await page.evaluate(() => "ran" in window)).toBe(false)
      expect(await frameOf(page).locator("body").evaluate(() => "ran" in window)).toBe(false)
    })
  }

  test("a line of text goes in the line, with its formatting", async ({ page }) => {
    await atEnd(page, "Before **that**, now\n\nAfter\n", "Before")
    await paste(editor(page), clips.googleSheetsCell)
    await expect.poll(() => source(page)).toBe("Before **that**, nowAda\n\nAfter\n")
    await paste(editor(page), clips.googleDocsLine)
    await expect.poll(() => source(page)).toBe("Before **that**, nowAdaSome **bold** words\n\nAfter\n")
    await paste(editor(page), clips.vscodeLineOfCode)
    await expect.poll(() => source(page)).toMatch(/words(?:const a\\?_b = c\\?_d \\?\* 2;)\n\nAfter\n$/)
    await expect(frameOf(page).locator("p").first()).toHaveText("Before that, nowAdaSome bold wordsconst a_b = c_d * 2;")
    // In bold text, text is bold.
    await clickAt(page, "Before", 9)
    await pasteText(editor(page), "+")
    await expect.poll(() => source(page)).toMatch(/^Before \*\*t(?:h?a?)\+(?:h?a?t)\*\*, now/)
  })

  test("a space copied at either end of a line keeps the words apart", async ({ page }) => {
    await atEnd(page)
    await paste(editor(page), { "text/plain": " and more ", "text/html": "<span> and </span><b>more</b><span> </span>" })
    await page.keyboard.type("now")
    await expect.poll(() => source(page)).toBe("Before and **more** now\n\nAfter\n")
  })

  test("after a space at the end of the note, what is pasted comes in as what it is", async ({ page }) => {
    for (const [clip, written] of [
      [{ "text/plain": "milk\neggs", "text/html": "<ul><li>milk</li><li><b>eggs</b></li></ul>" }, "- milk\n- **eggs**"],
      [{ "text/plain": "| a | b |\n| - | - |\n| 1 | 2 |" }, "| a | b |\n| - | - |\n| 1 | 2 |"],
      [{ "text/plain": "## Title\n\n- a" }, "## Title\n\n- a"],
    ] as Array<[Record<string, string>, string]>) {
      await atEnd(page, "Top\n\nend words\n", "end words")
      await page.keyboard.type(". What to buy: ")
      await settled(page)
      await paste(editor(page), clip)
      await expect.poll(() => source(page)).toBe(`Top\n\nend words. What to buy: \n\n${written}\n`)
      await settled(page)
    }
  })

  test("what is typed right after a pasted address is no part of its link", async ({ page }) => {
    await load(page, "See this page now\n\nEnd\n", "mdx", "See this page now")
    await clickAt(page, "See this page now", 9)
    await pasteText(editor(page), "https://example.com/a")
    await expect(frameOf(page).locator('a[href="https://example.com/apage"]')).toBeVisible()
    await hold(page)
    await page.keyboard.type(" and ")
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe("See this https://example.com/a and page now\n\nEnd\n")
  })

  test("in a plain Markdown note, pasted tags and a file's properties are on screen", async ({ page }) => {
    await load(page, "Before\n", "md", "Before")
    await clickAt(page, "Before", 2)
    await press(page, "End")
    await press(page, "Enter")
    await pasteText(editor(page), "Run git clone <repo> then cd <folder>")
    await expect(frameOf(page).locator("p", { hasText: "Run git clone <repo> then cd <folder>" })).toBeVisible()
    await settled(page)
    await press(page, "Enter")
    await pasteText(editor(page), '<nav class="menu">\n  <a href="/">Home page</a>\n</nav>')
    await expect(frameOf(page).locator(".document-code")).toContainText('<a href="/">Home page</a>')
    await settled(page)
    await page.keyboard.type("Then ")
    await pasteText(editor(page), "---\ntitle: Launch plan\ndue: 2026-12-01\n---\n\n# Launch plan")
    await expect(frameOf(page).locator(".document-code").nth(1)).toContainText("due: 2026-12-01")
    await expect(frameOf(page).getByRole("heading", { name: "Launch plan" })).toBeVisible()
    await expect.poll(() => source(page)).toMatch(/\n\nThen ?\n\n```yaml\ntitle: Launch plan\ndue: 2026-12-01\n```\n\n# Launch plan\n$/)
  })

  test("a component's tag comes in as the component, and what would run as text", async ({ page }) => {
    await atEnd(page)
    await pasteText(editor(page), '<Drawing src="a.excalidraw" />')
    await expect.poll(() => source(page)).toBe('Before\n\n<Drawing src="a.excalidraw" />\n\nAfter\n')
    await settled(page)
    await page.keyboard.type("Under ")
    await pasteText(editor(page), "{window.ran = 1} <Drawing src={window.ran = 1} />")
    await expect.poll(() => source(page)).toMatch(/\n\nUnder \\\{window\.ran = 1\\?\} \\<Drawing src=\\\{window\.ran = 1\\?\} \/>\n\nAfter\n$/)
    await settled(page)
    expect(await frameOf(page).locator("body").evaluate(() => "ran" in window)).toBe(false)
  })

  test("the end of a long paste is in view, where typing goes on", async ({ page }) => {
    await atEnd(page)
    const long = `${MARKDOWN}\n\n${Array.from({ length: 60 }, (_, i) => `Paragraph **${i}** of a long paste.`).join("\n\n")}\n\nThe end`
    await pasteText(editor(page), long)
    await expect(frameOf(page).getByText("The end")).toBeInViewport()
    await page.keyboard.type("ing")
    await expect.poll(() => source(page)).toBe(`Before\n\n${long}ing\n\nAfter\n`)
  })

  test("with Shift held, only the text goes in, a paragraph for each line", async ({ page }) => {
    await atEnd(page)
    await page.keyboard.down("Shift")
    await paste(editor(page), { "text/plain": "- one\n**two**", "text/html": "<ul><li>one</li></ul><b>two</b>" })
    await page.keyboard.up("Shift")
    await expect.poll(() => source(page)).toBe("Before- one\n\n\\*\\*two\\*\\*\n\nAfter\n")
    await settled(page)
    await paste(editor(page), { "text/plain": "- three", "text/html": "<ul><li>three</li></ul>" })
    await expect.poll(() => source(page)).toMatch(/\n\n- three\n\nAfter\n$/)
  })

  test("in a list, items and lines are items of it, and code goes in the item", async ({ page }) => {
    await atEnd(page, "1. one\n2. two\n3. three\n", "two")
    await paste(editor(page), { "text/plain": "a\nb", "text/html": "<ul><li>a</li><li><b>b</b></li></ul>" })
    await expect.poll(() => source(page)).toBe("1. one\n2. two\n3. a\n4. **b**\n5. three\n")
    await settled(page)
    await press(page, "Enter")
    await pasteText(editor(page), "c\nd")
    await expect.poll(() => source(page)).toBe("1. one\n2. two\n3. a\n4. **b**\n5. c\n6. d\n7. three\n")
    await settled(page)
    await paste(editor(page), clips.vscodeCode)
    await expect.poll(() => source(page)).toBe("1. one\n2. two\n3. a\n4. **b**\n5. c\n6. d\n   ```typescript\n   const a = {\n     b: 1,\n   };\n   ```\n7. three\n")
  })

  test("a paste takes the place of what is selected, with drawings and tables in it", async ({ page }) => {
    const note = "First\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n<Drawing src=\"a.excalidraw\" />\n\nLast\n"
    await load(page, note, "mdx", "Last")
    await clickAt(page, "First", 1)
    await press(page, "ControlOrMeta+a")
    await pasteText(editor(page), "## New\n\n- a")
    await expect.poll(() => source(page)).toMatch(/^## New\n\n- a\n?$/)
    await settled(page)
    await page.keyboard.type("b")
    await expect.poll(() => source(page)).toMatch(/^## New\n\n- ab\n?$/)
  })

  test("on the empty line under a table, and into an empty note, it goes where the caret is", async ({ page }) => {
    const table = "| a | b |\n| - | - |\n| 1 | 2 |"
    await load(page, `Top\n\n${table}\n`, "mdx", "Top")
    const box = (await frameOf(page).getByRole("table").boundingBox())!
    await page.mouse.click(box.x + 60, box.y + box.height + 90)
    await expect.poll(async () => (await selection(page)).focus).toEqual({ paragraph: "", offset: 0 })
    await pasteText(editor(page), "- a\n- b")
    await expect.poll(() => source(page)).toBe(`Top\n\n${table}\n\n- a\n- b\n`)
    await settled(page)
    await press(page, "ControlOrMeta+a")
    await press(page, "Backspace")
    await settled(page)
    await paste(editor(page), clips.googleSheets)
    await expect.poll(() => source(page)).toBe("| Name | Age |\n| --- | --: |\n| Ada | 36 |\n| Bob |  |\n")
  })

  test("what is typed and pasted before a paste is in goes after it, in order", async ({ page }) => {
    await atEnd(page)
    await hold(page)
    await pasteText(editor(page), "- one\n- two")
    await page.keyboard.type(" and")
    await press(page, "Enter")
    await page.keyboard.type("three!")
    await press(page, "Backspace")
    await pasteText(editor(page), "**four**\n- five")
    await page.keyboard.type(" more")
    await holds(page, "fluid-paste")
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe("Before\n\n- one\n- two and\n- three**four**\n  - five more\n\nAfter\n")
  })

  test("when the note changes before a paste is in, it goes into the newer note", async ({ page }) => {
    await atEnd(page)
    await hold(page)
    await pasteText(editor(page), "- one\n- two")
    await page.keyboard.type("!")
    await holds(page, "fluid-paste")
    await page.evaluate(() => window.renderedHarness.edit("New first.\n\nBefore\n\nAfter\n"))
    await expect(frameOf(page).getByText("New first.")).toBeVisible()
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe("New first.\n\nBefore\n\n- one\n- two!\n\nAfter\n")
  })

  test("a table copied with a picture of it, as from a spreadsheet, is a table", async ({ page }) => {
    await atEnd(page)
    await editor(page).evaluate((element, clip) => {
      const clipboard = new DataTransfer()
      for (const [type, data] of Object.entries(clip)) clipboard.setData(type, data)
      clipboard.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }))
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard })
      Object.defineProperty(event, "clipboardData", { value: clipboard })
      element.dispatchEvent(event)
    }, clips.excel)
    await expect.poll(() => source(page)).toBe("Before\n\n| Item | Cost |\n| --- | --- |\n| Tea\\|Mint | 3 |\n\nAfter\n")
  })
})

test.describe("in the app", () => {
  // Keep both saves on the mocked transport. WebKit's service worker can take
  // control between the paste and undo, bypassing the fake Supabase routes.
  test.use({ serviceWorkers: "block" })
  test.describe.configure({ timeout: 90_000 })
  // In WebKit, requests pass the fake server by once a service worker has the page.
  test.use({ serviceWorkers: "block" })

  async function open(page: Page, note: string) {
    const fake = await fakeSupabase(page), id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Notes")
    await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.mdx", content: note }])
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
    await showView(page, "Rendered")
    await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
    return () => fake.server.content(id, "a.mdx")
  }

  test("a paste is saved at once, is one step to undo, and leaves the caret after it", { tag: "@mobile-parity" }, async ({ page }) => {
    const saved = await open(page, "Before\n\nAfter\n")
    await frameOf(page).locator("p").first().click()
    await press(page, "End")
    await page.keyboard.type("!")
    await pasteText(editor(page), MARKDOWN.slice(0, MARKDOWN.indexOf("\n\n```")))
    await page.keyboard.type(" more")
    await press(page, "ControlOrMeta+s")
    const pasted = `Before!\n\n# Title\n\nSome *bold* words.\n\n* one\n* two more\n\nAfter\n`
    await expect.poll(saved).toBe(pasted)
    await press(page, "ControlOrMeta+z")
    await expect(frameOf(page).locator("li")).toHaveText(["one", "two"])
    await press(page, "ControlOrMeta+z")
    await expect(frameOf(page).locator("li")).toHaveCount(0)
    await page.keyboard.type("?")
    await press(page, "ControlOrMeta+s")
    await expect.poll(saved).toBe("Before!?\n\nAfter\n")
    await expect(notice(page)).toHaveCount(0)
  })

  test("undo pressed right after a paste, and right after what is typed after it, takes each back", async ({ page }) => {
    const saved = await open(page, "Before\n\nAfter\n")
    await frameOf(page).locator("p").first().click()
    await press(page, "End")
    await pasteText(editor(page), "- one\n- two")
    await press(page, "ControlOrMeta+z")
    await page.keyboard.type(" that")
    await press(page, "ControlOrMeta+s")
    await expect.poll(saved).toBe("Before that\n\nAfter\n")
    await pasteText(editor(page), "- one\n- two")
    await page.keyboard.type(" more")
    await press(page, "ControlOrMeta+z")
    await press(page, "ControlOrMeta+s")
    await expect.poll(saved).toBe("Before that\n\n- one\n- two\n\nAfter\n")
    await expect(notice(page)).toHaveCount(0)
  })
})
