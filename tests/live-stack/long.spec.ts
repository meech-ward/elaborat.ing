import { expect, test } from "@playwright/test"
import { Device, history, refused, same, say, spread, Typist, wrong, type View } from "./app.ts"
import { agent, person, project, sharedText, sleep, switchLive } from "./stack.ts"

// Point 11: three people and an agent in one note for five minutes, with a
// reload, a time offline and a socket that drops at random moments.

const MINUTES = 5
const NOTE = "# Plan\n\nAnn:\n\nBen:\n\nCem:\n\nThe agent:\n"

test("three people and an agent write for five minutes while things go wrong", async ({ browser }) => {
  test.setTimeout((MINUTES + 6) * 60_000)
  await switchLive("on")
  const [ann, ben, cem] = await Promise.all([person("Ann"), person("Ben"), person("Cem")]),
    note = await project(ann, { "note.md": NOTE }, [[ben, "editor"], [cem, "editor"]]),
    bot = await agent(ann),
    at = { project_id: note.project, path: note.path },
    started = Date.now(),
    until = started + MINUTES * 60_000,
    log = (what: string) => say(`${Math.round((Date.now() - started) / 1000)} s`, what)
  const people: { device: Device; typist: Typist; view: View; marker: string }[] = []
  for (const [who, letters, view] of [
    [ann, "a", "Source"],
    [ben, "b", "Rendered"],
    [cem, "c", "Source"],
  ] as const) {
    const device = await Device.open(browser, who, note, view, { wired: true, height: 1800 })
    people.push({ device, typist: new Typist(device, letters), view, marker: `${who.name}:` })
  }
  const random = (from: number, to: number) => from + Math.random() * (to - from)
  const back = async ({ device, marker }: (typeof people)[number]) => device.caretBehind(marker)

  /** What goes wrong for one person. Typing goes on, but for the reload. */
  const troubles = {
    reload: async (one: (typeof people)[number]) => {
      log(`${one.marker} reloads`)
      await one.device.remember()
      await one.device.page.reload()
      await one.device.show(one.view)
      await one.device.live(note)
      await back(one)
    },
    offline: async (one: (typeof people)[number]) => {
      const ms = random(4_000, 40_000)
      log(`${one.marker} is offline for ${Math.round(ms / 1000)} s`)
      await one.device.cut("swallow")
      await one.device.context.setOffline(true)
      void sleep(ms).then(async () => {
        await one.device.context.setOffline(false)
        await one.device.cut("open")
        log(`${one.marker} is online again`)
      })
    },
    socket: async (one: (typeof people)[number]) => {
      const ms = random(5_000, 40_000)
      log(`${one.marker} loses the socket for ${Math.round(ms / 1000)} s`)
      await one.device.cut("refuse")
      void sleep(ms).then(async () => {
        await one.device.cut("open")
        log(`${one.marker} can have a socket again`)
      })
    },
  }
  const writes = async (one: (typeof people)[number], turn: number) => {
    await back(one)
    // Each person has every trouble once, each in another order.
    const order = [troubles.reload, troubles.offline, troubles.socket]
    const plan = order.map((_, index) => order[(index + turn) % 3]).map((trouble, index) => ({ trouble, when: started + (0.12 + index * 0.27 + Math.random() * 0.1) * MINUTES * 60_000 }))
    while (Date.now() < until) {
      const due = plan[0]
      if (due && Date.now() > due.when) {
        plan.shift()
        await due.trouble(one)
      }
      await one.typist.word()
      await sleep(Math.random() < 0.1 ? random(3_000, 9_000) : random(100, 1_500))
    }
  }
  const agents: string[] = [],
    failed: string[] = []
  const works = async () => {
    for (let round = 1; Date.now() < until - 5_000; round++) {
      const word = `k${String(round).padStart(3, "0")}`
      let answer
      if (round % 5 === 1) answer = await bot.call("append_to_note", { ...at, text: `Added ${word}` })
      else if (round % 5 === 3) {
        const old = (await bot.call("read_file", at)).value as { content: string; version: number }
        await sleep(random(500, 3_000))
        answer = await bot.call("write_file", { ...at, content: old.content.replace("The agent:", `The agent: ${word}`), base_version: old.version })
      } else answer = await bot.call("edit_note", { ...at, edits: [{ expected: "The agent:", insert: `The agent: ${word}` }] })
      const { status } = answer.value as { status?: string }
      if (answer.failed || (status !== undefined && status !== "saved")) failed.push(`${word}: ${JSON.stringify(answer.value).slice(0, 200)}`)
      else agents.push(word)
      await sleep(random(4_000, 12_000))
    }
  }
  await Promise.all([...people.map(writes), works()])
  log("everybody stops")
  for (const { device } of people) {
    await device.context.setOffline(false)
    await device.cut("open")
  }
  const typed = people.flatMap(({ typist }) => typist.words())
  say("11. Words typed by Ann, Ben and Cem, and written by the agent", [...people.map(({ typist }) => typist.words().length), agents.length])
  say("What the agent was refused", failed)
  await sleep(15_000)
  say("11. Wrong 15 s after everybody stopped", wrong((await sharedText(note))!, [...typed, ...agents]))
  const text = await same(note, people.map(({ device }) => device), [...typed, ...agents], { within: 90_000 })
  say("The length of the text", text.length)
  for (const { typist, device } of people)
    for (const other of people)
      if (other.device !== device) say(`11. ${device.person.name} to ${other.device.person.name}, with everything that went wrong`, spread((await typist.delays(other.device)).filter((time) => time !== null)))
  for (const { device } of people) {
    say(`${device.person.name}'s sockets`, device.sockets.length)
    say(`${device.person.name}'s page says`, await device.says())
    say(`${device.person.name}'s calls`, device.tally(started))
  }
  say("Versions", (await history(note, [ann, ben, cem])).slice(-15))
  say("Refused calls", refused(people.map(({ device }) => device)))
  expect(failed).toEqual([])
  expect(people.flatMap(({ device }) => device.errors)).toEqual([])
  await Promise.all(people.map(({ device }) => device.close()))
})
