import { expect, test } from "@playwright/test"
import { address, Device, history, refused, say, Typist, wrong } from "./app.ts"
import { file, logged, person, project, room, sharedText, sleep, switchLive } from "./stack.ts"

// Point 10: the switch for live editing, off and on again, and off from the start.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"

test.afterEach(() => switchLive("on"))

test("live editing is switched off while two people type, and on again", async ({ browser }) => {
  test.setTimeout(400_000)
  await switchLive("on")
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
    note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
    a = await Device.open(browser, ann, note, "Source"),
    b = await Device.open(browser, ben, note, "Rendered"),
    anns = new Typist(a, "a"),
    bens = new Typist(b, "b"),
    until = Date.now() + 25_000
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  const typing = Promise.all([anns.on(until, 600), bens.on(until, 600)])
  await sleep(6_000)
  await switchLive("off")
  const off = Date.now()
  const told = await Promise.all(
    [a, b].map((device) => device.page.getByText(/Live editing was turned off/).first().waitFor({ timeout: 40_000 }).then(() => `${Date.now() - off} ms after the switch`, () => "never")),
  )
  say("10. Ann and Ben are told that it is off", told)
  await typing
  await sleep(3_000)
  const before = (typist: Typist) => [...typist.typed].filter(([, at]) => at < off - 1_000).map(([word]) => word)
  const stored = (await file(note))!.content
  say("The words from before the switch that the file has not", wrong(stored, [...before(anns), ...before(bens)]))
  for (const typist of [anns, bens]) {
    const screen = await typist.device.text()
    say(`${typist.device.person.name}'s own words that are not once on the own screen`, typist.words().filter((word) => screen.split(word).length !== 2))
    say(`${typist.device.person.name}'s page says`, await typist.device.says())
    expect(typist.words().filter((word) => screen.split(word).length !== 2)).toEqual([])
  }
  // Ordinary saving, one after the other.
  for (const typist of [anns, bens]) {
    const { device } = typist
    await device.page.keyboard.press("ControlOrMeta+s")
    await sleep(5_000)
    say(`${device.person.name} saved. Own words that the file has not`, wrong((await file(note))!.content, typist.words()))
    say(`Then ${device.person.name}'s page says`, await device.says())
  }
  expect(wrong((await file(note))!.content, anns.words())).toEqual([])
  const versionsOff = await history(note, [ann, ben])
  say("Versions while it is off", versionsOff)

  await switchLive("on")
  const on = Date.now()
  for (const device of [a, b]) await device.page.reload()
  await a.show("Source")
  await b.show("Rendered")
  await a.live(note)
  say("10. Live again after a reload", `${Date.now() - on} ms after it was switched on`)
  await sleep(5_000)
  for (const device of [a, b]) {
    say(`After the reload ${device.person.name}'s page says`, await device.says())
    say(`After the reload ${device.person.name}'s screen`, (await device.text()).slice(0, 700))
    await device.page.screenshot({ path: test.info().outputPath(`on-again-${device.person.name}.png`) })
  }
  const text = (await sharedText(note)) ?? (await file(note))!.content
  say("Words of Ann and Ben that the shared text has not", [wrong(text, anns.words()), wrong(text, bens.words())])
  say("Refused calls", refused([a, b]))
  expect(wrong(text, [...anns.words(), ...before(bens)])).toEqual([])
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})

for (const how of ["clear", "off"] as const) {
  test(`with live editing off from the start (${how === "clear" ? "no row, as on a new server" : "a row that says off"}) the app asks once per project`, async ({ browser }) => {
    test.setTimeout(300_000)
    await switchLive(how)
    const started = Date.now(),
      [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
      files = { "note.md": NOTE, "two.md": "The second note.\n", "three.mdx": "The third note.\n" },
      note = await project(ann, files, [[ben, "editor"]]),
      a = await Device.signIn(browser, ann, address(note)),
      b = await Device.signIn(browser, ben, address(note))
    for (const device of [a, b]) await device.show("Source")
    // Every note of the project, by hand, and back.
    for (const path of ["two.md", "three.mdx", "note.md"]) {
      for (const device of [a, b]) {
        await device.page.getByRole("navigation", { name: "Workspace files" }).getByRole("button", { name: path, exact: true }).click()
        await expect(device.page.getByRole("tab", { name: path })).toBeVisible()
        await device.show("Source")
      }
    }
    await a.caretAfter("First paragraph.")
    await a.type(" a001 a002")
    await sleep(3_000)
    expect((await file(note))!.content).toBe(NOTE)
    await a.page.keyboard.press("ControlOrMeta+s")
    const saved = Date.now()
    await expect.poll(async () => wrong((await file(note))!.content, ["a001", "a002"])).toEqual([])
    say("10. Off: Ann's save is on Ben's screen", `${(await b.sees("a002")) - saved} ms after the save`)
    await sleep(35_000)
    const live = /live/
    for (const device of [a, b]) {
      say(`10. Off: ${device.person.name}'s live calls in ${Math.round((Date.now() - started) / 1000)} s, with three notes opened and one saved`, device.called(live).map(({ name, status }) => `${name} ${status}`))
      say(`${device.person.name}'s channels`, [...new Set(device.frames.filter(({ to, text }) => to === "server" && text.includes("phx_join")).map(({ text }) => text.match(/realtime:[a-z]+/)?.[0]))])
      expect(device.called(live).map(({ name }) => name)).toEqual(["rpc/read_live_note"])
      expect(device.frames.filter(({ text }) => text.includes("realtime:live:"))).toEqual([])
    }
    const served = (await logged("edge_runtime", started)).filter((text) => text.includes("functions/live-notes"))
    say("The function was called", served.length)
    expect(served).toEqual([])
    expect(await room(note)).toBeNull()
    say("Refused calls", refused([a, b]))
    expect([...a.errors, ...b.errors]).toEqual([])
    await Promise.all([a.close(), b.close()])
  })
}
