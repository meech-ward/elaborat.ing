import { expect, test } from "bun:test"
import { bringBack, restoreWords, revertWords, type Deed, type Means, type Outcome } from "./bringBack"
import type { LiveDecisionAnswer } from "./decisions"
import { liveKnown } from "./enabled"
import { LiveRemoteError } from "./session"

const deed = (more: Partial<Deed> = {}): Deed => ({ scope: JSON.stringify(["account", crypto.randomUUID()]), projectId: "project", fileId: crypto.randomUUID(), action: "restore", version: 5, ...more })
const applied: LiveDecisionAnswer = { status: "applied", sequence: 3, version: 9 }
/** The way an open note refuses: a sentence, with the refusal as its cause. */
const refused = (code: LiveRemoteError["code"]) => new Error("A sentence.", { cause: new LiveRemoteError(code) })

/** A note that is open here, and what happened in it. */
function world({ draft = false, waiting = false, version = async () => {}, decide = async () => applied, takeIn = async () => {}, ...means }: Partial<{ draft: boolean; waiting: boolean; version(): Promise<void>; decide(id: string): Promise<LiveDecisionAnswer>; takeIn(): Promise<void> }> & Partial<Means> = {}) {
  const happened: string[] = [],
    ids: string[] = []
  const note = {
    version: async () => (happened.push("version"), await version()),
    takeIn: async () => {
      happened.push("take in")
      await takeIn()
      waiting = false
    },
    refresh: () => void happened.push("refresh"),
    shown: { snapshot: () => ({ draft, waiting }) as never, subscribe: () => () => {} },
  }
  const all: Means = {
    online: () => true,
    note: () => note,
    load: async () => void happened.push("load"),
    decide: async (id) => {
      happened.push("decide")
      ids.push(id)
      return await decide(id)
    },
    patience: 1_000,
    ...means,
  }
  return { happened, ids, means: all }
}
const plain = { draft: false, waits: false }

test("what was typed here goes first, and the person sees the text at once", async () => {
  const { happened, means } = world()
  expect(await bringBack(deed(), new Map(), means)).toEqual({ result: "done", ...plain })
  expect(happened).toEqual(["load", "version", "decide", "take in"])
})
test("a note that is not open here is asked for at the server alone", async () => {
  const { happened, means } = world({ note: () => null })
  expect(await bringBack(deed(), new Map(), means)).toEqual({ result: "done", ...plain })
  expect(happened).toEqual(["load", "decide"])
})
test("pressed again while it runs, it is one request", async () => {
  let answer: (value: LiveDecisionAnswer) => void = () => {}
  const { ids, means } = world({ decide: () => new Promise((resolve) => (answer = resolve)) }),
    one = deed(),
    first = bringBack(one, new Map(), means)
  // Also from a list that was closed and opened again.
  expect(bringBack({ ...one }, new Map(), means)).toBe(first)
  expect(bringBack({ ...one, version: 6 }, new Map(), world().means)).not.toBe(first)
  while (!ids.length) await Promise.resolve()
  answer(applied)
  expect(await first).toMatchObject({ result: "done" })
  expect(ids).toHaveLength(1)
})
test("pressed again after no answer it is the same request, and after an answer a new one", async () => {
  const one = deed(),
    ids = new Map<string, string>(),
    answers: (LiveRemoteError | LiveDecisionAnswer)[] = [new LiveRemoteError("network"), new LiveRemoteError("failed"), applied, applied]
  const asked = world({
    decide: async () => {
      const answer = answers.shift()!
      if (answer instanceof Error) throw answer
      return answer
    },
  })
  const results: string[] = []
  for (let press = 0; press < 4; press++) results.push((await bringBack(one, ids, asked.means)).result)
  expect(results).toEqual(["unanswered", "unanswered", "done", "done"])
  expect(new Set(asked.ids.slice(0, 3)).size).toBe(1)
  expect(asked.ids[3]).not.toBe(asked.ids[0]!)
  expect(ids.size).toBe(0)
})
test("an answer that never comes is waited for so long, and no longer", async () => {
  const { means } = world({ decide: () => new Promise(() => {}), patience: 20 })
  expect(await bringBack(deed(), new Map(), means)).toEqual({ result: "unanswered", ...plain })
})
test("offline nothing is sent: known at once, from code that does not load, or from the note itself", async () => {
  for (const [more, before] of [
    [{ online: () => false }, []],
    [{ load: () => Promise.reject(new Error("Failed to fetch dynamically imported module")) }, []],
    [{ version: () => Promise.reject(refused("network")) }, ["load", "version"]],
    [{ version: () => new Promise<void>(() => {}), patience: 20 }, ["load", "version"]],
  ] as const) {
    const { happened, means } = world(more)
    expect(await bringBack(deed(), new Map(), means)).toEqual({ result: "offline", ...plain })
    expect(happened).toEqual([...before])
  }
})
test("what the note refuses for another reason, the server decides", async () => {
  const { happened, means } = world({ version: () => Promise.reject(refused("limit")), decide: () => Promise.reject(new LiveRemoteError("limit")) })
  expect(await bringBack(deed(), new Map(), means)).toEqual({ result: "limit", ...plain })
  expect(happened).toEqual(["load", "version", "decide"])
})
test("a refusal is final, and changes nothing here", async () => {
  for (const code of ["changed", "passage", "busy", "access", "archived", "limit", "account-limit", "too-large", "invalid"] as const) {
    const { happened, means } = world({ decide: () => Promise.reject(new LiveRemoteError(code)) }),
      ids = new Map<string, string>()
    expect(await bringBack(deed(), ids, means)).toEqual({ result: code, ...plain })
    expect(happened).not.toContain("take in")
    expect(ids.size).toBe(0)
  }
})
test("live editing that was switched off is known from then on, and the open note looks for itself", async () => {
  const one = deed(),
    { happened, means } = world({ decide: () => Promise.reject(new LiveRemoteError("off")) })
  expect(await bringBack(one, new Map(), means)).toEqual({ result: "off", ...plain })
  expect(liveKnown(one.scope, { getItem: () => "on" })).toBe(false)
  expect(happened).toEqual(["load", "version", "decide", "refresh"])
})
test("a private draft is spoken of. Undoing an agent's change takes in nothing else that waits", async () => {
  const restored = world({ draft: true, waiting: true })
  expect(await bringBack(deed(), new Map(), restored.means)).toEqual({ result: "done", draft: true, waits: false })
  const reverted = world({ draft: true, waiting: true })
  expect(await bringBack(deed({ action: "revert" }), new Map(), reverted.means)).toEqual({ result: "done", draft: true, waits: true })
  expect(reverted.happened).not.toContain("take in")
  const alone = world({ takeIn: () => Promise.reject(new Error("The changes could not be loaded.")) })
  expect(await bringBack(deed({ action: "revert" }), new Map(), alone.means)).toEqual({ result: "done", ...plain })
  expect(alone.happened).toContain("take in")
})

const results: Outcome["result"][] = ["done", "same", "offline", "unanswered", "changed", "passage", "busy", "access", "archived", "limit", "account-limit", "too-large", "invalid", "off"]
test("every outcome has its own plain words, which say what to do", () => {
  const words = results.flatMap((result) => [restoreWords({ result, ...plain }, 5), revertWords({ result, ...plain })])
  for (const line of words) {
    expect(line).toMatch(/^[A-Z][^—]*[.]$/)
    expect(line).not.toMatch(/\b(sync|session|room|merge|journal|mutation|undefined|null)\b/i)
  }
  expect(restoreWords({ result: "done", ...plain }, 5)).toBe("Version 5 is restored for everyone.")
  expect(restoreWords({ result: "done", draft: true, waits: false }, 5)).toBe("Version 5 is restored for everyone. Your private draft is still here, on top of that text.")
  expect(restoreWords({ result: "same", ...plain }, 5)).toBe("The note has the text of version 5 already.")
  expect(restoreWords({ result: "changed", ...plain }, 5, 8)).toBe("Not restored: people typed on in version 5. It is version 8 now, with newer text. Look at it again before you restore it.")
  // The note was started again meanwhile, and the version is what it was.
  expect(restoreWords({ result: "changed", ...plain }, 5, 5)).toBe("Not restored: this note is changing quickly. Try again in a moment.")
  expect(restoreWords({ result: "offline", ...plain }, 5)).toBe("Not restored: there is no connection. Try again when you are online.")
  expect(revertWords({ result: "done", draft: false, waits: true })).toBe("Reverted for everyone. Nothing else in the note changed. You see it when you take in changes.")
  expect(revertWords({ result: "access", ...plain })).toBe("Not reverted: you cannot change this note any more.")
  expect(revertWords({ result: "archived", ...plain })).toBe("Not reverted: this project is archived. Nobody can change its notes.")
})
