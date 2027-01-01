import type { Locator } from "@playwright/test"
import AxeBuilder from "./axe.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, liveEverywhere, person, quiet, signedIn } from "./fake-supabase.ts"
import { clickAt, expectNoErrors, frameOf as harnessFrame, load, openHarness, paragraph, pasteText, point, pointIn, press, selection, settled, source } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Links in a rendered note. In text the person can edit, a click puts the
// caret there and offers Open link and Edit link; with Cmd or Ctrl, in a table
// or a component, or in a note they only read, it opens the link at once.

test.describe.configure({ timeout: 60_000 })

const FRAME = 'iframe[title="Isolated document preview"]'
const actionsIn = (frame: ReturnType<typeof harnessFrame>) => frame.getByRole("group", { name: "Link actions" })
const boxOf = async (locator: Locator) => (await locator.boundingBox())!
/** The words the actions are over, with a few pixels between lines let off. */
const covered = (panel: Locator) => panel.evaluate((element) => {
  const place = element.getBoundingClientRect()
  const walker = document.createTreeWalker(document.querySelector(".ProseMirror")!, NodeFilter.SHOW_TEXT)
  const words: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const range = document.createRange()
    range.selectNodeContents(node)
    if ([...range.getClientRects()].some((box) => box.right > place.left && box.left < place.right && box.bottom - 3 > place.top && box.top + 3 < place.bottom)) words.push(node.textContent!)
  }
  return words
})
/** The four ways to leave Edit link. The first two are keys. */
const WAYS = ["Enter", "Escape", "Apply link", "Cancel"] as const
const leave = (page: Page, dialog: Locator, way: (typeof WAYS)[number]) =>
  way === "Enter" || way === "Escape" ? page.keyboard.press(way) : dialog.getByRole("button", { name: way }).click()
/** Keep where each link the note opens goes: read it with `opened`. */
const recordOpened = (page: Page) => page.evaluate(() => {
  const seen = window as unknown as { opened: string[] }
  seen.opened = []
  window.addEventListener("message", (event) => {
    const data = event.data as { kind?: unknown; href?: string } | null
    if (data?.kind === "open-link") seen.opened.push(data.href!)
  })
})
const opened = (page: Page) => page.evaluate(() => (window as unknown as { opened: string[] }).opened)
const meets = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

test.describe("writing in and around a link", () => {
  // As in rendered-editing.spec.ts: the harness registers no service worker.
  test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })
  let errors: string[] = []
  test.beforeEach(async ({ page }) => {
    errors = await openHarness(page)
  })
  test.afterEach(async ({ page }) => {
    await expect(page.getByText("Edit not applied")).toHaveCount(0)
    expectNoErrors(errors)
  })
  const actions = (page: Page) => actionsIn(harnessFrame(page))

  test("a click in a link's words puts the caret where it was made, and every letter typed after it goes there", async ({ page }) => {
    const note = (words: string, address: string) => `First words.\n\nKeep [${words}](other.md "A title") in this note.\n\nGo to ${address} now.\n`
    await load(page, note("my **linked** passage", "https://example.com/page"), "mdx", "First words.")
    // The first click in the frame, and typing right after it.
    await clickAt(page, "Keep my linked", "Keep my lin".length)
    await expect(actions(page)).toBeVisible()
    expect((await selection(page)).focus).toEqual({ paragraph: "Keep my linked passage in this note.", offset: "Keep my lin".length })
    await page.keyboard.type("XYZ")
    await expect(actions(page)).toHaveCount(0)
    await clickAt(page, "Go to", "Go to https://exam".length)
    await page.keyboard.type("-two-")
    await settled(page)
    await expect.poll(() => source(page)).toBe(note("my **linXYZked** passage", "https://exam-two-ple.com/page"))
    // Arrow keys go on from the click too, and take the actions away.
    await clickAt(page, "Keep my linXYZked", "Keep my ".length)
    await expect(actions(page)).toBeVisible()
    await press(page, "ArrowRight")
    await expect(actions(page)).toHaveCount(0)
    await page.keyboard.type("1")
    await expect.poll(() => source(page)).toBe(note("my **l1inXYZked** passage", "https://exam-two-ple.com/page"))
  })

  test("a double-click takes a word of a link, and a drag its text, with nothing offered", async ({ page }) => {
    await load(page, "Keep [my linked passage](other.md) here.\n", "md", "Keep")
    const at = await point(page, "Keep", "Keep my lin".length)
    await page.mouse.dblclick(at.x, at.y)
    expect((await selection(page)).text?.trim()).toBe("linked")
    await expect(actions(page)).toHaveCount(0)
    await clickAt(page, "Keep", 1)
    const [from, to] = [await point(page, "Keep", "Keep my ".length), await point(page, "Keep", "Keep my linked".length)]
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 12 })
    await page.mouse.up()
    expect((await selection(page)).text).toContain("inke")
    await expect(actions(page)).toHaveCount(0)
  })

  const words = "Some more words to fill the lines around the link so that there is text on every side of it. "
  for (const [width, where] of [[1280, "a wide window"], [700, "a narrow one"], [390, "a phone's width"]] as const)
    test(`the actions cover no place beside the link, so the next click goes where it is made: ${where}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      const written = `${words.repeat(3)}[the linked words](other.md) ${words.repeat(3).trim()}`
      const plain = written.replace("[the linked words](other.md)", "the linked words")
      await load(page, `Intro words here.\n\n${written}\n\nLast words here.\n`, "md", "Intro")
      const start = plain.indexOf("the linked words")
      const target = start + 6
      // Above and under the link's words: the character there, from where each one is.
      const [above, below] = await paragraph(page, "Some more").evaluate((element, target) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        const boxes: DOMRect[] = []
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          for (let at = 0; at < node.textContent!.length; at++) {
            const range = document.createRange()
            range.setStart(node, at)
            range.setEnd(node, at + 1)
            boxes.push(range.getBoundingClientRect())
          }
        const link = boxes[target]
        const under = (box: DOMRect) => box.width > 0 && Math.abs(box.x - link.x) < 12
        return [boxes.findLastIndex((box) => under(box) && box.y < link.y - 10), boxes.findIndex((box) => under(box) && box.y > link.y + 10)]
      }, target)
      for (const [text, offset] of [["Some more", above], ["Some more", below], ["Some more", start - 4], ["Some more", start + "the linked words".length + 3], ["Intro", 9], ["Last", 8]] as const) {
        await clickAt(page, "Some more", target)
        await expect(actions(page)).toBeVisible()
        const at = await point(page, text, offset)
        const place = await boxOf(actions(page))
        expect(await covered(actions(page))).toEqual([])
        expect(meets(place, { x: at.x - 4, y: at.y - 9, width: 8, height: 18 })).toBe(false)
        await page.mouse.click(at.x, at.y)
        await expect(actions(page)).toHaveCount(0)
        const caret = (await selection(page)).focus!
        expect(caret.paragraph).toContain(text)
        expect(caret.offset).toBe(offset)
        await page.keyboard.type("~")
        await press(page, "Backspace")
        await settled(page)
        await expect.poll(() => source(page)).toBe(`Intro words here.\n\n${written}\n\nLast words here.\n`)
      }
    })

  test("a click after a link that ends a line writes on after it", async ({ page }) => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 })
      await load(page, "Above.\n\nSee [the docs](other.md)\n\nBelow.\n", "md", "See")
      await clickAt(page, "See the docs", 6)
      await expect(actions(page)).toBeVisible()
      const link = await boxOf(harnessFrame(page).getByRole("link", { name: "the docs" }))
      await page.mouse.click(link.x + link.width + 12, link.y + link.height / 2)
      await expect(actions(page)).toHaveCount(0)
      await page.keyboard.type(" first")
      await expect.poll(() => source(page)).toBe("Above.\n\nSee [the docs](other.md) first\n\nBelow.\n")
    }
  })

  test("Edit link on an address Markdown links by itself changes its text too, and brackets come only where it needs them", async ({ page }) => {
    const note = (address: string) => `First words.\n\nGo to ${address} now.\n`
    await load(page, note("https://example.com/page"), "mdx", "First words.")
    const change = async (from: string, to: string) => {
      await harnessFrame(page).getByRole("link", { name: from, exact: true }).click()
      await actions(page).getByRole("button", { name: "Edit link" }).click()
      const dialog = harnessFrame(page).getByRole("dialog", { name: "Edit link" })
      await expect(dialog.getByLabel("Address")).toHaveValue(from)
      await expect(dialog).toContainText("The link's text is its address, so both change.")
      await dialog.getByLabel("Address").fill(to)
      await page.keyboard.press("Enter")
      await expect(dialog).toHaveCount(0)
      await settled(page)
    }
    await change("https://example.com/page", "https://example.org/a_b?c=1&d=2")
    await expect.poll(() => source(page)).toBe(note("https://example.org/a_b?c=1&d=2"))
    await expect(harnessFrame(page).getByRole("link", { name: "https://example.org/a_b?c=1&d=2", exact: true })).toHaveAttribute("href", "https://example.org/a_b?c=1&d=2")
    // The keyboard is back in the note, where the link is.
    await page.keyboard.type("&e=3")
    await expect.poll(() => source(page)).toBe(note("https://example.org/a_b?c=1&d=2&e=3"))
    await change("https://example.org/a_b?c=1&d=2&e=3", "you@example.org")
    await expect.poll(() => source(page)).toBe(note("you@example.org"))
    await expect(harnessFrame(page).getByRole("link", { name: "you@example.org" })).toHaveAttribute("href", "mailto:you@example.org")
    await change("you@example.org", "notes/plan.md")
    await expect.poll(() => source(page)).toBe(note("[notes/plan.md](notes/plan.md)"))
  })

  test("a link in a table or a component opens at once, as it did, and its words keep the caret", async ({ page }) => {
    await load(page, "Words.\n\n| Site |\n| - |\n| [the long words](https://example.com) |\n\n<Callout>\n\nSee [the other words](https://example.com) here.\n\n</Callout>\n", "mdx", "Words.")
    await recordOpened(page)
    for (const [name, count] of [["the long words", 1], ["the other words", 2]] as const) {
      await harnessFrame(page).getByRole("link", { name }).getByText(name).click()
      await expect.poll(async () => (await opened(page)).length).toBe(count)
      await expect(actions(page)).toHaveCount(0)
    }
  })

  test("what is typed as Edit link closes goes where the caret was", async ({ page }) => {
    test.slow()
    const note = (words: string, goes: string, above = "") => `${above}First words here.\n\nKeep [${words}](${goes}) in this.\n`
    const dialog = harnessFrame(page).getByRole("dialog", { name: "Edit link" })
    for (let round = 0; round < 3; round++)
      for (const way of WAYS) {
        await load(page, note("my linked passage", "other.md"), "md", "First words")
        await clickAt(page, "Keep", "Keep my linked".length)
        await actions(page).getByRole("button", { name: "Edit link" }).click()
        await dialog.getByLabel("Link destination").fill("changed.md")
        // The note can change under the dialog: the caret is where it moved to.
        const above = round === 2 ? "New words above.\n\n" : ""
        if (above) {
          await page.evaluate((text) => window.renderedHarness.edit(text), note("my linked passage", "other.md", above))
          await expect(paragraph(page, "New words above")).toBeVisible()
          await expect(harnessFrame(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
        }
        await leave(page, dialog, way)
        await page.keyboard.type("XY")
        await expect(dialog).toHaveCount(0)
        await expect.poll(() => source(page), `${way}, round ${round}`).toBe(note("my linkedXY passage", way === "Enter" || way === "Apply link" ? "changed.md" : "other.md", above))
        // The caret stays there after everything the dialog's closing set off.
        await settled(page)
        await page.keyboard.type("Z")
        await expect.poll(() => source(page), `${way}, round ${round}, later`).toContain("my linkedXYZ passage")
      }
  })

  test("Edit link takes an email address as one, whatever the link was before", async ({ page, appErrors }) => {
    const refusal = "Enter each email address in full, such as me@example.com, with a comma between two."
    appErrors.expect(refusal)
    const dialog = harnessFrame(page).getByRole("dialog", { name: "Edit link" })
    const edit = async (name: string, field: string, to: string) => {
      await harnessFrame(page).getByRole("link", { name, exact: true }).click()
      await actions(page).getByRole("button", { name: "Edit link" }).click()
      await dialog.getByLabel(field).fill(to)
      await page.keyboard.press("Enter")
    }
    const note = (web: string, bare: string, mail: string) => `First words.\n\nSee [the site](${web}) or ask ${bare} or [the team](${mail}).\n`
    await load(page, note("https://example.com", "a@b.org", "mailto:c@d.org"), "md", "First words.")
    await edit("the site", "Link destination", "you@example.org")
    await expect.poll(() => source(page)).toBe(note("mailto:you@example.org", "a@b.org", "mailto:c@d.org"))
    await edit("the team", "Link destination", "c@d.org, e@f.org")
    await expect.poll(() => source(page)).toBe(note("mailto:you@example.org", "a@b.org", "mailto:c@d.org,e@f.org"))
    await edit("a@b.org", "Address", "mailto:a@b.org?subject=Hi there")
    await expect(harnessFrame(page).getByRole("link", { name: "a@b.org?subject=Hi%20there", exact: true })).toHaveAttribute("href", "mailto:a@b.org?subject=Hi%20there")
    await edit("the team", "Link destination", "mailto:the team")
    await expect(dialog.getByRole("alert")).toHaveText(refusal)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
  })

  test("a press by assistive technology, which has no pointer, opens a link at once", async ({ page }) => {
    await load(page, "Keep [my linked passage](other.md) here.\n", "md", "Keep")
    await recordOpened(page)
    // A click event with no pointer behind it, as a screen reader sends.
    await harnessFrame(page).getByRole("link", { name: "my linked passage" }).dispatchEvent("click")
    await expect.poll(() => opened(page)).toEqual(["other.md"])
    await expect(actions(page)).toHaveCount(0)
  })

  test("Open link on a heading of the same note goes to it, and typing goes on in the link", async ({ page }) => {
    const note = (words: string) => `Go [${words}](#deep--wide-again-1) now.\n\n${"Words between.\n\n".repeat(60)}## Deep & *wide*, again\n\nNot this one.\n\n${"Words between.\n\n".repeat(60)}## Deep & wide, again\n\nThe end.\n\n${"Words after.\n\n".repeat(60)}`.trimEnd() + "\n"
    await load(page, note("down there"), "md", "Go")
    await clickAt(page, "Go down there", "Go down".length)
    await actions(page).getByRole("button", { name: "Open link" }).click()
    const heading = harnessFrame(page).getByRole("heading", { name: "Deep & wide, again" })
    await expect(heading.nth(1)).toBeInViewport()
    await expect(heading.nth(0)).not.toBeInViewport()
    await page.keyboard.type("!")
    await expect.poll(() => source(page)).toBe(note("down! there"))
  })

  test("a click with Shift on a link selects up to it, as on any other word", async ({ page }) => {
    await load(page, "Plain words here.\n\nKeep [my linked words](other.md) in this.\n", "md", "Plain words here.")
    await clickAt(page, "Plain words here.", 6)
    await page.waitForTimeout(600)
    const at = await pointIn(page, harnessFrame(page).getByRole("link", { name: "my linked words" }), 3)
    await page.keyboard.down("Shift")
    await page.mouse.click(at.x, at.y)
    await page.keyboard.up("Shift")
    await expect(actions(page)).toHaveCount(0)
    await page.keyboard.insertText("and ")
    await expect.poll(() => source(page)).toBe("Plain and [linked words](other.md) in this.\n")
  })

  test("an address pasted over words links them, and typing goes on after them", async ({ page }) => {
    const editor = harnessFrame(page).locator(".ProseMirror")
    const over = async (text: string, words: string, address: string) => {
      const paragraph = harnessFrame(page).locator(".ProseMirror p").filter({ hasText: words }).first()
      const start = (await paragraph.textContent())!.indexOf(words)
      const [from, to] = [await pointIn(page, paragraph, start), await pointIn(page, paragraph, start + words.length)]
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 4 })
      await page.mouse.up()
      await expect.poll(async () => (await selection(page)).text).toBe(words)
      await pasteText(editor, address)
      await page.keyboard.type(text)
      await settled(page)
    }
    await load(page, "First words.\n\nRead the plan today.\n", "md", "First words.")
    await over("!", "the plan", "https://example.com/plan")
    await expect.poll(() => source(page)).toBe("First words.\n\nRead [the plan](https://example.com/plan)! today.\n")

    // Another address for a link, over its words. Its title stays.
    await load(page, 'Next words.\n\nRead [the plan](old.md "Ours") today.\n', "md", "Next words.")
    await over("", "the plan", " https://example.com/new \n")
    await expect.poll(() => source(page)).toBe('Next words.\n\nRead [the plan](https://example.com/new "Ours") today.\n')

    // Select all, in a note of one paragraph.
    await load(page, "All of it.\n", "md", "All of it.")
    await clickAt(page, "All of it.", 3)
    await page.keyboard.press("ControlOrMeta+a")
    await pasteText(editor, "https://example.com/all")
    await expect.poll(() => source(page)).toBe("[All of it.](https://example.com/all)\n")

    // Over an address the new one takes its place, and so does other text over words.
    await load(page, "Then words.\n\nSee https://example.com/old today.\n", "md", "Then words.")
    await over("", "https://example.com/old", "https://example.com/new")
    await expect.poll(() => source(page)).toBe("Then words.\n\nSee https://example.com/new today.\n")
    await over("", "today", "example.com tomorrow")
    await expect.poll(() => source(page)).toBe("Then words.\n\nSee https://example.com/new example.com tomorrow.\n")

    // With Shift it goes in as text, in the words' place.
    await load(page, "Last words.\n\nRead the plan today.\n", "md", "Last words.")
    await clickAt(page, "Read the plan", "Read ".length)
    await press(page, "Shift+ArrowRight", "the plan".length)
    await page.keyboard.down("Shift")
    await pasteText(editor, "https://example.com/plan")
    await page.keyboard.up("Shift")
    await expect.poll(() => source(page)).toBe("Last words.\n\nRead https://example.com/plan today.\n")
  })

  test("Command+K or Ctrl+K links the words selected, changes the link the caret is in, and can take it off", async ({ page, appErrors }) => {
    const frame = harnessFrame(page)
    await load(page, "First words.\n\nRead the plan today.\n", "mdx", "First words.")
    await clickAt(page, "Read the plan", "Read ".length)
    await press(page, "Shift+ArrowRight", "the plan ".length)
    await page.keyboard.press("ControlOrMeta+k")
    const add = frame.getByRole("dialog", { name: "Add link" })
    await expect(add.getByLabel("Link destination")).toBeFocused()
    await expect(add.getByLabel("Link destination")).toHaveValue("")
    await expect(add.getByRole("button")).toHaveText(["Cancel", "Apply link"])
    // The key again, as when it is held down, opens nothing else.
    await page.keyboard.press("ControlOrMeta+k")
    appErrors.expect("Enter a file path, heading, email link or web address.")
    await page.keyboard.press("Enter")
    await expect(add.getByRole("alert")).toHaveText("Enter a file path, heading, email link or web address.")
    await page.keyboard.type("example.com/plan")
    await page.keyboard.press("Enter")
    await page.keyboard.type("!")
    await expect(add).toHaveCount(0)
    await expect.poll(() => source(page)).toBe("First words.\n\nRead [the plan](https://example.com/plan)! today.\n")

    // The actions that the click offered make way, or they would take the dialog's Escape.
    await clickAt(page, "Read the plan", "Read the".length)
    await expect(actions(page)).toBeVisible()
    await page.keyboard.press("ControlOrMeta+k")
    await expect(actions(page)).toHaveCount(0)
    const edit = frame.getByRole("dialog", { name: "Edit link" })
    await expect(edit.getByLabel("Link destination")).toHaveValue("https://example.com/plan")
    await expect(edit.getByRole("button")).toHaveText(["Remove link", "Cancel", "Apply link"])
    await edit.getByRole("button", { name: "Remove link" }).click()
    await expect(edit).toHaveCount(0)
    await page.keyboard.type("XY")
    await expect.poll(() => source(page)).toBe("First words.\n\nRead theXY plan! today.\n")

    // One letter right before a link is not that link, and a long address goes in whole.
    const long = `https://example.com/?key=${"a".repeat(2100)}`
    await load(page, "Next words.\n\nRead (a[big plan](old.md)) today.\n", "md", "Next words.")
    await clickAt(page, "Read (a", "Read (a".length)
    await page.keyboard.press("Shift+ArrowLeft")
    await page.keyboard.press("ControlOrMeta+k")
    const letter = frame.getByRole("dialog", { name: "Add link" }).getByLabel("Link destination")
    await expect(letter).toHaveValue("")
    await letter.fill(long)
    await letter.press("Enter")
    await expect.poll(() => source(page)).toBe(`Next words.\n\nRead ([a](${long})[big plan](old.md)) today.\n`)

    // All of a note of one paragraph.
    await load(page, "All of it.\n", "md", "All of it.")
    await clickAt(page, "All of it.", 3)
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.press("ControlOrMeta+k")
    await letter.fill("https://example.com/all")
    await letter.press("Enter")
    await expect.poll(() => source(page)).toBe("[All of it.](https://example.com/all)\n")

    // Words with an address in them: that is a link by itself then.
    await load(page, "Other words.\n\nSee [the site https://example.com/a here](old.md) today.\n", "md", "Other words.")
    await clickAt(page, "See the site", "See the".length)
    await page.keyboard.press("ControlOrMeta+k")
    // Tab goes round in the dialog.
    for (const name of ["Remove link", "Cancel", "Apply link"]) {
      await page.keyboard.press("Tab")
      await expect(edit.getByRole("button", { name })).toBeFocused()
    }
    await page.keyboard.press("Tab")
    await expect(edit.getByLabel("Link destination")).toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await expect(edit.getByRole("button", { name: "Apply link" })).toBeFocused()
    await edit.getByRole("button", { name: "Remove link" }).click()
    await expect.poll(() => source(page)).toBe("Other words.\n\nSee the site https://example.com/a here today.\n")
    await expect(frame.getByRole("link")).toHaveText(["https://example.com/a"])
    await page.keyboard.type("XY")
    await expect.poll(() => source(page)).toBe("Other words.\n\nSee theXY site https://example.com/a here today.\n")

    // An address is a link by itself: it can go elsewhere, and be no plain text.
    await load(page, "Next words.\n\nSee https://example.com today.\n", "md", "Next words.")
    await clickAt(page, "See https", "See https".length)
    await page.keyboard.press("ControlOrMeta+k")
    await expect(edit.getByRole("button")).toHaveText(["Cancel", "Apply link"])
    await page.keyboard.press("Escape")
    await expect(edit).toHaveCount(0)
  })

  test("on a phone's width the actions in dense text cover no other link", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    const plain = "Some plain words to fill these lines with. ".repeat(12).trim()
    // Whatever the width of the letters, one of these has a link where the actions would go first.
    for (let words = 0; words < 8; words++) {
      const near = `[${"linked words ".repeat(20)}${"and ".repeat(words)}more](near.md)`
      await load(page, `Note ${words}.\n\n${near}, ${"then ".repeat(8)}[the one](other.md) ${plain}\n`, "md", `Note ${words}.`)
      await harnessFrame(page).getByRole("link", { name: "the one" }).click()
      await expect(actions(page)).toBeVisible()
      const over = await actions(page).evaluate((panel) => {
        const place = panel.getBoundingClientRect()
        const covers = (box: DOMRect) => box.right > place.left && box.left < place.right && box.bottom > place.top && box.top < place.bottom
        return [...document.querySelectorAll(".ProseMirror a")].filter((link) => [...link.getClientRects()].some(covers)).map((link) => link.textContent)
      })
      expect(over).toEqual([])
    }
  })
})

test.describe("in a project", () => {
  const frameOf = (page: Page) => page.frameLocator(`${FRAME}:visible`)
  const actions = (page: Page) => actionsIn(frameOf(page))
  const tail = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.`).join("\n\n")
  const NOTE = `# Links\n\nKeep [my **linked** passage](other.md "A title") in this note.\n\nSee [\`code\` here](other.md) too.\n\n${tail}\n`

  async function openNote(page: Page, { role, path = "note.md", note = NOTE, files = {} }: { role?: "viewer"; path?: string; note?: string; files?: Record<string, string> } = {}) {
    const fake = await fakeSupabase(page)
    const owner = role ? "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f" : person.id
    const id = crypto.randomUUID()
    await fake.server.remote(owner).createProject(id, "Links")
    await fake.server.remote(owner).saveFiles(id, crypto.randomUUID(), [
      { op: "put", path: "note.md", content: note },
      { op: "put", path: "other.md", content: "# Other\n" },
      { op: "put", path: "a new place.md", content: "# A new place\n" },
      ...Object.entries(files).map(([path, content]) => ({ op: "put" as const, path, content })),
    ])
    if (role) fake.server.share(id, person.id, role)
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
    await showView(page, "Rendered")
    if (path === "note.md") await expect(frameOf(page).getByRole("link", { name: "my", exact: true })).toBeVisible({ timeout: 15_000 })
    if (!role) await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
    return { fake, id }
  }

  test.describe("a touch link in an editable note", () => {
    test.use({ hasTouch: true })
    test("the first tap inserts at the tapped character, not after the link", { tag: "@mobile-parity" }, async ({ page }) => {
      const note = NOTE.replace("Keep [my", "Read [draft](other.md) before leaving.\n\nKeep [my")
      const { fake, id } = await openNote(page, { note })
      const link = frameOf(page).getByRole("link", { name: "draft", exact: true })
      const point = await pointIn(page, link, 2, `${FRAME}:visible`)
      await page.touchscreen.tap(point.x, point.y)
      await expect(actions(page).getByRole("button", { name: "Open link" })).toBeVisible()
      await expect(actions(page).getByRole("button", { name: "Edit link" })).toBeVisible()
      await page.keyboard.type("X")
      await expect(frameOf(page).getByRole("link", { name: "drXaft", exact: true })).toBeVisible()
      await page.keyboard.press("ControlOrMeta+s")
      await expect.poll(() => fake.server.content(id, "note.md")).toBe(note.replace("[draft]", "[drXaft]"))
    })
  })

  for (const phone of [false, true]) test.describe(phone ? "phone link return" : "desktop link return", () => {
    test.use({ viewport: { width: phone ? 390 : 1280, height: 844 }, hasTouch: phone })
    test("Back after opening another file resumes typing in the edited link", async ({ page }) => {
      const { fake, id } = await openNote(page)
      const link = frameOf(page).locator("p").first().getByRole("link").first()
      const clickLabel = async (offset: number) => {
        const at = await pointIn(page, link, offset, `${FRAME}:visible`)
        if (phone) await page.touchscreen.tap(at.x, at.y)
        else await page.mouse.click(at.x, at.y)
      }
      await clickLabel(1)
      await page.keyboard.type("X")
      await expect(link).toHaveText("mXy")
      // A second tap in the same spot can select the word. Start a new
      // gesture elsewhere, then return to the exact character in the link.
      if (phone) await frameOf(page).getByText("Paragraph 0.").tap()
      await clickLabel(2)
      const open = actions(page).getByRole("button", { name: "Open link" })
      await expect(open).toBeVisible()
      await (phone ? open.tap() : open.click())
      await expect(page).toHaveURL(/other\.md$/)
      await page.goBack()
      await expect(page).toHaveURL(/note\.md$/)
      await expect(link).toHaveText("mXy")
      await expect(frameOf(page).getByRole("textbox", { name: "Rendered document" })).toBeFocused()
      await page.keyboard.type("Y")
      await expect(link).toHaveText("mXYy")
      await page.keyboard.press("ControlOrMeta+s")
      await expect.poll(() => fake.server.content(id, "note.md")).toBe(NOTE.replace("[my ", "[mXYy "))
    })
  })

  test("a click on a link offers Open link and Edit link, which leave on Escape, on typing and out of sight", async ({ page }) => {
    await openNote(page)
    const link = frameOf(page).getByRole("link", { name: "my", exact: true })
    await link.click()
    await expect(actions(page)).toBeVisible()
    await expect(page.getByRole("tab", { name: "other.md" })).toHaveCount(0)
    const results = await new AxeBuilder({ page }).include([FRAME, ".document-link-actions"]).analyze()
    expect(results.violations.map((violation) => violation.id)).toEqual([])
    await page.keyboard.press("Escape")
    await expect(actions(page)).toHaveCount(0)

    // They follow their link while the note scrolls, and leave with it.
    await link.click()
    const gap = async () => (await boxOf(actions(page))).y - (await boxOf(link)).y
    const before = await gap()
    const scroll = (top: number) => frameOf(page).locator("html").evaluate((_, y) => { (document.scrollingElement ?? document.documentElement).scrollTop = y }, top)
    await scroll(30)
    await expect.poll(async () => Math.abs((await gap()) - before)).toBeLessThan(2)
    await scroll(1500)
    await expect(actions(page)).toHaveCount(0)
    await scroll(0)

    // Somewhere else first: two quick clicks on the link are a double click, which takes a word.
    await frameOf(page).getByText("Paragraph 0.").click()
    await link.click()
    await expect(actions(page)).toBeVisible()
    await page.keyboard.type("!")
    await expect(actions(page)).toHaveCount(0)
  })

  test("Edit link changes only the destination in the note's Markdown", { tag: "@private-draft" }, async ({ page, appErrors }) => {
    const { fake, id } = await openNote(page)
    const link = frameOf(page).getByRole("link", { name: "my", exact: true })
    await link.click()
    await actions(page).getByRole("button", { name: "Edit link" }).click()
    const dialog = frameOf(page).getByRole("dialog", { name: "Edit link" })
    const field = dialog.getByLabel("Link destination")
    await expect(field).toBeFocused()
    await expect(field).toHaveValue("other.md")
    const results = await new AxeBuilder({ page }).include([FRAME, ".document-link-editor"]).analyze()
    expect(results.violations.map((violation) => violation.id)).toEqual([])
    appErrors.expect("Enter a file path, heading, email link or web address.")
    await field.fill("javascript:alert(1)")
    await dialog.getByRole("button", { name: "Apply link" }).click()
    await expect(dialog.getByRole("alert")).toHaveText("Enter a file path, heading, email link or web address.")
    await field.fill("a new place.md")
    await dialog.getByRole("button", { name: "Apply link" }).click()
    await expect(dialog).toHaveCount(0)
    await expect(link).toHaveAttribute("href", "a new place.md")
    // One undo takes it back, and redo makes it again.
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled()
    await page.keyboard.press("ControlOrMeta+z")
    await expect(link).toHaveAttribute("href", "other.md")
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await expect(link).toHaveAttribute("href", "a new place.md")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => fake.server.content(id, "note.md")).toBe(NOTE.replace("(other.md \"", "(<a new place.md> \""))

    await link.click()
    await actions(page).getByRole("button", { name: "Open link" }).click()
    await expect(page.getByRole("tab", { name: "a new place.md" })).toHaveAttribute("aria-selected", "true")
  })

  test("a link made with the keyboard or a paste is one step to undo, and without words the key opens the app's commands", { tag: "@private-draft" }, async ({ page }) => {
    const { fake, id } = await openNote(page, { note: "# Links\n\nKeep [my](other.md) words in this note.\n" })
    const editor = frameOf(page).locator(".ProseMirror")
    const words = () => frameOf(page).getByRole("link", { name: "words", exact: true })
    const clickIn = async (text: string, offset: number, clickCount = 1) => {
      const at = await point(page, text, offset, `${FRAME}:visible`)
      await page.mouse.click(at.x, at.y, { clickCount })
    }
    await clickIn("Keep my words", "Keep my wo".length, 2)
    await page.keyboard.press("ControlOrMeta+k")
    await page.keyboard.type("a new place.md")
    await page.keyboard.press("Enter")
    await expect(words()).toHaveAttribute("href", "a new place.md")
    await page.keyboard.type(" here")
    await expect(editor).toContainText("words here in this note")
    await page.keyboard.press("ControlOrMeta+z")
    await expect(editor).not.toContainText("here")
    await expect(words()).toHaveAttribute("href", "a new place.md")
    await page.keyboard.press("ControlOrMeta+z")
    await expect(words()).toHaveCount(0)

    // Close on the double click above, this one would make four clicks, which select the line.
    await page.waitForTimeout(600)
    await clickIn("Keep my words", "Keep my wo".length, 2)
    await pasteText(editor, "https://example.com/a")
    await expect(words()).toHaveAttribute("href", "https://example.com/a")
    await page.keyboard.press("ControlOrMeta+z")
    await expect(words()).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Shift+z")
    await expect(words()).toHaveAttribute("href", "https://example.com/a")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => fake.server.content(id, "note.md")).toBe("# Links\n\nKeep [my](other.md) [words](https://example.com/a) in this note.\n")

    await clickIn("Keep my words in this note", "Keep my words in th".length)
    await page.keyboard.press("ControlOrMeta+k")
    const commands = page.getByRole("dialog", { name: "Commands" })
    await expect(commands.getByLabel("Search commands")).toBeFocused()
    await expect(frameOf(page).getByRole("dialog")).toHaveCount(0)
    // Closed again, typing goes on where it was.
    await page.keyboard.press("Escape")
    await expect(commands).toHaveCount(0)
    await page.keyboard.type("XY")
    await expect(editor).toContainText("in thXYis note")
  })

  test("a link moved by an agent's edit while its dialog is open is still the one changed", { tag: "@private-draft" }, async ({ page }) => {
    const { fake, id } = await openNote(page)
    await quiet(fake)
    const link = frameOf(page).getByRole("link", { name: "my", exact: true })
    await link.click()
    await actions(page).getByRole("button", { name: "Edit link" }).click()
    const dialog = frameOf(page).getByRole("dialog", { name: "Edit link" })
    const newer = NOTE.replace("# Links\n\n", "# Links\n\nAn agent wrote [this](other.md) above.\n\n")
    await fake.agentChanges.save(person.id, id, "note.md", newer)
    fake.signal(id, fake.server.projects.get(id)!.revision)
    const wrote = frameOf(page).getByText("An agent wrote")
    // A live note shows what others write once the dialog closes.
    if (liveEverywhere) await page.waitForTimeout(3_000)
    else await expect(wrote).toBeVisible()
    await expect(wrote).toHaveCount(liveEverywhere ? 0 : 1)
    await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
    await dialog.getByLabel("Link destination").fill("a new place.md")
    await page.keyboard.press("Enter")
    await expect(dialog).toHaveCount(0)
    await expect(wrote).toBeVisible()
    await expect(link).toHaveAttribute("href", "a new place.md")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => fake.server.content(id, "note.md")).toBe(newer.replace("(other.md \"", "(<a new place.md> \""))
  })

  test("Cmd or Ctrl opens a link at once, and one with code in its words offers only to open it", async ({ page }) => {
    await openNote(page)
    const other = page.getByRole("tab", { name: "other.md" })
    await frameOf(page).getByRole("link", { name: "my", exact: true }).click({ modifiers: ["ControlOrMeta"] })
    await expect(other).toHaveAttribute("aria-selected", "true")
    // The press opened the link only: it selected nothing that typing would replace.
    await page.getByRole("tab", { name: "note.md" }).click()
    expect(await frameOf(page).locator("body").evaluate(() => String(getSelection()))).toBe("")
    await frameOf(page).getByRole("link", { name: "here" }).click()
    await expect(actions(page).getByRole("button")).toHaveText(["Open link"])
    await actions(page).getByRole("button", { name: "Open link" }).click()
    await expect(other).toHaveAttribute("aria-selected", "true")
  })

  test("a viewer's click opens the link", async ({ page }) => {
    await openNote(page, { role: "viewer" })
    await frameOf(page).getByRole("link", { name: "my", exact: true }).click()
    await expect(page.getByRole("tab", { name: "other.md" })).toHaveAttribute("aria-selected", "true")
  })

  test("Open link says when the note has no such heading", async ({ page }) => {
    await openNote(page, { note: NOTE.replace("(other.md \"A title\")", "(#not-here)") })
    await frameOf(page).getByRole("link", { name: "my", exact: true }).click()
    await actions(page).getByRole("button", { name: "Open link" }).click()
    await expect(page.getByText("There's no heading #not-here in this note.")).toBeVisible()
  })

  for (const width of [1280, 390])
    test(`Edit link shows whole in a short embedded note, also with its message: ${width} wide`, async ({ page, appErrors }) => {
      await page.setViewportSize({ width, height: 844 })
      const refusal = "Enter a file path, heading, email link or web address."
      appErrors.expect(refusal)
      await openNote(page, {
        path: "parent.mdx",
        files: { "parent.mdx": '# Parent\n\n<Document src="child.md" title="Child" />\n\nAfter.\n', "child.md": "Only [child link](other.md) and https://e.org/x here.\n" },
      })
      const embed = frameOf(page).locator('[data-document-embed="child.md"] iframe')
      const child = embed.contentFrame()
      await expect(child.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 20_000 })
      const before = (await boxOf(embed)).height
      await child.getByRole("link", { name: "child link" }).click()
      await actionsIn(child).getByRole("button", { name: "Edit link" }).click()
      const dialog = child.getByRole("dialog", { name: "Edit link" })
      const whole = () => expect.poll(async () => {
        const [place, frame] = [await boxOf(dialog), await boxOf(embed)]
        const cut = await dialog.evaluate((element) => element.scrollHeight - element.clientHeight)
        return cut > 0 || place.y < frame.y || place.y + place.height > frame.y + frame.height
      }).toBe(false)
      await whole()
      await dialog.getByLabel("Link destination").fill("javascript:alert(1)")
      await dialog.getByRole("button", { name: "Apply link" }).click()
      await expect(dialog.getByRole("alert")).toHaveText(refusal)
      await whole()
      await dialog.getByRole("button", { name: "Cancel" }).click()
      await expect.poll(async () => (await boxOf(embed)).height).toBe(before)
    })

  test("Edit link opens on screen for a link low in a long embedded note, and that note's missing heading is said", async ({ page }) => {
    const lines = Array.from({ length: 40 }, (_, i) => `Line ${i} has [link ${i}](#not-here).`).join("\n\n")
    await openNote(page, { path: "parent.mdx", files: { "parent.mdx": '# Parent\n\n<Document src="child.md" title="Child" />\n\nAfter.\n', "child.md": `${lines}\n` } })
    const child = frameOf(page).locator('[data-document-embed="child.md"] iframe').contentFrame()
    await expect(child.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 20_000 })
    const height = page.viewportSize()!.height
    // The last link with room for the pointer above the window's edge.
    const link = child.getByRole("link", { name: "link 30", exact: true })
    await link.scrollIntoViewIfNeeded()
    const low = async () => height - (await boxOf(link)).y - (await boxOf(link)).height
    await page.mouse.move(400, height / 2)
    for (let tries = 0; tries < 40 && Math.abs((await low()) - 12) > 8; tries++) {
      const before = await low()
      await page.mouse.wheel(0, 12 - before)
      await expect.poll(low).not.toBe(before)
    }
    expect(await low()).toBeLessThan(60)
    await link.click()
    await actionsIn(child).getByRole("button", { name: "Edit link" }).click()
    const dialog = child.getByRole("dialog", { name: "Edit link" })
    await expect.poll(async () => {
      const box = await boxOf(dialog)
      return box.y >= 0 && box.y + box.height <= height
    }).toBe(true)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await link.click()
    await actionsIn(child).getByRole("button", { name: "Open link" }).click()
    await expect(page.getByText("There's no heading #not-here in this note.").filter({ visible: true })).toBeVisible()
  })

  test("a web address needs no https:// in Edit link, and a double click on Edit link leaves the keyboard in its field", { tag: "@private-draft" }, async ({ page }) => {
    const note = "# Links\n\nKeep [my words](other.md) here.\n\nGo https://e.org/page now.\n"
    const { fake, id } = await openNote(page, { path: "sites.md", files: { "sites.md": note } })
    for (const [name, typed] of [["my words", "google.com"], ["https://e.org/page", "google.com/maps"]]) {
      await frameOf(page).getByRole("link", { name, exact: true }).click()
      await actions(page).getByRole("button", { name: "Edit link" }).dblclick()
      const dialog = frameOf(page).getByRole("dialog", { name: "Edit link" })
      await expect(dialog.getByRole("textbox")).toBeFocused()
      await page.keyboard.press("ControlOrMeta+a")
      await page.keyboard.type(typed)
      await page.keyboard.press("Enter")
      await expect(dialog).toHaveCount(0)
    }
    await expect(frameOf(page).getByRole("link", { name: "https://google.com/maps" })).toBeVisible()
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => fake.server.content(id, "sites.md")).toBe("# Links\n\nKeep [my words](https://google.com) here.\n\nGo https://google.com/maps now.\n")
  })

  for (const [width, touch] of [[390, true], [1024, false]] as const)
    test.describe(`in a long embedded note, ${width} wide`, () => {
      test.use({ viewport: { width, height: 844 }, hasTouch: touch })
      const outer = (page: Page) => page.locator(`${FRAME}:visible`).first()
      /** Open it, and scroll until a link in the middle of it is `down` under the top of what shows the note. */
      async function openLong(page: Page) {
        const lines = Array.from({ length: 40 }, (_, i) => `Line ${i} has [link ${i}](nowhere${i}.md) in it, and more words ${"after it ".repeat(12)}here.`)
        await openNote(page, { path: "parent.mdx", files: { "parent.mdx": '# Parent\n\n<Document src="child.md" title="Child" />\n\nAfter.\n', "child.md": `${lines.join("\n\n")}\n` } })
        const child = frameOf(page).locator('[data-document-embed="child.md"] iframe').contentFrame()
        await expect(child.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 20_000 })
        const link = child.getByRole("link", { name: "link 25", exact: true })
        const scrollTo = async (down: number) => {
          const off = async () => (await boxOf(link)).y - (await boxOf(outer(page))).y - down
          for (let tries = 0; tries < 10 && Math.abs(await off()) > 2; tries++) {
            await frameOf(page).locator("html").evaluate((_, by) => { document.scrollingElement!.scrollTop += by }, await off())
            await page.waitForTimeout(100)
          }
          expect(Math.abs(await off())).toBeLessThanOrEqual(2)
          // Two clicks at one place in a moment are a double click.
          await page.waitForTimeout(600)
        }
        return { child, link, scrollTo }
      }
      const whole = async (page: Page, part: Locator) => {
        const [box, shown] = [await boxOf(part), await boxOf(outer(page))]
        return box.y >= shown.y && box.y + box.height <= shown.y + shown.height
      }

      test("the actions of a link near an edge of the window are on screen", { tag: touch ? "@mobile-parity" : [] }, async ({ page }) => {
        const { child, link, scrollTo } = await openLong(page)
        const { height } = await boxOf(outer(page))
        // Scroll down the note so the phone's header stays out of the way at the top edge.
        for (const down of [height - 40, height - 90, 300, 40, 6]) {
          await scrollTo(down)
          await (touch ? link.tap() : link.click())
          await expect(actionsIn(child)).toBeVisible()
          expect([down, await whole(page, actionsIn(child))]).toEqual([down, true])
          await page.keyboard.press("Escape")
          await expect(actionsIn(child)).toHaveCount(0)
        }
      })

      test("Edit link opens under its link and shows whole, also with its message", async ({ page, appErrors }) => {
        appErrors.expect("Enter a file path, heading, email link or web address.")
        const { child, link, scrollTo } = await openLong(page)
        const { height } = await boxOf(outer(page))
        const dialog = child.getByRole("dialog", { name: "Edit link" })
        for (const down of [200, height - 60]) {
          await scrollTo(down)
          const before = (await boxOf(link)).y
          await (touch ? link.tap() : link.click())
          const button = actionsIn(child).getByRole("button", { name: "Edit link" })
          await (touch ? button.tap() : button.click())
          await expect(dialog.getByRole("textbox")).toBeFocused()
          await expect.poll(() => whole(page, dialog)).toBe(true)
          // With room for it there, the page stays where it was.
          if (down === 200) expect(Math.abs((await boxOf(link)).y - before)).toBeLessThanOrEqual(1)
          await dialog.getByRole("textbox").fill("javascript:x")
          await page.keyboard.press("Enter")
          await expect(dialog.getByRole("alert")).not.toHaveText("")
          await expect.poll(() => whole(page, dialog)).toBe(true)
          await page.keyboard.press("Escape")
          await expect(dialog).toHaveCount(0)
        }
      })
    })

  test("Apply link with the destination left as it was changes nothing", { tag: "@private-draft" }, async ({ page }) => {
    // Typed anew, these would read as email addresses.
    const note = "# Links\n\nA [picture](logo@2x.png), a [page](notes@home.md) and [mail](MAILTO:me@example.com).\n"
    const { fake, id } = await openNote(page, { path: "names.md", files: { "names.md": note } })
    for (const name of ["picture", "page", "mail"]) {
      const link = frameOf(page).getByRole("link", { name })
      const href = await link.getAttribute("href")
      await link.click()
      await actions(page).getByRole("button", { name: "Edit link" }).click()
      const dialog = frameOf(page).getByRole("dialog", { name: "Edit link" })
      await expect(dialog.getByLabel("Link destination")).toHaveValue(href!)
      await dialog.getByRole("button", { name: "Apply link" }).click()
      await expect(dialog).toHaveCount(0)
      await expect(link).toHaveAttribute("href", href!)
    }
    // The next edit, at the caret in the last link, is the only change there is to save.
    await page.keyboard.insertText("More")
    await expect(frameOf(page).locator(".ProseMirror p").first()).toHaveText(/More/)
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect.poll(() => fake.server.content(id, "names.md")).toContain("More")
    expect(fake.server.content(id, "names.md")!.replace("More", "")).toBe(note)
  })

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test("a tap on a link offers both actions on screen, off the link, and Open link shows the file", { tag: "@mobile-parity" }, async ({ page }) => {
      await openNote(page)
      const link = frameOf(page).getByRole("link", { name: "my", exact: true })
      await link.tap()
      const box = await boxOf(actions(page))
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(390)
      expect(await covered(actions(page))).toEqual([])
      await actions(page).getByRole("button", { name: "Open link" }).tap()
      await expect(page).toHaveURL(/other\.md$/)
      await expect(frameOf(page).getByRole("heading", { name: "Other" })).toBeVisible()
    })

    test("typing as Edit link closes goes on in the link", { tag: "@mobile-parity" }, async ({ page }) => {
      await openNote(page)
      const words = frameOf(page).locator(".ProseMirror p").first()
      const text = "Keep my linked passage in this note."
      await expect(words).toHaveText(text)
      for (const way of [...WAYS, ...WAYS]) {
        // Somewhere else first: two quick taps on the link are a double tap, which takes a word.
        await frameOf(page).getByText("Paragraph 0.").tap()
        await frameOf(page).getByRole("link", { name: /^my/ }).tap()
        await actions(page).getByRole("button", { name: "Edit link" }).tap()
        const dialog = frameOf(page).getByRole("dialog", { name: "Edit link" })
        await dialog.getByLabel("Link destination").fill("a new place.md")
        await leave(page, dialog, way)
        await page.keyboard.type("Q")
        await expect(dialog).toHaveCount(0)
        await expect(words, way).toHaveText(/^Keep (?=.*Q)[myQ]+ ?linked passage in this note\.$/)
        await page.keyboard.press("Backspace")
        await expect(words, way).toHaveText(text)
      }
    })
  })
})
