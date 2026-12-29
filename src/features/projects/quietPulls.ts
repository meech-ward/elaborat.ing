/** How often the files that others typed in are fetched, at most, while the project is open. */
export const QUIET_PULL_MS = 30_000

/**
 * While people type in live notes, the project gets a new version of a file
 * every few seconds, and everyone who shows such a note has its text already.
 * So those versions are fetched once in a while, and at once when something
 * needs the saved files (`now`): a move, a delete, a copy, a download.
 */
export class QuietPulls {
  private last = -Infinity
  private timer: ReturnType<typeof setTimeout> | undefined
  private pull: () => Promise<void> = async () => {}
  constructor(private readonly every = QUIET_PULL_MS) {}

  /** How the project is fetched. Returns what ends it. */
  start(pull: () => Promise<void>): () => void {
    this.pull = pull
    return () => this.stop()
  }

  /** There is a version with nothing but typing in it. */
  heard() {
    if (this.timer !== undefined) return
    const wait = this.last + this.every - Date.now()
    if (wait <= 0) void this.pull()
    else this.timer = setTimeout(() => void this.pull(), wait)
  }
  /** The project is being fetched, for whatever reason: that brings these versions too. */
  pulling() {
    this.stop()
    this.last = Date.now()
  }
  /** Fetches what was heard of and not fetched yet. */
  async now() {
    if (this.timer !== undefined) await this.pull()
  }
  private stop() {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
