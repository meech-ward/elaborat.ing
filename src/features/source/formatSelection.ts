import type { EditorState } from "@codemirror/state"
import { syntaxTree } from "@codemirror/language"
import { sourceOffset } from "./touchText"

export type SelectionFormat = "bold" | "italic" | "code" | "heading" | "list" | "quote"

const inline = {
  bold: { token: "**", node: "StrongEmphasis" },
  italic: { token: "*", node: "Emphasis" },
  code: { token: "`", node: "InlineCode" },
}

// Use the same parsed spans as highlighting. Matching punctuation alone can
// belong to separate words, a code fence or an escaped literal.
function wrapper(state: EditorState, kind: keyof typeof inline) {
  const { from, to } = state.selection.main
  const { token, node } = inline[kind]
  if (from === to) {
    // The parser can't recognize an empty span inserted for typing.
    const start = from - token.length, end = to + token.length
    if (start >= 0 && end <= state.doc.length && state.sliceDoc(start, end) === token + token
      && !state.sliceDoc(Math.max(0, start - 1), start).match(/[\\*`]/)
      && state.sliceDoc(end, end + 1) !== token[0]) {
      return { from: start, to: end, width: token.length }
    }
    return null
  }
  let left = from, right = to
  const cursor = syntaxTree(state).resolveInner(from, 1).cursor()
  do {
    const span = cursor.node
    if (span.name !== "StrongEmphasis" && span.name !== "Emphasis" && span.name !== "InlineCode") continue
    // Accept both a selected span including delimiters and its selected
    // contents. Walk through nested marks so italic toggles inside ***x***.
    const whole = span.from === left && span.to === right
    if (!whole && (span.firstChild?.to !== left || span.lastChild?.from !== right)) break
    if (span.name === node && span.firstChild) {
      return { from: span.from, to: span.to, width: span.firstChild.to - span.from }
    }
    left = span.from
    right = span.to
  } while (cursor.parent())
  return null
}

/** One checked patch in the original file's offsets, including CRLF. */
export function formatSelection(source: string, state: EditorState, kind: SelectionFormat) {
  const range = state.selection.main
  const selection = { anchor: sourceOffset(source, range.anchor), head: sourceOffset(source, range.head) }
  const from = Math.min(selection.anchor, selection.head), to = Math.max(selection.anchor, selection.head)
  if (from < 0 || to > source.length) return null
  if (kind === "bold" || kind === "italic" || kind === "code") {
    const span = wrapper(state, kind)
    if (span) {
      const start = sourceOffset(source, span.from), end = sourceOffset(source, span.to)
      const expected = source.slice(start, end)
      const insert = expected.slice(span.width, -span.width)
      return { patch: { from: start, to: end, insert, expected }, before: selection,
        after: { anchor: Math.max(start, from - span.width), head: Math.min(start + insert.length, to - span.width) } }
    }
    const token = inline[kind].token
    const expected = source.slice(from, to)
    return { patch: { from, to, insert: token + expected + token, expected }, before: selection,
      after: { anchor: from + token.length, head: to + token.length } }
  }
  const lineStart = source.lastIndexOf("\n", from - 1) + 1
  // A selection ending exactly at the next line does not format that line.
  const last = to > from && source[to - 1] === "\n" ? to - 1 : to
  let lineEnd = source.indexOf("\n", last)
  if (lineEnd < 0) lineEnd = source.length
  const text = source.slice(lineStart, lineEnd)
  const prefix = kind === "heading" ? "## " : kind === "list" ? "- " : "> "
  const lines = text.split("\n")
  const remove = lines.every(line => !line.trim() || line.startsWith(prefix))
  const insert = lines.map(line => !line.trim() ? line : remove ? line.slice(prefix.length) : prefix + line).join("\n")
  return { patch: { from: lineStart, to: lineEnd, insert, expected: text }, before: selection,
    after: { anchor: lineStart, head: lineStart + insert.length } }
}
