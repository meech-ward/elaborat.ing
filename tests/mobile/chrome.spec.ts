import { expect, test } from "../browser/fixtures.ts"
import { fakeSupabase, liveEverywhere, person, signedIn } from "../browser/fake-supabase.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"
import { chromeCommandScript, chromeInstallScript, readChromeReport } from "../../mobile/src/chromeBridge.ts"

test("native file actions use the active scope and report full-screen changes", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID(), capability = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Native controls")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md", content: "# Native controls\n\nRead here.\n" }])
  await signedIn(page)
  let state: ReturnType<typeof readChromeReport> = null
  const focused: boolean[] = []
  await page.exposeFunction("receiveChrome", (raw: string) => {
    const report = readChromeReport(phoneOrigin, capability, phoneOrigin, raw)
    if (report?.type === "chrome-state") state = report
    if (report?.type === "chrome-focus") focused.push(report.focused)
  })
  const script = chromeInstallScript(phoneOrigin, capability, { top: 88, bottom: 34, left: 0, right: 0 })
  await page.addInitScript({ content: `if(window===top) {
    window.ReactNativeWebView = {postMessage: raw => window.receiveChrome(raw)};
    const observer = new MutationObserver(() => {
      if(document.documentElement) { observer.disconnect(); ${script} }
    });
    observer.observe(document, {childList:true});
  }` })
  // When Live starts, Reload disappears and the actions after it change
  // places. Hold the first read so we can exercise both menu scopes.
  let startLive: (() => void) | undefined
  if (liveEverywhere) {
    const ready = new Promise<void>(resolve => { startLive = resolve })
    await page.route("**/rpc/read_live_note", async route => {
      await ready
      await route.fallback()
    })
  }
  await page.goto(phoneOrigin + `/projects/${id}/note.md`)
  // The file header can change its action scope while the document's lazy
  // editor mounts. Start the interaction once its actual content is ready.
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Read here.")).toBeVisible()
  await expect.poll(() => state?.type === "chrome-state" && state.state?.path).toBe("note.md")
  await expect.poll(() => state?.type === "chrome-state" && state.state?.actions.some(action => action.id === "view:source")).toBe(true)
  const scope = () => { if (state?.type !== "chrome-state" || !state.state) throw Error("No native header"); return state.state.scope }
  await page.evaluate(chromeCommandScript(phoneOrigin, crypto.randomUUID(), "view:source"))
  await expect(page.getByRole("textbox", { name: "Source text" })).toHaveCount(0)
  if (startLive) {
    const labels = () => state?.type === "chrome-state" && state.state?.actions.map(action => action.label)
    await expect.poll(labels).toContain("Reload")
    const earlyScope = scope()
    startLive()
    await expect.poll(labels).toContain("Saving and updates")
    expect(labels()).not.toContain("Reload")
    expect(scope()).not.toBe(earlyScope)
    await page.evaluate(chromeCommandScript(phoneOrigin, earlyScope, "view:source"))
    await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Read here.")).toBeVisible()
    await expect(page.getByRole("button", { name: "Edit source", exact: true })).toHaveCount(0)
  }
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "view:source"))
  await expect(page.getByRole("button", { name: "Edit source", exact: true })).toBeVisible()
  await expect.poll(() => state?.type === "chrome-state" && state.state?.actions.find(action => action.id === "view:source")?.checked).toBe(true)
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "focus"))
  await expect(page.locator('.wb-app[data-focus="true"]')).toBeVisible()
  await expect.poll(() => focused.at(-1)).toBe(true)
  await page.getByRole("button", { name: "Exit full screen", exact: true }).click()
  await expect.poll(() => focused.at(-1)).toBe(false)
  const documentScope = scope()
  await page.evaluate(chromeCommandScript(phoneOrigin, documentScope, "files"))
  await expect(page.getByRole("region", { name: "Files and projects" })).toBeVisible()
  await expect(page.getByRole("button", { name: "New file", exact: true })).toBeVisible()
  // A queued native menu command cannot change the document behind Files.
  await expect.poll(() => state?.type === "chrome-state" && state.state === null).toBe(true)
  await page.evaluate(chromeCommandScript(phoneOrigin, documentScope, "view:rendered"))
  await page.getByRole("button", { name: "Back to document", exact: true }).click()
  await expect(page.getByRole("button", { name: "Edit source", exact: true })).toBeVisible()
  await page.goto(phoneOrigin + "/search")
  const search = page.getByRole("searchbox", { name: "Search projects and documents", exact: true })
  await expect(search).toBeVisible()
  // UIKit already supplies the title and Home control above the web content.
  expect((await search.boundingBox())!.y).toBeLessThan(150)
  for (const route of ["/", "/privacy"]) {
    await page.goto(phoneOrigin + route)
    const header = page.locator('[data-slot="app-bar"]')
    await expect(header).toBeVisible()
    expect((await header.boundingBox())!.y).toBeGreaterThanOrEqual(88)
  }
})
