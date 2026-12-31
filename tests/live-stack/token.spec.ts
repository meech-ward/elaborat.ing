import { expect, test } from "@playwright/test"
import { Device, line, refused, same, say, spread, Typist, wrong } from "./app.ts"
import { logged, person, project, sharedText, sleep, switchLive } from "./stack.ts"

// Point 6: the token runs out while people type. Only on a stack whose tokens
// live two minutes: the workflow starts one for this file.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"
const lifeOf = (token: string) => {
  const { iat, exp } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()) as { iat: number; exp: number }
  return exp - iat
}

test.beforeEach(() => switchLive("on"))

/** What Realtime said about joins and tokens: in its own log, and to the pages. */
async function realtimeSaid(since: number, devices: Device[]) {
  const lines = (await logged("realtime", since)).filter((text) => /unauthorized|jwt|token|expired|denied|refused|not authorized|\[error\]|\[warning\]/i.test(text))
  say("Realtime's log about tokens, joins and errors", `${lines.length} lines`)
  for (const text of lines.slice(0, 15)) say("  log", text.slice(0, 300))
  for (const device of devices) {
    const { person, frames, sockets } = device,
      here = frames.filter(({ at }) => at >= since)
    say(`${person.name}: new tokens at`, device.called("/auth/v1/token", since).map(({ at, status }) => `${Math.round((at - since) / 1000)} s (${status})`))
    say(`${person.name}: tokens sent to Realtime`, here.filter(({ to, text }) => to === "server" && text.includes('"access_token"') && !text.includes("phx_join")).length)
    say(`${person.name}: joins`, here.filter(({ to, text }) => to === "server" && text.includes("phx_join")).length)
    const bad = here.filter(({ to, text }) => to === "page" && /"status":"error"|phx_error|phx_close|expired|Unauthorized/i.test(text))
    say(`${person.name}: refusals and closed channels`, bad.map(({ at, text }) => `${Math.round((at - since) / 1000)} s ${text.replace(/eyJ[\w.-]+/g, "***").slice(0, 200)}`))
    say(`${person.name}: sockets`, sockets.length)
  }
}

test("two people type now and then for six minutes, three times as long as a token lives", async ({ browser }) => {
  test.setTimeout(600_000)
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
    life = lifeOf(await ann.token())
  test.skip(life > 300, `Tokens of this stack live ${life} s`)
  const note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
    a = await Device.open(browser, ann, note, "Source"),
    b = await Device.open(browser, ben, note, "Rendered"),
    started = Date.now(),
    anns = new Typist(a, "a"),
    bens = new Typist(b, "b")
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  await sleep(1_000)
  // Ben is quiet for the first three minutes: then only the channel tells him of Ann's words.
  await Promise.all([anns.on(started + 360_000, 7_000), sleep(180_000).then(() => bens.on(started + 360_000, 11_000))])
  await sleep(3_000)
  const [toBen, toAnn] = await Promise.all([anns.delays(b), bens.delays(a)])
  say(`6. Tokens live ${life} s. Ann to Ben, every 7 s for 6 min, in seconds`, line(toBen))
  say("6. Ben to Ann, every 11 s from minute 3, in seconds", line(toAnn))
  say("6. All", spread([...toBen, ...toAnn].filter((time) => time !== null)))
  await realtimeSaid(started, [a, b])
  say("Refused calls", refused([a, b]))
  await same(note, [a, b], [...anns.words(), ...bens.words()])
  expect([...toBen, ...toAnn]).not.toContain(null)
  expect(Math.max(...[...toBen, ...toAnn].map(Number))).toBeLessThan(5_000)
  expect(a.called("/auth/v1/token", started).length).toBeGreaterThan(1)
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})

test("people who are offline for longer than a token lives go on by themselves", async ({ browser }) => {
  test.setTimeout(900_000)
  const [ann, ...others] = await Promise.all(["Ann", "Ben", "Cem", "Dan"].map(person)),
    life = lifeOf(await ann.token())
  test.skip(life > 300, `Tokens of this stack live ${life} s`)
  const note = await project(ann, { "note.md": NOTE }, others.map((one) => [one, "editor"])),
    a = await Device.open(browser, ann, note, "Source"),
    anns = new Typist(a, "a"),
    all: { device: Device; typist: Typist }[] = []
  for (const [index, other] of others.entries()) {
    const device = await Device.open(browser, other, note, "Source", { wired: true })
    await device.caretAfter(["Second", "Third", "Plan"][index])
    all.push({ device, typist: new Typist(device, "bcd"[index]) })
  }
  await a.caretAfter("First paragraph.")
  await Promise.all([anns, ...all.map(({ typist }) => typist)].map((typist) => typist.word()))
  await same(note, [a, ...all.map(({ device }) => device)], [...anns.words(), ...all.flatMap(({ typist }) => typist.words())], { saved: 0 })

  const left = Date.now()
  let over = false
  const typing = (async () => {
    while (!over) {
      await anns.word()
      await sleep(5_000)
    }
  })()
  const after = await Promise.all(
    all.map(async ({ device, typist }, index) => {
      await device.cut("swallow")
      await device.context.setOffline(true)
      const typed = await typist.on(left + 5_000, 1_000)
      // The auth library tries every 90 seconds while it is offline: each of the three comes back at another moment of that.
      await sleep(left + (life + 20 + index * 30) * 1_000 - Date.now())
      await device.context.setOffline(false)
      await device.cut("open")
      const back = Date.now()
      return { device, typed, back, said: await device.saying(back + 110_000, back) }
    }),
  )
  over = true
  await typing
  const alone: string[] = []
  const missing = async (device: Device, typed: string[]) => {
    const [text, seen] = [(await sharedText(note))!, await device.seen()]
    return { sent: wrong(text, typed), seen: anns.words().slice(0, -1).filter((word) => !(word in seen)).length }
  }
  for (const { device, typed, back, said } of after) {
    const { name } = device.person,
      token = device.called("/auth/v1/token", back).find(({ status }) => status === 200),
      { sent, seen } = await missing(device, typed)
    say(`6. ${name} is back after ${Math.round((back - left) / 1000)} s. A new token`, token ? `${Math.round((token.at - back) / 1000)} s later` : "not within 110 s")
    for (const one of said) say(`  ${name}'s page says after`, one)
    say(`${name}'s refused calls`, refused([device]))
    say(`110 s later ${name}'s words from the time offline that nobody else has`, sent)
    say(`110 s later the words of Ann that ${name} has not`, `${seen} of ${anns.words().length}`)
    if (sent.length || seen) alone.push(name)
  }
  await realtimeSaid(left, all.map(({ device }) => device))
  // As when the person clicks into the window.
  for (const { device } of after) await device.page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await sleep(10_000)
  for (const { device, typed } of after) {
    say(`After a click into the window ${device.person.name}'s page says`, await device.says())
    say(`After a click into the window ${device.person.name} misses`, await missing(device, typed))
  }
  await same(note, [a, ...all.map(({ device }) => device)], [...anns.words(), ...all.flatMap(({ typist }) => typist.words())])
  expect([a, ...all.map(({ device }) => device)].flatMap(({ errors }) => errors)).toEqual([])
  expect(alone, "the people whose note did not go on by itself").toEqual([])
  await Promise.all([a, ...all.map(({ device }) => device)].map((device) => device.close()))
})
