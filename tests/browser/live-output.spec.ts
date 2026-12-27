import { readFileSync } from "node:fs"
import { strFromU8, unzipSync } from "fflate"
import { expect, test, type Download, type Page } from "./fixtures.ts"
import { caretAfter, file, isLive, liveProject, NOTE, openFileAction, openNote, shared, source, theyType } from "./live-notes-support.ts"

// What leaves the app from a note on live text is what is on screen, also
// right after someone else's change, and what the assistant writes goes in
// beside what others type.

const PLAN = "notes/plan.mdx"
const MINE = "First paragraph. Mine.", THEIRS = "Theirs. Second paragraph."
const BOTH = NOTE.replace("First paragraph.", MINE).replace("Second paragraph.", THEIRS)

async function typedByBoth(page: Page) {
  const project = await liveProject(page, { [PLAN]: NOTE })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await caretAfter(page, "First paragraph.")
  await page.keyboard.type(" Mine.")
  await theyType(project, PLAN, "Second", "Theirs. ")
  await expect(source(page)).toContainText(THEIRS)
  // No version has it yet, so whatever reads the saved file would miss both.
  expect(file(project, PLAN)).toBe(NOTE)
  return project
}
const bytes = async (download: Download) => new Uint8Array(readFileSync((await download.path())!))

test("Export downloads what is on screen, right after someone else's change", async ({ page }) => {
  await page.addInitScript(() => { delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker })
  const project = await typedByBoth(page)
  const pending = page.waitForEvent("download")
  await openFileAction(page, PLAN, "Export")
  expect(strFromU8(await bytes(await pending))).toBe(BOTH)
  await expect.poll(() => shared(project, PLAN)).toBe(BOTH)
})

for (const [format, button, entry] of [["Notion", "Download ZIP", "plan.html"], ["Google Docs", "Download DOCX", "word/document.xml"]] as const)
  test(`Export to ${format} has what is on screen while others go on typing`, async ({ page }) => {
    test.setTimeout(90_000)
    const project = await typedByBoth(page)
    await openFileAction(page, PLAN, `Export to ${format}`)
    const dialog = page.getByRole("dialog", { name: `Export to ${format}`, exact: true })
    const typing = (async () => {
      for (const word of ["one ", "two ", "three "]) {
        await theyType(project, PLAN, "Third", word)
        await page.waitForTimeout(150)
      }
    })()
    await dialog.getByRole("button", { name: "Prepare export", exact: true }).click()
    await typing
    await expect(dialog.getByRole("status").filter({ hasText: /^Ready:/ })).toBeVisible({ timeout: 45_000 })
    const pending = page.waitForEvent("download")
    await dialog.getByRole("button", { name: button, exact: true }).click()
    const text = strFromU8(unzipSync(await bytes(await pending))[entry])
    expect(text).toContain(MINE)
    expect(text).toContain(THEIRS)
    await expect.poll(() => shared(project, PLAN)).toContain("one two three Third")
  })

const sse = (events: Record<string, unknown>[]) => events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("")
const call = (id: string, name: string, args: unknown) => {
  const item = { type: "function_call", id, call_id: id, name, namespace: "elaborating" }, text = JSON.stringify(args)
  return sse([
    { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
    { type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: { ...item, arguments: text } },
    { type: "response.completed", response: { output: [{ ...item, arguments: text }] } },
  ])
}
const answer = sse([
  { type: "response.output_text.delta", item_id: "msg", output_index: 0, delta: "The second paragraph is new." },
  { type: "response.completed", response: { output: [{ type: "message", id: "msg", role: "assistant", content: [{ type: "output_text", text: "The second paragraph is new." }] }] } },
])

test("the assistant's new text goes in beside what others typed since it read the note", async ({ page }) => {
  test.setTimeout(60_000)
  await page.route("**/chatgpt/status", (route) =>
    route.fulfill({ json: { connected: true, plan: true, email: "person@example.com", models: [{ slug: "gpt-sample", name: "GPT Sample" }], problem: null } }))
  // The assistant reads the note, and writes all of it a while later.
  await page.addInitScript((rounds) => {
    const state = { round: 0, release: () => {} }
    Object.assign(window, { __assistant: state })
    const original = window.fetch.bind(window)
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!(input instanceof Request ? input.url : String(input)).endsWith("/chatgpt/responses")) return original(input, init)
      const round = state.round++
      if (round === 1) await new Promise<void>((resolve) => { state.release = resolve })
      return new Response(rounds[round], { headers: { "content-type": "text/event-stream" } })
    }) as typeof window.fetch
  }, [call("fc_1", "read_file", { path: PLAN }), call("fc_2", "write_file", { path: PLAN, content: NOTE.replace("Second paragraph.", "Second paragraph, by the assistant.") }), answer])
  const project = await liveProject(page, { [PLAN]: NOTE })
  await openNote(page, project, PLAN)
  await isLive(project, PLAN)
  await page.getByRole("button", { name: "Assistant", exact: true }).click()
  await page.getByRole("dialog", { name: "You're using your ChatGPT plan" }).getByRole("button", { name: "Got it" }).click()
  const panel = page.getByRole("complementary", { name: "Assistant" })
  await panel.getByRole("textbox", { name: "Message the assistant" }).fill("Change the second paragraph")
  await panel.getByRole("button", { name: "Send" }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __assistant: { round: number } }).__assistant.round)).toBe(2)
  await theyType(project, PLAN, "Third", "Theirs. ")
  await expect(source(page)).toContainText("Theirs. Third")
  await page.evaluate(() => (window as unknown as { __assistant: { release(): void } }).__assistant.release())
  await expect(panel.getByText("The second paragraph is new.")).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => shared(project, PLAN), { timeout: 15_000 }).toBe(NOTE.replace("Second paragraph.", "Second paragraph, by the assistant.").replace("Third", "Theirs. Third"))
})
