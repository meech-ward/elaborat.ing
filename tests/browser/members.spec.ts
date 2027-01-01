import AxeBuilder from "./axe.ts"
import { expect, test, type Locator, type Page } from "./fixtures.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"

// Who a project is shared with, from its menu on the projects home: the owner
// changes roles and removes people, everyone else only sees the list.

const OWNER = "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f"
const MEMBER = "6e7f8091-ab2c-4d3e-8f4a-5b6c7d8e9fa0"
const INVITED = "7f8091a2-bc3d-4e4f-9a5b-6c7d8e9fa0b1"

/** A project `owner` owns, shared with MEMBER (accepted, as `role`) and INVITED (not yet accepted, as commenter). */
async function sharedProject(server: FakeProjectServer, owner: string, title: string, role: "viewer" | "editor" = "editor") {
  server.emails.set(OWNER, "owner@example.com")
  server.emails.set(MEMBER, "member@example.com")
  server.emails.set(INVITED, "invited@example.com")
  const id = crypto.randomUUID()
  await server.remote(owner).createProject(id, title)
  server.share(id, MEMBER, role)
  server.invite(id, INVITED, "commenter")
  return id
}

/** Pick a role in a role select (the shadcn select). */
async function chooseRole(scope: Locator, label: string, role: string) {
  await scope.getByLabel(label).click()
  await scope.page().getByRole("option", { name: role, exact: true }).click()
}

async function openMembers(page: Page, title: string) {
  await page.goto(APP_URL)
  await expect(page.getByRole("heading", { name: "Your projects" })).toBeVisible()
  await page.getByRole("button", { name: `Actions for ${title}` }).click()
  await page.getByRole("menuitem", { name: "Members" }).click()
  const dialog = page.getByRole("dialog", { name: `Members of ${title}` })
  await expect(dialog.getByRole("list", { name: "Members" })).toBeVisible()
  return dialog
}

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).include('[role="dialog"]').analyze()
  expect(results.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
}

test("an unconfirmed role change refreshes access without crediting the writer or repeating the request", async ({ page, appErrors }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Drift", "viewer")
  await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Drift")
  let writes = 0
  await page.route("**/rpc/change_member_role", async route => {
    writes++
    const body = route.request().postDataJSON()
    await server.remote(person.id).changeMemberRole(id, MEMBER, body.previous_role, body.invited_at, body.member_role)
    await route.abort()
  })
  appErrors.expect("We couldn’t confirm the change")
  page.once("dialog", confirmation => void confirmation.accept())
  await chooseRole(dialog, "Role for member@example.com", "Editor")
  await expect(dialog.getByRole("alert")).toContainText("We couldn’t confirm the change")
  await expect(dialog.getByRole("list")).toHaveAttribute("aria-busy", "false")
  await expect(dialog.getByLabel("Role for member@example.com")).toContainText("Editor")
  await expect(dialog.getByRole("status")).toHaveCount(0)
  expect(writes).toBe(1)
})

test("the owner sees a member and an invitation, changes the member's role, and removes the invitation", async ({ page }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Team notes")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Team notes")
  const entries = dialog.getByRole("list", { name: "Members" }).getByRole("listitem")
  await expect(entries).toHaveCount(3)
  await expect(entries.nth(0)).toHaveText("person@example.com (you)Owner")
  await expect(entries).toContainText(["person@example.com", "member@example.com", "invited@example.com"])
  await expect(entries.nth(2)).toContainText("Invited, not yet accepted")
  await expect(dialog.getByLabel("Role for member@example.com")).toContainText("Editor")
  await expect(dialog.getByLabel("Role for invited@example.com")).toContainText("Commenter")
  // The owner's own entry has no controls.
  await expect(entries.nth(0).getByRole("combobox")).toHaveCount(0)
  await expect(entries.nth(0).getByRole("button")).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused()
  await expectNoAxeViolations(page)

  page.once("dialog", confirmation => void confirmation.dismiss())
  await chooseRole(dialog, "Role for member@example.com", "Viewer")
  await expect(dialog.getByLabel("Role for member@example.com")).toContainText("Editor")
  expect(server.projects.get(id)!.members.get(MEMBER)?.role).toBe("editor")
  page.once("dialog", confirmation => void confirmation.accept())
  await chooseRole(dialog, "Role for member@example.com", "Viewer")
  await expect(dialog.getByRole("status")).toHaveText("member@example.com is now a viewer.")
  expect(server.projects.get(id)!.members.get(MEMBER)?.role).toBe("viewer")
  await expect(dialog.getByLabel("Role for member@example.com")).toContainText("Viewer")

  // Dismissing the confirmation keeps the member.
  page.once("dialog", (confirmation) => void confirmation.dismiss())
  await dialog.getByRole("button", { name: "Remove member@example.com" }).click()
  await expect(entries).toHaveCount(3)
  expect(fake.requests.filter((request) => request.url().endsWith("/rpc/change_member_role")).map((request) => request.postDataJSON())).toEqual([
    { project_id: id, member_id: MEMBER, previous_role: "editor", invited_at: server.projects.get(id)!.members.get(MEMBER)!.invitedAt, member_role: "viewer" },
  ])

  let question = ""
  page.once("dialog", (confirmation) => {
    question = confirmation.message()
    void confirmation.accept()
  })
  await dialog.getByRole("button", { name: "Remove the invitation for invited@example.com" }).click()
  await expect(dialog.getByRole("status")).toHaveText("Removed the invitation for invited@example.com.")
  expect(question).toBe("Remove the invitation for invited@example.com to Team notes?")
  await expect(entries).toHaveCount(2)
  await expect(dialog.getByRole("list", { name: "Members" })).not.toContainText("invited@example.com")
  expect(server.projects.get(id)!.members.has(INVITED)).toBe(false)
  // Focus stays in the dialog, on the list, once the button is gone.
  await expect(dialog.getByRole("list", { name: "Members" })).toBeFocused()

  await dialog.getByRole("button", { name: "Close" }).click()
  await expect(dialog).toBeHidden()
})

const EDITOR_WARNING = "Editors can change and delete files, and their agents can too."
const shareCalls = (fake: FakeSupabase) =>
  fake.requests.filter((request) => request.url().endsWith("/functions/v1/share")).map((request) => request.postDataJSON())

test("a 500 after recording an invitation shows the refreshed member without suggesting a second send", async ({ page, appErrors }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Ridge")
  await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Ridge")
  const invite = dialog.getByRole("button", { name: "Invite", exact: true })
  const address = dialog.getByLabel("Invite by email")
  let requests = 0
  await page.route("**/functions/v1/share", async route => {
    const body = route.request().postDataJSON()
    requests++
    const headers = { "Access-Control-Allow-Origin": "*" }
    if (body.email === "invalid@example.com") {
      return route.fulfill({ status: 400, headers, json: { error: "Enter an email address" } })
    }
    await server.remote(person.id).inviteByEmail(id, body.email, body.role)
    await route.fulfill({ status: 500, headers, json: { error: "The project could not be shared. Try again." } })
  })

  appErrors.expect("Not invited: Enter an email address")
  await address.fill("invalid@example.com")
  await invite.click()
  await expect(dialog.getByRole("alert")).toHaveText("Not invited: Enter an email address")
  expect(server.invitationEmails).toHaveLength(0)

  appErrors.expect("We couldn’t confirm the change")
  await address.fill("new@example.com")
  await invite.click()
  await expect(dialog.getByLabel("Role for new@example.com")).toContainText("Viewer")
  await expect(dialog.getByRole("alert")).toContainText("We couldn’t confirm the change")
  await expect(dialog.getByRole("alert")).not.toContainText(/Not invited|Try again/i)
  appErrors.expect("new@example.com is already invited")
  await address.fill("new@example.com")
  await invite.click()
  await expect(dialog.getByRole("alert")).toContainText("already invited")
  expect(requests).toBe(2)
  expect(server.invitationEmails).toHaveLength(1)
})

test("a lost invitation response and unavailable refresh leave only Check access until membership is known", async ({ page, appErrors }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Ridge")
  await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Ridge")
  await page.route("**/functions/v1/share", async route => {
    const body = route.request().postDataJSON()
    await server.remote(person.id).inviteByEmail(id, body.email, body.role)
    await page.route("**/rpc/list_members", next => next.abort(), { times: 1 })
    await route.abort()
  })
  appErrors.expect("We couldn’t confirm the change")
  await dialog.getByLabel("Invite by email").fill("new@example.com")
  await dialog.getByRole("button", { name: "Invite", exact: true }).click()
  await expect(dialog.getByRole("alert")).toContainText("We couldn’t confirm the change")
  const check = dialog.getByRole("button", { name: "Check access" })
  await expect(check).toBeEnabled()
  await expect(dialog.getByRole("form")).toHaveCount(0)
  await check.click()
  await expect(dialog.getByLabel("Role for new@example.com")).toContainText("Viewer")
  expect(server.invitationEmails).toHaveLength(1)
})

test("the owner invites an email without an account, after a warning for an editor", async ({ page }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Team notes")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Team notes")
  const form = dialog.getByRole("form", { name: "Invite people" })
  await expect(form).toContainText("People without an account get an email to join.")
  await expect(form.getByLabel("Role for the invitation")).toContainText("Viewer")
  await form.getByLabel("Invite by email").fill("new@example.com")
  await chooseRole(form, "Role for the invitation", "Editor")

  // Dismissing the warning invites nobody.
  let question = ""
  page.once("dialog", (confirmation) => {
    question = confirmation.message()
    void confirmation.dismiss()
  })
  await form.getByRole("button", { name: "Invite" }).click()
  await expect.poll(() => question).toBe(`Invite new@example.com to Team notes as an editor? ${EDITOR_WARNING}`)
  expect(shareCalls(fake)).toEqual([])

  page.once("dialog", (confirmation) => void confirmation.accept())
  await form.getByRole("button", { name: "Invite" }).click()
  await expect(dialog.getByRole("status")).toHaveText("Invited new@example.com.")
  expect(shareCalls(fake)).toEqual([{ projectId: id, email: "new@example.com", role: "editor" }])
  expect(server.invitationEmails).toEqual([{ to: "new@example.com", projectId: id, role: "editor" }])
  const entries = dialog.getByRole("list", { name: "Members" }).getByRole("listitem")
  await expect(entries).toHaveCount(4)
  await expect(entries.nth(3)).toContainText("new@example.com")
  await expect(entries.nth(3)).toContainText("Invited, not yet accepted")
  await expect(dialog.getByLabel("Role for new@example.com")).toContainText("Editor")
  await expect(form.getByLabel("Invite by email")).toHaveValue("")
  await expectNoAxeViolations(page)
})

test("the owner invites an existing account as a viewer without a warning, and not someone who already has access", async ({ page, appErrors }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Team notes")
  const FRIEND = "8091a2b3-cd4e-4f5a-8b6c-7d8e9fa0b1c2"
  server.emails.set(FRIEND, "friend@example.com")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Team notes")
  const form = dialog.getByRole("form", { name: "Invite people" })
  let asked = false
  page.on("dialog", (confirmation) => {
    asked = true
    void confirmation.dismiss()
  })

  await form.getByLabel("Invite by email").fill("Friend@Example.com")
  await form.getByRole("button", { name: "Invite" }).click()
  await expect(dialog.getByRole("status")).toHaveText("Invited Friend@Example.com.")
  expect(asked).toBe(false)
  expect(server.projects.get(id)!.members.get(FRIEND)).toMatchObject({ role: "viewer", acceptedAt: null })
  expect(server.invitationEmails).toEqual([])

  appErrors.expect("member@example.com already has access. Change their role in the list.")
  await form.getByLabel("Invite by email").fill("member@example.com")
  await form.getByRole("button", { name: "Invite" }).click()
  await expect(dialog.getByRole("alert")).toHaveText("member@example.com already has access. Change their role in the list.")
  expect(shareCalls(fake)).toEqual([{ projectId: id, email: "Friend@Example.com", role: "viewer" }])
})

test("making a member an editor asks first", async ({ page }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Team notes", "viewer")
  await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Team notes")
  let question = ""
  page.once("dialog", (confirmation) => {
    question = confirmation.message()
    void confirmation.dismiss()
  })
  await chooseRole(dialog, "Role for member@example.com", "Editor")
  await expect.poll(() => question).toBe(`Make member@example.com an editor of Team notes? ${EDITOR_WARNING}`)
  await expect(dialog.getByLabel("Role for member@example.com")).toContainText("Viewer")
  expect(server.projects.get(id)!.members.get(MEMBER)?.role).toBe("viewer")

  page.once("dialog", (confirmation) => void confirmation.accept())
  await chooseRole(dialog, "Role for member@example.com", "Editor")
  await expect(dialog.getByRole("status")).toHaveText("member@example.com is now an editor.")
  expect(server.projects.get(id)!.members.get(MEMBER)?.role).toBe("editor")
})

test("the owner makes a member the owner after a confirmation naming them, and becomes an editor", async ({ page }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, person.id, "Team notes", "viewer")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Team notes")
  const transfers = () => fake.requests.filter((request) => request.url().endsWith("/rpc/transfer_project")).map((request) => request.postDataJSON())
  // Only people who have accepted can become the owner.
  await expect(dialog.getByRole("button", { name: "Make invited@example.com the owner" })).toHaveCount(0)

  await dialog.getByRole("button", { name: "Make member@example.com the owner" }).click()
  const confirm = page.getByRole("alertdialog", { name: "Transfer Team notes" })
  await expect(confirm).toContainText(
    "member@example.com can then change who has access and delete the project permanently. You stay on as an editor, and only they can hand it back.",
  )
  await expect(confirm.getByLabel("New owner")).toContainText("member@example.com (Viewer)")
  const axe = await new AxeBuilder({ page }).include('[role="alertdialog"]').analyze()
  expect(axe.violations.map((violation) => violation.id)).toEqual([])

  // Cancelling changes nothing.
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).toBeHidden()
  expect(transfers()).toEqual([])
  expect(server.projects.get(id)!.owner).toBe(person.id)

  await dialog.getByRole("button", { name: "Make member@example.com the owner" }).click()
  await confirm.getByRole("button", { name: "Make member@example.com the owner" }).click()
  await expect(confirm).toBeHidden()
  await expect(dialog.getByRole("status")).toHaveText("member@example.com is now the owner of Team notes. You are an editor.")
  expect(transfers()).toEqual([{ project_id: id, new_owner_id: MEMBER }])
  expect(server.projects.get(id)!.owner).toBe(MEMBER)
  expect(server.projects.get(id)!.members.get(person.id)?.role).toBe("editor")
  // The list is read again: the new owner first, this person an editor, the invitation no longer shown to them.
  await expect(dialog.getByRole("list", { name: "Members" }).getByRole("listitem")).toHaveText(["member@example.comOwner", "person@example.com (you)Editor"])
  await expect(dialog).toContainText("Only its owner can change this.")
  await expect(dialog.getByRole("combobox")).toHaveCount(0)
  await expect(dialog.getByRole("list", { name: "Members" })).toBeFocused()

  // The project's menu is an editor's now: no permanent delete, and they can leave.
  await dialog.getByRole("button", { name: "Close" }).click()
  await page.getByRole("button", { name: "Actions for Team notes" }).click()
  await expect(page.getByRole("menuitem", { name: "Leave project" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Delete permanently" })).toHaveCount(0)
})

test("a member sees who has access, without controls or invitations", async ({ page }) => {
  const server = new FakeProjectServer()
  const id = await sharedProject(server, OWNER, "Their notes", "viewer")
  server.share(id, person.id, "editor")
  await fakeSupabase(page, { server })
  await signedIn(page)
  const dialog = await openMembers(page, "Their notes")
  await expect(dialog).toContainText("Only its owner can change this.")
  await expect(dialog.getByRole("list", { name: "Members" }).getByRole("listitem")).toHaveText([
    "owner@example.comOwner",
    "member@example.comViewer",
    "person@example.com (you)Editor",
  ])
  await expect(dialog.getByRole("combobox")).toHaveCount(0)
  await expect(dialog.getByRole("form")).toHaveCount(0)
  await expect(dialog.getByRole("button")).toHaveText(["Close"])
  await expectNoAxeViolations(page)
})

test("the members of a project need a connection", async ({ page, appErrors }) => {
  appErrors.expect("Seeing who a project is shared with needs a connection. Try again when you are online.")
  const server = new FakeProjectServer()
  await sharedProject(server, person.id, "Team notes")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  await page.goto(APP_URL)
  await expect(page.getByRole("link", { name: "Team notes" })).toBeVisible()
  fake.offline = true
  await page.getByRole("button", { name: "Actions for Team notes" }).click()
  await page.getByRole("menuitem", { name: "Members" }).click()
  const dialog = page.getByRole("dialog", { name: "Members of Team notes" })
  await expect(dialog.getByRole("alert")).toHaveText("Seeing who a project is shared with needs a connection. Try again when you are online.")
  await expect(dialog.getByRole("list")).toHaveCount(0)
})

test("someone removed from a project they have open is told, and the page stops listening for its changes", async ({ page, appErrors }) => {
  const server = new FakeProjectServer()
  const id = crypto.randomUUID()
  await server.remote(OWNER).createProject(id, "Their notes")
  await server.remote(OWNER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "notes/a.md", content: "# A\n" }])
  server.share(id, person.id, "viewer")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/notes/a.md`, APP_URL).href)
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  const topic = `realtime:project:${id}`
  expect(fake.left).not.toContain(topic)

  // Removing someone raises the revision, so their open page hears it and syncs.
  appErrors.expect("You can no longer change this project. Your work stays on this device.")
  appErrors.expect("You no longer have access; your copy stays on this device")
  await server.remote(OWNER).shareProject(id, person.id, null)
  fake.signal(id, server.projects.get(id)!.revision)
  await expect(page.getByText("You can no longer change this project. Your work stays on this device.").first()).toBeVisible()
  await expect.poll(() => fake.left).toContain(topic)
})

test("someone invited back gets the project's current files again, as the role they have now", async ({ page, appErrors }) => {
  const server = new FakeProjectServer()
  const id = crypto.randomUUID()
  const owner = server.remote(OWNER)
  await owner.createProject(id, "Their notes")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "# A\n" }])
  server.share(id, person.id, "editor")
  const fake = await fakeSupabase(page, { server })
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.md`, APP_URL).href)
  const synced = page.getByRole("status").filter({ hasText: "Synced" })
  await expect(synced).toBeVisible({ timeout: 15_000 })
  appErrors.expect("You can no longer change this project. Your work stays on this device.")
  appErrors.expect("You no longer have access; your copy stays on this device")
  await owner.shareProject(id, person.id, null)
  fake.signal(id, server.projects.get(id)!.revision)
  const told = page.getByText("You can no longer change this project. Your work stays on this device.")
  await expect(told.first()).toBeVisible()

  server.share(id, person.id, "viewer")
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "# A\n\nWritten meanwhile.\n", base_version: 1 }])
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(page.locator(".monaco-editor:visible .view-lines").first()).toContainText("Written meanwhile.")
  await expect(told).toHaveCount(0)
  // As a viewer: typing in it changes nothing.
  await page.locator(".monaco-editor:visible .view-lines").first().click()
  await page.keyboard.type("Not mine to change.")
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("someone removed from the project they have open is told over the file", async ({ page, appErrors }) => {
    const server = new FakeProjectServer()
    const id = crypto.randomUUID()
    await server.remote(OWNER).createProject(id, "Their notes")
    await server.remote(OWNER).saveFiles(id, crypto.randomUUID(), [{ op: "put", path: "a.md", content: "# A\n\nStill readable.\n" }])
    server.share(id, person.id, "editor")
    const fake = await fakeSupabase(page, { server })
    await signedIn(page)
    await page.goto(new URL(`projects/${id}/a.md`, APP_URL).href)
    const note = page.frameLocator('iframe[title="Isolated document preview"]').getByText("Still readable.")
    await expect(note).toBeVisible({ timeout: 15_000 })
    appErrors.expect("You can no longer change this project. Your work stays on this device.")
    appErrors.expect("You no longer have access; your copy stays on this device")
    await server.remote(OWNER).shareProject(id, person.id, null)
    fake.signal(id, server.projects.get(id)!.revision)
    await expect(page.locator(".wb-notice").filter({ hasText: "You can no longer change this project. Your work stays on this device." })).toBeVisible()
    await expect(note).toBeVisible()
  })

  test("the members dialog fits, and axe finds nothing in it", async ({ page }) => {
    const server = new FakeProjectServer()
    await sharedProject(server, person.id, "Team notes")
    await fakeSupabase(page, { server })
    await signedIn(page)
    const dialog = await openMembers(page, "Team notes")
    await expect(dialog.getByLabel("Role for invited@example.com")).toBeVisible()
    await expectNoAxeViolations(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    const box = await dialog.boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true)
  })
})
