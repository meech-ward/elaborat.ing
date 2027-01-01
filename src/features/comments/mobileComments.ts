import * as z from "zod/mini"
import { commentLength, COMMENT_MAX_LENGTH, COMMENT_SHEET_LIMIT, type CommentCommand, type CommentResult, type CommentSheetState } from "../../../shared/commentContract"
import { parseProjectLocation } from "../navigation/location"
import type { ProjectCommentsValue } from "./context"
import type { CommentSubmissions, Submission } from "./commentSubmissions"
import { fileNoun, threadViews } from "./ui/threadViews"

type MobileComments = Pick<ProjectCommentsValue, "userId" | "owner" | "viewer" | "editor" | "canWrite" | "online" | "writeBlocked" | "controller">
  & { store: Pick<ProjectCommentsValue["store"], "add" | "reply" | "threads" | "projectId"> }
const command: z.ZodMiniType<CommentCommand> = z.union([
  z.object({ scope: z.uuid(), id: z.uuid(), action: z.literal("send"), body: z.string().check(z.maxLength(COMMENT_MAX_LENGTH * 2)) }),
  z.object({ scope: z.uuid(), id: z.uuid(), action: z.enum(["close", "web", "reveal", "attach"]), draft: z.optional(z.string().check(z.maxLength(COMMENT_MAX_LENGTH * 2))) }),
])
const stale = { ok: false, expired: true, error: "This discussion has changed. Open it again." } as const
const eventName = (name: string) => `elaborating:comment-${name}:v1`

/** A single focused operation. The web editor retains the anchor, identity and saved version. */
function selection(comments: MobileComments, route: string) {
  const { target, panelOpen, request, activeThreadId, attaching } = comments.controller.getState()
  const file = target?.file
  if (!file || !panelOpen || attaching || fileNoun(file.path) !== "note") return null
  const location = parseProjectLocation(route)
  if (location.kind !== "project" || location.projectId !== comments.store.projectId || (location.path && location.path !== file.path)) return null
  if (request) {
    if (request.file.fileId !== file.fileId || request.anchor.kind !== "text") return null
    return { file, request, thread: null }
  }
  const thread = activeThreadId ? comments.store.threads(file.fileId).find(row => row.id === activeThreadId) : null
  if (!thread || thread.file_id !== file.fileId || thread.resolved_at) return null
  // If the web host supplies separate link discussions or private messages,
  // their additional context stays in the full discussion panel.
  if ("source" in thread && thread.source === "link") return null
  if ("private_answers" in thread && Array.isArray(thread.private_answers) && thread.private_answers.length) return null
  return { file, request: null, thread }
}

type Target = NonNullable<ReturnType<typeof selection>>
function describe(comments: MobileComments, target: Target, scope: string, submissions: CommentSubmissions): CommentSheetState {
  const { file, request, thread } = target
  const view = thread ? threadViews([thread], comments.controller.placesFor(file.fileId), comments, "note").open[0] : undefined
  const anchor = view?.anchor
  const quote = request?.text ?? (request?.anchor.kind === "text" ? request.anchor.quote.exact : undefined)
    ?? (anchor?.kind === "text" ? anchor.quote : anchor?.kind === "section" ? anchor.heading : "Whole note")
  const placed = thread ? comments.controller.placesFor(file.fileId).get(thread.id) : undefined
  return {
    scope,
    draftKey: JSON.stringify([comments.userId, comments.store.projectId, file.fileId, request ? submissions.formKey(request) : thread!.id]),
    draft: submissions.readDraft(request ?? thread!.id),
    mode: request ? "compose" : "thread", fileName: file.path, quote,
    canAttach: Boolean(view?.attachable && comments.canWrite && comments.online && !comments.viewer),
    attached: !view?.detached, canReveal: Boolean(placed?.attached && placed.range),
    canWrite: comments.canWrite, writeBlocked: comments.canWrite ? null : comments.writeBlocked ?? "You can read comments in this project.",
    messages: view?.comments.map(entry => {
      const name = entry.author?.name ?? "Deleted account"
      return { id: entry.id, author: entry.viaAgent ? `${entry.agent ?? "Agent"} for ${name}` : name, body: entry.body ?? "Comment deleted" }
    }) ?? [],
  }
}

/** Keep a mounted composer when new replies push its thread over the wire budget. */
function boundedSheet(state: CommentSheetState, alreadyShowing: boolean): CommentSheetState | null {
  const messages = state.messages
  const header = { ...state, messages: [] }
  const headerLength = JSON.stringify(header).length
  let size = headerLength
  let start = messages.length
  while (start > 0) {
    const length = JSON.stringify(messages[start - 1]).length + (start < messages.length ? 1 : 0)
    if (size + length > COMMENT_SHEET_LIMIT) break
    size += length
    start--
  }
  if (start === 0 && size <= COMMENT_SHEET_LIMIT) return state
  if (!alreadyShowing || state.mode !== "thread") return null
  size += JSON.stringify({ ...header, moreMessages: true }).length - headerLength
  while (size > COMMENT_SHEET_LIMIT && start < messages.length) {
    size -= JSON.stringify(messages[start]).length + (start + 1 < messages.length ? 1 : 0)
    start++
  }
  return size <= COMMENT_SHEET_LIMIT ? { ...state, moreMessages: true, messages: messages.slice(start) } : null
}

type Session = {
  key: string
  userId: string
  store: MobileComments["store"]
  controller: MobileComments["controller"]
  target: Target
  route: string
  pending?: { commandId: string; body: string; reservation: Submission; saving?: Promise<CommentResult>; saved: boolean }
}

/** Installed only in the top workbench. A missing native listener leaves the ordinary comments UI in charge. */
export function installMobileComments(host: EventTarget, context: () => MobileComments | null, route: () => string,
  submissions: CommentSubmissions, present: (show: boolean) => void) {
  let session: Session | null = null
  let webController: ProjectCommentsValue["controller"] | null = null
  let previous: string | undefined
  let disposed = false

  function current(session: Session, value: MobileComments | null, target: Target | null) {
    return Boolean(value && target && value.userId === session.userId && value.store === session.store
      && value.controller === session.controller && route() === session.route
      && target.file.fileId === session.target.file.fileId && target.request === session.target.request
      && target.thread?.id === session.target.thread?.id)
  }
  function emit(state: CommentSheetState | null, serialized: string, force: boolean) {
    if (previous !== serialized || force) {
      previous = serialized
      host.dispatchEvent(new CustomEvent(eventName("state"), { detail: state }))
    }
    present(Boolean(state))
  }
  function refresh(force = false) {
    if (disposed) return
    const value = context()
    if (webController !== value?.controller || !value?.controller.getState().panelOpen) webController = null
    const target = value && !webController ? selection(value, route()) : null
    let accepted = false
    if (target) host.dispatchEvent(new CustomEvent(eventName("supported"), { detail: { accept: () => { accepted = true } } }))
    if (value && target && accepted) {
      const alreadyShowing = session !== null && current(session, value, target)
      if (!session || !alreadyShowing) {
        session = { key: crypto.randomUUID(), userId: value.userId, store: value.store, controller: value.controller, target, route: route() }
      }
      const state = boundedSheet(describe(value, target, session.key, submissions), alreadyShowing)
      if (state) {
        emit(state, JSON.stringify(state), force)
        return
      }
      webController = value.controller
    }
    session = null
    emit(null, "null", force)
  }
  async function handle(raw: unknown): Promise<CommentResult> {
    const parsed = command.safeParse(raw)
    const value = context()
    const target = value ? selection(value, route()) : null
    const active = session
    if (!parsed.success || !value || !target || !active || active.key !== parsed.data.scope || !current(active, value, target)) return stale
    const data = parsed.data
    if (data.action !== "send" && data.draft !== undefined) submissions.writeDraft(target.request ?? target.thread!.id, data.draft)
    if (data.action === "attach") {
      if (!target.thread || !describe(value, target, active.key, submissions).canAttach) return stale
      // The shared editor owns replacement selection and the final anchor.
      // Starting the picker does not change the thread or its stored quote.
      value.controller.startAttach(target.thread.id)
      refresh()
      return { ok: true }
    }
    if (data.action === "web") {
      webController = value.controller
      refresh()
      return { ok: true }
    }
    if (data.action === "close" || data.action === "reveal") {
      if (data.action === "reveal" && !describe(value, target, active.key, submissions).canReveal) return stale
      value.controller.setPanelOpen(false, true)
      if (data.action === "reveal" && target.thread) value.controller.reveal(target.thread.id)
      refresh()
      return { ok: true }
    }
    if (data.action !== "send") return stale
    const last = active.pending
    if (last && (last.commandId === data.id || !last.saved)) {
      if (data.body !== last.body || data.id !== last.commandId) return { ok: false, error: "Retry the original comment to confirm it was sent." }
      if (last.saving) return last.saving
      if (last.saved) return { ok: true }
    }
    // A refusal on retry cannot rule out a successful earlier request.
    const refused = (error: string): CommentResult => last && !last.saved
      ? { ok: false, error }
      : { ok: false, error, notSubmitted: true }
    if (!value.canWrite || !value.online || value.viewer) return refused(value.writeBlocked ?? "You can read comments in this project.")
    if (!commentLength(data.body).sendable) return refused("Enter a comment within the character limit.")
    const owner = target.request ?? target.thread!.id
    const reservation = submissions.begin(owner, data.body.trim(), false, data.id)
    const attempt: NonNullable<Session["pending"]> = { commandId: data.id, body: data.body, reservation, saved: false }
    active.pending = attempt
    const save = async (): Promise<CommentResult> => {
      try {
        if (target.request) {
          const request = target.request
          const thread = await value.store.add({ threadId: reservation.id, fileId: request.file.fileId,
            fileVersion: request.file.fileVersion, anchor: request.anchor, body: reservation.body })
          const latest = context()
          const completed = submissions.release(owner, reservation)
          if (completed && session === active && current(active, latest, latest && selection(latest, route()))) value.controller.finishRequest(thread.id)
        } else if (target.thread) {
          await value.store.reply(target.thread.id, reservation.id, reservation.body)
          submissions.release(owner, reservation)
        }
        attempt.saved = true
        refresh()
        return { ok: true }
      } catch (error) {
        submissions.failed(owner)
        if (session !== active) return stale
        return { ok: false, error: error instanceof Error ? error.message : "The comment could not be sent." }
      } finally {
        attempt.saving = undefined
      }
    }
    attempt.saving = save()
    return attempt.saving
  }

  const probe = () => refresh(true)
  const receive = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail?.reply !== "function") return
    void handle(event.detail.command).then(event.detail.reply)
  }
  host.addEventListener(eventName("probe"), probe)
  host.addEventListener(eventName("command"), receive)
  refresh()
  return {
    refresh,
    dispose() {
      disposed = true
      session = null
      host.removeEventListener(eventName("probe"), probe)
      host.removeEventListener(eventName("command"), receive)
      emit(null, "null", false)
    },
  }
}
