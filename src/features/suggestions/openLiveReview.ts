/** The suggestions of one open live note. Loads with live text, the first time a live note opens. */
import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod/mini"
import type { LiveBinding, LiveTextView } from "@/features/collaboration/binding"
import { LiveView } from "@/features/collaboration/liveView"
import type { DocumentSnapshot } from "@/features/document"
import { RemoteMember } from "@/features/project-storage/remote"
import type { StoreState } from "@/lib/documentStore"
import { placeSuggestions, type Suggestion } from "../../../shared/suggestion-placement"
import { liveReviewSource, NEEDS_CONNECTION, SupabaseLiveReviewRemote } from "./liveRemote"
import { authorOf, items, MOST, type Item, type ReviewRow } from "./liveReview"
import { LiveReviewError, LiveReviewSession, type LiveReviewRemote, type LiveReviewSnapshot } from "./liveSession"
import type { PortableReviewBundle } from "./portable"
import { createProposalStore } from "./proposalStore"
import type { ReviewState } from "./review"
import { SupabaseReviewRemote, type SharedReviewRecord } from "./remote"
import { UnsentSuggestions, type Choice } from "./unsent"
import { unsentHere } from "./unsentHere"

export { LiveSuggestionsPanel } from "./LiveSuggestionsPanel"
export { proposedRanges, toNote, toProposed } from "./proposalPlaces"

/** How many suggestions at once are asked for when they were made. */
const ASKED = 30
/** Someone writing in a note with suggestions sees their places again this long after a change. */
const FOLLOW_AFTER = 200
/** A note that was closed can come right back, in its tab or under a new name, and then goes on with what it left. */
const COMES_BACK = 1_000

const Row = z.object({ actor_id: z.nullable(z.string()), action: z.enum(["accept", "reject"]), selected: z.array(z.object({ id: z.string() })) })
/** So many decisions of others about this person's suggestions are told of, the newest. */
const TOLD = 3
/** The words of a suggestion in a sentence about it. */
const quoted = (words: string) => {
  const text = words.trim().replace(/\s+/g, " ")
  return `“${text.length > 60 ? `${text.slice(0, 60).replace(/\s+\S*$/, "")}…` : text}”`
}
const Made = z.array(z.object({ created_at: z.string() }))

/** Who made a suggestion. Without a name yet it is still being asked for. */
export type Maker = { you: boolean; name: string | null }
export type LiveReviewShown = LiveReviewSnapshot & {
  /** What went wrong last, or who decided before this person did. */
  message: string | null
  /** Who declined something this person suggested. Its words are gone from the text on screen. */
  declined: string | null
  /** The server did not answer last time. What is here is sent when it does. */
  offline: boolean
  /** The last review of this note that was finished. */
  completed: SharedReviewRecord | null
  maker: (id: string) => Maker
  /** When it was made, or null while that is not known. */
  made: (id: string) => string | null
}
export type LiveReviewOpening = {
  /** The account's own, for what is asked about the suggestions. */
  client: SupabaseClient
  /** The browser's, for the suggestions themselves: before each call it is asked who is signed in, and an account's own cannot say. */
  main: SupabaseClient
  /** `WorkspaceStore.persistenceKey`: account and project. */
  scope: string
  projectId: string
  fileId: string
  userId: string
  canDecide: boolean
  format: StoreState["format"]
  binding: Pick<LiveBinding, "parts" | "refresh">
}

export class LiveReviewBinding {
  readonly review: LiveReviewSession
  /** The note's text with the suggestions in it. */
  readonly text: ReturnType<typeof createProposalStore>
  /** That text as a document: the same object until it changes. */
  readonly document: () => StoreState
  private readonly unsent: UnsentSuggestions
  private readonly remote: SupabaseLiveReviewRemote
  private readonly listeners = new Set<() => void>()
  private readonly stops: (() => void)[]
  private value!: LiveReviewShown
  private names: Map<string, string> | null = null
  private asked = false
  private readonly times = new Map<string, string | null>()
  private before: string | null = null
  private declined: string[] = []
  /** This person's suggestions in the stored review, as they were last. */
  private mine = new Map<string, Item>()
  private record: LiveReviewSnapshot["record"] = null
  /** The message this person has read and put away. */
  private hidden: string | null = null
  /** This person accepted or declined something: they hear how that ended, also when nothing is left. */
  private decided = false
  private completed: SharedReviewRecord | null = null
  private deciding: ReadonlyMap<string, Choice["action"]> = new Map()
  private followSoon: ReturnType<typeof setTimeout> | undefined
  /** While a word is composed no answer of the server changes the text under it. */
  private composed: { over: Promise<void>; done: () => void } | null = null
  private disposed = false

  constructor(private readonly opening: LiveReviewOpening) {
    const { main, scope, projectId, fileId, userId, canDecide, format, binding } = opening,
      { session, remote: live } = binding.parts
    this.remote = new SupabaseLiveReviewRemote(new SupabaseReviewRemote(main, { projectId, fileId, userId, baseVersion: 1 }), live)
    this.unsent = new UnsentSuggestions(scope, fileId)
    this.review = new LiveReviewSession(this.patient(), liveReviewSource(session, live), userId, canDecide, this.unsent)
    this.text = createProposalStore(this.review, format)
    let shown = this.text.snapshot()
    // First of its listeners, so nobody hears of a text that this does not have yet.
    this.text.subscribe(({ state }) => (shown = state))
    this.document = () => shown
    this.value = this.look()
    this.stops = [this.review.subscribe(() => this.changed()), session.onText(() => this.follow()), () => clearTimeout(this.followSoon)]
  }

  private patient(): LiveReviewRemote {
    const { remote } = this,
      after = async <T>(work: Promise<T>): Promise<T> => {
        try {
          return await work
        } finally {
          await this.composed?.over
        }
      }
    return {
      load: async (ids) => {
        const answer = await after(remote.load(ids))
        this.completed = answer.review?.status === "closed" ? (answer.review as SharedReviewRecord) : null
        return answer
      },
      save: (review) => after(remote.save(review)),
      rebase: (review) => after(remote.rebase(review)),
      reject: (review, id) => after(remote.reject(review, id)),
      accept: (review, ids, mutation) => after(remote.accept(review, ids, mutation)),
      finish: (review) => after(remote.finish(review)),
    }
  }
  /** For one rendered view of the text with suggestions, starting from the document it has on screen. */
  view = (document: DocumentSnapshot): LiveTextView => new LiveView(this.text, document)

  /** What a file of these suggestions holds, with the details of the document they came from. Those without a place are left out. */
  portable(): ReviewState {
    this.review.follow()
    const { base, suggestions, record } = this.review.snapshot(),
      stored = new Map(record?.payload.suggestions.map((item) => [item.id, item])),
      provenance = record?.payload.provenance
    return {
      base,
      suggestions: suggestions.map((item) => {
        const { sourceIds, edited } = stored.get(item.id) ?? {}
        return { ...item, ...(provenance && sourceIds && { sourceIds }), ...(edited && { edited }) }
      }),
      ...(provenance && { provenance }),
    }
  }
  composing(on: boolean) {
    if (on && !this.composed) {
      let done = () => {}
      const over = new Promise<void>((resolve) => (done = resolve))
      this.composed = { over, done }
    } else if (!on) {
      this.composed?.done()
      this.composed = null
    }
  }

  /** With no suggestion and nobody suggesting there is nothing to place: `start` and the next look at the server catch up. */
  private follow() {
    const { suggesting, suggestions, displaced } = this.review.snapshot()
    if (suggesting) this.review.follow()
    else if (suggestions.length || displaced.length) this.followSoon ??= setTimeout(() => {
      this.followSoon = undefined
      this.review.follow()
    }, FOLLOW_AFTER)
  }
  /** Looks at the server: the project changed, or the window or the network is back. */
  refresh() {
    if (!this.disposed) this.review.look().catch((error: unknown) => this.failed(error))
  }
  /** What was typed goes out now: the window goes out of sight and may not come back, or the ordinary editor takes over. */
  async flush(): Promise<void> {
    if (!this.disposed && !this.review.snapshot().kept) await this.review.keep().catch((error: unknown) => this.failed(error))
  }
  private failed(error: unknown) {
    // The note finds out by itself what that means for its text, and goes back to the ordinary editor.
    if (error instanceof LiveReviewError && error.code === "off") this.opening.binding.refresh()
  }

  private look(): LiveReviewShown {
    const now = this.review.snapshot(),
      count = now.suggestions.length + now.displaced.length,
      offline = now.error === NEEDS_CONNECTION
    const message =
      this.before ??
      (count > MOST ? `A note holds at most ${MOST} suggestions. Accept or decline some of them. Yours are kept in this browser until there is room.` : (offline && !now.deciding.size) || !(count || now.suggesting || this.decided) ? null : now.error)
    return {
      ...now,
      offline,
      message: message === this.hidden ? null : message,
      declined: this.declined.join(" ") || null,
      completed: this.completed,
      maker: (id) => {
        const mine = !now.record || !items({ suggestions: now.record.payload.suggestions, displaced: now.record.displaced }).has(id),
          author = mine ? this.opening.userId : authorOf(now.record!, id)
        if (author === this.opening.userId) return { you: true, name: "You" }
        return { you: false, name: author === null ? "Someone who left" : !this.names ? null : (this.names.get(author) ?? "Someone who left") }
      },
      made: (id) => this.times.get(id) ?? null,
    }
  }
  private changed() {
    const now = this.review.snapshot(),
      over = [...this.deciding].filter(([id]) => !now.deciding.has(id))
    if (now.record !== this.record) this.compare(now.record)
    this.deciding = now.deciding
    this.value = this.look()
    this.tell()
    if (over.length) void this.whoDecided(over)
    void this.whoMade(now)
  }
  private tell() {
    for (const listener of [...this.listeners]) listener()
  }
  private again() {
    if (this.disposed) return
    this.value = this.look()
    this.tell()
  }
  snapshot = () => this.value
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private async whoMade({ record }: LiveReviewSnapshot) {
    if (!record) return
    const { client, projectId, userId } = this.opening,
      row = record as SharedReviewRecord,
      ids = [...items({ suggestions: record.payload.suggestions, displaced: record.displaced }).keys()],
      first = new Set(row.original_bundle.suggestions.map(({ id }) => id)),
      unknown = ids.filter((id) => !this.times.has(id))
    for (const id of unknown) this.times.set(id, first.has(id) ? row.created_at : null)
    const others = ids.some((id) => {
      const author = authorOf(record, id)
      return author !== null && author !== userId && !this.names?.has(author)
    })
    if (others && !this.asked) {
      this.asked = true
      const { data, error } = await client.rpc("list_members", { project_id: projectId })
      if (error) this.asked = false
      else {
        const members = z.array(RemoteMember).safeParse(data)
        if (members.success) this.names = new Map(members.data.map((member) => [member.user_id, member.name || member.email || "Member"]))
      }
    }
    // The save it came with says when. Those of a finished import, or a long list, are asked one after the other.
    for (const id of unknown.filter((one) => !first.has(one)).slice(0, ASKED)) {
      if (this.disposed) return
      const { data } = await client
        .from("note_review_decisions")
        .select("created_at")
        .eq("review_id", record.id)
        .eq("action", "save")
        .contains("result", { review: { payload: { suggestions: [{ id }] } } })
        .order("id")
        .limit(1)
      const [made] = Made.safeParse(data).data ?? []
      if (made) this.times.set(id, made.created_at)
    }
    if (others || unknown.length) this.again()
  }

  /** What of this person's is not in the stored review any more, and was not decided here. */
  private compare(record: LiveReviewSnapshot["record"]) {
    const stored = record?.status === "open" ? items({ suggestions: record.payload.suggestions, displaced: record.displaced }) : new Map<string, Item>(),
      gone = new Map([...this.mine].filter(([id]) => !stored.has(id) && !this.deciding.has(id)))
    this.record = record
    this.mine = new Map([...stored].filter(([id]) => authorOf(record!, id) === this.opening.userId))
    if (gone.size) void this.whoDeclined(gone)
  }
  private async whoDeclined(gone: Map<string, Item>) {
    for (let asked = 0; gone.size && asked < TOLD; asked++) {
      const [[id, item]] = gone,
        row = await this.decision(id),
        together = [id, ...(row?.selected ?? []).map((one) => one.id)].filter((one) => gone.delete(one))
      // Accepted words are in the note. Without a decision this person took theirs back.
      if (row?.action !== "reject" || row.actor_id === this.opening.userId) continue
      const name = await this.nameOf(row.actor_id)
      if (this.disposed) return
      const what = together.length > 1 ? `${together.length} of your suggestions` : `your suggestion ${item.insert.trim() ? quoted(item.insert) : `to remove ${quoted(item.expected)}`}`
      this.declined = [...this.declined, `${name} declined ${what}.`].slice(-TOLD)
      this.again()
    }
  }
  /** The last decision about a suggestion. */
  private async decision(id: string) {
    const { client, projectId } = this.opening
    const { data } = await client
      .from("note_review_decisions")
      .select("actor_id, action, selected")
      .eq("project_id", projectId)
      .in("action", ["accept", "reject"])
      .contains("selected", JSON.stringify([{ id }]))
      .order("id", { ascending: false })
      .limit(1)
    return z.array(Row).safeParse(data).data?.[0]
  }
  private async nameOf(user: string | null): Promise<string> {
    const { client, projectId } = this.opening
    if (user && !this.names?.has(user)) {
      const members = z.array(RemoteMember).safeParse((await client.rpc("list_members", { project_id: projectId })).data)
      if (members.success) this.names = new Map(members.data.map((member) => [member.user_id, member.name || member.email || "Member"]))
    }
    return this.names?.get(user ?? "") ?? "Someone"
  }

  /** A choice of this person has its answer. When someone else was first, they hear who. */
  private async whoDecided([[id]]: [string, Choice["action"]][]) {
    const row = await this.decision(id)
    if (!row || row.actor_id === this.opening.userId || this.disposed) return
    this.before = `${await this.nameOf(row.actor_id)} ${row.action === "accept" ? "accepted" : "declined"} this suggestion before you did.`
    this.again()
  }

  private async choose(work: Promise<void>) {
    this.before = this.hidden = null
    this.decided = true
    try {
      await work
    } catch (error) {
      // The panel shows it from the snapshot, as it does a choice from before a reload.
      this.failed(error)
    }
  }
  accept(id: string | null) {
    return this.choose(this.review.accept(id))
  }
  decline(id: string | null) {
    return this.choose(this.review.reject(id))
  }
  /** Takes this person's own words out of someone else's suggestion. */
  restore(id: string) {
    this.before = this.hidden = null
    this.review.restore(id)
  }
  dismiss() {
    this.hidden = this.value.message
    this.before = null
    this.declined = []
    this.decided = false
    this.again()
  }
  /** The person's role changed. */
  allow(canDecide: boolean) {
    this.review.canDecide = canDecide
  }
  start() {
    this.before = null
    this.review.start()
  }
  stop() {
    return this.review.stop().catch((error: unknown) => this.failed(error))
  }
  /** Everything here is on the server when this resolves. Rejects with a sentence for the person. */
  async save() {
    await this.review.keep()
  }

  /** The suggestions of a file, for the note as it is now, with the details of the document they came from. Nothing is stored unless all of them fit. */
  async bring(bundle: PortableReviewBundle, path: string) {
    if (bundle.path !== path) throw new Error("This review bundle belongs to a different note.")
    const { parts } = this.opening.binding,
      source = liveReviewSource(parts.session, parts.remote)
    await this.review.keep()
    const { record, suggestions, displaced } = this.review.snapshot()
    if (suggestions.length || displaced.length) throw new Error("Accept or decline the open suggestions first. Then import these.")
    if (record?.status === "open") await this.remote.finish(record)
    const saved = await source.saved(),
      placed = placeSuggestions(bundle.base, bundle.suggestions as Suggestion[], [], saved.content)
    if (placed.displaced.length)
      throw new Error(
        placed.displaced.length === bundle.suggestions.length
          ? "The saved note does not match this review bundle's original source."
          : `The note changed since these suggestions were made: ${placed.displaced.length} of ${bundle.suggestions.length} have no place in it any more. Nothing was imported.`,
      )
    await this.remote.save({
      id: crypto.randomUUID(),
      expected: null,
      baseVersion: saved.version,
      payload: { base: saved.content, suggestions: placed.suggestions, ...(bundle.provenance && { provenance: bundle.provenance }) },
    } satisfies { payload: ReviewRow["payload"] } & Parameters<LiveReviewRemote["save"]>[0])
    await this.review.keep()
  }

  dispose() {
    this.disposed = true
    for (const stop of this.stops) stop()
    this.composing(false)
    this.text.dispose()
    this.review.dispose()
    this.unsent.dispose()
    this.listeners.clear()
    if (!this.review.snapshot().kept) setTimeout(() => void this.sendLeft(), COMES_BACK)
  }
  /** What was typed a moment before the note was closed goes out without it. */
  private async sendLeft() {
    const { scope, fileId, userId, binding } = this.opening
    if (!unsentHere(scope, fileId)) return
    const unsent = new UnsentSuggestions(scope, fileId),
      rest = new LiveReviewSession(this.remote, liveReviewSource(binding.parts.session, binding.parts.remote), userId, this.review.canDecide, unsent)
    // Without an answer it stays in this browser until the note is opened again.
    await rest.keep().catch(() => {})
    rest.dispose()
    unsent.dispose()
  }
}
export const openLiveReview = (opening: LiveReviewOpening) => new LiveReviewBinding(opening)
