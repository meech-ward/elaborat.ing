import { expect, test, type Page } from "./fixtures.ts"
import { clickAt, frameOf, openHarness, pasteText, press, releaseTransactions, settled, source, take } from "./rendered-support.ts"

// A live note in the rendered view, on its own: the person types in the frame
// while someone else changes the same text. The person writes small letters
// and everyone else capitals, so the letters of each side can be counted.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })

/** How long a journey types: more letters and seconds are for measuring. */
const SECONDS = Number(process.env.LIVE_SECONDS ?? 15)
const LETTERS = Number(process.env.LIVE_LETTERS ?? 60)
const refused = (page: Page) => page.getByText(/^Edit not applied:/)
const interrupted = (page: Page) => frameOf(page).locator("#source-draft-recovery")
const editor = (page: Page) => frameOf(page).locator(".ProseMirror")
const codeEditor = (page: Page) => frameOf(page).locator("textarea.document-code-editor")

/** Open a live note. */
async function open(page: Page, text: string) {
  await page.evaluate((text) => window.renderedHarness.loadLive(text, "mdx"), text)
  await expect(editor(page)).toHaveAttribute("contenteditable", "true")
  await expect.poll(() => shown(page)).toBe(text)
}
/** Slow the page and the note's frame, which can have a process of its own. */
async function slow(page: Page, rate: number) {
  for (const target of [page, ...page.frames().slice(1)]) {
    const session = await page.context().newCDPSession(target).catch(() => null)
    await session?.send("Emulation.setCPUThrottlingRate", { rate })
  }
}
const shown = (page: Page) => page.evaluate(() => window.renderedHarness.liveShown().document.text)
/** Someone else puts `insert` before (or after) the first `beside` in the note. */
const others = (page: Page, insert: string, beside: string, where: "before" | "after" = "before") =>
  page.evaluate(([insert, beside, where]) => {
    const text = window.renderedHarness.liveText()
    const at = text.indexOf(beside) + (where === "after" ? beside.length : 0)
    window.renderedHarness.others([{ from: at, to: at, insert }])
  }, [insert, beside, where] as const)
/** The view shows all of the live text, nothing waits, and nothing was refused or left over. */
async function allShown(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const { document, incoming } = window.renderedHarness.liveShown()
    return incoming === null && document.text === window.renderedHarness.liveText()
  }), { timeout: 15_000 }).toBe(true)
  await settled(page)
  await expect(refused(page)).toHaveCount(0)
  await expect(interrupted(page)).toHaveCount(0)
}
/** The small letters of the note's text, without the names of components. */
const mine = (text: string) => text.replace(/<\/?[A-Za-z][^>]*>/g, "").replace(/[^a-z]/g, "")
/** `count` small letters in no order that repeats. */
const letters = (count: number) => Array.from({ length: count }, (_, index) => String.fromCharCode(97 + ((index * 7 + Math.floor(index / 26) * 3 + ((index * index) % 11)) % 26))).join("")

const NOTE = `# TITLE

FIRST PARAGRAPH.

THE LINE.

| A | B |
| - | - |
| ONE | TWO |

\`\`\`
CODE ONE
CODE TWO
\`\`\`

<Note title="NAME">

BODY TEXT.

</Note>

<Badge>LABEL</Badge>

LAST PARAGRAPH.
`
/** The places a person can type in, and the text there they click behind. */
const PLACES = {
  "a paragraph": { at: "THE LINE", enter: async (page: Page) => { await clickAt(page, "THE LINE", 3); await press(page, "End") } },
  "a table's cell": { at: "ONE", enter: async (page: Page) => { await frameOf(page).locator("td").first().click(); await press(page, "End") } },
  "a code block": { at: "CODE TWO", enter: async (page: Page) => { await frameOf(page).locator(".document-code").first().getByRole("button", { name: "Edit code" }).click(); await expect(codeEditor(page)).toBeFocused(); await press(page, "End") } },
  "a component's text": { at: "BODY TEXT", enter: async (page: Page) => { await frameOf(page).getByText("BODY TEXT.").click(); await press(page, "End") } },
}

for (const slowed of [1, 4]) for (const [name, { at, enter }] of Object.entries(PLACES))
  test(`no letter typed in ${name} is lost while someone else changes the note${slowed > 1 ? ", on a slow machine" : ""}`, async ({ page, browserName }) => {
    test.skip(slowed > 1 && browserName !== "chromium", "Only Chromium can slow its processor")
    test.setTimeout(60_000 + LETTERS * 600)
    const errors = await openHarness(page)
    await open(page, NOTE)
    if (slowed > 1) await slow(page, slowed)
    await enter(page)
    // Above, in the same text before and after the caret, below, and at the end.
    await page.evaluate((at) => {
      let count = 0
      const window_ = window as unknown as { stopOthers: () => number; behind: number[] }
      window_.behind = []
      const timer = setInterval(() => {
        const text = window.renderedHarness.liveText()
        window_.behind.push(text.length - window.renderedHarness.liveShown().document.text.length)
        const word = `X${count}`
        const places = [
          { from: text.indexOf("FIRST"), insert: `ABOVE ${word}.\n\n` },
          { from: text.indexOf(at), insert: `${word} ` },
          { from: text.indexOf(at) + at.length, insert: ` ${word}` },
          { from: text.indexOf("LAST"), insert: `${word} ` },
          { from: text.length, insert: `\nEND ${word}.\n` },
        ]
        const { from, insert } = places[count++ % places.length]
        window.renderedHarness.others([{ from, to: from, insert }])
      }, 350)
      window_.stopOthers = () => { clearInterval(timer); return count }
    }, at)
    const typed = letters(LETTERS)
    // At its own pace, however long the browser takes for each key.
    const start = Date.now()
    const keys: Promise<void>[] = []
    for (let index = 0; index < typed.length; index++) {
      await page.waitForTimeout(Math.max(0, start + index * 110 - Date.now()))
      keys.push(page.keyboard.press(typed[index]))
    }
    await Promise.all(keys)
    // A component's text goes to the note when it is left.
    await clickAt(page, "FIRST PARAGRAPH", 2)
    const { count, behind } = await page.evaluate(() => {
      const window_ = window as unknown as { stopOthers: () => number; behind: number[] }
      return { count: window_.stopOthers(), behind: window_.behind }
    })
    test.info().annotations.push({ type: "measured", description: `${name} at ${slowed}x: ${Date.now() - start} ms, ${count} changes, characters behind at most ${Math.max(...behind)}` })
    if (process.env.LIVE_LETTERS) console.log(test.info().annotations.at(-1)!.description, JSON.stringify(behind))
    await allShown(page)
    const text = await source(page)
    expect(mine(text)).toBe(typed)
    for (let index = 0; index < count; index++) expect(text.split(new RegExp(`X${index}(?!\\d)`))).toHaveLength(2)
    expect(errors).toEqual([])
  })

/** Whether the caret is behind all the text of its paragraph, cell or line of code. */
const atEnd = (page: Page) => frameOf(page).locator("body").evaluate(() => {
  const element = document.activeElement
  if (element instanceof HTMLTextAreaElement) return /^(?:\n|$)/.test(element.value.slice(element.selectionStart))
  const selection = document.getSelection()!
  const node = selection.focusNode
  const block = (node instanceof Element ? node : node?.parentElement)?.closest("p, td, h1, [contenteditable]")
  if (!node || !block) return false
  const rest = document.createRange()
  rest.selectNodeContents(block)
  rest.setStart(node, selection.focusOffset)
  return rest.toString().trim() === ""
})

for (const seed of [1, 2])
  test(`both edit at random, and every letter of both is in the note once (${seed})`, async ({ page }) => {
    test.setTimeout(60_000 + SECONDS * 3000)
    let state = seed * 7919
    const random = (count: number) => (state = (state * 1103515245 + 12345) & 0x7fffffff) % count
    const errors = await openHarness(page)
    await open(page, NOTE)
    // Everyone else: letters of their own, each one once, put anywhere in the
    // words, some of them taken out again, and whole paragraphs and rows.
    await page.evaluate((seed) => {
      let state = seed * 104729, next = 0x4e00
      const random = (count: number) => (state = (state * 1103515245 + 12345) & 0x7fffffff) % count
      const there: string[] = []
      const letters = (count: number) => Array.from({ length: count }, () => { const letter = String.fromCharCode(next++); there.push(letter); return letter }).join("")
      const change = () => {
        const { liveText, others } = window.renderedHarness
        const text = liveText()
        const kind = random(10)
        if (kind < 6) {
          const places = [...text.replace(/<[^>]*>/g, (tag) => " ".repeat(tag.length)).matchAll(/[A-Z.a-z]/g)].map(({ index }) => index + 1)
          const from = places[random(places.length)]
          others([{ from, to: from, insert: letters(1 + random(3)) }])
        } else if (kind < 7 && there.length > 20) {
          const [letter] = there.splice(random(there.length), 1)
          const from = text.indexOf(letter)
          others([{ from, to: from + 1, insert: "" }])
        } else if (kind < 8) {
          // Before the last paragraph, whose own words can have letters between them by now.
          const from = text.trimEnd().lastIndexOf("\n\n") + 2
          others([{ from, to: from, insert: `NEW ${letters(2)}.\n\n` }])
        } else if (kind < 9) {
          const from = text.indexOf("\n", text.indexOf("| - |")) + 1
          others([{ from, to: from, insert: `| ${letters(1)} | ${letters(1)} |\n` }])
        } else {
          others([{ from: 0, to: 0, insert: `TOP ${letters(1)}.\n\n` }, { from: text.length, to: text.length, insert: `\nEND ${letters(1)}.\n` }])
        }
      }
      let timer = 0
      const soon = () => { timer = window.setTimeout(() => { change(); soon() }, 40 + random(500)) }
      soon()
      Object.assign(window, { stopOthers: () => { clearTimeout(timer); return there } })
    }, seed)
    const words: string[] = []
    const word = () => {
      let count = words.length + 26 ** 3, text = ""
      for (; count > 0; count = Math.floor(count / 26)) text += String.fromCharCode(97 + (count % 26))
      words.push(text)
      return text
    }
    const end = Date.now() + SECONDS * 1000
    while (Date.now() < end) {
      const place = random(8)
      const field = place < 4 ? editor(page).locator("> p") : place < 6 ? frameOf(page).locator("td") : place < 7 ? frameOf(page).getByRole("button", { name: "Edit code" }) : editor(page).getByText("BODY TEXT")
      const count = await field.count()
      // It can move or go as it is clicked: the keys then go where the caret is.
      if (count && !(place === 6 && await codeEditor(page).count())) await field.nth(random(count)).click({ timeout: 2000 }).catch(() => {})
      await press(page, "End")
      // In a paragraph of several lines that is the end of a line, maybe in the middle of a word.
      if (!await atEnd(page)) continue
      for (let bursts = 1 + random(4); bursts > 0; bursts--) {
        await page.keyboard.type(word(), { delay: random(90) })
        const then = random(6)
        if (then === 0 && place < 4) await page.keyboard.press("Enter")
        else if (then === 1) {
          await page.keyboard.press("z")
          await page.keyboard.press("Backspace")
        } else if (then === 2 && place < 4) await pasteText(editor(page), word())
        else await page.keyboard.press("Space")
      }
      await page.waitForTimeout(random(500))
    }
    const there = await page.evaluate(() => (window as unknown as { stopOthers: () => string[] }).stopOthers())
    await editor(page).locator("> p").first().click()
    await page.waitForTimeout(500)
    await allShown(page)
    const text = await source(page)
    if (process.env.LIVE_SECONDS) console.log(`random ${seed}: ${words.length} words typed, ${there.length} letters of others, ${text.length} characters`)
    for (const letter of there) expect(text.split(letter), `the others' letter ${letter}`).toHaveLength(2)
    const own = text.replace(/[\u4e00-\u9fff]/g, "")
    for (const word of words) expect(own.split(word), `the word ${word}`).toHaveLength(2)
    expect(mine(text)).toHaveLength(words.join("").length)
    // The screen is what the note shows when it is opened now.
    const words_ = () => editor(page).evaluate((element) => (element as HTMLElement).innerText.replace(/\s+/g, " ").trim())
    const screen = await words_()
    await open(page, text)
    await expect.poll(words_).toBe(screen)
    expect(errors).toEqual([])
  })

/** Where the caret's line is on screen, in the frame. */
const caretTop = (page: Page) => frameOf(page).locator("body").evaluate(() => {
  const range = document.getSelection()!.getRangeAt(0).cloneRange()
  range.collapse(false)
  return (range.getClientRects()[0] ?? (range.startContainer as Element).getBoundingClientRect()).top
})
const topOf = (page: Page, text: string) => frameOf(page).locator("p").filter({ hasText: text }).first().evaluate((element) => element.getBoundingClientRect().top)
const LONG = `# TITLE\n\n${Array.from({ length: 60 }, (_, index) => `PARAGRAPH ${index} OF A NOTE LONG ENOUGH TO SCROLL.`).join("\n\n")}\n`
/** Someone else adds a paragraph right under the title, and the view shows it. */
async function addAbove(page: Page, index: number) {
  await others(page, `ADDED ${index}.\n\n`, "PARAGRAPH 0 ")
  await expect.poll(() => shown(page)).toContain(`ADDED ${index}.`)
}

test.describe("the person's place", () => {
  for (const [where, index] of [["at the top of the note", 1], ["in the middle of it", 30]] as const)
    test(`the line being typed in stays where it is ${where} while paragraphs are added above`, async ({ page }) => {
      await openHarness(page)
      await open(page, LONG)
      await clickAt(page, `PARAGRAPH ${index} `, 4)
      await press(page, "End")
      await page.keyboard.type("ab")
      const before = await caretTop(page)
      for (let count = 0; count < 6; count++) {
        await addAbove(page, count)
        expect(Math.abs((await caretTop(page)) - before)).toBeLessThanOrEqual(1)
      }
      await page.keyboard.type("cd")
      await allShown(page)
      expect(await source(page)).toContain(`PARAGRAPH ${index} OF A NOTE LONG ENOUGH TO SCROLL.abcd\n`)
      expect(Math.abs((await caretTop(page)) - before)).toBeLessThanOrEqual(1)
    })

  test("so does the text being read, with the caret nowhere", async ({ page }) => {
    await openHarness(page)
    await open(page, LONG)
    await frameOf(page).locator("body").evaluate(() => { document.scrollingElement!.scrollTop = 700 })
    const read = await frameOf(page).locator("body").evaluate(() => [...document.querySelectorAll("p")].find((element) => element.getBoundingClientRect().top > 0)!.textContent)
    const before = await topOf(page, read)
    for (let count = 0; count < 6; count++) await addAbove(page, count)
    expect(Math.abs((await topOf(page, read)) - before)).toBeLessThanOrEqual(1)
  })

  test("a selected word stays selected while both sides of it change, in a paragraph and in a cell", async ({ page }) => {
    await openHarness(page)
    await open(page, "ONE TWO SELECTED THREE FOUR.\n\n| A | B |\n| - | - |\n| CELL WORD HERE | TWO |\n")
    const selected = () => frameOf(page).locator("body").evaluate(() => document.getSelection()!.toString())
    for (const [text, word, before, after] of [["p", "SELECTED", "ONE", "FOUR"], ["td", "WORD", "CELL", "HERE"]]) {
      await frameOf(page).locator(text).first().evaluate((element) => element.scrollIntoView())
      const box = await frameOf(page).locator(text).first().evaluate((element, word) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent!.indexOf(word)
          if (at < 0) continue
          const range = document.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + word.length)
          const { x, y, width, height } = range.getBoundingClientRect()
          return { x: x + width / 2, y: y + height / 2 }
        }
        throw new Error("no such word")
      }, word)
      const frame = (await page.locator('iframe[title="Isolated document preview"]').boundingBox())!
      await page.mouse.dblclick(frame.x + box.x, frame.y + box.y)
      await expect.poll(async () => (await selected()).trim()).toBe(word)
      const exact = await selected()
      await others(page, "MORE ", before)
      await others(page, " MORE", after, "after")
      await expect.poll(() => shown(page)).toContain(`${after} MORE`)
      expect(await selected()).toBe(exact)
    }
    await allShown(page)
  })

  test("a selected drawing stays selected, and what is typed goes under it", async ({ page }) => {
    await openHarness(page)
    await open(page, 'TOP.\n\n<Drawing src="a.excalidraw" />\n\nEND.\n')
    await clickAt(page, "TOP.", 1)
    await press(page, "ArrowDown")
    await expect(frameOf(page).locator(".ProseMirror-selectednode")).toHaveCount(1)
    await others(page, "ADDED.\n\n", "TOP.")
    await others(page, " MORE", "TOP.", "after")
    await expect.poll(() => shown(page)).toContain("ADDED.")
    await expect(frameOf(page).locator(".ProseMirror-selectednode")).toHaveCount(1)
    await page.keyboard.type("abc")
    await allShown(page)
    expect(await source(page)).toBe('ADDED.\n\nTOP. MORE\n\n<Drawing src="a.excalidraw" />\n\nabc\n\nEND.\n')
  })
})

test.describe("typed while someone else writes", () => {
  test("text typed in a paragraph someone deletes or writes again is kept there", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nGOING AWAY.\n\nLAST.\n")
    await clickAt(page, "GOING", 5)
    await page.keyboard.type("abc")
    await expect.poll(() => source(page)).toContain("GOINGabc AWAY")
    await page.evaluate(() => { window.transactionGate.enabled = true })
    await page.keyboard.type("d")
    await page.waitForFunction(() => window.transactionGate.held.length > 0)
    await page.evaluate(() => window.renderedHarness.othersWrite("FIRST.\n\nLAST.\n"))
    await page.keyboard.type("ef")
    await releaseTransactions(page)
    await page.keyboard.type("gh")
    await allShown(page)
    const text = await source(page)
    expect(mine(text)).toBe("defgh")
    expect(text).toContain("FIRST.")
    expect(text).toContain("LAST.")
  })

  test("an edit on its way is of the text it was made in", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n")
    await clickAt(page, "THE LINE", 3)
    await page.evaluate(() => { window.transactionGate.enabled = true })
    await page.keyboard.type("a")
    await page.waitForFunction(() => window.transactionGate.held.length > 0)
    await others(page, "ABOVE. ", "FIRST")
    await others(page, "MORE ", "THE LINE")
    await page.waitForTimeout(600)
    await page.keyboard.type("bc")
    await releaseTransactions(page)
    await allShown(page)
    expect(await source(page)).toBe("ABOVE. FIRST.\n\nMORE THEabc LINE.\n")
  })

  test("newer text the view took goes on from there, with an even newer one on its way", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n")
    await clickAt(page, "THE LINE", 8)
    // The page hears late that the view took the first one, and has made another for the same text by then.
    await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
    await others(page, "ONE ", "FIRST")
    await expect(editor(page)).toContainText("ONE FIRST.")
    await others(page, "TWO ", "FIRST")
    await page.waitForTimeout(800)
    await page.keyboard.type("abc")
    await releaseTransactions(page)
    await page.keyboard.type("def")
    await allShown(page)
    expect(await source(page)).toBe("ONE TWO FIRST.\n\nTHE LINEabcdef.\n")
    await expect(editor(page)).toContainText("ONE TWO FIRST.")
  })

  test("a long note shows what others write to someone who types without a pause", async ({ page }) => {
    test.setTimeout(120_000)
    await openHarness(page)
    await open(page, `THE LINE.\n\n${Array.from({ length: 3000 }, (_, index) => `PARAGRAPH ${index} OF A LONG NOTE.`).join("\n\n")}\n`)
    await clickAt(page, "THE LINE", 8)
    // The text is asked for between keys, never waited for: a wait would be a pause.
    let typed = "", seen = -1
    const text = letters(400)
    for (let index = 0; index < text.length && (seen < 0 || index < seen + 10); index++) {
      if (index === 10) await others(page, "NEWS ", "PARAGRAPH 1 ")
      await page.keyboard.press(text[index])
      typed += text[index]
      if (seen < 0 && (await shown(page)).includes("NEWS ")) seen = index
      await page.waitForTimeout(30)
    }
    expect(seen, "shown while the person typed").toBeGreaterThan(0)
    if (process.env.LIVE_LETTERS) console.log(`shown ${seen - 10} letters later`)
    await allShown(page)
    expect(await source(page)).toContain(`THE LINE${typed}.`)
  })

  test("a final Undo still answers typing when the previous change is on its way to the frame", async ({ page }) => {
    await openHarness(page)
    await open(page, "THE LINE.\n")
    await clickAt(page, "THE LINE", 3)
    await page.keyboard.type("abc")
    await allShown(page)
    await expect.poll(() => shown(page)).toBe("THEabc LINE.\n")
    // Hold the last real Undo in transit. Ask again while the frame is
    // waiting for it and there is nothing left in the note to undo.
    await page.evaluate(() => {
      const proto = MessagePort.prototype
      const post = proto.postMessage
      proto.postMessage = function (this: MessagePort, ...args: Parameters<typeof post>) {
        const message = args[0]
        if (message?.kind === "render" && message.fluid?.over?.undone) {
          proto.postMessage = post
          window.addEventListener("deliver-undo", () => Reflect.apply(post, this, args), { once: true })
          document.body.dataset.undoWaiting = "yes"
        } else Reflect.apply(post, this, args)
      } as typeof post
    })
    await press(page, "ControlOrMeta+z")
    await expect(page.locator("body")).toHaveAttribute("data-undo-waiting", "yes")
    await press(page, "ControlOrMeta+z")
    await page.keyboard.type("q")
    await expect.poll(() => page.evaluate(() => window.frameMessages.filter(m => m.kind === "fluid-history").length)).toBe(2)
    await page.evaluate(() => new Promise<void>(resolve => setTimeout(() => {
      window.dispatchEvent(new Event("deliver-undo"))
      resolve()
    }, 0)))
    await expect.poll(() => shown(page)).toBe("THEq LINE.\n")
    await allShown(page)
    expect(await source(page)).toBe("THEq LINE.\n")
  })

  test("undo and redo take back only the person's own, and typing goes on where they left it", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n\nLAST.\n")
    await clickAt(page, "THE LINE", 3)
    await page.keyboard.type("abc")
    await allShown(page)
    await others(page, "THEIRS. ", "FIRST")
    await expect.poll(() => shown(page)).toContain("THEIRS.")
    await page.waitForTimeout(800)
    await page.keyboard.type("def")
    await allShown(page)
    const all = await source(page)
    expect(all).toBe("THEIRS. FIRST.\n\nTHEabcdef LINE.\n\nLAST.\n")
    await press(page, "ControlOrMeta+z")
    await expect.poll(() => shown(page)).toBe("THEIRS. FIRST.\n\nTHEabc LINE.\n\nLAST.\n")
    await press(page, "ControlOrMeta+z")
    await expect.poll(() => shown(page)).toBe("THEIRS. FIRST.\n\nTHE LINE.\n\nLAST.\n")
    await others(page, "MORE. ", "LAST")
    await press(page, "ControlOrMeta+Shift+z")
    await press(page, "ControlOrMeta+Shift+z")
    await expect.poll(() => shown(page)).toBe("THEIRS. FIRST.\n\nTHEabcdef LINE.\n\nMORE. LAST.\n")
    await press(page, "ControlOrMeta+z")
    await page.keyboard.type("xyz")
    await allShown(page)
    expect(await source(page)).toBe("THEIRS. FIRST.\n\nTHEabcxyz LINE.\n\nMORE. LAST.\n")
    // With nothing left to undo, the keys typed after it still go in.
    await press(page, "ControlOrMeta+z", 5)
    await page.keyboard.type("q")
    await allShown(page)
    expect(mine(await source(page))).toBe("q")
  })

  test("undo in a block just made from a typed fence takes back its code, then the block, and then the fence", async ({ page }) => {
    await openHarness(page)
    await open(page, "Top\n")
    await clickAt(page, "Top", 1)
    await press(page, "End")
    await press(page, "Enter")
    await page.keyboard.type("```js")
    await press(page, "Enter")
    await expect(frameOf(page).locator(".document-code textarea")).toBeFocused()
    await page.keyboard.type("let a = 1")
    await expect.poll(() => source(page)).toBe("Top\n\n```js\nlet a = 1\n```\n")
    const fence = frameOf(page).locator("p").filter({ hasText: /^```js$/ })
    for (let step = 0; step < 12 && !(await fence.isVisible()); step++) {
      await press(page, "ControlOrMeta+z")
      await page.waitForTimeout(300)
    }
    await expect(fence).toBeVisible()
    await expect(frameOf(page).locator(".document-code textarea")).toHaveCount(0)
    await allShown(page)
  })

  test("code typed in a block just made is in the note before its colors are made", async ({ page }) => {
    test.slow()
    type Colors = { colors: { slow: boolean; held: (() => void)[] | null } }
    // As on a busy computer: the colors come just after the code was typed, and take long to make.
    await page.addInitScript(() => {
      const { colors } = Object.assign(window as unknown as Colors, { colors: { slow: true, held: [] } } as Colors)
      const post = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function (this: MessagePort, message: { kind?: string; code?: string }, ...rest: []) {
        const go = () => post.call(this, message, ...rest)
        if (message?.kind !== "module") return go()
        message.code += `;{ const make = module.exports.highlightCode; module.exports = { highlightCode: (...code) => {
          for (const until = performance.now() + 15_000; colors.slow && performance.now() < until;);
          return make(...code)
        } } }`
        if (colors.held) colors.held.push(go)
        else go()
      }
    })
    await openHarness(page)
    await open(page, "Top\n")
    await clickAt(page, "Top", 1)
    await press(page, "End")
    await press(page, "Enter")
    await page.keyboard.type("```js")
    await press(page, "Enter")
    await expect(frameOf(page).locator(".document-code textarea")).toBeFocused()
    await page.waitForFunction(() => (window as unknown as Colors).colors.held?.length)
    await page.keyboard.type("let a = 1")
    await page.evaluate(() => {
      const { colors } = window as unknown as Colors
      for (const go of colors.held ?? []) go()
      colors.held = null
    })
    await expect.poll(() => source(page)).toBe("Top\n\n```js\nlet a = 1\n```\n")
    await page.frames().at(-1)!.evaluate(() => { (window as unknown as Colors).colors.slow = false })
    await press(page, "ControlOrMeta+Enter")
    await expect(frameOf(page).locator(".document-code-highlight")).toHaveText("let a = 1")
    await page.keyboard.type("Below.")
    await expect.poll(() => source(page)).toBe("Top\n\n```js\nlet a = 1\n```\n\nBelow.\n")
    await allShown(page)
  })

  test("a new line and a line break held for text go on in the newer text", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n")
    await clickAt(page, "THE LINE", 2)
    await press(page, "End")
    await page.keyboard.press("Shift+Enter")
    await others(page, "ABOVE. ", "FIRST")
    await others(page, "MORE ", "THE LINE")
    await expect.poll(() => shown(page)).toContain("MORE")
    await page.keyboard.type("ab")
    await expect.poll(async () => mine(await source(page))).toBe("ab")
    expect(await source(page)).toMatch(/^ABOVE\. FIRST\.\n\nMORE THE LINE\.(\\| {2,})\nab\n$/)
    await page.keyboard.press("Enter")
    await others(page, "AGAIN ", "ABOVE")
    await expect.poll(() => shown(page)).toContain("AGAIN")
    await page.keyboard.type("cd")
    await allShown(page)
    expect(await source(page)).toMatch(/\nab\n\ncd\n$/)
  })

  test("a paste and a cut are made in the note as it is", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n\nLAST.\n")
    await clickAt(page, "THE LINE", 3)
    await others(page, "ABOVE. ", "FIRST")
    await pasteText(editor(page), "- one\n- two")
    await others(page, "BELOW. ", "LAST")
    await page.keyboard.type("x")
    await allShown(page)
    expect(mine(await source(page))).toBe("onetwox")
    await press(page, "Shift+ArrowLeft")
    await others(page, "MORE. ", "FIRST")
    const cut = await take(editor(page), "cut")
    expect(cut["text/plain"].trim()).toBe("x")
    await allShown(page)
    const text = await source(page)
    expect(mine(text)).toBe("onetwo")
    for (const word of ["ABOVE.", "BELOW.", "MORE."]) expect(text.split(word)).toHaveLength(2)
  })

  for (const [name, text, field, was, more] of [
    ["a title", '<Note title="HEADING">BODY</Note>\n', "Note title", "HEADING", 'title="NEW HEADINGabc"'],
    ["a component's number", "<Counter initial={7} />\n", "initial", "7", "initial={712}"],
  ] as const)
    test(`${name} someone else changes keeps what is typed in it`, async ({ page }) => {
      await openHarness(page)
      await open(page, `TOP.\n\n${text}\nEND.\n`)
      const input = frameOf(page).getByRole("textbox", { name: field })
      if (field === "Note title") await frameOf(page).getByRole("button", { name: "Edit Note title" }).click()
      await input.click()
      await press(page, "End")
      await page.keyboard.type(was === "7" ? "12" : "abc")
      await others(page, "ABOVE. ", "TOP")
      await expect.poll(() => shown(page)).toContain("ABOVE.")
      if (was === "7") await page.evaluate(() => window.renderedHarness.othersWrite(window.renderedHarness.liveText().replace("{7}", "{9}")))
      else await others(page, "NEW ", was)
      await page.waitForTimeout(600)
      await expect(input).toBeFocused()
      await page.keyboard.press("Enter")
      await allShown(page)
      expect(await source(page)).toContain(more)
    })

  test("a text being composed is not interrupted, and newer text shows after it", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "composes over CDP")
    await openHarness(page)
    await open(page, NOTE)
    const cdp = await page.context().newCDPSession(page)
    for (const enter of [PLACES["a paragraph"], PLACES["a table's cell"], PLACES["a component's text"]].map((place) => place.enter)) {
      await enter(page)
      await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 })
      await others(page, "WAITS ", "FIRST")
      await page.waitForTimeout(700)
      expect(await shown(page)).not.toContain("WAITS")
      await cdp.send("Input.imeSetComposition", { text: "nih", selectionStart: 3, selectionEnd: 3 })
      await cdp.send("Input.insertText", { text: "nihao" })
      await expect.poll(() => shown(page)).toContain("WAITS")
      await page.evaluate(() => window.renderedHarness.othersWrite(window.renderedHarness.liveText().replace("WAITS ", "")))
      await expect.poll(() => shown(page)).not.toContain("WAITS")
    }
    await clickAt(page, "LAST PARAGRAPH", 2)
    await allShown(page)
    expect(mine(await source(page))).toBe("nihao".repeat(3))
  })

  test("the list of components stays open, with its row", async ({ page }) => {
    await openHarness(page)
    await open(page, "TOP.\n\nEND.\n")
    await clickAt(page, "TOP.", 2)
    await press(page, "End")
    await page.keyboard.press("Enter")
    await page.keyboard.type("<Ca")
    const rows = frameOf(page).locator(".component-popup [role=option]")
    await expect(rows.first()).toBeVisible()
    await page.keyboard.press("ArrowDown")
    const row = await frameOf(page).locator(".component-popup [aria-selected=true]").textContent()
    await others(page, "ABOVE.\n\n", "TOP")
    await expect.poll(() => shown(page)).toContain("ABOVE.")
    await expect(rows.first()).toBeVisible()
    await expect(frameOf(page).locator(".component-popup [aria-selected=true]")).toHaveText(row!)
  })
})

const TABLE = "FIRST.\n\n| A | B |\n| - | - |\n| ONE | TWO |\n| THREE | FOUR |\n\nLAST.\n"
const NOTED = 'FIRST.\n\n<Note title="NAME">\n\nBODY TEXT.\n\n</Note>\n\nLAST.\n'
const FENCED = "FIRST.\n\n```js\nCODE ONE\nCODE TWO\n```\n\nLAST.\n"
const LINES = "FIRST.\n\nTHE LINE HERE.\n\nLAST.\n"
const cellOf = (word: string) => async (page: Page) => { await frameOf(page).locator("td").filter({ hasText: word }).click(); await press(page, "End") }
const behind = (word: string) => async (page: Page) => { await clickAt(page, word, 1); await press(page, "End") }
const inLine = (page: Page) => clickAt(page, "THE LINE", 6)
const inBody = PLACES["a component's text"].enter
async function inCode(page: Page) {
  await frameOf(page).locator(".document-code").getByRole("button", { name: "Edit code" }).click()
  await expect(codeEditor(page)).toBeFocused()
  await press(page, "End")
}
async function inTitle(page: Page) {
  await frameOf(page).getByRole("button", { name: "Edit Note title" }).click()
  await press(page, "End")
}
/** Someone else writes `to` for what `from` finds in the live text. */
const rewrite = (page: Page, from: RegExp, to: string) => page.evaluate(([from, to]) => {
  const text = window.renderedHarness.liveText(), next = text.replace(new RegExp(from), to)
  if (next === text) throw new Error(`nothing to change in ${text}`)
  window.renderedHarness.othersWrite(next)
}, [from.source, to] as const)
/** Someone else puts `insert` behind what `place` finds, by exactly that change. */
const addAt = (page: Page, place: RegExp, insert: string) => page.evaluate(([place, insert]) => {
  const found = new RegExp(place).exec(window.renderedHarness.liveText())
  if (!found) throw new Error("no such place")
  const at = found.index + found[0].length
  window.renderedHarness.others([{ from: at, to: at, insert }])
}, [place.source, insert] as const)
/** Type `text`, with `change` right after its fifth letter. */
async function typeOver(page: Page, text: string, change: () => Promise<unknown>, delay = 110) {
  for (const [index, letter] of [...text].entries()) {
    await page.keyboard.type(letter)
    if (index === 4) await change()
    await page.waitForTimeout(delay)
  }
}
/** What the recovery notice holds. */
const retained = (page: Page) => interrupted(page).locator("textarea").evaluateAll((areas) => areas.map((area) => (area as HTMLTextAreaElement).value))
/** The view shows all of the live text, and nothing waits. */
const caughtUp = (page: Page) => expect.poll(() => page.evaluate(() => {
  const { document, incoming } = window.renderedHarness.liveShown()
  return incoming === null && document.text === window.renderedHarness.liveText() && !window.renderedHarness.state().pending
}), { timeout: 15_000 }).toBe(true)

test.describe("someone changes the text typed in", () => {
  const KEYS = "abcdefghijklmnop"
  type Case = [name: string, text: string, enter: (page: Page) => Promise<unknown>, change: (page: Page) => Promise<unknown>, after: string]
  const cases: Case[] = [
    // In the space around a field's text, which its new text takes in.
    ["a word added behind a cell's text", TABLE, cellOf("THREE"), (page) => addAt(page, /THREE[a-z]* /, "NEW "), `| THREE${KEYS} NEW | FOUR |`],
    ["a cell written again with one more word", TABLE, cellOf("THREE"), (page) => rewrite(page, /THREE/, "THREE NEW"), `| THREE${KEYS} NEW | FOUR |`],
    ["a word added before a cell's text", TABLE, cellOf("THREE"), (page) => addAt(page, /\n\|(?= THREE)/, " NEW"), `| NEW THREE${KEYS} | FOUR |`],
    ["a line added to a component's text", NOTED, inBody, (page) => addAt(page, /BODY TEXT\.\n/, "MORE\n"), `\nBODY TEXT.${KEYS}\nMORE\n`],
    // The text is several, or the note's own.
    ["another word of a component's text made bold", NOTED, inBody, (page) => rewrite(page, /BODY/, "**BODY**"), `**BODY** TEXT.${KEYS}\n`],
    ["another word of a component's text made a link", NOTED, inBody, (page) => rewrite(page, /BODY/, "[BODY](https://example.com)"), `[BODY](https://example.com) TEXT.${KEYS}\n`],
    ["the component taken away around its text", NOTED, inBody, (page) => rewrite(page, /<Note[^>]*>\n\n([^]*?)\n\n<\/Note>/, "$1"), `FIRST.\n\nBODY TEXT.${KEYS}\n\nLAST.`],
    ["the fences taken away around code", FENCED, inCode, (page) => rewrite(page, /```js\n([^]*?)\n```/, "$1"), `CODE ONE${KEYS}\nCODE TWO\n\nLAST.`],
    // The paragraph, item or row is somewhere else.
    ["a component put around a paragraph", LINES, inLine, (page) => rewrite(page, /(THE[^]*HERE\.)/, '<Note title="T">\n\n$1\n\n</Note>'), `<Note title="T">\n\nTHE LI${KEYS}NE HERE.\n\n</Note>`],
    ["a paragraph moved below the next one", LINES, inLine, (page) => rewrite(page, /(THE[^]*HERE\.)\n\nLAST\./, "LAST.\n\n$1"), `LAST.\n\nTHE LI${KEYS}NE HERE.\n`],
    ["a list item moved below the next one", "- [ ] TASK AA\n- [x] TASK BB\n", behind("TASK AA"), (page) => rewrite(page, /(- \[ \] TASK AA[^\n]*)\n(- \[x\] TASK BB)/, "$2\n$1"), `- [x] TASK BB\n- [ ] TASK AA${KEYS}\n`],
    ["a component put around a list", "FIRST.\n\n- ITEM AA\n- ITEM BB\n- ITEM CC\n", behind("ITEM BB"), (page) => rewrite(page, /(- ITEM AA[^]*?ITEM CC)/, "<Note>\n\n$1\n\n</Note>"), `- ITEM AA\n- ITEM BB${KEYS}\n- ITEM CC\n\n</Note>`],
    ["a table's row moved below the next one", TABLE, cellOf("ONE"), (page) => rewrite(page, /(\| ONE.*\n)([^]*FOUR \|\n)/, "$2$1"), `| THREE | FOUR |\n| ONE${KEYS} | TWO |\n`],
  ]
  for (const [name, text, enter, change, after] of cases)
    test(`${name}: every letter stays with it, and the caret too`, async ({ page }) => {
      const errors = await openHarness(page)
      await open(page, text)
      await enter(page)
      await typeOver(page, KEYS, () => change(page))
      // A component's text goes to the note when it is left.
      if (text.includes("FIRST")) await page.waitForTimeout(500).then(() => clickAt(page, "FIRST", 1))
      await allShown(page)
      expect(await source(page)).toContain(after)
      expect(errors).toEqual([])
    })

  const gone: [string, string, (page: Page) => Promise<unknown>, RegExp][] = [
    ["row", TABLE, cellOf("ONE"), /\| ONE.*\n/],
    ["table", TABLE, cellOf("ONE"), /\| A [^]*FOUR \|\n\n/],
    ["component", NOTED, inBody, /<Note[^]*<\/Note>\n\n/],
    ["code block", FENCED, inCode, /```js[^]*```\n\n/],
  ]
  for (const [name, text, enter, what] of gone)
    test(`a ${name} taken out under the caret loses no letter, and typing goes on in a line there`, async ({ page }) => {
      await openHarness(page)
      await open(page, text)
      await enter(page)
      await typeOver(page, KEYS, () => rewrite(page, what, ""))
      await caughtUp(page)
      const left = await source(page), kept = (await retained(page)).map(mine).join("")
      // Every letter once: those the note had were taken out with the rest.
      expect(KEYS.endsWith(kept + mine(left))).toBe(true)
      expect(left).toMatch(/\n\n[f-p]+p\n\n(?!.*[a-p])/)
      expect(left).toMatch(/^FIRST\.\n\n[^]*\n\nLAST\.\n$/)
    })

  test("a title someone takes out is not written into the tag", async ({ page }) => {
    await openHarness(page)
    await open(page, NOTED)
    await inTitle(page)
    await page.keyboard.type("abc", { delay: 60 })
    await rewrite(page, / title="NAME"/, "")
    await expect.poll(() => shown(page)).not.toContain("title=")
    await page.keyboard.type("def", { delay: 60 })
    await page.keyboard.press("Enter")
    await caughtUp(page)
    const text = await source(page)
    expect(text).toContain("<Note>\n\nBODY TEXT.\n\n</Note>")
    expect(await retained(page)).toEqual(["NAMEabc"])
    expect(mine(text)).toBe("def")
  })
})

test.describe("undo while someone else writes", () => {
  test("undo takes back the person's own while newer text does not compile, and typing goes on there", async ({ page }) => {
    await openHarness(page)
    await open(page, LINES)
    await clickAt(page, "THE LINE", 3)
    await page.keyboard.type("abc")
    await allShown(page)
    await others(page, "<Broken\n\n", "FIRST")
    await page.waitForTimeout(600)
    await press(page, "ControlOrMeta+z")
    await expect(editor(page)).not.toContainText("abc")
    await page.keyboard.type("de")
    await page.keyboard.press("Enter")
    await page.keyboard.type("fg")
    await pasteText(editor(page), "pq")
    await expect(editor(page)).toContainText("fgpq LINE HERE.")
    await clickAt(page, "LAST", 4)
    await page.keyboard.type("rs")
    await expect.poll(() => source(page)).toBe("<Broken\n\nFIRST.\n\nTHEde\n\nfgpq LINE HERE.\n\nLASTrs.\n")
    await rewrite(page, /<Broken/, "OK")
    await allShown(page)
    await press(page, "ControlOrMeta+z")
    await expect.poll(() => shown(page)).toBe("OK\n\nFIRST.\n\nTHEde\n\nfgpq LINE HERE.\n\nLAST.\n")
  })

  test("undo works while newer text waits for a component that cannot be loaded, which the view says", async ({ page }) => {
    await openHarness(page)
    await page.evaluate(() => window.renderedHarness.prepareModules({ "one.mdx": "export const One = () => <button>FROM ONE</button>" }, false))
    await open(page, "import {One} from 'workspace:one.mdx'\n\nFIRST.\n\nTHE LINE HERE.\n\n<One />\n")
    await clickAt(page, "THE LINE", 3)
    await page.keyboard.type("abc")
    await allShown(page)
    await rewrite(page, /\n\nFIRST/, "\nimport {Two} from 'workspace:missing.mdx'\n\nFIRST")
    await page.waitForTimeout(600)
    await press(page, "ControlOrMeta+z")
    await page.keyboard.type("defgh", { delay: 60 })
    await expect(editor(page)).toContainText("THEdefgh LINE HERE.")
    await expect.poll(() => source(page)).toContain("THEdefgh LINE HERE.")
    await expect(page.getByText("Newer text can't be shown yet. Fix it in Source.")).toBeVisible({ timeout: 8_000 })
  })

  // WebKit has one list of undo for the whole page.
  for (const [name, enter, held] of [["a component's text", inBody, "BODY TEXT."], ["a cell", cellOf("THREE"), "THREE"]] as const)
    test(`one undo in ${name} takes back what was typed there, and nothing typed before it elsewhere`, async ({ page }) => {
      await openHarness(page)
      await open(page, name === "a cell" ? TABLE : NOTED)
      await others(page, "THEIRS ", "LAST")
      await allShown(page)
      await clickAt(page, "FIRST", 5)
      await page.keyboard.type("aaab", { delay: 60 })
      await allShown(page)
      await enter(page)
      await page.keyboard.type("gaab", { delay: 60 })
      await press(page, "ControlOrMeta+z")
      await expect(editor(page)).not.toContainText("gaab")
      await page.keyboard.type("z")
      await expect(editor(page)).toContainText(`${held}z`)
      await press(page, "ControlOrMeta+z")
      await press(page, "ControlOrMeta+Shift+z")
      await expect(editor(page)).toContainText(`${held}z`)
      await clickAt(page, "LAST", 1)
      await expect.poll(() => source(page)).toContain(`${held}z`)
      expect(await source(page)).toContain("FIRSTaaab.")
    })

  test("one undo in code takes back what was typed there, and nothing typed before it elsewhere", async ({ page }) => {
    await openHarness(page)
    await open(page, FENCED)
    await others(page, "THEIRS ", "LAST")
    await allShown(page)
    await clickAt(page, "FIRST", 5)
    await page.keyboard.type("aaab", { delay: 60 })
    await allShown(page)
    await PLACES["a code block"].enter(page)
    const before = await codeEditor(page).inputValue()
    await page.keyboard.type("gaab", { delay: 60 })
    // The code goes to the note while its editor stays open.
    await expect.poll(() => source(page)).toContain("gaab")
    await press(page, "ControlOrMeta+z")
    await expect(codeEditor(page)).toHaveValue(before)
    await press(page, "ControlOrMeta+Shift+z")
    await expect(codeEditor(page)).toHaveValue(/gaab/)
    await press(page, "ControlOrMeta+z")
    await page.keyboard.type("z")
    await clickAt(page, "LAST", 1)
    await expect.poll(() => source(page)).toMatch(/^FIRSTaaab\.\n\n```js\n[^`]*z[^`]*```/)
    expect(await source(page)).not.toContain("gaab")
  })

  for (const wait of [0, 1000])
    test(`undo in a cell takes back what was typed there while rows are added${wait ? ", after a pause" : ""}`, async ({ page }) => {
      await openHarness(page)
      await open(page, TABLE)
      await page.evaluate(() => {
        let count = 0
        const timer = setInterval(() => {
          const text = window.renderedHarness.liveText(), at = text.indexOf("\n", text.indexOf("| - |")) + 1
          window.renderedHarness.others([{ from: at, to: at, insert: `| R${count++} | X |\n` }])
        }, 250)
        Object.assign(window, { stopRows: () => clearInterval(timer) })
      })
      await cellOf("THREE")(page)
      await page.keyboard.type("abcd efgh", { delay: 30 })
      await page.waitForTimeout(wait)
      if (wait) expect(await source(page)).toContain("| THREEabcd efgh |")
      await press(page, "ControlOrMeta+z")
      await page.keyboard.type("klmnop", { delay: 60 })
      await page.waitForTimeout(900)
      await page.evaluate(() => (window as unknown as { stopRows: () => void }).stopRows())
      await allShown(page)
      expect(await source(page)).toContain("| THREEklmnop | FOUR |")
    })
})

test.describe("what the view shows", () => {
  test("newer text that does not compile waits, and the note can be edited", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n")
    const notice = page.getByText("Newer text can't be shown yet. Fix it in Source.")
    await others(page, "<Broken\n\n", "FIRST")
    await clickAt(page, "THE LINE", 3)
    await page.keyboard.type("abc")
    await expect(notice).toBeVisible({ timeout: 8_000 })
    await page.keyboard.type("def")
    await expect.poll(async () => await source(page)).toBe("<Broken\n\nFIRST.\n\nTHEabcdef LINE.\n")
    await expect(editor(page)).toHaveAttribute("contenteditable", "true")
    await expect(editor(page)).toContainText("THEabcdef LINE.")
    await page.getByRole("button", { name: "Source", exact: true }).click()
    expect(await page.evaluate(() => window.renderedHarness.sourceAsked())).toBe(1)
    await page.evaluate(() => window.renderedHarness.othersWrite(window.renderedHarness.liveText().replace("<Broken", "FIXED.")))
    await expect(notice).toHaveCount(0)
    await allShown(page)
    await expect(editor(page)).toContainText("FIXED.")
  })

  test("a note with components of its own takes others' words, and their components, without stopping the person", async ({ page }) => {
    await openHarness(page)
    await page.evaluate(() => window.renderedHarness.prepareModules({
      "one.mdx": "export const One = () => <button>FROM ONE</button>",
      "two.mdx": "export const Two = () => <button>FROM TWO</button>",
    }, false))
    await open(page, "import {One} from 'workspace:one.mdx'\n\nTHE LINE.\n\n<One />\n\nLAST {1 + 1}.\n")
    await expect(frameOf(page).getByText("FROM ONE")).toBeVisible()
    await frameOf(page).getByText("FROM ONE").evaluate((element) => { element.dataset.kept = "yes" })
    await clickAt(page, "THE LINE", 8)
    const typed = letters(60)
    for (let index = 0; index < typed.length; index++) {
      // A component stays the one that was there until the note's own code changes.
      if (index === 29) expect(await frameOf(page).getByText("FROM ONE").evaluate((element) => element.dataset.kept)).toBe("yes")
      if (index === 30) await page.evaluate(() => window.renderedHarness.othersWrite(window.renderedHarness.liveText()
        .replace("one.mdx'\n", "one.mdx'\nimport {Two} from 'workspace:two.mdx'\n\n<Two />\n")))
      else if (index % 5 === 0) await others(page, `X${index} `, "THE LINE")
      await page.keyboard.press(typed[index])
      await page.waitForTimeout(60)
    }
    await expect(frameOf(page).getByText("FROM TWO")).toBeVisible()
    await expect(editor(page)).toContainText(`THE LINE${typed}.`)
    await page.keyboard.type("END")
    await allShown(page)
    expect(await source(page)).toContain(`THE LINE${typed}END.`)
  })

  test("what is typed just before the view is hidden is not refused because someone else changed the note", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n")
    await clickAt(page, "THE LINE", 3)
    // The page has not heard of the keys yet when the view is hidden.
    await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
    await page.keyboard.type("abc")
    await page.waitForFunction(() => window.transactionGate.held.some(({ data }) => (data as { kind: string }).kind === "fluid-transaction"))
    await page.evaluate(() => window.renderedHarness.setActive(false))
    await others(page, "ONE. ", "FIRST")
    await page.waitForTimeout(500)
    await releaseTransactions(page)
    await allShown(page)
    expect(await source(page)).toBe("ONE. FIRST.\n\nTHEabc LINE.\n")
    await page.evaluate(() => window.renderedHarness.setActive(true))
    await expect(editor(page)).toContainText("ONE. FIRST.")
    await expect(editor(page)).toContainText("THEabc LINE.")
  })

  test("a hidden view shows the newest text when it is shown again", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n")
    await clickAt(page, "THE LINE", 3)
    await page.keyboard.type("abc")
    await page.evaluate(() => window.renderedHarness.setActive(false))
    for (const word of ["ONE. ", "TWO. ", "THREE. "]) {
      await others(page, word, "FIRST")
      await page.waitForTimeout(300)
    }
    await expect.poll(() => shown(page)).toContain("THREE.")
    await page.evaluate(() => window.renderedHarness.setActive(true))
    await expect(editor(page)).toContainText("ONE. TWO. THREE. FIRST.")
    await allShown(page)
    await clickAt(page, "THEabc", 6)
    await page.keyboard.type("d")
    await allShown(page)
    expect(await source(page)).toBe("ONE. TWO. THREE. FIRST.\n\nTHEabcd LINE.\n")
  })

  test("what an agent adds at the end writes in for a reader, and comes in at once beside someone typing", async ({ page }) => {
    await openHarness(page)
    await open(page, "FIRST.\n\nTHE LINE.\n")
    const writing = frameOf(page).locator(".type-in-caret")
    const long = `\n${"A PARAGRAPH LONG ENOUGH TO SEE IT BEING WRITTEN IN. ".repeat(6)}\n`
    await page.evaluate((long) => window.renderedHarness.othersWrite(window.renderedHarness.liveText() + long), long)
    await expect(writing).toHaveCount(1)
    await expect(writing).toHaveCount(0, { timeout: 15_000 })
    await clickAt(page, "THE LINE", 3)
    await page.keyboard.type("abc")
    await page.evaluate((long) => window.renderedHarness.othersWrite(window.renderedHarness.liveText() + long), long)
    await expect(editor(page).locator("p")).toHaveCount(4)
    await expect(writing).toHaveCount(0)
    await page.keyboard.type("def")
    await allShown(page)
    expect(mine(await source(page))).toBe("abcdef")
  })
})
