import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod/mini"
import type { LiveRead } from "../../../shared/live-note"
import type { Writer } from "./changes"
import type { LiveServer, LiveSignal } from "./connection"
import { LiveRemoteError, type LiveCode, type LiveRemote } from "./session"
import type { Versions } from "./whoChanged"

const Whole = z.int().check(z.nonnegative())
const Author = { actor_id: z.nullable(z.uuid()), actor_name: z.string(), via_agent: z.boolean(), agent_name: z.nullable(z.string()) }
const Read = z.object({
  enabled: z.boolean(),
  can_edit: z.boolean(),
  path: z.string(),
  version: Whole,
  room: z.nullable(
    z.object({
      session_id: z.uuid(),
      seed_version: Whole,
      sequence: Whole,
      snapshot_sequence: Whole,
      snapshot: z.nullable(z.string()),
      saved_version: Whole,
      saved_sequence: Whole,
      operations: z.array(
        z.object({ sequence: Whole, mutation_id: z.uuid(), update: z.nullable(z.string()), ...Author, label: z.string(), created_at: z.string() }),
      ),
      writers: z.nullable(z.array(z.object({ ...Author, client_ids: z.array(Whole) }))),
    }),
  ),
})
const Applied = z.object({ sequence: Whole })
const Saved = z.object({ version: Whole })
const File = z.object({ version: Whole, content: z.string() })
const VersionRows = z.array(
  z.object({
    version: Whole,
    created_at: z.string(),
    author_id: z.nullable(z.uuid()),
    origin: z.string(),
    origin_version: z.nullable(Whole),
    coauthors: z.array(z.object({ user_id: z.nullable(z.uuid()) })),
  }),
)
const Texts = z.array(z.object({ version: Whole, content: z.string() }))
const Members = z.array(z.object({ user_id: z.uuid(), email: z.nullable(z.string()), name: z.nullish(z.string()) }))
/** More versions than this are not looked at to say who changed a note. */
const VERSIONS = 200
const Peers = z.array(
  z.object({
    peer_id: z.uuid(),
    actor_id: z.uuid(),
    name: z.string(),
    via_agent: z.boolean(),
    agent_name: z.nullable(z.string()),
    editing: z.boolean(),
    editing_until: z.string(),
    expires_at: z.string(),
  }),
)
export type LivePeer = z.infer<typeof Peers>[number]
const Signal = z.object({ session_id: z.optional(z.uuid()), sequence: z.optional(Whole), version: z.optional(Whole) })
const Failure = z.object({ error: z.string(), code: z.string() })
const CODES = new Set<string>([
  "off",
  "changed",
  "review",
  "writer",
  "busy",
  "passage",
  "access",
  "archived",
  "limit",
  "account-limit",
  "too-large",
  "invalid",
  "failed",
] satisfies LiveCode[])

/** The database's own codes, for the functions the app calls directly. */
function databaseCode(code: string, status: number): LiveCode | "network" {
  // A sign-in about to be renewed. The database then answers as it does to a stranger, with 42501.
  if (status === 401) return "network"
  if (code === "42501") return "access"
  if (code === "55000") return "archived"
  if (code === "54000") return "limit"
  if (code === "PT429") return "account-limit"
  if (code === "22023") return "invalid"
  // A server without these functions has no live editing.
  if (code === "PGRST202") return "off"
  return status === 0 ? "network" : "failed"
}

export class SupabaseLiveRemote implements LiveRemote, LiveServer, Versions<Writer> {
  private readonly changes = new Set<(signal: LiveSignal) => void>()
  private readonly peers = new Set<() => void>()
  private namesUntil = 0
  private names = new Map<string, string>()
  private channel: ReturnType<SupabaseClient["channel"]> | null = null
  constructor(
    private readonly client: SupabaseClient,
    readonly projectId: string,
    readonly fileId: string,
  ) {}

  private async call(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const { data, error, status } = await this.client.rpc(name, { project_id: this.projectId, file_id: this.fileId, ...args })
    if (error) throw new LiveRemoteError(databaseCode(error.code, status), error.message)
    return data
  }
  private async request(body: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await this.client.functions.invoke("live-notes", { body: { project_id: this.projectId, file_id: this.fileId, ...body } })
    if (!error) return data
    const response = "context" in error && error.context instanceof Response ? error.context : null
    const failure = Failure.safeParse(await response?.json().catch(() => null))
    if (failure.success && CODES.has(failure.data.code)) throw new LiveRemoteError(failure.data.code as LiveCode, failure.data.error)
    throw new LiveRemoteError(response && response.status !== 401 ? "failed" : "network", String(error))
  }
  async read(since?: { session: string; sequence: number }): Promise<LiveRead> {
    return Read.parse(await this.call("read_live_note", since && { since_session: since.session, since_sequence: since.sequence }))
  }
  async open(): Promise<LiveRead> {
    return Read.parse(await this.request({ action: "open" }))
  }
  async push(session: string, mutation: string, update: string): Promise<{ sequence: number }> {
    return Applied.parse(await this.request({ action: "update", session_id: session, mutation_id: mutation, update }))
  }
  /** A person's decision, which the service works out on the note's newest text (_shared/liveReviews.ts). */
  decide(body: { action: "accept" | "rebase_review" | "restore" | "revert" } & Record<string, unknown>): Promise<unknown> {
    return this.request(body)
  }
  /** Makes what everyone typed so far a file version. `chosen`: someone pressed Save. Returns the newest version. */
  async save(chosen = false): Promise<number> {
    return Saved.parse(await this.call("save_live_note", { chosen })).version
  }
  /** The newest version with its text, which can be older than the live text. */
  async saved(): Promise<z.infer<typeof File>> {
    const { data, error, status } = await this.client
      .from("project_files")
      .select("version,content")
      .eq("project_id", this.projectId)
      .eq("id", this.fileId)
      .maybeSingle()
    if (error) throw new LiveRemoteError(databaseCode(error.code, status), error.message)
    if (!data) throw new LiveRemoteError("access", "This note is unavailable.")
    return File.parse(data)
  }
  /** Who wrote the versions of the note after one and up to another. It is asked when the live text alone does not say it. */
  async between(after: number, upTo: number): ReturnType<Versions<Writer>["between"]> {
    const { data, error, status } = await this.client
      .from("file_versions")
      .select("version,created_at,author_id,origin,origin_version,coauthors:file_version_coauthors(user_id)")
      .eq("project_id", this.projectId)
      .eq("file_id", this.fileId)
      .eq("deleted", false)
      .gt("version", after)
      .lte("version", upTo)
      .order("version", { ascending: false })
      .limit(VERSIONS)
    if (error) throw new LiveRemoteError(databaseCode(error.code, status), error.message)
    const rows = VersionRows.parse(data).reverse()
    if (!rows.length) return { versions: [], more: false }
    const [agents, members] = await Promise.all([
        this.call("list_agent_versions").then((versions) => new Set(z.array(Whole).parse(versions))),
        this.client.rpc("list_members", { project_id: this.projectId }).then(({ data }) => new Map(Members.parse(data ?? []).map((member) => [member.user_id, member]))),
      ])
    const writer = (id: string | null, agent = false): Writer => {
      const member = id === null ? undefined : members.get(id)
      return { actor_id: id, actor_name: member ? member.name || "Member" : "Former member", via_agent: agent, agent_name: null }
    }
    return {
      versions: rows.map(({ version, created_at, author_id, origin, origin_version, coauthors }) => ({
        version,
        at: Date.parse(created_at) || 0,
        who: [writer(author_id, agents.has(version)), ...coauthors.map(({ user_id }) => writer(user_id))],
        label: origin === "restore" ? `Restored version ${origin_version}` : origin === "revert" ? `Undid version ${origin_version}` : "",
      })),
      more: rows.length === VERSIONS,
    }
  }
  async texts(versions: readonly number[]): Promise<ReadonlyMap<number, string>> {
    const { data, error, status } = await this.client
      .from("file_versions")
      .select("version,content")
      .eq("project_id", this.projectId)
      .eq("file_id", this.fileId)
      .in("version", versions)
    if (error) throw new LiveRemoteError(databaseCode(error.code, status), error.message)
    return new Map(Texts.parse(data).map(({ version, content }) => [version, content]))
  }
  /** Who is here, and with `activity`, that this copy of the note is. */
  async presence(peer: string, activity?: "viewing" | "editing" | "left"): Promise<LivePeer[]> {
    const peers = Peers.parse(await (activity ? this.call("touch_live_note_presence", { peer_id: peer, activity }) : this.call("read_live_note_presence")))
    if (activity === "left" || !peers.some((person) => person.name === "Member")) return peers
    // Presence carries no addresses. Resolve only people in this project's
    // own directory, and keep the generic label when that is unavailable.
    if (Date.now() >= this.namesUntil) {
      const { data } = await this.client.rpc("list_members", { project_id: this.projectId })
      const members = Members.safeParse(data)
      this.names = new Map(members.success ? members.data.map((m) => [m.user_id, m.name || "Member"]) : [])
      this.namesUntil = Date.now() + 30_000
    }
    return peers.map((person) => person.name !== "Member" ? person : { ...person, name: this.names.get(person.actor_id) ?? person.name })
  }
  /** Signals arrive now. Without them, others' typing is seen only by asking. */
  get joined(): boolean {
    return this.channel?.state === "joined"
  }
  /** Also runs, with an empty signal, whenever the connection is made again: something may have been missed. */
  subscribe(changed: (signal: LiveSignal) => void): () => void {
    return this.listen(this.changes, changed)
  }
  subscribePresence(changed: () => void): () => void {
    return this.listen(this.peers, changed)
  }
  private listen<T>(listeners: Set<T>, listener: T): () => void {
    listeners.add(listener)
    this.channel ??= this.client
      .channel(`live:${this.fileId}`, { config: { private: true } })
      .on("broadcast", { event: "changed" }, ({ payload }) => {
        const signal = Signal.safeParse(payload)
        for (const changed of this.changes) changed(signal.success ? signal.data : {})
      })
      .on("broadcast", { event: "presence" }, () => {
        for (const changed of this.peers) changed()
      })
      .subscribe((status) => {
        if (status !== "SUBSCRIBED") return
        for (const changed of this.changes) changed({})
        for (const changed of this.peers) changed()
      })
    return () => {
      listeners.delete(listener)
      if (this.changes.size || this.peers.size || !this.channel) return
      void this.client.removeChannel(this.channel)
      this.channel = null
    }
  }
}
