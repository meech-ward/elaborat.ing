import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod/mini"
import type { LiveRead } from "../../../shared/live-note"
import type { LiveServer, LiveSignal } from "./connection"
import { LiveRemoteError, type LiveCode, type LiveRemote } from "./session"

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
  if (code === "42501") return "access"
  if (code === "55000") return "archived"
  if (code === "54000") return "limit"
  if (code === "PT429") return "account-limit"
  if (code === "22023") return "invalid"
  // A server without these functions has no live editing.
  if (code === "PGRST202") return "off"
  // No answer, or a session about to be renewed: ask again.
  return status === 0 || status === 401 ? "network" : "failed"
}

export class SupabaseLiveRemote implements LiveRemote, LiveServer {
  private readonly changes = new Set<(signal: LiveSignal) => void>()
  private readonly peers = new Set<() => void>()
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
  /** Who is here, and with `activity`, that this copy of the note is. */
  async presence(peer: string, activity?: "viewing" | "editing" | "left"): Promise<LivePeer[]> {
    return Peers.parse(await (activity ? this.call("touch_live_note_presence", { peer_id: peer, activity }) : this.call("read_live_note_presence")))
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
