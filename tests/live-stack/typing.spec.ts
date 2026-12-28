import { expect, test } from "@playwright/test"
import { Device, history, line, median, refused, same, say, spread, Typist, words, wrong } from "./app.ts"
import { file, jobRuns, person, project, room, sharedText, sleep, switchLive, versions, type Note, type Person } from "./stack.ts"

// Points 1 and 2: people who type in one note, and how it is saved.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"

test.beforeEach(() => switchLive("on"))

/** One person types words with pauses in between. How long each takes from its last key to the other screen. */
async function delays(from: Device, to: Device, letters: string, count = 30) {
  const times: number[] = []
  for (const word of words(letters, count)) {
    await from.type(` ${word}`)
    const key = await from.lastKey()
    times.push((await to.sees(word)) - key)
    await sleep(Math.random() * 500)
  }
  return times
}
/** The same for words that were typed without a pause, from one screen to the other. */
async function between(from: Device, to: Device, typed: string[]) {
  const [here, there] = await Promise.all([from.seen(), to.seen()])
  return typed.map((word) => there[word] - here[word])
}
async function twoPeople(): Promise<{ ann: Person; ben: Person; note: Note }> {
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")])
  return { ann, ben, note: await project(ann, { "note.md": NOTE }, [[ben, "editor"]]) }
}

for (const view of ["Source", "Rendered"] as const) {
  test(`two people see what the other types: Rendered and ${view}`, async ({ browser }) => {
    const { ann, ben, note } = await twoPeople(),
      a = await Device.open(browser, ann, note, "Rendered"),
      b = await Device.open(browser, ben, note, view)
    await a.caretAfter("First paragraph.")
    await b.caretAfter("Second paragraph.")
    await sleep(1_000)
    const there = await delays(a, b, "a")
    say(`1. From the last key in Rendered to ${view}`, spread(there))
    const back = await delays(b, a, "b")
    say(`1. From the last key in ${view} to Rendered`, spread(back))
    await same(note, [a, b], [...words("a", 30), ...words("b", 30)])
    say("Versions", await history(note, [ann, ben]))
    say("Refused calls", refused([a, b]))
    for (const times of [there, back]) expect(median(times), "milliseconds from the last key to the other screen, the median").toBeLessThan(1_000)
    expect([...a.errors, ...b.errors]).toEqual([])
    await Promise.all([a.close(), b.close()])
  })
}

for (const [where, first, second] of [
  ["in two paragraphs", "First paragraph.", "Second paragraph."],
  ["in one paragraph, at the same place", "First paragraph.", "First paragraph."],
] as const) {
  test(`two people type at once ${where}`, async ({ browser }) => {
    const { ann, ben, note } = await twoPeople(),
      a = await Device.open(browser, ann, note, "Rendered"),
      b = await Device.open(browser, ben, note, "Source"),
      typed = [words("a", 40), words("b", 40)]
    await a.caretAfter(first)
    await b.caretAfter(second)
    await sleep(1_000)
    await Promise.all([a.type(` ${typed[0].join(" ")}`), b.type(` ${typed[1].join(" ")}`)])
    const text = await same(note, [a, b], typed.flat())
    say("The text", text)
    const [toSource, toRendered] = [await between(a, b, typed[0]), await between(b, a, typed[1])]
    say("2. Between the screens while both type, Rendered to Source", spread(toSource))
    say("Word by word, in seconds", line(toSource))
    say("2. Between the screens while both type, Source to Rendered", spread(toRendered))
    say("Word by word, in seconds", line(toRendered))
    say("Versions", await history(note, [ann, ben]))
    say("Refused calls", refused([a, b]))
    const newest = (await versions(note)).at(-1)!
    expect([newest.author, ...newest.coauthors].sort()).toEqual([ann.id, ben.id].sort())
    // The history in the app names both.
    await a.page.getByRole("button", { name: "File actions", exact: true }).click()
    await a.page.getByRole("menuitem", { name: "Version history", exact: true }).click()
    const row = a.page.getByRole("dialog", { name: "Version history" }).locator("summary").filter({ hasText: new RegExp(`^Version ${newest.version}\\b`) })
    await expect(row).toContainText("Ann")
    await expect(row).toContainText("Ben")
    say("The history's line", await row.innerText())
    expect([...a.errors, ...b.errors]).toEqual([])
    await Promise.all([a.close(), b.close()])
  })
}

test("someone who stops at a word that Source offers to finish still sees what others type", async ({ browser }) => {
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
    note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
    a = await Device.open(browser, ann, note, "Rendered"),
    b = await Device.open(browser, ben, note, "Source"),
    anns = new Typist(a, "a")
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Third paragraph.")
  // The list of the note's own words opens by itself.
  await b.type(" Para")
  await expect(b.page.locator(".suggest-widget.visible")).toBeVisible()
  await anns.on(Date.now() + 20_000, 1_000)
  await sleep(6_000)
  const times = await anns.delays(b)
  say("1. With Source's list of words open, Rendered to Source, in seconds", line(times))
  say("The list is still open", await b.page.locator(".suggest-widget.visible").isVisible())
  await same(note, [a, b], [...anns.words(), "Para"])
  expect([...a.errors, ...b.errors]).toEqual([])
  expect(Math.max(...times.map(Number)), "the slowest word, in milliseconds").toBeLessThan(2_000)
  await Promise.all([a.close(), b.close()])
})

test("a third person deletes and pastes while two type", async ({ browser }) => {
  const [ann, ben, cem] = await Promise.all([person("Ann"), person("Ben"), person("Cem")]),
    note = await project(ann, { "note.md": `${NOTE}\nMoved about c001 c002 c003 c004 c005.\n\nDeleted by Cem.\n` }, [[ben, "editor"], [cem, "editor"]]),
    a = await Device.open(browser, ann, note, "Rendered"),
    b = await Device.open(browser, ben, note, "Source"),
    c = await Device.open(browser, cem, note, "Source"),
    typed = [words("a", 40), words("b", 40)]
  await a.caretAfter("First paragraph.")
  await b.caretAfter("First paragraph.")
  await b.page.keyboard.press("Home")
  await sleep(1_000)
  const cutsAndPastes = async () => {
    for (let round = 0; round < 6; round++) {
      await c.caretAfter("Moved about")
      await c.page.keyboard.press("Home")
      await c.page.keyboard.press("Shift+End")
      await c.page.keyboard.press("ControlOrMeta+x")
      await sleep(700)
      // To another paragraph's place, and back in the next round.
      await c.caretAfter(round % 2 ? "Deleted by Cem" : "Third paragraph.")
      await c.page.keyboard.press("Enter")
      await c.page.keyboard.press("Enter")
      await c.page.keyboard.press("ControlOrMeta+v")
      await sleep(700)
    }
    await c.caretAfter("Deleted by Cem")
    await c.page.keyboard.press("Home")
    await c.page.keyboard.press("Shift+End")
    await c.page.keyboard.press("Delete")
  }
  await Promise.all([a.type(` ${typed[0].join(" ")}`), b.type(`${typed[1].join(" ")} `), cutsAndPastes()])
  const text = await same(note, [a, b, c], [...typed.flat(), "c001", "c002", "c003", "c004"])
  say("The text", text)
  expect(text).not.toContain("Deleted by Cem")
  expect(text.split("Moved about")).toHaveLength(2)
  say("Versions", await history(note, [ann, ben, cem]))
  say("Refused calls", refused([a, b, c]))
  const newest = (await versions(note)).at(-1)!
  expect([newest.author, ...newest.coauthors].sort()).toEqual([ann.id, ben.id, cem.id].sort())
  expect([...a.errors, ...b.errors, ...c.errors]).toEqual([])
  await Promise.all([a.close(), b.close(), c.close()])
})

test("the job saves what no page saved", async ({ browser }) => {
  const { ann, ben, note } = await twoPeople(),
    a = await Device.open(browser, ann, note, "Source"),
    b = await Device.open(browser, ben, note, "Rendered"),
    started = new Date()
  // As if both pages went away before they could ask for a version.
  for (const device of [a, b]) await device.context.route("**/rpc/save_live_note", (route) => route.abort())
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  await Promise.all([a.type(" a001 a002"), b.type(" b001 b002")])
  const typed = Date.now(),
    all = ["a001", "a002", "b001", "b002"]
  await expect.poll(async () => wrong((await sharedText(note)) ?? "", all)).toEqual([])
  await Promise.all([a.close(), b.close()])
  expect(wrong((await file(note))!.content, all)).toHaveLength(4)
  await expect.poll(async () => wrong((await file(note))!.content, all), { timeout: 160_000, intervals: [500] }).toEqual([])
  say("2. From the last key to a version by the job, with every page gone", `${Date.now() - typed} ms`)
  say("The job's runs", await jobRuns(started))
  say("Versions", await history(note, [ann, ben]))
  expect((await room(note))!.unsaved_since).toBeNull()
  const newest = (await versions(note)).at(-1)!
  expect([newest.author, ...newest.coauthors].sort()).toEqual([ann.id, ben.id].sort())
})
