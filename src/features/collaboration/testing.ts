import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import type { LiveRead } from "../../../shared/live-note"
import type { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { LiveError, liveFailure, liveRequest } from "../../../supabase/functions/_shared/liveNotes"
import { liveDecision } from "../../../supabase/functions/_shared/liveReviews"
import { LiveDatabase } from "./journal"
import type { SupabaseLiveRemote } from "./remote"
import { LiveRemoteError, type LiveRemote } from "./session"

/** An empty browser database. */
export function testDatabase() {
  Object.defineProperty(globalThis, "IDBKeyRange", { value: IDBKeyRange, configurable: true })
  return new LiveDatabase(new IDBFactory() as unknown as IDBFactory)
}
/** Loses the request, or only its answer. */
export type Network = { lost: () => "request" | "reply" | null }
export const never = () => new Promise<never>(() => {})

/**
 * One person's way to the note: the real function's code over the in-memory
 * database. Nothing gets out or in after `power` is off, as in a crash.
 */
export function testRemote(
  db: FakeLiveNotes,
  user: string,
  network: Network = { lost: () => null },
  power = { on: true },
): LiveRemote & Pick<SupabaseLiveRemote, "save" | "saved" | "decide" | "between" | "texts"> {
  const deps = db.deps(user),
    keys = { project_id: db.projectId, file_id: db.fileId }
  const call = async <T>(work: () => Promise<unknown>): Promise<T> => {
    if (!power.on) return never()
    const lost = network.lost()
    if (lost === "request") throw new LiveRemoteError("network")
    let result: unknown, failure: unknown
    try {
      result = await work()
    } catch (error) {
      failure = error
    }
    if (!power.on) return never()
    if (lost === "reply") throw new LiveRemoteError("network")
    if (failure) {
      const { code, message } = liveFailure(failure)
      // Nothing in these tests may end in an error the function has no name for.
      if (code === "failed") throw failure
      throw new LiveRemoteError(code, message)
    }
    return result as T
  }
  return {
    read: (since) => call<LiveRead>(() => deps.rpc("read_live_note", { ...keys, since_session: since?.session, since_sequence: since?.sequence })),
    open: () => call<LiveRead>(() => liveRequest({ action: "open", ...keys }, deps)),
    push: (session_id, mutation_id, update) => call(() => liveRequest({ action: "update", ...keys, session_id, mutation_id, update }, deps)),
    save: (chosen = false) => call<{ version: number }>(() => deps.rpc("save_live_note", { ...keys, chosen })).then(({ version }) => version),
    saved: () =>
      call(async () => {
        const file = await deps.file(db.projectId, db.fileId)
        if (!file || !db.roles.has(user)) throw new LiveError("access", "This note is unavailable.", 403)
        return file
      }),
    between: (after, upTo) =>
      call(async () => ({
        versions: db.versions
          .filter(({ version }) => version > after && version <= upTo)
          .map(({ version, created, author, agent, coauthors, origin, originVersion }) => ({
            version,
            at: created,
            who: [author, ...coauthors].map((id, index) => ({ actor_id: id, actor_name: id ?? "Former member", via_agent: !index && agent !== null, agent_name: null })),
            label: origin === "restore" ? `Restored version ${originVersion}` : origin === "revert" ? `Undid version ${originVersion}` : "",
          })),
        more: false,
      })),
    texts: (versions) => call(async () => new Map(db.versions.flatMap(({ version, content }) => (versions.includes(version) && content !== null ? [[version, content]] : [])))),
    decide: (body) => call(() => liveDecision({ ...keys, ...body }, deps)),
  }
}
