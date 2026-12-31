import { expect, test, type Page } from "./fixtures.ts"
import { HARNESS_URL } from "./urls.ts"

// The source editor on live text (tests/browser/harness/source.tsx), while
// someone else changes the same note: nothing typed is lost, doubled or moved,
// and the caret, the selection and the screen stay with the person typing.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 90_000 })

const LETTERS = Array.from({ length: 299 }, (_, index) => "abcdefghijklmnopqrstuvwxyz"[(index * 7 + Math.floor(index / 26)) % 26]).join("")
const filler = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name} line ${index + 1}.`).join("\n")
const NOTE = `# Plan\n\n${filler("Upper", 60)}\n\nMine: \n\n${filler("Lower", 60)}\n`

const live = <T>(page: Page, run: (note: Window["liveSource"]) => T | Promise<T>) => page.evaluate(`(${run.toString()})(window.liveSource)`) as Promise<T>
const text = (page: Page) => live(page, (note) => note.text())
const selections = (page: Page) => live(page, (note) => note.selections())
/** The note as the person sees it: `|` at the caret, or at both ends of the selection. */
async function marked(page: Page) {
  const { source, places } = await page.evaluate(async () => ({ places: await window.liveSource.selections(), source: window.liveSource.text() }))
  const at = places.flatMap(({ anchor, head }) => (anchor === head ? [head] : [anchor, head])).sort((a, b) => b - a)
  return at.reduce((shown, offset) => `${shown.slice(0, offset)}|${shown.slice(offset)}`, source)
}
/** Everything has arrived on both sides, the editor shows it, and nothing failed on the way. */
async function settled(page: Page) {
  await expect.poll(() => live(page, (note) => note.same()), { timeout: 20_000 }).toBe(true)
  expect(await live(page, (note) => note.failures())).toEqual([])
  const [shown, source] = [await live(page, (note) => note.shown()), await text(page)]
  expect(shown.replaceAll("\r\n", "\n")).toBe(source.replaceAll("\r\n", "\n"))
  return source
}
const count = (source: string, words: string) => source.split(words).length - 1
/** What someone else did arrives here. */
async function arrives(page: Page, words: string) {
  await expect.poll(() => text(page)).toContain(words)
}

type Editor = "code" | "touch"
async function open(page: Page, editor: Editor, source: string, format: "md" | "mdx" = "md") {
  // Firefox has no coarse pointer for a test to ask for.
  if (editor === "touch")
    await page.addInitScript(() => {
      const match = window.matchMedia.bind(window)
      window.matchMedia = (query) => match(query === "(pointer: coarse)" ? "all" : query)
    })
  await page.goto(new URL("source.html", HARNESS_URL).href)
  await page.waitForFunction(() => window.liveSource)
  await page.evaluate(([source, format]) => window.liveSource.open(source, format as "md" | "mdx"), [source, format])
  if (editor === "touch") {
    await page.getByRole("button", { name: "Edit source" }).click({ timeout: 30_000 })
    await expect(page.locator(".cm-content")).toBeFocused()
  } else await expect(page.locator(".monaco-editor .view-lines")).toBeVisible({ timeout: 30_000 })
}
/** Puts the caret after the first `words`, or selects them. */
async function place(page: Page, words: string, select = false) {
  const end = (await text(page)).indexOf(words) + words.length
  await page.evaluate(([from, to]) => window.liveSource.select([from, to]), [select ? end - words.length : end, end])
  await expect.poll(() => selections(page)).toEqual([{ anchor: select ? end - words.length : end, head: end }])
}
/** Undo and Redo as a person has them there: keys, or the phone's buttons. */
async function history(page: Page, editor: Editor, direction: "undo" | "redo") {
  if (editor === "touch") await page.getByRole("button", { name: direction === "undo" ? "Undo" : "Redo", exact: true }).click()
  else await page.keyboard.press(direction === "undo" ? "ControlOrMeta+z" : "ControlOrMeta+Shift+z")
}

for (const editor of ["code", "touch"] as const)
  test.describe(editor === "code" ? "the code editor" : "the phone's editor", () => {
    if (editor === "touch") test.use({ viewport: { width: 412, height: 839 }, hasTouch: true })

    for (const slow of [1, 4])
      test(`299 letters arrive in order while someone else edits every 150 ms${slow > 1 ? ", on a slow machine" : ""}`, async ({ page, browserName }) => {
        test.skip(slow > 1 && browserName !== "chromium", "Only Chromium lets a test slow the processor down.")
        test.setTimeout(240_000)
        await open(page, editor, NOTE)
        await place(page, "Mine: ")
        const top = await live(page, (note) => note.caretTop())
        if (slow > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: slow })
        await live(page, (note) => note.startOther("Mine:", 150))
        const moved: number[] = []
        for (const [index, letter] of [...LETTERS].entries()) {
          await page.keyboard.type(letter)
          await page.waitForTimeout(110)
          // While the typed text is on its first line, that line stays where it is.
          if (index < 24 && index % 6 === 5) moved.push(Math.abs((await live(page, (note) => note.caretTop())) - top))
        }
        const turns = await live(page, (note) => note.stopOther())
        const source = await settled(page)
        expect(turns).toBeGreaterThan(60)
        expect(count(source, LETTERS)).toBe(1)
        expect(source).toContain(`Mine: ${LETTERS}\n`)
        // Someone else's edits are all there once too: every word they put in, but for the lines they took away again.
        const numbers = [...source.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])).sort((a, b) => a - b)
        const expected = Array.from({ length: turns }, (_, turn) => turn).filter((turn) => turn % 4 === 1 || turn % 4 === 2 || (turn % 4 === 0 && turn + 3 >= turns))
        expect(numbers).toEqual(expected)
        expect(await marked(page)).toContain(`${LETTERS}|\n`)
        // On a phone the line one types gets too long for the screen, and the caret goes down with it.
        if (editor === "code") expect(Math.max(...moved)).toBeLessThan(3)
      })

    test("the caret stays with its words, and its line stays where it is on screen", async ({ page }) => {
      await open(page, editor, NOTE)
      await place(page, "Mine: ")
      const top = await live(page, (note) => note.caretTop())
      await live(page, (note) => note.before("Upper line 1.", "One.\nTwo.\nThree.\nFour.\n"))
      await arrives(page, "Four.")
      await live(page, (note) => note.remove("Upper line 7.\nUpper line 8.\n"))
      await live(page, (note) => note.after("Lower line 2.", " More."))
      await live(page, (note) => note.before("Mine:", "(Theirs) "))
      await arrives(page, "(Theirs)")
      await settled(page)
      expect(await marked(page)).toContain("(Theirs) Mine: |\n")
      expect(Math.abs((await live(page, (note) => note.caretTop())) - top)).toBeLessThan(2)
      // Text someone puts exactly at the caret comes after it, so the next letter still follows one's own.
      await live(page, (note) => note.after("Mine: ", "theirs"))
      await arrives(page, "theirs")
      expect(await marked(page)).toContain("Mine: |theirs\n")
      await page.keyboard.type("my ")
      expect(await settled(page)).toContain("Mine: my theirs\n")
    })

    test("a selection keeps its words, and leaves out what someone puts beside it", async ({ page }) => {
      await open(page, editor, "# Plan\n\nOne two three four.\n")
      await place(page, "two three", true)
      await live(page, (note) => note.before("two", "1½ "))
      await live(page, (note) => note.after("three", ", 3½"))
      await live(page, (note) => note.after("two", " and a bit"))
      await arrives(page, "and a bit")
      await settled(page)
      expect(await marked(page)).toBe("# Plan\n\nOne 1½ |two and a bit three|, 3½ four.\n")
      // What is typed replaces what is selected.
      await page.keyboard.type("2")
      expect(await settled(page)).toBe("# Plan\n\nOne 1½ 2, 3½ four.\n")
    })

    test("Undo and Redo change only one's own words, and put the caret back", async ({ page }) => {
      await open(page, editor, "# Plan\n\nOne.\n\nTwo.\n")
      await place(page, "One")
      await page.keyboard.type(" mine")
      await settled(page)
      await live(page, (note) => note.after("# Plan", " B"))
      await live(page, (note) => note.after("One mine", " (theirs)"))
      await arrives(page, "(theirs)")
      await place(page, "Two")
      await page.keyboard.type(" too")
      await settled(page)
      await history(page, editor, "undo")
      expect(await marked(page)).toBe("# Plan B\n\nOne mine (theirs).\n\nTwo|.\n")
      await history(page, editor, "undo")
      expect(await marked(page)).toBe("# Plan B\n\nOne| (theirs).\n\nTwo.\n")
      // Nothing of one's own is left, and what others wrote stays.
      await history(page, editor, "undo")
      expect(await settled(page)).toBe("# Plan B\n\nOne (theirs).\n\nTwo.\n")
      await history(page, editor, "redo")
      expect(await marked(page)).toBe("# Plan B\n\nOne mine| (theirs).\n\nTwo.\n")
      await history(page, editor, "redo")
      expect(await marked(page)).toBe("# Plan B\n\nOne mine (theirs).\n\nTwo too|.\n")
      await settled(page)
      // The other person's Undo is theirs.
      await live(page, (note) => note.otherUndo())
      await expect.poll(() => text(page)).not.toContain("(theirs)")
      expect(await settled(page)).toBe("# Plan B\n\nOne mine.\n\nTwo too.\n")
    })

    test("typed text is undone in the editor's own steps", async ({ page }) => {
      await open(page, editor, "Start\n")
      await place(page, "Start")
      await page.keyboard.type(" one two")
      await live(page, (note) => note.before("Start", "Their "))
      await arrives(page, "Their")
      await page.waitForTimeout(1100)
      await page.keyboard.type(" three")
      const steps: string[] = [await settled(page)]
      for (let step = 0; step < 6 && steps.at(-1) !== "Their Start\n"; step++) {
        await history(page, editor, "undo")
        steps.push(await settled(page))
      }
      expect(steps.map((step) => step.trim().split(" ").at(-1))).toEqual(
        // The code editor's step is a word, the phone's ends with a pause.
        editor === "code" ? ["three", "two", "one", "Start"] : ["three", "two", "Start"],
      )
    })

    test("a file with CRLF line ends keeps them", async ({ page }) => {
      await open(page, editor, "# Plan\r\n\r\nOne.\r\nTwo.\r\nThree.\r\n")
      await place(page, "Two")
      await live(page, (note) => note.after("One.", "\r\nOne and a half."))
      await arrives(page, "half")
      await page.keyboard.type("!")
      await page.keyboard.press("Enter")
      await page.keyboard.type("new")
      await live(page, (note) => note.remove("Three.\r\n"))
      await expect.poll(() => text(page)).not.toContain("Three")
      expect(await settled(page)).toBe("# Plan\r\n\r\nOne.\r\nOne and a half.\r\nTwo!\r\nnew.\r\n")
      expect(await marked(page)).toContain("\r\nnew|.\r\n")
    })

    test("composed text is whole, and others' changes wait for it", async ({ page, browserName }) => {
      test.skip(browserName !== "chromium", "Only Chromium lets a test compose text.")
      await open(page, editor, "# Plan\n\nMine: .\n\nEnd.\n")
      await place(page, "Mine: ")
      const input = await page.context().newCDPSession(page)
      await input.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 })
      await live(page, (note) => note.before("Mine", "Theirs. "))
      await live(page, (note) => note.after("# Plan", "\n\nAbove."))
      await expect.poll(() => live(page, (note) => note.composing())).toEqual([true])
      await input.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 })
      await page.waitForTimeout(300)
      expect(await text(page)).not.toContain("Theirs")
      await input.send("Input.insertText", { text: "日本" })
      await arrives(page, "Theirs")
      expect(await settled(page)).toBe("# Plan\n\nAbove.\n\nTheirs. Mine: 日本.\n\nEnd.\n")
      expect(await marked(page)).toContain("日本|.")
      expect(await live(page, (note) => note.composing())).toEqual([true, false])
      await history(page, editor, "undo")
      expect(await settled(page)).toBe("# Plan\n\nAbove.\n\nTheirs. Mine: .\n\nEnd.\n")
    })

    test("a big paste goes in whole, as one step, while someone else types", async ({ page }) => {
      await open(page, editor, "# Plan\n\nMine: .\n\nEnd.\n")
      await place(page, "Mine: ")
      const pasted = filler("Pasted", 4000)
      await live(page, (note) => note.startOther("Mine:", 50))
      await paste(page, editor, pasted)
      await expect.poll(() => text(page)).toContain("Pasted line 4000.")
      await live(page, (note) => note.stopOther())
      const source = await settled(page)
      expect(count(source, `Mine: ${pasted}.\n`)).toBe(1)
      expect(await marked(page)).toContain("Pasted line 4000.|.")
      await history(page, editor, "undo")
      expect(await settled(page)).toBe(source.replace(pasted, ""))
    })

    test("a paste that does not fit is refused whole, and typing goes on", async ({ page }) => {
      await open(page, editor, "# Plan\n\nMine: .\n\nEnd.\n")
      await place(page, "Mine: ")
      await page.keyboard.type("a")
      await paste(page, editor, "x".repeat(2 * 1024 * 1024))
      await expect.poll(() => live(page, (note) => note.refused().length)).toBe(1)
      await page.keyboard.type("b")
      expect(await settled(page)).toBe("# Plan\n\nMine: ab.\n\nEnd.\n")
      expect(await marked(page)).toContain("Mine: ab|.")
    })

    test("random edits from both sides meet, with every character there once", async ({ page }) => {
      test.setTimeout(180_000)
      const seed = Number(process.env.LIVE_SEED ?? Math.floor(Math.random() * 1e9))
      let state = seed
      const random = (below: number) => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0
        return Math.floor((state / 2 ** 32) * below)
      }
      test.info().annotations.push({ type: "seed", description: `LIVE_SEED=${seed}` })
      await open(page, editor, filler("Start", 12) + "\n")
      // Each character is one of its own, so that one that is lost, doubled or moved shows.
      let next = 0x4e00
      const mine: string[] = [], theirs: string[] = []
      const word = (into: string[]) => {
        const made = String.fromCharCode(...Array.from({ length: 1 + random(4) }, () => next++))
        into.push(...made)
        return made
      }
      for (let turn = 0; turn < 120; turn++) {
        const source = await text(page)
        if (random(3)) {
          if (random(3) === 0) {
            const from = random(source.length + 1)
            await page.evaluate((offset) => window.liveSource.select([offset, offset]), from)
          }
          const before = word(theirs)
          const other = page.evaluate(({ at, insert }) => {
            const from = Math.floor(at * (window.liveSource.otherText().length + 1))
            window.liveSource.edit([{ from, to: from, insert }])
          }, { at: random(1000) / 1000, insert: before })
          for (const letter of word(mine)) await page.keyboard.type(letter)
          await other
          if (random(5) === 0) await page.keyboard.press("Enter")
        } else {
          await history(page, editor, random(3) ? "undo" : "redo")
          if (editor === "touch") await page.locator(".cm-content").focus()
        }
      }
      // Everything of one's own that Undo took away comes back or stays away as a whole; nobody's words are touched by it.
      const source = await settled(page)
      for (const character of theirs) expect(count(source, character), `${character}, LIVE_SEED=${seed}`).toBe(1)
      for (const character of mine) expect(count(source, character), `${character}, LIVE_SEED=${seed}`).toBeLessThan(2)
      expect(mine.filter((character) => source.includes(character)).length).toBeGreaterThan(20)
    })
  })

/** Pastes without the computer's own clipboard. */
async function paste(page: Page, editor: Editor, pasted: string) {
  // In Firefox the code editor reads an event's clipboard later, when one that a page made is empty.
  if (editor === "code" && page.context().browser()!.browserType().name() === "firefox") return page.evaluate((pasted) => window.liveSource.paste(pasted), pasted)
  await page.evaluate((pasted) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", pasted)
    const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })
    // Firefox takes no clipboard for an event a page makes.
    Object.defineProperty(event, "clipboardData", { value: clipboardData })
    document.activeElement!.dispatchEvent(event)
  }, pasted)
}

test.describe("the code editor's own tools", () => {
  test("every one of several carets stays, and Undo takes back what they typed together", async ({ page }) => {
    await open(page, "code", "# Plan\n\nred one\nred two\nred three\n")
    const places = await page.evaluate(async () => {
      const source = window.liveSource.text()
      const places = [...source.matchAll(/red/g)].map(({ index }) => [index, index + 3] as [number, number])
      await window.liveSource.select(...places)
      return places.length
    })
    expect(places).toBe(3)
    await live(page, (note) => note.after("# Plan", " B"))
    await live(page, (note) => note.before("red two", "a "))
    await arrives(page, "a red two")
    expect(await marked(page)).toBe("# Plan B\n\n|red| one\na |red| two\n|red| three\n")
    await page.keyboard.type("blue")
    expect(await settled(page)).toBe("# Plan B\n\nblue one\na blue two\nblue three\n")
    expect(await selections(page)).toHaveLength(3)
    await history(page, "code", "undo")
    expect(await settled(page)).toBe("# Plan B\n\nred one\na red two\nred three\n")
  })

  test("others' changes leave the editor's own undo empty", async ({ page }) => {
    await open(page, "code", "# Plan\n\nOne.\n")
    await live(page, (note) => note.after("One", " more"))
    await arrives(page, "One more")
    expect((await live(page, (note) => note.view())).ownUndo).toBe(false)
  })

  test("folded lines stay folded", async ({ page }) => {
    await open(page, "code", `- First\n${filler("  Inside", 5)}\n- Second\n\nMine\n`)
    const lines = page.locator(".monaco-editor .view-lines")
    // Monaco finds what can be folded a moment after the text is there.
    await expect(async () => {
      await place(page, "- First")
      await live(page, (note) => note.run("editor.fold"))
      await expect(lines).not.toContainText("Inside", { timeout: 500 })
    }).toPass()
    await place(page, "Mine")
    await live(page, (note) => note.before("- First", "Above.\n\n"))
    await live(page, (note) => note.after("Inside line 3.", " Changed."))
    await arrives(page, "Changed")
    await page.keyboard.type("!")
    await settled(page)
    await expect(lines).toContainText("Mine!")
    await expect(lines).not.toContainText("Inside")
  })

  test("Find stays open on its match, and its box has an Undo of its own", async ({ page }) => {
    await open(page, "code", "# Plan\n\nneedle one\n\nneedle two\n")
    await place(page, "# Plan")
    await page.keyboard.type("s")
    await live(page, (note) => note.run("actions.find"))
    const find = page.locator(".find-widget textarea").first()
    await expect(find).toBeFocused()
    await find.fill("needle")
    await expect(page.locator(".find-widget .matchesCount")).toHaveText("1 of 2")
    await live(page, (note) => note.before("# Plan", "Above, a needle.\n\n"))
    await arrives(page, "Above")
    await expect(page.locator(".find-widget .matchesCount")).toHaveText(/of 3$/)
    await expect(find).toBeFocused()
    // It started with the word at the caret.
    await page.keyboard.press("ControlOrMeta+z")
    await expect(find).toHaveValue("Plans")
    expect(await settled(page)).toContain("# Plans")
  })

  test("an open suggestion list stays, with the entry that was chosen", async ({ page }) => {
    await open(page, "code", "# Plan\n\n\n\nEnd\n", "mdx")
    await place(page, "# Plan\n\n")
    await page.keyboard.type("<D")
    const rows = page.locator(".suggest-widget.visible .monaco-list-row")
    await expect(rows.first()).toBeVisible()
    await page.keyboard.press("ArrowDown")
    const chosen = page.locator(".suggest-widget.visible .monaco-list-row.focused")
    const entry = await chosen.getAttribute("aria-label")
    // At first others' changes wait for the choice.
    await live(page, (note) => note.before("# Plan", "Above.\n\n"))
    await page.waitForTimeout(500)
    expect(await text(page)).not.toContain("Above")
    // A list that is left open for long holds nobody up, and stays.
    await arrives(page, "Above")
    await expect(chosen).toHaveAttribute("aria-label", entry!)
    await page.keyboard.press("Enter")
    await expect(rows).toHaveCount(0)
    expect(await settled(page)).toMatch(/^Above\.\n\n# Plan\n\n<[A-Z]\w+/)
  })

  test("a plain paste reaches the note before the next edit can cancel it", async ({ page }) => {
    await open(page, "code", "# Plan\n\nThird paragraph.\n\n\n")
    await place(page, "Third paragraph.\n\n")
    const written = await page.evaluate(() => {
      const clipboardData = new DataTransfer()
      clipboardData.setData("text/plain", "Moved about.")
      const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })
      Object.defineProperty(event, "clipboardData", { value: clipboardData })
      document.activeElement!.dispatchEvent(event)
      // The other writer can move the line as soon as this paste returns.
      const text = window.liveSource.text()
      window.liveSource.before("Third", "Second. ")
      return text
    })
    expect(written).toBe("# Plan\n\nThird paragraph.\n\nMoved about.\n")
    await arrives(page, "Second.")
    expect(await settled(page)).toBe("# Plan\n\nSecond. Third paragraph.\n\nMoved about.\n")
    await history(page, "code", "undo")
    expect(await settled(page)).toBe("# Plan\n\nSecond. Third paragraph.\n\n\n")
  })

  test("Enter inside a word never repeats the ending already on the right", async ({ page }) => {
    await open(page, "code", "# Plan\n\nPastelwood\n\n.\n")
    await live(page, note => note.before(".\n", "wood"))
    await arrives(page, "wood.")
    await place(page, "Pastelwood\n\n")
    await page.keyboard.type("Pas")
    await page.keyboard.press("Control+Space")
    const chosen = page.locator(".suggest-widget.visible .monaco-list-row.focused")
    await expect(chosen).toHaveAttribute("aria-label", /^Pastelwood\b/)
    await page.keyboard.type("tel")
    await expect(chosen).toHaveAttribute("aria-label", /^Pastelwood\b/)
    await page.keyboard.press("Enter")
    expect(await settled(page)).toBe("# Plan\n\nPastelwood\n\nPastel\nwood.\n")
    expect(await marked(page)).toContain("Pastel\n|wood.")
  })

  test("a list of the note's own words, which opens by itself, holds nobody up", async ({ page }) => {
    await open(page, "code", "# Plan\n\nparagraph parasol\n\n\n\nEnd\n")
    await place(page, "parasol\n\n")
    await page.keyboard.type("para")
    const list = page.locator(".suggest-widget.visible")
    await expect(list).toBeVisible()
    await live(page, (note) => note.before("# Plan", "Above.\n\n"))
    await expect.poll(() => text(page), { timeout: 1500 }).toContain("Above.")
    await page.keyboard.type("de")
    expect(await settled(page)).toBe("Above.\n\n# Plan\n\nparagraph parasol\n\nparade\n\nEnd\n")
  })
})
