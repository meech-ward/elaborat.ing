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

/** A name no email address ends like, as in "logo@2x.png". */
const FILE = /\.(png|jpe?g|gif|webp|avif|svg|pdf|excalidraw|d2|mdx|json|txt)$/i
/** Nor a web site that anyone types: "plan.md" is a note, though Moldova's sites end so. */
const NAMED = /\.(md|markdown|[jt]sx?|py|go|s?css|log|heic|html?|csv|docx?|xlsx?|pptx?|zip|ya?ml)$/i
/** A web site's name first, as in "example.com/page": words with dots between them, the last of letters. */
const SITE = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}(?=(?::\d+)?(?:[/?#]|$))/iu
/** As Markdown can write it: a backslash or an angle bracket in an address is a code. */
const coded = (text: string) => text.replace(/[\\<>]/g, encodeURIComponent)

/**
 * Where a link goes when a person types `typed` for it, and how that reads as
 * the link's own text. An email address is one with or without "mailto:", or
 * as mail apps copy it, "Name <address>"; a web address can come without
 * "https://". A file whose name looks like one of them is written "./name". Null
 * for an email address with something else beside it, or "mailto:" without one.
 */
export function typedDestination(typed: string): { href: string; text: string } | null {
  const [, mailto, written, query] = /^(mailto:)?([^?]*)(.*)$/is.exec(typed)!
  const people = written.replace(/(?:"[^"]*"|[^"<>,;])*<\s*([^\s@<>]+@[^\s@<>]+)\s*>/g, " $1 ")
  const each = people.split(/[\s,;]+/).filter(Boolean)
  const known = each.every((one) => (mailto ? /^[^\s@]+(@|%40)[^\s@]+$/i : /^[^\s/@]+@[^\s/@]+$/).test(one))
  const file = !mailto && FILE.test(written)
  if (known && !file && (each.length > 0 || (mailto && query))) {
    const text = coded(each.join(",") + query.replace(/%(?![\da-f]{2})/gi, "%25").replace(/#/g, "%23").replace(/\s/g, "%20"))
    return { href: `mailto:${text}`, text: each.length > 0 ? text : `mailto:${text}` }
  }
  if (mailto || (!file && !typed.includes("/") && /[^\s@]@[^\s@]+\.[^\s@]/.test(written))) return null
  const site = /^www\./i.test(typed) ? undefined : SITE.exec(typed)?.[0]
  // A bare setup.py is a file. Preserve a site's path or common
  // second-level domain when the same suffix names a website.
  const pythonSite = site && /\.py$/i.test(site) &&
    (/^[:/]/.test(typed.slice(site.length)) || /\.(com|org|net|edu|gov|mil|gob)\.py$/i.test(site))
  const text = coded(site && !FILE.test(site) && (!NAMED.test(site) || pythonSite) ? `https://${typed}` : typed)
  return { href: file ? text : addressHref(text), text }
}

/** Text that is an address, whole: pasted over words, it is where they link to. */
export const isAddress = (text: string) => /^(?:https?:\/\/|www\.|mailto:)\S+$/i.test(text)

/**
 * The words from `from` to `to` that can become one link, without the spaces
 * at either end. Null when there are none, or not in one block, or with
 * something no link goes over: code, a picture, a line break.
 */
export function linkableWords(doc: Node, from: number, to: number): { from: number; to: number; text: string } | null {
  const { parent } = doc.resolve(from)
  if (!doc.resolve(from).sameParent(doc.resolve(to)) || !parent.inlineContent || !parent.type.allowsMarkType(fluidSchema.marks.link)) return null
  let only = true
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline && (!node.isText || node.marks.some((mark) => mark.type === fluidSchema.marks.code))) only = false
  })
  const selected = doc.textBetween(from, to)
  const text = selected.trim()
  if (!only || !text) return null
  const start = from + selected.length - selected.trimStart().length
  return { from: start, to: start + text.length, text }
}

/**
 * The whole link at a position. One Markdown link can show as several anchors
 * around bold or italic text. Null where only part of it could be changed,
 * which would split it in two: a label with inline code, a line break or a
 * picture in it. Adjacent links to the same destination can share a mark,
 * so keep the same guard when the code carries that mark.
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
  if (inside.some(({ node }) => !node.isText || fluidSchema.marks.code.isInSet(node.marks))) return null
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
