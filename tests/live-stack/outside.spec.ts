import { randomUUID } from "node:crypto"
import { expect, test, type Browser } from "@playwright/test"
import type { SaveChange } from "../../src/features/project-storage/model.ts"
import { Device, history, refused, same, say, Typist, wrong } from "./app.ts"
import { file, fileAt, here, person, project, room, sharedText, sleep, switchLive, versions, type Note } from "./stack.ts"

// Point 9: what happens to an open note from outside, while two people type in it.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"

test.beforeEach(() => switchLive("on"))

async function twoTyping(browser: Browser) {
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
    note = await project(ann, { "note.md": NOTE, "other.md": "Another note.\n" }, [[ben, "editor"]]),
    a = await Device.open(browser, ann, note, "Source"),
    b = await Device.open(browser, ben, note, "Rendered")
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  return { ann, ben, note, a, b, anns: new Typist(a, "a"), bens: new Typist(b, "b") }
}
/** A change by the owner's other device: the app's own call, again when a version was made in between. */
async function outside(note: Note, change: (path: string, version: number) => SaveChange) {
  for (let tries = 1; ; tries++) {
    const { path, version } = (await file(note))!,
      saved = await note.owner.remote.saveFiles(note.project, randomUUID(), [change(path, version)])
    if (saved.status === "saved") return tries
    if (tries === 10) throw new Error(`Ten conflicts: ${JSON.stringify(saved).slice(0, 300)}`)
  }
}
/** When each page shows these words, in milliseconds after `at`. */
const told = (devices: Device[], words: RegExp, at: number) =>
  Promise.all(devices.map((device) => device.page.getByText(words).first().waitFor({ timeout: 25_000 }).then(() => `${Date.now() - at} ms`, () => "never")))
/** Words that are not in the text, with when they were typed after `at`. */
const missing = (typist: Typist, text: string, at: number) =>
  wrong(text, typist.words()).map((word) => `${word} (${Math.round((typist.typed.get(word.split(":")[0])! - at) / 100) / 10} s)`)

test("the note is renamed and moved to a folder while two people type", async ({ browser }) => {
  test.setTimeout(240_000)
  const { ann, ben, note, a, b, anns, bens } = await twoTyping(browser),
    both = (ms: number) => Promise.all([anns, bens].map((typist) => typist.on(Date.now() + ms, 600)))
  await both(4_000)
  for (const to of ["renamed.md", "folder/moved.md"]) {
    const at = Date.now()
    say(`Moved to ${to}, tries`, await outside(note, (path, base_version) => ({ op: "move", path, to, base_version })))
    // They go on for a while. The tab takes the new name in a pause, and nobody clicks into the note after that.
    await both(6_000)
    const paused = Date.now()
    for (const device of [a, b]) {
      await expect(device.page.getByRole("tab", { name: new RegExp(to.split("/").at(-1)!.replace(".", "\\.")) }), device.person.name).toBeVisible({ timeout: 90_000 })
      say(`9. ${device.person.name}'s tab has the new name`, `${Date.now() - paused} ms after the last key, ${Date.now() - at} ms after the move`)
    }
    await sleep(1_000)
    for (const device of [a, b]) say(`${device.person.name}'s keyboard is in`, await device.focused())
    await both(5_000)
    const text = (await sharedText(note))!
    for (const typist of [anns, bens]) say(`${typist.device.person.name}'s words that are missing, by seconds after the move`, missing(typist, text, at))
  }
  for (const device of [a, b]) {
    say(`${device.person.name}'s address and tabs`, [new URL(device.page.url()).pathname.split("/").slice(3).join("/"), ...(await device.tabs())])
    say(`${device.person.name}'s page says`, await device.says())
  }
  await same(note, [a, b], [...anns.words(), ...bens.words()])
  expect((await file(note))!.path).toBe("folder/moved.md")
  expect(await fileAt(note.project, "note.md")).toBeNull()
  say("Versions", await history(note, [ann, ben]))
  say("Refused calls", refused([a, b]))
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})

test("the note is deleted while two people type, and recovered", async ({ browser }) => {
  test.setTimeout(300_000)
  const { ann, note, a, b, anns, bens } = await twoTyping(browser),
    c = await Device.signIn(browser, ann, `projects/${note.project}/other.md`)
  await c.show("Source")
  await Promise.all([anns.on(Date.now() + 5_000, 600), bens.on(Date.now() + 5_000, 600)])
  await same(note, [a, b], [...anns.words(), ...bens.words()])
  const typing = Promise.all([anns, bens].map((typist) => typist.on(Date.now() + 12_000, 600).catch((error: unknown) => say(`${typist.device.person.name} could not type on`, String(error).slice(0, 200)))))
  await sleep(3_000)
  const at = Date.now()
  say("Deleted, tries", await outside(note, (path, base_version) => ({ op: "delete", path, base_version })))
  const deleted = await told([a, b], /This note was deleted, or you no longer have access to it/, at)
  say("9. Ann and Ben are told, after it was deleted", deleted)
  await typing
  await sleep(2_000)
  const newest = (await versions(note)).filter(({ deleted }) => !deleted).at(-1)!
  say("The newest version before the deletion has all but", { ann: missing(anns, newest.content!, at), ben: missing(bens, newest.content!, at) })
  for (const device of [a, b]) {
    say(`${device.person.name}'s page says`, await device.says())
    say(`${device.person.name}'s tabs`, await device.tabs())
    say(`On ${device.person.name}'s screen`, (await device.text().catch(() => "no note")).slice(0, 400))
    await device.page.screenshot({ path: test.info().outputPath(`deleted-${device.person.name}.png`) })
  }
  // Ann's other device gets it back.
  await c.page.getByRole("button", { name: /, project menu$/ }).click()
  await c.page.getByRole("menuitem", { name: "Deleted files", exact: true }).click()
  await c.page.getByRole("dialog", { name: "Deleted files", exact: true }).getByRole("button", { name: /note\.md/ }).click()
  const dialog = c.page.getByRole("dialog", { name: "Version history" }),
    row = dialog.locator("summary").filter({ hasText: new RegExp(`^Version ${newest.version}\\b`) })
  await row.click()
  await dialog.getByRole("button", { name: `Recover version ${newest.version}`, exact: true }).click()
  const back = Date.now()
  await expect.poll(async () => (await fileAt(note.project, "note.md"))?.content, { timeout: 30_000 }).toBe(newest.content)
  const again = (await fileAt(note.project, "note.md"))!
  say("Recovered with", again.id === note.id ? "the same id" : "a new id")
  // Do they get it back by themselves, by a click on the file, or only by a reload?
  const recovered: Note = { ...note, id: again.id },
    said = await Promise.all([a, b].map((device) => device.saying(back + 70_000, back)))
  for (const [index, device] of [a, b].entries()) {
    const isLive = async (within: number) => {
      for (const until = Date.now() + within; ; await sleep(250)) {
        if ((await here(recovered)).includes(device.person.id)) return true
        if (Date.now() > until) return false
      }
    }
    for (const one of said[index]) say(`  ${device.person.name}'s page says after the recovery`, one)
    say(`${device.person.name}'s tabs and files`, [await device.tabs(), await device.page.getByRole("navigation", { name: "Workspace files" }).getByRole("button").allInnerTexts()])
    const view = device === a ? "Source" : "Rendered",
      click = () => device.page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: "note.md", exact: true }).click(),
      ways: [string, () => Promise<unknown>][] = [
        ["by itself", async () => {}],
        ["after a click on the file", click],
        [
          "after the tab was closed and the file opened",
          async () => {
            await device.page.getByRole("tab", { name: "note.md" }).press("Delete")
            await expect(device.page.getByRole("tab", { name: "note.md" })).toBeHidden()
            await click()
            await device.show(view)
          },
        ],
        ["after a reload", async () => (await device.page.reload(), await device.show(view))],
      ]
    for (const [how, way] of ways) {
      await way().catch((error: unknown) => say(`${device.person.name}, ${how}`, String(error).slice(0, 300)))
      if (!(await isLive(10_000))) continue
      say(`9. ${device.person.name} has the recovered note live`, how)
      break
    }
    await device.live(recovered)
  }
  // Anything that missed the deletion stays private until its author
  // shares it. Verify that boundary before resuming the live typing check.
  for (const device of [a, b]) {
    const draft = device.page.locator('[data-live-notice="before"]')
    if (!(await draft.isVisible())) continue
    await expect(device.page.locator("[data-live-word]")).toHaveText("Private draft")
    const mine = device === a ? anns : bens
    const visible = await device.text()
    const unsent = mine.words().filter(word => visible.includes(word) && !newest.content!.includes(word))
    // Presence alone doesn't start a room. Until the first shared edit
    // the recovered file is what everyone reads. Check both copies after
    // a room starts, since either can be ahead of the other.
    const saved = await file(recovered)
    expect(saved).not.toBeNull()
    const live = await room(recovered)
    if (!live) expect(saved!.content).toBe(newest.content)
    const shared = live ? live.source : saved!.content
    expect(shared).toEqual(expect.any(String))
    for (const word of unsent) {
      expect(saved!.content).not.toContain(word)
      expect(shared).not.toContain(word)
    }
    await draft.getByRole("button", { name: "Save", exact: true }).click()
    await expect(device.page.locator("[data-live-word]")).toHaveText("Live", { timeout: 30_000 })
    await expect.poll(async () => wrong((await sharedText(recovered))!, unsent)).toEqual([])
  }
  await a.caretBehind("First paragraph.")
  await b.caretBehind("Second paragraph.")
  const more = [...(await anns.on(Date.now() + 3_000, 600)), ...(await bens.on(Date.now() + 3_000, 600))]
  await same(recovered, [a, b], more)
  say("The text", await sharedText(recovered))
  say("Refused calls", refused([a, b, c]))
  expect(deleted).not.toContain("never")
  expect([...a.errors, ...b.errors, ...c.errors]).toEqual([])
  await Promise.all([a.close(), b.close(), c.close()])
})

test("an older version is restored on a third device", async ({ browser }) => {
  test.setTimeout(300_000)
  const { ann, ben, note, a, b, anns, bens } = await twoTyping(browser),
    c = await Device.open(browser, ann, note, "Source")
  await Promise.all([anns.on(Date.now() + 5_000, 600), bens.on(Date.now() + 5_000, 600)])
  await same(note, [a, b, c], [...anns.words(), ...bens.words()])
  /** Through the history in the app, opened once. */
  const restore = async (version: number) => {
    await c.page.getByRole("button", { name: "File actions", exact: true }).click()
    await c.page.getByRole("menuitem", { name: "Version history", exact: true }).click()
    const dialog = c.page.getByRole("dialog", { name: "Version history" })
    await dialog.locator("summary").filter({ hasText: new RegExp(`^Version ${version}\\b`) }).click()
    await dialog.getByRole("button", { name: `Restore version ${version}`, exact: true }).click()
    await expect(dialog.getByRole("status").filter({ hasText: `Version ${version} is restored for everyone.` })).toBeVisible({ timeout: 30_000 })
    const at = Date.now()
    await expect(dialog.locator("summary").filter({ hasText: `Restored version ${version}` }).first(), "the list shows it without being opened again").toBeVisible({ timeout: 15_000 })
    await c.page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    return at
  }
  const before = (await file(note))!
  await restore(1)
  await expect.poll(async () => (await file(note))?.content, { timeout: 30_000, message: "version 1 is the file again" }).toBe(NOTE)
  await expect.poll(async () => [await a.showsAll(NOTE), await b.showsAll(NOTE), await c.showsAll(NOTE)], { timeout: 30_000, message: "every screen shows version 1" }).toEqual([true, true, true])
  say("9. Version 1 is restored, and on every screen", await history(note, [ann, ben]))
  // While both type: what they type after it stays.
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  const until = Date.now() + 25_000
  const [first, second, restored] = await Promise.all([anns.on(until, 700), bens.on(until, 700), sleep(4_000).then(() => restore(before.version))])
  await sleep(4_000)
  const text = (await sharedText(note))!
  say("The text after restoring while both typed", text)
  for (const typist of [anns, bens]) say(`${typist.device.person.name}'s words that are missing, by seconds after the restore`, missing(typist, text, restored))
  const later = [...first, ...second].filter((word) => (anns.typed.get(word) ?? bens.typed.get(word)!) > restored)
  await same(note, [a, b, c], later)
  say("Versions", await history(note, [ann, ben]))
  const says = await Promise.all([a, b, c].map((device) => device.says()))
  for (const [index, device] of [a, b, c].entries()) say(`${device === c ? "The third device" : `${device.person.name}'s page`} says`, says[index])
  say("Refused calls", refused([a, b, c]))
  expect([...a.errors, ...b.errors, ...c.errors]).toEqual([])
  expect(says.flat().filter((text) => /conflict/i.test(text)), "nobody has to settle a conflict").toEqual([])
  await Promise.all([a.close(), b.close(), c.close()])
})

test("the project is archived while two people type, and brought back", async ({ browser }) => {
  test.setTimeout(300_000)
  const { ann, ben, note, a, b, anns, bens } = await twoTyping(browser),
    until = Date.now() + 15_000
  const typing = Promise.all([anns.on(until, 600), bens.on(until, 600)])
  await sleep(4_000)
  await ann.remote.archiveProject(note.project)
  const at = Date.now(),
    archived = await told([a, b], /project (was|is) archived/, at)
  say("9. Ann and Ben are told, after it was archived", archived)
  await typing
  await sleep(2_000)
  // Keys pressed since then do nothing. What is on somebody's own screen has to arrive some time.
  const shown: string[] = []
  for (const typist of [anns, bens]) {
    const seen = await typist.device.seen(),
      own = typist.words().filter((word) => word in seen)
    shown.push(...own)
    say(`${typist.device.person.name}'s page says`, await typist.device.says())
    say(`${typist.device.person.name}'s last word on the own screen, and what of it the server does not have`, [own.at(-1), wrong((await sharedText(note))!, own)])
    await typist.device.page.screenshot({ path: test.info().outputPath(`archived-${typist.device.person.name}.png`) })
  }
  await ann.remote.unarchiveProject(note.project)
  const back = Date.now()
  const said = await Promise.all([a, b].map((device) => device.saying(back + 75_000, back)))
  for (const [index, device] of [a, b].entries()) for (const one of said[index]) say(`  9. ${device.person.name}'s page says after it was brought back`, one)
  await a.caretBehind("First paragraph.")
  await b.caretBehind("Second paragraph.")
  const more = (await Promise.all([anns.on(Date.now() + 4_000, 600), bens.on(Date.now() + 4_000, 600)])).flat()
  await same(note, [a, b], [...shown, ...more])
  say("Versions", await history(note, [ann, ben]))
  say("Refused calls", refused([a, b]))
  expect(archived).not.toContain("never")
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})
