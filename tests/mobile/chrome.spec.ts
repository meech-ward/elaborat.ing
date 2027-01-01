import { expect, test } from "../browser/fixtures.ts"
import { fakeSupabase, liveEverywhere, person, quiet, signedIn } from "../browser/fake-supabase.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"
import { chromeCommandScript, chromeInstallScript, readChromeReport } from "../../mobile/src/chromeBridge.ts"

test("native file actions use the active scope and report full-screen changes", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID(), capability = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Native controls")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.mdx", content: '# Native controls\n\nRead here.\n\n<Callout title="Important">A detail.</Callout>\n' }])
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
  // places. Hold the first read so we can exercise both menu revisions.
  let startLive: (() => void) | undefined
  if (liveEverywhere) {
    const ready = new Promise<void>(resolve => { startLive = resolve })
    await page.route("**/rpc/read_live_note", async route => {
      await ready
      await route.fallback()
    })
  }
  await page.goto(phoneOrigin + `/projects/${id}/note.mdx`)
  // The file header can change its action scope while the document's lazy
  // editor mounts. Start the interaction once its actual content is ready.
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(frame.getByText("Read here.")).toBeVisible()
  await expect.poll(() => state?.type === "chrome-state" && state.state?.path).toBe("note.mdx")
  await expect.poll(() => state?.type === "chrome-state" && state.state?.actions.some(action => action.id === "view:source")).toBe(true)
  const scope = () => { if (state?.type !== "chrome-state" || !state.state) throw Error("No native header"); return state.state.scope }
  // The shipped bridge has no native sheet callback. A single Cancel should
  // dismiss its form without having to close an automatically focused select.
  await expect(frame.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
  await expect.poll(() => state?.type === "chrome-state" && state.state?.canInsert).toBe(true)
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "insert"))
  const picker = frame.getByRole("dialog", { name: "Insert block" })
  await expect(picker).toBeVisible()
  await expect(picker.getByRole("combobox", { name: "Block type" })).not.toBeFocused()
  await picker.getByRole("button", { name: "Cancel" }).tap()
  await expect(picker).toBeHidden()
  await page.evaluate(chromeCommandScript(phoneOrigin, crypto.randomUUID(), "view:source"))
  await expect(page.getByRole("textbox", { name: "Source text" })).toHaveCount(0)
  if (startLive) {
    const labels = () => state?.type === "chrome-state" && state.state?.actions.map(action => action.label)
    await expect.poll(labels).toContain("Reload")
    const earlyScope = scope()
    const reload = () => state?.type === "chrome-state" && state.state?.actions.find(action => action.label === "Reload")
    const oldAction = reload()
    if (!oldAction) throw Error("Missing original Reload action")
    startLive()
    await expect.poll(labels).toContain("Saving and updates")
    expect(labels()).not.toContain("Reload")
    // Changing menu positions invalidates those commands, while a pending
    // Source tap still belongs to the same active document.
    expect(scope()).toBe(earlyScope)
    const currentActions = () => state?.type === "chrome-state" && state.state?.actions.map(action => action.id)
    expect(currentActions()).not.toContain(oldAction.id)
    await page.evaluate(chromeCommandScript(phoneOrigin, earlyScope, oldAction.id))
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Read here.")).toBeVisible()
    await expect(page.getByRole("button", { name: "Edit source", exact: true })).toHaveCount(0)
  }
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "view:source"))
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toHaveAttribute("contenteditable", "true")
  const firstNumber = page.locator(".cm-lineNumbers .cm-gutterElement").filter({ hasText: /^1$/ }).first()
  const gutterOffset = async () => {
    const [number, line] = await Promise.all([firstNumber.boundingBox(), source.locator(".cm-line").first().boundingBox()])
    return number && line ? Math.abs(number.y - line.y) : Infinity
  }
  await expect.poll(gutterOffset).toBeLessThan(2)
  await expect.poll(() => state?.type === "chrome-state" && state.state?.actions.find(action => action.id === "view:source")?.checked).toBe(true)
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "focus"))
  await expect(page.locator('.wb-app[data-focus="true"]')).toBeVisible()
  await expect.poll(() => focused.at(-1)).toBe(true)
  await expect.poll(gutterOffset).toBeLessThan(2)
  // UIKit owns this button on installed iOS. The web content must not
  // duplicate it. Send the same scoped command the UIKit button sends.
  await expect(page.getByRole("button", { name: "Exit full screen", exact: true })).toHaveCount(0)
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "focus"))
  await expect.poll(() => focused.at(-1)).toBe(false)
  await expect.poll(gutterOffset).toBeLessThan(2)
  const documentScope = scope()
  // Native accessibility text sizes reach both engines without remounting
  // the file or scaling the canvas/window geometry.
  await page.evaluate(chromeInstallScript(phoneOrigin, capability, { top: 88, bottom: 34, left: 0, right: 0, textScale: 2 }))
  await expect(source).toHaveCSS("font-size", "32px")
  await expect.poll(gutterOffset).toBeLessThan(2)
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "view:rendered"))
  await expect(frame.getByText("Read here.")).toHaveCSS("font-size", "32px")
  const callout = frame.locator('[data-component="Callout"]')
  await expect(callout.getByText("Important", { exact: true })).toHaveCSS("font-size", "30px")
  await expect(callout.getByText("A detail.", { exact: true })).toHaveCSS("font-size", "30px")
  await page.evaluate(chromeInstallScript(phoneOrigin, capability, { top: 88, bottom: 34, left: 0, right: 0, textScale: 1 }))
  await expect(frame.getByText("Read here.")).toHaveCSS("font-size", "16px")
  await expect(callout.getByText("Important", { exact: true })).toHaveCSS("font-size", "15px")
  // Touch editing keeps a 16px minimum so focusing the body does not zoom.
  await expect(callout.getByText("A detail.", { exact: true })).toHaveCSS("font-size", "16px")
  await page.evaluate(chromeCommandScript(phoneOrigin, scope(), "view:source"))
  await page.evaluate(chromeCommandScript(phoneOrigin, documentScope, "files"))
  await expect(page.getByRole("region", { name: "Files and projects" })).toBeVisible()
  await expect(page.getByRole("button", { name: "New file", exact: true })).toBeVisible()
  // A queued native menu command cannot change the document behind Files.
  await expect.poll(() => state?.type === "chrome-state" && state.state === null).toBe(true)
  await page.evaluate(chromeCommandScript(phoneOrigin, documentScope, "view:rendered"))
  await page.getByRole("button", { name: "Back to document", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Source text" })).toHaveAttribute("contenteditable", "true")
  const phoneSize = page.viewportSize()!
  await page.setViewportSize({ width: 834, height: 1210 })
  const firstLine = page.getByRole("textbox", { name: "Source text" }).locator(".cm-line").first()
  await expect(firstLine).toBeVisible()
  // Expanded native windows already inset the workbench below UIKit.
  // The source content must not add that same bar's height a second time.
  expect((await firstLine.boundingBox())!.y).toBeLessThan(180)
  await page.setViewportSize(phoneSize)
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
    if (route === "/") {
      // The bar renders before the library. Leaving on that first paint
      // aborts its two intercepted requests while WebKit is changing pages.
      await expect(page.getByText("Native controls", { exact: true }).first()).toBeVisible()
      await quiet(fake)
    }
  }
})

test("Android web chrome clears the status area and restores file access after fullscreen", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID(), capability = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Android chrome")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "note.md", content: "# First heading\n\nRead here.\n" }])
  await signedIn(page)
  const script = chromeInstallScript(phoneOrigin, capability, { top: 24, bottom: 24, left: 0, right: 0,
    safe: { top: 24, bottom: 24, left: 0, right: 0 }, regions: [] }, false)
  let state: ReturnType<typeof readChromeReport> = null
  await page.exposeFunction("receiveChrome", (raw: string) => {
    const report = readChromeReport(phoneOrigin, capability, phoneOrigin, raw)
    if (report?.type === "chrome-state") state = report
  })
  const headerState = () => state?.type === "chrome-state" ? state.state : undefined
  await page.addInitScript({ content: `if(window===top) {
    window.ReactNativeWebView = {postMessage: raw => window.receiveChrome(raw)};
    const observer = new MutationObserver(() => {
      if(document.documentElement) { observer.disconnect(); ${script} }
    });
    observer.observe(document, {childList:true});
  }` })
  await page.goto(phoneOrigin + `/projects/${id}/note.md`)
  const header = page.locator('.wb-session [data-slot="phone-header"]')
  const heading = page.frameLocator('iframe[title="Isolated document preview"]').getByRole("heading", { name: "First heading" })
  await expect(heading).toBeVisible()
  const headerBox = (await header.boundingBox())!
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
  const phone = page.viewportSize()!
  await expect.poll(() => headerState()?.filesDestination).toBe(true)
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect.poll(() => headerState() && !headerState()?.filesDestination).toBe(true)
  await page.setViewportSize(phone)
  await expect.poll(() => headerState()?.filesDestination).toBe(true)
  await page.evaluate(chromeInstallScript(phoneOrigin, capability, { top: 24, bottom: 24, left: 0, right: 0,
    safe: { top: 24, bottom: 24, left: 0, right: 0 }, regions: [], textScale: 2 }, false))
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Read here.")).toHaveCSS("font-size", "32px")
  // The font changes before the header's ResizeObserver reports its new inset to the frame.
  await expect.poll(async () => {
    const enlarged = (await header.boundingBox())!
    return (await heading.boundingBox())!.y - (enlarged.y + enlarged.height)
  }).toBeGreaterThanOrEqual(0)
  for (const button of await header.getByRole("button").all()) {
    const box = (await button.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(box.width).toBeGreaterThanOrEqual(44)
  }
  await page.evaluate(chromeInstallScript(phoneOrigin, capability, { top: 24, bottom: 24, left: 0, right: 0,
    safe: { top: 24, bottom: 24, left: 0, right: 0 }, regions: [], textScale: 1 }, false))
  await page.getByRole("button", { name: "Full screen", exact: true }).tap()
  await expect(header).toBeHidden()
  await expect(page.getByRole("button", { name: "Source", exact: true })).toBeHidden()
  await page.getByRole("button", { name: "Exit full screen", exact: true }).tap()
  await page.getByRole("button", { name: "File actions", exact: true }).tap()
  await page.getByRole("menuitem", { name: "Manage files", exact: true }).tap()
  await expect(page.getByRole("region", { name: "Files and projects" })).toBeVisible()
  await expect.poll(headerState).toBeNull()
  await page.getByRole("button", { name: "Back to document" }).tap()
  await expect.poll(() => headerState()?.filesDestination).toBe(true)
  await page.evaluate(chromeCommandScript(phoneOrigin, headerState()!.scope, "files"))
  await expect(page.getByRole("region", { name: "Files and projects" })).toBeVisible()
  await expect.poll(headerState).toBeNull()
})

test("Duo resize retains the document and clears native controls on either side", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID(), capability = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Duo layout")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "note.md", content: "# Duo document\n\nKeep this passage.\n" },
    { op: "put", path: "sketch.excalidraw", content: JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }) },
  ])
  await signedIn(page)
  let state: ReturnType<typeof readChromeReport> = null
  await page.exposeFunction("receiveChrome", (raw: string) => {
    const report = readChromeReport(phoneOrigin, capability, phoneOrigin, raw)
    if (report?.type === "chrome-state") state = report
  })
  const wide = { top: 82, bottom: 34, left: 0, right: 84, width: 951, height: 669, regions: [] }
  const script = chromeInstallScript(phoneOrigin, capability, wide)
  await page.addInitScript({ content: `if(window===top) {
    window.ReactNativeWebView = {postMessage: raw => window.receiveChrome(raw)};
    const observer = new MutationObserver(() => {
      if(document.documentElement) { observer.disconnect(); ${script} }
    });
    observer.observe(document, {childList:true});
  }` })
  await page.setViewportSize({ width: 951, height: 669 })
  await page.goto(phoneOrigin + `/projects/${id}/sketch.excalidraw`)
  await expect(page.locator(".excalidraw canvas").first()).toBeVisible()
  // Only the drawing extends behind the device controls. Switching files
  // must leave the panel group in the same safe frame.
  const panels = page.locator(".wb-horizontal-panels")
  await expect.poll(() => page.locator("[data-canvas-stage]").boundingBox()).toMatchObject({ x: 0, y: 0, width: 951, height: 669 })
  const frameBefore = await panels.boundingBox()
  expect(frameBefore!.y).toBeGreaterThanOrEqual(wide.top)
  await page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "note.md", exact: true }).click()
  // The hidden drawing stays mounted; it must not choose the active note's insets.
  await expect(page.locator('.wb-session-host[hidden] .wb-native-view')).toHaveCount(1)
  await expect.poll(() => panels.boundingBox()).toEqual(frameBefore)
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect.poll(() => state?.type === "chrome-state" && state.state?.path).toBe("note.md")
  const currentHeader = () => {
    if (state?.type !== "chrome-state" || !state.state) throw Error("No native header")
    return state.state
  }
  const command = async (id: string, scope = currentHeader().scope) => {
    await page.evaluate(chromeCommandScript(phoneOrigin, scope, id))
  }
  await command("view:source")
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toBeVisible()
  await source.evaluate(node => node.setAttribute("data-retained-duo-editor", "true"))
  await source.click()
  await source.press("ControlOrMeta+End")
  await page.keyboard.insertText("\n\nDuo retained draft.")
  await page.getByRole("button", { name: "Hide keyboard", exact: true }).click()
  // A command already in flight from the wide header still belongs to
  // this note after folding. Split is no longer available, but Files is.
  const wideScope = currentHeader().scope
  // A native partial fold reports a division without resizing the window.
  // Its usable pane must not squeeze a desktop explorer beside the editor.
  await page.evaluate(chromeInstallScript(phoneOrigin, capability, { ...wide,
    regions: [{ kind: "division", x: 455.5, y: 0, width: 40, height: 669 }] }))
  await expect(page.locator('.wb-app')).toHaveAttribute("data-compact", "true")
  await expect(source).toHaveAttribute("data-retained-duo-editor", "true")
  await expect(source).toContainText("Duo retained draft.")
  await expect(page.getByRole("region", { name: "Files and projects" })).toBeHidden()
  const folded = (await page.locator('.wb-session').boundingBox())!
  expect(folded.width).toBeGreaterThan(440)
  expect(folded.x + folded.width).toBeLessThanOrEqual(456)
  await expect.poll(() => currentHeader().actions.some(action => action.id === "view:split")).toBe(false)
  await command("view:split", wideScope)
  await expect(source).toBeVisible()
  await expect(frame.getByText("Duo retained draft.")).toBeHidden()
  await command("files", wideScope)
  const foldedFiles = page.getByRole("region", { name: "Files and projects" })
  await expect(foldedFiles).toBeVisible()
  const foldedFilesBox = (await foldedFiles.boundingBox())!
  expect(foldedFilesBox.width).toBeGreaterThan(440)
  expect(foldedFilesBox.x + foldedFilesBox.width).toBeLessThanOrEqual(456)
  await page.getByRole("button", { name: "Back to document", exact: true }).click()
  await page.evaluate(chromeInstallScript(phoneOrigin, capability, wide))
  await expect(page.locator('.wb-app')).toHaveAttribute("data-compact", "false")
  await expect(source).toHaveAttribute("data-retained-duo-editor", "true")
  for (const side of ["right", "left"] as const) {
    await page.setViewportSize({ width: 466, height: 678 })
    await page.evaluate(chromeInstallScript(phoneOrigin, capability, { ...wide, width: 466, height: 678,
      left: side === "left" ? 84 : 0, right: side === "right" ? 84 : 0 }))
    await expect(page.getByRole("region", { name: "Files and projects" })).toBeHidden()
    await expect(source).toHaveAttribute("data-retained-duo-editor", "true")
    await expect(source).toContainText("Duo retained draft.")
    const assertClear = async () => {
      const box = (await page.locator('.wb-session').boundingBox())!
      expect(box.width).toBeGreaterThan(300)
      expect(box.x).toBeGreaterThanOrEqual(side === "left" ? 84 : 0)
      expect(box.x + box.width).toBeLessThanOrEqual(side === "right" ? 382 : 466)
    }
    await assertClear()
    await command("view:rendered")
    await expect(frame.getByText("Duo retained draft.")).toBeVisible()
    await assertClear()
    await command("view:source")
    await expect(source).toContainText("Duo retained draft.")
    await page.setViewportSize({ width: 951, height: 669 })
    await page.evaluate(chromeInstallScript(phoneOrigin, capability, wide))
  }
  // The host can announce the narrow pane and dispatch Files before
  // WebKit notifies media-query listeners. Deliver this ordering on purpose.
  await expect(page.locator(".wb-app")).toHaveAttribute("data-compact", "false")
  await page.evaluate(chromeInstallScript(phoneOrigin, capability, { ...wide, width: 466, height: 678 }))
  await expect(source).toBeVisible()
  await command("files")
  await page.setViewportSize({ width: 466, height: 678 })
  const files = page.getByRole("region", { name: "Files and projects" })
  await expect(files).toBeVisible()
  const box = (await files.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(382)
  await page.setViewportSize({ width: 951, height: 669 })
  await page.setViewportSize({ width: 466, height: 678 })
  await expect(files).toBeVisible()
  await page.getByRole("button", { name: "Back to document", exact: true }).click()
  await expect(source).toContainText("Duo retained draft.")
})
