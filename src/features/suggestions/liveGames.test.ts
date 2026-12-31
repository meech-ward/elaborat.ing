import { expect, test } from "bun:test"
import type { SupabaseClient } from "@supabase/supabase-js"
import { FakeLiveNotes, type Version } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { liveRequest } from "../../../supabase/functions/_shared/liveNotes"
import { LiveJournal, type LiveDatabase } from "../collaboration/journal"
import { LiveRemoteError, LiveSession } from "../collaboration/session"
import { testDatabase, testRemote } from "../collaboration/testing"
import { withoutPlace, type Displaced, type Suggestion } from "../../../shared/suggestion-placement"
import { textChanges } from "../../../shared/text-merge"
import { items } from "./liveReview"
import { liveReviewSource, SupabaseLiveReviewRemote } from "./liveRemote"
import { LiveReviewError, LiveReviewSession } from "./liveSession"
import { SupabaseReviewRemote } from "./remote"
import { proposedSource } from "./review"
import { UnsentSuggestions } from "./unsent"

// Several people in one live note, through everything a page uses: the journal,
// the live session, the review session with what it keeps in the browser, the
// app's clients and the function's own code. Only the database is a stand-in.

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const random = (below: number) => Math.floor(Math.random() * below)
const PEOPLE = { ada: "owner", bob: "editor", cat: "commenter", dan: "commenter" } as const
type Name = keyof typeof PEOPLE
const never = () => new Promise<never>(() => {})
const noteOf = (paragraphs: number) => Array.from({ length: paragraphs }, (_, n) => `Paragraph ${n} says word${n}a and word${n}b, then word${n}c.\n`).join("\n")

/** What a browser keeps when its page is gone. */
class Browser {
  private readonly map = new Map<string, string>()
  private readonly held = new Map<string, Promise<unknown>>()
  readonly storage = Object.defineProperty(
    {
      getItem: (key: string) => this.map.get(key) ?? null,
      setItem: (key: string, value: string) => void this.map.set(key, value),
      removeItem: (key: string) => void this.map.delete(key),
      key: (n: number) => [...this.map.keys()][n] ?? null,
    },
    "length",
    { get: () => this.map.size },
  ) as unknown as Storage
  /** The locks of one page: the browser takes them all back when it is gone. */
  page(): LockManager & { gone(): void } {
    const mine = new Set<string>()
    const request = async (name: string, options: unknown, work?: (lock: unknown) => unknown) => {
      const run = work ?? (options as (lock: unknown) => unknown)
      if (this.held.has(name)) return run(null)
      const running = Promise.resolve(run({ name })).finally(() => {
        if (mine.delete(name)) this.held.delete(name)
      })
      mine.add(name)
      this.held.set(name, running)
      return running
    }
    const gone = () => {
      for (const name of mine) this.held.delete(name)
      mine.clear()
    }
    return { request, gone } as unknown as LockManager & { gone(): void }
  }
  get empty() {
    return this.map.size === 0
  }
}

class Page {
  live!: LiveSession
  review!: LiveReviewSession
  online = true
  private power = { on: true }
  private locks!: ReturnType<Browser["page"]>
  constructor(
    readonly db: FakeLiveNotes,
    readonly name: Name,
    readonly user: string,
    private readonly disk: LiveDatabase,
    private readonly loss: () => number,
    private readonly browser = new Browser(),
  ) {}
  get edits() {
    return this.name === "ada" || this.name === "bob"
  }
  private readonly lost = () => (!this.online ? "request" : Math.random() < this.loss() ? (random(2) ? "request" : "reply") : null)
  async open() {
    const { db, user } = this,
      power = (this.power = { on: true }),
      remote = testRemote(db, user, { lost: this.lost }, power),
      deps = db.deps(user)
    // PostgREST and its client, as the app sees them.
    const rpc = (name: string, args: Record<string, unknown>) => {
      const call = async () => {
        if (!power.on) return never()
        const lost = this.lost(),
          gone = { data: null, error: { code: "", message: "Failed to fetch" }, status: 0 }
        if (lost === "request") return gone
        const answer = await deps.rpc(name, args).then(
          (data) => ({ data, error: null, status: 200 }),
          (error: { code: string; message: string }) => {
            if (!error.code) throw error
            return { data: null, error, status: 400 }
          },
        )
        return !power.on ? never() : lost ? gone : answer
      }
      return Object.assign(call(), {
        setHeader() {
          return this
        },
      })
    }
    const auth = { getSession: async () => ({ data: { session: { user: { id: user }, access_token: "token" } }, error: null }) }
    const client = { rpc, auth } as unknown as Pick<SupabaseClient, "auth" | "rpc">
    this.locks = this.browser.page()
    this.live = await LiveSession.open(remote, new LiveJournal(this.disk, this.name), { version: db.version, content: db.content! })
    this.review = new LiveReviewSession(
      new SupabaseLiveReviewRemote(new SupabaseReviewRemote(client, { userId: user, projectId: db.projectId, fileId: db.fileId, baseVersion: 1 }), remote),
      liveReviewSource(this.live, remote),
      user,
      this.edits,
      new UnsentSuggestions(user, db.fileId, this.browser.storage, this.locks),
      1,
    )
    const { review, live } = this
    live.onText(() => review.follow())
  }
  /** The page is gone at once: nothing it was doing goes on, and nothing asks it. */
  crash() {
    this.power.on = false
    this.locks.gone()
    this.review.dispose()
  }
  get left() {
    return this.browser.empty
  }
}

async function game(speed: number, paragraphs: number) {
  const db = new FakeLiveNotes(noteOf(paragraphs))
  const anyWord = () => `word${random(paragraphs)}${"abc"[random(3)]}`
  let now = Date.UTC(2026, 0, 5, 12)
  db.now = () => now
  const ids = Object.fromEntries(Object.keys(PEOPLE).map((name) => [name, crypto.randomUUID()])) as Record<Name, string>
  for (const [name, role] of Object.entries(PEOPLE)) db.roles.set(ids[name as Name], role)
  let calm = false
  db.between = () => wait(Math.random() * speed)
  const pages = (Object.keys(PEOPLE) as Name[]).map((name) => new Page(db, name, ids[name], testDatabase(), () => (calm ? 0 : 0.12)))
  for (const page of pages) await page.open()
  let n = 0
  const total = { typed: 0, suggested: 0, accepted: 0, declined: 0, crashes: 0, offline: 0, versions: 0, edits: 0, twice: 0 }
  /** Whose hand each word came from. */
  const typed = new Map<string, string>(),
    suggested = new Map<string, Page>(),
    byAgent = new Map<string, string>(),
    /** Taken away by someone who may have been the only one to hold it. */
    dropped = new Set<string>()
  const tokens = (text: string): string[] => text.match(/suggested\d+q/g) ?? []
  /**
   * The words a suggestion would add. A word beside one that starts the same is
   * stored as the shortest insertion, "2q suggested" inside "suggested1q", so
   * they are looked for in the text around it, before and after.
   */
  const between = (item: Suggestion | Displaced, base: string, from: "expected" | "insert", to: "expected" | "insert") => {
    const { before, after } = "before" in item ? item : withoutPlace(base, item),
      had = tokens(before + item[from] + after)
    return tokens(before + item[to] + after).filter((token) => {
      const at = had.indexOf(token)
      if (at >= 0) had.splice(at, 1)
      return at < 0
    })
  }
  const adds = (item: Suggestion | Displaced, base: string) => between(item, base, "expected", "insert")
  const settle = async (work: Promise<unknown>) => {
    try {
      await work
    } catch (error) {
      if (!(error instanceof LiveReviewError || error instanceof LiveRemoteError)) throw error
      if (error.code === "invalid") throw error
    }
  }
  const play = async (page: Page) => {
    for (let step = 0; step < 24; step++) {
      const { live, review } = page,
        kind = random(20),
        at = anyWord()
      let work: Promise<unknown> = Promise.resolve()
      if (page.edits && kind < 7) {
        const from = live.text().indexOf(at),
          token = `typed${n++}q`
        if (from >= 0) {
          // After a word, or over it.
          const over = random(3) === 0
          live.change([{ from: over ? from : from + at.length, to: from + at.length, insert: over ? `${at.toUpperCase()} ${token}` : ` ${token}` }])
          typed.set(token, page.user)
          await live.persist()
          total.typed++
        }
        if (random(2)) work = live.send()
      } else if (kind < 12) {
        const { proposed, revision, suggestions } = review.snapshot(),
          token = `suggested${n++}q`,
          near = suggestions[random(suggestions.length * 2 || 1)]
        let from = proposed.indexOf(at),
          expected = at,
          insert = random(2) ? `${at} ${token}` : token
        if (near) {
          // Beside a pending suggestion or around it, also someone else's: some of the words there. Never "says":
          // its "s" would stay for the new word, and what someone types there at that moment would split that.
          const start = suggestions.reduce((sum, { from, to, insert }) => (from < near.from ? sum + insert.length - (to - from) : sum), near.from),
            words = [...proposed.matchAll(/\w+/g)].filter(({ index, 0: word }) => word !== "says" && index + word.length >= start - 3 && index <= start + near.insert.length + 3),
            first = random(words.length),
            last = Math.min(words.length - 1, first + random(3))
          if (words.length) {
            from = words[first]!.index
            expected = proposed.slice(from, words[last]!.index + words[last]![0].length)
            // Words that someone wrote stay in it.
            insert = expected.replace(/\b(?!suggested|typed)\w+/, token)
            if (insert === expected) insert += ` ${token}`
          }
        }
        if (from >= 0) {
          review.applyPatches(revision, [{ from, to: from + expected.length, expected, insert }])
          suggested.set(token, page)
          total.suggested++
        }
      } else if (kind < 15) {
        const shown = review.snapshot(),
          all = [...shown.suggestions, ...shown.displaced],
          item = all[random(all.length || 1)]
        if (item && page.edits && kind < 14 && shown.suggestions.some(({ id }) => id === item.id)) work = review.accept(random(6) ? item.id : null)
        else if (item && (page.edits || adds(item, shown.base).every((token) => suggested.get(token) === page))) {
          for (const token of adds(item, shown.base)) dropped.add(token)
          work = review.reject(item.id)
        }
      } else if (kind < 17) work = random(2) ? review.keep() : review.look()
      else if (kind < 19) work = live.pull()
      else {
        page.online = !page.online
        if (!page.online) total.offline++
      }
      const settled = settle(work)
      if (!random(12)) {
        await wait(Math.random() * 3)
        page.crash()
        total.crashes++
        await page.open()
      } else if (random(3)) await settled
      const shown = page.review.snapshot()
      if (shown.proposed !== proposedSource({ base: shown.base, suggestions: shown.suggestions })) throw new Error("The text on screen is not the proposed text")
      await wait(Math.random() * 3)
    }
    page.online = true
  }
  let busy = true
  const others = (async () => {
    while (busy) {
      await wait(Math.random() * 8)
      now += random(4) ? random(20_000) : random(400_000)
      const kind = random(10)
      if (kind < 5) db.saveLive()
      else if (kind === 5) {
        db.saveLive()
        db.fold()
      } else if (kind < 8) {
        const token = `typed${n++}q`,
          at = anyWord(),
          keys = { action: "edit", project_id: db.projectId, file_id: db.fileId, mutation_id: crypto.randomUUID() }
        const edit = liveRequest({ ...keys, edits: [{ expected: at, insert: `${at} ${token}` }] }, db.deps(ids.ada, "agent"))
        if (
          await edit.then(
            () => true,
            () => false,
          )
        ) {
          typed.set(token, ids.ada)
          byAgent.set(token, "agent")
          total.edits++
        }
      }
    }
  })()
  await Promise.all(pages.map(play))
  busy = false
  await others
  calm = true
  db.between = async () => {}
  // Everyone is online again and looks at the note a few times.
  for (let round = 0; round < 5; round++)
    for (const page of pages) {
      ;(page.review as unknown as { typing: null }).typing = null
      await page.live.pull()
      await page.live.send()
      await page.live.pull()
      await settle(page.review.keep())
      page.review.follow()
      db.saveLive()
    }
  for (const page of pages) await page.live.pull()

  const text = db.room?.source ?? db.content!,
    problems: string[] = [],
    review = [...db.reviews.records.values()].find(({ status }) => status === "open"),
    stored = review ? items({ suggestions: review.payload.suggestions, displaced: review.displaced }) : new Map<string, Suggestion | Displaced>(),
    pending = new Set([...stored.values()].flatMap((item) => adds(item, review!.payload.base))),
    times = (word: string) => text.split(word).length - 1
  const decided = (action: "accept" | "reject") => db.reviews.decisions.filter(({ decision }) => decision === action).flatMap(({ selected, before }) => selected.map((item) => ({ id: item.id, item, left: before.suggestions, adds: adds(item, before.base), removes: between(item, before.base, "insert", "expected") })))
  const accepted = decided("accept"),
    declined = decided("reject")
  // Two people can put one suggestion in their own words at the same moment, and both can be stored when the first is accepted. Then its words are there for both.
  const raced = (word: string) => {
    const [first, ...rest] = accepted.filter(({ adds }) => adds.includes(word))
    return rest.length > 0 && rest.every(({ item }) => first!.left.some((one) => one.id === item.id && one.insert === item.insert && one.expected === item.expected))
  }
  total.accepted = accepted.length
  total.declined = declined.length
  total.versions = db.versions.length
  for (const page of pages) {
    const { live, review: own } = page,
      now = own.snapshot()
    if (live.text() !== text) problems.push(`${page.name} has another text: ${JSON.stringify(textChanges(text, live.text()))}, at ${live.room.sequence} of ${db.room?.sequence}`)
    if (live.pending) problems.push(`${page.name} has text that was not sent`)
    if (now.base !== text) problems.push(`${page.name} reviews another text`)
    if (now.deciding.size) problems.push(`${page.name} still decides`)
    if (!now.kept && !now.waiting.size) problems.push(`${page.name} holds suggestions back`)
    if (now.kept && !page.left) problems.push(`${page.name} left something in the browser`)
    const mine = [...items(now).keys()].filter((id) => !now.waiting.has(id)).sort()
    if (JSON.stringify(mine) !== JSON.stringify([...stored.keys()].filter((id) => !now.waiting.has(id)).sort())) problems.push(`${page.name} shows other suggestions`)
  }
  // A passage that two people changed while the note was started again is kept for the one whose words are not in it.
  const kept = pages.flatMap(({ live }) => live.kept.map(({ mine }) => mine)).join("\n")
  for (const token of typed.keys()) if (times(token) !== 1 && !(times(token) === 0 && kept.includes(token))) problems.push(`${token} is there ${times(token)} times`)
  for (const [token, page] of suggested) {
    const within = (list: { adds: string[] }[]) => list.some(({ adds }) => adds.includes(token)),
      mine = pages.some((one) => {
        const now = one.review.snapshot()
        return [...items(now).values()].some((item) => adds(item, now.base).includes(token))
      })
    const count = (words: string[]) => words.filter((word) => word === token).length,
      chosen = accepted.reduce((sum, { adds, removes }) => sum + count(adds) - count(removes), 0)
    if (times(token) !== chosen) problems.push(`${token} was accepted ${chosen} times and is there ${times(token)} times`)
    if (times(token) > 1 && raced(token)) total.twice!++
    else if (times(token) > 1) problems.push(`${token} is there ${times(token)} times`)
    if (!times(token) && !accepted.some(({ removes }) => removes.includes(token)) && !pending.has(token) && !mine && !within(declined) && !dropped.has(token)) problems.push(`${token} of ${page.name} vanished`)
  }
  // Accepting never glues words together, and never brings back or repeats the note's own.
  for (const version of [...db.versions.map(({ content }) => content!), text]) {
    const glued = /(?:suggested\d+q|word\d+[abc])(?:suggested|word)/.exec(version)
    if (glued) problems.push(`${glued[0]} is one word`)
    const own: string[] = version.match(/word\d+[abc]/g) ?? [],
      twice = own.find((word, at) => own.indexOf(word) !== at)
    if (twice) problems.push(`${twice} is there twice`)
  }
  // Everyone adds a word when they type: all the words of one inside another are the same words, suggested twice.
  for (const one of accepted)
    for (const other of accepted)
      if (one !== other && one.adds.length && one.adds.every((word) => other.adds.includes(word) && !raced(word))) problems.push(`${one.adds.join()} was suggested again`)
  const done = [...accepted, ...declined].map(({ id }) => id)
  if (new Set(done).size !== done.length) problems.push("a suggestion was decided twice")
  for (const id of done) if (stored.has(id)) problems.push("a decided suggestion is still pending")
  // Every version names the people whose words are new in it, and nobody else.
  let before = ""
  for (const row of db.versions as Version[]) {
    const words = (row.content!.match(/typed\d+q/g) ?? []).filter((word) => !before.includes(word)),
      writers = [...new Set(words.map((word) => (byAgent.has(word) ? "agent" : typed.get(word)!)))].sort(),
      named = (row.agent ? ["agent"] : [row.author!, ...row.coauthors]).sort()
    if (row.origin === "review" ? words.length || row.coauthors.length : row.version > 1 && JSON.stringify(writers) !== JSON.stringify(named))
      problems.push(`version ${row.version} (${row.origin}) names ${named.length} for ${writers.length}`)
    before = row.content!
  }
  if (!db.receipts.size) problems.push("nothing arrived")
  expect(problems).toEqual([])
  for (const page of pages) page.crash()
  return total
}

test("everyone at once: typing, suggesting, deciding, crashes, lost answers and no connection", async () => {
  // LIVE_GAMES_MS=120000 plays for two minutes, as in ../collaboration/session.test.ts.
  const until = Date.now() + Number(process.env.LIVE_GAMES_MS ?? 2_000)
  const totals: Record<string, number> = { games: 0 }
  do {
    // In a short note people meet far more often: most faults showed there.
    const paragraphs = totals.games! % 2 ? 24 : 4
    for (const [name, count] of Object.entries(await game(Math.random() * 2, paragraphs))) totals[name] = (totals[name] ?? 0) + count
    totals.games!++
  } while (Date.now() < until)
  if (process.env.LIVE_GAMES_MS) console.log(totals)
}, 200_000)
