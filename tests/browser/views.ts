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
