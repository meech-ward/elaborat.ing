import { expect, test } from "./fixtures.ts"
import { clickAt, expectNoErrors, frameOf, load, openHarness, releaseTransactions, settled, source } from "./rendered-support.ts"

const note = "# Title\n\nFirst **formatted** paragraph.\n\nSecond paragraph.\n"
const event = "elaborating:insert-block:v1"
type Options = { items: { name: string }[]; count: number; position: number }

test.use({ serviceWorkers: "allow" })

test("a native choice inserts after the selected top-level block through the normal editor", async ({ page }) => {
  const errors = await openHarness(page)
  await load(page, note, "md", "First formatted paragraph.")
  await clickAt(page, "First formatted paragraph.", 2)
  const start = await page.evaluate(event => new Promise<Options>(resolve => {
    window.dispatchEvent(new CustomEvent(event, { detail: async (options: Options) => {
      resolve(options)
      return { item: options.items.findIndex(item => item.name === "Divider"), position: options.position }
    } }))
  }), event)
  expect(start.count).toBe(4)
  expect(start.position).toBe(2)
  await expect.poll(() => source(page)).toBe("# Title\n\nFirst **formatted** paragraph.\n\n---\n\n\n\nSecond paragraph.\n")
  await expect(frameOf(page).locator(".ProseMirror > hr")).toHaveCount(1)
  await expect(frameOf(page).getByRole("dialog", { name: "Insert block" })).toHaveCount(0)
  expectNoErrors(errors)
})

test("changing the note with a native sheet open discards the old choice", async ({ page }) => {
  const errors = await openHarness(page)
  await load(page, note, "md", "First formatted paragraph.")
  await clickAt(page, "First formatted paragraph.", 2)
  await page.evaluate(event => new Promise<void>(ready => {
    window.dispatchEvent(new CustomEvent(event, { detail: (options: Options) => new Promise(resolve => {
      window.addEventListener("complete-choice", () => resolve({
        item: options.items.findIndex(entry => entry.name === "Divider"), position: options.position,
      }), { once: true })
      ready()
    }) }))
  }), event)
  await page.keyboard.type("x")
  await expect.poll(() => source(page)).toBe(note.replace("First", "Fixrst"))
  await page.evaluate(() => window.dispatchEvent(new Event("complete-choice")))
  await expect(page.getByText(/Choose a block position again/)).toBeVisible()
  expect(await source(page)).toBe(note.replace("First", "Fixrst"))
  expectNoErrors(errors)
})

test("a pending keystroke cannot move a native insertion to the end of the note", async ({ page }) => {
  const errors = await openHarness(page)
  await load(page, note, "md", "First formatted paragraph.")
  await clickAt(page, "First formatted paragraph.", 2)
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await page.keyboard.type("x")
  await page.waitForFunction(() => window.transactionGate.held.length > 0)
  await page.evaluate(event => window.dispatchEvent(new CustomEvent(event, {
    detail: async (options: Options) => ({ item: 4, position: options.position }),
  })), event)
  await expect(page.getByText(/Still applying your last edit/)).toBeVisible()
  expect(await source(page)).toBe(note)
  await releaseTransactions(page)
  await settled(page)
  expect(await source(page)).toBe(note.replace("First", "Fixrst"))
  expectNoErrors(errors)
})

test("a shell without a native block picker keeps the shared dialog", async ({ page }) => {
  const errors = await openHarness(page)
  await load(page, note, "md", "First formatted paragraph.")
  await clickAt(page, "First formatted paragraph.", 2)
  await page.evaluate(event => window.dispatchEvent(new Event(event)), event)
  const dialog = frameOf(page).getByRole("dialog", { name: "Insert block" })
  await expect(dialog).toBeVisible()
  await expect(dialog).toBeFocused()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toBeHidden()
  expect(await source(page)).toBe(note)
  expectNoErrors(errors)
})
