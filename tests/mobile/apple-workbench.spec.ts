import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { unzipSync } from "fflate"
import type { SourceResult } from "../../shared/sourceContract.ts"
import { textAnchor } from "../../src/features/comments/placement.ts"
import { expect, test, type Page } from "../browser/fixtures.ts"
import { emailTokenHash, fakeSupabase, person, quiet, session, signedIn } from "../browser/fake-supabase.ts"
import { recordFrameMessages, releaseTransactions } from "../browser/rendered-support.ts"
import { offlineReady, serveBuild } from "../browser/offlineBuild.ts"
import { phoneBackend, phoneOrigin } from "./httpsWorkbench.ts"

const bridge = readFileSync(new URL("../../apple/App/Workspace.js", import.meta.url), "utf8")

async function install(page: Page, origin = phoneOrigin, nativeCanvas = true) {
  // Older clients still rely on the web tool palette.
  const script = nativeCanvas ? bridge : bridge.replace('nativeCanvas: "1", ', '')
  await page.addInitScript({ content: `
    if (window === top) {
      window.appleReports = {}
      const receiver = { postMessage({event, data, path, from}) {
        window.appleReports[event] = data
        if (event === "route") window.appleReports.visit = {path, from}
      } }
      ;(function(webkit) { ${script.replace("__WORKSPACE_ORIGIN__", origin)} })({ messageHandlers: { workspace: receiver, linkPreview: window.linkPreview } })
    }
  ` })
}

function send(page: Page, operation: string, input: Record<string, unknown>) {
  return page.evaluate(({ operation, input }) => {
    const host = (window as Window & { workspaceHost?: { run: (kind: string, input: unknown) => Promise<unknown> } }).workspaceHost
    return host?.run(operation, input)
  }, { operation, input })
}

function report(page: Page, name: string) {
  return page.evaluate(name => (window as Window & { appleReports?: Record<string, unknown> }).appleReports?.[name], name)
}

test("a declined Swift provider sign-in clears the response and lets you retry", async ({ page, appErrors }) => {
  await fakeSupabase(page, { origin: phoneBackend, providers: { github: true } })
  await install(page)
  const signIn = phoneOrigin + "/sign-in?next=%2Fsearch"
  const message = "Sign-in didn’t finish. Try again or choose another method."
  appErrors.expect(message)
  await page.goto(signIn)
  const retry = page.getByRole("button", { name: /Continue with GitHub/ })
  await expect(retry).toBeVisible()
  await send(page, "navigate", { action: "open", url: signIn + "#error=access_denied&error_description=example_detail" })
  await expect(page.getByRole("alert")).toHaveText(message, { timeout: 8000 })
  await expect(page).toHaveURL(signIn)
  await expect(retry).toBeEnabled()
  await expect(page.getByText("example_detail")).toHaveCount(0)
})

for (const method of ["provider", "email"] as const) {
  for (const start of ["cold", "already on sign-in"] as const) {
    test(`the Swift ${method} callback reopens the intended file when ${start}`, async ({ page }) => {
      const fake = await fakeSupabase(page, { origin: phoneBackend, providers: { github: true } })
      const id = crypto.randomUUID()
      const project = fake.server.remote(person.id)
      await project.createProject(id, "Notebook")
      const path = "Notes/Field work.md"
      await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: "# Lakeside" }])
      await install(page)
      const file = new URL("/projects/" + id + "/" + path, phoneOrigin)
      const signIn = new URL("/sign-in", phoneOrigin)
      signIn.searchParams.set("next", file.pathname)
      const response = session()
      const fragment = method === "email" ? new URLSearchParams({ token_hash: emailTokenHash, type: "email" }) : new URLSearchParams({
        access_token: response.access_token,
        refresh_token: response.refresh_token,
        expires_in: String(response.expires_in),
        token_type: response.token_type,
      })
      const url = signIn.href + "#" + fragment
      if (start === "cold") {
        await page.goto(url)
      } else {
        // The provider button can appear before the lazy auth client has read the URL.
        const release = Promise.withResolvers<void>()
        const client = "**/assets/supabase-*.js"
        if (method === "provider") await page.route(client, async route => {
          await release.promise
          await route.continue()
        }, { times: 1 })
        try {
          const loading = method === "provider" ? page.waitForRequest(client) : undefined
          await page.goto(signIn.href)
          await loading
          await expect(page.getByRole("button", { name: /Continue with GitHub/ })).toBeVisible()
          await send(page, "navigate", { action: "open", url })
          if (method === "provider") expect(await page.evaluate(() => location.hash === "")).toBe(true)
        } finally {
          release.resolve()
        }
      }
      await expect(page).toHaveURL(file.href)
      await expect.poll(() => report(page, "chrome-state")).toMatchObject({ path, title: "Field work.md" })
      await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByRole("heading", { name: "Lakeside" })).toBeVisible()
      expect(fake.requests.filter(request => request.url().endsWith("/auth/v1/verify"))).toHaveLength(method === "email" ? 1 : 0)
      expect(fake.requests.some(request => request.url().includes(response.access_token) || request.url().includes(emailTokenHash))).toBe(false)
    })
  }
}

test("Retry reports the same synchronous draft collision again with a fresh key", async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, "Trip")
  await signedIn(page)
  await install(page)
  const root = phoneOrigin + "/projects/" + id
  await page.goto(root)
  await expect.poll(() => report(page, "catalog")).toMatchObject({ projectId: id, canCreate: true })
  const openError = "Draft.md is an unsaved local file. Save it before using a file link."
  appErrors.expect(openError)
  await page.getByLabel("Import a file from this computer into the project").setInputFiles({
    name: "Draft.md", mimeType: "text/markdown", buffer: Buffer.from("# Unsent"),
  })
  await expect(page).toHaveURL(root + "/Draft.md")
  const catalog = () => report(page, "catalog")
  await expect.poll(catalog).toMatchObject({ failedPath: "Draft.md", openError })
  const { key } = await catalog() as { key: string }
  // Retry can sit on screen while the imported draft reaches IndexedDB.
  // It must still work after the tab and the stored file become one row.
  await expect.poll(() => page.evaluate(() => new Promise<string | undefined>((resolve, reject) => {
    const db = indexedDB.open("elaborating")
    db.onerror = () => reject(db.error)
    db.onsuccess = () => {
      const files = db.result.transaction("files").objectStore("files").getAll()
      db.result.close()
      files.onerror = () => reject(files.error)
      files.onsuccess = () => resolve(files.result.find(file => file.path === "Draft.md")?.draft?.content)
    }
  }))).toBe("# Unsent")
  expect(await send(page, "files", { action: "retry-link", key })).toMatchObject({ ok: true })
  await expect.poll(catalog).toMatchObject({ key: expect.not.stringContaining(key), failedPath: "Draft.md", openError })
  expect(await send(page, "files", { action: "retry-link", key })).toBeNull()
  expect(fake.server.projects.get(id)!.files.size).toBe(0)
})

test("a missing link reports its own path and an old Retry cannot interrupt the next note", async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  await project.createProject(id, "Field notes")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "today.md", content: "# Today" }])
  await signedIn(page)
  await install(page)
  const root = phoneOrigin + "/projects/" + id + "/"
  appErrors.expect("Cannot open absent.md: absent.md is not in this project.")
  await page.goto(root + "absent.md")
  await expect.poll(() => report(page, "catalog")).toMatchObject({
    failedPath: "absent.md", openError: "This file isn’t in the project. Check the link or choose another file.",
  })
  const { key } = await report(page, "catalog") as { key: string }
  await send(page, "navigate", { action: "open", url: root + "today.md" })
  await expect.poll(() => report(page, "chrome-state")).toMatchObject({ path: "today.md" })
  expect(await send(page, "files", { action: "retry-link", key })).toBeNull()
  await expect(page).toHaveURL(root + "today.md")
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByRole("heading", { name: "Today" })).toBeVisible()
})

test("project access protects existing roles and a direct visit identifies its owner before Back", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const editor = crypto.randomUUID()
  const invited = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, "Access")
  fake.server.emails.set(editor, "alex@example.com")
  fake.server.emails.set(invited, "lee@example.com")
  fake.server.names.set(editor, "Alex")
  fake.server.names.set(invited, "Alex")
  fake.server.share(id, editor, "editor")
  fake.server.invite(id, invited, "commenter")
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id)
  await expect.poll(() => report(page, "catalog")).toMatchObject({ projectId: id, profile: person.id, access: { owner: true } })
  const act = async (command: object) => {
    const { key } = await report(page, "catalog") as { key: string }
    return send(page, "files", { action: "project", key, command })
  }
  for (const email of ["Alex@example.com", "LEE@example.com"]) {
    expect(await act({ kind: "invite", email, role: "viewer" })).toMatchObject({ error: expect.stringContaining("already") })
  }
  expect(fake.server.invitationEmails).toEqual([])
  expect(await act({ kind: "change-role", userId: editor, previous: "viewer", role: "commenter" }))
    .toMatchObject({ error: expect.stringContaining("Access has changed") })
  expect(await act({ kind: "access" })).toMatchObject({ members: expect.arrayContaining([
    expect.objectContaining({ userId: editor, name: "Alex (alex@example.com)", role: "editor", invited: false }),
    expect.objectContaining({ userId: invited, name: "Alex (lee@example.com)", role: "commenter", invited: true }),
  ]) })
  const invitedAt = fake.server.projects.get(id)!.members.get(editor)!.invitedAt
  expect(await act({ kind: "change-role", userId: editor, previous: "editor", role: "viewer", invitedAt }))
    .toMatchObject({ members: expect.arrayContaining([expect.objectContaining({ userId: editor, role: "viewer" })]) })

  // A competing removal after the client read cannot turn this edit into an invitation.
  await page.route("**/rpc/change_member_role", async route => {
    await fake.server.remote(person.id).shareProject(id, editor, null)
    await route.fallback()
  }, { times: 1 })
  const conflict = await act({ kind: "change-role", userId: editor, previous: "viewer", role: "editor", invitedAt })
  expect(conflict).toMatchObject({ error: expect.stringContaining("Access has changed"),
    members: expect.not.arrayContaining([expect.objectContaining({ userId: editor })]) })
  expect(fake.server.projects.get(id)!.members.has(editor)).toBe(false)
  expect(fake.server.invitationEmails).toEqual([])
})

test("a replacement invitation requires its own stamp even when the role is unchanged", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const account = fake.server.remote(person.id)
  await account.createProject(id, "Access")
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id)
  await expect.poll(() => report(page, "catalog")).toMatchObject({ projectId: id, access: { owner: true } })
  const members = fake.server.projects.get(id)!.members
  for (const stamp of ["missing", "empty", "stale", "fresh"]) {
    const userId = crypto.randomUUID()
    fake.server.invite(id, userId, "viewer")
    const original = members.get(userId)!.invitedAt
    await account.shareProject(id, userId, null)
    fake.server.invite(id, userId, "viewer")
    const current = members.get(userId)!.invitedAt
    expect(current).not.toBe(original)
    const invitedAt = stamp === "missing" ? undefined : stamp === "empty" ? "" : stamp === "stale" ? original : current
    const command = { kind: "change-role", userId, previous: "viewer", role: "editor", invitedAt }
    const { key } = await report(page, "catalog") as { key: string }
    const result = await send(page, "files", { action: "project", key, command })
    const role = stamp === "fresh" ? "editor" : "viewer"
    if (stamp !== "fresh") expect.soft(result, stamp).toMatchObject({ error: expect.stringContaining("Access has changed") })
    expect.soft(result, stamp).toMatchObject({ members: expect.arrayContaining([
      expect.objectContaining({ userId, role, invitedAt: current, invited: true }),
    ]) })
    expect.soft(members.get(userId), stamp).toEqual({ role, invitedAt: current, acceptedAt: null })
  }
  expect(fake.server.calls.filter(call => call.method === "changeMemberRole")).toHaveLength(1)
})

test("a guarded Back reports the refused request before a retry can commit", async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  await project.createProject(id, "Field notes")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "log.md", content: "# Field log\n\nOriginal entry.\n" }])
  await signedIn(page)
  await recordFrameMessages(page)
  await install(page)
  const url = phoneOrigin + "/projects/" + id + "/log.md"
  await page.goto(url)
  const note = page.frameLocator('iframe[title="Isolated document preview"]')
  await note.getByText("Original entry.").click()
  await page.evaluate(() => { window.transactionGate.enabled = true })
  await page.keyboard.insertText("Draft in progress.")
  await page.waitForFunction(() => window.transactionGate.held.length > 0)
  const reason = "log.md has an edit or operation in progress."
  appErrors.expect(reason)
  const refused = crypto.randomUUID()
  const back = (request: string) => send(page, "navigate", { action: "open", request, url: phoneOrigin + "/" })
  await back(refused)
  await expect.poll(() => report(page, "departure-refused")).toMatchObject({ request: refused, reason: expect.stringContaining(reason) })
  await expect(page).toHaveURL(url)
  await releaseTransactions(page)
  await expect.poll(() => report(page, "chrome-state")).toMatchObject({ dirty: true })
  const request = crypto.randomUUID()
  await back(request)
  await expect(page).toHaveURL(phoneOrigin + "/")
  expect(await page.evaluate(() => history.state.nativeDeparture)).toBe(request)
})

test("only an in-note link asks Swift to retain the previous editor", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Reference notes")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "Notes/Start here.md", content: "[Trail](trail.md)" },
    { op: "put", path: "Notes/trail.md", content: "# Trail" },
    { op: "put", path: "Map.md", content: "# Map" },
  ])
  await signedIn(page)
  await page.addInitScript({ content: `
    window.linkPreview = { postMessage(path) {
      const visits = window.appleReports.captured ??= []
      visits.push(path)
      return new Promise(resolve => window.addEventListener("release-preview", resolve, { once: true }))
    } }
  ` })
  await install(page)
  const project = phoneOrigin + "/projects/" + id + "/"
  const start = new URL("Notes/Start%20here.md", project)
  const destination = new URL("Notes/trail.md", project)
  const map = new URL("Map.md", project)
  const editor = (name: string) => page.getByRole("tabpanel", { name, exact: true }).frameLocator('iframe[title="Isolated document preview"]')
  const frame = editor("Notes/Start here.md")
  const visit = () => report(page, "visit")
  const captured = () => report(page, "captured")
  const release = () => page.evaluate(() => window.dispatchEvent(new Event("release-preview")))
  const follow = async (count: number) => {
    await frame.getByRole("link", { name: "Trail" }).tap()
    await frame.getByRole("button", { name: "Open link", exact: true }).tap()
    await expect.poll(captured).toEqual(Array.from({ length: count }, () => start.pathname))
    await expect(page).toHaveURL(start.href)
    await expect(frame.getByRole("group", { name: "Link actions" })).toHaveCount(0)
  }
  const chooseMap = async (current: URL) => {
    await expect.poll(() => report(page, "catalog")).toMatchObject({ route: current.pathname })
    const { key } = await report(page, "catalog") as { key: string }
    expect(await send(page, "files", { action: "open", path: "Map.md", key })).toBe(true)
    await expect(page).toHaveURL(map.href)
    await expect.poll(visit).toEqual({ path: map.pathname, from: null })
  }

  await page.goto(start.href)
  await follow(1)
  await release()
  await expect(page).toHaveURL(destination.href)
  await expect.poll(visit).toEqual({ path: destination.pathname, from: start.pathname })
  await chooseMap(destination)
  await send(page, "navigate", { action: "open", url: start.href })
  await expect(page).toHaveURL(start.href)
  await expect.poll(visit).toEqual({ path: start.pathname, from: null })

  // Choosing a sidebar file while the snapshot is pending supersedes the link.
  await follow(2)
  await chooseMap(start)
  await release()
  await expect(editor("Map.md").getByRole("heading", { name: "Map" })).toBeVisible()
  await expect(page).toHaveURL(map.href)
  expect(await captured()).toEqual([start.pathname, start.pathname])
})

test("a Swift email link waits for explicit guest transfer and keeps the draft local until Save", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  const guest = "6c0ca1a0-0000-4000-8000-000000000001"
  const path = "welcome.mdx"
  const header = () => report(page, "chrome-state")
  const command = async (id: string) => send(page, "editor", { scope: (await header() as { scope: string }).scope, id })
  const source = page.getByRole("textbox", { name: "Source text" })
  const preview = page.frameLocator('iframe[title="Isolated document preview"]')
  await page.goto(phoneOrigin + "/projects/" + guest + "/" + path)
  await expect(preview.getByRole("heading", { name: "Welcome to elaborat.ing" })).toBeVisible()
  await expect.poll(header).toMatchObject({ path, dirty: false })
  await command("view:source")
  await expect(source).toContainText("Welcome to elaborat.ing")
  const draft = "Winter walk on the shore"
  await source.tap()
  await page.keyboard.press("ControlOrMeta+Home")
  await page.keyboard.insertText(draft + "\n\n")
  await expect.poll(header).toMatchObject({ dirty: true, saveEnabled: true })

  await send(page, "lifecycle", { active: false })
  await send(page, "lifecycle", { active: true })
  const link = new URL("/sign-in", phoneOrigin)
  link.hash = new URLSearchParams({ token_hash: emailTokenHash, type: "email" }).toString()
  await send(page, "navigate", { action: "open", url: link.href })
  // Sign-in reloads the page. Wait for Projects before reading from the new bridge.
  await expect(page).toHaveURL(phoneOrigin + "/")

  const library = () => report(page, "library-state")
  await expect.poll(library).toMatchObject({ kind: "account", profile: person.id, rows: [] })
  await quiet(fake)
  expect(fake.server.projects.size).toBe(0)
  const { scope } = await library() as { scope: string }
  expect(await send(page, "library", { scope, id: crypto.randomUUID(), action: "import-local" })).toMatchObject({ ok: true })
  await expect(page).toHaveURL(url => url.pathname.startsWith("/projects/") && !url.pathname.includes(guest))
  const id = new URL(page.url()).pathname.split("/")[2]
  await expect.poll(() => fake.server.projects.get(id)?.title).toBe("Local project")
  await expect.poll(() => fake.server.content(id, path)).toContain("Welcome to elaborat.ing")
  await expect.poll(() => report(page, "catalog")).toMatchObject({ projectId: id, canManage: true })
  const { key } = await report(page, "catalog") as { key: string }
  expect(await send(page, "files", { action: "open", key, path })).toBe(true)
  await expect(page).toHaveURL(phoneOrigin + "/projects/" + id + "/" + path)
  await expect(preview.getByText(draft, { exact: true })).toBeVisible()
  await expect.poll(header).toMatchObject({ path, dirty: true })
  await command("view:source")
  await expect(source).toContainText(draft)
  await quiet(fake)
  expect(fake.server.content(id, path)).not.toContain(draft)
  expect(fake.requests.filter(request => request.url().endsWith("/auth/v1/verify"))).toHaveLength(1)

  await command("save")
  await expect.poll(() => fake.server.content(id, path)).toContain(draft)
  await expect.poll(header).toMatchObject({ dirty: false, status: "Synced" })
  await page.reload()
  await expect.poll(header).toMatchObject({ path, dirty: false, sourceInput: true })
  await expect(source).toContainText(draft)
  expect(fake.server.projects.size).toBe(1)
})

test("the Swift Projects counts follow recovery of local changes and an accepted invitation", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const owner = fake.server.remote(crypto.randomUUID())
  const gone = crypto.randomUUID()
  const invited = crypto.randomUUID()
  const path = "Field.md"
  await owner.createProject(gone, "Shore")
  await owner.saveFiles(gone, crypto.randomUUID(), [{ op: "put", path, content: "# Survey" }])
  fake.server.share(gone, person.id, "editor")
  await owner.createProject(invited, "Glacier")
  fake.server.invite(invited, person.id, "viewer")
  await signedIn(page)
  await install(page)
  const header = () => report(page, "chrome-state")
  const library = () => report(page, "library-state")
  await page.goto(phoneOrigin + "/projects/" + gone + "/" + path)
  await expect.poll(header).toMatchObject({ path, status: "Synced" })
  await send(page, "editor", { scope: (await header() as { scope: string }).scope, id: "view:source" })
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toContainText("# Survey")
  await source.tap()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.insertText(" on the shore")
  await expect.poll(header).toMatchObject({ dirty: true, saveEnabled: true })
  await send(page, "navigate", { action: "open", url: phoneOrigin + "/" })
  await expect.poll(library).toMatchObject({ invitations: 1, deleted: 0, rows: [{ id: gone }] })

  await owner.deleteProject(gone)
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect.poll(library).toMatchObject({ invitations: 1, deleted: 1, rows: [] })
  const exportButton = page.getByRole("button", { name: "Download unsaved changes" })
  const file = page.waitForEvent("download")
  await exportButton.tap()
  const archive = await file
  expect(archive.suggestedFilename()).toBe("Shore unsaved changes.zip")
  const files = unzipSync(readFileSync(await archive.path()))
  expect(Object.keys(files)).toEqual([path])
  expect(new TextDecoder().decode(files[path])).toBe("# Survey on the shore")
  const remove = page.getByRole("button", { name: "Remove from this device" })
  await remove.tap()
  const confirm = page.getByRole("alertdialog", { name: "Remove Shore from this device?" })
  await confirm.getByRole("button", { name: "Cancel" }).tap()
  await expect(exportButton).toBeVisible()
  expect(await library()).toMatchObject({ deleted: 1 })
  await remove.tap()
  await confirm.getByRole("button", { name: "Remove", exact: true }).tap()
  await expect.poll(library).toMatchObject({ invitations: 1, deleted: 0 })

  await page.getByRole("button", { name: "Accept the invitation to Glacier" }).tap()
  await expect.poll(() => report(page, "catalog")).toMatchObject({ projectId: invited, canManage: false })
  await send(page, "navigate", { action: "open", url: phoneOrigin + "/" })
  await expect.poll(library).toMatchObject({ invitations: 0, deleted: 0, rows: [{ id: invited, role: "viewer" }] })
})

test("signing out clears the Swift Projects list and rejects an old project selection", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend, providers: { github: true } })
  const id = crypto.randomUUID()
  await fake.server.remote(person.id).createProject(id, "Field notes")
  await install(page)
  const link = new URL("/sign-in", phoneOrigin)
  link.hash = new URLSearchParams({ token_hash: emailTokenHash, type: "email" }).toString()
  await page.goto(link.href)
  // The callback replaces the document. Read bridge state only after the account menu has mounted.
  const account = page.getByRole("banner").getByRole("button", { name: "Signed in as " + person.email })
  await expect(account).toBeVisible()
  const library = () => report(page, "library-state")
  await expect.poll(library).toMatchObject({ kind: "account", rows: [{ id }] })
  const { scope } = await library() as { scope: string }
  await account.tap()
  await page.getByRole("menuitem", { name: "Sign out" }).tap()
  // Wait for the provider lookup as well as guest state before reloading.
  const guest = { kind: "guest", rows: [], invitations: 0, deleted: 0, methods: { providers: ["github"] } }
  await expect.poll(library).toMatchObject(guest)
  const stale = { scope, id: crypto.randomUUID(), action: "open", projectId: id }
  expect(await send(page, "library", stale)).toMatchObject({ ok: false })
  await expect(page).toHaveURL(phoneOrigin + "/")
  await page.reload()
  await expect.poll(library).toMatchObject(guest)
  await expect(page.getByText("Field notes", { exact: true })).toHaveCount(0)
  expect(fake.requests.filter(request => new URL(request.url()).pathname === "/auth/v1/logout")).toHaveLength(1)
})

test("the Swift header and folder disclose revoked access after a background change", async ({ page, appErrors }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(crypto.randomUUID())
  await owner.createProject(id, "Field notes")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Survey.md", content: "# North shore" }])
  fake.server.share(id, person.id, "editor")
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id + "/Survey.md")
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ status: "Synced", title: "Survey.md" })
  const safe = { top: 62, bottom: 34, left: 0, right: 0 }
  await send(page, "geometry", { ...safe, top: 108, restingTop: 108, safe, textScale: 1 })
  await quiet(fake)
  await send(page, "lifecycle", { active: false })
  await owner.shareProject(id, person.id, null)
  appErrors.expect("You can no longer change this project. Your work stays on this device.")
  appErrors.expect("Not synced")
  await send(page, "lifecycle", { active: true })
  await expect.poll(() => fake.left).toContain("realtime:project:" + id)
  await expect.poll(header).toMatchObject({ status: "On device only" })
  await expect.poll(() => report(page, "project-status")).toMatchObject({ projectId: id, error: expect.stringContaining("Your work stays on this device") })
  expect((await header() as { actions: { id: string }[] }).actions.some(item => item.id === "comments")).toBe(false)
  const warning = page.locator(".wb-notice").filter({ hasText: "Your work stays on this device" })
  await expect(warning).toBeVisible()
  await expect.poll(async () => (await warning.boundingBox())!.y).toBeGreaterThanOrEqual(108)
  const preview = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(preview.getByRole("heading", { name: "North shore" })).toBeVisible()

  // A re-invited viewer should get current content without formatting controls.
  await send(page, "lifecycle", { active: false })
  fake.server.share(id, person.id, "viewer")
  await send(page, "lifecycle", { active: true })
  await expect.poll(header).toMatchObject({ status: "View only", canInsert: false })
  await expect(warning).toHaveCount(0)
  const { scope } = await header() as { scope: string }
  await send(page, "editor", { scope, id: "view:source" })
  const text = page.locator(".cm-content:visible").first()
  await expect(text).toHaveAttribute("contenteditable", "false")
  await text.tap()
  await expect(page.getByRole("toolbar", { name: "Source tools" })).toBeHidden()
  await send(page, "editor", { scope: (await header() as { scope: string }).scope, id: "view:rendered" })

  // Restoring an editor's access should re-enable editing in the same session.
  await send(page, "lifecycle", { active: false })
  fake.server.share(id, person.id, "editor")
  await send(page, "lifecycle", { active: true })
  await expect.poll(header).toMatchObject({ status: "Synced", actions: expect.arrayContaining([expect.objectContaining({ id: "comments" })]) })
  await expect.poll(() => report(page, "project-status")).toMatchObject({ projectId: id, error: null })
  await expect(warning).toHaveCount(0)
  await expect(preview.getByRole("heading", { name: "North shore" })).toBeVisible()
})

test("an unavailable suggestion check leaves the note clear and retries only the read from the file menu", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const project = fake.server.remote(person.id)
  await project.createProject(id, "Writing room")
  await project.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Workshop.md", content: "Keep my draft" }])
  await signedIn(page)
  await install(page)
  let disconnected = true
  await page.route("**/rest/v1/rpc/get_note_review", route => disconnected && route.request().method() === "POST"
    ? route.abort("internetdisconnected") : route.fallback())
  await page.goto(phoneOrigin + "/projects/" + id + "/Workshop.md")
  const header = async () => await report(page, "chrome-state") as { scope: string; actions: {id: string; label: string; disabled?: boolean}[] }
  const retry = "Retry loading suggestions"
  await expect.poll(header).toMatchObject({ actions: expect.arrayContaining([expect.objectContaining({ label: retry, disabled: false })]) })
  await expect(page.frameLocator('iframe[title="Isolated document preview"]').getByText("Keep my draft")).toBeVisible()
  await expect(page.locator(".wb-session > [data-slot=alert]")).toHaveCount(0)
  await quiet(fake)
  const { scope, actions } = await header()
  disconnected = false
  const captured = { scope, id: actions.find(item => item.label === retry)!.id }
  await send(page, "editor", captured)
  const suggest = { label: "Suggest changes", disabled: false }
  await expect.poll(header).toMatchObject({ actions: expect.arrayContaining([expect.objectContaining(suggest)]) })

  // Both taps were made on the same note before its suggestions finished loading.
  // Retry now occupies the same menu position as Suggest changes. It must expire.
  await send(page, "editor", captured)
  await send(page, "editor", { scope, id: "view:source" })
  await expect(page.getByRole("textbox", { name: "Source text" })).toContainText("Keep my draft")
  expect((await header()).actions).toContainEqual(expect.objectContaining(suggest))
  expect(fake.requests.some(request => request.url().endsWith("/rpc/get_note_review"))).toBe(true)
  expect(fake.requests.some(request => request.url().endsWith("/rpc/save_note_review"))).toBe(false)
  await expect(page.getByText(/Suggestions saved to the project/)).toHaveCount(0)
  expect(fake.server.content(id, "Workshop.md")).toBe("Keep my draft")
})

test("the Swift conflict banner, comparison and retained copy clear the navigation bar", async ({ page, appErrors }) => {
  appErrors.expect("was changed on another device too, so its sync stopped.")
  appErrors.expect("Changed in two places: choose which version to keep")
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(person.id)
  const path = "Workshop.md"
  await owner.createProject(id, "Writing room")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: "Initial draft" }])
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id + "/" + path)
  const header = () => report(page, "chrome-state")
  const command = async (id: string) => send(page, "editor", { scope: (await header() as { scope: string }).scope, id })
  await expect.poll(header).toMatchObject({ status: "Synced" })
  const safe = { top: 62, bottom: 34, left: 0, right: 0 }
  const top = 114
  await send(page, "geometry", { ...safe, top, restingTop: top, safe, textScale: 1 })
  await quiet(fake)
  await command("view:source")
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toContainText("Initial draft")
  fake.offline = true
  await page.context().setOffline(true)
  await source.click()
  await page.keyboard.press("End")
  await page.keyboard.insertText(" from phone")
  await expect.poll(header).toMatchObject({ saveEnabled: true })
  await command("save")
  await expect.poll(header).toMatchObject({ dirty: false })
  const version = fake.server.projects.get(id)!.files.get(path)!.version
  const saved = await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, base_version: version, content: "Remote edit" }])
  expect(saved.status).toBe("saved")
  fake.offline = false
  await page.context().setOffline(false)
  const conflict = page.getByRole("alert").filter({ hasText: "was changed on another device too" })
  await expect(conflict).toBeVisible()
  await expect.poll(async () => (await conflict.boundingBox())!.y).toBeGreaterThanOrEqual(top)
  const compare = conflict.getByRole("button", { name: "Compare" })
  expect((await compare.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await compare.tap()
  const dialog = page.getByRole("dialog", { name: "Compare Workshop.md" })
  await expect(dialog.locator(".editor.modified")).toContainText("Remote edit")
  await expect.poll(async () => (await dialog.boundingBox())!.y).toBeGreaterThanOrEqual(top)
  const bounds = await dialog.boundingBox()
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height - safe.bottom + 1)
  await page.setViewportSize({ width: 912, height: 420 })
  const landscape = { top: 0, bottom: 20, left: 62, right: 62 }
  await send(page, "geometry", { ...landscape, top: 48, restingTop: 48, safe: landscape, textScale: 1 })
  await expect.poll(async () => (await dialog.boundingBox())!.x).toBeGreaterThanOrEqual(landscape.left)
  await expect.poll(async () => (await dialog.boundingBox())!.y).toBeGreaterThanOrEqual(48)
  const both = dialog.getByRole("button", { name: "Keep both" })
  await both.scrollIntoViewIfNeeded()
  await expect(both).toBeInViewport({ ratio: 0.95 })
  await both.tap()
  const open = page.getByRole("button", { name: "Open retained copy" })
  await expect(open).toBeVisible()
  await open.tap()
  await expect.poll(header).toMatchObject({ title: "Workshop (my copy).md" })
  await expect(open).toBeHidden()
  await expect.poll(() => fake.server.content(id, "Workshop (my copy).md")).toBe("Initial draft from phone")
  expect(fake.server.content(id, path)).toBe("Remote edit")
})

test("the Swift Files import writes a new file through the shared store and rejects collisions", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Apple Files")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Notes/a.md", content: "Keep me" }])
  await signedIn(page)
  await install(page)
  const route = phoneOrigin + "/projects/" + id
  await page.goto(route)
  // The initial folder index can precede the synced copy of Notes/a.md.
  // Take the import key only after that inventory is ready.
  await expect.poll(() => report(page, "catalog")).toMatchObject({ projectId: id, canManage: true, access: { prepared: true } })
  const { key } = await report(page, "catalog") as { key: string }
  const file = { action: "import", key, dir: "Notes", text: "# 新しい 🌊\n" }
  expect(await send(page, "files", { ...file, name: "a.md" })).toMatchObject({ error: expect.stringContaining("taken") })
  expect(await send(page, "files", { ...file, name: "../escape.md" })).toBeNull()
  expect(await send(page, "files", { ...file, name: "Imported.mdx" })).toEqual({ error: null })
  await expect(page).toHaveURL(route + "/Notes/Imported.mdx")
  await expect.poll(() => fake.server.content(id, "Notes/Imported.mdx")).toBe(file.text)
  expect(await fake.server.content(id, "Notes/a.md")).toBe("Keep me")
  await expect.poll(() => report(page, "catalog")).toMatchObject({ canManage: false })
  expect(await send(page, "files", { ...file, name: "stale.md" })).toBeNull()
})

test("the Swift reading sheet changes the shared appearance and restores it on launch", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend, providers: { github: true } })
  await install(page)
  await page.goto(phoneOrigin)
  await expect.poll(() => report(page, "display-state")).toMatchObject({ mode: "system" })
  const state = await report(page, "display-state") as { theme: string; reading: Record<string, unknown> }
  const input = { mode: "dark", theme: state.theme, reading: { ...state.reading, width: "wide", textSize: "large" } }
  expect(await send(page, "display", input)).toBe(true)
  await expect.poll(() => report(page, "display-state")).toMatchObject(input)
  // A WebKit reload aborts a provider lookup still in flight.
  await expect.poll(() => report(page, "library-state")).toMatchObject({ kind: "guest", methods: { providers: ["github"] } })
  await page.reload()
  await expect.poll(() => report(page, "display-state")).toMatchObject(input)
  await expect(page.locator("html")).toHaveAttribute("data-appearance-mode", "dark")
})

test.describe("Swift guest storage", () => {
  test.use({ serviceWorkers: "allow" })

  test("a fresh page can open, edit and save Source after the app server stops", async ({ page, context }) => {
    const current = fileURLToPath(new URL("../../dist", import.meta.url))
    const previous = process.env.ELABORATING_PREVIOUS_MOBILE_DIST
    const host = await serveBuild(previous ?? current)
    const address = host.url + "projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx"
    const open = async (tab: Page) => {
      await install(tab, new URL(host.url).origin)
      await tab.goto(address)
      const header = () => report(tab, "chrome-state")
      await expect.poll(header).toMatchObject({ path: "welcome.mdx" })
      const { scope } = await header() as { scope: string }
      const run = (id: string) => send(tab, "editor", { scope, id })
      const source = tab.getByRole("textbox", { name: "Source text" })
      // CodeMirror only mounts lines near the viewport. Read the full
      // document through the same command Swift uses for draft recovery.
      const read = async () => {
        const { scope } = await report(tab, "source") as { scope: string }
        const command = (action: string) => send(tab, "source", { scope, action, id: crypto.randomUUID() })
        const result = await command("open") as SourceResult | null
        if (!result?.ok || result.text === undefined) throw new Error("Could not read the complete guest note")
        expect(result.dirty).toBe(false)
        expect(await command("close")).toMatchObject({ ok: true })
        return result.text
      }
      const prependAndSave = async (line: string) => {
        const before = await read()
        await source.tap()
        await tab.keyboard.press("ControlOrMeta+Home")
        await tab.keyboard.insertText(line + "\n\n")
        await expect.poll(header).toMatchObject({ dirty: true, saveEnabled: true })
        await run("save")
        await expect.poll(header).toMatchObject({ dirty: false })
        await expect(source).toContainText(line)
        const saved = await read()
        expect(saved).toBe(line + "\n\n" + before)
        return saved
      }
      return { source, run, header, read, prependAndSave }
    }

    // WebKit's emulated offline setting can reject navigation before the
    // service worker sees it. Stop this test's server and open a new page.
    let original: string
    let installedModule: string
    const entry = (tab: Page) => tab.locator('script[type="module"][src]')
    try {
      const { source, run, prependAndSave } = await open(page)
      await run("view:source")
      await expect(source).toContainText("Welcome to elaborat.ing")
      await offlineReady(page)
      original = await prependAndSave("Field notes 🗺️ · 三 · café")
      if (previous) {
        // The installed version stays usable until the reader accepts the update.
        const installed = await entry(page).getAttribute("src")
        if (!installed) throw new Error("Missing installed module")
        host.site.root = current
        await page.reload()
        const update = page.getByRole("button", { name: "Update ready" })
        await expect(update).toBeVisible({ timeout: 30_000 })
        await expect(entry(page)).toHaveAttribute("src", installed)
        await expect(source).toContainText("Field notes 🗺️ · 三 · café")
        await Promise.all([page.waitForEvent("load"), update.click()])
        await expect(update).toBeHidden()
        await expect(source).toContainText("Field notes 🗺️ · 三 · café")
        await expect(entry(page)).not.toHaveAttribute("src", installed)
      }
      installedModule = await entry(page).evaluate(script => (script as HTMLScriptElement).src)
      await page.close()
    } finally {
      await host.close()
    }

    const offline = await context.newPage()
    const { source, read, prependAndSave } = await open(offline)
    await expect(source).toContainText("Field notes 🗺️ · 三 · café")
    // A reloaded WebKit tab can still report “activating”. Check the worker
    // controlling an independent page with the server completely stopped.
    await expect(entry(offline)).toHaveJSProperty("src", installedModule)
    await expect.poll(() => offline.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated")
    expect(await read()).toBe(original)
    const saved = await prependAndSave("Offline 🗒️ · π")
    expect(saved).toContain("Field notes 🗺️ · 三 · café")
    await offline.close()

    const reopened = await open(await context.newPage())
    await expect(reopened.source).toContainText("Offline 🗒️ · π")
    expect(await reopened.read()).toBe(saved)
    await expect.poll(reopened.header).toMatchObject({ dirty: false })
  })
})

test("a keyboard scroll cannot queue a hidden navigation bar for dismissal", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  await page.goto(phoneOrigin + "/projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx")
  const header = () => report(page, "chrome-scroll")
  await expect.poll(() => report(page, "chrome-state")).toMatchObject({ path: "welcome.mdx" })
  const safe = { top: 20, bottom: 0, left: 0, right: 0 }
  const keyboard = (renderedKeyboard: boolean) => send(page, "geometry", {
    ...safe, safe, top: 64, restingTop: 64, width: 375, height: 667, textScale: 1, regions: [], renderedKeyboard,
  })
  const scroll = (scroll: number) => page.evaluate(scroll => {
    window.dispatchEvent(new CustomEvent("elaborating:document-interaction:v1", { detail: { scroll } }))
  }, scroll)
  await keyboard(false)
  await scroll(40)
  await expect.poll(header).toBe(true)
  await keyboard(true)
  await expect.poll(header).toBe(false)
  await scroll(221)
  await expect.poll(header).toBe(false)
  await keyboard(false)
  await scroll(224)
  await expect.poll(header).toBe(false)
  await scroll(251)
  await expect.poll(header).toBe(true)
  await scroll(221)
  await expect.poll(header).toBe(false)
})

test("document controls leave text clear in a narrow window and use side gutters in landscape", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  await page.setViewportSize({ width: 375, height: 275 })
  await page.goto(phoneOrigin + "/projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx")
  const safe = { top: 0, bottom: 0, left: 0, right: 64 }
  const layout = (width: number, height: number, renderedKeyboard: boolean) => send(page, "geometry", {
    ...safe, safe, top: 54, restingTop: 54, width, height, textScale: 1, regions: [], renderedKeyboard,
  })
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ path: "welcome.mdx" })
  const frame = page.locator('iframe[title="Isolated document preview"]')
  await layout(375, 550, true)
  await expect.poll(() => frame.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(211)
  await layout(375, 550, false)
  await page.setViewportSize({ width: 375, height: 550 })
  await expect.poll(() => frame.evaluate(el => el.getBoundingClientRect().bottom)).toBeGreaterThan(530)
  await send(page, "editor", { scope: (await header() as { scope: string }).scope, id: "view:source" })
  const source = page.locator(".touch-source .cm-scroller:visible")
  await expect(source).toBeVisible()
  // Code scrolls behind the native dock. Only the end of the document
  // reserves space for it, so there is no opaque strip under the scroller.
  await expect.poll(() => source.evaluate(el => el.getBoundingClientRect().bottom)).toBeGreaterThan(530)
  // CodeMirror refines its wrapped height after the first scroll. Wait for
  // the real end, then measure the last row without scrolling it into view.
  await expect.poll(() => source.evaluate(async el => {
    el.scrollTop = el.scrollHeight
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop)
  })).toBeLessThanOrEqual(1)
  await expect(source.locator(".cm-line").filter({ hasText: "Your work here is saved" })).toBeInViewport()
  await expect.poll(() => source.locator(".cm-line").last().evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(480)
  await page.setViewportSize({ width: 956, height: 440 })
  await layout(956, 440, false)
  await expect.poll(() => source.evaluate(el => el.getBoundingClientRect().bottom)).toBeGreaterThan(420)
  await expect.poll(() => source.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(16 + 48)
  await expect.poll(() => source.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(956 - safe.right - 48)
})

test("Rendered keeps the active line above a docked keyboard after rotation", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  await page.setViewportSize({ width: 440, height: 956 })
  await page.goto(phoneOrigin + "/projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx")
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  const heading = frame.getByRole("heading", { name: "Drawings and diagrams" })
  await expect(heading).toBeVisible()
  const safe = { top: 0, bottom: 0, left: 0, right: 0 }
  const layout = (width: number, height: number, top: number) => send(page, "geometry", {
    ...safe, safe, top, restingTop: top, width, height, textScale: 1, regions: [],
  })
  await layout(440, 956, 116)
  await heading.tap()
  const hasCaret = () => heading.evaluate(h => h.contains(getSelection()?.focusNode ?? null))
  await expect.poll(hasCaret).toBe(true)
  // Swift reports the whole window. Only the frame above the keyboard resizes.
  await page.setViewportSize({ width: 440, height: 541 })
  await layout(956, 440, 54)
  await page.setViewportSize({ width: 956, height: 148 })
  await expect.poll(async () => {
    const box = await heading.boundingBox()
    return !!box && box.y >= 78 && box.y + box.height <= 148
  }).toBe(true)
  await expect.poll(hasCaret).toBe(true)
  await expect.poll(() => report(page, "chrome-state")).toMatchObject({ dirty: false })

  // A deliberate scroll away from the selection must still work.
  const first = frame.getByRole("heading", { name: "Welcome to elaborat.ing" })
  await heading.evaluate(() => new Promise<void>(resolve => {
    window.addEventListener("scroll", () => resolve(), { once: true })
    window.scrollTo(0, 0)
  }))
  await expect(first).toBeInViewport()
  await heading.evaluate(() => (document.activeElement as HTMLElement)?.blur())
  await page.setViewportSize({ width: 956, height: 175 })
  await expect(first).toBeInViewport()
})

test("Source keeps Undo above the keyboard when the workbench resizes after the visual viewport", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(person.id)
  await owner.createProject(id, "Keyboard rotation")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Trees.md", content: "**Pineapple**" }])
  await signedIn(page)
  await install(page)
  await page.setViewportSize({ width: 956, height: 440 })
  await page.goto(phoneOrigin + "/projects/" + id + "/Trees.md")
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ path: "Trees.md" })
  const { scope } = await header() as { scope: string }
  await send(page, "editor", { scope, id: "view:source" })
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toHaveText("**Pineapple**")
  await source.focus()
  const undo = page.getByRole("toolbar", { name: "Source tools" }).getByRole("button", { name: "Undo" })
  await expect(undo).toBeVisible()

  // iOS can report the new keyboard height while the page still has its
  // portrait layout. The final resize has no second visualViewport event.
  await page.locator(".wb-app").evaluate(async host => {
    const viewport = window.visualViewport!
    host.style.height = "956px"
    await new Promise(resolve => requestAnimationFrame(resolve))
    Object.defineProperty(viewport, "height", { configurable: true, value: 192 })
    viewport.dispatchEvent(new Event("resize"))
    await new Promise(resolve => requestAnimationFrame(resolve))
    host.style.removeProperty("height")
  })
  await expect.poll(async () => {
    const box = await undo.boundingBox()
    return !!box && box.y > 0 && box.y + box.height <= 192
  }).toBe(true)
  await expect(source).toHaveText("**Pineapple**")
  await expect.poll(header).toMatchObject({ scope, dirty: false })
})

test("Source exposes the current line and total as one accessible gutter", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(person.id)
  await owner.createProject(id, "Field notes")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Trees.md", content: "Pear\nApple" }])
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id + "/Trees.md")
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ path: "Trees.md" })
  const { scope } = await header() as { scope: string }
  await send(page, "editor", { scope, id: "view:source" })
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toBeVisible()
  const numbers = page.getByRole("img", { name: /^Line numbers,/ })
  await expect(numbers).toHaveAccessibleName("Line numbers, line 1 of 2")
  await source.press("ArrowDown")
  await source.press("End")
  await expect(numbers).toHaveAccessibleName("Line numbers, line 2 of 2")
  await source.press("Enter")
  await expect(numbers).toHaveAccessibleName("Line numbers, line 3 of 3")
  await source.press("ArrowUp")
  await expect(numbers).toHaveAccessibleName("Line numbers, line 2 of 3")
  await page.getByRole("toolbar", { name: "Source tools" }).getByRole("button", { name: "Undo" }).click()
  await expect(numbers).toHaveAccessibleName("Line numbers, line 2 of 2")
  await expect.poll(header).toMatchObject({ scope, dirty: false })
})

test("a short Source note keeps its line numbers aligned across insets and Dynamic Type changes", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const owner = fake.server.remote(person.id)
  await owner.createProject(id, "Field notes")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "Trees.md", content: "Lemon tree" }])
  await signedIn(page)
  await install(page)
  await page.setViewportSize({ width: 375, height: 772 })
  await page.goto(phoneOrigin + "/projects/" + id + "/Trees.md")
  const safe = { top: 32, bottom: 20, left: 0, right: 0 }
  const inset = (top: number, textScale = 1) => send(page, "geometry", {
    ...safe, safe, top, restingTop: top, width: 375, height: 772, textScale, regions: [],
  })
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ path: "Trees.md" })
  const { scope } = await header() as { scope: string }
  await inset(86)
  await send(page, "editor", { scope, id: "view:source" })
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toHaveText("Lemon tree")
  const number = page.locator(".cm-lineNumbers .cm-gutterElement").filter({ hasText: /^1$/ }).first()
  const line = source.locator(".cm-line").first()
  const aligned = async (top: number) => {
    await expect(source).toHaveCSS("padding-top", top + "px")
    await expect.poll(async () => {
      const [a, b] = await Promise.all([number.boundingBox(), line.boundingBox()])
      return a && b ? Math.abs(a.y - b.y) : Infinity
    }).toBeLessThan(2)
  }
  await aligned(102)
  await send(page, "editor", { scope, id: "focus" })
  await aligned(48)
  await send(page, "editor", { scope, id: "focus" })
  await aligned(102)
  await inset(53)
  await aligned(69)
  await expect(number).toHaveCSS("font-size", "12px")
  await inset(53, 2)
  await expect(line).toHaveCSS("font-size", "32px")
  await expect(number).toHaveCSS("font-size", "24px")
  await aligned(69)
  await inset(53)
  await expect(number).toHaveCSS("font-size", "12px")
  await aligned(69)
  await expect.poll(header).toMatchObject({ scope, dirty: false })
})

const poses = [
  { width: 951, height: 669, pane: { x: 0, y: 0, width: 475, height: 669 }, division: { x: 475, y: 0, width: 16, height: 669 } },
  { width: 951, height: 669, pane: { x: 476, y: 0, width: 475, height: 669 }, division: { x: 460, y: 0, width: 16, height: 669 } },
  { width: 669, height: 951, gutter: 72, pane: { x: 0, y: 0, width: 669, height: 475 }, division: { x: 0, y: 475, width: 669, height: 16 } },
  { width: 669, height: 951, gutter: 72, pane: { x: 0, y: 476, width: 669, height: 475 }, division: { x: 0, y: 460, width: 669, height: 16 } },
  { width: 669, height: 951, pane: { x: 0, y: 0, width: 669, height: 951 } },
  { width: 951, height: 669, pane: { x: 0, y: 0, width: 951, height: 669 } },
]

async function setPose(page: Page, { width, height, division }: typeof poses[number]) {
  const safe = { top: 0, bottom: 0, left: 0, right: 0 }
  await page.setViewportSize({ width, height })
  await send(page, "geometry", { ...safe, width, height, safe, restingTop: 44, textScale: 1,
    regions: division ? [{ kind: "division", ...division }] : [] })
}

test("Swift owns the palette and only the active drawing accepts its tool commands", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  const path = "/projects/6c0ca1a0-0000-4000-8000-000000000001/sketch.excalidraw"
  await page.goto(phoneOrigin + path)
  const palette = () => report(page, "canvas-tools")
  await expect.poll(palette, { timeout: 35_000 }).toMatchObject({ editable: true, tool: "hand" })
  await expect(page.getByRole("button", { name: "More tools", exact: true })).toHaveCount(0)
  const { scope } = await palette() as { scope: string }
  await send(page, "canvas-tool", { scope, path, id: "rectangle" })
  await expect.poll(palette).toMatchObject({ scope, tool: "rectangle" })
  await send(page, "canvas-tool", { scope: crypto.randomUUID(), path, id: "ellipse" })
  await send(page, "canvas-tool", { scope, path: "/other", id: "ellipse" })
  for (const pose of poses) {
    await setPose(page, pose)
    await expect.poll(() => page.locator("[data-canvas-stage]").boundingBox()).toEqual(pose.pane)
    expect(await palette()).toMatchObject({ scope, tool: "rectangle" })
  }
  await send(page, "canvas-tool", { scope, path, id: "hand" })
  await expect.poll(palette).toMatchObject({ scope, tool: "hand" })
})

test("the fallback palette keeps drawing tools on the same side of a fold as their trigger", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page, phoneOrigin, false)
  await page.goto(phoneOrigin + "/projects/6c0ca1a0-0000-4000-8000-000000000001/sketch.excalidraw")
  const tools = page.getByRole("button", { name: "More tools", exact: true })
  const menu = page.getByRole("menu")
  const fit = page.getByRole("menuitem", { name: "Fit drawing", exact: true })
  const stage = page.locator("[data-canvas-stage]")
  await expect(tools).toBeVisible({ timeout: 35_000 })
  for (const pose of poses) {
    await setPose(page, pose)
    const { pane } = pose
    await expect.poll(() => stage.boundingBox()).toEqual(pane)
    await tools.tap()
    await expect(fit).toBeVisible()
    await expect.poll(async () => {
      const box = await menu.boundingBox()
      return box && box.x >= pane.x && box.x + box.width <= pane.x + pane.width &&
        box.y >= pane.y + 44 && box.y + box.height <= pane.y + pane.height
    }).toBe(true)
    await fit.tap()
    await expect(fit).toBeHidden()
  }
})

test("Swift keeps document lines clear of the edge controls on a wide folded pane", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  await page.goto(phoneOrigin + "/projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx")
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ path: "welcome.mdx", sourceInput: false })
  const frame = page.locator('iframe[title="Isolated document preview"]')
  const source = page.locator(".touch-source .cm-scroller:visible")
  const { scope } = await header() as { scope: string }
  for (const pose of poses) {
    if (!pose.gutter) continue
    await setPose(page, pose)
    // The whole window is portrait, but the controls stack along the
    // sides of a landscape pane. Each button is 48 points wide, inset 16.
    for (const [mode, surface] of [["rendered", frame], ["source", source]] as const) {
      await send(page, "editor", { scope, id: "view:" + mode })
      await expect(surface).toBeVisible()
      await expect.poll(() => surface.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(pose.gutter)
      await expect.poll(() => surface.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(pose.width - pose.gutter)
    }
  }
})

test("Swift layout retains a dirty Source editor while folding and unfolding", async ({ page }) => {
  await fakeSupabase(page, { origin: phoneBackend })
  await install(page)
  await page.goto(phoneOrigin + "/projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx")
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ path: "welcome.mdx", sourceInput: false })
  const { scope } = await header() as { scope: string }
  const command = (id: string) => send(page, "editor", { scope, id })
  await command("view:source")
  const source = page.getByRole("textbox", { name: "Source text" })
  await expect(source).toContainText("Welcome to elaborat.ing")
  await source.tap()
  await page.keyboard.press("ControlOrMeta+Home")
  await page.keyboard.insertText("Trip notes\n\n")
  await expect.poll(header).toMatchObject({ dirty: true, saveEnabled: true })
  await source.evaluate(node => node.setAttribute("data-before-fold", "true"))
  for (const pose of poses) {
    await setPose(page, pose)
    const gutter = pose.gutter ?? 0
    const expected = { ...pose.pane, x: pose.pane.x + gutter, width: pose.pane.width - 2 * gutter }
    await expect.poll(() => page.locator(".wb-session").boundingBox()).toEqual(expected)
    await expect(source).toHaveAttribute("data-before-fold", "true")
    await expect(source).toContainText("Trip notes")
    await expect.poll(header).toMatchObject({ scope, dirty: true, saveEnabled: true })
  }
  await command("save")
  await expect.poll(header).toMatchObject({ dirty: false })
  await page.reload()
  await expect(source).toContainText("Trip notes")
})

test("the drawing tools menu clears the native bar in both orientations", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Drawing tools")
  const content = JSON.stringify({ type: "excalidraw", version: 2, elements: [], files: {}, appState: {} })
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "sketch.excalidraw", content }])
  await signedIn(page)
  await install(page, phoneOrigin, false)
  await page.goto(phoneOrigin + "/projects/" + id + "/sketch.excalidraw")
  const tools = page.getByRole("button", { name: "More tools", exact: true })
  await expect(tools).toBeVisible({ timeout: 35_000 })
  for (const [width, height, top, side] of [[420, 912, 116, 0], [912, 420, 48, 62]]) {
    await page.setViewportSize({ width, height })
    const safe = { top: side ? 0 : 62, bottom: 18, left: side, right: side }
    await send(page, "geometry", { ...safe, top, width, height, safe, restingTop: top, textScale: 1 })
    await tools.click()
    const fit = page.getByRole("menuitem", { name: "Fit drawing", exact: true })
    await expect(fit).toBeVisible()
    await expect.poll(async () => (await fit.boundingBox())!.y).toBeGreaterThanOrEqual(top)
    await fit.tap()
    await expect(fit).toBeHidden()
  }
})

test("an orphaned discussion keeps its quote and replies when a phone reattaches it", async ({ page }) => {
  const fake = await fakeSupabase(page, { origin: phoneBackend })
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  const path = "Survey.md"
  const removed = "Check the old suspension bridge."
  const replacement = "Walk the northern ridge."
  const original = "# Survey\n\n## Last season\n\n" + removed + "\n\n## This season\n\n" + replacement + "\n"
  const start = original.indexOf(removed)
  await remote.createProject(id, "Trail notes")
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content: original }])
  const file = fake.server.projects.get(id)!.files.get(path)!
  const thread = crypto.randomUUID()
  const body = "Which side should we map?"
  const reply = "Use the new route."
  fake.comments.call(person.id, "add_comment", {
    project_id: id, thread_id: thread, file_id: file.id, file_version: file.version,
    anchor: textAnchor(original, start, start + removed.length), body,
  })
  fake.comments.call(person.id, "reply_comment", { thread_id: thread, comment_id: crypto.randomUUID(), body: reply })
  await remote.saveFiles(id, crypto.randomUUID(), [{ op: "put", path, base_version: file.version, content: "# Survey\n\n## This season\n\n" + replacement + "\n" }])
  await signedIn(page)
  await install(page)
  await page.goto(phoneOrigin + "/projects/" + id + "/" + path)
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(frame.getByText(replacement)).toBeVisible()
  const header = () => report(page, "chrome-state")
  await expect.poll(header).toMatchObject({ actions: expect.arrayContaining([expect.objectContaining({ id: "comments" })]) })
  const { scope } = await header() as { scope: string }
  await send(page, "editor", { scope, id: "comments" })
  const card = page.getByRole("article").filter({ hasText: body })
  await expect(card).toContainText("Detached")
  await expect(card).toContainText(removed)
  await expect(card).toContainText(reply)
  await card.getByRole("button", { name: "Attach to text" }).tap()
  const prompt = page.getByRole("group", { name: "Select the text this comment is about" })
  await expect(prompt).toBeVisible()
  await frame.getByText(replacement).click({ clickCount: 3 })
  await page.getByRole("button", { name: "Attach here", exact: true }).tap()
  await expect(prompt).toHaveCount(0)
  // Selecting the thread when Attach finishes returns it to the native sheet.
  const discussion = () => report(page, "comment")
  await expect.poll(discussion).toMatchObject({
    mode: "thread", attached: true, canReveal: true, quote: replacement,
    messages: [{ body }, { body: reply }],
  })
  const attached = await discussion() as { scope: string }
  expect(await send(page, "comment", { scope: attached.scope, action: "reveal", id: crypto.randomUUID() })).toMatchObject({ ok: true })
  await expect.poll(discussion).toBeNull()
  await expect(frame.locator(".comment-highlight")).toHaveText(replacement)
  expect(fake.comments.threads.map(row => row.anchor)).toMatchObject([{ kind: "text", quote: { exact: replacement } }])
})
