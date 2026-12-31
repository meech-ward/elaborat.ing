import { expect, jest, test } from "bun:test"
import type { LiveBinding } from "./binding"
import { OpenNotes } from "./openNotes"

const binding = () => {
  const calls: string[] = []
  return { calls, binding: { flush: () => calls.push("flush"), close: async () => void calls.push("close") } as unknown as LiveBinding }
}
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

test("everything on a page that shows a note shares it, and the last one to leave closes it a while later", async () => {
  jest.useFakeTimers()
  try {
    const notes = new OpenNotes(),
      { calls, binding: one } = binding()
    let opened = 0
    const open = () => (opened++, Promise.resolve(one))
    expect(await Promise.all([notes.join("a", open), notes.join("a", open)])).toEqual([one, one])
    expect([opened, notes.ready("a")]).toEqual([1, one])
    notes.leave("a")
    expect(calls).toEqual([])
    notes.leave("a")
    // What is typed goes at once. The note stays for a view that comes right back.
    expect(calls).toEqual(["flush"])
    jest.advanceTimersByTime(4_000)
    await notes.join("a", open)
    jest.advanceTimersByTime(20_000)
    await settle()
    expect([opened, calls]).toEqual([1, ["flush"]])
    notes.leave("a")
    jest.advanceTimersByTime(5_000)
    await settle()
    expect(calls).toEqual(["flush", "flush", "close"])
    expect(notes.ready("a")).toBeNull()
  } finally {
    jest.useRealTimers()
  }
})

test("a note that could not be opened is opened anew by the next one who asks", async () => {
  const notes = new OpenNotes()
  await expect(notes.join("a", () => Promise.reject(new Error("no storage")))).rejects.toThrow("no storage")
  notes.leave("a")
  const { binding: one } = binding()
  expect(await notes.join("a", () => Promise.resolve(one))).toBe(one)
})

test("a page with many notes opens eight at a time", async () => {
  const notes = new OpenNotes()
  const done: (() => void)[] = []
  const all = Array.from({ length: 20 }, (_, index) => notes.join(String(index), () => new Promise((resolve) => done.push(() => resolve(binding().binding)))))
  await settle()
  expect(done).toHaveLength(8)
  done[0]()
  await all[0]
  await settle()
  expect(done).toHaveLength(9)
  for (let index = 1; index < 20; index++) {
    done[index]()
    await all[index]
    await settle()
  }
  await Promise.all(all)
  expect(done).toHaveLength(20)
})
