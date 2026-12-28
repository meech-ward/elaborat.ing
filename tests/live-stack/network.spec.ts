import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { expect, test } from "@playwright/test"
import { Device, line, median, refused, same, say, spread, Typist, type Line } from "./app.ts"
import { person, project, sharedText, sleep, switchLive, type Note, type Person } from "./stack.ts"

// Points 4 and 5: without the network, and without only the socket.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"
const run = promisify(execFile)

test.beforeEach(() => switchLive("on"))

async function twoPeople(): Promise<{ ann: Person; ben: Person; note: Note }> {
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")])
  return { ann, ben, note: await project(ann, { "note.md": NOTE }, [[ben, "editor"]]) }
}

for (const [name, seconds, cut] of [
  ["10 seconds", 10, null],
  ["10 seconds, and what the socket carried arrives late", 10, "hold"],
  ["75 seconds, longer than the socket lives", 75, "swallow"],
] as const) {
  test(`offline for ${name}, while the other types on`, async ({ browser }) => {
    test.setTimeout(300_000)
    const { ann, ben, note } = await twoPeople(),
      a = await Device.open(browser, ann, note, "Source"),
      b = await Device.open(browser, ben, note, "Rendered", { wired: cut !== null }),
      anns = new Typist(a, "a"),
      bens = new Typist(b, "b")
    await a.caretAfter("First paragraph.")
    await b.caretAfter("Second paragraph.")
    await Promise.all([anns.on(Date.now() + 3_000, 1_000), bens.on(Date.now() + 3_000, 1_000)])
    await same(note, [a, b], [...anns.words(), ...bens.words()], { saved: 0 })
    say("4. Before, Ann to Ben", line(await anns.delays(b)))

    const left = Date.now()
    if (cut) await b.cut(cut)
    await b.context.setOffline(true)
    const notice = b.page.getByText(/You are offline/).first()
    const told = notice.waitFor({ timeout: seconds * 1000 }).then(
      () => `${Date.now() - left} ms after the network went`,
      () => "never",
    )
    const [away, mine] = await Promise.all([anns.on(left + seconds * 1000, 1_000), bens.on(left + seconds * 1000, 2_000)])
    say("4. Ben is told that he is offline", await told)
    say("While offline, Ann's words on Ben's screen", (await anns.delays(b, away)).filter((time) => time !== null).length)
    say("While offline, Realtime's messages to Ben", b.frames.filter(({ at, to }) => to === "page" && at > left + 500).length)
    expect((await sharedText(note))!.match(/b\d{3}/g)?.filter((word) => mine.includes(word)) ?? []).toEqual([])

    await b.context.setOffline(false)
    if (cut) await b.cut("open")
    const back = Date.now()
    const after = await anns.on(back + 40_000, 1_000)
    // Without the last word: it may not have been sent when the network came back.
    const [toBen, toAnn] = await Promise.all([b.seen(), a.seen()])
    say("4. What Ann typed meanwhile is on Ben's screen", `${Math.max(...away.slice(0, -1).map((word) => toBen[word] ?? Infinity)) - back} ms after the network is back`)
    say("4. What Ben typed meanwhile is on Ann's screen", `${Math.max(...mine.slice(0, -1).map((word) => toAnn[word] ?? Infinity)) - back} ms after the network is back`)
    say("4. Ann to Ben, a word a second after that, in seconds", line(await anns.delays(b, after)))
    say("Ben's sockets", b.sockets.map(({ at, closed }) => `opened ${at - left} ms, ${closed ? `closed ${closed - left} ms` : "open"}`))
    await same(note, [a, b], [...anns.words(), ...bens.words()])
    await expect(notice).toBeHidden()
    say("Refused calls", refused([a, b]))
    expect([...a.errors, ...b.errors]).toEqual([])
    await Promise.all([a.close(), b.close()])
  })
}

for (const [name, cut] of [
  ["closed, and every new one too", "refuse"],
  ["dead although it looks open", "swallow"],
] as const satisfies readonly (readonly [string, Line])[]) {
  test(`the socket is ${name}, the network is fine`, async ({ browser }) => {
    test.setTimeout(300_000)
    const { ann, ben, note } = await twoPeople(),
      a = await Device.open(browser, ann, note, "Source"),
      b = await Device.open(browser, ben, note, "Source", { wired: true }),
      anns = new Typist(a, "a"),
      bens = new Typist(b, "b")
    await a.caretAfter("First paragraph.")
    await b.caretAfter("Second paragraph.")
    await anns.on(Date.now() + 5_000, 1_000)
    await same(note, [a, b], anns.words(), { saved: 0 })
    say("5. Before", line(await anns.delays(b)))

    const cutAt = Date.now()
    await b.cut(cut)
    const reading = await anns.on(cutAt + 60_000, 2_000)
    await sleep(3_000)
    const whileReading = await anns.delays(b, reading)
    say(`5. Socket ${cut}, Ben only reads: Ann's words every 2 s for 60 s, in seconds`, line(whileReading))
    say("Ben's calls in that time", b.tally(cutAt))
    const [writing] = await Promise.all([anns.on(Date.now() + 20_000, 2_000), bens.on(Date.now() + 20_000, 4_000)])
    await sleep(3_000)
    say(`5. Socket ${cut}, Ben types every 4 s: Ann's words, in seconds`, line(await anns.delays(b, writing)))
    say("Ben's words on Ann's screen, in seconds", line(await bens.delays(a)))
    const alone = await anns.on(Date.now() + 5_000, 1_000)

    const back = Date.now()
    await b.cut("open")
    const after = await anns.on(back + 30_000, 1_000)
    const seen = await b.seen()
    say("5. With the socket back, what was missing is there", `${Math.max(...alone.map((word) => seen[word] ?? Infinity)) - back} ms later`)
    say("5. Ann's words every second after that, in seconds", line(await anns.delays(b, after)))
    say("Ben's sockets", b.sockets.map(({ at, closed }) => `opened ${at - cutAt} ms, ${closed ? `closed ${closed - cutAt} ms` : "open"}`))
    await same(note, [a, b], [...anns.words(), ...bens.words()])
    say("Refused calls", refused([a, b]))
    expect([...a.errors, ...b.errors]).toEqual([])
    // Last, so that everything above is printed: others' typing arrives without the socket too, more slowly.
    expect(whileReading.filter((time) => time === null).length, "Ann's words that Ben, who only reads, never got without the socket").toBeLessThan(reading.length / 2)
    await Promise.all([a.close(), b.close()])
  })
}

test("Realtime restarts while one types and the other reads", async ({ browser }) => {
  test.setTimeout(300_000)
  const { ann, ben, note } = await twoPeople(),
    a = await Device.open(browser, ann, note, "Source"),
    b = await Device.open(browser, ben, note, "Rendered"),
    anns = new Typist(a, "a"),
    bens = new Typist(b, "b")
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  await anns.on(Date.now() + 5_000, 1_000)
  await same(note, [a, b], anns.words(), { saved: 0 })
  const started = Date.now()
  const restart = run("docker", ["restart", "supabase_realtime_elaborating"]).then(() => say("The container was back", `${Date.now() - started} ms after the restart began`))
  const during = await anns.on(started + 90_000, 1_000)
  await restart
  const delays = await anns.delays(b, during)
  say("5. Realtime restarted: Ann's words every second for 90 s, in seconds", line(delays))
  say("5. The longest", spread(delays.filter((time) => time !== null)))
  const quick = median((await anns.delays(b, during.slice(-20))).filter((time) => time !== null))
  say("5. The last 20 seconds", `median ${quick} ms`)
  for (const device of [a, b]) say(`${device.person.name}'s sockets`, device.sockets.map(({ at, closed }) => `opened ${at - started} ms, ${closed ? `closed ${closed - started} ms` : "open"}`))
  // The other way once more, now that both have joined again.
  const answers = await bens.on(Date.now() + 5_000, 1_000)
  await sleep(2_000)
  say("Ben to Ann after it, in seconds", line(await bens.delays(a, answers)))
  await same(note, [a, b], [...anns.words(), ...bens.words()])
  say("Refused calls", refused([a, b]))
  expect(delays).not.toContain(null)
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})
