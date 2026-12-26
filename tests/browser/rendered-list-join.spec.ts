import { expect, test } from "./fixtures.ts"
import { expectNoErrors, frameOf, load, openHarness, pointIn, press, settled, source } from "./rendered-support.ts"

// Two lists of one kind side by side are one list in Markdown. An edit that
// takes out what stood between two of them leaves one, in the note and on
// screen, where it was refused before.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 90_000 })

const NESTED = "1. one\n   - aa\n   - bb\n2. two\n   - cc\n3. dd\n"
const APART = "- aa\n\nText\n\n- bb\n- cc\n"

test("an item's text joined to a nested item above takes its own list along", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  for (const [word, offset, key] of [["bb", 2, "Delete"], ["two", 0, "Backspace"]] as const) {
    await load(page, NESTED, "mdx", "one")
    const at = await pointIn(page, editor.locator("p", { hasText: word }), 0)
    await page.mouse.click(at.x, at.y)
    if (offset) await press(page, "ArrowRight", offset)
    await press(page, key)
    await expect.poll(() => source(page)).toBe("1. one\n   - aa\n   - bbtwo\n   - cc\n2. dd\n")
    await settled(page)
    await expect(editor.locator("ul > li")).toHaveText(["aa", "bbtwo", "cc"])
    await page.keyboard.type("X")
    await expect.poll(() => source(page)).toBe("1. one\n   - aa\n   - bbXtwo\n   - cc\n2. dd\n")
  }
  expectNoErrors(errors)
})

test("a selection from one list into text or another list is deleted, typed over and split", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  for (const [note, from, to, act, expected] of [
    [APART, ["aa", 1], ["Text", 3], "Backspace", "- at\n- bb\n- cc\n"],
    [APART, ["aa", 1], ["bb", 1], "x", "- axb\n- cc\n"],
    [APART, ["aa", 1], ["bb", 1], "Enter", "- a\n- b\n- cc\n"],
    [NESTED, ["aa", 1], ["two", 1], "Delete", "1. one\n   - awo\n   - cc\n2. dd\n"],
    [NESTED, ["aa", 1], ["two", 1], "x", "1. one\n   - axwo\n   - cc\n2. dd\n"],
    [NESTED, ["aa", 1], ["two", 1], "Enter", "1. one\n   - a\n   - wo\n   - cc\n2. dd\n"],
  ] as const) {
    await load(page, note, "mdx", note === APART ? "Text" : "one")
    const start = await pointIn(page, editor.locator("p", { hasText: from[0] }), from[1]), end = await pointIn(page, editor.locator("p", { hasText: to[0] }), to[1])
    await page.mouse.click(start.x, start.y)
    await page.keyboard.down("Shift")
    await page.mouse.click(end.x, end.y)
    await page.keyboard.up("Shift")
    if (act.length > 1) await press(page, act)
    else await page.keyboard.type(act)
    await expect.poll(() => source(page), { message: `${act} in ${note}` }).toBe(expected)
    await settled(page)
  }
  await expect(frameOf(page).getByRole("alert")).toHaveCount(0)
  expectNoErrors(errors)
})
