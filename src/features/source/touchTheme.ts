import { EditorView } from "@codemirror/view"
import { HighlightStyle, StreamLanguage } from "@codemirror/language"
import { tags } from "@lezer/highlight"

export const highlighting = HighlightStyle.define([
  { tag: [tags.heading, tags.keyword, tags.tagName], color: "var(--accent)", fontWeight: "600" },
  { tag: [tags.string, tags.url], color: "var(--accent)" },
  { tag: [tags.comment, tags.meta], color: "var(--muted)", fontStyle: "italic" },
  { tag: [tags.number, tags.bool, tags.propertyName, tags.attributeName], color: "var(--text)", textDecoration: "underline dotted" },
  { tag: tags.strong, fontWeight: "700" }, { tag: tags.emphasis, fontStyle: "italic" },
  { tag: [tags.link, tags.monospace], color: "var(--accent)" },
])
export const d2 = StreamLanguage.define({ token(stream) {
  if (stream.eatSpace()) return null
  if (stream.match(/^#.*/)) return "comment"
  if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return "string"
  if (stream.match(/^(?:<->|->|<-|--|[{}:;])/)) return "keyword"
  if (stream.match(/^(?:true|false)\b/)) return "bool"
  if (stream.match(/^-?\d+(?:\.\d+)?\b/)) return "number"
  stream.next(); return null
} })
export const theme = EditorView.theme({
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
