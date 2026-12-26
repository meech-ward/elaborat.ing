import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import type { LiveRead } from "../../../shared/live-note"
import type { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes"
import { liveFailure, liveRequest } from "../../../supabase/functions/_shared/liveNotes"
import { LiveDatabase } from "./journal"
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
): LiveRemote & { save(): Promise<number> } {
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
    save: () => call<{ version: number }>(() => deps.rpc("save_live_note", keys)).then(({ version }) => version),
  }
}
