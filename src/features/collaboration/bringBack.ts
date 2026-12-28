/**
 * Restore in the version history, and Revert of an agent's change, for a note
 * on live text. The server works both out on the note's newest text
 * (_shared/liveReviews.ts), so others go on typing meanwhile. This loads with
 * those two views, and Yjs only when a button there is pressed.
 */
import { useSyncExternalStore } from "react"
import { accountOf } from "@/features/project-storage/model"
import { accountClient, loadClient } from "@/lib/supabase/client"
import type { LiveBinding } from "./binding"
import type { LiveDecisionAnswer } from "./decisions"
import { askLive, liveIsOn, liveKnown, onLiveKnown, rememberLive } from "./enabled"
import { liveCode, openNotes } from "./openNotes"

/** Whether the notes of a project are on live text, or null while this page does not know. A note that opens asks. */
export const useLiveKnown = (scope: string): boolean | null => useSyncExternalStore(onLiveKnown, () => liveKnown(scope))

/** The question that opening a note asks, for a view that can be there without one. A project is asked once. */
export async function askWhetherLive(scope: string, projectId: string, fileId: string): Promise<boolean> {
  await loadClient()
  return liveIsOn(scope, async () => (await askLive(accountClient(accountOf(scope)), projectId, fileId)).on)
}

export type Deed = {
  /** `WorkspaceStore.persistenceKey`: account and project. */
  scope: string
  projectId: string
  fileId: string
  action: "restore" | "revert"
  /** The version to bring back, or the one that an agent saved. */
  version: number
}
/** With these the server says for certain that nothing changed. */
const REFUSALS = ["changed", "passage", "busy", "access", "archived", "limit", "account-limit", "too-large", "invalid", "off"] as const
export type Outcome = {
  /** `same`: there was nothing to change. `offline`: nothing was sent. `unanswered`: it can have happened all the same. */
  result: "done" | "same" | "offline" | "unanswered" | (typeof REFUSALS)[number]
  /** This person has a private draft in the note. It is still there. */
  draft: boolean
  /** They take in changes by hand, and this one waits with others. */
  waits: boolean
}

/** How it is done. A test has its own. */
export type Means = {
  online(): boolean
  /** The note, when this page has it open. */
  note(): Pick<LiveBinding, "version" | "takeIn" | "refresh" | "shown"> | null
  load(): Promise<unknown>
  decide(id: string): Promise<LiveDecisionAnswer>
  /** So long an answer may take. */
  patience: number
}
const meansOf = ({ scope, projectId, fileId, action, version }: Deed): Means => ({
  online: () => navigator.onLine,
  note: () => openNotes.ready(JSON.stringify([scope, fileId])),
  load: () => Promise.all([liveCode.load(), loadClient()]),
  decide: async (id) => (await liveCode.load()).decide(scope, projectId, fileId, action, version, id),
  patience: 30_000,
})

/** The text comes here by itself too, so nobody waits long for it. */
const SHOWN_WITHIN = 5_000
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("There was no answer."), { code: "network" })), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
/** The code of a refusal. An open note says it in a sentence, with the refusal as its cause. */
function codeOf(error: unknown): unknown {
  if (!(error instanceof Error)) return undefined
  return "code" in error ? error.code : codeOf(error.cause)
}

async function carryOut({ scope, action }: Deed, id: string, { online, note, load, decide, patience }: Means): Promise<Outcome> {
  const ended = (result: Outcome["result"]): Outcome => {
    const shown = note()?.shown.snapshot()
    return { result, draft: shown?.draft ?? false, waits: shown?.waiting ?? false }
  }
  if (!online()) return ended("offline")
  const open = note(),
    waited = open?.shown.snapshot().waiting ?? false
  try {
    await load()
  } catch {
    return ended("offline")
  }
  try {
    // What this person typed in Live is part of the note as it was before. A private draft stays private.
    if (open) await within(patience, open.version())
  } catch (error) {
    // Any other refusal is one the service gives too, or does not mind.
    if (codeOf(error) === "network") return ended("offline")
  }
  let result: Outcome["result"]
  try {
    result = (await within(patience, decide(id))).status === "same" ? "same" : "done"
  } catch (error) {
    const code = codeOf(error)
    result = REFUSALS.find((one) => one === code) ?? "unanswered"
  }
  if (result === "off") {
    // For this page. An open note takes its text to the ordinary editor first.
    rememberLive(scope, false, { setItem() {}, removeItem() {} })
    note()?.refresh()
  }
  // Whoever asked for it sees it at once, also when they take in changes by hand. What else waits for them goes on waiting when it can.
  if ((result === "done" || result === "same") && !(action === "revert" && waited)) await within(SHOWN_WITHIN, note()?.takeIn() ?? Promise.resolve()).catch(() => {})
  return ended(result)
}

const running = new Map<string, Promise<Outcome>>()
/**
 * It happens once, however often it is pressed. `ids` belongs to the view with
 * the button: pressed again there after a request that got no answer, it asks
 * for the same thing and not for another one.
 */
export function bringBack(deed: Deed, ids: Map<string, string>, means = meansOf(deed)): Promise<Outcome> {
  const key = JSON.stringify([deed.scope, deed.fileId, deed.action, deed.version]),
    now = running.get(key)
  if (now) return now
  const id = ids.get(key) ?? crypto.randomUUID()
  ids.set(key, id)
  const outcome = carryOut(deed, id, means)
    .then((outcome) => {
      if (outcome.result !== "offline" && outcome.result !== "unanswered") ids.delete(key)
      return outcome
    })
    .finally(() => running.delete(key))
  running.set(key, outcome)
  return outcome
}

const WHY: Partial<Record<Outcome["result"], string>> = {
  offline: "there is no connection. Try again when you are online.",
  changed: "this note is changing quickly. Try again in a moment.",
  busy: "this note is changing quickly. Try again in a moment.",
  access: "you cannot change this note any more.",
  archived: "this project is archived. Nobody can change its notes.",
  limit: "this project is full. Make space in it first.",
  "account-limit": "that was a lot in a short time. Try again in a minute.",
}
/** What Restore did, for the person who pressed it. `now` is the number the version has when people typed on in it. */
export function restoreWords({ result, draft }: Outcome, version: number, now = version): string {
  const kept = draft ? " Your private draft is still here, on top of that text." : ""
  if (result === "done") return `Version ${version} is restored for everyone.${kept}`
  if (result === "same") return `The note has the text of version ${version} already.${kept}`
  if (result === "unanswered") return `The server did not answer, so it is not certain that version ${version} is restored. Press Restore again: it happens only once.`
  if (result === "off") return "Not restored: live editing was switched off just now. Close this list and open it again, then restore the version."
  if (result === "changed" && now !== version) return `Not restored: people typed on in version ${version}. It is version ${now} now, with newer text. Look at it again before you restore it.`
  return `Not restored: ${WHY[result] ?? "the server refused it. Copy the text of this version instead."}`
}
/** What Revert did. */
export function revertWords({ result, waits }: Outcome): string {
  if (result === "done") return `Reverted for everyone. Nothing else in the note changed.${waits ? " You see it when you take in changes." : ""}`
  if (result === "same") return "The note does not have this change any more."
  if (result === "unanswered") return "The server did not answer, so it is not certain that this is reverted. Press Revert again: it happens only once."
  if (result === "passage") return "Not reverted: someone changed the same text since. Change it back by hand, or restore an earlier version from the version history."
  if (result === "off") return "Not reverted: live editing was switched off just now. Try again."
  return `Not reverted: ${WHY[result] ?? "the server refused it. Change it back by hand."}`
}
