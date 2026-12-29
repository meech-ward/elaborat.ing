import { expect, test } from "bun:test"
import { liveIsOn, liveKnown, onLiveKnown, rememberLive } from "./enabled"

function device() {
  const kept = new Map<string, string>()
  return {
    kept,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  }
}
const scope = () => JSON.stringify(["account", crypto.randomUUID()])

test("a project is asked once while it is off, and again after ten minutes", async () => {
  const storage = device(),
    project = scope()
  let asked = 0,
    now = 1_000
  const opens = (on: boolean) =>
    liveIsOn(
      project,
      async () => {
        asked++
        return on
      },
      storage,
      () => now,
    )
  // Notes that open together share one question.
  expect(await Promise.all([opens(false), opens(false)])).toEqual([false, false])
  expect(await opens(true)).toBe(false)
  expect(asked).toBe(1)
  now += 10 * 60_000
  expect(await opens(true)).toBe(true)
  expect(asked).toBe(2)
  // On is known on this device, and the note's own request says when it ends.
  now += 60 * 60_000
  expect(await opens(false)).toBe(true)
  expect(asked).toBe(2)
  expect(storage.kept.size).toBe(1)
  rememberLive(project, false, storage, now)
  expect(storage.kept.size).toBe(0)
  expect(await opens(true)).toBe(false)
})

test("a project where it was on opens live without asking, also offline", async () => {
  const storage = device(),
    project = scope()
  storage.setItem(`live-on:${project}`, "on")
  expect(liveKnown(project, storage)).toBe(true)
  expect(await liveIsOn(project, () => Promise.reject(new Error("offline")), storage)).toBe(true)
})

test("without an answer the next note asks again", async () => {
  const storage = device(),
    project = scope()
  expect(await liveIsOn(project, () => Promise.reject(new Error("offline")), storage).catch(() => "no answer")).toBe("no answer")
  expect(liveKnown(project, storage)).toBeNull()
  expect(await liveIsOn(project, async () => true, storage)).toBe(true)
})

test("what shows it hears of every answer, until it is gone", async () => {
  const storage = device(),
    project = scope(),
    heard: (boolean | null)[] = [],
    stop = onLiveKnown(() => heard.push(liveKnown(project, storage)))
  await liveIsOn(project, async () => true, storage)
  rememberLive(project, false, storage)
  stop()
  rememberLive(project, true, storage)
  expect(heard).toEqual([true, false])
})
