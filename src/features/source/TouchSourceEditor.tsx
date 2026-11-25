import { useCallback, useEffect, useLayoutEffect, useRef } from "react"
import type { SourceEditorProps } from "./SourceEditor"
import type { SourceHandoff } from "./sourceBuffer"
import { displayOffset, displayText, sourceOffset, touchEdit } from "./touchText"
import type { SourceSelection } from "./renderedHistory"

const caret = (input: HTMLTextAreaElement): SourceSelection => input.selectionDirection === "backward"
  ? { anchor: input.selectionEnd, head: input.selectionStart } : { anchor: input.selectionStart, head: input.selectionEnd }

/** A local touch surface for large text. Typing, other views, Undo and full editor tools share the same buffer. */
export function TouchSourceEditor({ handoff, visible, documentText, documentId, onFull, onSave, readOnly, onShown }: SourceEditorProps & {
  handoff: SourceHandoff; onFull(): void
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const before = useRef<SourceSelection>({ anchor: 0, head: 0 })
  const group = useRef<string | undefined>(undefined)
  const composing = useRef(false)
  const typing = useRef<{ kind: string; at: number; selection: SourceSelection; id: string } | null>(null)
  const used = useRef(false)

  const show = useCallback((selection: SourceSelection) => {
    const area = input.current
    if (!area) return
    const source = handoff.buffer.getValue()
    const a = displayOffset(source, selection.anchor)
    const b = displayOffset(source, selection.head)
    area.setSelectionRange(Math.min(a,b), Math.max(a,b), a > b ? "backward" : "forward")
    before.current = caret(area)
  }, [handoff])

  function history(direction: "undo" | "redo") {
    group.current = undefined
    typing.current = null
    if (readOnly) return
    const result = handoff.api.history(direction)
    if (input.current) input.current.value = displayText(result.text)
    show(result.selection)
  }

  useLayoutEffect(() => {
    handoff.documentSync.receive(handoff.buffer, { text: documentText, docId: documentId })
    const area = input.current
    const next = displayText(handoff.buffer.getValue())
    // Leave the native caret, undo menu and IME marked text alone on the input's own echo.
    if (area && area.value !== next) { area.value = next; group.current = undefined }
  }, [handoff, documentText, documentId])
  useLayoutEffect(() => handoff.attachSurface({
    focus: () => input.current?.focus(),
    revealRange(from, to, focus) {
      if (focus) input.current?.focus()
      show({ anchor: from, head: to })
    },
    place() {
      if (!used.current || !input.current) return null
      const { anchor, head } = caret(input.current)
      const text = handoff.buffer.getValue()
      return { selection: { anchor: sourceOffset(text, anchor), head: sourceOffset(text, head) } }
    },
    showPlace(place) {
      input.current?.focus()
      show("selection" in place ? place.selection : { anchor: place.top, head: place.top })
    },
  }), [handoff, show])
  useEffect(() => { if (visible) onShown?.() }, [visible, onShown])
  // WebKit's system Undo/Redo also sends beforeinput (the software keyboard has no keydown).
  useEffect(() => {
    const area = input.current
    if (!area) return
    function beforeInput(event: InputEvent) {
      before.current = caret(area!)
      if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return
      if (event.cancelable) {
        event.preventDefault()
        history(event.inputType === "historyUndo" ? "undo" : "redo")
      }
    }
    area.addEventListener("beforeinput", beforeInput)
    return () => area.removeEventListener("beforeinput", beforeInput)
  })

  return <div hidden={!visible} className="flex h-full min-h-0 flex-col">
    <div className="flex min-h-11 shrink-0 items-center gap-1 border-b px-2 text-sm">
      <button type="button" className="min-h-11 px-3" disabled={Boolean(readOnly)} onClick={() => history("undo")}>Undo</button>
      <button type="button" className="min-h-11 px-3" disabled={Boolean(readOnly)} onClick={() => history("redo")}>Redo</button>
      <button type="button" className="ml-auto min-h-11 px-3" onClick={onFull}>Full code editor</button>
    </div>
    <textarea aria-label="Source text" ref={input} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
      readOnly={Boolean(readOnly)} title={readOnly ?? undefined} className="min-h-0 w-full flex-1 resize-none bg-transparent p-3 font-mono text-base"
      onFocus={() => { used.current = true }}
      onBlur={() => { group.current = undefined; typing.current = null }}
      onCompositionStart={() => { composing.current = true; group.current = crypto.randomUUID() }}
      onCompositionEnd={() => { composing.current = false; group.current = undefined }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey) return
        const key = event.key.toLowerCase()
        if (key === "z" || key === "y") {
          event.preventDefault()
          history(key === "y" || event.shiftKey ? "redo" : "undo")
        } else if (key === "s") {
          event.preventDefault()
          event.stopPropagation()
          if (!readOnly) onSave()
        }
      }}
      onChange={event => {
        if (readOnly) return
        const area = event.currentTarget
        const kind = (event.nativeEvent as InputEvent).inputType
        if (kind === "historyUndo" || kind === "historyRedo") {
          history(kind === "historyUndo" ? "undo" : "redo")
          return
        }
        const source = handoff.buffer.getValue()
        if (area.value === displayText(source)) return
        const after = caret(area)
        const change = touchEdit(source, area.value, before.current, after)
        let editGroup = group.current
        if (!composing.current) {
          const previous = typing.current
          const now = performance.now()
          const continuous = kind === "insertText" || kind === "deleteContentBackward" || kind === "deleteContentForward"
          const adjacent = previous?.selection.anchor === before.current.anchor && previous.selection.head === before.current.head
          editGroup = continuous && previous && adjacent && previous.kind === kind && now - previous.at < 1_000 ? previous.id : crypto.randomUUID()
          typing.current = continuous ? { kind, at: now, selection: after, id: editGroup } : null
        }
        handoff.api.applyExternalPatches([change.patch], { before: change.before, after: change.after, group: editGroup })
        before.current = after
      }}
    />
  </div>
}
