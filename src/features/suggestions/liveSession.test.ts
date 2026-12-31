import { expect, test } from "bun:test"
import * as Y from "yjs"
import { encodeBytes, hydrateLiveRoom, type LiveRead } from "../../../shared/live-note"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { liveFailure, liveRequest } from "../../../supabase/functions/_shared/liveNotes"
import { liveDecision } from "../../../supabase/functions/_shared/liveReviews"
import { LiveRemoteError } from "../collaboration/session"
import { carryUnsent } from "./carryUnsent"
import { SupabaseLiveReviewRemote } from "./liveRemote"
import { items, type Decided, type ReviewRow } from "./liveReview"
import { LiveReviewError, LiveReviewSession, type LiveReviewRemote, type LiveReviewSource } from "./liveSession"
import { UnsentSuggestions, type Choice, type Unsent } from "./unsent"
import { unsentHere } from "./unsentHere"
import { checkedReview } from "./validation"

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** For what a timer or a lock does, however slow the machine is. The test then says what is missing. */
const until = async (done: () => boolean) => {
  for (let turn = 0; turn < 400 && !done(); turn++) await wait(10)
}
const BASE = Array.from({ length: 24 }, (_, n) => `Paragraph ${n} says word${n}a and word${n}b, then word${n}c.\n`).join("\n")
function world(content = BASE) {
  const db = new FakeLiveNotes(content),
    keys = { project_id: db.projectId, file_id: db.fileId }
  for (const [who, role] of [
    ["ada", "owner"],
    ["bob", "editor"],
    ["cat", "commenter"],
    ["dan", "commenter"],
    ["eve", "viewer"],
  ] as const)
    db.roles.set(who, role)
  const live = (who: string, body: object, agent: string | null = null) => liveRequest({ ...keys, ...body }, db.deps(who, agent)) as Promise<LiveRead>
  const type = async (who: string, edit: (source: Y.Text, text: string) => void) => {
    const read = await live(who, { action: "open" }),
      doc = hydrateLiveRoom(read.room!),
      vector = Y.encodeStateVector(doc),
      source = doc.getText("source")
    doc.transact(() => edit(source, source.toString()))
    return live(who, {
      action: "update",
      session_id: read.room!.session_id,
      mutation_id: crypto.randomUUID(),
      update: encodeBytes(Y.encodeStateAsUpdate(doc, vector)),
    })
  }
  return {
    db,
    review: () => [...db.reviews.records.values()].at(-1)!,
    keys,
    live,
    type,
    add: async (who: string, after: string, insert: string) => {
      let at = -1
      await type(who, (source, now) => {
        at = now.indexOf(after)
        if (at >= 0) source.insert(at + after.length, insert)
      })
      return at >= 0
    },
    text: () => db.room?.source ?? db.content!,
  }
}
type World = ReturnType<typeof world>
/** What tabs of one browser share. */
class Browser {
  private readonly map = new Map<string, string>()
  private readonly held = new Set<string>()
  full = false
  readonly storage = {
    getItem: (key: string) => this.map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (this.full) throw new DOMException("full", "QuotaExceededError")
      this.map.set(key, value)
    },
    removeItem: (key: string) => {
      this.map.delete(key)
    },
    key: (n: number) => [...this.map.keys()][n] ?? null,
    length: 0,
  } as unknown as Storage
  constructor() {
    Object.defineProperty(this.storage, "length", { get: () => this.map.size })
  }
  readonly locks = {
    request: async (name: string, options: unknown, work?: (lock: unknown) => unknown) => {
      const run = work ?? (options as (lock: unknown) => unknown)
      if (this.held.has(name)) return run(null)
      this.held.add(name)
      try {
        return await run({ name })
      } finally {
        this.held.delete(name)
      }
    },
  } as unknown as LockManager
  get kept() {
    return this.entries.flatMap(({ suggestions }) => suggestions.map(({ item }) => item.insert))
  }
  get choices() {
    return this.entries.flatMap(({ choices }) => choices)
  }
  private get entries() {
    return [...this.map.values()].map((value) => JSON.parse(value) as { suggestions: Unsent[]; choices: Choice[] })
  }
}
class Person implements LiveReviewSource {
  screen: string
  session!: LiveReviewSession
  loss = 0
  constructor(
    readonly who: string,
    readonly w: World,
    readonly delay = 0,
    readonly browser = new Browser(),
  ) {
    this.screen = w.text()
    this.open()
  }
  /** A tab opens, also after another one was closed at any moment. */
  open() {
    const { who, w, delay, browser } = this
    this.close()
    this.unsent = new UnsentSuggestions(`scope of ${who}`, w.db.fileId, browser.storage, browser.locks)
    this.session = new LiveReviewSession(this.remote(), this, who, ["owner", "editor"].includes(w.db.roles.get(who)!), this.unsent, delay)
  }
  unsent!: UnsentSuggestions
  close() {
    this.session?.dispose()
    this.unsent?.dispose()
  }
  text() {
    return this.screen
  }
  async caughtUp() {
    this.see()
  }
  async saved() {
    const { w, who } = this
    return this.call(async () => {
      await w.db.deps(who).rpc("save_live_note", w.keys)
      return (await w.db.deps(who).file(w.keys.project_id, w.keys.file_id))!
    })
  }
  see() {
    this.screen = this.w.text()
    this.session.follow()
  }
  private async call<T>(work: () => Promise<T>): Promise<T> {
    if (Math.random() < this.loss / 2) throw new LiveReviewError("network", "lost request")
    let value: T
    try {
      value = await work()
    } catch (error) {
      const code = (error as { code?: string }).code === "40001" ? "changed" : liveFailure(error).code
      throw new LiveReviewError(
        code === "review" || code === "changed"
          ? "changed"
          : code === "passage" || code === "busy" || code === "access" || code === "off"
            ? code
            : code === "archived"
              ? "access"
              : "invalid",
        `${code}: ${(error as Error).message}`,
      )
    }
    if (Math.random() < this.loss / 2) throw new LiveReviewError("network", "lost reply")
    return value
  }
  private remote(): LiveReviewRemote {
    const { w, who } = this,
      rpc = (name: string, args: object) =>
        this.call(() => w.db.deps(who).rpc(name, { ...w.keys, mutation_id: crypto.randomUUID(), ...args }) as Promise<{ review: ReviewRow; decided: Decided[] }>),
      decide = (body: object) => this.call(() => liveDecision({ ...w.keys, ...body }, w.db.deps(who)) as Promise<{ review: ReviewRow }>)
    return {
      load: (ids) => rpc("get_note_review", { suggestion_ids: ids }),
      save: async (r) =>
        (await rpc("save_note_review", { review_id: r.id, expected_version: r.expected, base_version: r.baseVersion, payload: r.payload })).review,
      rebase: async (r) => (await decide({ action: "rebase_review", review_id: r.id })).review,
      reject: async (r, id) =>
        (await rpc("decide_note_review", { review_id: r.id, expected_version: r.version, decision: "reject", suggestion_id: id })).review,
      accept: async (r, ids, mutation_id) =>
        (await decide({ action: "accept", mutation_id, review_id: r.id, review_version: r.version, suggestion_ids: ids })).review,
      finish: async (r) => r,
    }
  }
  /** Type in the proposed text, as the editors do. */
  suggest(expected: string, insert: string) {
    const { proposed, revision } = this.session.snapshot(),
      from = proposed.indexOf(expected)
    if (from < 0) return null
    const before = new Set(items(this.session.snapshot()).keys())
    this.session.applyPatches(revision, [{ from, to: from + expected.length, expected, insert }])
    return this.session.snapshot().suggestions.find((item) => !before.has(item.id))?.id ?? null
  }
}

test("two commenters suggest while the note is typed in; an editor accepts one and declines one", async () => {
  const w = world(),
    cat = new Person("cat", w),
    dan = new Person("dan", w),
    bob = new Person("bob", w)
  cat.session.start()
  dan.session.start()
  const a = cat.suggest("word3b", "three")!,
    b = dan.suggest("word8b", "eight")!
  await w.add("ada", "word3a", " typed")
  w.db.saveLive()
  cat.see()
  await cat.session.keep()
  await dan.session.keep()
  await cat.session.keep()
  expect(cat.session.snapshot().suggestions.map((item) => item.id)).toEqual([a, b])
  expect(cat.session.snapshot()).toMatchObject({ kept: true, error: null })
  expect(cat.session.snapshot().proposed).toContain("word3a typed and three,")
  await bob.session.keep()
  bob.see()
  await bob.session.accept(a)
  expect(w.text()).toContain("word3a typed and three,")
  const before = w.text()
  await bob.session.reject(b)
  expect(w.text()).toBe(before)
  await dan.session.keep()
  dan.see()
  expect(dan.session.snapshot()).toMatchObject({ suggestions: [], displaced: [], proposed: before })
})
test("words suggested on text that is not saved yet wait, and are stored after the next save", async () => {
  const w = world(),
    cat = new Person("cat", w)
  await w.add("ada", "word2a", " brand new")
  cat.see()
  cat.session.start()
  const id = cat.suggest("brand new", "fresh")!
  await cat.session.keep()
  expect(cat.session.snapshot()).toMatchObject({ kept: false })
  expect([...cat.session.snapshot().waiting]).toEqual([id])
  w.db.saveLive()
  await cat.session.keep()
  expect(cat.session.snapshot().kept).toBe(true)
  expect(w.review().payload.suggestions).toMatchObject([{ id, expected: "brand new", insert: "fresh" }])
})
test("two people on the same words: the second one's stay with them, unsaved, and are told so", async () => {
  const w = world(),
    cat = new Person("cat", w),
    dan = new Person("dan", w)
  cat.suggest("word3b", "three")
  await cat.session.keep()
  const id = dan.suggest("word3b", "drei")!
  dan.suggest("word9b", "nine")
  await dan.session.keep()
  expect(w.review().payload.suggestions.map((item) => item.insert)).toEqual(["three", "nine"])
  expect([...dan.session.snapshot().waiting]).toEqual([id])
  expect(dan.session.snapshot().kept).toBe(false)
  expect(JSON.stringify([dan.session.snapshot().suggestions, dan.session.snapshot().displaced])).toContain("drei")
  await cat.session.reject(w.review().payload.suggestions[0].id)
  await dan.session.keep()
  await dan.session.keep()
  expect(w.review().payload.suggestions.map((item) => item.insert).sort()).toEqual(["drei", "nine"])
  expect(dan.session.snapshot().kept).toBe(true)
})
test("a declined suggestion never comes back; one reworded meanwhile is a new one", async () => {
  const w = world(),
    cat = new Person("cat", w),
    bob = new Person("bob", w)
  const one = cat.suggest("word3b", "three")!
  cat.suggest("word7b", "seven")
  await cat.session.keep()
  await bob.session.keep()
  await bob.session.reject(null)
  cat.suggest("seven", "seven!")
  await cat.session.keep()
  const left = w.review().payload.suggestions
  expect(left).toHaveLength(1)
  expect(left[0].insert).toBe("seven!")
  expect(left[0].id).not.toBe(one)
  expect(cat.session.snapshot().suggestions).toEqual(left)
})
test("the suggestion being typed stays on screen until a pause when its text is changed", async () => {
  const w = world(),
    cat = new Person("cat", w, 5)
  cat.suggest("word3b", "three")
  await w.type("ada", (source, now) => {
    const at = now.indexOf("word3b")
    source.delete(at, 6)
    source.insert(at, "else")
  })
  cat.see()
  expect(cat.session.snapshot().proposed).toContain("three")
  await until(() => cat.session.snapshot().displaced.length > 0)
  expect(cat.session.snapshot().displaced).toMatchObject([{ expected: "word3b", insert: "three" }])
  expect(cat.session.snapshot().proposed).toBe(w.text())
}, 10_000)
test("a commenter who types in someone else's suggestion does not block their own", async () => {
  const w = world(),
    cat = new Person("cat", w),
    dan = new Person("dan", w)
  cat.suggest("word3b", "three")
  await cat.session.keep()
  await dan.session.keep()
  dan.suggest("three", "thr3e")
  dan.suggest("word9b", "nine")
  await dan.session.keep()
  expect(w.review().payload.suggestions.map((item) => item.insert)).toEqual(["three", "nine"])
  expect(dan.session.snapshot().waiting.size).toBe(1)
})
test("someone accepts a suggestion while its author types on: what they type next is a change of the accepted words", async () => {
  for (const [expected, insert] of [
    ["word3b", "three"],
    ["word3b", "word3b and more"],
    ["word3b", ""],
  ])
    for (const late of [true, false]) {
      const w = world(),
        cat = new Person("cat", w, 60_000),
        bob = new Person("bob", w, 60_000),
        id = cat.suggest(expected, insert)!
      await cat.session.keep()
      await bob.session.keep()
      if (insert) cat.suggest(insert === "three" ? "three" : "and more", insert === "three" ? "three small" : "and more small")
      else {
        const { proposed, revision } = cat.session.snapshot(),
          at = proposed.indexOf("word3a and ") + 11
        cat.session.applyPatches(revision, [{ from: at, to: at, expected: "", insert: "small" }])
      }
      await bob.session.accept(id)
      const text = w.text(),
        shown = cat.session.snapshot().proposed
      if (!late) cat.see()
      await cat.session.keep()
      const now = cat.session.snapshot()
      expect(w.text()).toBe(text)
      expect(now.proposed).toBe(shown)
      expect(now.kept).toBe(true)
      expect(now.suggestions).toHaveLength(1)
      expect(now.suggestions[0].id).not.toBe(id)
      expect(now.suggestions[0].expected).toBe(insert.replace("word3b", ""))
      await bob.session.keep()
      await bob.session.accept(null)
      expect(w.text()).toBe(shown)
    }
})
test("suggestions the server never got come back after the tab was closed, once, also on changed text", async () => {
  const w = world(),
    first = new Person("cat", w)
  first.loss = 2
  first.suggest("word3b", "three")
  first.suggest("word9b", "nine")
  await first.session.keep().catch(() => {})
  first.close()
  expect(first.browser.kept.sort()).toEqual(["nine", "three"])
  await w.type("ada", (source, now) => {
    source.insert(0, "New start.\n\n")
    const at = now.indexOf("word9b") + 12
    source.delete(at, 6)
    source.insert(at, "else")
  })
  w.db.saveLive()
  const second = new Person("cat", w, 0, first.browser)
  await wait(5)
  await second.session.keep()
  expect(w.review().payload.suggestions.map((item) => item.insert)).toEqual(["three"])
  expect(second.session.snapshot().displaced).toMatchObject([{ insert: "nine" }])
  expect(second.browser.kept).toEqual(["nine"])
  second.close()
  const third = new Person("cat", w, 0, second.browser)
  await wait(5)
  await third.session.keep()
  expect(w.review().payload.suggestions).toHaveLength(1)
  await third.session.reject(third.session.snapshot().displaced[0].id)
  expect(third.browser.kept).toEqual([])
})
test("words typed after an answer was lost stay, and so does what someone else made of the suggestion meanwhile", async () => {
  for (const crash of [false, true])
    for (const reword of [false, true]) {
      const w = world(),
        cat = new Person("cat", w, 60_000),
        bob = new Person("bob", w, 60_000),
        id = cat.suggest("word3b", "three words")!,
        remote = (cat.session as unknown as { remote: LiveReviewRemote }).remote,
        save = remote.save
      remote.save = async (...input) => {
        await save(...input)
        throw new LiveReviewError("network", "lost reply")
      }
      await cat.session.keep().catch(() => {})
      remote.save = save
      cat.suggest("words", "words more")
      if (reword) {
        await bob.session.keep()
        bob.suggest("three", "3")
        await bob.session.keep()
      }
      if (crash) {
        cat.close()
        cat.open()
        await wait(5)
      }
      await cat.session.keep()
      expect(w.review().payload.suggestions).toMatchObject([{ id, insert: `${reword ? "3" : "three"} words more` }])
      expect(cat.session.snapshot().kept).toBe(true)
      expect(cat.browser.kept).toEqual([])
    }
})
test("a suggestion accepted before its author heard it arrived: what they typed since is a change of the accepted words", async () => {
  for (const crash of [false, true]) {
    const w = world(),
      cat = new Person("cat", w, 60_000),
      bob = new Person("bob", w, 60_000),
      id = cat.suggest("word3b", "three")!,
      remote = (cat.session as unknown as { remote: LiveReviewRemote }).remote,
      save = remote.save
    remote.save = async (...input) => {
      await save(...input)
      throw new LiveReviewError("network", "lost reply")
    }
    await cat.session.keep().catch(() => {})
    remote.save = save
    await bob.session.keep()
    await bob.session.accept(id)
    cat.suggest("three", "three small")
    if (crash) {
      cat.close()
      cat.open()
      await wait(5)
    }
    cat.see()
    await cat.session.keep()
    expect(w.review().payload.suggestions).toMatchObject([{ expected: "three", insert: "three small" }])
    expect(cat.session.snapshot().kept).toBe(true)
  }
})
test("suggestions imported with comments from a file keep their links when others suggest, reword and accept", async () => {
  const w = world(),
    ada = new Person("ada", w, 60_000),
    cat = new Person("cat", w, 60_000),
    text = w.text(),
    at = text.indexOf("word3b"),
    provenance = { label: "plan.docx", annotations: [{ id: "a1", kind: "comment", text: "Shorter?" }] }
  await w.db
    .deps("ada")
    .rpc("save_note_review", {
      ...w.keys,
      review_id: crypto.randomUUID(),
      mutation_id: crypto.randomUUID(),
      expected_version: null,
      base_version: w.db.version,
      payload: { base: text, provenance, suggestions: [{ id: "one", from: at, to: at + 6, expected: "word3b", insert: "three", sourceIds: ["a1"] }] },
    })
  await cat.session.keep()
  cat.suggest("word9b", "nine")
  await cat.session.keep()
  await ada.session.keep()
  ada.suggest("three", "tri")
  await ada.session.keep()
  expect(w.review().payload).toMatchObject({
    provenance,
    suggestions: [{ id: "one", insert: "tri", sourceIds: ["a1"], edited: true }, { insert: "nine" }],
  })
  await ada.session.accept("one")
  expect(w.text()).toContain(" tri,")
  expect(w.review().payload.provenance).toEqual(provenance)
})
test("two open tabs keep their own unsent suggestions; a full browser says so", async () => {
  const w = world(),
    one = new Person("cat", w, 60_000),
    two = new Person("cat", w, 60_000, one.browser)
  one.loss = two.loss = 2
  await wait(5)
  one.suggest("word3b", "three")
  two.suggest("word9b", "nine")
  expect(one.browser.kept.sort()).toEqual(["nine", "three"])
  expect(one.session.snapshot().safe).toBe(true)
  one.close()
  await wait(5)
  const next = new Person("cat", w, 60_000, one.browser)
  await until(() => next.session.snapshot().suggestions.length > 0)
  expect(next.session.snapshot().suggestions.map((item) => item.insert)).toEqual(["three"])
  expect(two.session.snapshot().suggestions.map((item) => item.insert)).toEqual(["nine"])
  one.browser.full = true
  next.suggest("word5b", "five")
  expect(next.session.snapshot()).toMatchObject({ safe: false, kept: false })
  one.browser.full = false
  next.suggest("word7b", "seven")
  expect(next.session.snapshot().safe).toBe(true)
})
test("two people reword one suggestion at once: both changes stay", async () => {
  const w = world(),
    ada = new Person("ada", w),
    bob = new Person("bob", w)
  ada.suggest("word3b", "three small words")
  await ada.session.keep()
  await bob.session.keep()
  ada.suggest("three", "3")
  bob.suggest("words", "terms")
  await ada.session.keep()
  await bob.session.keep()
  await ada.session.keep()
  expect(w.review().payload.suggestions.map((item) => item.insert)).toEqual(["3 small terms"])
  expect(ada.session.snapshot().suggestions).toEqual(bob.session.snapshot().suggestions)
  ada.suggest("small", "tiny")
  bob.suggest("small", "little")
  await ada.session.keep()
  await bob.session.keep()
  expect(w.review().payload.suggestions.map((item) => item.insert)).toEqual(["3 tiny terms"])
  const mine = bob.session.snapshot()
  expect(mine.waiting.size).toBe(1)
  expect(JSON.stringify([mine.suggestions, mine.displaced])).toContain("3 little terms")
})

/** Loses the answer to the next request of one kind, or the request itself, and everything after it. */
function drop(person: Person, name: "accept" | "reject", what: "request" | "reply") {
  const remote = (person.session as unknown as { remote: Record<string, (...input: unknown[]) => Promise<unknown>> }).remote,
    work = remote[name]!
  remote[name] = async (...input) => {
    remote[name] = work
    if (what === "reply") await work(...input)
    person.loss = 2
    throw new LiveReviewError("network", "lost")
  }
}
test("Accept and Decline whose answer was lost are finished after a reload, once", async () => {
  for (const what of ["request", "reply"] as const)
    for (const action of ["accept", "reject"] as const)
      for (const reload of [true, false]) {
        const w = world(),
          cat = new Person("cat", w),
          bob = new Person("bob", w, 5)
        const id = cat.suggest("word3b", "three")!
        await cat.session.keep()
        await bob.session.keep()
        drop(bob, action, what)
        const done = bob.session[action](id).then(
          () => null,
          (error: LiveReviewError) => error.code,
        )
        expect(await done).toBe("network")
        expect([...bob.session.snapshot().deciding]).toEqual([[id, action]])
        expect(bob.session.snapshot()).toMatchObject({ kept: false, safe: true })
        expect(bob.browser.choices).toHaveLength(1)
        await w.add("ada", "word9a", " meanwhile")
        if (reload) bob.open()
        bob.loss = 0
        if (reload) await bob.session.keep()
        else await until(() => bob.session.snapshot().kept)
        bob.see()
        expect(w.text().split("three")).toHaveLength(action === "accept" ? 2 : 1)
        expect(w.text()).toContain("word9a meanwhile")
        expect(w.db.reviews.decisions.map(({ decision, selected }) => [decision, ...selected.map((item) => item.id)])).toEqual([[action, id]])
        expect(bob.session.snapshot()).toMatchObject({ suggestions: [], kept: true, error: null, proposed: w.text() })
        expect(bob.session.snapshot().deciding.size).toBe(0)
        expect(bob.browser.choices).toEqual([])
        bob.close()
        cat.close()
      }
}, 20_000)
test("a choice that waited is dropped, with a word about it, when the suggestion is another one by then", async () => {
  for (const action of ["accept", "reject"] as const)
    for (const meanwhile of ["reworded", "accepted"] as const) {
      const w = world(),
        cat = new Person("cat", w, 60_000),
        ada = new Person("ada", w, 60_000),
        bob = new Person("bob", w, 1)
      const id = cat.suggest("word3b", "three")!
      for (const person of [cat, ada, bob]) await person.session.keep()
      drop(bob, action, "request")
      await bob.session[action](id).catch(() => {})
      if (meanwhile === "accepted") await ada.session.accept(id)
      else {
        cat.suggest("three", "thirty")
        await cat.session.keep()
      }
      bob.open()
      bob.loss = 0
      await bob.session.keep()
      bob.see()
      const { suggestions, deciding, error } = bob.session.snapshot()
      expect(deciding.size).toBe(0)
      expect(suggestions.map(({ insert }) => insert)).toEqual(meanwhile === "accepted" ? [] : ["thirty"])
      expect(w.text().split("three")).toHaveLength(meanwhile === "accepted" ? 2 : 1)
      // Someone else accepted the same words: that is what this person wanted too.
      expect(error === null).toBe(action === "accept" && meanwhile === "accepted")
      expect(w.db.reviews.decisions).toHaveLength(meanwhile === "accepted" ? 1 : 0)
    }
})
test("a suggestion that never arrived and was taken back offline is not stored later", async () => {
  const w = world(),
    cat = new Person("cat", w, 60_000)
  cat.loss = 2
  const id = cat.suggest("word3b", "three")!
  await cat.session.keep().catch(() => {})
  await cat.session.reject(id).catch(() => {})
  cat.open()
  cat.loss = 0
  await cat.session.keep()
  expect(w.db.reviews.records.size).toBe(0)
  expect(cat.session.snapshot()).toMatchObject({ suggestions: [], kept: true })
  expect(cat.browser.choices).toEqual([])
})
test("words typed in a suggestion after it was sent without an answer are not taken for the ones that arrived", async () => {
  for (const decline of [true, false]) {
    const w = world(),
      cat = new Person("cat", w, 60_000),
      ada = new Person("ada", w, 60_000)
    const remote = (cat.session as unknown as { remote: LiveReviewRemote }).remote,
      save = remote.save.bind(remote)
    const id = cat.suggest("word3b", "three")!
    remote.save = async (...input) => {
      await save(...input)
      throw new LiveReviewError("network", "lost")
    }
    await cat.session.keep().catch(() => {})
    // Never arrives, but this browser cannot know.
    remote.save = async () => {
      throw new LiveReviewError("network", "lost")
    }
    if (decline) {
      await ada.session.keep()
      await ada.session.reject(id)
    }
    cat.suggest("three", "thirty three")
    await cat.session.keep().catch(() => {})
    cat.open()
    await cat.session.keep()
    expect(cat.session.snapshot()).toMatchObject({ kept: true, error: null })
    expect(w.review().payload.suggestions.map(({ insert }) => insert)).toEqual(["thirty three"])
  }
})
const remoteOf = (person: Person) => (person.session as unknown as { remote: LiveReviewRemote }).remote
test("words typed while a request is on its way are a change of the words they were typed in, not of newer ones in its answer", async () => {
  const w = world(),
    ada = new Person("ada", w, 60_000),
    bob = new Person("bob", w, 60_000)
  bob.suggest("word3b", "three small words")
  await bob.session.keep()
  await ada.session.keep()
  bob.suggest("words", "terms")
  await bob.session.keep()
  // Ada stores something else. She still sees Bob's first words when she types, and his new ones come with the answer.
  const remote = remoteOf(ada),
    save = remote.save.bind(remote)
  remote.save = async (...input) => {
    remote.save = save
    const review = await save(...input)
    ada.suggest("three", "3")
    return review
  }
  ada.suggest("word9b", "nine")
  await ada.session.keep()
  expect(ada.session.snapshot().kept).toBe(false)
  await ada.session.keep()
  expect(w.review().payload.suggestions.map(({ insert }) => insert)).toEqual(["3 small terms", "nine"])
  expect(ada.session.snapshot().kept).toBe(true)
})
test("a suggestion typed over while a request is on its way does not take someone's newer words in it along", async () => {
  const w = world(),
    ada = new Person("ada", w, 60_000),
    bob = new Person("bob", w, 60_000)
  bob.suggest("word3b", "three")
  await bob.session.keep()
  await ada.session.keep()
  bob.suggest("three", "three and a half")
  await bob.session.keep()
  const remote = remoteOf(ada),
    save = remote.save.bind(remote)
  remote.save = async (...input) => {
    remote.save = save
    const review = await save(...input)
    // Back to the note's own words: her copy has no such suggestion now.
    ada.suggest("three", "word3b")
    return review
  }
  ada.suggest("word9b", "nine")
  await ada.session.keep()
  await ada.session.keep()
  expect(w.review().payload.suggestions.map(({ insert }) => insert)).toEqual(["three and a half", "nine"])
  expect(ada.session.snapshot().suggestions).toEqual(w.review().payload.suggestions)
})
test("words typed while the note is saved for them are remembered as sent", async () => {
  const w = world(),
    cat = new Person("cat", w, 60_000),
    ada = new Person("ada", w, 60_000)
  // The first suggestion of a note needs a saved version first. Cat goes on typing meanwhile.
  const saved = cat.saved.bind(cat)
  cat.saved = async () => {
    cat.saved = saved
    const version = await saved()
    cat.suggest("word5b", "five")
    return version
  }
  const remote = remoteOf(cat),
    save = remote.save.bind(remote)
  remote.save = async (...input) => {
    remote.save = save
    await save(...input)
    throw new LiveReviewError("network", "lost")
  }
  cat.suggest("word3b", "three")
  await cat.session.keep().catch(() => {})
  cat.suggest("five", "5")
  // Someone else is there first, so the next request is refused and looks again.
  remote.save = async (...input) => {
    remote.save = save
    await ada.session.keep()
    ada.suggest("word9b", "nine")
    await ada.session.keep()
    return save(...input)
  }
  await cat.session.keep()
  expect(w.review().payload.suggestions.map(({ insert }) => insert)).toEqual(["three", "5", "nine"])
})
test("what a tab takes over from a closed one stays in the browser when someone types before it is on screen", async () => {
  const browser = new Browser(),
    entry = (insert: string): Unsent => ({ item: { id: insert, expected: "", insert, before: "", after: "" } }),
    open = () => new UnsentSuggestions("scope", "file", browser.storage, browser.locks)
  const old = open()
  old.put({ suggestions: [entry("before")], choices: [] })
  old.dispose()
  const request = browser.locks.request.bind(browser.locks) as (...input: unknown[]) => Promise<unknown>
  let next: UnsentSuggestions | null = null
  const locks = {
    request: async (...input: unknown[]) => {
      const result = await request(...input)
      next?.put({ suggestions: [entry("typed")], choices: [] })
      return result
    },
  } as unknown as LockManager
  next = new UnsentSuggestions("scope", "file", browser.storage, locks)
  const taken = await next.take()
  expect(taken.suggestions.map(({ item }) => item.insert)).toEqual(["before"])
  expect(browser.kept.sort()).toEqual(["before", "typed"])
  // On screen from here on, so the next list has all of it.
  next.put({ suggestions: [entry("typed")], choices: [] })
  expect(browser.kept).toEqual(["typed"])
})
test("what someone types is stored when they pause, and not each time the project changes meanwhile", async () => {
  const w = world(),
    // Their pause does not come during this test.
    cat = new Person("cat", w, 60_000),
    bob = new Person("bob", w)
  const id = cat.suggest("word3a", "word3a, she says")!
  await cat.session.keep()
  await bob.session.keep()
  await bob.session.accept(id)
  const saves = w.review().version
  // Every change makes everyone look again. A save now would be the next one, and so on for as long as she types.
  let typed = "she says"
  for (const letter of " a lot") {
    cat.suggest(typed, typed + letter)
    typed += letter
    cat.see()
    await cat.session.look()
  }
  await w.add("bob", "word5a", " and more")
  cat.see()
  cat.suggest(typed, `${typed}.`)
  await cat.session.look()
  expect(w.review().version).toBe(saves)
  expect(cat.session.snapshot()).toMatchObject({ kept: false, safe: true })
  expect(cat.session.snapshot().proposed).toContain("word3a, she says a lot.")
  expect(cat.session.snapshot().proposed).toContain("word5a and more")
  // What others suggest is on her screen all the same.
  bob.see()
  bob.suggest("word7a", "word7a, he says")
  await bob.session.keep()
  await cat.session.look()
  expect(cat.session.snapshot().proposed).toContain("word7a, he says")
  await cat.session.keep()
  await bob.session.look()
  expect(cat.session.snapshot().kept).toBe(true)
  expect(bob.session.snapshot().suggestions.map(({ insert }) => insert)).toEqual([expect.stringContaining("a lot."), expect.stringContaining("he says")])
})

test("what was not sent of the suggestions on a deleted note goes on in the note that is recovered", async () => {
  const browser = new Browser(),
    entry = (insert: string): Unsent => ({ item: { id: insert, expected: "", insert, before: "", after: "" } }),
    open = (file: string) => new UnsentSuggestions("scope", file, browser.storage, browser.locks)
  const old = open("file"),
    beside = open("another")
  old.put({ suggestions: [entry("mine")], choices: [] })
  beside.put({ suggestions: [entry("elsewhere")], choices: [] })
  old.dispose()
  carryUnsent("scope", "file", "recovered", browser.storage)
  expect(unsentHere("scope", "file", browser.storage)).toBe(false)
  expect((await open("recovered").take()).suggestions.map(({ item }) => item.insert)).toEqual(["mine"])
  // Another note's stay with it.
  beside.dispose()
  expect((await open("another").take()).suggestions.map(({ item }) => item.insert)).toEqual(["elsewhere"])
})
test("words typed in a suggestion while the review loads are a change of the accepted words when it was accepted", async () => {
  const w = world(),
    ada = new Person("ada", w, 60_000),
    cat = new Person("cat", w, 60_000)
  cat.suggest("word3b", "word3b and more")
  await cat.session.keep()
  await ada.session.keep()
  await ada.session.accept(null)
  // The server is not asked about it: nothing of it was changed here when the question left.
  const remote = remoteOf(cat),
    load = remote.load.bind(remote)
  remote.load = async (ids) => {
    remote.load = load
    const answer = await load(ids)
    cat.suggest("and more", "and much more")
    return answer
  }
  await cat.session.keep()
  await ada.session.keep()
  expect(w.review().payload.suggestions).toHaveLength(1)
  await ada.session.accept(null)
  expect(w.text().match(/word3b[^,]*/)![0]).toBe("word3b and much more")
})
test("words that arrived without an answer are not suggested again when someone wrote more around them", async () => {
  for (const then of ["pending", "accept", "reject"] as const) {
    const w = world(),
      cat = new Person("cat", w, 60_000),
      ada = new Person("ada", w, 60_000)
    cat.suggest("word3b", "word3b and more")
    await cat.session.keep()
    const remote = remoteOf(cat),
      save = remote.save.bind(remote)
    remote.save = async (...input) => {
      remote.save = save
      await save(...input)
      throw new LiveReviewError("network", "lost")
    }
    cat.suggest("and more", "and much more")
    await cat.session.keep().catch(() => {})
    await ada.session.keep()
    // Another range too: Ada replaces the word that Cat's words were put after.
    ada.suggest("word3b and much more", "three and much more, or less")
    await ada.session.keep()
    if (then !== "pending") await ada.session[then](null)
    await cat.session.keep()
    expect(cat.session.snapshot().kept).toBe(true)
    expect(w.review().payload.suggestions.map(({ insert }) => insert)).toEqual(then === "pending" ? ["three and much more, or less"] : [])
    expect(items(cat.session.snapshot()).size).toBe(then === "pending" ? 1 : 0)
  }
})

/** Cam's suggestion and Ben's change beside it or around it, made while Ben hears nothing. */
const BESIDE = [
  ["the word before an addition", "apple", "apple cherry", "apple", "quince", "One quince cherry is here."],
  ["the word after an addition", " is here", " cherry is here", "is", "was", "One apple cherry was here."],
  ["two words before an addition", "apple", "apple cherry", "One apple", "Some quince", "Some quince cherry is here."],
  ["the end of a replacement", "apple", "cherry", "cherry", "cherry melon", "One cherry melon is here."],
  ["a word beside a deletion", "apple ", "", "is", "was", "One was here."],
  ["a replacement taken back half", "apple", "cherry", "cherry", "applry", "One applry is here."],
] as const
const FRUIT = "One apple is here.\n\nTwo pears are here.\n"
test("words changed next to a suggestion that is then accepted: accepting both gives the text its author saw", async () => {
  for (const [name, from, to, own, instead, wanted] of BESIDE)
    for (const late of [true, false])
      for (const reload of [false, true]) {
        const w = world(FRUIT),
          cam = new Person("cat", w, 60_000),
          ben = new Person("bob", w, 60_000),
          ann = new Person("ada", w, 60_000)
        const id = cam.suggest(from, to)!
        for (const person of [cam, ben, ann]) await person.session.keep()
        ben.suggest(own, instead)
        const shown = ben.session.snapshot().proposed
        await ann.session.accept(id)
        if (!late) ben.see()
        if (reload) {
          ben.open()
          await wait(5)
        }
        await ben.session.keep()
        expect([name, ben.session.snapshot().proposed]).toEqual([name, shown])
        await ann.session.keep()
        await ann.session.accept(null)
        expect([name, w.text().split("\n")[0]]).toEqual([name, wanted])
      }
})
test("a change beside an accepted suggestion is set aside when its text is another one by then, and never glued on", async () => {
  const w = world(FRUIT),
    cam = new Person("cat", w, 60_000),
    ben = new Person("bob", w, 60_000),
    ann = new Person("ada", w, 60_000)
  const id = cam.suggest("apple", "apple cherry")!
  for (const person of [cam, ben, ann]) await person.session.keep()
  ben.suggest("One apple", "Some quince")
  await ann.session.accept(id)
  await w.type("ada", (source, now) => source.delete(now.indexOf("apple"), 6))
  w.db.saveLive()
  ann.see()
  const text = w.text()
  await ben.session.keep()
  expect(ben.session.snapshot()).toMatchObject({ suggestions: [], proposed: text, displaced: [{ expected: "One apple cherry", insert: "Some quince cherry" }] })
  await ann.session.keep()
  expect(ann.session.snapshot().suggestions).toEqual([])
})
test("a change around an accepted suggestion is not put beside it when someone typed between them", async () => {
  const w = world(FRUIT),
    cam = new Person("cat", w, 60_000),
    ben = new Person("bob", w, 60_000),
    ann = new Person("ada", w, 60_000)
  const id = cam.suggest("apple", "apple cherry")!
  for (const person of [cam, ben, ann]) await person.session.keep()
  ben.suggest("apple", "quince")
  await ann.session.accept(id)
  await w.add("ada", "apple", " typed")
  await ben.session.keep()
  await ann.session.keep()
  await ann.session.accept(null)
  expect(w.text().split("\n")[0]).toBe("One apple typed cherry is here.")
  expect(ben.session.snapshot().displaced).toMatchObject([{ expected: "apple cherry", insert: "quince cherry" }])
})
test("someone's words that another person's suggestion took in are in the note once when both are accepted", async () => {
  for (const reload of [false, true])
    for (const who of ["dan", "bob"]) {
      const w = world(FRUIT),
        cam = new Person("cat", w, 60_000),
        dan = new Person(who, w, 60_000),
        ann = new Person("ada", w, 60_000)
      const id = cam.suggest("apple", "apple cherry")!
      await cam.session.keep()
      for (const person of [dan, ann]) await person.session.keep()
      // His own suggestion begins before Cam's, so it keeps its name and takes Cam's words in.
      dan.suggest("One", "Some")
      dan.suggest("Some apple cherry", "Some quince cherry")
      await ann.session.accept(id)
      if (reload) {
        dan.open()
        await wait(5)
      }
      await dan.session.keep()
      expect(dan.session.snapshot().proposed.split("\n")[0]).toBe("Some quince cherry is here.")
      await ann.session.keep()
      await ann.session.accept(null)
      expect([who, reload, w.text().split("\n")[0]]).toEqual([who, reload, "Some quince cherry is here."])
    }
})
test("two people reword one suggestion differently: when one is accepted, the other's is a change of it", async () => {
  const w = world(FRUIT),
    ann = new Person("ada", w, 60_000),
    ben = new Person("bob", w, 60_000)
  const id = ann.suggest("apple", "apple cherry pie")!
  await ann.session.keep()
  await ben.session.keep()
  ann.suggest("cherry", "plum")
  ben.suggest("cherry", "melon")
  await ann.session.keep()
  await ben.session.keep()
  expect(ben.session.snapshot().waiting.size).toBe(1)
  await ann.session.accept(id)
  await ben.session.keep()
  await ann.session.keep()
  expect(w.text().split("\n")[0]).toBe("One apple plum pie is here.")
  await ann.session.accept(null)
  expect(w.text().split("\n")[0]).toBe("One apple melon pie is here.")
})
test("someone who may no longer suggest still sees everyone's suggestions, and keeps their own unsent ones", async () => {
  for (const change of [(w: World) => w.db.roles.set("cat", "viewer"), (w: World) => (w.db.archived = true)]) {
    const w = world(),
      cat = new Person("cat", w),
      dan = new Person("dan", w),
      seen = () => cat.session.snapshot().suggestions.map((item) => item.insert)
    cat.suggest("word3b", "three")
    await cat.session.keep()
    dan.suggest("word5b", "five")
    await dan.session.keep()
    const own = cat.suggest("word8b", "eight")!
    change(w)
    // The tab that stays open, and one opened after a reload.
    for (let turn = 0; turn < 2; turn++) {
      await expect(cat.session.keep()).rejects.toMatchObject({ code: "access" })
      expect(seen()).toEqual(["three", "five", "eight"])
      expect(cat.session.snapshot()).toMatchObject({ kept: false, safe: true })
      expect([...cat.session.snapshot().waiting]).toEqual([own])
      expect(cat.session.snapshot().error).toMatch(/access|archived/)
      expect(cat.browser.kept).toEqual(["eight"])
      cat.open()
    }
    // What others do goes on arriving.
    w.db.archived = false
    const bob = new Person("bob", w)
    bob.suggest("word9b", "nine")
    await bob.session.keep()
    if (w.db.roles.get("cat") === "viewer") await expect(cat.session.keep()).rejects.toMatchObject({ code: "access" })
    else await cat.session.keep()
    expect(seen()).toEqual(["three", "five", "eight", "nine"])
  }
})
test("accepting while live editing is off says so, and not that the person lost their access", async () => {
  const w = world(),
    ada = new Person("ada", w),
    deps = w.db.deps("ada")
  const id = ada.suggest("word3b", "three")!
  await ada.session.keep()
  w.db.enabled = false
  const failed = await liveDecision({ ...w.keys, action: "accept", mutation_id: crypto.randomUUID(), review_id: w.review().id, review_version: w.review().version, suggestion_ids: [id] }, deps).catch(liveFailure)
  const remote = new SupabaseLiveReviewRemote({} as never, {
    decide: () => Promise.reject(new LiveRemoteError((failed as { code: "off" }).code, "")),
  })
  await expect(remote.accept(w.review() as never, [id], crypto.randomUUID())).rejects.toMatchObject({ code: "off", message: expect.stringContaining("Live editing is off") })
  await expect(ada.session.accept(id)).rejects.toMatchObject({ code: "off" })
  expect(ada.session.snapshot().suggestions.map((item) => item.id)).toEqual([id])
})
test("one suggestion more than a note holds waits, while others' are still seen and decided", async () => {
  const w = world(Array.from({ length: 260 }, (_, n) => `Row ${n}.\n`).join("\n")),
    cat = new Person("cat", w),
    ada = new Person("ada", w)
  for (let n = 0; n < 256; n++) cat.suggest(`Row ${n}.`, `Line ${n}.`)
  await cat.session.keep()
  expect(w.review().payload.suggestions).toHaveLength(256)
  const mine = ada.suggest("Row 258.", "Mine.")!
  // The tab that stays open, and one opened after a reload.
  for (let turn = 0; turn < 2; turn++) {
    await ada.session.keep()
    expect(ada.session.snapshot().suggestions).toHaveLength(257)
    expect([...ada.session.snapshot().waiting]).toEqual([mine])
    expect(ada.session.snapshot()).toMatchObject({ kept: false, safe: true, error: null })
    if (!turn) ada.open()
  }
  expect(w.review().payload.suggestions).toHaveLength(256)
  await ada.session.accept(ada.session.snapshot().suggestions[0]!.id)
  expect(w.text()).toStartWith("Line 0.\n")
  await ada.session.keep()
  expect(w.review().payload.suggestions.map(({ id }) => id)).toContain(mine)
  expect(ada.session.snapshot().kept).toBe(true)
}, 60_000)
test("suggestions that this device refuses to send are refused in a sentence", async () => {
  const w = world(),
    cat = new Person("cat", w),
    many = Array.from({ length: 257 }, (_, n) => ({ id: `${n}`, from: n * 2, to: n * 2, expected: "", insert: "x" }))
  cat.suggest("word3b", "three")
  await cat.session.keep()
  const remote = new SupabaseLiveReviewRemote({ saveAs: async (_id: string, _expected: number, _version: number, payload: unknown) => checkedReview(payload) } as never, {} as never)
  await expect(remote.save({ id: w.review().id, expected: 1, baseVersion: 1, payload: { base: BASE, suggestions: many } })).rejects.toMatchObject({
    code: "invalid",
    message: "A note holds at most 256 suggestions.",
  })
})
test("a suggestion behind words of one's own private draft keeps its place when both are in the note", async () => {
  const w = world("First paragraph.\n\nSecond paragraph.\n"),
    ada = new Person("ada", w)
  // Only on her screen until she saves.
  ada.screen = "First paragraph.\n\nSecond paragraph. private tail\n"
  ada.session.start()
  const at = ada.session.snapshot().proposed.indexOf(" private tail") + " private tail".length
  ada.session.applyPatches(ada.session.snapshot().revision, [{ from: at, to: at, expected: "", insert: " and suggested" }])
  const [{ id }] = ada.session.snapshot().suggestions
  await ada.session.keep()
  expect([...ada.session.snapshot().waiting]).toEqual([id])
  expect(ada.session.snapshot().proposed).toBe("First paragraph.\n\nSecond paragraph. private tail and suggested\n")
  await w.add("ada", "Second paragraph.", " private tail")
  w.db.saveLive()
  await ada.session.keep()
  expect(ada.session.snapshot()).toMatchObject({ kept: true })
  await ada.session.accept(id)
  expect(w.text()).toBe("First paragraph.\n\nSecond paragraph. private tail and suggested\n")
})
test("a commenter's words in someone else's suggestion are told apart, and can be taken back", async () => {
  const w = world(),
    cat = new Person("cat", w),
    dan = new Person("dan", w),
    // Where dan types, what is his there, and what cat's look like on his screen.
    cases: [string, string, { expected: string; insert: string }][] = [
      [" alpha omega", " alpha omega MINE", { expected: "", insert: " MINE" }],
      ["alpha omega", "alpha MINE omega", { expected: "", insert: "MINE " }],
      ["omega", "OMEGA", { expected: "omega", insert: "OMEGA" }],
      ["word3a alpha omega and", "all of this and", { expected: "word3a alpha omega", insert: "all of this" }],
    ]
  cat.suggest("word3a", "word3a alpha omega")
  await cat.session.keep()
  const [stored] = w.review().payload.suggestions
  await dan.session.keep()
  const before = dan.session.snapshot().proposed
  for (const [expected, insert, change] of cases) {
    dan.suggest(expected, insert)
    // At once, after the server was asked, and after a reload.
    for (let turn = 0; turn < 3; turn++) {
      expect(dan.session.snapshot().inOthers).toMatchObject([{ of: [{ id: stored!.id, insert: " alpha omega" }], change }])
      if (turn === 1) dan.open()
      await dan.session.keep()
    }
    expect(w.review().payload.suggestions).toEqual([stored!])
    const { proposed } = dan.session.snapshot()
    dan.session.restore(dan.session.snapshot().inOthers[0]!.id)
    expect(dan.session.snapshot()).toMatchObject({ inOthers: [], proposed: before, kept: true })
    expect(dan.browser.kept).toEqual([])
    await dan.session.keep()
    expect(dan.session.snapshot()).toMatchObject({ proposed: before, kept: true })
    expect(proposed).not.toBe(before)
  }
  // Her words cannot be taken out by him: they come back.
  dan.suggest(" alpha omega", "")
  await dan.session.keep()
  expect(dan.session.snapshot()).toMatchObject({ inOthers: [], proposed: before, kept: true })
  // Someone who can edit rewords hers for everyone: nothing is told apart.
  const bob = new Person("bob", w)
  await bob.session.keep()
  bob.suggest("omega", "OMEGA")
  expect(bob.session.snapshot().inOthers).toEqual([])
  await bob.session.keep()
  await dan.session.keep()
  expect(dan.session.snapshot()).toMatchObject({ inOthers: [], kept: true })
  expect(dan.session.snapshot().proposed).toContain("alpha OMEGA")
})
test("what a tab did not send is known without its code, for that note and that account alone", async () => {
  const w = world(),
    cat = new Person("cat", w),
    here = (scope: string, file: string) => unsentHere(scope, file, cat.browser.storage)
  expect(here("scope of cat", w.db.fileId)).toBe(false)
  cat.suggest("word3b", "three")
  cat.close()
  expect(here("scope of cat", w.db.fileId)).toBe(true)
  expect([here("scope of dan", w.db.fileId), here("scope of cat", "another"), here("scope of ca", w.db.fileId)]).toEqual([false, false, false])
  cat.open()
  await cat.session.keep()
  await until(() => !here("scope of cat", w.db.fileId))
  expect(here("scope of cat", w.db.fileId)).toBe(false)
})


test("an unsent insertion returns at the same gap after reopening the note", async () => {
  const w = world()
  const author = new Person("cat", w, 60_000)
  const { proposed, revision } = author.session.snapshot()
  const at = proposed.indexOf("word3b")
  author.session.applyPatches(revision, [{ from: at, to: at, expected: "", insert: "fresh " }])
  author.close()
  expect(author.browser.kept).toEqual(["fresh "])
  const reopened = new Person("cat", w, 60_000, author.browser)
  await wait(5)
  await reopened.session.keep()
  expect(reopened.session.snapshot().proposed).toBe(proposed.replace("word3b", "fresh word3b"))
  expect(w.review().payload.suggestions[0]).toMatchObject({ from: at, to: at, insert: "fresh " })
  reopened.close()
})

test("typing after an accepted deletion never changes an identical amount in another section", async () => {
  const line = (amount: string) => "Annual premium price $" + amount + " billed in monthly instalments."
  const w = world("## First\n" + line("102") + "\n\n## Second\n" + line("10"))
  const author = new Person("cat", w, 60_000)
  const editor = new Person("bob", w, 60_000)
  const id = author.suggest("102", "10")!
  await author.session.keep()
  await editor.session.keep()
  author.suggest("10", "105")
  await editor.session.accept(id)
  await w.type("ada", (source, now) => {
    const at = now.indexOf("10")
    source.delete(at, 2)
    source.insert(at, "20")
  })
  w.db.saveLive()
  author.see()
  await author.session.keep()
  const current = author.session.snapshot()
  expect(current.proposed).toBe(w.text())
  expect(current.displaced.map(s => s.insert)).toContain("5")
})

test("a local insertion waiting beside another proposal returns when that proposal is declined", async () => {
  const w = world()
  const author = new Person("cat", w, 60_000)
  const other = new Person("dan", w, 60_000)
  const editor = new Person("bob", w, 60_000)
  const id = other.suggest("word3b", "three")!
  await other.session.keep()
  author.suggest("word3b", "word3b more")
  await author.session.keep()
  expect(author.session.snapshot().displaced.map(item => item.insert)).toContain(" more")
  await editor.session.keep()
  await editor.session.reject(id)
  await author.session.keep()
  await author.session.keep()
  expect(author.session.snapshot().proposed).toBe(w.text().replace("word3b", "word3b more"))
  expect(w.review().payload.suggestions.map(item => item.insert)).toEqual([" more"])
  author.close()
  other.close()
  editor.close()
})
