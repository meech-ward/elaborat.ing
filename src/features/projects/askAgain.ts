import type { ProjectLibrary } from "@/features/project-storage/library"

/** The first new try, after a request that got no answer. Each later one waits twice as long. */
const FIRST_MS = 3_000

export type Timers = { set(work: () => void, ms: number): number; clear(timer: number): void }
const browserTimers: Timers = { set: (work, ms) => window.setTimeout(work, ms), clear: (timer) => window.clearTimeout(timer) }

const isConnected = () => navigator.onLine

/** Ask again soon, then after twice as long each time up to `every` ms, until stopped: for what nothing else asks for. */
export function keepAsking(ask: () => void, every: number, connected = isConnected, timers = browserTimers): () => void {
  let timer: number
  const after = (wait: number) => {
    timer = timers.set(() => {
      if (connected()) ask()
      after(Math.min(wait * 2, every))
    }, wait)
  }
  after(FIRST_MS)
  return () => timers.clear(timer)
}

/**
 * One lost request makes the app say that it is offline. Ask again soon, or
 * what was just saved stays on this device alone until the next regular
 * refresh, `every` ms apart. Those are enough once the waits are as long.
 * An answer is not the end of it: the list of projects can come while saves
 * still get lost. So a try that is due still goes, and the waits start again
 * from the first only after `every` ms without a lost request.
 * `connected`: a device that knows it has no connection waits for that instead.
 */
export function askAgainSoon(library: Pick<ProjectLibrary, "getState" | "subscribe" | "asksServer">, refresh: () => void, every: number,
  connected = isConnected, timers = browserTimers): () => void {
  if (!library.asksServer) return () => {}
  let wait = FIRST_MS
  let next: number | null = null
  let quiet: number | null = null
  const look = () => {
    if (!library.getState().offline) {
      if (wait > FIRST_MS)
        quiet ??= timers.set(() => {
          quiet = null
          wait = FIRST_MS
        }, every)
      return
    }
    if (quiet !== null) timers.clear(quiet)
    quiet = null
    if (next !== null || wait >= every || !connected()) return
    next = timers.set(() => {
      next = null
      refresh()
    }, wait)
    wait *= 2
  }
  const leave = library.subscribe(look)
  look()
  return () => {
    leave()
    for (const timer of [next, quiet]) if (timer !== null) timers.clear(timer)
  }
}
