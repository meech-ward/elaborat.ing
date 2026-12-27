/**
 * What was typed in live notes that are not open now, for whoever reads the
 * project's files (`openText.ts`): private drafts, and text that did not reach
 * the server. Yjs loads only when there is some.
 */
import { accountOf } from "@/features/project-storage/model"
import { keepsNoText, type NewestText } from "@/features/project-storage/openText"
import { liveKnown, rememberLive } from "./enabled"
import { journalKey, journalName, liveDatabase, type LiveDatabase } from "./journal"
import { openNotes } from "./openNotes"
import type { OrdinaryFiles, WholeText } from "./recovery"

type Left = Map<string, (saved: string) => NewestText>
const known = new Map<string, { edits: string; left: Left }>()

export async function leftTexts(scope: string, db: LiveDatabase = liveDatabase(), locks: LockManager = navigator.locks): Promise<Left> {
  const { all, typed, edits } = await db.journals()
  const mine = (key: string) => journalName(key)?.scope === scope
  if (!typed.some(mine)) {
    known.delete(scope)
    if (!all.some(mine)) keepsNoText(scope)
    return new Map()
  }
  const held = new Set((await locks.query()).held?.map(({ name }) => name))
  // The same edits say the same, so typing in an open note does not read everything again and again.
  const now = JSON.stringify([edits.filter((id) => mine(id.replace(/#\d+$/, ""))), [...held].filter((name) => name?.includes(JSON.stringify(scope)))])
  const before = known.get(scope)
  if (before?.edits === now) return before.left
  const { lockName, textLeft } = await import("./recovery")
  const left: Left = new Map()
  for (const note of await textLeft(db, scope)) {
    const others = left.get(note.fileId)
    // An open tab sends what is typed in Live by itself, mostly within seconds: no mark for that in a list.
    if (!note.private && held.has(lockName(journalKey(note)))) {
      left.set(note.fileId, (saved) => ({ ...(others?.(saved) ?? { text: saved, unsaved: null }), typing: true }))
      continue
    }
    left.set(note.fileId, (saved) => {
      const under = others?.(saved),
        text = note.textIn(under?.text ?? saved)
      // A draft that says what the file says is none.
      return { ...under, text, unsaved: text === saved ? null : note.private || under?.unsaved === "private" ? "private" : "waiting" }
    })
  }
  known.set(scope, { edits: now, left })
  return left
}

/** The newest text of every note this device knows something of, for copying, leaving and deleting (`recovery.ts`). */
export async function everyText(scope: string, fileId?: string, db: LiveDatabase = liveDatabase()): Promise<ReadonlyMap<string, WholeText>> {
  if (!(await db.journals()).all.some((key) => journalName(key)?.scope === scope)) return new Map()
  return (await import("./recovery")).wholeTexts(db, scope, fileId)
}

/** How long an action that counts unsent text waits for what is on its way. */
const ARRIVES_WITHIN = 2_000
/**
 * What was typed in Live a moment ago is about to arrive: from a note that was
 * just closed here, or one that is open in another tab. Whoever counts what is
 * only on this device waits a little for it, and counts what is left then.
 */
export async function letArrive(scope: string, db: LiveDatabase = liveDatabase(), locks: LockManager = navigator.locks): Promise<void> {
  const until = Date.now() + ARRIVES_WITHIN,
    pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  await Promise.race([openNotes.closeLeft((key) => (JSON.parse(key) as string[])[0] === scope), pause(ARRIVES_WITHIN)])
  for (;;) {
    const typed = (await db.journals()).typed.filter((key) => journalName(key)?.scope === scope)
    if (!typed.length || Date.now() >= until) return
    const { lockName, textLeft } = await import("./recovery")
    const { held } = await locks.query()
    if (!(await textLeft(db, scope)).some((note) => !note.private && held?.some(({ name }) => name === lockName(journalKey(note))))) return
    await pause(200)
  }
}

/** Takes the live notes of a project or an account from this device: their text here, and what was not sent. */
export async function forgetLiveNotes(mine: (scope: string) => boolean, db: LiveDatabase = liveDatabase()): Promise<void> {
  // One that was just closed would write its last line after this.
  await openNotes.closeLeft((key) => mine((JSON.parse(key) as string[])[0]))
  await db.forget(mine)
}

/**
 * Sends what was typed in live notes that are not open now, for one account:
 * a page that was closed offline, or before its last words arrived. A private
 * draft stays. Where live editing is off meanwhile, the text goes on in the
 * ordinary editor. Returns the projects where something was sent.
 */
export async function sendLeft(account: string, scopes: readonly string[], filesOf: (projectId: string) => OrdinaryFiles, db: LiveDatabase = liveDatabase(), locks: LockManager = navigator.locks): Promise<string[]> {
  const projectOf = (scope: string) => (JSON.parse(scope) as string[])[1]
  const { all, typed } = await db.journals()
  const held = (keys: string[], scope: string) => keys.some((key) => journalName(key)?.scope === scope)
  for (const scope of scopes) if (!held(all, scope)) keepsNoText(scope)
  const some = scopes.filter((scope) => held(typed, scope))
  if (!some.length) return []
  const [{ handOver, sendWaiting }, { SupabaseLiveRemote }, { accountClient, loadClient }] = await Promise.all([import("./recovery"), import("./remote"), import("@/lib/supabase/client")])
  await loadClient()
  const client = accountClient(accountOf(account))
  const on = (scope: string) => liveKnown(scope) === true
  const left = await sendWaiting(db, account, ({ projectId, fileId }) => new SupabaseLiveRemote(client, projectId, fileId), locks, on)
  for (const { scope, reason } of left) if (reason === "off") rememberLive(scope, false)
  for (const scope of some) if (!on(scope)) await handOver(db, scope, filesOf(projectOf(scope)), locks)
  const now = await db.journals()
  return some.filter((scope) => typed.filter((key) => journalName(key)?.scope === scope).length > now.typed.filter((key) => journalName(key)?.scope === scope).length).map(projectOf)
}

/** For one project whose live editing is off, before one of its notes opens. */
export async function handOver(scope: string, files: OrdinaryFiles, db: LiveDatabase = liveDatabase()): Promise<void> {
  const { typed } = await db.journals()
  if (typed.some((key) => journalName(key)?.scope === scope)) await (await import("./recovery")).handOver(db, scope, files)
}
