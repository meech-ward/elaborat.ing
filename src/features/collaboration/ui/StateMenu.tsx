import { ChevronDown } from "lucide-react"
import { useId, useRef, useState, useSyncExternalStore, type ReactElement } from "react"
import { Button } from "@/components/ui/button"
import { AlertDialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { downloadText } from "@/features/workbench/download"
import type { LiveBinding, LiveShown } from "../binding"
import { defaultMode, rememberDefault, rememberMode, syncModes, type SyncMode } from "../mode"
import type { LiveControlProps, LiveHeaderNote } from "./header"
import { headerWords, keptWords, peopleHere, type Tone } from "./words"

const DOT: Record<Tone, string> = {
  ok: "bg-ok",
  busy: "bg-ok live-dot-busy",
  draft: "bg-dirty",
  away: "border-[1.5px] border-dim",
  bad: "bg-danger",
  quiet: "bg-dim",
}
export const StateDot = ({ tone, className }: { tone: Tone; className?: string }) => (
  <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", DOT[tone], className)} />
)

/** Where there is little room (`short`) a private draft is "Private". */
function Word({ word, short, className }: { word: string; short: string; className?: string }) {
  const [first, ...rest] = word === "Private draft" ? word.split(" ") : [word]
  return (
    <span data-live-word="" className={className}>
      {first}
      {rest.length > 0 && <span className={short}> {rest.join(" ")}</span>}
    </span>
  )
}

type Asking = "share" | "discard" | null

/** The state on the tab line, which opens what it means and how the note is saved. */
export function StateButton(props: LiveControlProps) {
  const { note, note: { live } } = props
  if (!live.shown) return null
  const { word, tone } = headerWords(live.shown, live.kept.length, note)
  return (
    <StateMenu
      {...props}
      align="end"
      trigger={
        <Button
          variant="ghost"
          size="sm"
          data-live-state={live.shown.state}
          className={cn(
            "relative min-w-[98px] justify-start gap-1.5 px-2 font-medium text-foreground @max-[620px]/header:min-w-0 pointer-coarse:after:absolute pointer-coarse:after:-inset-y-0.5 pointer-coarse:after:inset-x-0",
            // Leave the state menu reachable beside an open panel.
            "@max-[400px]/header:w-8 @max-[400px]/header:justify-center @max-[400px]/header:px-0",
          )}
        >
          <StateDot tone={tone} />
          <Word word={word} short="@max-[620px]/header:hidden" className="truncate @max-[400px]/header:sr-only" />
          <span className="sr-only">, saving and updates</span>
          <ChevronDown aria-hidden="true" className="ml-auto size-3.5! text-muted-foreground @max-[620px]/header:hidden" />
        </Button>
      }
    />
  )
}

/** On a phone the file's name and its state are one button. */
export function PhoneTitle(props: LiveControlProps) {
  const { note, note: { live, path } } = props
  if (!live.shown) return null
  const { word, tone } = headerWords(live.shown, live.kept.length, note)
  return (
    <StateMenu
      {...props}
      align="center"
      trigger={
        <button
          type="button"
          data-live-state={live.shown.state}
          className="min-h-11 min-w-0 flex-1 rounded-tool text-center outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <span className="block truncate text-xs leading-tight font-medium" title={path}>
            {path.split("/").at(-1)}
          </span>
          <span className="mx-auto flex w-fit max-w-full items-center gap-[3px] text-[11px] leading-tight tracking-tight text-muted-foreground">
            <StateDot tone={tone} className="size-1.5" />
            <Word word={word} short="max-[374px]:hidden" className="truncate" />
            <span className="sr-only">, saving and updates</span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0 max-[430px]:hidden" />
          </span>
        </button>
      }
    />
  )
}

/** In the phone app the header is the app's own. Its file menu opens this one. */
export function NativeMenu(props: LiveControlProps) {
  return <StateMenu {...props} align="center" trigger={<button type="button" tabIndex={-1} aria-hidden="true" className="fixed top-2 left-1/2 size-px opacity-0" />} />
}

function StateMenu({ note, open, setOpen, trigger, align }: LiveControlProps & { trigger: ReactElement; align: "center" | "end" }) {
  const { live, scope, onNotice } = note
  const [asking, setAsking] = useState<Asking>(null)
  /** Shown at once: the change itself may wait for what is being sent. */
  const [chosen, setChosen] = useState<SyncMode | null>(null)
  /** What a choice in the menu opens. The menu closes after it. */
  const after = useRef<"changes" | null>(null)
  const pressed = useRef<DOMRect | null>(null)
  const { binding, shown } = live
  if (!binding || !shown) return null
  const mode = chosen ?? shown.mode
  const change = (next: SyncMode) => {
    rememberMode(scope, binding.fileId, next)
    setChosen(next)
    binding
      .setMode(next)
      .catch(() => onNotice("The change could not be kept on this device."))
      .finally(() => setChosen(null))
  }
  const choose = (next: SyncMode) => {
    if (next === mode) return
    if (next !== "live" || mode === "live" || !shown.draft) return change(next)
    setOpen(null)
    setAsking("share")
  }
  return (
    <>
      <DropdownMenu open={open === "menu"} onOpenChange={(next, details) => {
        // Closing the side panel moves the trigger between press and release.
        // A release inside the original button is still a click on it.
        const box = pressed.current
        const { event, reason } = details
        if (reason === "cancel-open" && box && event instanceof MouseEvent &&
          event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) {
          details.cancel()
          return
        }
        setOpen(next ? "menu" : after.current)
        after.current = null
      }}>
        <DropdownMenuTrigger render={trigger} onMouseDownCapture={event => {
          pressed.current = open === "changes" ? event.currentTarget.getBoundingClientRect() : null
        }} />
        <DropdownMenuContent align={align} aria-label="Saving and updates" className="w-[330px]">
          <MenuBody note={note} binding={binding} shown={shown} mode={mode} choose={choose} discard={() => setAsking("discard")} show={() => { after.current = "changes" }} />
        </DropdownMenuContent>
      </DropdownMenu>
      <Question
        open={asking === "share"}
        title="Share your draft now?"
        description="Live shares what you type as you type it. Your draft goes to everyone in the project first."
        yes="Share and go live"
        no="Keep it private"
        onAnswer={(yes) => {
          setAsking(null)
          if (yes) change("live")
        }}
      />
      <Question
        open={asking === "discard"}
        title="Discard your draft?"
        description={
          shown.thenLive
            ? "The note goes back to what everyone has, and is live after that. Undo brings your draft back while the note is open, and shares it."
            : "The note goes back to what everyone has. Undo brings your draft back while the note is open."
        }
        yes="Discard draft"
        no="Keep it"
        onAnswer={(yes) => {
          setAsking(null)
          if (yes) binding.discard().then(() => onNotice("Draft discarded."), () => onNotice("The draft could not be discarded. Try again."))
        }}
      />
    </>
  )
}

function MenuBody({
  note,
  binding,
  shown,
  mode,
  choose,
  discard,
  show,
}: {
  note: LiveHeaderNote
  binding: LiveBinding
  shown: LiveShown
  mode: SyncMode
  choose: (mode: SyncMode) => void
  discard: () => void
  show: () => void
}) {
  const { live, scope, reads, path, text, onSave, onNotice } = note
  const id = useId()
  const [usual, setUsual] = useState(() => defaultMode(scope))
  const { state, dirty, draft, waiting } = shown
  const kept = live.kept.length
  const only = reads !== null || state === "view-only" || state === "archived" || state === "no-access"
  const people = peopleHere(useSyncExternalStore(binding.people.subscribe, binding.people.snapshot) ?? [])
  const mine = draft && !only
  const changes = binding.changes.snapshot().passages.length
  const actions = [
    kept > 0 && { label: kept === 1 ? "Show your passage" : "Show your passages", onSelect: show },
    mine && { label: "Save now", onSelect: onSave },
    !mine && (state === "retrying" || state === "offline") && { label: "Try again now", onSelect: () => binding.refresh() },
    waiting && { label: "Take in changes", onSelect: () => void binding.takeIn().catch((error: Error) => onNotice(error.message)) },
    !kept && changes > 0 && { label: "Show what changed", onSelect: show },
    mine && { label: "Discard draft…", onSelect: discard },
    (mine || (dirty && state !== "saving") || state === "not-kept" || state === "no-access") && {
      label: "Export a copy",
      onSelect: () => downloadText(text(), path.split("/").pop()!, "text/markdown"),
    },
  ].filter((action) => action !== false)
  // Nobody who only reads has anything to save.
  const modes = only
    ? [
        { value: "live" as const, label: "Live", description: "What others write appears as they write." },
        { value: "manual" as const, label: "Take in changes by hand", description: "Nothing changes on your screen until you ask for it." },
      ]
    : syncModes
  return (
    <>
      <DropdownMenuRadioGroup value={only && mode === "manual-live" ? "live" : mode} onValueChange={(next) => choose(next as SyncMode)}>
        <DropdownMenuLabel className="px-2.5 pt-1.5 pb-2 text-[13px] leading-snug font-normal tracking-normal text-foreground normal-case">
          {(state === "view-only" && !note.commenter && reads) || headerWords(shown, kept, note).sentence}
          {people && <span className="block text-muted-foreground">{people}</span>}
        </DropdownMenuLabel>
        {modes.map(({ value, label, description }) => (
          <DropdownMenuRadioItem key={value} value={value} aria-labelledby={`${id}-${value}`} aria-describedby={`${id}-${value}-about`} className="py-1.5">
            <span className="min-w-0">
              <span id={`${id}-${value}`} className="block font-medium">{label}</span>
              <span id={`${id}-${value}-about`} className="block text-xs leading-snug text-muted-foreground">{description}</span>
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {(mode !== "live" || usual !== "live") && (
        <DropdownMenuGroup>
          <DropdownMenuCheckboxItem
            checked={usual === mode}
            onCheckedChange={(on) => {
              rememberDefault(scope, binding.fileId, on ? mode : null, mode)
              setUsual(on ? mode : "live")
            }}
          >
            Use for all notes
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
      )}
      {actions.length > 0 && (
        <>
          <DropdownMenuSeparator />
          {actions.map(({ label, onSelect }) => (
            <DropdownMenuItem key={label} onClick={onSelect}>
              {label}
            </DropdownMenuItem>
          ))}
        </>
      )}
      {kept > 0 && <span className="sr-only">{keptWords(kept)}</span>}
    </>
  )
}

function Question({ open, title, description, yes, no, onAnswer }: { open: boolean; title: string; description: string; yes: string; no: string; onAnswer: (yes: boolean) => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onAnswer(false)}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={() => onAnswer(false)}>
            {no}
          </Button>
          <Button onClick={() => onAnswer(true)}>{yes}</Button>
        </DialogFooter>
      </DialogContent>
    </AlertDialog>
  )
}
