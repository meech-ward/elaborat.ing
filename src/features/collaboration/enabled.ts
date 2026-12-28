/**
 * Whether live editing is on for a project. Loads with the editor, without
 * Yjs: while it is off, a project's first note asks once and nothing else of
 * live editing is loaded, opened or asked for.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod/mini"

/** How long an answer holds. Opening a note after that asks again. */
const ASK_AGAIN = 10 * 60_000
const Answer = z.object({ enabled: z.boolean() })

/** `scope` is `WorkspaceStore.persistenceKey`: account and project. */
const keyOf = (scope: string) => `live-on:${scope}`
const answers = new Map<string, { on: boolean; at: number }>()
const asking = new Map<string, Promise<boolean>>()
const listeners = new Set<() => void>()

/**
 * The newest answer for a project. "On" is remembered on this device, so the
 * project's notes open live at once the next time, also offline. "Off" is
 * remembered for this page only.
 */
export function rememberLive(scope: string, on: boolean, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage, now = Date.now()): void {
  answers.set(scope, { on, at: now })
  try {
    if (on) storage.setItem(keyOf(scope), "on")
    else storage.removeItem(keyOf(scope))
  } catch {
    // Without browser storage it is asked again after a reload.
  }
  for (const listener of [...listeners]) listener()
}
/** Hears when `liveKnown` can say something else. */
export function onLiveKnown(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** What is known without asking, or null. */
export function liveKnown(scope: string, storage: Pick<Storage, "getItem"> = localStorage): boolean | null {
  const answer = answers.get(scope)
  if (answer) return answer.on
  try {
    return storage.getItem(keyOf(scope)) === "on" ? true : null
  } catch {
    return null
  }
}

/**
 * Asked when a hosted note opens. `ask` rejects when there was no answer: then
 * the last one holds, and the next note asks again. A project where it was on
 * is not asked: the note opens live, and its own first request has the answer.
 */
export function liveIsOn(
  scope: string,
  ask: () => Promise<boolean>,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage,
  now = Date.now,
): Promise<boolean> {
  const known = liveKnown(scope, storage),
    at = answers.get(scope)?.at
  if (known || (known !== null && at !== undefined && now() - at < ASK_AGAIN)) return Promise.resolve(known)
  const running = asking.get(scope)
  if (running) return running
  const answer = ask()
    .then((on) => {
      rememberLive(scope, on, storage, now())
      return on
    })
    .finally(() => asking.delete(scope))
  asking.set(scope, answer)
  return answer
}

/** Asks the server about one note: whether live editing is on, and whether the note has a room now. */
export async function askLive(client: SupabaseClient, projectId: string, fileId: string): Promise<{ on: boolean; room: boolean }> {
  const { data, error } = await client.rpc("read_live_note", { project_id: projectId, file_id: fileId })
  // A server without the function has no live editing. This note may be gone, which says nothing about the project.
  if (error?.code === "PGRST202") return { on: false, room: false }
  if (error) throw new Error(error.message)
  const { enabled } = Answer.parse(data)
  return { on: enabled, room: enabled && Boolean((data as { room?: unknown }).room) }
}
