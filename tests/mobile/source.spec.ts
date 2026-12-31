import { expect, test, type Page } from "../browser/fixtures.ts"
import { fakeSupabase, liveEverywhere, person, signedIn } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"
import type { SourceCommand, SourceMeta, SourceResult } from "../../shared/sourceContract.ts"

async function metadata(page: Page) {
  return page.evaluate(() => {
    let meta: SourceMeta | null = null
    const read = (event: Event) => { meta = (event as CustomEvent<SourceMeta | null>).detail }
    window.addEventListener("elaborating:source-state:v1", read)
    window.dispatchEvent(new Event("elaborating:source-probe:v1"))
    window.removeEventListener("elaborating:source-state:v1", read)
    return meta as SourceMeta | null
  })
}

function sourceCommand(page: Page, command: SourceCommand) {
  return page.evaluate(input => new Promise<SourceResult>(resolve => {
    window.dispatchEvent(new CustomEvent("elaborating:source-command:v1", {detail:{command:input, reply:resolve}}))
  }), command)
}

async function request(page: Page, command: SourceCommand) {
  const response = await sourceCommand(page, command)
  expect(response.ok, JSON.stringify(response)).toBe(true)
  if (!response.ok) throw new Error(response.error)
  return response
}

async function open(page: Page, path: string) {
  await expect.poll(() => metadata(page)).toMatchObject({ path, editable:true })
  const meta = (await metadata(page))!
  const data = await request(page, {action:"open", scope:meta.scope, revision:meta.revision, id:crypto.randomUUID()})
  return { meta, data }
}

function append(meta: SourceMeta, text: string, insert: string): SourceCommand {
  const end = text.length
  return {action:"patch", scope:meta.scope, id:crypto.randomUUID(), revision:meta.revision, from:end, to:end, insert,
    before:{start:end,end}, after:{start:end+insert.length,end:end+insert.length}}
}

test("native source edits survive an offline draft, share the rendered note's undo history, and sync after save", async ({ page }) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  const path = "notes/tides.md"
  const source = "# Tides 🌊\n"
  await project.createProject(id, "Research")
  await project.saveFiles(id, crypto.randomUUID(), [{op:"put",path,content:source}])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`,APP_URL).href)
  const {meta, data} = await open(page,path)
  expect(data.text).toBe(source)
  const addition = "\nNext café stop.\n"
  fake.offline = true
  const patch = append(meta,source,addition)
  const changed = await request(page,patch)
  expect(changed.dirty).toBe(true)
  const undo = await request(page,{action:"undo", scope:meta.scope, revision:changed.revision,id:crypto.randomUUID()})
  expect(undo.text).toBe(source)
  const redo = await request(page,{action:"redo", scope:meta.scope, revision:undo.revision,id:crypto.randomUUID()})
  expect(redo.text).toBe(source + addition)
  // Live tries to send the edit itself. Observe that attempt fail offline
  // before reloading, so the reload really does need the local journal.
  if (liveEverywhere === true) {
    await expect.poll(() => fake.refused.some(r => r.url().endsWith("/functions/v1/live-notes"))).toBe(true)
  }
  expect(fake.server.content(id,path)).toBe(source)
  fake.offline = false
  await page.reload()
  const recovered = await open(page,path)
  expect(recovered.meta.recoveryKey).toBe(meta.recoveryKey)
  expect(recovered.meta.scope).not.toBe(meta.scope)
  expect(recovered.data.text).toBe(source + addition)
  await request(page,{action:"save",scope:recovered.meta.scope,revision:recovered.data.revision,id:crypto.randomUUID()})
  await expect.poll(() => fake.server.content(id,path)).toBe(source + addition)
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Next café stop.")).toBeVisible()
})

test("a shared note chooses its history before the phone can edit source", async ({ page }) => {
  const fake = await fakeSupabase(page, { live: true })
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  const path = "timing.md", source = "# Opening\n"
  await project.createProject(id, "Notes")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: source }])
  await signedIn(page)
  let answer!: () => void, asked = false
  const waiting = new Promise<void>(resolve => { answer = resolve })
  await page.route("**/rpc/read_live_note", async route => {
    asked = true
    await waiting
    await route.fallback()
  })
  await page.goto(new URL(`projects/${id}/${path}`, APP_URL).href)
  await expect.poll(() => asked).toBe(true)
  try {
    await expect.poll(() => metadata(page)).toMatchObject({ path })
    expect((await metadata(page))!.editable).toBe(false)
  } finally {
    answer()
  }
  const { meta } = await open(page, path)
  const changed = await request(page, append(meta, source, "Here"))
  const undo = await request(page, { action: "undo", scope: meta.scope, revision: changed.revision, id: crypto.randomUUID() })
  expect(undo.text).toBe(source)
  const redo = await request(page, { action: "redo", scope: meta.scope, revision: undo.revision, id: crypto.randomUUID() })
  expect(redo.text).toBe(source + "Here")
})

test("native D2 source uses the diagram's completions, draft and generated-file save", async ({page}) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  const path = "flow.d2"
  const source = "a -> b\n"
  await project.createProject(id, "Diagrams")
  await project.saveFiles(id,crypto.randomUUID(),[{op:"put",path,content:source}])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`,APP_URL).href)
  await expect.poll(() => fake.server.content(id, "flow.excalidraw")).toBeDefined()
  const originalElements = JSON.parse(fake.server.content(id, "flow.excalidraw")!).elements.length
  expect(originalElements).toBeGreaterThan(2)
  // A platform that needed the low-stack fallback must keep the engine isolated.
  const engine = page.locator('iframe[title="Diagram engine"]')
  if (await engine.count()) {
    expect(await engine.getAttribute("sandbox")).toBe("allow-scripts")
    expect(await engine.contentFrame().locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content")).toContain("default-src 'none'")
  }
  const {meta,data} = await open(page,path)
  expect(data.text).toBe(source)
  const addition = "b -> c\n"
  const changed = await request(page,append(meta,source,addition))
  const choices = await request(page,{action:"complete",scope:meta.scope,revision:changed.revision,id:crypto.randomUUID(),at:source.length+addition.length})
  expect(choices.completions?.length).toBeGreaterThan(0)
  await request(page,{action:"save",scope:meta.scope,revision:changed.revision,id:crypto.randomUUID()})
  await expect.poll(() => fake.server.content(id,path)).toBe(source+addition)
  await request(page, { action: "advanced", scope: meta.scope, revision: changed.revision, id: crypto.randomUUID() })
  await page.getByRole("button", { name: "File actions" }).click()
  await page.getByRole("menuitem", { name: "Regenerate" }).click()
  await expect(page.locator(".wb-native-view [aria-live]").first()).toContainText("Regenerated")
  await page.getByRole("button", { name: "File actions" }).click()
  await page.getByRole("menuitem", { name: "Save", exact: true }).click()
  await expect.poll(() => JSON.parse(fake.server.content(id, "flow.excalidraw")!).elements.length).toBeGreaterThan(originalElements)
  expect(JSON.parse(fake.server.content(id, "flow.d2.json")!)).toMatchObject({ baseline: expect.any(Object) })
})

test("large source keeps exact offline edits and hands off to full code tools", async ({page}) => {
  // An emulated iPhone uses Apple's editor shortcuts even on a Linux CI host.
  const modifier = test.info().project.name.startsWith("iphone-") ? "Meta" : "ControlOrMeta"
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const path = "field-notes.txt"
  const source = "\uFEFFStart 🌊\r\n\nOne\rTwo\n" + "A field note.\r\n".repeat(21_000) + "End"
  const edited = source + " in Montréal"
  const project = fake.server.remote(person.id)
  await project.createProject(id, "Field notes")
  await project.saveFiles(id, crypto.randomUUID(), [{op:"put",path,content:source}])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`,APP_URL).href)
  const area = page.getByRole("textbox", {name:"Source text"})
  await expect(area).toBeVisible()
  expect(await metadata(page)).toBeNull()
  await expect(area).toHaveAttribute("contenteditable", "false")
  await page.getByRole("button", { name: "Edit source", exact: true }).click()
  await area.press(`${modifier}+End`)
  fake.offline = true
  await page.keyboard.insertText(" in Montréal")
  await page.getByRole("button",{name:"Undo",exact:true}).click()
  await expect(page.getByRole("button", {name:"Save, unsaved changes",exact:true})).toHaveCount(0)
  await page.getByRole("button",{name:"Redo",exact:true}).click()
  await expect(page.getByRole("button", {name:"Save, unsaved changes",exact:true})).toBeVisible()
  fake.offline = false
  await page.getByRole("button",{name:"Save, unsaved changes",exact:true}).click()
  await expect.poll(() => fake.server.content(id,path) === edited).toBe(true)
  // Put the caret after "One", immediately before its lone CR. All surrounding
  // breaks must survive a no-edit handoff, an actual Monaco edit and a save.
  await area.focus()
  await area.press(`${modifier}+Home`)
  await area.press("ArrowDown")
  await area.press("ArrowDown")
  await area.press("End")
  await page.getByRole("button",{name:"More tools",exact:true}).click()
  await expect(page.locator(".monaco-editor .view-lines").first()).toBeVisible()
  const save = page.getByRole("button", { name: "Save, unsaved changes", exact: true })
  await expect(save).toHaveCount(0)
  await page.keyboard.type("!")
  await save.click()
  const final = edited.replace("One\r","One!\r")
  await expect.poll(() => fake.server.content(id,path) === final).toBe(true)
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await save.click()
  await expect.poll(() => fake.server.content(id,path) === edited).toBe(true)
  await page.getByRole("button", { name: "Redo", exact: true }).click()
  await save.click()
  await expect.poll(() => fake.server.content(id,path) === final).toBe(true)
  await page.reload()
  await expect(area).toBeVisible()
  await expect(area).toHaveAttribute("contenteditable", "false")
  expect(fake.server.content(id,path)).toBe(final)
})

test("source patches at the BOM and inside CRLF retain exact code, cursor history and saved bytes", async ({page}) => {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const path = "mixed.txt"
  const source = "\uFEFFA\r\nB\rc\n🌊"
  const project = fake.server.remote(person.id)
  await project.createProject(id, "Offsets")
  await project.saveFiles(id, crypto.randomUUID(), [{op:"put",path,content:source}])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/${path}`,APP_URL).href)
  await expect(page.getByRole("textbox", { name: "Source text" })).toBeVisible()
  const {meta} = await open(page,path)
  const command = (revision: number) => ({scope:meta.scope,revision,id:crypto.randomUUID()})
  const split = await request(page, { ...command(meta.revision), action:"patch", from:3,to:3,insert:"X",
    before:{start:3,end:3},after:{start:4,end:4} })
  const undone = await request(page, { ...command(split.revision), action:"undo" })
  expect(undone.text).toBe(source)
  const redone = await request(page, { ...command(undone.revision), action:"redo" })
  expect(redone.text).toBe(source.replace("\r\n","\rX\n"))
  const noBom = await request(page, { ...command(redone.revision),action:"patch",from:0,to:1,insert:"",
    before:{start:0,end:1},after:{start:0,end:0} })
  const restored = await request(page, { ...command(noBom.revision),action:"undo" })
  expect(restored.text).toBe(redone.text)
  const final = await request(page, { ...command(restored.revision),action:"redo" })
  expect(final.text).toBe(redone.text!.slice(1))
  await request(page, { ...command(final.revision),action:"save" })
  await expect.poll(() => fake.server.content(id,path)).toBe(final.text)
})

test("native actions respect the visible file, naming dialogs and version history without losing its draft", { tag: "@private-draft" }, async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page)
  const projectId = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  const path = "welcome.md", other = "field.md"
  const original = "# Welcome\n", draft = "Keep this draft."
  await project.createProject(projectId, "Field book")
  await project.saveFiles(projectId, crypto.randomUUID(), [
    { op: "put", path, content: original }, { op: "put", path: other, content: "Other file.\n" },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${projectId}/${path}`, APP_URL).href)
  const { meta } = await open(page, path)
  const edited = await request(page, append(meta, original, draft))
  await request(page, { action: "close", scope: meta.scope, revision: edited.revision, id: crypto.randomUUID() })

  // Read the same synchronous switcher replies as the installed shell.
  function files(action: string, key?: string) {
    return page.evaluate(({ action, key, other }) => {
      let result: { key: string } | boolean | null = null
      window.dispatchEvent(new CustomEvent("elaborating:file-request:v1", { detail: {
        action, key, path: other, reply: (value: typeof result) => { result = value },
      } }))
      return result as { key: string } | boolean | null
    }, { action, key, other })
  }
  const sourceOpen = (scope: string) => sourceCommand(page, { action: "open", scope, revision: edited.revision, id: crypto.randomUUID() })
  const switcherKey = async () => {
    await expect.poll(() => files("probe")).toMatchObject({ projectId })
    const result = await files("probe")
    if (!result || typeof result !== "object") throw new Error("The file switcher did not offer this project")
    return result.key
  }
  const assertModalBlocks = async (sourceScope: string, fileKey: string) => {
    expect(await sourceOpen(sourceScope)).toMatchObject({ ok: false })
    expect(await files("open", fileKey)).toBeNull()
    expect(await files("probe")).toBeNull()
    expect(await metadata(page)).toBeNull()
    await expect(page).toHaveURL(new RegExp("/welcome\\.md$"))
  }

  const firstKey = await switcherKey()
  await page.getByRole("button", { name: "File actions" }).tap()
  await page.getByRole("menuitem", { name: "Version history" }).tap()
  const history = page.getByRole("dialog", { name: "Version history" })
  await expect(history).toBeVisible()
  await assertModalBlocks(meta.scope, firstKey)
  await history.getByRole("button", { name: "Close version history" }).tap()
  await expect(history).toBeHidden()
  const resumed = await open(page, path)
  expect(resumed.data.text).toBe(original + draft)

  await page.getByRole("button", { name: "Back to files and projects" }).tap()
  const explorer = page.getByRole("region", { name: "Files and projects" })
  await expect(explorer).toBeVisible()
  expect(await sourceOpen(resumed.meta.scope)).toMatchObject({ ok: false })
  expect(await metadata(page)).toBeNull()
  const browseKey = await switcherKey()
  await explorer.getByRole("button", { name: "New file" }).tap()
  await page.getByRole("menuitem", { name: "New note", exact: true }).tap()
  const naming = page.getByRole("dialog", { name: /New note/i })
  const invalidName = "Use one file name without separators, leading dots, or control characters."
  appErrors.expect(invalidName)
  await naming.getByRole("textbox").fill("../bad")
  await naming.getByRole("button", { name: "Create", exact: true }).tap()
  await expect(naming.getByRole("alert")).toHaveText(invalidName)
  await assertModalBlocks(resumed.meta.scope, browseKey)
  await naming.getByRole("button", { name: "Cancel" }).tap()

  for (const [action, role] of [["Rename", "dialog"], ["Delete", "alertdialog"]] as const) {
    const key = await switcherKey()
    await explorer.getByRole("button", { name: "Actions for field.md" }).tap()
    await page.getByRole("menuitem", { name: action, exact: true }).tap()
    const dialog = page.getByRole(role)
    await expect(dialog).toBeVisible()
    await assertModalBlocks(resumed.meta.scope, key)
    await dialog.getByRole("button", { name: "Cancel" }).tap()
  }
  const key = await switcherKey()
  expect(await files("open", key)).toBe(true)
  expect((await open(page, other)).data.text).toBe("Other file.\n")
  await page.getByRole("button", { name: "Back to files and projects" }).tap()
  await explorer.getByRole("button", { name: path, exact: true }).tap()
  const restored = await open(page, path)
  expect(restored.data.text).toBe(original + draft)
  expect(restored.meta.recoveryKey).toBe(meta.recoveryKey)
  expect(fake.server.content(projectId, path)).toBe(original)
})
