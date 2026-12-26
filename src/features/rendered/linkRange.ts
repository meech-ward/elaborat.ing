import type { Mark, Node } from "prosemirror-model"
import { fluidSchema } from "./fluidSchema"

/** `address`: the link's text says where it goes, as in a link Markdown makes of a web or email address by itself. */
export type LinkRange = { from: number; to: number; mark: Mark; address: boolean }

const linkOf = (node: Node | null) => node?.marks.find((mark) => mark.type === fluidSchema.marks.link)

/** Where a link to an address goes when `address` is its text, as Markdown reads it. Email addresses can be several, with a subject. */
export function addressHref(address: string): string {
  if (/^[a-z][a-z\d+.-]*:/i.test(address)) return address
  if (/^www\./i.test(address)) return `http://${address}`
  return /^[^\s/@?,]+@[^\s/@?,]+(,[^\s/@?,]+@[^\s/@?,]+)*(\?\S*)?$/.test(address) ? `mailto:${address}` : address
}

/**
 * Where a link goes when a person types `typed` for it, and how that reads as
 * the link's own text. An email address is one with or without "mailto:"; a
 * file whose name looks like one is written "./name". Null for a "mailto:"
 * with something after it that is no address.
 */
export function typedDestination(typed: string): { href: string; text: string } | null {
  const [, mailto, people, query] = /^(mailto:)?([^?]*)(.*)$/is.exec(typed)!
  const each = people.split(/[\s,;]+/).filter(Boolean)
  const known = each.every((one) => (mailto ? /^[^\s@]+(@|%40)[^\s@]+$/i : /^[^\s/@]+@[^\s/@]+$/).test(one))
  if (known && (each.length > 0 || (mailto && query))) {
    const text = each.join(",") + query.replace(/\s/g, "%20")
    return { href: `mailto:${text}`, text: each.length > 0 ? text : `mailto:${text}` }
  }
  return mailto ? null : { href: addressHref(typed), text: typed }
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
