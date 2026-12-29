import { CloudUpload, LogIn } from "lucide-react"
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react"
import {
  CommentAttachPrompt,
  CommentDraft,
  CommentsPanel,
  CommentsSheet,
  CommentThread,
  EmptyState,
  type CommentsPanelProps,
  type CommentsStatus,
} from "@/features/design-system"
import { useAgentChanges } from "@/features/agent-changes"
import { cn } from "@/lib/utils"
import { anchorView } from "../anchorView"
import { NEEDS_CONNECTION, useCommentsUi, useProjectComments } from "../context"
import type { CommentRequest } from "../controller"
import { installMobileComments } from "../mobileComments"
import { CommentSubmissions } from "../commentSubmissions"
import { afterRender, focusThread, GuestContext, SURFACE, TOGGLE, useFileComments } from "./CommentsSurface"
import { newComments, type ThreadView } from "./threadViews"
import { signUpsEnabled } from "@/features/auth/signupPolicy"

// The comments panel and sheet (CommentsSurface.tsx), in a chunk of their
// own that loads once the project has shown.

/**
 * The comments of the file on screen: the library's panel as an aside
 * beside the editor on a desktop (`compact` false), or its sheet from the
 * bottom on a phone. Always mounted: it moves focus to a thread a marker
 * opens, and reads out what changed. CommentsSurface.tsx answers ⌘⌥M /
 * Ctrl+Alt+M, before this chunk has arrived too.
 */
export function CommentsSurfaceView({ compact, className }: { compact: boolean; className?: string }) {
  const comments = useProjectComments()
  const agentChanges = useAgentChanges()
  const guest = useContext(GuestContext)
  const ui = useCommentsUi()
  const { file, fileId, elementsId, threads, status, views, noun } = useFileComments(comments, ui)
  const controller = comments?.controller ?? null
  const store = comments?.store ?? null
  const open = guest ? guest.open : ui.panelOpen
  const setOpen = (next: boolean) => (guest ? guest.onOpenChange(next) : controller?.setPanelOpen(next))
  const [announcement, setAnnouncement] = useState("")
  const said = useRef(0)
  const say = (text: string) => {
    // A trailing space tells two same messages apart, so both are read out.
    setAnnouncement(`${text}${++said.current % 2 ? "" : " "}`)
  }

  // A marker or a highlight's thread takes the keyboard.
  useEffect(() => controller?.onFocusThread(focusThread), [controller])

  // On a phone the sheet covers the bottom half while a comment is written,
  // and the file ends above it (workbench.css). Once the file has made room,
  // it shows the new comment's text or element there.
  const newRequest = compact && open ? ui.request : null
  useEffect(() => {
    if (!newRequest || !controller) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => controller.revealRequest())
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [controller, newRequest])

  // A list that failed offline loads again when the connection is back.
  const online = comments?.online ?? false
  useEffect(() => {
    for (const id of [fileId, elementsId]) if (store && id && online && store.status(id) === "error") void store.load(id)
  }, [store, fileId, elementsId, online])

  // Comments that arrive from elsewhere are read out: "2 new comments".
  const known = useRef<{ fileId: string | null; ids: Set<string> | null }>({ fileId: null, ids: null })
  const userId = comments?.userId ?? null
  const owner = comments?.owner ?? false
  useEffect(() => {
    if (status !== "loaded") return
    const seen = known.current
    if (seen.fileId !== fileId || !seen.ids) {
      known.current = { fileId, ids: new Set(threads.flatMap((thread) => [...thread.comments, ...(thread.private_answers ?? [])].map((comment) => comment.id))) }
      return
    }
    const count = newComments(threads, seen.ids, { userId, owner })
    for (const thread of threads) for (const comment of [...thread.comments, ...(thread.private_answers ?? [])]) seen.ids.add(comment.id)
    if (count > 0) setAnnouncement(count === 1 ? "1 new comment" : `${count} new comments`)
  }, [fileId, owner, status, threads, userId])

  const [guests] = useState(() => new CommentSubmissions())
  const submissions = controller?.submissions ?? guests
  const [nativeOpen, setNativeOpen] = useState(false)
  const currentComments = useRef(comments)
  useLayoutEffect(() => () => { currentComments.current = null }, [])
  const mobile = useRef<ReturnType<typeof installMobileComments> | null>(null)
  useLayoutEffect(() => {
    currentComments.current = comments
    mobile.current?.refresh()
  })
  useLayoutEffect(() => {
    if (!compact || window !== window.top || !navigator.userAgent.includes("ElaboratingMobile/")) return
    const adapter = installMobileComments(window, () => currentComments.current, () => location.pathname,
      submissions, setNativeOpen)
    mobile.current = adapter
    return () => {
      mobile.current = null
      adapter.dispose()
    }
  }, [compact, submissions])

  // Attach to text: a detached thread of the file on screen waits for the
  // text a Comment action is on (or the whole file), and moves its anchor
  // there. Escape or Cancel leaves it as it was.
  const attaching = ui.attaching !== null && threads.some((thread) => thread.id === ui.attaching) ? ui.attaching : null
  const [attachError, setAttachError] = useState<string | null>(null)
  // The comment sent last from here: when it comes back detached, the prompt says its text changed.
  const [sent, setSent] = useState<string | null>(null)
  const attach = async (threadId: string, request: CommentRequest) => {
    const thread = threads.find((each) => each.id === threadId)
    if (!store || !controller || thread?.file_id !== request.file.fileId) return
    setAttachError(null)
    try {
      await store.moveAnchor(threadId, request.file.fileVersion, request.anchor)
      controller.stopAttach()
      say("Comment attached")
      focusThread(threadId)
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : String(error))
    }
  }
  const onAttach = useEffectEvent((threadId: string, request: CommentRequest) => void attach(threadId, request))
  useEffect(() => controller?.onAttach((threadId, request) => onAttach(threadId, request)), [controller])
  // A thread deleted elsewhere meanwhile is not attached: the Comment actions start comments again.
  useEffect(() => {
    if (ui.attaching !== null && attaching === null) controller?.stopAttach()
  }, [attaching, controller, ui.attaching])
  useEffect(() => {
    if (!attaching || !controller) return
    // Wherever the keyboard is, unless something there takes Escape first (a menu, the source editor's selection).
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      event.preventDefault()
      controller.stopAttach()
      focusThread(attaching)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [attaching, controller])

  if (!comments && !guest) return null
  if (!ui.target && !guest) return null
  if (nativeOpen && compact) return null

  const canWrite = comments?.canWrite ?? false
  const request = ui.request && fileId && (ui.request.file.fileId === fileId || ui.request.file.fileId === elementsId) ? ui.request : null
  const problem = (what: string, error: unknown) => say(`${what}: ${error instanceof Error ? error.message : String(error)}`)

  // "Changed in version n" opens Agent changes at that version of the thread's file.
  const openVersion = (threadId: string) => {
    const threadFile = threads.find((thread) => thread.id === threadId)?.file_id
    if (!agentChanges || !threadFile) return undefined
    return (version: number) => {
      // On a phone the sheet goes, so the view's sheet takes its place.
      if (compact) controller?.setPanelOpen(false)
      agentChanges.show({ fileId: threadFile, version })
    }
  }

  const threadElement = (thread: ThreadView): ReactElement => (
    <CommentThread
      key={thread.id}
      data-thread-id={thread.id}
      anchor={thread.anchor}
      comments={thread.comments}
      privateAnswers={thread.privateAnswers}
      context={thread.source === "link" ? <div className="flex flex-col gap-1 text-xs text-muted-foreground"><p className="font-medium">Link comments{thread.retiredLink ? " · Retired link" : " · Active link"}</p><p>Public discussion. Agent answers here are private to you.</p></div> : <p className="text-xs font-medium text-muted-foreground">Project comments</p>}
      resolved={thread.resolved}
      active={ui.activeThreadId === thread.id}
      canWrite={canWrite && thread.source !== "link"}
      canAskAgent={canWrite && (thread.source !== "link" || owner)}
      onSelect={() => {
        // On a phone the sheet goes, so the commented text shows.
        if (compact) controller?.setPanelOpen(false)
        controller?.reveal(thread.id)
      }}
      onResolve={async () => {
        try {
          await store?.resolve(thread.id)
          if (ui.activeThreadId === thread.id) controller?.select(null)
          say("Thread resolved, moved to Resolved")
        } catch (error) {
          problem("Not resolved", error)
        }
      }}
      onReopen={async () => {
        try {
          await store?.reopen(thread.id)
          say("Thread reopened")
          // It moves back to Open: the keyboard goes with it.
          focusThread(thread.id)
        } catch (error) {
          problem("Not reopened", error)
        }
      }}
      askAgent={thread.askAgent}
      askAgentNote={thread.agentNote}
      onOpenVersion={openVersion(thread.id)}
      onAttach={
        thread.attachable
          ? () => {
              setAttachError(null)
              setSent(null)
              controller?.startAttach(thread.id)
            }
          : undefined
      }
      onAskAgentChange={
        canWrite && (thread.source !== "link" || owner)
          ? async (ask, note) => {
              try {
                await store?.setAskAgent(thread.id, ask, note)
                say(ask ? "Your agent is asked about this thread" : "Your agent is no longer asked")
              } catch (error) {
                problem("Not changed", error)
              }
            }
          : undefined
      }
      onReply={async (body) => {
        const reservation = submissions.begin(thread.id, body)
        await store?.reply(thread.id, reservation.id, body)
        if (submissions.release(thread.id, reservation) && currentComments.current?.store === store) say("Reply sent")
      }}
      initialReply={submissions.readDraft(thread.id)}
      replyPosition={submissions.position(thread.id)}
      onReplyChange={text => submissions.writeDraft(thread.id, text)}
      onCancelReply={() => { submissions.release(thread.id) }}
      onEdit={async (commentId, body) => {
        await store?.edit(commentId, body)
        say("Comment saved")
      }}
      onDelete={async (commentId) => {
        try {
          const result = await store?.deleteComment(commentId)
          say(result?.threadDeleted ? "Comment deleted, and its thread with it" : "Comment deleted")
        } catch (error) {
          problem("Not deleted", error)
        }
      }}
    />
  )

  let draft: ReactNode = null
  if (request && store && controller) {
    draft = (
      <CommentDraft
        key={submissions.formKey(request)}
        initialDraft={submissions.readDraft(request)}
        // One that was put away and is back waits for a click.
        autoFocus={!submissions.typed(request)}
        draftPosition={submissions.position(request)}
        onDraftChange={text => submissions.writeDraft(request, text)}
        anchor={request.anchor.kind === "document" ? { kind: "document", label: `Whole ${noun}` } : anchorView(request.anchor, { attached: true, text: request.text })}
        disabledReason={online ? null : NEEDS_CONNECTION}
        offerAskAgent
        onSubmit={async (body, { askAgent }) => {
          const reservation = submissions.begin(request, body, askAgent)
          const thread = await store.add({ threadId: reservation.id, fileId: request.file.fileId, fileVersion: request.file.fileVersion, anchor: request.anchor, body, askAgent }).catch((error: unknown) => {
            submissions.failed(request)
            throw error
          })
          if (!submissions.release(request, reservation) || currentComments.current?.store !== store || controller.getState().request !== request) return
          controller.finishRequest(thread.id)
          setSent(thread.id)
          say("Comment added")
          focusThread(thread.id)
          // Once the file has placed it (and after the focus above), a comment
          // on text a save removed just before it was sent (an agent's, say)
          // is detached: its text is asked for at once.
          afterRender(() => {
            if (currentComments.current?.store !== store || controller.getState().activeThreadId !== thread.id || !controller.getState().panelOpen) return
            if (thread.anchor.kind !== "text" && thread.anchor.kind !== "section") return
            if (controller.placesFor(thread.file_id).get(thread.id)?.attached === false) controller.startAttach(thread.id)
          })
        }}
        onCancel={() => {
          submissions.release(request)
          controller.finishRequest()
          afterRender(() => document.querySelector<HTMLElement>(SURFACE)?.focus())
        }}
      />
    )
  }

  if (attaching && file && !draft) {
    draft = (
      <CommentAttachPrompt
        key={attaching}
        fileNoun={noun}
        changed={attaching === sent}
        error={attachError}
        size={compact ? "touch" : "default"}
        onAttachToFile={() => void attach(attaching, { file, anchor: { kind: "document" } })}
        onCancel={() => {
          controller?.stopAttach()
          focusThread(attaching)
        }}
        className={cn(compact && "fixed inset-x-3 bottom-[calc(12px+env(safe-area-inset-bottom))] z-30 shadow-panel")}
      />
    )
  }

  let panelStatus: CommentsStatus = "ready"
  if (comments && !online) panelStatus = "offline"
  else if (status === "loading") panelStatus = "loading"
  else if (status === "error") panelStatus = "error"

  const placeholder = guest ? (
    <EmptyState icon={<LogIn />} title="Comments need an account" description={signUpsEnabled ? "Sign up to comment and to read what others say." : "Sign in to comment and to read what others say."} actions={guest.signUp} className="py-10" />
  ) : ui.target && !file ? (
    <EmptyState icon={<CloudUpload />} title="Not synced yet" description={`Comments start once this ${noun} is on the server.`} className="py-10" />
  ) : undefined

  const body: Omit<CommentsPanelProps, "title" | "headingLevel" | "onClose"> = {
    openThreads: views.open.map(threadElement),
    resolvedThreads: views.resolved.map(threadElement),
    status: panelStatus,
    readOnly: comments?.viewer ? true : comments && online && !canWrite && comments.writeBlocked ? comments.writeBlocked : false,
    placeholder,
    draft,
    onCommentOnFile: canWrite && file && controller && !attaching ? () => controller.requestComment({ file, anchor: { kind: "document" } }) : undefined,
    fileNoun: noun,
    onRetry: () => {
      for (const id of [fileId, elementsId]) if (store && id) void store.load(id)
    },
    announcement,
  }

  if (compact) {
    // While a thread's text is picked the sheet steps away, and the prompt floats over the note.
    return (
      <>
        <CommentsSheet open={open && !attaching} onOpenChange={(next) => setOpen(next)} {...body} draft={attaching ? null : draft} />
        {open && attaching && draft}
      </>
    )
  }
  if (!open) return null
  const close = () => {
    setOpen(false)
    document.querySelector<HTMLElement>(TOGGLE)?.focus()
  }
  return (
    <CommentsPanel
      render={<aside aria-label="Comments" tabIndex={-1} data-comments-surface="" />}
      className={cn(
        "h-full shrink-0 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
        className,
      )}
      // Escape closes the panel, as it closes the sheet; a field or a menu in it takes Escape first,
      // and while a thread is being attached Escape gives that up instead (above).
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || attaching || !event.currentTarget.contains(event.target as Node)) return
        if (event.target instanceof HTMLElement && event.target.closest("textarea, input")) return
        event.preventDefault()
        close()
      }}
      {...body}
      onClose={close}
    />
  )
}
