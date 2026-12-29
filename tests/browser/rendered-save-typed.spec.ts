import { expect, test, type Locator, type Page } from "./fixtures.ts"
import { fakeSupabase, liveEverywhere, person, signedIn } from "./fake-supabase.ts"
import { clickAt, frameOf, load, openHarness, press, releaseTransactions, source } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// Text typed in a code block, in a component's text or in one of its fields
// is part of the note while the keyboard is still there: Save stores it, the
// page shows it as unsaved, a reload keeps it, and typing goes on where it was.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })

const CODE = "```js\nconst a = 1\n```"
const NOTE = `Top\n\n${CODE}\n\nEnd\n`
const codeEditor = (page: Page) => frameOf(page).locator("textarea.document-code-editor")
const refused = (page: Page) => page.getByText(/^Edit not applied:/)
/** The line under a note that says text typed in a table, a component or code has nowhere to go. */
const interrupted = (page: Page) => frameOf(page).locator("#source-draft-recovery")
const unsaved = (page: Page) => page.getByText("Unsaved changes", { exact: true })
/** The note's unsaved text as the device keeps it, for the next time the page is opened. */
const draft = (page: Page) => page.evaluate(() => new Promise<string>((resolve) => {
  const opening = indexedDB.open("elaborating")
  opening.onsuccess = () => {
    const files = opening.result.transaction("files").objectStore("files").getAll()
    files.onsuccess = () => {
      opening.result.close()
      resolve((files.result as { path: string; draft: { content: string } | null }[]).find(({ path }) => path === "a.mdx")?.draft?.content ?? "")
    }
  }
}))
/** `text` is on this device: in the file's draft or, in a live note, once leaving the page no longer asks. */
const onDevice = (page: Page, text: string) => liveEverywhere
  ? expect.poll(() => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true)
  : expect.poll(() => draft(page)).toContain(text)
/** Longer than a code block waits after a key to send its text to the note. */
const pause = (page: Page) => page.waitForTimeout(900)

/** Open the code block numbered `index`, with the caret at the end of its code. */
async function editCode(page: Page, index = 0) {
  await frameOf(page).locator(".document-code").nth(index).getByRole("button", { name: "Edit code" }).click()
  await expect(codeEditor(page)).toBeFocused()
  await codeEditor(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length))
}
/** Remember this very element, and say later whether it is still the one on the page. */
const mark = (target: Locator) => target.evaluate((element) => { (element as HTMLElement & { marked?: boolean }).marked = true })
const kept = (target: Locator) => target.evaluate((element) => (element as HTMLElement & { marked?: boolean }).marked === true)
const caret = (page: Page) => codeEditor(page).evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])

test.describe("in the app", () => {
  test.describe.configure({ timeout: 90_000 })

  async function open(page: Page, note: string, others: Record<string, string> = {}) {
    const fake = await fakeSupabase(page), id = crypto.randomUUID()
    const remote = fake.server.remote(person.id)
    await remote.createProject(id, "Notes")
    await remote.saveFiles(id, crypto.randomUUID(), Object.entries({ "a.mdx": note, ...others }).map(([path, content]) => ({ op: "put", path, content })))
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
    await showView(page, "Rendered")
    await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
    return { stored: (path = "a.mdx") => fake.server.content(id, path) }
  }

  test("Save stores code still being typed in a code block, and typing goes on in it", async ({ page }) => {
    const { stored } = await open(page, NOTE)
    await editCode(page)
    await page.keyboard.type("\nconst b = 2")
    await press(page, "ControlOrMeta+s")
    await expect.poll(stored).toBe(NOTE.replace("a = 1", "a = 1\nconst b = 2"))
    await expect(codeEditor(page)).toBeFocused()
    await page.keyboard.type("\nconst c = 3")
    await expect(codeEditor(page)).toHaveValue("const a = 1\nconst b = 2\nconst c = 3")
    await press(page, "ControlOrMeta+s")
    await expect.poll(stored).toBe(NOTE.replace("a = 1", "a = 1\nconst b = 2\nconst c = 3"))
    await page.reload()
    await showView(page, "Rendered")
    await expect(frameOf(page).locator(".document-code")).toContainText("const c = 3")
    await expect(interrupted(page)).toHaveCount(0)
  })

  const COUNTER = 'Top\n\n<Counter initial={7} step={1} />\n\n<Note title="Nt">\n\nBody\n\n</Note>\n\nEnd\n'
  /** Type `words` at `delay` a key, with Save's key after every third word, and right after the space there. */
  async function typeAndSave(page: Page, words: string, delay: number) {
    for (const [index, word] of words.split(/(?<= )/).entries()) {
      await page.keyboard.type(word, { delay })
      if (index % 3 === 2) await press(page, "ControlOrMeta+s")
    }
    await press(page, "ControlOrMeta+s")
  }

  test("typing on right after Save loses no letter or space, in a note with a component whose code is checked", async ({ page }) => {
    const { stored } = await open(page, COUNTER)
    const words = " some words and then a few more of them at an even pace"
    const end = frameOf(page).locator(".ProseMirror > p").filter({ hasText: "End" })
    await end.click()
    await press(page, "End")
    await typeAndSave(page, words, 90)
    await expect(end).toHaveText(`End${words}`)
    await expect.poll(stored).toBe(COUNTER.replace("End", `End${words}`))
    const body = frameOf(page).getByRole("textbox", { name: "Edit component text" })
    await body.click()
    await press(page, "End")
    await typeAndSave(page, words, 60)
    await expect(body).toHaveText(`Body${words}`)
    await expect.poll(stored).toBe(COUNTER.replace("End", `End${words}`).replace("Body", `Body${words}`))
    await expect(refused(page)).toHaveCount(0)
    await expect(interrupted(page)).toHaveCount(0)
  })

  test("typing fast in an embedded note loses no letter, also where the note is on the page twice", async ({ page }) => {
    const { stored } = await open(page, '# Parent\n\n<Document src="child.mdx" />\n\nBetween\n\n<Document src="child.mdx" />\n\nAfter\n', { "child.mdx": COUNTER })
    const words = " some words and then a few more of them at a quick pace"
    const copies = [0, 1].map((index) => frameOf(page).locator('[data-document-embed="child.mdx"] iframe').nth(index).contentFrame()
      .locator(".ProseMirror > p").filter({ hasText: "End" }))
    await copies[0].click()
    await press(page, "End")
    await typeAndSave(page, words, 30)
    for (const copy of copies) await expect(copy).toHaveText(`End${words}`)
    await expect.poll(() => stored("child.mdx")).toBe(COUNTER.replace("End", `End${words}`))
    await expect(refused(page)).toHaveCount(0)
  })

  test("code typed in a code block shows as unsaved, and a reload keeps it", { tag: "@private-draft" }, async ({ page }) => {
    const { stored } = await open(page, NOTE)
    await editCode(page)
    await page.keyboard.type(" // kept")
    await expect(unsaved(page).first()).toBeAttached()
    await expect(codeEditor(page)).toBeFocused()
    // Before that the browser asks whether to leave, and a test's reload says yes.
    await onDevice(page, "// kept")
    await page.reload()
    await showView(page, "Rendered")
    await expect(frameOf(page).locator(".document-code")).toContainText("const a = 1 // kept")
    expect(stored()).toBe(NOTE)
  })

  for (const [name, note, field, typed] of [
    ["a component's text", 'Top\n\n<Callout tone="info" title="Heading">Body</Callout>\n\nEnd\n', (page: Page) => frameOf(page).getByRole("textbox", { name: "Edit component text" }), "Body"],
    ["a callout's title", 'Top\n\n<Callout tone="info" title="Heading">Body</Callout>\n\nEnd\n', (page: Page) => frameOf(page).getByRole("textbox", { name: "title", exact: true }), "Heading"],
    ["a note's title", 'Top\n\n<Note title="Heading">Body</Note>\n\nEnd\n', (page: Page) => frameOf(page).getByRole("textbox", { name: "Note title" }), "Heading"],
    ["a component's number", "Top\n\n<Counter initial={7} />\n\nEnd\n", (page: Page) => frameOf(page).getByRole("textbox", { name: "initial" }), "7"],
  ] as const) {
    test(`Save stores ${name} still being typed, and typing goes on in it`, async ({ page }) => {
      const { stored } = await open(page, note)
      const title = frameOf(page).getByRole("button", { name: "Edit Note title" })
      if (name === "a note's title") await title.click()
      else {
        await frameOf(page).locator(".callout-block").hover({ timeout: 2_000 }).catch(() => {})
        await field(page).click()
      }
      await expect(field(page)).toBeFocused()
      await press(page, "End")
      await page.keyboard.type("4")
      await press(page, "ControlOrMeta+s")
      await expect.poll(stored).toBe(note.replace(typed, `${typed}4`))
      await expect(field(page)).toBeFocused()
      await page.keyboard.type("2")
      await expect(unsaved(page).first()).toBeAttached()
      await press(page, "ControlOrMeta+s")
      await expect.poll(stored).toBe(note.replace(typed, `${typed}42`))
      await expect(interrupted(page)).toHaveCount(0)
      await expect(refused(page)).toHaveCount(0)
    })
  }

  test("Copy code, View, Edit and a link do what they say right after typing in code, while the note takes that in", async ({ page }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return
      const probe = { copied: [] as string[], hold: false, held: [] as Array<() => void> }
      Object.assign(window, { probe })
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { probe.copied.push(text) } } })
      // The note's newer versions wait on their way to the frame.
      const send = MessagePort.prototype.postMessage as (this: MessagePort, ...args: unknown[]) => void
      MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
        if (probe.hold && (args[0] as { kind?: unknown } | null)?.kind === "render") probe.held.push(() => send.apply(this, args))
        else send.apply(this, args)
      }
    })
    type Probed = Window & { probe: { copied: string[]; hold: boolean; held: Array<() => void> } }
    const box = { id: "box", type: "rectangle", x: 0, y: 0, width: 120, height: 60, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false }
    await open(page, `${CODE}\n\n[Other](b.mdx)\n\n<Drawing src="art.excalidraw" />\n`, {
      "art.excalidraw": JSON.stringify({ type: "excalidraw", version: 2, elements: [box], appState: {}, files: {} }), "b.mdx": "# Other\n",
    })
    const note = frameOf(page), code = note.locator(".document-code")
    const tab = (path: string) => page.getByRole("tab", { name: new RegExp(`^${path.replace(".", "\\.")}`) })
    await expect(note.getByRole("button", { name: "View drawing art.excalidraw" })).toBeVisible({ timeout: 30_000 })
    /** Types in the code, does `press` once the note has that and the frame does not, and lets the frame have it. */
    const typeThen = async (text: string, press: () => Promise<void>) => {
      if (!(await codeEditor(page).count())) await editCode(page)
      await page.evaluate(() => { (window as unknown as Probed).probe.hold = true })
      await page.keyboard.type(text)
      await expect.poll(() => page.evaluate(() => (window as unknown as Probed).probe.held.length)).toBeGreaterThan(0)
      await press()
      await page.evaluate(() => {
        const { probe } = window as unknown as Probed
        probe.hold = false
        for (const go of probe.held.splice(0)) go()
      })
    }

    await typeThen(" // one", async () => {
      await code.getByRole("button", { name: "Copy code" }).click()
      await expect(code.getByRole("status")).toHaveText("Copied")
      expect(await page.evaluate(() => (window as unknown as Probed).probe.copied)).toEqual(["const a = 1 // one"])
      await expect(codeEditor(page)).toBeFocused()
    })
    await typeThen(" two", async () => {
      await note.getByRole("button", { name: "View drawing art.excalidraw" }).click()
      const viewer = page.getByRole("dialog", { name: "Drawing: art.excalidraw", exact: true })
      await expect(viewer).toBeVisible()
      await viewer.getByRole("button", { name: "Close", exact: true }).click()
    })
    await typeThen(" three", async () => {
      await note.getByRole("link", { name: "Other" }).click()
      await note.getByRole("button", { name: "Open link" }).click()
      await expect(tab("b.mdx")).toHaveAttribute("aria-selected", "true")
    })
    await tab("a.mdx").click()
    await expect(code).toContainText("const a = 1 // one two three")
    await typeThen(" four", async () => {
      await note.getByRole("button", { name: "Edit drawing" }).click()
      await expect(tab("art.excalidraw")).toHaveAttribute("aria-selected", "true")
    })
    await tab("a.mdx").click()
    await expect(code).toContainText("const a = 1 // one two three four")
  })

  test("one undo in the note takes back what was typed in a code block, and undo in the block goes back key by key", async ({ page }) => {
    const { stored } = await open(page, NOTE)
    await editCode(page)
    await page.keyboard.type(" // one")
    await pause(page)
    await page.keyboard.type(" two")
    await pause(page)
    // The block's own undo, also of what the note has.
    await press(page, "ControlOrMeta+z")
    await expect(codeEditor(page)).toBeFocused()
    expect((await codeEditor(page).inputValue()).length).toBeLessThan("const a = 1 // one two".length)
    await press(page, "ControlOrMeta+Shift+z")
    await expect(codeEditor(page)).toHaveValue("const a = 1 // one two")
    await page.keyboard.press("Escape")
    await expect(codeEditor(page)).toHaveCount(0)
    await expect(frameOf(page).locator(".document-code")).toContainText("const a = 1 // one two")
    await press(page, "ControlOrMeta+z")
    await expect(frameOf(page).locator(".document-code")).not.toContainText("//")
    await press(page, "ControlOrMeta+Shift+z")
    await expect(frameOf(page).locator(".document-code")).toContainText("const a = 1 // one two")
    await press(page, "ControlOrMeta+s")
    await expect.poll(stored).toBe(NOTE.replace("a = 1", "a = 1 // one two"))
    await expect(interrupted(page)).toHaveCount(0)
  })

  test("undo in a block just made from a typed fence takes back its code, then the block", async ({ page }) => {
    await open(page, "Top\n")
    await clickAt(page, "Top", 1)
    await press(page, "End")
    await press(page, "Enter")
    await page.keyboard.type("```js")
    await press(page, "Enter")
    await expect(codeEditor(page)).toBeFocused()
    await page.keyboard.type("let a = 1")
    await pause(page)
    const opening = frameOf(page).locator("p").filter({ hasText: /^```js$/ })
    for (let i = 0; i < 12 && !(await opening.isVisible()); i++) {
      await press(page, "ControlOrMeta+z")
      await page.waitForTimeout(150)
    }
    await expect(opening).toBeVisible()
    await expect(codeEditor(page)).toHaveCount(0)
    await expect(interrupted(page)).toHaveCount(0)
  })
})

test.describe("in a note", () => {
  test.describe.configure({ timeout: 60_000 })
  test.beforeEach(async ({ page }) => { await openHarness(page) })
  test.afterEach(async ({ page }) => {
    await expect(interrupted(page)).toHaveCount(0)
    await expect(refused(page)).toHaveCount(0)
  })

  test("code reaches the note after a pause, in the same editor with the caret where it was", async ({ page }) => {
    await load(page, NOTE, "mdx", "End")
    await editCode(page)
    await mark(codeEditor(page))
    await page.keyboard.type("0;")
    await codeEditor(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(6, 6))
    await page.keyboard.type("b")
    await expect.poll(() => source(page)).toBe(NOTE.replace("a = 1", "ba = 10;"))
    await page.waitForTimeout(400)
    expect(await kept(codeEditor(page))).toBe(true)
    await expect(codeEditor(page)).toBeFocused()
    expect(await caret(page)).toEqual([7, 7])
    await page.keyboard.type("c")
    await expect(codeEditor(page)).toHaveValue("const bca = 10;")
    await expect.poll(() => source(page)).toBe(NOTE.replace("a = 1", "bca = 10;"))
  })

  test("code typed while the text before it is on its way to the note is kept, in the block and after leaving it", async ({ page }) => {
    for (const leave of [false, true]) {
      await load(page, NOTE, "mdx", "End")
      await editCode(page)
      await page.evaluate(() => { window.transactionGate = { enabled: true, everything: true, held: [] } })
      await page.keyboard.type("0")
      await pause(page)
      await page.keyboard.type("0;")
      if (leave) await page.keyboard.press("Escape")
      else await pause(page)
      await releaseTransactions(page)
      await expect.poll(() => source(page)).toBe(NOTE.replace("a = 1", "a = 100;"))
      if (leave) await expect(codeEditor(page)).toHaveCount(0)
      else {
        await expect(codeEditor(page)).toBeFocused()
        await expect(codeEditor(page)).toHaveValue("const a = 100;")
        await page.keyboard.press("Escape")
      }
      await expect(frameOf(page).locator(".document-code")).toContainText("const a = 100;")
    }
  })

  test("a code block that reads the same as another for a moment keeps the keyboard and its own text", async ({ page }) => {
    for (const index of [0, 1]) {
      const note = (first: string, second: string) => `Top\n\n\`\`\`js\n${first}\n\`\`\`\n\nMiddle\n\n\`\`\`js\n${second}\n\`\`\`\n\nEnd\n`
      const both = (mine: string, other: string) => (index ? note(other, mine) : note(mine, other))
      await load(page, both("let a", "let ab"), "mdx", "End")
      await editCode(page, index)
      await page.keyboard.type("b")
      await expect.poll(() => source(page)).toBe(both("let ab", "let ab"))
      await page.waitForTimeout(400)
      await expect(codeEditor(page)).toBeFocused()
      await page.keyboard.type("c")
      await expect.poll(() => source(page)).toBe(both("let abc", "let ab"))
      await expect(codeEditor(page)).toBeFocused()
      await expect(codeEditor(page)).toHaveValue("let abc")
      await page.keyboard.press("Escape")
      await expect(codeEditor(page)).toHaveCount(0)
      await expect(frameOf(page).locator(".document-code")).toHaveCount(2)
      await expect(frameOf(page).locator(".document-code").nth(index)).toContainText("let abc")
    }
  })

  test("code in a list keeps its indent as it is typed, and an indented line stays one", async ({ page }) => {
    await load(page, "- item\n\n  ```js\n  one\n  ```\n\nEnd\n", "mdx", "End")
    await editCode(page)
    await page.keyboard.type("\n")
    await page.keyboard.press("Tab")
    await page.keyboard.type("two")
    await expect.poll(() => source(page)).toBe("- item\n\n  ```js\n  one\n    two\n  ```\n\nEnd\n")
    await expect(codeEditor(page)).toBeFocused()
    await page.keyboard.type("!")
    await expect.poll(() => source(page)).toBe("- item\n\n  ```js\n  one\n    two!\n  ```\n\nEnd\n")
  })

  test("words still being composed in a code block are not sent, and are once they are done", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Only Chromium lets a test compose text.")
    await load(page, NOTE, "mdx", "End")
    await editCode(page)
    const input = await page.context().newCDPSession(page)
    await input.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 })
    await pause(page)
    expect(await source(page)).toBe(NOTE)
    await input.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 })
    await input.send("Input.insertText", { text: "日本" })
    await expect.poll(() => source(page)).toBe(NOTE.replace("a = 1", "a = 1日本"))
    await expect(codeEditor(page)).toBeFocused()
  })
})
