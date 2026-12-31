import { expect, test } from "@playwright/test"
import { Device, say } from "./app.ts"
import { file, person, project, room, sharedText, switchLive, versions } from "./stack.ts"

const NOTE = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"

test.beforeEach(() => switchLive("on"))

test("a person signs in, their note opens live, and what they type becomes a version by itself", async ({ browser }) => {
  const ann = await person("Ann"),
    note = await project(ann, { "note.md": NOTE })
  const started = Date.now()
  const device = await Device.signIn(browser, ann, `projects/${note.project}/${note.path}`)
  await device.show("Source")
  say("From the sign-in page to a readable note", `${Date.now() - started} ms`)
  await device.live(note)
  say("From the sign-in page to a live note", `${Date.now() - started} ms`)
  await device.caretAfter("First paragraph.")
  await device.type(" Typed on a real stack a001")
  const typed = await device.lastKey()
  const all = NOTE.replace("First paragraph.", "First paragraph. Typed on a real stack a001")
  await expect.poll(() => sharedText(note), { timeout: 30_000 }).toBe(all)
  say("From the last key to the room, alone", `${Date.now() - typed} ms`)
  await expect.poll(async () => (await file(note))?.content, { timeout: 90_000 }).toBe(all)
  say("From the last key to a version, without Save", `${Date.now() - typed} ms`)
  say("The room", await room(note))
  say("The versions", (await versions(note)).map(({ version, origin, author }) => [version, origin, author === ann.id ? "Ann" : author]))
  say("Calls", device.tally())
  say("Sockets", device.sockets.length)
  expect(device.errors).toEqual([])
  await device.close()
})
