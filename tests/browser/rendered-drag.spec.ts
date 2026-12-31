import { expect, test, type Locator, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { clickAt, expectNoErrors, frameOf, openHarness, point, pointIn, press, settled, source } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Drawings, pictures, components and words move where they are dragged, and
// nothing dragged is ever lost, wherever on the note it is dropped.
test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 60_000 })

const DRAWING = '<Drawing src="a.excalidraw" />'
const TABLE = "| a | b |\n| - | - |\n| one | two |"
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const objects = (page: Page) => frameOf(page).locator(".ProseMirror > [data-fluid-object]")
const line = (page: Page) => frameOf(page).locator(".document-drop-cursor")
const refused = (page: Page) => page.getByText(/^Edit not applied:/)
async function show(page: Page, text: string) {
  await page.evaluate((text) => window.renderedHarness.load(text, "mdx"), text)
  await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
  await expect.poll(() => source(page)).toBe(text)
}
async function middle(target: Locator) {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** A drag with the mouse, as a person makes it: macOS moves selected words only after a moment's hold. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, over?: () => Promise<void>) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.waitForTimeout(250)
  for (let step = 1; step <= 6; step++) await page.mouse.move(from.x + ((to.x - from.x) * step) / 6, from.y + ((to.y - from.y) * step) / 6)
  await over?.()
  await page.mouse.up()
  await settled(page)
  // A press here within half a second would be this one's double click.
  await page.waitForTimeout(500)
}

async function select(page: Page, target: Locator, position?: { x: number; y: number }) {
  await target.click(position ? { position } : {})
  await expect(target).toHaveClass(/ProseMirror-selectednode/)
}

test("a selected drawing is dragged to where the line shows, and stays selected", async ({ page }) => {
  const errors = await openHarness(page)
  await show(page, `First.\n\n${DRAWING}\n\nMiddle.\n\nLast.\n`)
  await select(page, objects(page).first())
  await drag(page, await middle(objects(page).first()), await point(page, "Last.", 0), () => expect(line(page)).toBeVisible())
  await expect.poll(() => source(page)).toBe(`First.\n\nMiddle.\n\n${DRAWING}\n\nLast.\n`)
  await expect(line(page)).toHaveCount(0)
  await expect(refused(page)).toHaveCount(0)
  await expect(objects(page).first()).toHaveClass(/ProseMirror-selectednode/)
  // Back up, over the first line, and typing goes on after it.
  await drag(page, await middle(objects(page).first()), await point(page, "First.", 0))
  await expect.poll(() => source(page)).toBe(`${DRAWING}\n\nFirst.\n\nMiddle.\n\nLast.\n`)
  await page.keyboard.type("Then")
  await expect.poll(() => source(page)).toBe(`${DRAWING}\n\nThen\n\nFirst.\n\nMiddle.\n\nLast.\n`)
  expectNoErrors(errors)
})

for (const [what, block, position] of [["divider", "---", undefined], ["component", '<Note title="A">\n  Words\n</Note>', { x: 4, y: 4 }]] as const)
  test(`a selected ${what} is dragged`, async ({ page }) => {
    const errors = await openHarness(page)
    await show(page, `First.\n\n${block}\n\nMiddle.\n\nLast.\n`)
    const target = what === "divider" ? frameOf(page).locator(".ProseMirror > hr") : objects(page).first()
    await select(page, target, position)
    const box = (await target.boundingBox())!
    await drag(page, position ? { x: box.x + position.x, y: box.y + position.y } : await middle(target), await point(page, "Last.", 4))
    await expect.poll(() => source(page)).toBe(`First.\n\nMiddle.\n\nLast.\n\n${block}\n`)
    await expect(refused(page)).toHaveCount(0)
    expectNoErrors(errors)
  })

test("a picture among words is dragged into other words", async ({ page }) => {
  await openHarness(page)
  await show(page, "Words ![A](a.png) more.\n\nLast.\n")
  const picture = frameOf(page).locator(".ProseMirror p [data-fluid-object]").first()
  await select(page, picture)
  await drag(page, await middle(picture), await point(page, "Last.", 2))
  await expect.poll(() => source(page)).toBe("Words  more.\n\nLa![A](a.png)st.\n")
  // Shown, and not selected, with words selected elsewhere: it goes, and they stay.
  await page.evaluate((dataURL) => window.renderedHarness.setImages({ "a.png": { dataURL, width: 60, height: 40 } }), PNG)
  const shown = frameOf(page).getByRole("button", { name: "View image: A" })
  await expect(shown).toBeVisible()
  await clickAt(page, "Words", 0)
  await press(page, "Shift+End")
  await drag(page, await middle(shown), await point(page, "Words", 5))
  await expect.poll(() => source(page)).toBe("Words![A](a.png)  more.\n\nLast.\n")
  await expect(refused(page)).toHaveCount(0)
  // A click still shows it whole.
  await shown.click()
  await expect(frameOf(page).getByRole("dialog", { name: "A", exact: true })).toBeVisible()
})

test("an image with a caption is dragged by its picture, and one in a table moves nothing", async ({ page }) => {
  await openHarness(page)
  const figure = "<figure>\n\n![A](a.png)\n\n<figcaption>\n\nWords under it\n\n</figcaption>\n</figure>"
  const table = "| a | b |\n| - | - |\n| ![B](a.png) | two |"
  await show(page, `First.\n\n${figure}\n\n${table}\n\nLast.\n`)
  await page.evaluate((dataURL) => window.renderedHarness.setImages({ "a.png": { dataURL, width: 60, height: 40 } }), PNG)
  await drag(page, await middle(frameOf(page).getByRole("button", { name: "View image: B" })), await point(page, "First.", 0))
  await drag(page, await middle(frameOf(page).getByRole("button", { name: "View image: A" })), await point(page, "Last.", 4))
  await expect.poll(() => source(page)).toBe(`First.\n\n${table}\n\nLast.\n\n${figure}\n`)
  await expect(refused(page)).toHaveCount(0)
})

test("selected words are dragged, on their own and with a drawing between them", async ({ page }) => {
  await openHarness(page)
  await show(page, "One **two** three.\n\nLast.\n")
  await clickAt(page, "One", 4)
  await page.keyboard.down("Shift")
  await clickAt(page, "One", 7)
  await page.keyboard.up("Shift")
  await drag(page, await point(page, "two", 5), await point(page, "Last.", 4))
  await expect.poll(() => source(page)).toBe("One  three.\n\nLast**two**.\n")
  await show(page, `One two\n\n${DRAWING}\n\nthree four.\n\nLast.\n`)
  await clickAt(page, "One two", 4)
  await page.keyboard.down("Shift")
  await clickAt(page, "three four.", 6)
  await page.keyboard.up("Shift")
  await drag(page, await point(page, "One two", 5), await point(page, "Last.", 4))
  await expect.poll(() => source(page)).toBe(`One four.\n\nLasttwo\n\n${DRAWING}\n\nthree .\n`)
  await expect(refused(page)).toHaveCount(0)
})

test("with the copy key held, a drag leaves the drawing where it is and puts another one in", async ({ page }) => {
  await openHarness(page)
  await show(page, `First.\n\n${DRAWING}\n\nLast.\n`)
  await select(page, objects(page).first())
  const mac = await page.evaluate(() => navigator.platform.startsWith("Mac"))
  await drag(page, await middle(objects(page).first()), await point(page, "Last.", 4), () => page.keyboard.down(mac ? "Alt" : "Control"))
  await page.keyboard.up(mac ? "Alt" : "Control")
  await expect.poll(() => source(page)).toBe(`First.\n\n${DRAWING}\n\nLast.\n\n${DRAWING}\n`)
  await expect(refused(page)).toHaveCount(0)
})

test("a move leaves what is between its two places as it is", async ({ page }) => {
  await openHarness(page)
  const between = "* one\n* two\n\n\n{/* Only in Source. */}\n\nSetext\n------"
  await show(page, `${DRAWING}\n\n${between}\n\nLast.\n`)
  await select(page, objects(page).first())
  await drag(page, await middle(objects(page).first()), await point(page, "Last.", 4))
  await expect.poll(() => source(page)).toBe(`${between}\n\nLast.\n\n${DRAWING}\n`)
})

test("of two drawings alike, the one dragged moves, and dropped on its own place it stays", async ({ page }) => {
  await openHarness(page)
  const note = `First.\n\n${DRAWING}\n\nMiddle.\n\n${DRAWING}\n\nLast.\n`
  await show(page, note)
  await select(page, objects(page).nth(1))
  await drag(page, await middle(objects(page).nth(1)), await point(page, "Last.", 0))
  await expect.poll(() => source(page)).toBe(note)
  await drag(page, await middle(objects(page).nth(1)), await point(page, "Middle.", 6), async () => { await expect(line(page)).toBeVisible() })
  await expect.poll(() => source(page)).toBe(note)
  await drag(page, await middle(objects(page).nth(1)), await point(page, "Last.", 4))
  await expect.poll(() => source(page)).toBe(`First.\n\n${DRAWING}\n\nMiddle.\n\nLast.\n\n${DRAWING}\n`)
  await expect(refused(page)).toHaveCount(0)
})

test("a drawing is dragged into a list item, and out of it", async ({ page }) => {
  await openHarness(page)
  await show(page, `${DRAWING}\n\n- one\n- two\n\nLast.\n`)
  await select(page, objects(page).first())
  await drag(page, await middle(objects(page).first()), await point(page, "one", 2))
  await expect.poll(() => source(page)).toBe(`- one\n\n  ${DRAWING}\n- two\n\nLast.\n`)
  const inside = frameOf(page).locator(".ProseMirror li [data-fluid-object]")
  await drag(page, await middle(inside), await point(page, "Last.", 4))
  await expect.poll(() => source(page)).toBe(`- one\n- two\n\nLast.\n\n${DRAWING}\n`)
  await expect(refused(page)).toHaveCount(0)
})

for (const [kind, first, second, one] of [
  ["bullet", "- a\n- b", "- c\n- d", "- a\n- b\n- c\n- d"],
  ["numbered", "1. a\n2. b", "1. c\n2. d", "1. a\n2. b\n3. c\n4. d"],
] as const)
  test(`a drawing dragged from between two ${kind} lists leaves them one list`, async ({ page }) => {
    await openHarness(page)
    await show(page, `Zebra\n\n${first}\n\n${DRAWING}\n\n${second}\n\nYak\n`)
    await select(page, objects(page).first())
    await drag(page, await middle(objects(page).first()), await point(page, "Yak", 2))
    await expect.poll(() => source(page)).toBe(`Zebra\n\n${one}\n\nYak\n\n${DRAWING}\n`)
    await show(page, `Zebra\n\n${first}\n\n${DRAWING}\n\n${second}\n\nYak\n`)
    await select(page, objects(page).first())
    await drag(page, await middle(objects(page).first()), await point(page, "Zebra", 0))
    await expect.poll(() => source(page)).toBe(`${DRAWING}\n\nZebra\n\n${one}\n\nYak\n`)
    await expect(refused(page)).toHaveCount(0)
  })

const PICTURE = "![Pic](a.png)"
for (const [where, held, left] of [
  ["between two bullet lists", `- a1\n- a2\n\n${PICTURE}\n\n- b1\n- b2`, "- a1\n- a2\n- b1\n- b2"],
  ["between two numbered lists", `1. a1\n2. a2\n\n${PICTURE}\n\n1. b1\n2. b2`, "1. a1\n2. a2\n3. b1\n4. b2"],
  ["between two task lists in a quote", `> - [ ] a1\n>\n> ${PICTURE}\n>\n> - [x] b1`, "> - [ ] a1\n> - [x] b1"],
  ["between two paragraphs in a quote", `> One\n>\n> ${PICTURE}\n>\n> Two`, "> One\n>\n> Two"],
  ["a list item", `- One\n\n  ${PICTURE}\n- Two`, "- One\n- Two"],
])
  test(`a picture dragged from ${where} takes its empty line along`, async ({ page }) => {
    await openHarness(page)
    await show(page, `Zebra\n\n${held}\n\nYak\n`)
    const picture = frameOf(page).locator(".ProseMirror p [data-fluid-object]").first()
    await select(page, picture)
    await drag(page, await middle(picture), await point(page, "Yak", 2))
    await expect.poll(() => source(page)).toBe(`Zebra\n\n${left}\n\nYa${PICTURE}k\n`)
    await expect(refused(page)).toHaveCount(0)
  })

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" viewBox="0 0 300 120"><rect width="300" height="120" fill="tan"/><text x="20" y="60">An idea</text></svg>'
test("a drawing is dragged by its picture, selected or not, and a click on the picture still shows it whole", async ({ page }) => {
  const errors = await openHarness(page)
  await show(page, `First.\n\n${DRAWING}\n\nMiddle.\n\nLast.\n`)
  await page.evaluate((svg) => window.renderedHarness.setResources({ "a.excalidraw": svg }), SVG)
  const picture = frameOf(page).getByRole("button", { name: "View drawing a.excalidraw" })
  await expect(picture).toBeVisible()
  // Words are selected elsewhere: they stay, and the drawing goes.
  await clickAt(page, "Middle.", 0)
  await press(page, "Shift+End")
  await drag(page, await middle(picture), await point(page, "Last.", 4), () => expect(line(page)).toBeVisible())
  await expect.poll(() => source(page)).toBe(`First.\n\nMiddle.\n\nLast.\n\n${DRAWING}\n`)
  // It is the selected one now, and goes by its picture all the same.
  await expect(objects(page).first()).toHaveClass(/ProseMirror-selectednode/)
  await drag(page, await middle(picture), await point(page, "Middle.", 0))
  await expect.poll(() => source(page)).toBe(`First.\n\n${DRAWING}\n\nMiddle.\n\nLast.\n`)
  // Part of a longer selection, it takes that along.
  await clickAt(page, "First.", 3)
  await page.keyboard.down("Shift")
  await clickAt(page, "Middle.", 3)
  await page.keyboard.up("Shift")
  await drag(page, await middle(picture), await point(page, "Last.", 4))
  const last = `Firdle.\n\nLastst.\n\n${DRAWING}\n\nMid.\n`
  await expect.poll(() => source(page)).toBe(last)
  await expect(refused(page)).toHaveCount(0)

  const whole = page.getByRole("dialog", { name: /a\.excalidraw/ })
  await expect(whole).toHaveCount(0)
  await picture.click()
  await expect(whole).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(whole).toHaveCount(0)
  await page.waitForTimeout(700)
  // A click with a mouse that slips a little.
  const at = await middle(picture)
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 4, at.y + 1)
  await page.mouse.up()
  await expect(whole).toBeVisible()
  expect(await source(page)).toBe(last)
  expectNoErrors(errors)
})

for (const [what, block, words] of [
  ["code block goes whole when it is dragged by its code", "```js\nconst a = 1\n```", (page) => frameOf(page).locator(".document-code pre").first()],
  ["component goes whole when it is dragged by its title", '<Note title="A title">\n  Words here\n</Note>', (page) => frameOf(page).getByRole("button", { name: "Edit Note title" })],
] as Array<[string, string, (page: Page) => Locator]>)
  test(`a selected ${what}`, async ({ page }) => {
    const errors = await openHarness(page)
    await show(page, `First.\n\n${block}\n\nMiddle.\n\nLast.\n`)
    await clickAt(page, "First.", 5)
    await press(page, "End")
    await page.keyboard.press("ArrowDown")
    await expect(objects(page).first()).toHaveClass(/ProseMirror-selectednode/)
    await drag(page, await pointIn(page, words(page), 1), await point(page, "Last.", 4))
    await expect.poll(() => source(page)).toBe(`First.\n\nMiddle.\n\nLast.\n\n${block}\n`)
    await expect(refused(page)).toHaveCount(0)
    expectNoErrors(errors)
  })

test("a component is dragged by its number too, and all that is typed next arrives", async ({ page }) => {
  const errors = await openHarness(page)
  await show(page, "One\n\nTwo\n\n<Counter initial={7} />\n")
  const number = objects(page).first().locator("output").first()
  const from = await middle(number)
  await number.click()
  // The next press is not the second click of one series.
  await page.waitForTimeout(700)
  await drag(page, from, await point(page, "Two", 0))
  await expect.poll(() => source(page)).toBe("One\n\n<Counter initial={7} />\n\nTwo\n")
  await page.keyboard.type("w26q", { delay: 60 })
  await expect.poll(() => source(page)).toBe("One\n\n<Counter initial={7} />\n\nw26q\n\nTwo\n")
  expectNoErrors(errors)
})

const CODE = "```js\nconst a = 1\n```"
const NOTE = '<Note title="A">\n  Words here\n</Note>'
for (const [where, block, find] of [
  ["a cell", TABLE, (page) => frameOf(page).locator("td").first()],
  ["code", CODE, (page) => frameOf(page).locator(".document-code pre").first()],
  ["a component's text", NOTE, (page) => frameOf(page).getByText("Words here", { exact: true })],
  ["a component's title", NOTE, (page) => frameOf(page).getByRole("button", { name: "Edit Note title" })],
] as Array<[string, string, (page: Page) => Locator]>)
  test(`a drawing or words dropped on ${where} go beside it`, async ({ page }) => {
    await openHarness(page)
    await show(page, `One two three.\n\n${DRAWING}\n\nMiddle.\n\n${block}\n\nLast.\n`)
    await select(page, objects(page).first())
    await drag(page, await middle(objects(page).first()), await middle(find(page)))
    const isBeside = async (what: string) => {
      const text = await source(page)
      return text.includes(`${what}\n\n${block}`) || text.includes(`${block}\n\n${what}`)
    }
    await expect.poll(() => source(page)).toMatch(/^One two three\.\n\nMiddle\./)
    expect(await isBeside(DRAWING)).toBe(true)
    await clickAt(page, "One", 4)
    await page.keyboard.down("Shift")
    await clickAt(page, "One", 7)
    await page.keyboard.up("Shift")
    await drag(page, await point(page, "One", 5), await middle(find(page)))
    await expect.poll(() => source(page)).toMatch(/^One  three\.\n\nMiddle\./)
    expect(await isBeside("two")).toBe(true)
    await expect(refused(page)).toHaveCount(0)
  })

const COUNTER = "<Counter initial={7} />"
/** A drag to a place where the line must show, which it does once the pointer moves there. */
async function dragToLine(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await drag(page, from, to, async () => {
    await page.mouse.move(to.x - 1, to.y)
    await page.mouse.move(to.x, to.y)
    await expect(line(page)).toBeVisible()
  })
}
for (const [what, block, grab] of [
  ["drawing", DRAWING, (page) => middle(objects(page).first())],
  ["component, by its number,", COUNTER, (page) => middle(objects(page).first().locator("output").first())],
  ["component, by its label,", COUNTER, (page) => pointIn(page, objects(page).first().locator("label").first(), 1)],
  ["code block, by its label,", CODE, (page) => pointIn(page, frameOf(page).locator(".document-code-label").first(), 0)],
  ["divider", "---", (page) => middle(frameOf(page).locator(".ProseMirror > hr"))],
] as Array<[string, string, (page: Page) => Promise<{ x: number; y: number }>]>)
  test(`a ${what} is dragged with no click on it first, and what is typed next goes after it`, async ({ page }) => {
    const errors = await openHarness(page)
    await show(page, `First.\n\n${block}\n\nMiddle.\n\nLast.\n`)
    await clickAt(page, "First.", 2)
    await page.waitForTimeout(700)
    // Let go on itself it stays.
    const from = await grab(page)
    await drag(page, from, { x: from.x + 12, y: from.y + 2 })
    await page.keyboard.type("w1q", { delay: 60 })
    await expect.poll(() => source(page)).toBe(`First.\n\n${block}\n\nw1q\n\nMiddle.\n\nLast.\n`)
    await clickAt(page, "First.", 2)
    await page.waitForTimeout(700)
    await dragToLine(page, await grab(page), await point(page, "Last.", 4))
    await expect.poll(() => source(page)).toBe(`First.\n\nw1q\n\nMiddle.\n\nLast.\n\n${block}\n`)
    await page.keyboard.type("w26q", { delay: 60 })
    await expect.poll(() => source(page)).toBe(`First.\n\nw1q\n\nMiddle.\n\nLast.\n\n${block}\n\nw26q\n`)
    await expect(refused(page)).toHaveCount(0)
    expectNoErrors(errors)
  })

for (const chosen of [true, false])
  test(`a code block${chosen ? ", selected first," : ""} dragged by its label onto the words of a table's cell goes beside the table`, async ({ page }) => {
    await openHarness(page)
    await show(page, `First.\n\n${CODE}\n\nMiddle.\n\n${TABLE}\n\nLast.\n`)
    await clickAt(page, "First.", 2)
    if (chosen) {
      await press(page, "End")
      await page.keyboard.press("ArrowDown")
      await expect(objects(page).first()).toHaveClass(/ProseMirror-selectednode/)
    }
    await page.waitForTimeout(700)
    await drag(page, await pointIn(page, frameOf(page).locator(".document-code-label").first(), 0), await pointIn(page, frameOf(page).locator("td").first(), 1))
    await expect.poll(() => source(page)).toMatch(/^First\.\n\nMiddle\./)
    expect([`${CODE}\n\n${TABLE}`, `${TABLE}\n\n${CODE}`].map((both) => `First.\n\nMiddle.\n\n${both}\n\nLast.\n`)).toContain(await source(page))
    await expect(frameOf(page).locator("td").first()).toHaveText("one")
    await expect(refused(page)).toHaveCount(0)
  })

test("an object between two others stays selected, and is dragged like any other", async ({ page }) => {
  const errors = await openHarness(page)
  const note = `First.\n\n${DRAWING}\n\n${COUNTER}\n\n${TABLE}\n\nLast.\n`
  await show(page, note)
  const number = objects(page).nth(1).locator("output").first()
  await number.click()
  await page.waitForTimeout(700)
  // Chromium has no place for a caret beside it: one at the start of the note is not the person's.
  const { x, y } = await middle(number)
  await page.mouse.move(x + 60, y)
  await page.keyboard.type("w1q", { delay: 60 })
  await expect.poll(() => source(page)).toBe(note.replace(COUNTER, `${COUNTER}\n\nw1q`))
  await show(page, note)
  await number.click()
  await page.waitForTimeout(700)
  await dragToLine(page, await middle(number), await point(page, "Last.", 4))
  await expect.poll(() => source(page)).toBe(`First.\n\n${DRAWING}\n\n${TABLE}\n\nLast.\n\n${COUNTER}\n`)
  await page.keyboard.type("w26q", { delay: 60 })
  await expect.poll(() => source(page)).toBe(`First.\n\n${DRAWING}\n\n${TABLE}\n\nLast.\n\n${COUNTER}\n\nw26q\n`)
  expectNoErrors(errors)
})

test("a picture and a component among words are dragged with no click on them first", async ({ page }) => {
  await openHarness(page)
  await show(page, `Words ${PICTURE} and ${COUNTER} here.\n\nLast.\n`)
  const among = frameOf(page).locator(".ProseMirror p [data-fluid-object]")
  await clickAt(page, "Last.", 2)
  await page.waitForTimeout(700)
  await drag(page, await middle(among.first()), await point(page, "Last.", 2))
  await expect.poll(() => source(page)).toBe(`Words  and ${COUNTER} here.\n\nLa${PICTURE}st.\n`)
  await drag(page, await middle(among.first().locator("output").first()), await point(page, "Words", 0))
  await expect.poll(() => source(page)).toBe(`${COUNTER}Words  and  here.\n\nLa${PICTURE}st.\n`)
  await expect(refused(page)).toHaveCount(0)
})

test("a component that the note makes keeps a drag of its own, and what is typed next goes after it", async ({ page }) => {
  const errors = await openHarness(page)
  const note = `import { useState } from "react"

export const Knob = () => {
  const [x, setX] = useState(0)
  const pull = (down) => {
    const move = (event) => setX(event.clientX - down.clientX)
    window.addEventListener("mousemove", move)
    window.addEventListener("mouseup", () => window.removeEventListener("mousemove", move), { once: true })
  }
  return <div data-x={x} style={{ width: 300, background: "tan" }}><div onMouseDown={pull} style={{ width: 30, height: 30, marginLeft: x, background: "teal" }} /></div>
}

First.

<Knob />

Last.
`
  await page.evaluate(() => window.renderedHarness.prepareModules({}, false))
  await show(page, note)
  const track = frameOf(page).locator("[data-x]")
  await expect(track).toBeVisible()
  await clickAt(page, "First.", 2)
  await page.waitForTimeout(700)
  const box = (await track.boundingBox())!
  const from = { x: box.x + 15, y: box.y + 15 }
  await drag(page, from, { x: from.x + 90, y: from.y })
  await expect(track).toHaveAttribute("data-x", "90")
  expect(await source(page)).toBe(note)
  await page.keyboard.type("w1q", { delay: 60 })
  await expect.poll(() => source(page)).toBe(note.replace("<Knob />\n", "<Knob />\n\nw1q\n"))
  expectNoErrors(errors)
})

for (const [what, lines] of [["a component", false], ["selected lines with a component among them", true]] as const)
  test(`${what} let go on the page above the first line stays where it was, and selected`, async ({ page }) => {
    const errors = await openHarness(page)
    const note = `First.\n\nTwo words here.\n\n${COUNTER}\n\nLast.\n`
    await show(page, note)
    const number = objects(page).first().locator("output").first()
    if (lines) {
      await clickAt(page, "Two", 0)
      await page.keyboard.down("Shift")
      await clickAt(page, "Last.", 2)
      await page.keyboard.up("Shift")
    } else await number.click()
    await page.waitForTimeout(700)
    const above = await point(page, "First.", 3)
    await drag(page, lines ? await point(page, "Two", 5) : await middle(number), { x: above.x, y: above.y - 20 })
    await page.waitForTimeout(300)
    expect(await source(page)).toBe(note)
    await expect(number).toHaveText("7")
    await page.keyboard.type("w1q", { delay: 60 })
    await expect.poll(() => source(page)).toBe(lines ? "First.\n\nw1qst.\n" : note.replace(COUNTER, `${COUNTER}\n\nw1q`))
    await expect(refused(page)).toHaveCount(0)
    expectNoErrors(errors)
  })

test("a click on a selected component's button counts, also when the mouse slips a little", async ({ page }) => {
  await openHarness(page)
  const note = `First.\n\n${COUNTER}\n\nLast.\n`
  await show(page, note)
  const number = objects(page).first().locator("output").first()
  await number.click()
  await page.waitForTimeout(700)
  const { x, y } = await middle(objects(page).first().getByRole("button", { name: "Increment" }))
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.waitForTimeout(60)
  await page.mouse.move(x + 3, y)
  await page.mouse.move(x + 5, y + 1)
  await page.mouse.up()
  await expect(number).toHaveText("8")
  expect(await source(page)).toBe(note)
})

for (const [where, block, find, moved] of [
  ["a cell", TABLE.replace("one", "one more here"), (page) => frameOf(page).locator("td").first(), TABLE.replace("one", "moreone here")],
  ["a component's text", NOTE, (page) => frameOf(page).getByText("Words here", { exact: true }), NOTE.replace("Words here", "heWordsre")],
] as Array<[string, string, (page: Page) => Locator, string]>)
  test(`a word dragged inside ${where} moves there, and dragged out of it leaves a copy`, async ({ page }) => {
    await openHarness(page)
    const note = `First.\n\n${block}\n\nLast.\n`
    /** The first word, taken by a double click. */
    const word = async () => {
      await show(page, note)
      const at = await pointIn(page, find(page), 1)
      await page.mouse.dblclick(at.x, at.y)
      // The next press is not the third click of one series.
      await page.waitForTimeout(700)
      return pointIn(page, find(page), 1)
    }
    const at = await word()
    await drag(page, at, { ...(await pointIn(page, find(page), 8)), y: at.y })
    await clickAt(page, "First.", 1)
    await expect.poll(async () => (await source(page)).replace(/\n +/g, "\n  ")).toBe(note.replace(block, moved))
    await drag(page, await word(), await point(page, "Last.", 2))
    await clickAt(page, "First.", 1)
    await expect.poll(() => source(page)).toBe(note.replace("Last.", `La${where === "a cell" ? "one" : "Words"}st.`))
    await expect(refused(page)).toHaveCount(0)
  })

test("what is dragged in from another app comes in where it is dropped, as a paste does", async ({ page }) => {
  await openHarness(page)
  /** A drop as the browser reports one from outside: Playwright has none. */
  const drop = async (at: { x: number; y: number }, clip: Record<string, string>) => {
    const frame = (await page.locator("iframe").first().boundingBox())!
    await frameOf(page).locator(".ProseMirror").evaluate((editor, { x, y, clip }) => {
      const data = new DataTransfer()
      for (const [type, value] of Object.entries(clip)) data.setData(type, value)
      const target = document.elementFromPoint(x, y) ?? editor
      for (const type of ["dragenter", "dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data }))
    }, { x: at.x - frame.x, y: at.y - frame.y, clip })
    await settled(page)
  }
  await show(page, "First.\n\nLast.\n")
  await clickAt(page, "First.", 2)
  await drop(await point(page, "Last.", 4), { "text/plain": "## Heading\n\n- a\n- b" })
  await expect.poll(() => source(page)).toBe("First.\n\nLast\n\n## Heading\n\n- a\n- b\n\n.\n")
  await show(page, "First.\n\nLast.\n")
  await drop(await point(page, "Last.", 2), { "text/plain": "plain words " })
  await expect.poll(() => source(page)).toBe("First.\n\nLaplain words st.\n")
  await drop(await point(page, "First.", 5), { "text/uri-list": "https://example.com/a", "text/plain": "https://example.com/a", "text/html": '<a href="https://example.com/a">A page</a>' })
  await expect.poll(() => source(page)).toBe("First[A page](https://example.com/a).\n\nLaplain words st.\n")
  await expect(refused(page)).toHaveCount(0)
})

test("in the app, words dragged out of the note and let go there stay in it, and it goes on taking text", async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.mdx", content: "One two three.\n\nLast.\n" }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
  await showView(page, "Rendered")
  await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
  const word = await point(page, "One two three.", 5)
  const files = (await page.getByRole("navigation", { name: "Workspace files" }).first().boundingBox())!
  // Slowly, over the note's margin, and in one go from its text to the files.
  for (const steps of [30, 1]) {
    await page.mouse.dblclick(word.x, word.y)
    await page.waitForTimeout(700)
    await page.mouse.move(word.x, word.y)
    await page.mouse.down()
    await page.waitForTimeout(250)
    const start = { x: word.x + 12, y: word.y + 2 }, to = { x: files.x + files.width / 2, y: word.y + 60 }
    await page.mouse.move(word.x + 6, word.y + 1)
    await page.mouse.move(start.x, start.y)
    await page.waitForTimeout(60)
    for (let step = 1; step <= steps; step++) {
      await page.mouse.move(start.x + ((to.x - start.x) * step) / steps, start.y + ((to.y - start.y) * step) / steps)
      await page.waitForTimeout(30)
    }
    await page.mouse.move(to.x + 4, to.y + 4)
    await page.waitForTimeout(100)
    await page.mouse.up()
    await page.waitForTimeout(500)
    await expect(line(page)).toHaveCount(0)
    await expect(page.getByText(/^Preview failed/)).toHaveCount(0)
  }
  await clickAt(page, "Last.", 4)
  await page.keyboard.type("!")
  await expect.poll(async () => {
    await press(page, "ControlOrMeta+s")
    return fake.server.content(id, "a.mdx")
  }).toBe("One two three.\n\nLast!.\n")
})

test("in the app, one undo puts a dragged drawing back, and Save stores the move", async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  const note = `First.\n\n${DRAWING}\n\n${TABLE}\n\nLast.\n`, moved = `First.\n\n${TABLE}\n\nLast.\n\n${DRAWING}\n`
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "a.mdx", content: note },
    { op: "put", path: "a.excalidraw", content: '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}' },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
  await showView(page, "Rendered")
  await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
  const stored = async () => {
    await press(page, "ControlOrMeta+s")
    return fake.server.content(id, "a.mdx")
  }
  const drawing = objects(page).filter({ has: page.locator("figure") }).first()
  await select(page, drawing, { x: 6, y: 6 })
  const box = (await drawing.boundingBox())!
  await page.mouse.move(box.x + 6, box.y + 6)
  await page.mouse.down()
  await page.waitForTimeout(250)
  const to = await point(page, "Last.", 4)
  for (let step = 1; step <= 6; step++) await page.mouse.move(box.x + 6 + ((to.x - box.x - 6) * step) / 6, box.y + 6 + ((to.y - box.y - 6) * step) / 6)
  await page.mouse.up()
  await expect.poll(stored).toBe(moved)
  await press(page, "ControlOrMeta+z")
  await expect.poll(stored).toBe(note)
  await press(page, "ControlOrMeta+Shift+z")
  await expect.poll(stored).toBe(moved)
  await expect(refused(page)).toHaveCount(0)
})
