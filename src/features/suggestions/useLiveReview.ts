import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import type { LiveBinding } from "@/features/collaboration/binding"
import type { CommentMark } from "@/features/comments"
import type { WorkspaceStore } from "@/features/workbench/workspaceStore"
import type { StoreState } from "@/lib/documentStore"
import { moduleLoader } from "@/lib/moduleLoader"
import { accountClient, loadedClient } from "@/lib/supabase/client"
import type { LiveReviewBinding } from "./openLiveReview"

/** Loads with the live text it is about, and never without it. */
const liveReviewCode = moduleLoader(() => import("./openLiveReview"))
type Code = Awaited<ReturnType<typeof liveReviewCode.load>>
/** Several notifications tell of one change of the project. */
const LOOK_AFTER = 150
/** What the ids of a suggestion's marks start with, beside those of comments. */
const MARK = "suggestion:"

/**
 * The notes someone was suggesting in when their view of it went away, and
 * when. A renamed note comes back under its new name, and what they type there
 * must not land in the note itself.
 */
const left = new Map<string, number>()
const COMES_BACK = 10_000

const never = () => () => {}
const NO_MARKS: readonly CommentMark[] = []

/** The suggestions on a note whose text is live, or null while there are none to speak of: an ordinary note, or code still on its way. */
export function useLiveReview({ active, binding, client, fileId, format, canDecide, canPropose, showUnsent, resume }: {
  /** The note is on screen. One behind another tab asks for its suggestions when it is shown. */
  active: boolean
  binding: LiveBinding | null
  client: WorkspaceStore
  fileId: string | undefined
  format: StoreState["format"]
  /** The person's role lets them edit the note, and so accept and decline. */
  canDecide: boolean
  /** They may suggest now. Whoever may not any more sees the note as it is, and goes on suggesting when they may again. */
  canPropose: boolean
  /** A deleted note still shows this person's unsent proposal, read only. */
  showUnsent: boolean
  /** They were suggesting in the ordinary review when the note went live, and go on with it. */
  resume: boolean
}) {
  const [held, setHeld] = useState<{ binding: LiveBinding; open: LiveReviewBinding } | null>(null)
  const [code, setCode] = useState<Code | null>(null)
  // Asked for once, the code goes on loading behind another tab, whose menu names its actions.
  const [wanted, setWanted] = useState(false)
  if (active && binding && !wanted) setWanted(true)
  useEffect(() => {
    if (!wanted || code) return
    let again: ReturnType<typeof setTimeout> | undefined
    let gone = false
    const load = () => {
      liveReviewCode.load().then(
        (loaded) => {
          if (!gone) setCode(loaded)
        },
        () => {
          if (!gone) again = setTimeout(load, 5_000)
        },
      )
    }
    load()
    return () => {
      gone = true
      clearTimeout(again)
    }
  }, [code, wanted])
  /** The note has been on screen with its suggestions, and follows them from then on. */
  const asked = useRef(false)
  const { persistenceKey: scope, projectId } = client
  const userId = client.sharedReviews?.userId
  const role = useRef(canDecide)
  const resumes = useRef(resume)
  /** The same as `left` for this view, whose note is another file once it was deleted and recovered. */
  const leftHere = useRef(0)
  useEffect(() => {
    resumes.current = resume
  }, [resume])
  useEffect(() => {
    role.current = canDecide
    held?.open.allow(canDecide)
  }, [canDecide, held])
  useEffect(() => {
    if (!code || !binding || !projectId || !fileId || !userId) return
    const key = JSON.stringify([scope, fileId])
    const open = code.openLiveReview({ client: accountClient(userId), main: loadedClient(), scope, projectId, fileId, userId, canDecide: role.current, format, binding })
    if (resumes.current || Date.now() - (left.get(key) ?? leftHere.current) < COMES_BACK) open.start()
    left.delete(key)
    leftHere.current = 0
    setHeld({ binding, open })
    let soon: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      soon = undefined
      if (asked.current && document.visibilityState !== "hidden") open.refresh()
    }
    const changed = () => (soon ??= setTimeout(look, LOOK_AFTER))
    const stop = client.subscribe((change) => {
      if (change === "files") changed()
    })
    const stopReviews = client.sharedReviews?.subscribe?.(changed)
    const seen = () => (document.visibilityState === "hidden" ? void open.flush() : look())
    window.addEventListener("online", look)
    window.addEventListener("focus", look)
    document.addEventListener("visibilitychange", seen)
    return () => {
      clearTimeout(soon)
      stop()
      stopReviews?.()
      window.removeEventListener("online", look)
      window.removeEventListener("focus", look)
      document.removeEventListener("visibilitychange", seen)
      if (open.snapshot().suggesting) left.set(key, (leftHere.current = Date.now()))
      open.dispose()
      setHeld(null)
    }
  }, [binding, client, code, fileId, format, projectId, scope, userId])

  const current = held?.binding === binding ? held : null,
    open = current?.open ?? null
  // The code can arrive behind another tab: the suggestions are asked for when the note is shown.
  useEffect(() => {
    if (!active || !open) return
    asked.current = true
    open.refresh()
  }, [active, open])
  const now = useSyncExternalStore(open?.subscribe ?? never, () => open?.snapshot() ?? null)
  const suggesting = Boolean(now?.suggesting && (canPropose || (showUnsent && !now.kept)))
  const shown = useMemo(() => now && (now.suggesting === suggesting ? now : { ...now, suggesting }), [now, suggesting])
  const proposal = suggesting && open ? open.text : null

  // Whoever may only suggest writes suggestions from the start.
  const began = useRef<LiveReviewBinding | null>(null)
  useEffect(() => {
    if (!open || began.current === open || canDecide || !canPropose) return
    began.current = open
    open.start()
  }, [canDecide, canPropose, open])

  /** Marks of the suggestions in the text on screen, and of the note's comments where they are in it. */
  const marks = useCallback(
    (comments: readonly CommentMark[], commentSource: string): { marks: readonly CommentMark[]; source: string } => {
      if (!shown || !code) return { marks: comments, source: commentSource }
      const { base, suggestions, proposed } = shown
      if (!suggestions.length) return { marks: comments, source: commentSource }
      const inTheirs = new Set(shown.inOthers.map(({ id }) => id))
      const label = (id: string) => {
        const { you, name } = shown.maker(id)
        return you ? "You suggest this" : inTheirs.has(id) ? `${name ?? "Someone"} and you suggest this` : `${name ?? "Someone"} suggests this`
      }
      const places = suggesting ? code.proposedRanges(suggestions) : new Map(suggestions.map(({ id, from, to }) => [id, { from, to }]))
      const own = [...places].flatMap(([id, range]): CommentMark[] =>
        range.from < range.to ? [{ id: MARK + id, kind: "text", ...range, active: false, suggestion: suggesting ? label(id) : `${label(id).replace(" this", "")} a change here` }] : [])
      // The comments were placed a moment ago: the next ones are for this text.
      const known = commentSource === base ? comments : NO_MARKS
      const placed = suggesting
        ? known.map((mark) => ({ ...mark, from: code.toProposed(suggestions, mark.from, "start"), to: code.toProposed(suggestions, mark.to, "end") })).filter(({ from, to }) => from < to)
        : known
      return { marks: [...placed, ...own].sort((a, b) => a.from - b.from || a.to - b.to), source: suggesting ? proposed : base }
    },
    [code, shown, suggesting],
  )
  /** A passage of the text on screen, in the note. Null when some of it is only suggested, or the text changed just now. */
  const inNote = useCallback(
    (range: { from: number; to: number }, source: string) => {
      const now = open?.review.snapshot()
      if (!now || !code || source !== now.proposed) return null
      const place = code.toNote(now.suggestions, range)
      return place && { ...place, source: now.base }
    },
    [code, open],
  )
  /** Where a place of the note is in the text on screen while suggesting. */
  const onScreen = useCallback(
    (offset: number, edge: "start" | "end") => (code && open ? code.toProposed(open.review.snapshot().suggestions, offset, edge) : offset),
    [code, open],
  )
  const [chosen, setChosen] = useState<{ id: string; turn: number; focus: boolean } | null>(null)
  /** Opens the panel at a mark's suggestion, and takes the keyboard there when `focus`. False for a comment's mark. */
  const choose = useCallback((mark: string, focus = false) => {
    if (!mark.startsWith(MARK)) return false
    setChosen((before) => ({ id: mark.slice(MARK.length), turn: (before?.turn ?? 0) + 1, focus }))
    return true
  }, [])
  /** Where a suggestion is in the text on screen. */
  const placeOf = useCallback(
    (id: string) => {
      const now = open?.review.snapshot()
      if (!now || !code) return null
      if (suggesting) return code.proposedRanges(now.suggestions).get(id) ?? null
      const item = now.suggestions.find((one) => one.id === id)
      return item ? { from: item.from, to: item.to } : null
    },
    [code, open, suggesting],
  )
  const Panel = code?.LiveSuggestionsPanel ?? null
  return useMemo(
    () => (open && shown && Panel ? { open, shown, suggesting, proposal, marks, inNote, onScreen, chosen, choose, placeOf, Panel } : null),
    [Panel, choose, chosen, inNote, marks, onScreen, open, placeOf, proposal, shown, suggesting],
  )
}
