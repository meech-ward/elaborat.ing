import { expect, test } from "bun:test"
import { askAgainSoon } from "./askAgain"

/** A library whose server answers or not, and timers that a test lets go off. */
function setup({ asksServer = true, connected = true } = {}) {
  const listeners = new Set<() => void>()
  let state = { offline: false }
  const waits: number[] = []
  let due: (() => void) | null = null
  let asked = 0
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
    { set: (work, ms) => (waits.push(ms), (due = work), waits.length), clear: () => (due = null) },
  )
  return { say, stop, waits, net, waiting: () => due !== null, asked: () => asked, goOff: () => { const work = due; due = null; work?.() } }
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

test("an answer ends it, and the next lost request is tried again soon", () => {
  const { say, waits, goOff, waiting } = setup()
  say(true)
  goOff()
  say(true)
  say(false)
  expect(waiting()).toBe(false)
  say(true)
  expect(waits).toEqual([3_000, 6_000, 3_000])
})

test("nothing is asked without a connection, without a server, or after the page is left", () => {
  const cut = setup({ connected: false })
  cut.say(true)
  expect(cut.waits).toEqual([])
  cut.net.up = true
  cut.say(true)
  expect(cut.waits).toEqual([3_000])
  cut.stop()
  expect(cut.waiting()).toBe(false)
  cut.say(true)
  expect(cut.waits).toEqual([3_000])

  const local = setup({ asksServer: false })
  local.say(true)
  expect(local.waits).toEqual([])
})
