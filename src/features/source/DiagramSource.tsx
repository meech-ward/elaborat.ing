import { useLayoutEffect, useRef } from "react"
import { EditorState } from "@codemirror/state"
import { EditorView, keymap, lineNumbers } from "@codemirror/view"
import { bracketMatching, syntaxHighlighting } from "@codemirror/language"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { d2, highlighting, theme } from "./touchTheme"

/** One editing session. Done checks the original file before keeping this draft. */
export default function DiagramSource({ initial, change }: { initial: string; change(text: string): void }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!host.current) return
    const view = new EditorView({
      parent: host.current,
      doc: initial,
      extensions: [
        theme, d2, lineNumbers(), EditorView.lineWrapping, bracketMatching(), syntaxHighlighting(highlighting),
        history(), keymap.of([...historyKeymap, ...defaultKeymap]),
        EditorView.contentAttributes.of({
          "aria-label": "Diagram source", spellcheck: "false", autocapitalize: "off", autocorrect: "off",
        }),
        EditorState.lineSeparator.of(initial.includes("\r\n") ? "\r\n" : "\n"),
        EditorView.updateListener.of(update => {
          if (update.docChanged) change(update.state.sliceDoc())
        }),
      ],
    })
    return () => view.destroy()
  }, [initial, change])
  return <div ref={host} className="rv-source" />
}
