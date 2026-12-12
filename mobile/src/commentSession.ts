import { commentLength, type CommentCommand, type CommentSheetState } from "../../shared/commentContract"
import { commentCommandScript, readCommentReport } from "./commentBridge"

export type CommentInput = { text: string; selection: { start: number; end: number } }
type View = {
  sheet: CommentSheetState | null
  sending: boolean
  error: string | null
  retryOnly: boolean
  sentCount: number
  input: CommentInput
}
const blank: CommentInput = { text: "", selection: { start: 0, end: 0 } }
const empty: View = { sheet: null, sending: false, error: null, retryOnly: false, sentCount: 0, input: blank }
type Send = Extract<CommentCommand, { action: "send" }>
const keyOf = (sheet: CommentSheetState) => sheet.draftKey ?? sheet.scope

/** Drafts belong to a discussion, not to the lifetime of its native sheet. */
export function createCommentSession(origin: string, capability: string, inject: (js: string) => void, uuid: () => string) {
  const listeners = new Set<() => void>()
  const drafts = new Map<string, CommentInput>()
  const sends = new Map<string, Send>()
  let view = empty
  let pending: CommentCommand | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  function publish(next: View) { view = next; for (const listener of listeners) listener() }
  function reset() {
    clearTimeout(timer)
    pending = null
    if (view !== empty) publish(empty)
  }
  function dispatch(command: CommentCommand) {
    pending = command
    clearTimeout(timer)
    publish({ ...view, sending: true, error: null })
    timer = setTimeout(() => {
      if (pending !== command) return
      if (command.action === "send") publish({ ...view, sending: false, retryOnly: true, error: "Posting has not been confirmed. Retry to check this comment." })
      else reset()
    }, 15_000)
    inject(commentCommandScript(origin, capability, command))
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot: () => view,
    reset,
    edit(scope: string, input: CommentInput) {
      if (view.sheet?.scope !== scope || view.sending || view.retryOnly) return
      const next = { text: input.text, selection: { start: Math.max(0, Math.min(input.text.length, input.selection.start)), end: Math.max(0, Math.min(input.text.length, input.selection.end)) } }
      drafts.set(keyOf(view.sheet), next)
      publish({ ...view, input: next })
    },
    receive(url: string, raw: string) {
      const report = readCommentReport(origin, capability, url, raw)
      if (!report) return false
      if (report.type === "comment-state") {
        const next = report.state
        if (!next) reset()
        else if (view.sheet?.scope === next.scope) publish({ ...view, sheet: next })
        else {
          clearTimeout(timer)
          const key = keyOf(next), saved = sends.get(key)
          pending = saved ? { ...saved, scope: next.scope } : null
          if (saved) sends.set(key, pending as Send)
          const text = next.draft ?? ""
          const input = drafts.get(key) ?? { text, selection: { start: text.length, end: text.length } }
          publish({ ...empty, sheet: next, input, retryOnly: Boolean(saved) })
        }
      } else {
        // An acknowledgement can arrive after dismissal or after compose has
        // become a thread. Clear only the draft belonging to that send ID.
        const retained = [...sends].find(([, command]) => command.id === report.id && command.scope === report.scope)
        if (retained && report.result.ok) {
          const [key, command] = retained
          sends.delete(key)
          if (drafts.get(key)?.text === command.body) drafts.delete(key)
        }
        if (!pending || report.scope !== view.sheet?.scope || report.id !== pending.id) return true
        clearTimeout(timer)
        if (pending.action !== "send") {
          if (report.result.ok) reset()
          else { pending = null; publish({ ...view, sending: false, error: report.result.error }) }
        } else if (report.result.ok) {
          pending = null
          publish({ ...view, input: blank, sending: false, retryOnly: false, error: null, sentCount: view.sentCount + 1 })
        } else publish({ ...view, sending: false, retryOnly: true, error: report.result.error })
      }
      return true
    },
    send(scope: string, body: string) {
      if (view.sending || view.sheet?.scope !== scope || !view.sheet.canWrite || !commentLength(body).sendable) return
      const key = keyOf(view.sheet), saved = sends.get(key)
      if (saved) { if (saved.body === body) dispatch({ ...saved, scope }); return }
      const command: Send = { scope, id: uuid(), action: "send", body }
      drafts.set(key, { ...view.input, text: body })
      sends.set(key, command)
      dispatch(command)
    },
    leave(scope: string, action: "close" | "web" | "reveal") {
      if (view.sending || view.sheet?.scope !== scope || (action === "reveal" && !view.sheet.canReveal)) return
      dispatch({ scope, action, id: uuid(), draft: drafts.get(keyOf(view.sheet))?.text ?? view.input.text })
    },
  }
}
