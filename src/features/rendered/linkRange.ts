import type { Mark, Node } from "prosemirror-model"
import { fluidSchema } from "./fluidSchema"

/** `address`: the link's text says where it goes, as in a link Markdown makes of a web or email address by itself. */
export type LinkRange = { from: number; to: number; mark: Mark; address: boolean }

const linkOf = (node: Node | null) => node?.marks.find((mark) => mark.type === fluidSchema.marks.link)

/** Where a link to an address goes when `address` is its text, as Markdown reads it. */
export function addressHref(address: string): string {
  if (/^[a-z][a-z\d+.-]*:/i.test(address)) return address
  if (/^www\./i.test(address)) return `http://${address}`
  return /^[^\s/@]+@[^\s/@]+$/.test(address) ? `mailto:${address}` : address
}

/**
 * The whole link at a position. One Markdown link can show as several anchors
 * around bold or italic text. Null where only part of it could be changed,
 * which would split it in two: a label with inline code, a line break or a
 * picture in it. Code holds no link mark here, so code right beside a link
 * counts as in it.
 */
export function linkRange(doc: Node, at: number): LinkRange | null {
  const pos = doc.resolve(at)
  const mark = linkOf(pos.nodeAfter) ?? linkOf(pos.nodeBefore)
  if (!mark) return null
  const parts: { node: Node; from: number; linked: boolean }[] = []
  pos.parent.forEach((node, offset) => parts.push({ node, from: pos.start() + offset, linked: mark.isInSet(node.marks) }))
  let first = parts.findIndex(({ node, from, linked }) => linked && at >= from && at <= from + node.nodeSize)
  if (first < 0) return null
  let last = first
  while (parts[first - 1]?.linked) first--
  while (parts[last + 1]?.linked) last++
  const inside = parts.slice(first, last + 1)
  if (inside.some(({ node }) => !node.isText)) return null
  for (const [beside, beyond] of [[parts[first - 1], parts[first - 2]], [parts[last + 1], parts[last + 2]]]) {
    if (beside?.node.marks.some((other) => other.type === fluidSchema.marks.code)) return null
    if (beside && !beside.node.isText && beyond?.linked) return null
  }
  const [{ node, from }] = inside
  return {
    from,
    to: inside.at(-1)!.from + inside.at(-1)!.node.nodeSize,
    mark,
    address: inside.length === 1 && addressHref(node.text!) === mark.attrs.href,
  }
}
