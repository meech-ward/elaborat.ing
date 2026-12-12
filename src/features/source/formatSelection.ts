import type { SourceSelection } from "./renderedHistory"

export type SelectionFormat = "bold" | "italic" | "code" | "heading" | "list" | "quote"

/** One precise patch over the actual selection. Bytes outside it stay intact. */
export function formatSelection(source: string, selection: SourceSelection, kind: SelectionFormat) {
  const from = Math.min(selection.anchor, selection.head), to = Math.max(selection.anchor, selection.head)
  if (from < 0 || to > source.length) return null
  if (kind === "bold" || kind === "italic" || kind === "code") {
    const token = kind === "bold" ? "**" : kind === "italic" ? "*" : "`"
    const selected = source.slice(from, to)
    const wrapped = selected.length >= token.length * 2 && selected.startsWith(token) && selected.endsWith(token)
    const insert = wrapped ? selected.slice(token.length, -token.length) : token + selected + token
    const start = wrapped ? from : from + token.length
    const end = wrapped ? from + insert.length : to + token.length
    return { patch: { from, to, insert, expected: selected }, before: selection, after: { anchor: start, head: end } }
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
