import type { ProjectLibrary } from "@/features/project-storage/library"

/** The first new try, after a request that got no answer. Each later one waits twice as long. */
const FIRST_MS = 3_000

export type Timers = { set(work: () => void, ms: number): number; clear(timer: number): void }
const browserTimers: Timers = { set: (work, ms) => window.setTimeout(work, ms), clear: (timer) => window.clearTimeout(timer) }

/**
 * One lost request makes the app say that it is offline. Ask again soon, or
 * what was just saved stays on this device alone until the next regular
 * refresh, `every` ms apart. Those are enough once the waits are as long.
 * `connected`: a device that knows it has no connection waits for that instead.
 */
export function askAgainSoon(library: Pick<ProjectLibrary, "getState" | "subscribe" | "asksServer">, refresh: () => void, every: number,
  connected = () => navigator.onLine, timers = browserTimers): () => void {
  if (!library.asksServer) return () => {}
  let wait = FIRST_MS
  let timer: number | null = null
  const stop = () => {
    if (timer !== null) timers.clear(timer)
    timer = null
  }
  const look = () => {
    if (!library.getState().offline) {
      stop()
      wait = FIRST_MS
    } else if (timer === null && wait < every && connected()) {
      timer = timers.set(() => {
        timer = null
        refresh()
      }, wait)
      wait *= 2
    }
  }
  const leave = library.subscribe(look)
  look()
  return () => {
    leave()
    stop()
  }
}
