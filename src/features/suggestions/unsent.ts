import { z } from "zod/mini"
import type { Displaced } from "../../../shared/suggestion-placement"

// What the server does not have yet of this person's work on suggestions, kept in this browser.
const text = z.string().check(z.maxLength(2_097_152))
const Words = z.object({ expected: text, insert: text })
const Entry = z.object({
  item: z.object({
    id: z.string().check(z.minLength(1), z.maxLength(256)),
    expected: text,
    insert: text,
    before: z.string().check(z.maxLength(32)),
    after: z.string().check(z.maxLength(32)),
    sourceIds: z.optional(z.array(z.string())),
    edited: z.optional(z.literal(true)),
  }),
  gap: z.optional(z.object({ at: z.int().check(z.minimum(0)), length: z.int().check(z.minimum(0)) })),
  stored: z.optional(Words),
  sent: z.optional(z.array(Words)),
  holds: z.optional(z.array(z.string().check(z.minLength(1), z.maxLength(256)))),
})
type Words = z.infer<typeof Words>
const Choice = z.object({
  action: z.enum(["accept", "reject"]),
  items: z.array(z.object({ id: z.string().check(z.minLength(1), z.maxLength(256)), forms: z.array(Words).check(z.minLength(1)) })).check(z.minLength(1)),
})
/**
 * Accept or Decline, until the server says what came of it: all of `items` or
 * none. `forms` are the words of each that this person saw, on screen first.
 */
export type Choice = z.infer<typeof Choice>
/** `stored` and `sent` are what the server had of it, and everything sent of it without an answer, so another person's newer words are recognised. `holds` are other suggestions whose words are in it too. */
export type Unsent = { item: Displaced; gap?: { at: number; length: number }; stored?: Words; sent?: Words[]; holds?: string[] }
const PREFIX = "elaborating:unsent-suggestions:v1:"
const closing = new Set<Promise<void>>()
type Left = { suggestions: Unsent[]; choices: Choice[] }
const NOTHING: Left = { suggestions: [], choices: [] }
/** What was there first is about older choices. Of one suggestion in both, `newer` has the words that count. */
const together = (first: Left, newer: Left): Left => {
  const known = new Set(newer.suggestions.map(({ item }) => item.id))
  return {
    suggestions: [...newer.suggestions, ...first.suggestions.filter(({ item }) => !known.has(item.id))],
    choices: [...first.choices, ...newer.choices],
  }
}
const valid = <T>(schema: z.ZodMiniType<T>, list: unknown): T[] =>
  Array.isArray(list)
    ? list.flatMap((one) => {
        const entry = schema.safeParse(one)
        return entry.success ? [entry.data] : []
      })
    : []
const read = (storage: Storage, key: string): Left => {
  try {
    const left = JSON.parse(storage.getItem(key) ?? "{}") as Record<string, unknown>
    return { suggestions: valid(Entry, left.suggestions), choices: valid(Choice, left.choices) }
  } catch {
    return { suggestions: [], choices: [] }
  }
}

/**
 * One entry for each tab that shows the note, so two tabs never write over each
 * other. A tab holds a lock while it is open, and takes over what closed tabs
 * left. `scope` names the account and project.
 */
export class UnsentSuggestions {
  private readonly key: string
  private close: () => void = () => {}
  private readonly ready: Promise<void>
  private held: Promise<void> = Promise.resolve()
  private own = NOTHING
  /** Taken from closed tabs and not in `own` yet. */
  private taken = NOTHING
  constructor(
    private readonly scope: string,
    private readonly fileId: string,
    private readonly storage: Storage = localStorage,
    private readonly locks: LockManager = navigator.locks,
  ) {
    this.key = this.name(crypto.randomUUID())
    this.ready = new Promise((ready) => {
      this.held = locks
        .request(this.key, () => {
          ready()
          return new Promise<void>((close) => {
            this.close = close
          })
        })
        .catch(() => ready())
    })
  }
  private name(tab: string) {
    return PREFIX + JSON.stringify([this.scope, this.fileId, tab])
  }
  /** False when the browser refused: leaving would lose them. */
  put(left: Left): boolean {
    this.own = left
    return this.write()
  }
  private write(): boolean {
    const left = together(this.taken, this.own)
    try {
      if (left.suggestions.length || left.choices.length) this.storage.setItem(this.key, JSON.stringify(left))
      else this.storage.removeItem(this.key)
      return true
    } catch {
      return false
    }
  }
  /** What closed tabs left, which is this tab's from now on. */
  async take(): Promise<Left> {
    await this.ready
    // What this page itself just closed. The browser takes a moment to give up its lock.
    await Promise.all(closing)
    const start = PREFIX + JSON.stringify([this.scope, this.fileId]).slice(0, -1) + ","
    const others = Array.from({ length: this.storage.length }, (_, n) => this.storage.key(n)!).filter(
      (key) => key?.startsWith(start) && key !== this.key,
    )
    for (const key of others)
      await this.locks.request(key, { ifAvailable: true }, (lock) => {
        if (!lock) return
        const left = read(this.storage, key),
          before = this.taken
        this.taken = together(before, left)
        // In this tab's list before it leaves the other: a crash in between only leaves it in both, with one id.
        if ((left.suggestions.length || left.choices.length) && !this.write()) {
          this.taken = before
          return
        }
        this.storage.removeItem(key)
      })
    const { taken } = this
    // The caller puts them in its own list now, before anyone can type.
    this.taken = NOTHING
    return taken
  }
  dispose() {
    void this.ready.then(() => this.close())
    closing.add(this.held)
    void this.held.then(() => closing.delete(this.held))
  }
}
