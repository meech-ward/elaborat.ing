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
import { mapReadingOffset } from "./readingOffset"
import { DRAFT_MARK, isHeadingLine, type NoteCommentRequest } from "@/features/comments"
import { CommentActionButton } from "@/features/design-system/ui/CommentMarker"
import { commentHighlightClass } from "@/features/design-system/ui/commentHighlightClass"

const external = Annotation.define<boolean>()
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
  "&": { height: "100%", backgroundColor: "var(--panel)", color: "var(--text)", fontSize: "16px" },
  ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono, Menlo, monospace)", lineHeight: "1.6", overscrollBehavior: "contain" },
  ".cm-content": { padding: "12px 0 80px", caretColor: "var(--text)" },
  ".cm-line": { padding: "0 12px" },
  ".cm-gutters": { backgroundColor: "var(--panel)", color: "var(--muted)", border: "none", fontSize: "12px" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--accent) 7%, transparent)" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--accent) 24%, transparent)" },
})

/** Touch-capable code view. The shared buffer still owns patches, history and saves. */
export function TouchSourceEditor(props: SourceEditorProps & { handoff: SourceHandoff; onFull(): void }) {
  const { handoff, documentId, documentText, visible, readOnly, onShown } = props
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const current = useRef(props)
  const [editing, setEditing] = useState(false)
  const [hasSelection, setHasSelection] = useState(false)
  const editable = useRef(new Compartment())
  const typing = useRef<{ kind: string; head: number; until: number; group: string } | null>(null)
  const used = useRef(false)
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

  // Keep the keyboard request inside the tap, including on browsers that
  // require a user gesture. A reveal or a cancelled scroll never goes here.
  function startEditing(editor: EditorView, anchor?: number) {
    if (current.current.readOnly) return
    setEditing(true)
    editor.dispatch({
      effects: editable.current.reconfigure([EditorState.readOnly.of(false), EditorView.editable.of(true)]),
      ...(anchor === undefined ? {} : { selection: { anchor } }),
    })
    editor.focus()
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
      if (!current.current.readOnly) sync(handoff.api.history(direction).selection)
      return true
    }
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
        editable.current.of([EditorState.readOnly.of(true), EditorView.editable.of(false)]),
        EditorView.contentAttributes.of({ "aria-label": "Source text", autocapitalize: "off", autocorrect: "off", spellcheck: "false", tabindex: "0" }),
        keymap.of([
          { key: "Mod-z", run: () => history("undo"), shift: () => history("redo") },
          { key: "Mod-y", run: () => history("redo") },
          { key: "Mod-s", run: () => { if (!current.current.readOnly) current.current.onSave(); return true } },
          { key: "Mod-Alt-m", run: commentOnSelection },
          indentWithTab, ...defaultKeymap,
        ]),
        EditorView.domEventHandlers({
          click(event, editor) {
            const id = event.target instanceof Element ? event.target.closest("[data-source-thread]")?.getAttribute("data-source-thread") : null
            if (id && id !== DRAFT_MARK) {
              current.current.comments?.onOpen(id, false)
              return
            }
            if (!editor.state.readOnly || current.current.readOnly || document.documentElement.dataset.nativeChrome === "1") return
            if (!(event.target instanceof Element && event.target.closest(".cm-line")) || event.button !== 0 || event.shiftKey) return
            const anchor = editor.posAtCoords({ x: event.clientX, y: event.clientY })
            if (anchor !== null) startEditing(editor, anchor)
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
            if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return false
            event.preventDefault()
            return history(event.inputType === "historyUndo" ? "undo" : "redo")
          },
          focus() { used.current = true },
          wheel() { used.current = true },
          touchstart() { used.current = true },
          pointerdown() { used.current = true },
        }),
        EditorView.updateListener.of(update => {
          if (update.selectionSet) {
            const head = update.state.selection.main.head
            const line = update.state.doc.lineAt(head)
            current.current.onCursor(line.number, head - line.from + 1)
          }
          if (update.selectionSet || update.docChanged) {
            setHasSelection(!update.state.selection.main.empty)
          }
          if (!update.docChanged) { if (update.selectionSet) typing.current = null; return }
          if (update.transactions.some(t => t.annotation(external))) return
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
    const reveal = (selection: SourceSelection, focus = false, edit = false) => {
      sync(selection)
      if (focus) {
        // Revealing a comment is still reading. Only explicit editor focus
        // or Edit source enables input and summons the phone keyboard.
        if (edit && !current.current.readOnly) startEditing(editor)
        else editor.focus()
      }
    }
    const detach = handoff.attachSurface({
      focus: () => reveal({ anchor: sourceOffset(handoff.buffer.getValue(), editor.state.selection.main.anchor), head: sourceOffset(handoff.buffer.getValue(), editor.state.selection.main.head) }, true, true),
      revealRange: (from, to, focus) => reveal({ anchor: from, head: to }, focus),
      place() {
        if (!used.current) return null
        const source = handoff.buffer.getValue()
        const caret = editor.state.readOnly ? null : editor.coordsAtPos(editor.state.selection.main.head)
        const box = editor.scrollDOM.getBoundingClientRect()
        if (caret && caret.bottom > box.top && caret.top < box.bottom) return { selection: { anchor: sourceOffset(source, editor.state.selection.main.anchor), head: sourceOffset(source, editor.state.selection.main.head) } }
        let first = editor.lineBlockAtHeight(Math.max(0, editor.scrollDOM.scrollTop - editor.documentPadding.top))
        while ((first.top + editor.documentPadding.top < editor.scrollDOM.scrollTop || !editor.state.sliceDoc(first.from, first.to).trim()) && first.to < editor.state.doc.length) first = editor.lineBlockAt(first.to + 1)
        return { top: sourceOffset(source, first.from) }
      },
      showPlace(place) {
        used.current = false
        reveal("selection" in place ? place.selection : { anchor: place.top, head: place.top })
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
      const inset = (editor.coordsAtPos(first.from)?.top ?? editor.documentTop + first.top) - editor.scrollDOM.getBoundingClientRect().top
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
      EditorState.readOnly.of(Boolean(readOnly) || !editing), EditorView.editable.of(!readOnly && editing),
    ]) })
  }, [editing, readOnly])
  useEffect(() => {
    if (visible) { view.current?.requestMeasure(); onShown?.() }
    else used.current = false
  }, [visible, onShown])

  function history(direction: "undo" | "redo") {
    typing.current = null
    if (readOnly) return
    const result = handoff.api.history(direction)
    view.current?.dispatch({ changes: { from: 0, to: view.current.state.doc.length, insert: displayText(result.text) },
      selection: { anchor: displayOffset(result.text, result.selection.anchor), head: displayOffset(result.text, result.selection.head) }, annotations: external.of(true) })
  }
  function toggleEditing() {
    const editor = view.current
    if (!editor) return
    if (editing) {
      editor.contentDOM.blur()
      queueMicrotask(() => setEditing(false))
    } else {
      startEditing(editor)
    }
  }
  return <div hidden={!visible} className="touch-source flex h-full min-h-0 flex-col" data-editing={editing}>
    <div className="flex min-h-11 shrink-0 items-center gap-1 border-b border-[var(--panel-border)] px-2 text-sm" role="toolbar" aria-label="Source tools">
      <button type="button" className="min-h-11 px-3" disabled={Boolean(readOnly)} onClick={() => history("undo")}>Undo</button>
      <button type="button" className="min-h-11 px-3" disabled={Boolean(readOnly)} onClick={() => history("redo")}>Redo</button>
      <button type="button" className="ml-auto min-h-11 px-3 font-semibold" disabled={Boolean(readOnly)} onClick={toggleEditing}>{editing ? "Done editing" : "Edit source"}</button>
      <button type="button" className="min-h-11 px-3" onClick={() => { view.current?.contentDOM.blur(); props.onFull() }}>More tools</button>
    </div>
    {hasSelection && (props.comments?.canComment || props.comments?.offline) && <div className="shrink-0 border-b border-[var(--panel-border)] px-3 py-1">
      <CommentActionButton size="touch" attach={props.comments.attaching} disabled={!props.comments.canComment}
        title={props.comments.offline ? "Connect to comment" : undefined} onPointerDown={event => event.preventDefault()} onClick={commentOnSelection} />
    </div>}
    <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
  </div>
}
