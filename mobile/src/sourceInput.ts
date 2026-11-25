import type { SourceCompletion, SourceSelection } from "../../shared/sourceContract"

import { splitsPair } from "../../shared/sourceText"
export { sourceReplacement } from "../../shared/sourceText"

export function boundedSelection(text: string, selection: SourceSelection): SourceSelection {
  const start = Math.max(0, Math.min(text.length, selection.start))
  const end = Math.max(start, Math.min(text.length, selection.end))
  const safeEnd = splitsPair(text, end) ? end + 1 : end
  return { start: start === end ? safeEnd : splitsPair(text, start) ? start - 1 : start, end: safeEnd }
}

/** Expand the default values and select the first tabstop in a catalog or D2 snippet. */
export function insertedCompletion(item: SourceCompletion) {
  const template = item.insertText
  if (!item.snippet) return { text: template, selection: { start: item.from + template.length, end: item.from + template.length } }
  let text = ""
  let cursor = 0
  let first = Infinity
  let selected: SourceSelection | undefined
  const tokens = /\\([\\$}])|\$(\d+)|\$\{(\d+):((?:\\.|[^}\\])*)\}|\$\{(\d+)\|((?:\\.|[^\\])*?)\|\}/g
  for (const match of template.matchAll(tokens)) {
    const index = match.index
    text += template.slice(cursor, index)
    cursor = index + match[0].length
    if (match[1]) { text += match[1]; continue }
    const order = Number(match[2] ?? match[3] ?? match[5]) || Number.MAX_SAFE_INTEGER
    const start = item.from + text.length
    const placeholder = match[4] ?? match[6]?.match(/^(?:\\.|[^,\\])*/)?.[0] ?? ""
    text += placeholder.replace(/\\([\\$},|])/g, "$1")
    if (order < first) {
      selected = { start, end: item.from + text.length }
      first = order
    }
  }
  text += template.slice(cursor)
  return { text, selection: selected ?? { start: item.from + text.length, end: item.from + text.length } }
}
