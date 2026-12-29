import { expect, test } from "@playwright/test"
import { Device, history, line, refused, same, say, spread, Typist, wrong } from "./app.ts"
import { agent, person, project, sharedText, sleep, switchLive, versions, type Answer } from "./stack.ts"

// Point 8: an agent over the real MCP server, in a note that two people type in.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"

test.beforeEach(() => switchLive("on"))

test("an agent reads, edits, adds and replaces while two people type", async ({ browser }) => {
  test.setTimeout(300_000)
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
    note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
    bot = await agent(ann),
    at = { project_id: note.project, path: note.path },
    a = await Device.open(browser, ann, note, "Rendered"),
    b = await Device.open(browser, ben, note, "Source", { height: 1800 }),
    anns = new Typist(a, "a"),
    bens = new Typist(b, "b")
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  const until = Date.now() + 75_000,
    edits: string[] = [],
    shown: Record<string, number[]> = { edit_note: [], append_to_note: [], write_file: [] },
    missed: number[] = []
  /** The agent's word is on both screens by itself. */
  const appears = async (tool: string, word: string, started: number) => {
    edits.push(word)
    for (const device of [a, b]) shown[tool].push((await device.sees(word)) - started)
  }
  const works = async () => {
    for (let round = 1; Date.now() < until - 5_000; round++) {
      const n = String(round).padStart(3, "0"),
        typed = [...anns.typed, ...bens.typed].filter(([, when]) => when < Date.now() - 1_000).map(([word]) => word)
      const read = (await bot.call("read_file", at)).value as { content: string; version: number }
      missed.push(typed.filter((word) => !read.content.includes(word)).length)

      let started = Date.now()
      const edited = await bot.call("edit_note", { ...at, edits: [{ expected: "Third paragraph.", insert: `Third paragraph. e${n}` }], label: "Add a word" })
      expect(edited, "edit_note").toMatchObject({ failed: false })
      await appears("edit_note", `e${n}`, started)

      started = Date.now()
      const added = await bot.call("append_to_note", { ...at, text: `Added by the agent f${n}` })
      expect(added, "append_to_note").toMatchObject({ failed: false })
      await appears("append_to_note", `f${n}`, started)

      // The whole note, as it was two seconds ago, with another heading.
      const old = (await bot.call("read_file", at)).value as { content: string; version: number }
      await sleep(2_000)
      started = Date.now()
      const written = await bot.call("write_file", { ...at, content: old.content.replace(/^# Plan.*/, `# Plan g${n}`), base_version: old.version })
      expect(written, "write_file").toMatchObject({ failed: false })
      expect((written.value as { status?: string }).status, JSON.stringify(written.value).slice(0, 300)).toBe("saved")
      if (round === 1) say("write_file's answer", JSON.stringify(written.value).slice(0, 400))
      if (round > 1) edits.splice(edits.indexOf(`g${String(round - 1).padStart(3, "0")}`), 1)
      await appears("write_file", `g${n}`, started)
      await sleep(500)
    }
  }
  await Promise.all([anns.on(until, 800), bens.on(until, 800), works()])
  const typed = [...anns.words(), ...bens.words()]
  const text = await same(note, [a, b], [...typed, ...edits])
  say("The text", text)
  say("8. Words typed more than a second before that read_file did not have, by round", missed)
  for (const [tool, times] of Object.entries(shown)) say(`8. From the call of ${tool} to each screen`, spread(times))
  say("8. Ann to Ben meanwhile, in seconds", line(await anns.delays(b)))
  say("Versions", (await history(note, [ann, ben])).slice(-12))
  expect((await versions(note)).some(({ agent }) => agent)).toBe(true)
  say("Refused calls", refused([a, b]))
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})

test("an agent replaces the paragraph that someone types in", async ({ browser }) => {
  const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
    note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
    bot = await agent(ann),
    at = { project_id: note.project, path: note.path },
    a = await Device.open(browser, ann, note, "Source"),
    b = await Device.open(browser, ben, note, "Source"),
    anns = new Typist(a, "a"),
    bens = new Typist(b, "b")
  await a.caretAfter("First paragraph.")
  await b.caretAfter("Second paragraph.")
  const answers: Record<string, Answer["value"]> = {}
  const works = async () => {
    const old = (await bot.call("read_file", at)).value as { content: string; version: number }
    await sleep(3_000)
    // Ann has typed in this paragraph since.
    answers["write_file over the paragraph"] = (await bot.call("write_file", { ...at, content: old.content.replace("First paragraph.", "Replaced k001."), base_version: old.version })).value
    await sleep(1_000)
    answers["edit_note of the paragraph with its old end"] = (await bot.call("edit_note", { ...at, edits: [{ expected: "First paragraph.\n", insert: "Replaced k002.\n" }] })).value
    await sleep(1_000)
    answers["edit_note of its first words"] = (await bot.call("edit_note", { ...at, edits: [{ expected: "First paragraph.", insert: "Replaced k003." }] })).value
    await sleep(1_000)
    answers["write_file without base_version"] = (await bot.call("write_file", { ...at, content: "Replaced k004.\n" })).value
  }
  await Promise.all([anns.on(Date.now() + 15_000, 500), bens.on(Date.now() + 15_000, 500), works()])
  for (const [what, answer] of Object.entries(answers)) say(`8. ${what}`, JSON.stringify(answer).slice(0, 500))
  const text = await same(note, [a, b], [...anns.words(), ...bens.words()])
  say("The text", text)
  say("The agent's words in it", ["k001", "k002", "k003", "k004"].filter((word) => text.includes(word)))
  say("Versions", await history(note, [ann, ben]))
  expect(wrong((await sharedText(note))!, [...anns.words(), ...bens.words()])).toEqual([])
  say("Refused calls", refused([a, b]))
  expect([...a.errors, ...b.errors]).toEqual([])
  await Promise.all([a.close(), b.close()])
})
