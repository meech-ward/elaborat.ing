import { commentLength, type CommentCommand, type CommentSheetState } from "../../shared/commentContract"
import { commentCommandScript, readCommentReport } from "./commentBridge"

type View = {
  sheet: CommentSheetState | null
  sending: boolean
  error: string | null
  retryOnly: boolean
  sentCount: number
}
const empty: View = { sheet: null, sending: false, error: null, retryOnly: false, sentCount: 0 }

/** One open discussion, with at most one unacknowledged submission. */
export function createCommentSession(origin: string, capability: string, inject: (js: string) => void, uuid: () => string) {
  const listeners = new Set<() => void>()
  let view = empty
  let pending: CommentCommand | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  function publish(next: View) {
    view = next
    for (const listener of listeners) listener()
  }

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
      if (command.action === "send") {
        publish({ ...view, sending: false, retryOnly: true, error: "Posting hasn’t been confirmed. Retry to check this comment." })
      } else {
        reset()
      }
    }, 15_000)
    inject(commentCommandScript(origin, capability, command))
  }

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot: () => view,
    reset,
    receive(url: string, raw: string) {
      const report = readCommentReport(origin, capability, url, raw)
      if (!report) return false
      if (report.type === "comment-state") {
        const next = report.state
        if (!next) reset()
        else if (view.sheet?.scope === next.scope) publish({ ...view, sheet: next })
        else {
          clearTimeout(timer)
          pending = null
          publish({ ...empty, sheet: next })
        }
      } else if (pending && report.scope === view.sheet?.scope && report.id === pending.id) {
        clearTimeout(timer)
        if (pending.action !== "send") {
          if (report.result.ok) reset()
          else {
            pending = null
            publish({ ...view, sending: false, error: report.result.error })
          }
        } else if (report.result.ok) {
          pending = null
          publish({ ...view, sending: false, retryOnly: false, error: null, sentCount: view.sentCount + 1 })
        } else {
          publish({ ...view, sending: false, retryOnly: true, error: report.result.error })
        }
      }
      return true
    },
    send(scope: string, body: string) {
      if (view.sending || view.sheet?.scope !== scope || !view.sheet.canWrite || !commentLength(body).sendable) return
      if (pending?.action === "send") {
        if (pending.body === body) dispatch(pending)
        return
      }
      dispatch({ scope, id: uuid(), action: "send", body })
    },
    leave(scope: string, action: "close" | "web" | "reveal") {
      if (view.sending || view.sheet?.scope !== scope || (action === "reveal" && !view.sheet.canReveal)) return
      dispatch({ scope, action, id: uuid() })
    },
  }
}
