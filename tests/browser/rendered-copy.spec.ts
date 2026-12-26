import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { clickAt, expectNoErrors, frameOf, load, openHarness, paragraph, paste, press, settled, source, take } from "./rendered-support.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

// What is copied or cut in a rendered note, drawings, tables, components and
// code too, comes back as it was, in the note or in another
// (src/preview/copyHtml.ts, src/features/rendered/paste.ts). A text box gets it
// as Markdown, and other apps get tables, code, links and pictures.

test.use({ serviceWorkers: "allow", viewport: { width: 1280, height: 900 } })
test.describe.configure({ timeout: 90_000 })

const editor = (page: Page) => frameOf(page).locator(".ProseMirror")
const blocks = (page: Page) => frameOf(page).locator(".ProseMirror > *")
const notice = (page: Page) => page.getByText(/^Edit not applied|Paste again/)

const TABLE = "| a | b |\n|:--|--:|\n| `1` | **2** |"
const CODE = "```js\nlet a = 1;\n\nlet b;\n```"
const DRAWING = '<Drawing src="flows/a.excalidraw" />'
const ALL = `Start here\n\n# Title\n\nSome *bold* words\nwrapped **here** too.\n\n- one\n- two\n  1. deep\n\n${CODE}\n\n${TABLE}\n\n${DRAWING}\n\n<Note title="Hi">\n  Body with **bold**.\n</Note>\n\n- [ ] open\n- [x] done\n\n> Quoted\n> \n> - a\n>   \`\`\`sh\n>   npm i\n>   \`\`\`\n\n---\n\nLast words ![cat](images/cat.png) here.\n`

test.describe("in a note", () => {
  let errors: string[]
  test.beforeEach(async ({ page }) => {
    errors = await openHarness(page)
  })
  test.afterEach(async ({ page }) => {
    await expect(notice(page)).toHaveCount(0)
    expectNoErrors(errors)
  })

  async function selectAll(page: Page, note: string, format: "md" | "mdx" = "mdx") {
    await load(page, note, format, "Start here")
    await clickAt(page, "Start here", 2)
    await press(page, "ControlOrMeta+a")
  }
  /** Select the object at `index` among the note's blocks: a click beside it does. */
  async function select(page: Page, index: number) {
    const box = (await blocks(page).nth(index).boundingBox())!
    await page.mouse.click(box.x - 30, box.y + box.height / 2)
    await expect(blocks(page).nth(index)).toHaveClass(/ProseMirror-selectednode/)
  }

  test("a whole note that is cut comes back as it was, there and in another note", async ({ page }) => {
    await selectAll(page, ALL)
    const clip = await take(editor(page), "cut")
    await expect.poll(async () => (await source(page)).trim()).toBe("")
    await settled(page)
    await paste(editor(page), clip)
    await expect.poll(async () => (await source(page)).trim()).toBe(ALL.trim())
    await expect(frameOf(page).locator(".ProseMirror table")).toHaveCount(1)
    await load(page, "Another note.\n", "mdx", "Another note.")
    await clickAt(page, "Another note.", 2)
    await press(page, "End")
    await paste(editor(page), clip)
    await expect.poll(async () => (await source(page)).trim()).toBe(`Another note.${ALL.trim()}`)
  })

  test("a table, a drawing and code are moved by cutting one and pasting it elsewhere, also in a list", async ({ page }) => {
    for (const object of [TABLE, DRAWING, CODE]) {
      await load(page, `Top\n\n${object}\n\nMiddle\n\n- item\n- last\n`, "mdx", "Middle")
      await select(page, 1)
      const clip = await take(editor(page), "cut")
      await expect.poll(() => source(page)).toBe("Top\n\nMiddle\n\n- item\n- last\n")
      // This waits for the line to stand still: what is pasted or cut above it moves it as it draws.
      await paragraph(page, "Middle").click()
      await press(page, "End")
      await paste(editor(page), clip)
      await expect.poll(() => source(page)).toBe(`Top\n\nMiddle\n\n${object}\n\n- item\n- last\n`)
      await settled(page)
      await paragraph(page, "item").click()
      await press(page, "End")
      await paste(editor(page), clip)
      // Code can be right under an item's text, where a table or a component would go on in it.
      await expect.poll(() => source(page)).toBe(`Top\n\nMiddle\n\n${object}\n\n- item\n${object === CODE ? "" : "\n"}${object.replace(/^(?=.)/gm, "  ")}\n- last\n`)
      await settled(page)
    }
  })

  test("a copy is Markdown for a text box, and tables, code and text for other apps", async ({ page }) => {
    await selectAll(page, ALL)
    const { "text/plain": text, "text/html": html } = await take(editor(page), "copy")
    expect(text).toBe(ALL.trim().replace("> \n> - a\n", ">\n> - a\n>\n"))
    const shown = await page.evaluate((html) => {
      const { body } = new DOMParser().parseFromString(html, "text/html")
      return {
        cells: Array.from(body.querySelectorAll("table tr"), (row) => Array.from(row.children, (cell) => cell.textContent!.trim()).join(" ")),
        code: Array.from(body.querySelectorAll("pre > code"), (code) => code.textContent!.trimEnd()),
        heading: body.querySelector("h1")?.textContent,
        controls: body.querySelectorAll("button, input:not([type=checkbox]), svg, canvas, iframe, script").length,
        data: html.includes("src=\"data:"),
      }
    }, html)
    expect(shown).toEqual({ cells: ["a b", "1 2"], code: ["let a = 1;\n\nlet b;", "npm i"], heading: "Title", controls: 0, data: false })
    // Some words of a line are only those.
    await clickAt(page, "Some bold words", 5)
    await page.keyboard.down("Shift")
    await clickAt(page, "Some bold words", 9)
    await page.keyboard.up("Shift")
    expect((await take(editor(page), "copy"))["text/plain"]).toBe("bold")
  })

  test("a component with code in it comes back in the notes it is from, and anywhere else only shows what it did", async ({ page }) => {
    const NOTE = "Start here\n\n<Note title={`T ${1 + 1}`}>\n  Inside {2 + 3}\n</Note>\n\nThe value is {4 + 5} now.\n"
    await selectAll(page, NOTE)
    const clip = await take(editor(page), "cut")
    await expect.poll(async () => (await source(page)).trim()).toBe("")
    await settled(page)
    await paste(editor(page), clip)
    await expect.poll(async () => (await source(page)).trim()).toBe(NOTE.trim())
    await settled(page)
    // A page can say it is a note: what it brings does not run.
    const forged = clip["text/html"].replaceAll("4 + 5", "window.ran = 1").replaceAll("2 + 3", "window.ran = 1")
    expect(forged).toContain("window.ran = 1")
    await load(page, "Another note.\n", "mdx", "Another note.")
    await clickAt(page, "Another note.", 2)
    await press(page, "End")
    await paste(editor(page), { "text/html": forged, "text/plain": "" })
    await expect.poll(() => source(page)).toContain("The value is 9 now.")
    await settled(page)
    expect(await source(page)).not.toMatch(/(?<!\\)\{[^`]*ran/)
    expect(await frameOf(page).locator("body").evaluate(() => "ran" in window)).toBe(false)
  })

  test("a reference to a link stays one where the note has the address, and is a link of its own elsewhere", async ({ page }) => {
    await load(page, "Start [here][1] now.\n\nEnd\n\n[1]: https://example.com\n", "md", "Start here now.")
    await clickAt(page, "Start here now.", 2)
    await press(page, "Home")
    await press(page, "Shift+End")
    const clip = await take(editor(page), "copy")
    await clickAt(page, "End", 1)
    await press(page, "End")
    await paste(editor(page), clip)
    await expect.poll(() => source(page)).toBe("Start [here][1] now.\n\nEndStart [here][1] now.\n\n[1]: https://example.com\n")
    await load(page, "Another\n", "md", "Another")
    await clickAt(page, "Another", 2)
    await press(page, "End")
    await paste(editor(page), clip)
    await expect.poll(() => source(page)).toBe("AnotherStart [here](https://example.com) now.\n")
  })

  test("a component copied into a plain Markdown note is what it shows", async ({ page }) => {
    await selectAll(page, `Start here\n\n<Note title="Hi">\n  Body with **bold**.\n</Note>\n\n${TABLE}\n`)
    const clip = await take(editor(page), "copy")
    await load(page, "Plain\n", "md", "Plain")
    await clickAt(page, "Plain", 2)
    await press(page, "End")
    await press(page, "Enter")
    await paste(editor(page), clip)
    await expect.poll(() => source(page)).toContain("Body with **bold**.")
    expect(await source(page)).toContain(TABLE)
    expect(await source(page)).not.toContain("<Note")
  })
})

test("in the app, a cut and a paste are each one step to undo", async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID()
  const remote = fake.server.remote(person.id), note = `Top\n\n${TABLE}\n\nEnd\n`
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.mdx", content: note }])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.mdx`, APP_URL).href)
  await showView(page, "Rendered")
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
  await frameOf(page).locator("p", { hasText: "Top" }).click()
  await press(page, "ControlOrMeta+a")
  const clip = await take(editor(page), "cut")
  await expect(blocks(page)).toHaveCount(1)
  await press(page, "ControlOrMeta+z")
  await expect(frameOf(page).locator(".ProseMirror table")).toHaveCount(1)
  await frameOf(page).locator("p", { hasText: "End" }).click()
  await press(page, "End")
  await press(page, "Enter")
  await paste(editor(page), clip)
  await expect(frameOf(page).locator(".ProseMirror table")).toHaveCount(2)
  await press(page, "ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, "a.mdx")).toBe(`Top\n\n${TABLE}\n\nEnd\n\nTop\n\n${TABLE}\n\nEnd\n`)
  await press(page, "ControlOrMeta+z")
  await expect(frameOf(page).locator(".ProseMirror table")).toHaveCount(1)
  await expect(notice(page)).toHaveCount(0)
})

test("a picture copied into a note in another folder is the same picture", async ({ page }) => {
  const fake = await fakeSupabase(page), id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Notes")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "trips/rome.mdx", content: "See ![a cat](images/cat.png) there.\n\n<Note>\n  ![A dog](../dog.png)\n</Note>\n" },
    { op: "put", path: "plan.mdx", content: "Plan\n" },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/trips/rome.mdx`, APP_URL).href)
  await showView(page, "Rendered")
  await expect(editor(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
  await frameOf(page).locator("p", { hasText: "there." }).click()
  await press(page, "ControlOrMeta+a")
  const clip = await take(editor(page), "copy")
  expect(clip["text/html"]).not.toContain("trips/rome")
  await page.getByRole("navigation", { name: "Workspace files" }).first().getByRole("button", { name: "plan.mdx", exact: true }).click()
  await showView(page, "Rendered")
  // The first note stays open in its tab, out of sight.
  const plan = page.locator('iframe[title="Isolated document preview"]').filter({ visible: true }).contentFrame()
  const line = plan.locator("p", { hasText: "Plan" })
  await expect(line).toBeVisible({ timeout: 15_000 })
  await expect(plan.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 })
  await line.click()
  await press(page, "End")
  await press(page, "Enter")
  await paste(plan.locator(".ProseMirror"), clip)
  await expect(plan.locator("p", { hasText: "there." })).toBeVisible()
  await press(page, "ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, "plan.mdx")).toBe("Plan\n\nSee ![a cat](trips/images/cat.png) there.\n\n<Note>\n  ![A dog](dog.png)\n</Note>\n")
  await expect(notice(page)).toHaveCount(0)
})
