import { expect, test } from "@playwright/test"
import { address, Device, history, refused, same, say, words, wrong } from "./app.ts"
import { file, person, project, sharedText, sleep, switchLive, type Note } from "./stack.ts"

// Point 3: a page that goes away right after typing, and one person on two devices.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"

test.beforeEach(() => switchLive("on"))

/**
 * Opened after `since`, the note is live soon and shows this word. If not: what
 * the page shows instead, and then the person takes the saved text.
 */
async function opensLive(device: Device, note: Note, word: string, since: number): Promise<string | null> {
  const started = Date.now()
  while (Date.now() - started < 10_000) {
    if (device.called("rpc/touch_live_note_presence", since).length && (await device.text()).includes(word)) return null
    await sleep(100)
  }
  const stuck = JSON.stringify({ says: await device.says(), text: (await device.text()).slice(0, 200), drafts: await device.drafts() })
  const saved = device.page.getByRole("button", { name: "Load the saved version", exact: true })
  if (await saved.isVisible()) await saved.click()
  const discard = device.page.getByRole("button", { name: "Load it", exact: true })
  if (await discard.waitFor({ timeout: 2_000 }).then(() => true, () => false)) await discard.click()
  await device.live(note).catch(() => {})
  return stuck
}

for (const view of ["Source", "Rendered"] as const) {
  test(`a reload right after typing in ${view} keeps every letter once`, async ({ browser }) => {
    test.setTimeout(300_000)
    const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
      note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
      a = await Device.open(browser, ann, note, view),
      b = await Device.open(browser, ben, note, "Source"),
      typed = words("a", 16),
      stuck: string[] = [],
      drafts: string[] = []
    for (const [round, word] of typed.entries()) {
      await a.caretBehind("First paragraph.")
      await a.type(` ${word}`, 40)
      // From at once to after it was sent.
      await sleep(round * 45)
      const since = Date.now()
      await a.page.reload()
      await a.show(view)
      const instead = await opensLive(a, note, word, since)
      if (instead) stuck.push(`reload ${round + 1}: ${instead}`)
      await sleep(300)
      for (const { path, text } of await a.drafts()) drafts.push(`after reload ${round + 1} a draft of ${path} is left: ${text.replace(/\n+/g, " / ")}`)
    }
    say(`3. Reloads in ${view} after which the note did not go live with the last word`, `${stuck.length} of ${typed.length}`)
    for (const one of stuck) say("  ", one)
    for (const one of drafts) say("  ", one)
    say("The text", await same(note, [a, b], typed))
    say("Questions before leaving", a.dialogs)
    say("Versions", await history(note, [ann, ben]))
    say("Refused calls", refused([a, b]))
    expect(stuck).toEqual([])
    expect(drafts).toEqual([])
    expect([...a.errors, ...b.errors]).toEqual([])
    await Promise.all([a.close(), b.close()])
  })
}

test("a note that others changed since the last visit opens live with their words", async ({ browser }) => {
  test.setTimeout(600_000)
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
    note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
    a = await Device.open(browser, ann, note, "Source"),
    b = await Device.open(browser, ben, note, "Source"),
    typed = words("b", 20),
    stuck: string[] = [],
    drafts: string[] = []
  let delay = 0
  // The answer with the newer version comes a little later each time, so that it meets every step of going live.
  await a.context.route(/\/rest\/v1\/project_files\b/, async (route) => {
    if (delay) await sleep(delay)
    await route.continue().catch(() => {})
  })
  for (const [round, word] of typed.entries()) {
    // Ann's tab is closed while Ben types and saves: her device has the older version when she comes back.
    await a.page.close({ runBeforeUnload: true })
    delay = round * 25
    await b.caretBehind("Second paragraph.")
    await b.type(` ${word}`, 40)
    await b.page.keyboard.press("ControlOrMeta+s")
    await expect.poll(async () => (await file(note))!.content.includes(word), { timeout: 20_000 }).toBe(true)
    const since = Date.now()
    await a.newPage()
    await a.goto(note)
    const instead = await opensLive(a, note, word, since)
    if (instead) stuck.push(`visit ${round + 1}: ${instead}`)
    await sleep(300)
    for (const { path, text } of await a.drafts()) drafts.push(`after visit ${round + 1} a draft of ${path} is left: ${text.replace(/\n+/g, " / ")}`)
  }
  say("3. Visits after which the note did not go live with Ben's last word", `${stuck.length} of ${typed.length}`)
  for (const one of stuck) say("  ", one)
  for (const one of drafts) say("  ", one)
  await same(note, [a, b], typed)
  say("Refused calls", refused([a, b]))
  expect(stuck).toEqual([])
  expect(drafts).toEqual([])
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})

test("a tab closed right after typing keeps every letter once", async ({ browser }) => {
  const ann = await person("Ann"),
    note = await project(ann, { "note.md": NOTE, "other.md": "Another note.\n" }),
    a = await Device.open(browser, ann, note, "Source"),
    typed = words("a", 5),
    stayed: string[] = []
  for (const [round, word] of typed.entries()) {
    await a.caretAfter("First paragraph.")
    await a.type(` ${word}`, 40)
    await sleep(round * 100)
    const at = Date.now(),
      closed = a.page.waitForEvent("close")
    await a.page.close({ runBeforeUnload: true })
    await closed
    // Does it arrive although nobody opens the note again?
    let arrived: number | null = null
    while (Date.now() - at < 8_000 && arrived === null) {
      if (!wrong((await sharedText(note)) ?? "", [word]).length) arrived = Date.now() - at
      else await sleep(200)
    }
    say(`3. Tab closed ${round * 100} ms after ${word}: it reached the server`, arrived === null ? "not within 8 s" : `${arrived} ms after the close`)
    // A closing page can only send what is already written down on the device, and that takes a moment after the key.
    if (arrived === null && round > 1) stayed.push(word)
    await a.newPage()
    if (arrived === null) {
      // The app is open again, in another note of the project.
      await a.goto({ ...note, path: "other.md" })
      await sleep(5_000)
      say("With the app open in another note for 5 s", wrong((await sharedText(note)) ?? "", [word]).length ? "still not there" : "it is there")
    }
    await a.goto(note)
    await a.live(note)
    await expect.poll(async () => (await a.text()).includes(word), { timeout: 20_000, message: `${word} is on screen in the new tab` }).toBe(true)
  }
  say("The text", await same(note, [a], typed))
  say("Questions before leaving", a.dialogs)
  say("Refused calls", refused([a]))
  expect(stayed, "words from 200 ms or more before the tab closed that stayed on the device").toEqual([])
  expect(a.errors).toEqual([])
  await a.close()
})

test("one person on two devices", async ({ browser }) => {
  const ann = await person("Ann"),
    note = await project(ann, { "note.md": NOTE }),
    laptop = await Device.open(browser, ann, note, "Source")
  await laptop.caretAfter("First paragraph.")
  await laptop.type(` ${words("a", 10).join(" ")}`)
  const at = await laptop.lastKey()
  // Opened while the last words are still on their way.
  const tablet = await Device.signIn(browser, ann, address(note))
  await tablet.show("Rendered")
  say("3. From the last key to the second device, which had to sign in", `${(await tablet.sees("a010")) - at} ms`)
  await tablet.live(note)
  await tablet.caretAfter("Second paragraph.")
  await Promise.all([laptop.type(` ${words("a", 20, 11).join(" ")}`), tablet.type(` ${words("b", 20).join(" ")}`)])
  say("The text", await same(note, [laptop, tablet], [...words("a", 30), ...words("b", 20)]))
  // Both closed at once, and a third one opened later.
  await laptop.type(" a031", 30)
  await tablet.type(" b021", 30)
  await Promise.all([laptop.page.close({ runBeforeUnload: true }), tablet.page.close({ runBeforeUnload: true })])
  await sleep(3_000)
  const phone = await Device.open(browser, ann, note, "Rendered")
  say("Words that a third device does not see 3 s after both were closed", wrong((await sharedText(note)) ?? "", ["a031", "b021"]))
  for (const device of [laptop, tablet]) {
    await device.newPage()
    await device.goto(note, device === laptop ? "Source" : "Rendered")
    await device.live(note)
  }
  await same(note, [laptop, tablet, phone], [...words("a", 31), ...words("b", 21)])
  say("Versions", await history(note, [ann]))
  say("Refused calls", refused([laptop, tablet, phone]))
  expect([...laptop.errors, ...tablet.errors, ...phone.errors]).toEqual([])
  await Promise.all([laptop.close(), tablet.close(), phone.close()])
})
