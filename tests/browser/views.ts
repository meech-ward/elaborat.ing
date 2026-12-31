import { expect, type Page } from "@playwright/test"

/**
 * Show one of the open file's views by its name (Source, Split, Rendered, or
 * a canvas's Code and Canvas): the view switch on a desktop, the choice at
 * the top of the "..." menu on a phone.
 */
export async function showView(page: Page, name: string) {
  const more = page.locator('[data-slot="phone-header"]:visible').getByRole("button", { name: "File actions" })
  const button = page.getByRole("button", { name, exact: true })
  // Reveal compact navigation at the current passage, without a scroll.
  if (await page.locator(".wb-app[data-reading-down]").count()) {
    await page.keyboard.press("Escape")
    await expect(more).toBeVisible()
  }
  // Wait for either header before choosing: isVisible() does not wait.
  await expect(more.or(button).first()).toBeVisible()
  if (await more.isVisible()) {
    await more.click()
    await page.getByRole("menuitemradio", { name, exact: true }).click()
  } else {
    await button.click()
  }
}

/**
 * How many pixels of what the app says about the open file (a notice, an
 * error, its suggestions) lie under a phone's floating buttons: 0 when all of
 * it can be read, null when it says nothing.
 */
export const coveredNotice = (page: Page) => page.evaluate(() => {
  const boxes = (selector: string) => [...document.querySelectorAll(selector)]
    .filter((element) => element.checkVisibility({ visibilityProperty: true }))
    .map((element) => element.getBoundingClientRect())
    .filter((box) => box.height > 4)
  const buttons = boxes('[data-slot="phone-header"] button, .wb-phone-focus')
  const notices = boxes('.wb-main :is([role="alert"], [role="status"], .local-suggestions):not([data-slot="phone-header"] *)')
  if (!notices.length) return null
  return Math.max(0, ...notices.flatMap((notice) => buttons.map((button) =>
    button.left < notice.right && button.right > notice.left ? Math.min(button.bottom, notice.bottom) - Math.max(button.top, notice.top) : 0)))
})
