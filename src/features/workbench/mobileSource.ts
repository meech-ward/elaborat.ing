import * as z from "zod/mini"
import { SOURCE_COMPLETION_LIMIT, SOURCE_TEXT_LIMIT, type SourceCommand, type SourceCompletion, type SourceMeta, type SourceResult, type SourceSelection } from "../../../shared/sourceContract"
import type { NotePlace } from "../source/renderedHistory"
import { parseProjectLocation } from "../navigation/location"

const index = z.int().check(z.nonnegative())
const span = z.object({ start: index, end: index })
const base = { scope: z.uuid(), id: z.uuid(), revision: index }
const commandSchema: z.ZodMiniType<SourceCommand> = z.union([
  z.object({ ...base, action: z.enum(["open", "save", "undo", "redo", "advanced", "close"]) }),
  z.object({ ...base, action: z.literal("patch"), from: index, to: index, insert: z.string().check(z.maxLength(SOURCE_TEXT_LIMIT)), before: span, after: span }),
  z.object({ ...base, action: z.literal("complete"), at: index }),
])

export type SourceEdit = Extract<SourceCommand, { action: "patch" }>
type Snapshot = { revision: number; text: string; dirty: boolean }
export type MobileSourceDocument = Snapshot & {
  projectId: string
  recoveryKey: string
  path: string
  identity: number | object
  editable: boolean
  place(): NotePlace | null
  apply(edit: SourceEdit): boolean
  history(direction: "undo" | "redo"): SourceSelection
  persist(): Promise<void>
  save(): Promise<boolean>
  complete(at: number): Promise<SourceCompletion[]>
  advanced(): void
}
const stale: SourceResult = { ok: false, code: "stale", error: "The document changed. Reopen the current source before editing." }
const blocked: SourceResult = { ok: false, code: "blocked", error: "This source cannot be changed right now." }
const failed = (error: unknown): SourceResult => ({ ok: false, code: "failed", error: error instanceof Error ? error.message : "The workbench could not finish this action." })

function boundary(text: string, at: number) {
  return at >= 0 && at <= text.length && !(at > 0 && at < text.length
    && text.charCodeAt(at - 1) >= 0xd800 && text.charCodeAt(at - 1) <= 0xdbff
    && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff)
}

function validEdit(edit: SourceEdit, text: string) {
  if (edit.from > edit.to || !boundary(text, edit.from) || !boundary(text, edit.to)
    || text.length - (edit.to - edit.from) + edit.insert.length > SOURCE_TEXT_LIMIT) return false
  const after = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
  return edit.before.start <= edit.before.end && boundary(text, edit.before.start) && boundary(text, edit.before.end)
    && edit.after.start <= edit.after.end && boundary(after, edit.after.start) && boundary(after, edit.after.end)
}

type Accepted = Extract<SourceResult, { ok: true }>
type Request = {
  command: string
  running?: Promise<SourceResult>
  result?: SourceResult
  /** Applied to the authoritative buffer. Only the durable draft write may be retried. */
  draft?: Accepted
}

export function installMobileSource(host: EventTarget, read: (checkInput?: boolean) => MobileSourceDocument | null, route: () => string) {
  let disposed = false
  let session: { scope: string; identity: MobileSourceDocument["identity"]; recoveryKey: string; path: string; route: string } | null = null
  let opened = false
  let previous = ""
  const requests = new Map<string, Request>()
  let writing: Request | null = null

  function refresh(force = false, checkInput = force) {
    const doc = disposed ? null : read(checkInput)
    const href = route()
    const location = parseProjectLocation(href)
    const visible = doc && doc.text.length <= SOURCE_TEXT_LIMIT && location.kind === "project"
      && location.projectId === doc.projectId && (!location.path || location.path === doc.path)
    if (!visible || !session || session.identity !== doc.identity || session.recoveryKey !== doc.recoveryKey
      || session.path !== doc.path || session.route !== href) {
      session = visible ? { scope: crypto.randomUUID(), identity: doc.identity, recoveryKey: doc.recoveryKey, path: doc.path, route: href } : null
      requests.clear()
      writing = null
      opened = false
    }
    const meta: SourceMeta | null = session && doc ? { scope: session.scope, recoveryKey: session.recoveryKey, path: doc.path,
      editable: doc.editable, revision: doc.revision, dirty: doc.dirty, inline: true } : null
    const encoded = JSON.stringify(meta)
    if (force || encoded !== previous) {
      previous = encoded
      host.dispatchEvent(new CustomEvent("elaborating:source-state:v1", { detail: meta }))
    }
    return visible ? doc : null
  }

  function success(doc: Snapshot, values?: Partial<Pick<Accepted, "text" | "selection" | "completions">>): Accepted {
    return { ok: true, revision: doc.revision, dirty: doc.dirty, ...values }
  }
  async function run(cmd: SourceCommand, entry: Request, doc: MobileSourceDocument): Promise<SourceResult> {
    const live = () => {
      const next = refresh()
      return session?.scope === cmd.scope ? next : null
    }
    if (entry.draft) {
      if (!doc.editable || doc.revision !== entry.draft.revision) return stale
      await doc.persist()
      return live()?.revision === entry.draft.revision ? entry.draft : stale
    }
    if (cmd.action === "open") {
      opened = true
      const place = doc.place()
      const range = place && ("selection" in place ? place.selection : { anchor: place.top, head: place.top })
      const selection = range && boundary(doc.text, range.anchor) && boundary(doc.text, range.head)
        ? { start: Math.min(range.anchor, range.head), end: Math.max(range.anchor, range.head) } : undefined
      return success(doc, { text: doc.text, selection })
    }
    // Opening the shared source view is not a native edit session. It still uses
    // the scoped document and the same pending-input guard as opening a sheet.
    if (cmd.action === "advanced") { opened = false; doc.advanced(); return success(doc) }
    if (!opened || (cmd.revision !== doc.revision && cmd.action !== "close")) return stale
    if (cmd.action === "close") {
      opened = false
      return success(doc)
    }
    if (cmd.action === "complete") {
      if (!boundary(doc.text, cmd.at)) return stale
      const completions = (await doc.complete(cmd.at)).slice(0, SOURCE_COMPLETION_LIMIT)
      return live()?.revision === cmd.revision ? success(doc, { completions }) : stale
    }
    if (!doc.editable) return blocked
    if (cmd.action === "save") {
      const saved = await doc.save()
      const current = live()
      return !current ? stale : saved ? success(current) : failed(new Error("The file could not be saved. Open the workbench for details."))
    }
    let selection: SourceSelection | undefined
    if (cmd.action === "patch") {
      if (!validEdit(cmd, doc.text) || !doc.apply(cmd)) return stale
    } else if (cmd.action === "undo" || cmd.action === "redo") {
      selection = doc.history(cmd.action)
    }
    const next = live()
    if (!next) return stale
    entry.draft = success(next, selection ? { text: next.text, selection } : undefined)
    await next.persist()
    return live()?.revision === entry.draft.revision ? entry.draft : stale
  }

  async function handle(raw: unknown): Promise<SourceResult> {
    const parsed = commandSchema.safeParse(raw)
    if (!parsed.success) return stale
    const cmd = parsed.data
    const doc = refresh(false, cmd.action === "open" || cmd.action === "advanced")
    if (!doc || !session || cmd.scope !== session.scope) return stale
    const encoded = JSON.stringify(cmd)
    const prior = requests.get(cmd.id)
    if (prior) {
      if (prior.command !== encoded) return stale
      if (prior.running) return prior.running
      if (prior.result) return prior.result
    }
    if (writing && writing !== prior) return { ok: false, code: "blocked", error: "Finish the current source change first." }
    const entry = prior ?? { command: encoded }
    requests.set(cmd.id, entry)
    // The phone sends the next edit after the previous one is acknowledged.
    // Bound duplicate-delivery history, including the last few undo snapshots.
    if (requests.size > 8) requests.delete(requests.keys().next().value!)
    writing = entry
    const promise = run(cmd, entry, doc).catch(failed)
    entry.running = promise
    const result = await promise
    if (result.ok || result.code !== "failed") entry.result = result
    entry.running = undefined
    // After a failed draft transaction, retain the applied operation for an identical retry.
    if (writing === entry && (result.ok || !entry.draft || result.code === "stale")) writing = null
    return result
  }
  const receive = (e: Event) => {
    if (!(e instanceof CustomEvent) || typeof e.detail?.reply !== "function") return
    void handle(e.detail.command).then(e.detail.reply)
  }
  const probe = () => refresh(true)
  host.addEventListener("elaborating:source-command:v1", receive)
  host.addEventListener("elaborating:source-probe:v1", probe)
  refresh(true)
  return {
    refresh,
    dispose() {
      disposed = true
      host.removeEventListener("elaborating:source-command:v1", receive)
      host.removeEventListener("elaborating:source-probe:v1", probe)
      refresh(true)
    },
  }
}
