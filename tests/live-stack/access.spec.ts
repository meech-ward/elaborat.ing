import { randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { expect, test } from "@playwright/test"
import { address, Device, history, line, refused, same, say, Typist, wrong } from "./app.ts"
import { API_URL, newClient, person, project, PUBLISHABLE_KEY, room, sharedText, sleep, switchLive, versions, type Person } from "./stack.ts"

// Point 7: who may do what in a live note.

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"

test.beforeEach(() => switchLive("on"))

for (const view of ["Source", "Rendered"] as const) {
  test(`a viewer sees the typing and can type nothing, in ${view}`, async ({ browser }) => {
    const [ann, vic] = await Promise.all([person("Ann"), person("Vic")]),
      note = await project(ann, { "note.md": NOTE }, [[vic, "viewer"]])
    // Vic is there first: nobody has typed, so there is no live text to follow yet.
    const v = await Device.signIn(browser, vic, address(note))
    await v.show(view)
    await sleep(3_000)
    const a = await Device.open(browser, ann, note, "Source"),
      anns = new Typist(a, "a")
    await a.caretAfter("First paragraph.")
    const first = await anns.on(Date.now() + 40_000, 2_000)
    const early = await anns.delays(v, first)
    say("7. The viewer was there first: Ann's words every 2 s, in seconds", line(early))
    // The same after the page is loaded again, now that there is live text.
    await v.page.reload()
    await v.show(view)
    await v.live(note)
    const second = await anns.on(Date.now() + 15_000, 1_000)
    await sleep(2_000)
    const quick = await anns.delays(v, second)
    say("7. The viewer opens a note that is live: Ann's words every second, in seconds", line(quick))

    const before = await same(note, [a, v], anns.words(), { saved: 0 })
    await v.caretAfter("Second paragraph.")
    await v.type(" x001")
    await v.page.keyboard.press("ControlOrMeta+a")
    await v.page.keyboard.press("Backspace")
    await v.page.keyboard.press("ControlOrMeta+v")
    await sleep(3_000)
    expect(await sharedText(note)).toBe(before)
    expect(await v.showsAll(before)).toBe(true)
    say("The viewer's calls", v.tally())
    expect(v.called("live-notes")).toEqual([])
    say("Versions", await history(note, [ann, vic]))
    say("Refused calls", refused([a, v]))
    expect(quick).not.toContain(null)
    expect([...a.errors, ...v.errors]).toEqual([])
    expect(early.filter((time) => time === null).length, "words that the viewer who was there first never saw, of 20").toBeLessThan(10)
    await Promise.all([a.close(), v.close()])
  })
}

/** Joins a channel by hand, with the token of `client`. */
function join(client: SupabaseClient, topic: string, isPrivate = true) {
  const heard: unknown[] = [],
    channel = client.channel(topic, { config: { private: isPrivate, broadcast: { self: true } } }).on("broadcast", { event: "*" }, (message) => heard.push(message))
  const state = new Promise<string>((resolve) => {
    channel.subscribe((status, error) => {
      if (status !== "CLOSED") resolve(error ? `${status}: ${error.message}` : status)
    })
    setTimeout(() => resolve("no answer"), 12_000)
  })
  return { channel, heard, state }
}

test("a stranger who knows the ids gets nothing", async ({ browser }) => {
  const [ann, ben, eve] = await Promise.all([person("Ann"), person("Ben"), person("Eve")]),
    note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
    hers = await project(eve, { "own.md": "Eve's own.\n" }),
    a = await Device.open(browser, ann, note, "Source"),
    anns = new Typist(a, "a")
  await a.caretAfter("First paragraph.")
  await anns.on(Date.now() + 3_000, 1_000)
  await same(note, [a], anns.words())
  const { session_id } = (await room(note))!,
    ids = { project_id: note.project, file_id: note.id }
  const signedOut = newClient()
  // A member, as the proof that these calls and this channel work.
  const member = join(ben.client, `live:${note.id}`)
  expect(await member.state).toBe("SUBSCRIBED")

  const joins = {
    "the note": join(eve.client, `live:${note.id}`),
    "the project": join(eve.client, `project:${note.project}`),
    "the note, public": join(eve.client, `live:${note.id}`, false),
    "the note, signed out": join(signedOut, `live:${note.id}`),
    "every note": join(eve.client, "live:*"),
  }
  for (const [what, { state }] of Object.entries(joins)) say(`A stranger joins ${what}`, await state)
  for (const what of ["the note", "the project", "the note, signed out", "every note"] as const) expect(await joins[what].state).not.toBe("SUBSCRIBED")
  // A false signal, by socket and over HTTP, from the stranger and from a member.
  for (const [who, { channel }] of [["Eve, public channel", joins["the note, public"]], ["Ben", member]] as const)
    say(`${who} sends a signal by hand`, await channel.send({ type: "broadcast", event: "changed", payload: { forged: who } }).catch(String))
  for (const who of [eve, ben]) {
    const response = await fetch(`${API_URL}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, authorization: `Bearer ${await who.token()}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ topic: `live:${note.id}`, event: "changed", payload: { forged: who.name }, private: true }] }),
    })
    say(`${who.name} sends a signal over HTTP`, `${response.status} ${(await response.text()).slice(0, 120)}`)
  }
  await anns.on(Date.now() + 3_000, 1_000)
  await sleep(1_500)
  say("Signals that a member heard", member.heard.length)
  expect(member.heard.length).toBeGreaterThan(0)
  expect(JSON.stringify(member.heard)).not.toContain("forged")
  for (const [what, { heard }] of Object.entries(joins)) expect(heard, what).toEqual([])

  const mutation_id = randomUUID(),
    actions = {
      open: {},
      update: { session_id, mutation_id, update: "AAA=" },
      edit: { mutation_id, edits: [{ expected: "Third paragraph.", insert: "Forged." }] },
      restore: { mutation_id, version: 1 },
      revert: { mutation_id, version: 1 },
      accept: { mutation_id, review_id: randomUUID(), review_version: 1, suggestion_ids: ["x"] },
      rebase_review: { review_id: randomUUID() },
    }
  const ask = async (who: Person | null, body: object) => {
    const response = await fetch(`${API_URL}/functions/v1/live-notes`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, "content-type": "application/json", ...(who ? { authorization: `Bearer ${await who.token()}` } : {}) },
      body: JSON.stringify(body),
    })
    return `${response.status} ${(await response.text()).slice(0, 120)}`
  }
  say("The function, for a member", (await ask(ben, { action: "open", ...ids })).slice(0, 40))
  for (const [action, rest] of Object.entries(actions)) {
    const answers = {
      stranger: await ask(eve, { action, ...ids, ...rest }),
      "with a project of her own": await ask(eve, { action, project_id: hers.project, file_id: note.id, ...rest }),
      "signed out": await ask(null, { action, ...ids, ...rest }),
    }
    say(`The function, ${action}`, answers)
    for (const answer of Object.values(answers)) expect(answer).toMatch(/^40[134]/)
  }
  for (const [name, args] of Object.entries({
    read_live_note: ids,
    save_live_note: { ...ids, chosen: true },
    read_live_note_presence: ids,
    touch_live_note_presence: { ...ids, peer_id: randomUUID(), activity: "viewing" },
    read_live_note_receipt: { ...ids, mutation_id, request_hash: "a".repeat(64) },
    get_note_review: ids,
    save_files: { project_id: note.project, mutation_id, changes: [{ op: "put", path: "note.md", content: "Forged.", base_version: 1 }] },
  })) {
    const answers = [eve.client, signedOut].map((client) => client.rpc(name, args))
    const codes = (await Promise.all(answers)).map(({ data, error }) => error?.code ?? `data ${JSON.stringify(data)}`)
    say(`${name}, for a stranger and signed out`, codes)
    for (const code of codes) expect(code).not.toMatch(/^data (?!null|\[\])/)
  }
  for (const [table, column, value] of [
    ["projects", "id", note.project],
    ["project_files", "id", note.id],
    ["file_versions", "file_id", note.id],
    ["file_version_coauthors", "file_id", note.id],
  ] as const) {
    const [member, stranger, nobody] = await Promise.all([ben.client, eve.client, signedOut].map((client) => client.from(table).select("*").eq(column, value)))
    say(`${table}: rows for a member, a stranger and signed out`, [member, stranger, nobody].map(({ data, error }) => error?.code ?? data!.length))
    expect(stranger.data ?? []).toEqual([])
    expect(nobody.data ?? []).toEqual([])
  }
  // Eve's browser, at the note's address.
  const e = await Device.signIn(browser, eve, address(note))
  await sleep(5_000)
  await e.page.screenshot({ path: test.info().outputPath("stranger.png") })
  expect(await e.page.locator("body").innerText()).not.toContain("paragraph")
  expect(wrong((await sharedText(note))!, anns.words())).toEqual([])
  expect(await sharedText(note)).not.toContain("Forged")
  for (const client of [ben.client, eve.client, signedOut]) await client.removeAllChannels()
  await Promise.all([a.close(), e.close()])
})

for (const [what, role, notice] of [
  ["made a viewer", "viewer", /You cannot change this note any more/],
  // Removal is reported once by the project. A read-only source editor
  // tooltip about a deleted file is not evidence of a project notification.
  ["taken out of the project", null, /^You can no longer change this project\. Your work stays on this device\.$/],
] as const) {
  for (const view of ["Source", "Rendered"] as const) {
    test(`an editor who is ${what} while typing in ${view}`, async ({ browser }) => {
      const [ann, ben] = await Promise.all([person("Ann"), person("Ben")]),
        note = await project(ann, { "note.md": NOTE }, [[ben, "editor"]]),
        a = await Device.open(browser, ann, note, "Source"),
        b = await Device.open(browser, ben, note, view),
        anns = new Typist(a, "a"),
        bens = new Typist(b, "b")
      await a.caretAfter("First paragraph.")
      await b.caretAfter("Second paragraph.")
      await Promise.all([anns.on(Date.now() + 4_000, 500), bens.on(Date.now() + 4_000, 500)])
      const typing = bens.on(Date.now() + 12_000, 500).catch((error: unknown) => {
        say("Ben could not type on", String(error).slice(0, 200))
        return []
      })
      await sleep(2_000)
      await ann.remote.shareProject(note.project, ben.id, role)
      const at = Date.now()
      const told = b.page
        .getByText(notice)
        .first()
        .waitFor({ timeout: 30_000 })
        .then(
          () => `${Date.now() - at} ms after the change`,
          () => "never",
        )
      await Promise.all([typing, anns.on(Date.now() + 10_000, 1_000)])
      say(`7. Ben is ${what}: he is told`, await told)
      await b.page.screenshot({ path: test.info().outputPath("told.png") })
      await sleep(5_000)
      const text = (await sharedText(note))!,
        after = [...bens.typed].filter(([, typed]) => typed > at).map(([word]) => word),
        arrived = after.filter((word) => text.includes(word))
      say("Words Ben typed after the change", after.length)
      say("Those that arrived", arrived)
      say("What is on Ben's screen", (await b.text().catch(() => "no note")).slice(0, 300))
      say("Ben's words that Ann has not", wrong(text, bens.words()))
      say("Versions", await history(note, [ann, ben]))
      say("Refused calls", refused([a, b]))
      expect(arrived).toEqual([])
      expect(wrong(text, anns.words())).toEqual([])
      expect(await told).not.toBe("never")
      await expect(b.page.locator("[data-live-word]")).toHaveText("View only")
      if (!role) await expect(b.page.locator("[data-live-notice]")).toHaveCount(0)
      expect((await versions(note)).at(-1)!.content).not.toContain(after.at(-1) ?? "no such word")
      expect([...a.errors, ...b.errors]).toEqual([])
      await Promise.all([a.close(), b.close()])
    })
  }
}
