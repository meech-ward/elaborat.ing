import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { confirmAction, relativeTime } from "@/features/design-system"
import { useLingers } from "@/lib/useStays"
import type { InOthers, Item } from "./liveReview"
import { Annotation, OriginalReviewDetails, SourceChanges } from "./LocalSuggestionsPanel"
import type { LiveReviewShown } from "./openLiveReview"
import "./suggestionHighlight.css"

/** Deciding about more than this many at once asks first. */
const MANY = 5

type Decide = (id: string | null) => void
export type LiveSuggestionsPanelProps = {
  shown: LiveReviewShown
  /** This person can edit the note: they accept and decline. Others take back their own. */
  canDecide: boolean
  /** Why nothing can be decided now, or null. */
  readOnly: string | null
  /** The suggestion chosen in the text: the panel opens at it. `turn` counts up, so one can be chosen again. `focus` takes the keyboard there too, which a click in the text does not: the caret is where it was clicked. */
  chosen: { id: string; turn: number; focus: boolean } | null
  onAccept: Decide
  onDecline: Decide
  /** Takes the person's own words out of someone else's suggestion. */
  onRestore: (id: string) => void
  onReveal: (id: string) => void
  onStop: () => void
  onDismiss: () => void
  /** Whether it could be copied. */
  onCopy: (text: string) => Promise<boolean>
}

/** What stands beside a suggestion is stored with 32 characters at most: without the piece of a word at the cut. */
const beside = (text: string, cut: RegExp) => (text.length < 32 ? text : text.replace(cut, "")).trim()

const plural = (count: number) => (count === 1 ? "1 suggestion" : `${count} suggestions`)

/** Between the letters someone types it is saved for a moment only, and says so when it stays that way. */
const STAYS_SAVED = 1_000

/** The list opens above the text and moves it down: only when a click cannot become a double click any more. */
const AFTER_CLICKS = 500

/** The open suggestions on a live note: all of them while this person suggests, and a line with their number while they write. */
export function LiveSuggestionsPanel({ shown, canDecide, readOnly, chosen, onAccept, onDecline, onRestore, onReveal, onStop, onDismiss, onCopy }: LiveSuggestionsPanelProps) {
  const { suggestions, displaced, inOthers, suggesting, waiting, deciding, record, kept, safe, busy, declined, offline } = shown
  // Why nothing can be done is the note's to say: a deleted note is told of once.
  const message = readOnly === null ? shown.message : null
  const [open, setOpen] = useState<boolean | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [turn, setTurn] = useState(chosen?.turn ?? 0)
  if (chosen && chosen.turn !== turn) {
    setTurn(chosen.turn)
    if (chosen.focus) setOpen(true)
  }
  const [before] = useState(turn)
  const [openedAt, setOpenedAt] = useState(turn)
  const listed = open ?? suggesting
  const saving = useLingers(!kept, STAYS_SAVED)
  const heading = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const count = suggestions.length + displaced.length

  // A decided suggestion leaves with the button that was pressed: the keyboard goes on from the heading.
  const pressed = useRef(false)
  useEffect(() => {
    if (!pressed.current || document.activeElement !== document.body) return
    pressed.current = false
    heading.current?.focus()
  }, [count])
  const chosenId = chosen?.id,
    toItem = chosen?.focus
  useEffect(() => {
    if (turn === before || toItem) return
    const timer = setTimeout(() => {
      setOpen(true)
      setOpenedAt(turn)
    }, AFTER_CLICKS)
    return () => clearTimeout(timer)
  }, [before, toItem, turn])
  useEffect(() => {
    if (!chosenId || !turn) return
    const item = list.current?.querySelector<HTMLElement>(`[data-suggestion="${CSS.escape(chosenId)}"]`)
    item?.scrollIntoView({ block: "nearest" })
    if (toItem) item?.focus({ preventScroll: true })
  }, [chosenId, openedAt, toItem, turn])

  if (!suggesting && !count && !message && !declined) return null
  const decide = (then: Decide, id: string | null) => {
    pressed.current = true
    then(id)
  }
  const all = async (verb: "Accept" | "Decline", number: number, then: Decide) => {
    if (number > MANY && !(await confirmAction(`${verb} all ${number} suggestions?`, { confirmLabel: `${verb} all` }))) return
    decide(then, null)
  }
  const ready = suggestions.filter(({ id }) => !waiting.has(id)).length
  const provenance = record?.payload.provenance
  const imported = new Map((provenance?.annotations ?? []).map((annotation) => [annotation.id, annotation]))
  const stored = new Map([...(record?.payload.suggestions ?? []), ...(record?.displaced ?? [])].map((item) => [item.id, item]))
  const off = readOnly !== null || busy
  const own = new Map(inOthers.map((one) => [one.id, one]))
  const by = (id: string) => shown.maker(id).name ?? "Someone"

  const entry = (item: Item, lost: boolean) => {
    const { you, name } = shown.maker(item.id),
      made = shown.made(item.id),
      choice = deciding.get(item.id),
      sources = (stored.get(item.id)?.sourceIds ?? []).flatMap((id) => imported.get(id) ?? [])
    return (
      <li key={item.id} data-suggestion={item.id} tabIndex={-1} aria-current={item.id === chosenId || undefined} aria-label={`Suggestion by ${you ? "you" : (name ?? "someone")}`} className="local-suggestion">
        <div className="local-suggestion-heading">
          <span>{name ?? "Someone"}</span>
          <span className="font-normal text-muted-foreground">{made ? <time dateTime={made}>{relativeTime(made)}</time> : you && !stored.has(item.id) ? "just now" : null}</span>
        </div>
        {sources.length > 0 && (
          <details>
            <summary>Import details</summary>
            <ul>{sources.map((annotation) => <Annotation key={annotation.id} annotation={annotation} />)}</ul>
          </details>
        )}
        {lost && "before" in item && <p className="live-suggestion-around">Was written between “{beside(item.before, /^\S+\s+(?=\S)/)}” and “{beside(item.after, /(?<=\S)\s+\S+$/)}”.</p>}
        <SourceChanges label={`What ${you ? "you suggest" : `${name ?? "someone"} suggests`}`} change={item} />
        {waiting.has(item.id) && !lost && !own.has(item.id) && (
          <p>Only on this device. It waits until its text is saved in the note, or until another suggestion for the same words is decided.</p>
        )}
        {choice ? (
          <p role="status">{choice === "accept" ? "Accepting…" : "Declining…"} {offline ? "This is done as soon as the server answers." : ""}</p>
        ) : (
          <div className="local-suggestions-actions">
            {canDecide && !lost && <Button size="sm" variant="outline" disabled={off || waiting.has(item.id)} onClick={() => decide(onAccept, item.id)}>Accept</Button>}
            {lost && <Button size="sm" variant="outline" onClick={() => void onCopy(item.insert || item.expected).then((done) => setCopied(done ? item.id : null))}>Copy</Button>}
            {(canDecide || you) && <Button size="sm" variant="ghost" disabled={off} onClick={() => decide(onDecline, item.id)}>{you ? "Take back" : "Decline"}</Button>}
            {!lost && <Button size="sm" variant="link" onClick={() => onReveal(item.id)}>Show in note</Button>}
            {lost && copied === item.id && <span role="status" className="self-center text-xs text-muted-foreground">Copied.</span>}
          </div>
        )}
      </li>
    )
  }

  /** A suggestion in the text. One of someone else's with this person's words in it is two: theirs as it is stored, and what this person wrote there. */
  const inText = (item: Item) => {
    const mine = own.get(item.id),
      theirs = mine?.of.find(({ id }) => id === item.id)
    return mine && theirs ? [entry(theirs, false), ownWords(mine)] : entry(item, false)
  }
  const ownWords = ({ id, change }: InOthers) => (
    <li key={`${id} own`} data-suggestion={`${id} own`} tabIndex={-1} aria-label={`What you wrote in ${by(id)}’s suggestion`} className="local-suggestion">
      <div className="local-suggestion-heading">
        <span>You</span>
        <span className="font-normal text-muted-foreground">in {by(id)}’s suggestion</span>
      </div>
      <SourceChanges label="What you wrote there" change={change} />
      <p>Only on this device. It becomes a suggestion of yours if theirs is accepted.</p>
      <div className="local-suggestions-actions">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { pressed.current = true; onRestore(id) }}>Take back</Button>
        <Button size="sm" variant="link" onClick={() => onReveal(id)}>Show in note</Button>
      </div>
    </li>
  )

  return (
    <section aria-label="Suggestions" className="local-suggestions live-suggestions">
      <div className="local-suggestions-header">
        <div>
          <h2 ref={heading} tabIndex={-1}>{suggesting ? "Suggesting" : count ? plural(count) : "Suggestions"}</h2>
          {suggesting && <p>What you type is a suggestion. The note changes when someone accepts it.</p>}
        </div>
        <div className="local-suggestions-actions">
          {canDecide && count > 1 && listed && (
            <>
              <Button size="sm" variant="outline" disabled={off || !ready} onClick={() => void all("Accept", ready, onAccept)}>Accept all</Button>
              <Button size="sm" variant="outline" disabled={off} onClick={() => void all("Decline", count, onDecline)}>Decline all</Button>
            </>
          )}
          {count > 0 && (
            <Button size="sm" variant="ghost" aria-expanded={listed} onClick={() => setOpen(!listed)}>
              {listed ? "Hide suggestions" : "Show suggestions"}
            </Button>
          )}
          {suggesting && <Button size="sm" variant="outline" onClick={onStop}>{canDecide ? "Back to writing" : "Back to reading"}</Button>}
        </div>
      </div>
      {message && (
        <p role="alert">
          {message} <Button size="sm" variant="link" onClick={onDismiss}>Dismiss</Button>
        </p>
      )}
      {declined && (
        <p role="status">
          {declined} {!message && <Button size="sm" variant="link" onClick={onDismiss}>Dismiss</Button>}
        </p>
      )}
      {(suggesting || saving) && (
        <p role="status" className="local-suggestions-status">
          {!saving
            ? count ? "Suggestions saved." : "Type in the note to suggest a change."
            : kept || safe
              ? !kept && (offline || message || waiting.size) ? "Some of this is only on this device. It is sent as soon as it can be." : "Saving suggestions…"
              : "This browser cannot keep your suggestions. Leave this page open until they are saved."}
        </p>
      )}
      <div ref={list} hidden={!listed}>
        {provenance && record && <OriginalReviewDetails review={record.payload} />}
        {suggestions.length > 0 && <ul className="local-suggestions-list" aria-label="Open suggestions">{suggestions.map(inText)}</ul>}
        {displaced.length > 0 && (
          <>
            <h3>The text of these changed</h3>
            <p>Someone changed the words these were written for, so they cannot be accepted. Copy what you need, then {canDecide ? "decline them" : "take yours back"}.</p>
            <ul className="local-suggestions-list" aria-label="Suggestions whose text changed">{displaced.map((item) => entry(item, true))}</ul>
          </>
        )}
      </div>
    </section>
  )
}
