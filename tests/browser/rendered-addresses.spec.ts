import { expect, test, type Page } from "./fixtures.ts"
import { clickAt, expectNoErrors, frameOf, load, openHarness, paragraph, press, selection, settled, source } from "./rendered-support.ts"

// Markdown makes a link of a web or email address by itself. Writing one in
// the rendered note must keep every character, and the link must follow it.

// As in rendered-editing.spec.ts: the harness registers no service worker.
test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })

let errors: string[] = []
test.beforeEach(async ({ page }) => {
  errors = await openHarness(page)
})
test.afterEach(() => expectNoErrors(errors))

const NOTE = "First line.\n\nGo to https://example.com/page now.\n"
const link = (page: Page, name: string) => frameOf(page).locator(".ProseMirror a").filter({ hasText: name })
/** No edit was refused: the notice for one names itself. */
const nothingRefused = (page: Page) => expect(page.getByText("Edit not applied")).toHaveCount(0)

for (const [address, href] of [
  ["https://my-site.example.com/a_b?c=1&d=2#e", "https://my-site.example.com/a_b?c=1&d=2#e"],
  ["www.example.com/~me", "http://www.example.com/~me"],
  ["first_last+tag@my-site.example.com", "mailto:first_last+tag@my-site.example.com"],
] as const)
  for (const delay of [0, 50])
    test(`typing ${address} ${delay ? "at a person's pace" : "in a burst"} keeps every character and makes a link`, async ({ page }) => {
      await load(page, NOTE, "mdx", "First line.")
      await clickAt(page, "First line.", 3)
      await press(page, "End")
      await page.keyboard.type(` See ${address}, then go on.`, { delay })
      await expect(paragraph(page, "First line.")).toHaveText(`First line. See ${address}, then go on.`)
      await settled(page)
      await expect(link(page, address)).toHaveAttribute("href", href)
      // Escapes in an email address change nothing it shows; a web address has none.
      const written = await source(page)
      expect(address.includes("@") ? written.replace(/\\(?=[-+_])/g, "") : written).toBe(NOTE.replace("First line.", `First line. See ${address}, then go on.`))
      await nothingRefused(page)
    })

test("an address edited in its middle keeps its link, which goes where the text says, and the caret stays put", async ({ page }) => {
  await load(page, NOTE, "mdx", "First line.")
  const before = "Go to https://example"
  await clickAt(page, "Go to", before.length)
  await page.keyboard.type("-two", { delay: 40 })
  await settled(page)
  await expect(link(page, "example-two")).toHaveAttribute("href", "https://example-two.com/page")
  expect((await selection(page)).focus).toEqual({ paragraph: "Go to https://example-two.com/page now.", offset: before.length + 4 })
  await press(page, "Backspace", 4)
  await expect.poll(() => source(page)).toBe(NOTE)
  await nothingRefused(page)
})

test("an address composed by a phone keyboard, a word at a time, keeps every character", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told to compose text")
  await load(page, NOTE, "mdx", "First line.")
  await clickAt(page, "First line.", 3)
  await press(page, "End")
  await page.keyboard.type(" ")
  const session = await page.context().newCDPSession(page)
  for (const word of ["https", "://", "example", ".", "com", "/", "a_b", " ", "now"]) {
    for (let length = 1; length <= word.length; length++) {
      await session.send("Input.imeSetComposition", { text: word.slice(0, length), selectionStart: length, selectionEnd: length })
      await page.waitForTimeout(60)
    }
    await session.send("Input.insertText", { text: word })
    await page.waitForTimeout(30)
  }
  await settled(page)
  await expect(paragraph(page, "First line.")).toHaveText("First line. https://example.com/a_b now")
  await expect(link(page, "example.com/a_b")).toHaveAttribute("href", "https://example.com/a_b")
  await nothingRefused(page)
})

test("an address edited in a table cell, or pasted into one, keeps every character", async ({ page }) => {
  const note = "Intro.\n\n| A | B |\n| --- | --- |\n| https://example.com/a_b | c |\n\nMore text.\n"
  await load(page, note, "mdx", "More text.")
  const cell = (column: number) => frameOf(page).locator("tbody td").nth(column).locator('[role="textbox"]')
  for (const [column, text] of [[0, "_c"], [1, " https://example.com/d_e*f"]] as const) {
    await cell(column).click()
    await press(page, "End")
    await page.keyboard.insertText(text)
    await page.keyboard.press("Enter")
    await expect.poll(() => source(page)).toContain(column ? "| c https://example.com/d_e*f |" : "| https://example.com/a_b_c |")
  }
  await expect(link(page, "a_b_c")).toHaveAttribute("href", "https://example.com/a_b_c")
  await expect(link(page, "d_e")).toHaveAttribute("href", "https://example.com/d_e*f")
  await nothingRefused(page)
})
