import { sourceReplacement } from "../../../shared/sourceText"
import type { SourceSelection } from "./renderedHistory"

/** Textareas expose LF for all line endings. Only newly inserted lines adopt the file's convention. */
export const displayText = (source: string) => source.replace(/\r\n?/g, "\n")

export function sourceOffset(source: string, displayed: number) {
  let offset = displayed
  for (let cr = source.indexOf("\r\n"); cr >= 0 && cr < offset; cr = source.indexOf("\r\n", cr + 2)) offset++
  return offset
}

export function displayOffset(source: string, offset: number) {
  return source.includes("\r\n") ? displayText(source.slice(0, offset)).length : offset
}

export function touchEdit(source: string, value: string, before: SourceSelection, after: SourceSelection) {
  const displayed = displayText(source)
  const start = Math.min(before.anchor, before.head)
  const end = Math.max(before.anchor, before.head)
  // Anchor an insertion/replacement at the selection even among identical characters.
  const middleEnd = value.length - (displayed.length - end)
  const change = middleEnd >= start && value.startsWith(displayed.slice(0, start)) && value.endsWith(displayed.slice(end))
    ? { from: start, to: end, insert: value.slice(start, middleEnd) }
    : sourceReplacement(displayed, value)
  const from = sourceOffset(source, change.from)
  const to = sourceOffset(source, change.to)
  let insert = change.insert.replace(/\n/g, source.match(/\r\n|\r|\n/)?.[0] ?? "\n")
  // A lone CR and LF on opposite sides of an edit are two visible line
  // breaks. Keep them distinct when removing or adding text between them.
  const nextIsLF = source[to] === "\n"
  if (source[from - 1] === "\r" && (insert.startsWith("\n") || (!insert && nextIsLF))) insert = "\n" + insert
  if (nextIsLF && insert.endsWith("\r")) insert += "\n"
  const next = source.slice(0, from) + insert + source.slice(to)
  const offsets = (text: string, range: SourceSelection) => ({ anchor: sourceOffset(text, range.anchor), head: sourceOffset(text, range.head) })
  return { patch: { from, to, insert, expected: source.slice(from, to) }, before: offsets(source, before), after: offsets(next, after) }
}
