import { importAgain, moduleLoader } from "@/lib/moduleLoader"
import type { LiveBinding } from "./binding"

/** Yjs and everything that needs it. Only a note that goes live loads it. */
export const liveCode = moduleLoader(importAgain(() => import("./openLive")))

/** A note that was closed stays open this long: a rename or a tab that comes right back goes on in it. */
const CLOSE_AFTER = 5_000
/** So many notes start at once. A page with many embedded notes opens the others after them. */
const AT_ONCE = 8

type Open = { binding: Promise<LiveBinding>; ready: LiveBinding | null; users: number; timer: ReturnType<typeof setTimeout> | undefined }

/** The live notes this page has open, one binding for each account and file. */
export class OpenNotes {
  private readonly notes = new Map<string, Open>()
  private starting = 0
  private readonly waiting: (() => void)[] = []

  /** The note that is open already, to go on in it at once. */
  ready(key: string): LiveBinding | null {
    return this.notes.get(key)?.ready ?? null
  }
  /** Each `join` needs a `leave`, also when it rejects. */
  join(key: string, open: () => Promise<LiveBinding>): Promise<LiveBinding> {
    let note = this.notes.get(key)
    if (!note) {
      const made: Open = { binding: this.start(open), ready: null, users: 0, timer: undefined }
      made.binding.then(
        (binding) => {
          made.ready = binding
        },
        () => this.forget(key, made),
      )
      this.notes.set(key, made)
      note = made
    }
    clearTimeout(note.timer)
    note.users++
    return note.binding
  }
  leave(key: string, after = CLOSE_AFTER) {
    const note = this.notes.get(key)
    if (!note || --note.users > 0) return
    note.ready?.flush()
    note.timer = setTimeout(() => {
      this.forget(key, note)
      note.binding.then((binding) => binding.close()).catch(() => {})
    }, after)
  }
  /** Closes the notes that nothing shows now, without waiting for them to come back. */
  async closeLeft(mine: (key: string) => boolean): Promise<void> {
    const left = [...this.notes].filter(([key, note]) => note.users <= 0 && mine(key))
    await Promise.allSettled(
      left.map(([key, note]) => {
        this.drop(key)
        return note.binding.then((binding) => binding.close())
      }),
    )
  }
  /** The note is not live any more: whoever opens it next starts anew. Its binding is the caller's to end. */
  drop(key: string) {
    const note = this.notes.get(key)
    clearTimeout(note?.timer)
    this.notes.delete(key)
  }
  private forget(key: string, note: Open) {
    if (this.notes.get(key) === note) this.notes.delete(key)
  }
  private async start(open: () => Promise<LiveBinding>) {
    if (this.starting >= AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve))
    else this.starting++
    try {
      return await open()
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.starting--
    }
  }
}

export const openNotes = new OpenNotes()
