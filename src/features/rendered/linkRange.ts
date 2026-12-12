import type { Node, Mark } from "prosemirror-model"

/** A single Markdown link may render as several anchors around bold/italic text. */
export function linkRange(doc: Node, at: number): { from: number; to: number; mark: Mark } | null {
  const pos = doc.resolve(at)
  const mark = pos.nodeAfter?.marks.find(mark => mark.type.name === "link") ?? pos.nodeBefore?.marks.find(mark => mark.type.name === "link")
  if (!mark) return null
  let run: { from: number; to: number; mark: Mark } | null = null
  let found: { from: number; to: number; mark: Mark } | null = null
  pos.parent.forEach((node, offset) => {
    const start = pos.start() + offset
    if (node.marks.some(candidate => candidate.eq(mark))) {
      if (run && run.to === start) run.to += node.nodeSize
      else run = { from: start, to: start + node.nodeSize, mark }
      if (at >= run.from && at <= run.to) found = run
    } else run = null
  })
  return found
}
