// A test-only page: the source editor on live text, the way a live note will
// mount it. The server is the real function's code over an in-memory database,
// and `window.liveSource` is someone else at the same note.
import "./source.css"
import { StrictMode, useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import { AppearanceProvider } from "../../../src/features/appearance/index.ts"
import { LiveJournal } from "../../../src/features/collaboration/journal.ts"
import { LiveStore } from "../../../src/features/collaboration/liveStore.ts"
import { LiveSession } from "../../../src/features/collaboration/session.ts"
import { testDatabase, testRemote } from "../../../src/features/collaboration/testing.ts"
import { SourceEditor, type SourceEditorApi } from "../../../src/features/source/SourceEditor.tsx"
import { sourceOffset } from "../../../src/features/source/touchText.ts"
import { createNoteStore, type NoteStore } from "../../../src/features/workbench/noteStore.ts"
import { createDocumentStore } from "../../../src/lib/documentStore.ts"
import { sourceReplacement } from "../../../shared/sourceText.ts"
import type { TextChange } from "../../../shared/text-merge.ts"
import { FakeLiveNotes } from "../../../supabase/functions/_shared/fakeLiveNotes.ts"

type Note = { store: NoteStore; session: LiveSession; other: LiveSession }
let note: Note | null = null
let show: (note: Note) => void = () => {}
let api: SourceEditorApi | null = null
/** What the editor said: composing or not, and each refused edit. */
const composing: boolean[] = []
const refused: string[] = []
const open = () => {
  if (!note) throw new Error("No note is open.")
  return note
}
const failures: unknown[] = []
const failed = (error: unknown) => void failures.push(String(error))

/** Sends what was typed and takes in what others did, one after the other, as a connection does. */
const connection = (session: LiveSession, told: () => void) => {
  let again = false,
    busy = false
  return async function sync() {
    again = true
    if (busy) return
    busy = true
    try {
      while (again) {
        again = false
        await session.send()
        await session.pull()
      }
      told()
    } catch (error) {
      failed(error)
    } finally {
      busy = false
    }
  }
}
let syncHere = async () => {}
let syncThere = async () => {}

function Editor({ note: { store, session } }: { note: Note }) {
  const [state, setState] = useState(store.snapshot)
  const apiRef = useRef<SourceEditorApi>(null)
  useEffect(() => {
    api = apiRef.current
    return store.subscribe((change) => {
      if (change.origin !== "source") apiRef.current?.applyOutside(change.changes, change.before, change.state.text, change.selection)
      if (change.origin !== "remote") void syncHere()
      setState(change.state)
    })
  }, [store])
  return (
    <SourceEditor
      apiRef={apiRef}
      initialText={state.text}
      documentText={state.text}
      documentId={state.docId}
      format={state.format}
      visible
      renderError={null}
      captureChanges
      historyOwner={(direction) => store.live()?.history(direction) ?? null}
      onComposing={(on) => {
        composing.push(on)
        session.holdIncoming(on).catch(failed)
      }}
      onChange={(text, patches, typed) => {
        const before = store.snapshot().text
        if (text === before) return
        try {
          store.setText(text, patches, typed)
        } catch (error) {
          refused.push((error as Error).message)
          // The editor is in the middle of telling: it can take the text back in a moment.
          queueMicrotask(() => {
            const now = store.snapshot().text
            apiRef.current?.applyOutside([sourceReplacement(text, now)], text, now, typed?.before)
          })
        }
      }}
      onCursor={() => {}}
      onSave={() => {}}
    />
  )
}

function App() {
  const [current, setCurrent] = useState<Note | null>(null)
  useEffect(() => {
    show = setCurrent
  }, [])
  return <main className="h-dvh">{current && <Editor note={current} />}</main>
}

const edit = (changes: readonly TextChange[]) => {
  open().other.change(changes)
  void syncThere()
}
/** The first place that has these words in the text the other person sees. */
const find = (words: string) => {
  const at = open().other.text().indexOf(words)
  if (at < 0) throw new Error(`The other person does not see "${words}".`)
  return at
}
const beside = (words: string, insert: string, after = true) => {
  const from = find(words) + (after ? words.length : 0)
  edit([{ from, to: from, insert }])
}
let timer: ReturnType<typeof setInterval> | undefined
let turns = 0

const harness = {
  async open(text: string, format: "md" | "mdx" = "md") {
    const db = new FakeLiveNotes(text)
    const disk = testDatabase()
    const join = (user: string) => {
      db.roles.set(user, "editor")
      return LiveSession.open(testRemote(db, user), new LiveJournal(disk, user), { version: db.version, content: text })
    }
    const session = await join("here"),
      other = await join("there")
    const store = createNoteStore(createDocumentStore(text, format))
    store.attach(new LiveStore(session, store.snapshot()))
    // Each hears of the other's change right after the server has it.
    syncHere = connection(session, () => other.pull().catch(failed))
    syncThere = connection(other, () => session.pull().catch(failed))
    note = { store, session, other }
    show(note)
  },
  text: () => open().store.snapshot().text,
  otherText: () => open().other.text(),
  /** Both have sent everything and have the same text. */
  same: () => !open().session.pending && !open().other.pending && open().other.text() === open().store.snapshot().text,
  failures: () => failures,
  refused: () => refused,
  composing: () => composing,
  edit,
  after: (words: string, insert: string) => beside(words, insert),
  before: (words: string, insert: string) => beside(words, insert, false),
  remove(words: string) {
    const from = find(words)
    edit([{ from, to: from + words.length, insert: "" }])
  },
  otherUndo() {
    open().other.history("undo")
    void syncThere()
  },
  /**
   * Someone else, busy all over the note, every `ms`: a line at the top, a word
   * at the start of the paragraph `near` begins, one in the last line, and
   * their own top line gone again.
   */
  startOther(near: string, ms: number) {
    turns = 0
    timer = setInterval(() => {
      const turn = turns++
      if (turn % 4 === 0) beside("# ", `{${turn}} above\n\n`, false)
      else if (turn % 4 === 1) beside(near, `{${turn}} `, false)
      else if (turn % 4 === 2) edit([{ from: open().other.text().length, to: open().other.text().length, insert: `{${turn}} ` }])
      else harness.remove(`{${turn - 3}} above\n\n`)
    }, ms)
  },
  stopOther() {
    clearInterval(timer)
    return turns
  },
  /** The caret or selections, as offsets into the note's text. */
  async selections(): Promise<{ anchor: number; head: number }[]> {
    const touch = document.querySelector<HTMLElement>(".cm-editor")
    if (touch) {
      const { EditorView } = await import("@codemirror/view")
      const state = EditorView.findFromDOM(touch)!.state,
        source = harness.text()
      return state.selection.ranges.map(({ anchor, head }) => ({ anchor: sourceOffset(source, anchor), head: sourceOffset(source, head) }))
    }
    const { editor, model } = await monaco()
    return editor.getSelections()!.map((selection) => ({ anchor: model.getOffsetAt(selection.getSelectionStart()), head: model.getOffsetAt(selection.getPosition()) }))
  },
  /** The caret or selections at these offsets, in view and with the keyboard. More than one is for Monaco. */
  async select(...places: [number, number][]) {
    if (document.querySelector(".cm-editor")) return api!.revealRange(...places[0], true)
    const { editor, model } = await monaco()
    const { Selection } = await import("monaco-editor")
    editor.setSelections(places.map(([anchor, head]) => Selection.fromPositions(model.getPositionAt(anchor), model.getPositionAt(head))))
    editor.revealPositionInCenter(editor.getPosition()!)
    editor.focus()
  },
  /** What the editor itself shows, with its line ends. */
  async shown() {
    const touch = document.querySelector<HTMLElement>(".cm-editor")
    if (touch) return (await import("@codemirror/view")).EditorView.findFromDOM(touch)!.state.doc.toString()
    return (await monaco()).model.getValue()
  },
  /** Where the caret's line is on screen, from the top of the text. */
  async caretTop() {
    const touch = document.querySelector<HTMLElement>(".cm-editor")
    if (touch) {
      const view = (await import("@codemirror/view")).EditorView.findFromDOM(touch)!
      return view.coordsAtPos(view.state.selection.main.head)!.top - view.scrollDOM.getBoundingClientRect().top
    }
    const { editor } = await monaco()
    const { lineNumber, column } = editor.getPosition()!
    return editor.getTopForPosition(lineNumber, column) - editor.getScrollTop()
  },
  /** Monaco: how far it is scrolled, the lines in view, and whether its own undo has anything. */
  async view() {
    const { editor, model } = await monaco()
    return {
      top: editor.getScrollTop(),
      lines: editor.getVisibleRanges().map((range) => [range.startLineNumber, range.endLineNumber]),
      ownUndo: model.canUndo() || model.canRedo(),
    }
  },
  /** Monaco: what its own paste handler does with the text of the clipboard. */
  async paste(text: string) {
    ;(await monaco()).editor.trigger("keyboard", "paste", { text })
  },
  async run(action: string) {
    const { editor } = await monaco()
    await editor.getAction(action)!.run()
  },
}
async function monaco() {
  const { editor: all } = await import("monaco-editor")
  const [editor] = all.getEditors()
  return { editor, model: editor.getModel()! }
}

declare global {
  interface Window {
    liveSource: typeof harness
  }
}
window.liveSource = harness

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppearanceProvider>
      <App />
    </AppearanceProvider>
  </StrictMode>,
)
