import { expect, test } from "bun:test"
import { askAgainSoon, keepAsking } from "./askAgain"

/** A library whose server answers or not, and timers that a test lets go off. */
function setup({ asksServer = true, connected = true } = {}) {
  const listeners = new Set<() => void>()
  let state = { offline: false }
  const waits: number[] = []
  const timers = new Map<number, { work: () => void; ms: number }>()
  let asked = 0
  /** The next try, or the end of a minute without a lost request. */
  const due = (minute: boolean) => [...timers].find(([, { ms }]) => (ms === 60_000) === minute)
  const run = (minute: boolean) => {
    const [id, { work }] = due(minute)!
    timers.delete(id)
    work()
  }
  const say = (offline: boolean) => {
    state = { offline }
    for (const listener of [...listeners]) listener()
  }
  const net = { up: connected }
  const stop = askAgainSoon(
    {
      asksServer,
      getState: () => state as never,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
    },
    () => asked++,
    60_000,
    () => net.up,
    {
      set: (work, ms) => {
        const id = Math.max(0, ...timers.keys()) + 1
        timers.set(id, { work, ms })
        if (ms < 60_000) waits.push(ms)
        return id
      },
      clear: (id) => void timers.delete(id),
    },
  )
  return { say, stop, waits, net, waiting: () => !!due(false), asked: () => asked, goOff: () => due(false) && run(false), quietMinute: () => run(true), timers }
}

test("a lost request is tried again soon, then less and less often, and not more than the regular refresh", () => {
  const { say, waits, goOff, asked } = setup()
  say(true)
  // Other news while it waits, such as typing that is kept on the device, asks no sooner.
  say(true)
  expect(waits).toEqual([3_000])
  for (let turn = 0; turn < 9; turn++) {
    goOff()
    say(true)
  }
  expect(waits).toEqual([3_000, 6_000, 12_000, 24_000, 48_000])
  expect(asked()).toBe(5)
})

test("a try that is due still goes after an answer, and after a quiet minute a lost request is tried again soon", () => {
  const { say, waits, goOff, waiting, asked, quietMinute } = setup()
  say(true)
  goOff()
  say(true)
  // Another project was answered: what waits here still has to be sent.
  say(false)
  expect(waiting()).toBe(true)
  goOff()
  expect(asked()).toBe(2)
  say(false)
  expect(waiting()).toBe(false)
  quietMinute()
  say(true)
  expect(waits).toEqual([3_000, 6_000, 3_000])
})

test("while the list of projects is answered and every save is lost, the tries get fewer all the same", () => {
  const { say, waits, goOff, asked, quietMinute } = setup()
  say(true)
  for (let turn = 0; turn < 20; turn++) {
    goOff()
    say(false)
    say(true)
  }
  expect(waits).toEqual([3_000, 6_000, 12_000, 24_000, 48_000])
  expect(asked()).toBe(5)
  // The minute is a quiet one only when no request was lost in it.
  expect(quietMinute).toThrow()
})

test("nothing is asked without a connection, without a server, or after the page is left", () => {
  const cut = setup({ connected: false })
  cut.say(true)
  expect(cut.waits).toEqual([])
  cut.net.up = true
  cut.say(true)
  expect(cut.waits).toEqual([3_000])
  cut.say(false)
  cut.stop()
  expect(cut.timers.size).toBe(0)
  cut.say(true)
  expect(cut.waits).toEqual([3_000])

  const local = setup({ asksServer: false })
  local.say(true)
  expect(local.waits).toEqual([])
})

test("what nothing else asks for is asked for less and less often, but each minute, until it is stopped", () => {
  let asked = 0, up = true
  let next: { work: () => void; ms: number } | null = null
  const waits: number[] = []
  const stop = keepAsking(() => asked++, 60_000, () => up, {
    set: (work, ms) => {
      next = { work, ms }
      waits.push(ms)
      return waits.length
    },
    clear: (timer) => {
      if (timer === waits.length) next = null
    },
  })
  for (let turn = 0; turn < 7; turn++) next!.work()
  expect(waits).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000, 60_000])
  expect(asked).toBe(7)
  // A device that knows it has no connection does not ask, and goes on once it has one.
  up = false
  next!.work()
  expect(asked).toBe(7)
  up = true
  next!.work()
  expect(asked).toBe(8)
  stop()
  expect(next).toBeNull()
})
