import { expect, test } from "./fixtures.ts"
import { expectNoErrors, frameOf, load, openHarness, paste, pointIn, press, settled, source, take } from "./rendered-support.ts"

// Markdown drops a space at the start of a line. When the first word of one
// is deleted or cut, the space after it leaves the note with it, and is back
// when another word is typed or pasted there: the two do not run into one.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 90_000 })

for (const [what, before, after, offset] of [
  ["a heading", "## ", "", 6],
  ["a list item", "- ", "\n- other", 6],
  ["a line of wrapped text", "First line\n", "", 17],
  ["text before bold", "", "", 6],
] as const)
  test(`the first word of ${what} can be written again`, async ({ page }) => {
    const errors = await openHarness(page)
    const editor = frameOf(page).locator(".ProseMirror"), next = what.includes("bold") ? "**review**" : "review"
    const note = (line: string) => `Top\n\n${before}${line}${after}\n\nEnd\n`
    /** Goes right after the first word. */
    const open = async () => {
      await load(page, note(`Budget ${next}`), "mdx", "Top")
      const at = await pointIn(page, editor.locator("h2, p").filter({ hasText: "Budget" }).first(), offset)
      await page.mouse.click(at.x - 1, at.y)
    }
    const reads = (line: string) => expect.poll(() => source(page)).toBe(note(line))

    // At once, and after the note has taken the delete.
    await open()
    await press(page, "Backspace", 6)
    await page.keyboard.type("Plan")
    await reads(`Plan ${next}`)
    await open()
    await press(page, "Backspace", 6)
    await reads(next)
    await settled(page)
    await page.keyboard.type("Plan", { delay: 60 })
    await reads(`Plan ${next}`)
    // A space typed after it is the one there, also between more words.
    await page.keyboard.type(" B")
    await reads(`Plan B ${next}`)
    await page.keyboard.type(" ")
    await settled(page)
    await reads(`Plan B ${next}`)
    await page.keyboard.type("or ")
    await reads(`Plan B or ${next}`)

    await open()
    await press(page, "Shift+ArrowLeft", 6)
    const clip = await take(editor, "cut")
    await reads(next)
    await settled(page)
    await paste(editor, clip)
    await reads(`Budget ${next}`)
    // The caret is before the space.
    await settled(page)
    await page.keyboard.type("s")
    await reads(`Budgets ${next}`)
    expectNoErrors(errors)
  })

test("Enter between two words and Backspace leaves them as they were", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  for (const wait of [false, true]) {
    await load(page, "Top\n\nBudget review\n\nEnd\n", "mdx", "Top")
    const at = await pointIn(page, editor.locator("p").filter({ hasText: "Budget" }), 6)
    await page.mouse.click(at.x - 1, at.y)
    await press(page, "Enter")
    if (wait) {
      await expect.poll(() => source(page)).toBe("Top\n\nBudget\n\nreview\n\nEnd\n")
      await settled(page)
    }
    await press(page, "Backspace")
    await expect.poll(() => source(page)).toBe("Top\n\nBudget review\n\nEnd\n")
    await settled(page)
  }
  // Away from there, a letter typed before the word is part of it.
  await press(page, "Home")
  await press(page, "Shift+End")
  await press(page, "Backspace")
  await page.keyboard.type("One two")
  await press(page, "Home")
  await press(page, "Delete", 3)
  await settled(page)
  await press(page, "ArrowDown")
  await page.keyboard.type("!")
  await settled(page)
  await press(page, "ArrowUp")
  await press(page, "Home")
  await page.keyboard.type("s")
  await expect.poll(() => source(page)).toMatch(/^Top\n\nstwo\n\n/)
  expectNoErrors(errors)
})
