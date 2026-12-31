import { History, X } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react"
import { createPortal } from "react-dom"
import { typedIn } from "@/lib/typedIn"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { absoluteTime, confirmAction, EmptyState, FloatingPanel, IconButton, relativeTime } from "@/features/design-system"
import { useFileHistory } from "@/features/file-history/context"
import { useCommentsUi, useProjectComments } from "@/features/comments"
import { useSidePanelSlot } from "@/features/workbench/tabline"
import { cn } from "@/lib/utils"
import type { LiveBinding, LiveChanges } from "../binding"
import type { Kept } from "../kept"
import { PASSAGES, type Passage } from "../sinceLooked"
import type { LiveControlProps, LiveHeaderNote } from "./header"
import { Count, useNow } from "./People"
import { authorsOf, changesWords, keptWords, trimmed, wholeWords } from "./words"

const NONE: LiveChanges = { passages: [], waiting: false, lookedAt: 0 }
const never = () => () => {}
function useChanges(binding: LiveBinding | null): LiveChanges {
  return useSyncExternalStore(binding?.changes.subscribe ?? never, () => binding?.changes.snapshot() ?? NONE)
}

/** "3 changes" beside the state, and the panel it opens. */
export function ChangesButton({ note, saves, open, setOpen, round = false }: LiveControlProps & { round?: boolean }) {
  const { binding, kept } = note.live
  const changes = useChanges(binding)
  const button = useRef<HTMLButtonElement>(null)
  const from = useRef<HTMLElement | null>(null)
  const { short, long, name } = changesWords(changes)
  const number = changes.waiting ? changes.passages.filter(({ waiting }) => waiting).length : changes.passages.length
  const shown = open === "changes"
  const press = {
    ref: button,
    "aria-pressed": shown,
    // The next update can arrive while this button is being read. Keep
    // the writer's unresolved passage first until they decide about it.
    "aria-label": kept.length > 0 ? keptWords(kept.length) : number > 0 ? name : "No changes",
    "aria-description": kept.length > 0 && number > 0 ? name : undefined,
    "data-live-changes": "",
    onPointerDownCapture: (event: React.PointerEvent) => {
      if (!shown) from.current = event.pointerType === "touch" ? null : typedIn()
    },
    onKeyDownCapture: () => { from.current = null },
    onClick: () => setOpen(shown ? null : "changes"),
  }
  return (
    <>
      {(number > 0 || kept.length > 0 || shown) &&
        (round ? (
          <Button
            {...press}
            variant="outline"
            size="icon-lg"
            className="relative rounded-full border-panel-border bg-panel text-foreground shadow-[0_6px_18px_var(--shadow)] max-[374px]:hidden aria-pressed:bg-accent-soft aria-pressed:text-accent-soft-text"
          >
            <History aria-hidden="true" />
            {number + kept.length > 0 && <Count>{number + kept.length}</Count>}
          </Button>
        ) : (
          <Button {...press} variant="ghost" size="sm" className={cn("gap-1.5 px-2 text-foreground aria-pressed:bg-accent-soft aria-pressed:text-accent-soft-text", saves ? "@max-[570px]/header:hidden" : "@max-[480px]/header:hidden")}>
            <History aria-hidden="true" className="text-muted-foreground" />
            {number > 0 && !kept.length ? (
              <>
                <span className="font-mono tabular-nums @[700px]/header:hidden">{number}</span>
                <span className="hidden @[700px]/header:inline @[900px]/header:hidden">{short}</span>
                <span className="hidden max-w-[260px] truncate @[900px]/header:inline">{long}</span>
              </>
            ) : (
              // Without live text there is no state beside it that says so.
              <span className="font-mono tabular-nums">{kept.length}{(!binding || number > 0) && " left out"}</span>
            )}
          </Button>
        ))}
      {shown && <ChangesSurface note={note} changes={changes} phone={round} button={button} from={from} onClose={() => setOpen(null)} />}
    </>
  )
}

/** Beside the editor on a desktop, from the bottom on a phone, as the comments are. Only one of the two is open. */
export function ChangesSurface({
  note,
  changes,
  phone,
  button,
  from: editorRef,
  onClose,
}: {
  note: LiveHeaderNote
  changes: LiveChanges
  phone: boolean
  button?: RefObject<HTMLButtonElement | null>
  from?: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const slot = useSidePanelSlot()
  const comments = useProjectComments()?.controller
  const commentsOpen = useCommentsUi().panelOpen
  const panel = useRef<HTMLElement>(null)
  const latest = useRef(onClose)
  useEffect(() => {
    latest.current = onClose
  })
  const alone = useRef(false)
  useEffect(() => {
    if (!commentsOpen) alone.current = true
    else if (alone.current) latest.current()
    else comments?.setPanelOpen(false)
  }, [comments, commentsOpen])
  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
  }, [])
  const close = (resume = true) => {
    onClose()
    const editor = editorRef?.current
    if (editorRef) editorRef.current = null
    // Closing or marking changes seen with the mouse resumes the edit.
    // Escape continues keyboard navigation in the header.
    if (resume && editor?.isConnected && editor.checkVisibility()) {
      editor.focus({ preventScroll: true })
      return
    }
    // Where there is no room for the button, the panel was opened from the state's menu. In a small window both
    // come back only once the header is as wide as it was.
    const giveBack = (frames: number) => {
      const back = [button?.current, document.querySelector<HTMLElement>("[data-live-state]")].find((element) => element?.checkVisibility())
      if (back) back.focus({ preventScroll: true })
      else if (frames > 0 && document.activeElement === document.body) requestAnimationFrame(() => giveBack(frames - 1))
    }
    requestAnimationFrame(() => giveBack(60))
  }
  if (phone)
    return (
      <Sheet open onOpenChange={(next) => !next && onClose()}>
        <SheetContent side="bottom" showCloseButton={false} className="flex flex-col gap-0 data-[side=bottom]:h-[75svh] rounded-t-panel p-0 pb-[env(safe-area-inset-bottom)]">
          <Body note={note} changes={changes} phone title={<SheetTitle className="text-[15px] font-semibold">What changed</SheetTitle>} onClose={onClose} />
        </SheetContent>
      </Sheet>
    )
  if (!slot) return null
  return createPortal(
    <FloatingPanel
      ref={panel as RefObject<HTMLDivElement | null>}
      render={<aside aria-label="What changed" tabIndex={-1} />}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return
        event.preventDefault()
        close(false)
      }}
      className="flex h-full w-[320px] max-w-full shrink-0 max-[1000px]:w-[270px] flex-col overflow-hidden outline-none"
    >
      <Body note={note} changes={changes} phone={false} title={<h2 className="text-[13px] font-semibold">What changed</h2>} onClose={() => close()} />
    </FloatingPanel>,
    slot,
  )
}

function Body({ note, changes, phone, title, onClose }: { note: LiveHeaderNote; changes: LiveChanges; phone: boolean; title: React.ReactNode; onClose: () => void }) {
  const now = useNow()
  const showHistory = useFileHistory()
  const { live, path } = note
  const { binding, kept } = live
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { passages, waiting, lookedAt } = changes
  const top = useRef<HTMLDivElement>(null)
  // The button that took them in goes with them: the keyboard stays in the panel.
  const pressed = useRef(false)
  useEffect(() => {
    if (busy || !pressed.current) return
    if (document.activeElement === document.body) top.current?.focus({ preventScroll: true })
    else if (waiting) return
    pressed.current = false
  }, [busy, waiting])
  const takeIn = async () => {
    pressed.current = true
    setBusy(true)
    setProblem(null)
    try {
      await binding!.takeIn()
    } catch (error) {
      setProblem((error as Error).message)
    }
    setBusy(false)
  }
  const listed = waiting ? passages.filter((passage) => passage.waiting) : passages
  const seen = waiting ? passages.filter((passage) => !passage.waiting) : []
  const size = phone ? "touch" : "sm"
  return (
    <>
      <div ref={top} tabIndex={-1} className={cn("flex shrink-0 items-center gap-2 border-b border-border outline-none", phone ? "h-14 pr-2.5 pl-4" : "h-12 pr-2 pl-3.5")}>
        <History aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        {title}
        {listed.length > 0 && <span className="font-mono text-xs text-dim tabular-nums">{listed.length}</span>}
        <IconButton label="Close" className={cn("ml-auto", phone && "size-10 [&_svg]:size-5")} onClick={onClose}>
          <X />
        </IconButton>
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto", phone ? "p-4" : "p-3")}>
        {kept.length > 0 && (
          <section aria-label="Your passages that are not in the note" className="flex flex-col gap-2">
            <p className="text-[13px] leading-snug">
              Someone else changed {kept.length === 1 ? "a passage" : "passages"} that you changed too. The note has their words. Yours {kept.length === 1 ? "is" : "are"} kept here until you choose.
            </p>
            {kept.map((passage, index) => (
              <KeptPassage key={`${index}:${passage.before}`} passage={passage} note={note} size={size} />
            ))}
          </section>
        )}
        {listed.length > 0 && (
          <>
            <div className="flex flex-col gap-2">
              <p className="text-xs leading-snug text-muted-foreground">
                {waiting
                  ? "Others wrote this. It is not on your screen yet. A private draft of yours stays private."
                  : `Written by others since you last looked, ${relativeTime(new Date(lookedAt), now)}.`}
              </p>
              {waiting ? (
                <Button size={phone ? "touch" : "default"} disabled={busy} onClick={() => void takeIn()}>
                  Take in changes
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size={phone ? "touch" : "default"}
                  onClick={() => {
                    binding!.seen()
                    onClose()
                  }}
                >
                  Mark as seen
                </Button>
              )}
              {waiting && problem && <p role="status" className="text-xs leading-snug">{problem}</p>}
            </div>
            {listed.length > PASSAGES && (
              <p className="text-[13px] leading-snug">
                {listed.length} passages changed. The first {PASSAGES} are here.{" "}
                {showHistory && (
                  <Button variant="link" size="inline" className="text-[13px]" onClick={() => showHistory(path)}>
                    Open the version history
                  </Button>
                )}
              </p>
            )}
            <Passages list={listed} now={now} note={note} phone={phone} onClose={onClose} />
          </>
        )}
        {seen.length > 0 && (
          <>
            <p className="text-xs leading-snug text-muted-foreground">Already on your screen</p>
            <Passages list={seen} now={now} note={note} phone={phone} onClose={onClose} />
          </>
        )}
        {!kept.length && !passages.length && (
          <EmptyState icon={<History />} title="Nothing new" description="What others change while you are away is listed here." className="py-10" />
        )}
      </div>
    </>
  )
}

function Passages({ list, now, note, phone, onClose }: { list: readonly Passage[]; now: Date; note: LiveHeaderNote; phone: boolean; onClose: () => void }) {
  const showHistory = useFileHistory()
  const show = (passage: Passage) => {
    const place = note.live.binding?.placeOf(passage.id)
    if (!place) return note.onNotice("That passage has changed again.")
    if (phone) onClose()
    note.onShow(place)
  }
  return (
    <ul className="flex flex-col gap-2">
      {list.slice(0, PASSAGES).map((passage) => (
        <li key={passage.id} data-live-passage="" className="flex flex-col gap-1.5 rounded-menu border border-border p-2.5">
          <p className="flex min-w-0 items-baseline gap-2 text-xs">
            <span className="min-w-0 truncate font-semibold">{authorsOf(passage)}</span>
            <time dateTime={new Date(passage.at).toISOString()} title={absoluteTime(new Date(passage.at))} className="ml-auto shrink-0 text-dim">
              {relativeTime(new Date(passage.at), now)}
            </time>
          </p>
          {passage.whole ? (
            <p className="text-[13px] leading-snug">{wholeWords(passage.whole)}</p>
          ) : (
            <p className="live-passage text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              {trimmed(passage.parts).map(({ kind, text }, index) =>
                kind === "same" ? (
                  <span key={index} className="text-muted-foreground">{text}</span>
                ) : kind === "gone" ? (
                  <del key={index}><span className="sr-only">Removed: </span>{text}</del>
                ) : (
                  <ins key={index}><span className="sr-only">Added: </span>{text}</ins>
                ),
              )}
            </p>
          )}
          {!passage.waiting && (
            <span className="flex flex-wrap gap-x-4">
              <Button variant="link" size="inline" className="text-[13px]" aria-label={`Show in note: ${authorsOf(passage)}`} onClick={() => show(passage)}>
                Show in note
              </Button>
              {passage.whole && showHistory && (
                <Button variant="link" size="inline" className="text-[13px]" onClick={() => showHistory(note.path)}>
                  Version history
                </Button>
              )}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

function KeptPassage({ passage, note, size }: { passage: Kept; note: LiveHeaderNote; size: "touch" | "sm" }) {
  const [lost, setLost] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const { live, onUse } = note
  const leaveOut = async () => {
    if (await confirmAction("Leave your words out of the note? They are kept nowhere else.", { confirmLabel: "Leave them out" })) live.settle(passage)
  }
  return (
    <div data-live-kept="" className="flex flex-col gap-2 rounded-menu border border-border p-2.5 text-[13px]">
      {(["mine", "theirs"] as const).map((side) => (
        <div key={side}>
          <p className="mb-0.5 text-xs font-semibold">{side === "mine" ? "Your words" : "In the note"}</p>
          <p className="max-h-40 overflow-y-auto leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" tabIndex={0} role="group" aria-label={side === "mine" ? "Your words" : "The words in the note"}>
            {passage[side].trim() || <span className="text-muted-foreground">{side === "mine" ? "You removed this passage." : "Nothing. The passage was removed."}</span>}
          </p>
        </div>
      ))}
      {lost && <p role="status" className="text-xs text-muted-foreground">The note changed around this passage. Copy your words and put them where they belong.</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          size={size}
          disabled={lost}
          onClick={() => {
            if (onUse(passage)) live.settle(passage)
            else setLost(true)
          }}
        >
          Use mine
        </Button>
        <Button
          size={size}
          variant="secondary"
          onClick={() => void navigator.clipboard.writeText(passage.mine).then(() => setCopied("Copied."), () => setCopied("Your words could not be copied. Select them and copy them yourself."))}
        >
          Copy
        </Button>
        <Button size={size} variant="outline" onClick={() => void leaveOut()}>
          Leave it out
        </Button>
      </div>
      {copied && <p role="status" className="text-xs text-muted-foreground">{copied}</p>}
    </div>
  )
}
