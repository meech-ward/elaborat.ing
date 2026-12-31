import { X } from "lucide-react"
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react"
import { BannerAction, FloatingPanel, IconButton } from "@/features/design-system"
import { downloadText } from "@/features/workbench/download"
import { FileStatusContext } from "@/features/workbench/fileStatus"
import { nativeChrome } from "@/features/workbench/nativeChrome"
import type { LiveState } from "../binding"
import type { LiveHeaderNote } from "./header"
import { StateDot } from "./StateMenu"
import { keptWords, liveWords } from "./words"

const CAN_WRITE = new Set<LiveState>(["saved", "saving", "private", "offline", "retrying", "refused", "not-kept"])
/** How long the project has to answer before the note says what it knows. */
const ASKS = 3_000

/** The one thing that stops the person now, or null. `could`: they could write in this note a moment ago. */
function stop({ live: { binding, shown }, reads }: LiveHeaderNote, could: boolean, over: LiveState | null, native: boolean): { key: string; text: string; bad?: boolean; copy?: boolean; save?: boolean } | null {
  const reading = reads?.includes("archived") ? reads : "You cannot change this note any more."
  if (!binding || !shown) {
    if (over === "off") return { key: over, text: "Live editing is off for now. Save as usual." }
    return over && could ? { key: "view-only", text: reading } : null
  }
  const { state, dirty, fromBefore } = shown
  if (state === "not-kept") return { key: state, text: liveWords(shown).sentence, bad: true, copy: true }
  if (state === "refused") return { key: state, text: liveWords(shown).sentence, bad: true, copy: true }
  if (state === "no-access") return { key: state, text: "This note was deleted, or you no longer have access to it. Its text is still here.", bad: true, copy: true }
  const last = dirty ? " What you typed last is only on this device." : ""
  if (state === "archived" && (could || dirty)) return { key: state, text: `This project was archived. Nobody can change its notes now.${last}`, copy: dirty }
  if (state === "view-only" && (could || dirty)) return { key: state, text: `${reading}${last}`, copy: dirty }
  if (fromBefore && !reads && !shown.draft && state === "saving") return { key: "sending", text: "Saving your earlier draft…" }
  if (fromBefore && !reads && shown.draft) return { key: "before", text: "You have changes from before that nobody else has seen. Others see them when you save.", save: true }
  // The phone app's own header has no place for the state.
  if (native && (state === "offline" || state === "retrying")) return { key: state, text: liveWords(shown).sentence }
  return null
}

/** Tells the note where the person is, for what they have seen of it. */
function useLooking({ live: { binding }, onScreen }: LiveHeaderNote) {
  useEffect(() => {
    if (!binding) return
    const look = () => binding.looking(!onScreen ? "left" : document.visibilityState === "hidden" ? "hidden" : "here")
    look()
    document.addEventListener("visibilitychange", look)
    return () => {
      document.removeEventListener("visibilitychange", look)
      // Its tab was closed. A note that is renamed comes right back.
      binding.looking("hidden")
    }
  }, [binding, onScreen])
}

/** A screen reader hears that a passage was left out of the note: on screen the header's word turns into that. */
function useLeftOut({ live: { kept }, onNotice }: LiveHeaderNote) {
  const before = useRef(0)
  useEffect(() => {
    if (kept.length > before.current) onNotice(`${keptWords(kept.length)}.`)
    before.current = kept.length
  }, [kept.length, onNotice])
}

/**
 * A note hears that this person is out of its project before the project does,
 * and the project says so itself, where they see it. So the note asks it first.
 * True while the note has nothing to say of its own.
 */
function useQuiet({ live: { shown }, onScreen, onGone }: LiveHeaderNote): boolean {
  const { told } = useContext(FileStatusContext)
  const gone = shown?.state === "no-access"
  /** Null until the project has answered. Once it told them it is quiet, also when they close what says it. */
  const [quiet, setQuiet] = useState<boolean | null>(null)
  if (gone && told && !quiet) setQuiet(true)
  if (!gone && quiet !== null) setQuiet(null)
  const asks = gone && onScreen && quiet === null
  const ask = useEffectEvent(onGone)
  useEffect(() => {
    if (!asks) return
    const answered = () => setQuiet((before) => before ?? false)
    const late = setTimeout(answered, ASKS)
    void ask().then(answered, answered)
    return () => clearTimeout(late)
  }, [asks])
  return gone && quiet !== false
}

/** What stops a person from going on, over the top of the note, so that no line of it moves. */
export function LiveNotice({ note }: { note: LiveHeaderNote }) {
  const { live, path, text, onSave } = note
  useLooking(note)
  useLeftOut(note)
  const state = live.shown?.state
  const [could, setCould] = useState(false)
  if (!could && state && CAN_WRITE.has(state)) setCould(true)
  // Why it is an ordinary note again.
  const [over, setOver] = useState<LiveState | null>(null)
  const ends = state === "off" || state === "ended" ? state : live.binding ? null : over
  if (ends !== over) setOver(ends)
  const [closed, setClosed] = useState<string | null>(null)
  const quiet = useQuiet(note)
  const notice = quiet ? null : stop(note, could, over, nativeChrome())
  // Another time it is news again.
  if (closed !== null && closed !== notice?.key) setClosed(null)
  if (!notice || closed === notice.key) return null
  return (
    <div className="pointer-events-none relative z-20 h-0">
      <FloatingPanel
        role={notice.bad ? "alert" : "status"}
        data-live-notice={notice.key}
        // On a phone it is under the source view's own buttons.
        className="pointer-events-auto absolute top-3 right-3 max-[650px]:top-[56px] flex w-[min(420px,calc(100%-24px))] items-start gap-2.5 rounded-menu py-2.5 pr-2 pl-3 text-[13px] leading-snug"
      >
        <StateDot tone={notice.bad ? "bad" : notice.save ? "draft" : "quiet"} className="mt-[5px]" />
        <p className="min-w-0 flex-1 self-center">
          {notice.text}
          {(notice.copy || notice.save) && (
            <span className="mt-1 flex gap-4 text-accent-soft-text">
              {notice.save && <BannerAction onClick={onSave}>Save</BannerAction>}
              {notice.copy && <BannerAction onClick={() => downloadText(text(), path.split("/").pop()!, "text/markdown")}>Export a copy</BannerAction>}
            </span>
          )}
        </p>
        <IconButton label="Hide this message" className="-my-1 shrink-0" onClick={() => setClosed(notice.key)}>
          <X />
        </IconButton>
      </FloatingPanel>
    </div>
  )
}
