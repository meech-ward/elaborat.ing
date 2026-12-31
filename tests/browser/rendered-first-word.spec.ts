import { expect, type Page, test } from "./fixtures.ts"
import { clickAt, expectNoErrors, frameOf, holdSelection, load, openHarness, paste, pointIn, press, releaseTransactions, settled, source, take } from "./rendered-support.ts"

// Markdown drops a space at the start of a line. When the first word of one
// is deleted or cut, the space after it leaves the note with it, and is back
// when another word is typed or pasted there: the two do not run into one.
// A space typed first there is not on the line either, but the keys that
// follow it do as if it was.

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

test("a first word deleted before the note answers leaves no space after editing elsewhere", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  await load(page, "Top\n\nOne two\n\nEnd\n", "mdx", "Top")
  await clickAt(page, "One two", 1)
  await press(page, "Home")
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await press(page, "Delete", 3)
  await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
  await press(page, "ArrowDown")
  await press(page, "Home")
  await page.keyboard.type("!")
  await press(page, "ArrowUp")
  await press(page, "Home")
  await page.keyboard.type("s")
  await releaseTransactions(page)
  await expect.poll(() => source(page)).toBe("Top\n\nstwo\n\n!End\n")
  await settled(page)
  await expect(editor.locator("p").nth(1)).toHaveText("stwo")
  expectNoErrors(errors)
})

test("another first word typed before the note has answered keeps the space, and an address below keeps its link", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  for (const [typed, line, caret] of [["Plan", "Plan review", 4], ["Plan ", "Plan review", 5], ["Plan a", "Plan a review", 6]] as const) {
    await load(page, "Budget review\n\nSee https://example.com now\n", "mdx", "Budget")
    const at = await pointIn(page, editor.locator("p").first(), 6)
    await page.mouse.click(at.x - 1, at.y)
    await press(page, "Shift+ArrowLeft", 6)
    await page.evaluate(() => { window.transactionGate.enabled = true })
    await press(page, "Backspace")
    await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
    await page.keyboard.type(typed)
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe(`${line}\n\nSee https://example.com now\n`)
    await settled(page)
    await expect(editor.locator("p").first()).toHaveText(line)
    await page.keyboard.type("!")
    await expect.poll(() => source(page)).toBe(`${line.slice(0, caret)}!${line.slice(caret)}\n\nSee https://example.com now\n`)
    await settled(page)
  }
  expectNoErrors(errors)
})

test("a space typed first in place of a line's first word keeps the word typed after it whole, and the space before the next", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  // The next letters before the note has taken the space, and after.
  for (const wait of [false, true]) {
    await load(page, "Budget review\n\nEnd\n", "mdx", "Budget")
    const at = await pointIn(page, editor.locator("p").first(), 6)
    await page.mouse.click(at.x - 1, at.y)
    await press(page, "Shift+ArrowLeft", 6)
    if (!wait) await page.evaluate(() => { window.transactionGate.enabled = true })
    await page.keyboard.type(" ")
    if (wait) await settled(page)
    else await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
    await page.keyboard.type("Plan")
    if (!wait) await releaseTransactions(page)
    // Markdown shows none of the spaces a line starts with.
    await expect.poll(() => source(page)).toMatch(/^ *Plan review\n\nEnd\n$/)
    await settled(page)
    await page.keyboard.type("s")
    await expect.poll(() => source(page)).toMatch(/^ *Plans review\n\nEnd\n$/)
  }
  expectNoErrors(errors)
})

/** The word "Alpha" of a note, selected. */
async function selectWord(page: Page, note: string) {
  await load(page, note, "mdx", "Top")
  const line = frameOf(page).locator(".ProseMirror").locator("h2, p").filter({ hasText: "Alpha" }).first()
  const at = await pointIn(page, line, (await line.textContent())!.indexOf("Alpha") + 2)
  await page.mouse.dblclick(at.x, at.y, { delay: 60 })
}

const KEYS: Record<string, string> = { " ": "Space", "⌫": "Backspace", "←": "ArrowLeft", "⏎": "Enter" }

/** Types as a person does, or at once: "⌫", "←" and "⏎" are the keys, and at "…" the note takes what was typed so far. */
async function type(page: Page, keys: string, atOnce = false) {
  for (const key of keys) {
    if (key !== "…") await page.keyboard.press(KEYS[key] ?? key, { delay: atOnce ? 0 : 50 })
    if (!atOnce) await page.waitForTimeout(key === "…" ? 200 : 50)
    if (key === "…") await settled(page)
  }
}

/** Every notice the page shows from now on, also one that is gone with the next edit. */
async function recordNotices(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seenNotices: seen })
    new MutationObserver(() => {
      const notice = /Edit not applied[^\n]*/.exec(document.body.innerText)?.[0]
      if (notice && notice !== seen.at(-1)) seen.push(notice)
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  return () => page.evaluate(() => (window as unknown as { seenNotices: string[] }).seenNotices)
}

test("Backspace takes back a space typed after a first word that started with one, and the note says nothing of it", async ({ page }) => {
  const errors = await openHarness(page), notices = await recordNotices(page)
  for (const before of ["", "## ", "- ", "> "]) {
    const reads = (line: string) => expect.poll(() => source(page)).toMatch(new RegExp(`^Top\\n\\n${before} *${line}\\n\\nEnd\\n$`))
    await selectWord(page, `Top\n\n${before}Alpha beta gamma\n\nEnd\n`)
    await type(page, " Plan ⌫…")
    await reads("Plan beta gamma")
    await type(page, "ning ⌫…s")
    await reads("Plannings beta gamma")
  }
  expect(await notices()).toEqual([])
  expectNoErrors(errors)
})

for (const [speed, atOnce] of [["at once", true], ["key by key", false]] as const)
  test(`a space and a word typed ${speed} over the only word of a line go in the note also where Markdown has no empty line`, async ({ page }) => {
    const errors = await openHarness(page), notices = await recordNotices(page)
    for (const line of ["- top\n  - Alpha", "- top\n  - Alpha\n  - more\n- other", "- top\n\n  Alpha\n- other", "> Alpha\n>\n> more", '- <Drawing src="a.excalidraw" />\n\n  Alpha\n- other']) {
      await selectWord(page, `Top\n\n${line}\n\nEnd\n`)
      await type(page, " Plan", atOnce)
      await expect.poll(() => source(page)).toBe(`Top\n\n${line.replace("Alpha", "Plan")}\n\nEnd\n`)
      await type(page, "…s")
      await expect.poll(() => source(page)).toBe(`Top\n\n${line.replace("Alpha", "Plans")}\n\nEnd\n`)
    }
    expect(await notices()).toEqual([])
    expectNoErrors(errors)
  })

for (const [place, before] of [["paragraph", ""], ["list item", "- "], ["second line", "Line one\n"]])
  test(`spaces typed first over the first word of a ${place} are what Backspace and the left arrow go back over, one by one`, async ({ page }) => {
    const errors = await openHarness(page), notices = await recordNotices(page)
    for (const keys of ["     Plan", " … …Plan", " …⌫…Plan", " …←Plan", "   ⌫⌫⌫Plan", " Old⌫⌫⌫⌫…Plan"]) {
      await selectWord(page, `Top\n\n${before}Alpha beta gamma\n\nEnd\n`)
      await type(page, keys)
      await expect.poll(() => source(page), keys).toMatch(new RegExp(`^Top\\n\\n${before} *Plan beta gamma\\n\\nEnd\\n$`))
    }
    expect(await notices()).toEqual([])
    expectNoErrors(errors)
  })

test("one Backspace more than was typed over a line's first word joins the line to the one above, and takes no letter of it", async ({ page }) => {
  const errors = await openHarness(page)
  await selectWord(page, "Top\n\nAlpha beta gamma\n\nEnd\n")
  await type(page, " Old⌫⌫⌫⌫⌫…")
  await expect.poll(() => source(page)).toBe("Top beta gamma\n\nEnd\n")
  expectNoErrors(errors)
})

test("spaces typed first on a new line are what Backspace takes back there, not the line above", async ({ page }) => {
  const errors = await openHarness(page)
  await load(page, "Top\n\n> Alpha\n", "mdx", "Top")
  await clickAt(page, "Alpha", 4)
  await press(page, "ArrowRight")
  await type(page, "⏎  ⌫⌫…Plan")
  await expect.poll(() => source(page)).toBe("Top\n\n> Alpha\n>\n> Plan\n")
  // A line that a click under the last block opened.
  await load(page, "Top\n\n- Alpha\n", "mdx", "Top")
  const box = (await page.locator("iframe").boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 40, { delay: 60 })
  await type(page, "  ⌫⌫…Plan")
  await expect.poll(() => source(page)).toBe("Top\n\n- Alpha\n\nPlan\n")
  expectNoErrors(errors)
})

test("Enter after a space typed first over a line's first word is Enter at the start of the line", async ({ page }) => {
  const errors = await openHarness(page), notices = await recordNotices(page)
  for (const [line, left] of [
    ["> Alpha beta", "\n\n> *Plan beta"],
    ["Line one\nAlpha beta", "Line one\n\nPlan beta"],
    ["- top\n\n  Alpha beta\n- other", "- top\n- Plan beta\n- other"],
    ["- top\n  - Alpha beta", "- top\n\n  - \n  - *Plan beta"],
  ])
    for (const atOnce of [true, false]) {
      await selectWord(page, `Top\n\n${line}\n\nEnd\n`)
      await type(page, " ⏎Plan", atOnce)
      await expect.poll(() => source(page)).toMatch(new RegExp(`^Top\\n\\n${left}\\n\\nEnd\\n$`))
    }
  expect(await notices()).toEqual([])
  expectNoErrors(errors)
})

test("an arrow while Markdown drops a space leaves the caret where it moved", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  await load(page, "Top\n\nOne two\n\nEnd\n", "mdx", "Top")
  const at = await pointIn(page, editor.locator("p").filter({ hasText: "One" }), 0)
  await page.mouse.click(at.x, at.y)
  await press(page, "Home")
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await press(page, "Delete", 3)
  await expect.poll(() => editor.locator("p").nth(1).textContent()).toBe(" two")
  await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
  const release = await holdSelection(page)
  await press(page, "ArrowDown")
  await expect.poll(() => editor.evaluate(e => e.ownerDocument.getSelection()?.focusNode?.textContent)).toBe("End")
  await releaseTransactions(page)
  await expect.poll(() => source(page)).toBe("Top\n\ntwo\n\nEnd\n")
  await settled(page)
  await release()
  await page.keyboard.type("!")
  await expect.poll(() => source(page)).toBe("Top\n\ntwo\n\n!End\n")
  expectNoErrors(errors)
})

test("a drawing clicked while Markdown drops a space stays selected", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  for (const object of ["---", '<Drawing src="a.excalidraw" />', "```js\nlet a = 1\n```"]) {
    await load(page, `Top\n\nOne two\n\n${object}\n\nEnd\n`, "mdx", "Top")
    const at = await pointIn(page, editor.locator("p").filter({ hasText: "One" }), 0)
    await page.mouse.click(at.x, at.y)
    await press(page, "Home")
    await page.evaluate(() => { window.transactionGate.enabled = true })
    await press(page, "Delete", 3)
    await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
    const target = editor.locator("> *").nth(2)
    await (object.startsWith("```") ? target.locator(".document-code-label") : target).click()
    await expect(target).toHaveClass(/ProseMirror-selectednode/)
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe(`Top\n\ntwo\n\n${object}\n\nEnd\n`)
    await settled(page)
    await expect(target).toHaveClass(/ProseMirror-selectednode/)
    await page.keyboard.type("After.")
    await expect.poll(() => source(page)).toBe(`Top\n\ntwo\n\n${object}\n\nAfter.\n\nEnd\n`)
    await settled(page)
  }
  expectNoErrors(errors)
})

test("moving across a space that returns with the new first word keeps both sides distinct", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  for (const move of ["ArrowRight", "Shift+ArrowRight"]) {
    await load(page, "Top\n\nOne two\n\nEnd\n", "mdx", "Top")
    const at = await pointIn(page, editor.locator("p").filter({ hasText: "One" }), 3)
    await page.mouse.click(at.x - 1, at.y)
    await press(page, "Shift+ArrowLeft", 3)
    await page.evaluate(() => { window.transactionGate.enabled = true })
    await press(page, "Backspace")
    await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
    await page.keyboard.type("Red")
    const release = await holdSelection(page)
    await press(page, move)
    await expect.poll(() => editor.evaluate(e => e.ownerDocument.getSelection()?.focusOffset)).toBe(4)
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe("Top\n\nRed two\n\nEnd\n")
    await settled(page)
    await release()
    await press(page, "Backspace")
    await expect.poll(() => source(page)).toBe("Top\n\nRedtwo\n\nEnd\n")
    await settled(page)
  }
  expectNoErrors(errors)
})

test("leaving and returning before typing the new first word keeps the space", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  await load(page, "Top\n\nOne two\n\nEnd\n", "mdx", "Top")
  const at = await pointIn(page, editor.locator("p").filter({ hasText: "One" }), 3)
  await page.mouse.click(at.x - 1, at.y)
  await press(page, "Shift+ArrowLeft", 3)
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await press(page, "Backspace")
  await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
  const release = await holdSelection(page)
  await press(page, "ArrowDown")
  await releaseTransactions(page)
  await expect.poll(() => source(page)).toBe("Top\n\ntwo\n\nEnd\n")
  await settled(page)
  await release()
  await press(page, "ArrowUp")
  await press(page, "Home")
  await page.keyboard.type("Red")
  await expect.poll(() => source(page)).toBe("Top\n\nRed two\n\nEnd\n")
  expectNoErrors(errors)
})

test("moving past a leading space before a correction lets typing extend the next word", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  for (const move of ["ArrowRight", "Shift+ArrowRight"]) {
    await load(page, "One able\n", "mdx", "One")
    const at = await pointIn(page, editor.locator("p").first(), 3)
    await page.mouse.click(at.x - 1, at.y)
    await press(page, "Shift+ArrowLeft", 3)
    await page.evaluate(() => { window.transactionGate.enabled = true })
    await press(page, "Backspace")
    await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
    await press(page, move)
    await expect.poll(() => editor.evaluate(e => e.ownerDocument.getSelection()?.focusOffset)).toBe(1)
    await releaseTransactions(page)
    await expect.poll(() => source(page)).toBe("able\n")
    await settled(page)
    await page.keyboard.type("un")
    await expect.poll(() => source(page)).toBe("unable\n")
    await settled(page)
  }
  expectNoErrors(errors)
})

test("typing elsewhere before the correction is delivered releases the first word's space", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  await load(page, "Top\n\nOne two\n\nEnd\n", "mdx", "Top")
  const at = await pointIn(page, editor.locator("p").filter({ hasText: "One" }), 3)
  await page.mouse.click(at.x - 1, at.y)
  await press(page, "Shift+ArrowLeft", 3)
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await press(page, "Backspace")
  await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
  await press(page, "ArrowDown")
  await page.keyboard.type("!")
  await press(page, "ArrowUp")
  await press(page, "Home")
  await page.keyboard.type("s")
  await releaseTransactions(page)
  await expect.poll(() => source(page)).toBe("Top\n\nstwo\n\n!End\n")
  expectNoErrors(errors)
})

test("a second correction keeps the space typed on the far side of a separator", async ({ page }) => {
  const errors = await openHarness(page)
  const editor = frameOf(page).locator(".ProseMirror")
  await load(page, "A b\n", "mdx", "A")
  const at = await pointIn(page, editor.locator("p").first(), 1)
  await page.mouse.click(at.x - 1, at.y)
  await press(page, "Home")
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await press(page, "Delete")
  await expect.poll(() => page.evaluate(() => window.transactionGate.held.length)).toBeGreaterThan(0)
  await press(page, "ArrowRight")
  await press(page, "Space")
  await press(page, "Home")
  await page.keyboard.type("Y")
  await releaseTransactions(page)
  await settled(page)
  await page.keyboard.type("e")
  await expect.poll(() => source(page)).toBe("Ye  b\n")
  expectNoErrors(errors)
})
