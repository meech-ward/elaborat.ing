import { Undo2, Redo2, Keyboard, Wrench, Bold, Italic, Code, Heading2, List, Quote } from "lucide-react"
import { useWorkbenchPresentation } from "../workbench/WorkbenchPresentation"
import { formatSelection, type SelectionFormat } from "./formatSelection"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Annotation, Compartment, EditorState, StateEffect, StateField, Transaction } from "@codemirror/state"
import { Decoration, EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers, type DecorationSet } from "@codemirror/view"
import { bracketMatching, HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language"
import { tags } from "@lezer/highlight"
import { defaultKeymap, indentWithTab } from "@codemirror/commands"
import { markdown } from "@codemirror/lang-markdown"
import { javascript } from "@codemirror/lang-javascript"
import { json } from "@codemirror/lang-json"
import type { SourceEditorProps } from "./SourceEditor"
import type { SourceHandoff } from "./sourceBuffer"
import { displayOffset, displayText, sourceOffset, touchEdit } from "./touchText"
import type { SourceSelection } from "./renderedHistory"
import { sourceReplacement } from "../../../shared/sourceText"
import { readingScroll } from "@/lib/readingScroll"
import { mapReadingOffset } from "./readingOffset"
import { DRAFT_MARK, isHeadingLine, type NoteCommentRequest } from "@/features/comments"
import { CommentActionButton } from "@/features/design-system/ui/CommentMarker"
import { commentHighlightClass } from "@/features/design-system/ui/commentHighlightClass"

const external = Annotation.define<boolean>()
const documentEditing = (preserveTop = false) => window.dispatchEvent(new CustomEvent("elaborating:document-interaction:v1", { detail: { editing: true, preserveTop } }))
const replaceMarks = StateEffect.define<DecorationSet>()
const commentMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    marks = marks.map(transaction.changes)
    for (const effect of transaction.effects) if (effect.is(replaceMarks)) marks = effect.value
    return marks
  },
  provide: field => EditorView.decorations.from(field),
})
const highlighting = HighlightStyle.define([
  { tag: [tags.heading, tags.keyword, tags.tagName], color: "var(--accent)", fontWeight: "600" },
  { tag: [tags.string, tags.url], color: "var(--accent)" },
  { tag: [tags.comment, tags.meta], color: "var(--muted)", fontStyle: "italic" },
  { tag: [tags.number, tags.bool, tags.propertyName, tags.attributeName], color: "var(--text)", textDecoration: "underline dotted" },
  { tag: tags.strong, fontWeight: "700" }, { tag: tags.emphasis, fontStyle: "italic" },
  { tag: [tags.link, tags.monospace], color: "var(--accent)" },
])
const d2 = StreamLanguage.define({ token(stream) {
  if (stream.eatSpace()) return null
  if (stream.match(/^#.*/)) return "comment"
  if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return "string"
  if (stream.match(/^(?:<->|->|<-|--|[{}:;])/)) return "keyword"
  if (stream.match(/^(?:true|false)\b/)) return "bool"
  if (stream.match(/^-?\d+(?:\.\d+)?\b/)) return "number"
  stream.next(); return null
} })
const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--panel)", color: "var(--text)", fontSize: "calc(16px * var(--native-text-scale, 1))" },
  ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono, Menlo, monospace)", lineHeight: "1.6", overscrollBehavior: "contain" },
  ".cm-content": { padding: "max(12px, var(--source-top-inset, 0px)) 0 140px", caretColor: "var(--text)" },
  ".cm-line": { padding: "0 12px" },
  // CodeMirror positions the first gutter element using the measured document padding.
  ".cm-gutters": { backgroundColor: "var(--panel)", color: "var(--muted)", border: "none", fontSize: "0.75em" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--accent) 7%, transparent)" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--accent) 24%, transparent)" },
})

// CodeMirror measures a start-aligned scroll from the uncovered viewport.
// Use the same origin for the anchor so a remote edit doesn't add the header twice.
function sourceViewportTop(view: EditorView) {
  const scroller = view.scrollDOM
  const inset = Number.parseFloat(getComputedStyle(scroller).getPropertyValue("--source-top-inset")) || 0
  return Math.max(scroller.getBoundingClientRect().top, inset)
}

// CodeMirror hides its gutter from assistive technology. Describe the active
// line once, without reading every number before the editable text.
function describeLineNumbers(view: EditorView) {
  const gutter = view.scrollDOM.querySelector(".cm-gutters")
  if (!gutter) return
  const { doc, selection } = view.state
  const line = doc.lineAt(selection.main.head).number
  const label = `Line numbers, line ${line} of ${doc.lines}`
  if (gutter.getAttribute("aria-label") === label) return
  gutter.setAttribute("role", "img")
  gutter.setAttribute("aria-label", label)
  gutter.removeAttribute("aria-hidden")
}

function supportsMarkdown(language: SourceEditorProps["editorLanguage"]) {
  return language === undefined || language === "markdown" || language === "mdx"
}

/** Touch-capable code view. The shared buffer still owns patches, history and saves. */
export function TouchSourceEditor(props: SourceEditorProps & { handoff: SourceHandoff; onFull(): void }) {
  const { handoff, documentId, documentText, visible, readOnly, onShown } = props
  const presentation = useWorkbenchPresentation()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const current = useRef(props)
  const [editing, setEditing] = useState(false)
  const [hasSelection, setHasSelection] = useState(false)
  const editable = useRef(new Compartment())
  const typing = useRef<{ kind: string; head: number; until: number; group: string } | null>(null)
  const used = useRef(false)
  const usedText = useRef(false)
  useLayoutEffect(() => { current.current = props }, [props])
  const commentOnSelection = () => {
    const editor = view.current, comments = current.current.comments
    if (!editor || !comments?.canComment) return false
    const source = handoff.buffer.getValue(), selection = editor.state.selection.main
    const from = sourceOffset(source, selection.from), to = sourceOffset(source, selection.to)
    const offset = sourceOffset(source, editor.state.doc.lineAt(selection.head).from)
    const request: NoteCommentRequest | null = from !== to ? { kind: "text", from, to } :
      comments.sections && !comments.attaching && isHeadingLine(source, offset) ? { kind: "section", offset } : null
    if (!request) return false
    editor.contentDOM.blur()
    comments.onComment(request, source)
    return true
  }

  useLayoutEffect(() => {
    if (!host.current) return
    const sync = (selection?: SourceSelection) => {
      const editor = view.current
      if (!editor) return
      const source = handoff.buffer.getValue()
      const text = displayText(source)
      editor.dispatch({
        ...(editor.state.doc.toString() !== text ? { changes: sourceReplacement(editor.state.doc.toString(), text) } : {}),
        ...(selection ? { selection: { anchor: displayOffset(source, selection.anchor), head: displayOffset(source, selection.head) },
          effects: EditorView.scrollIntoView(displayOffset(source, selection.head), { y: "center" }) } : {}),
        annotations: external.of(true),
      })
    }
    const history = (direction: "undo" | "redo") => {
      typing.current = null
      documentEditing()
      if (!current.current.readOnly) sync(handoff.api.history(direction).selection)
      return true
    }
    let scrollingUntil = 0
    const manualScroll = () => { used.current = true; scrollingUntil = performance.now() + 1_000 }
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: displayText(handoff.buffer.getValue()), extensions: [
        theme, lineNumbers(), EditorView.lineWrapping, drawSelection(), highlightActiveLine(), bracketMatching(), commentMarks,
        syntaxHighlighting(highlighting),
        props.editorLanguage === "json" ? json() : props.editorLanguage === "d2" ? d2 : props.editorLanguage === "plaintext" ? [] : markdown({ codeLanguages: info => {
          if (/^(?:js|jsx|javascript|ts|tsx|typescript)$/.test(info)) return javascript({ jsx: true, typescript: true }).language
          if (info === "json") return json().language
          return null
        }}),
        editable.current.of([EditorState.readOnly.of(Boolean(readOnly)), EditorView.editable.of(!readOnly)]),
        EditorView.coveredMargins.of(editor => {
          const owner = editor.dom.closest<HTMLElement>(".touch-source")
          if (!owner) return null
          const toolbar = owner.querySelector<HTMLElement>(".touch-source-tools")
          const tools = toolbar?.getBoundingClientRect()
          return { elt: toolbar ?? owner, top: sourceViewportTop(editor),
            ...(tools?.height ? { bottom: tools.top } : {}) }
        }),
        EditorView.contentAttributes.of({ "aria-label": "Source text", autocapitalize: "off", autocorrect: "off", spellcheck: "false", tabindex: "0" }),
        keymap.of([
          { key: "Mod-z", run: () => history("undo"), shift: () => history("redo") },
          { key: "Mod-y", run: () => history("redo") },
          { key: "Mod-s", stopPropagation: true, run: () => { if (!current.current.readOnly) current.current.onSave(); return true } },
          { key: "Mod-Alt-m", run: commentOnSelection },
          { key: "Mod-b", run: () => format("bold") },
          { key: "Mod-i", run: () => format("italic") },
          { key: "Mod-`", run: () => format("code") },
          indentWithTab, ...defaultKeymap,
        ]),
        EditorView.domEventHandlers({
          click(event) {
            const id = event.target instanceof Element ? event.target.closest("[data-source-thread]")?.getAttribute("data-source-thread") : null
            if (id && id !== DRAFT_MARK) current.current.comments?.onOpen(id, false)
          },
          keydown(event) {
            used.current = true
            const id = event.target instanceof Element ? event.target.getAttribute("data-source-thread") : null
            if (id && id !== DRAFT_MARK && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault(); current.current.comments?.onOpen(id, true); return true
            }
            return false
          },
          beforeinput(event) {
            // WebKit can send editing commands directly from the selection menu.
            if (event.inputType === "formatBold") return format("bold")
            if (event.inputType === "formatItalic") return format("italic")
            if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return false
            event.preventDefault()
            return history(event.inputType === "historyUndo" ? "undo" : "redo")
          },
          focus() {
            scrollingUntil = 0
            used.current = true
            usedText.current = true
            if (current.current.readOnly) return
            setEditing(true)
            // Do not place the returning header over the second tap of a
            // word-selection gesture. Actual edits reveal Save below.
            documentEditing(true)
          },
          blur() { scrollingUntil = 0; setEditing(false) },
          scroll() {
            // Caret reveal, undo and keyboard resizing also scroll this element.
            // Only the person's scroll (including its momentum) hides chrome.
            if (!editor.hasFocus && performance.now() < scrollingUntil) {
              scrollingUntil = performance.now() + 1_000
              window.dispatchEvent(new CustomEvent("elaborating:document-interaction:v1", { detail: { scroll: readingScroll(editor.scrollDOM) } }))
            }
          },
          wheel: manualScroll,
          touchstart: manualScroll,
          touchmove: manualScroll,
          pointerdown() { used.current = true },
        }),
        EditorView.updateListener.of(update => {
          if (update.selectionSet) {
            const head = update.state.selection.main.head
            const line = update.state.doc.lineAt(head)
            current.current.onCursor(line.number, head - line.from + 1)
          }
          if (update.selectionSet || update.docChanged) {
            describeLineNumbers(update.view)
            setHasSelection(!update.state.selection.main.empty)
          }
          if (!update.docChanged) { if (update.selectionSet) typing.current = null; return }
          if (update.transactions.some(t => t.annotation(external))) return
          documentEditing()
          const before = update.startState.selection.main
          const after = update.state.selection.main
          const change = touchEdit(handoff.buffer.getValue(), update.state.doc.toString(), before, after)
          const kind = update.transactions.map(t => t.annotation(Transaction.userEvent) ?? "").join("")
          // Group adjacent typing, but stop at selection moves or a pause.
          const now = performance.now()
          const group = typing.current && typing.current.kind === kind && typing.current.head === before.head && typing.current.until > now && before.empty && after.empty ? typing.current.group : crypto.randomUUID()
          typing.current = { kind, head: after.head, until: now + 1_000, group }
          handoff.api.applyExternalPatches([change.patch], { before: change.before, after: change.after, group })
        }),
      ] }),
    })
    view.current = editor
    describeLineNumbers(editor)
    const reveal = (selection: SourceSelection, focus = false, edit = false) => {
      sync(selection)
      if (focus) {
        // Explicit focus and selection handoffs continue editing at the caret.
        if (edit && !current.current.readOnly) {
          setEditing(true)
          editor.dispatch({ effects: editable.current.reconfigure([EditorState.readOnly.of(false), EditorView.editable.of(true)]) })
        }
        editor.focus()
      }
    }
    const detach = handoff.attachSurface({
      focus: () => reveal({ anchor: sourceOffset(handoff.buffer.getValue(), editor.state.selection.main.anchor), head: sourceOffset(handoff.buffer.getValue(), editor.state.selection.main.head) }, true, true),
      revealRange: (from, to, focus) => reveal({ anchor: from, head: to }, focus),
      place() {
        if (!used.current) return null
        const source = handoff.buffer.getValue()
        if (usedText.current) return { selection: { anchor: sourceOffset(source, editor.state.selection.main.anchor), head: sourceOffset(source, editor.state.selection.main.head) } }
        let first = editor.lineBlockAtHeight(Math.max(0, editor.scrollDOM.scrollTop - editor.documentPadding.top))
        while ((first.top + editor.documentPadding.top < editor.scrollDOM.scrollTop || !editor.state.sliceDoc(first.from, first.to).trim()) && first.to < editor.state.doc.length) first = editor.lineBlockAt(first.to + 1)
        return { top: sourceOffset(source, first.from) }
      },
      showPlace(place) {
        used.current = false
        const selection = "selection" in place
        reveal(selection ? place.selection : { anchor: place.top, head: place.top }, selection, selection)
      },
    })
    return () => { detach(); editor.destroy(); view.current = null }
    // The shared document sync handles replacements without destroying this view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff])

  useLayoutEffect(() => {
    handoff.documentSync.receive(handoff.buffer, { text: documentText, docId: documentId })
    const editor = view.current
    const text = displayText(handoff.buffer.getValue())
    if (editor && editor.state.doc.toString() !== text) {
      typing.current = null
      const before = editor.state.doc.toString()
      const selection = editor.state.selection.main
      let first = editor.lineBlockAtHeight(Math.max(0, editor.scrollDOM.scrollTop - editor.documentPadding.top))
      // Blank separators are ambiguous when a save changes both ends. Anchor
      // the first actual source line, like the desktop editor does.
      while ((!before.slice(first.from, first.to).trim() || first.top + editor.documentPadding.top < editor.scrollDOM.scrollTop) && first.to < before.length) first = editor.lineBlockAt(first.to + 1)
      const inset = (editor.coordsAtPos(first.from)?.top ?? editor.documentTop + first.top) - sourceViewportTop(editor)
      const top = mapReadingOffset(before, text, first.from)
      editor.dispatch({
        changes: sourceReplacement(before, text),
        selection: { anchor: mapReadingOffset(before, text, selection.anchor), head: mapReadingOffset(before, text, selection.head) },
        // Let CodeMirror measure wrapped lines before positioning the viewport.
        // Writing scrollTop directly races its virtualized height estimates.
        effects: EditorView.scrollIntoView(top, { y: "start", yMargin: inset, x: "nearest", xMargin: 0 }),
        annotations: external.of(true),
      })
    }
  }, [handoff, documentText, documentId])
  useLayoutEffect(() => {
    const editor = view.current, comments = props.comments, source = handoff.buffer.getValue()
    if (!editor || comments && comments.source !== source) return
    const ranges = (comments?.marks ?? []).flatMap(mark => {
      const from = displayOffset(source, mark.from), to = displayOffset(source, mark.to)
      if (from >= to || to > editor.state.doc.length) return []
      return [Decoration.mark({ class: commentHighlightClass({ active: mark.active }),
        attributes: mark.id === DRAFT_MARK ? {} : { "data-source-thread": mark.id, role: "button", tabindex: "0", "aria-label": `Open comment on ${source.slice(mark.from, mark.to).slice(0, 120)}` },
      }).range(from, to)]
    })
    editor.dispatch({ effects: replaceMarks.of(Decoration.set(ranges, true)) })
  }, [handoff, props.comments, documentText])
  useLayoutEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure([
      EditorState.readOnly.of(Boolean(readOnly)), EditorView.editable.of(!readOnly),
    ]) })
  }, [readOnly])
  // Fullscreen and window controls can change the first line's padding
  // without resizing the editor. CodeMirror needs to realign its gutter.
  useLayoutEffect(() => {
    if (visible) view.current?.requestMeasure()
  }, [visible, presentation.topInset])
  useEffect(() => {
    if (visible) onShown?.()
    else { used.current = false; usedText.current = false }
  }, [visible, onShown])
  useEffect(() => {
    if (!visible || !editing) return
    let frame = 0
    const reveal = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const editor = view.current
        if (editor?.hasFocus) editor.dispatch({ effects: EditorView.scrollIntoView(editor.state.selection.main.head, { y: "nearest" }) })
      })
    }
    // Focus can land between the two taps of a word selection. Scrolling
    // here would put a different line under the second tap. CodeMirror
    // handles edits. Reveal the caret when the keyboard changes the viewport.
    window.visualViewport?.addEventListener("resize", reveal)
    window.addEventListener("resize", reveal)
    return () => { cancelAnimationFrame(frame); window.visualViewport?.removeEventListener("resize", reveal); window.removeEventListener("resize", reveal) }
  }, [visible, editing])

  function history(direction: "undo" | "redo") {
    typing.current = null
    if (readOnly) return
    documentEditing()
    const result = handoff.api.history(direction)
    view.current?.dispatch({ changes: { from: 0, to: view.current.state.doc.length, insert: displayText(result.text) },
      selection: { anchor: displayOffset(result.text, result.selection.anchor), head: displayOffset(result.text, result.selection.head) }, annotations: external.of(true) })
  }
  function format(kind: SelectionFormat) {
    const editor = view.current
    // The keymap outlives individual renders. Consume rich-text shortcuts
    // even when unavailable so WebKit cannot style the contenteditable DOM.
    if (!editor || current.current.readOnly || !supportsMarkdown(current.current.editorLanguage)) return true
    const result = formatSelection(handoff.buffer.getValue(), editor.state, kind)
    if (!result) return true
    documentEditing()
    typing.current = null
    handoff.api.applyExternalPatches([result.patch], { before: result.before, after: result.after, group: crypto.randomUUID() })
    const text = handoff.buffer.getValue()
    editor.dispatch({ changes: sourceReplacement(editor.state.doc.toString(), displayText(text)),
      selection: { anchor: displayOffset(text, result.after.anchor), head: displayOffset(text, result.after.head) }, annotations: external.of(true) })
    editor.focus()
    return true
  }
  return <div hidden={!visible} className="touch-source relative flex h-full min-h-0 flex-col" data-editing={editing}
    style={{ "--source-top-inset": `${presentation.topInset}px` } as React.CSSProperties}>
    <div className="touch-source-tools" role="toolbar" aria-label="Source tools" hidden={Boolean(readOnly) || !editing || presentation.focus}
      onMouseDown={event => event.preventDefault()}>
      <button type="button" aria-label="Undo" disabled={Boolean(readOnly)} onClick={() => history("undo")}><Undo2 /></button>
      <button type="button" aria-label="Redo" disabled={Boolean(readOnly)} onClick={() => history("redo")}><Redo2 /></button>
      <div className="touch-source-formats" role="group" aria-label="Formatting">
      {supportsMarkdown(props.editorLanguage) && ([["bold", Bold, "Bold"], ["italic", Italic, "Italic"], ["code", Code, "Inline code"],
        ["heading", Heading2, "Heading"], ["list", List, "Bullet list"], ["quote", Quote, "Quote"]] as const).map(([kind, Icon, label]) =>
        <button key={kind} type="button" aria-label={label} disabled={Boolean(readOnly)} onClick={() => format(kind)}><Icon /></button>)}
      </div>
      <button type="button" aria-label="More source tools" onClick={props.onFull}><Wrench /></button>
      <button type="button" aria-label="Hide keyboard" onClick={() => view.current?.contentDOM.blur()}><Keyboard /></button>
    </div>
    {hasSelection && (props.comments?.canComment || props.comments?.offline) && <div data-selection-actions className="absolute right-4 top-28 z-20">
      <CommentActionButton size="touch" attach={props.comments.attaching} disabled={!props.comments.canComment}
        title={props.comments.offline ? "Connect to comment" : undefined} onPointerDown={event => event.preventDefault()} onClick={commentOnSelection} />
    </div>}
    <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
  </div>
}
