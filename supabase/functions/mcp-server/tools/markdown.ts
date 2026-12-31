import rehypeSanitize, { defaultSchema, type Options as Schema } from 'npm:rehype-sanitize@6.0.0'
import rehypeStringify from 'npm:rehype-stringify@10.0.1'
import remarkFrontmatter from 'npm:remark-frontmatter@5.0.0'
import remarkGfm from 'npm:remark-gfm@4.0.1'
import remarkParse from 'npm:remark-parse@11.0.0'
import remarkRehype from 'npm:remark-rehype@11.1.2'
import { unified } from 'npm:unified@11.0.5'
import { literalHtmlImage } from '../../../../src/features/images/referenceParser.ts'
import { normalizeImageFigures } from '../../../../src/features/images/figureNodes.ts'

// Renders a note to HTML for the read-only file view. Markdown and GFM only:
// raw HTML and MDX tags in the source are shown as text, never as markup,
// images become their alt text (the view cannot load them), and the result
// goes through rehype-sanitize's GitHub schema, which also drops links that
// are not http(s), mailto or relative.
//
// The exceptions are the app's embeds, `<Drawing src="..." />` and
// `<Diagram src="..." />` with a literal src, the same form the app reads
// (src/features/workbench/refs.ts), and its callouts. Each embed becomes an
// empty `<figure class="embed" data-embed="N">` that the view fills with the
// drawing, and the note's embeds are listed in the order of N. A
// `<Callout>` at the start of a block, with a string tone and title if any
// (`tone="warn"`, or `tone={"warn"}`), becomes `<aside class="callout"
// data-tone="info|warn|error">` around its Markdown up to its closing tag,
// blank lines included, as the app renders it
// (src/features/rendered/components.tsx); the view draws it as a callout.
//
// A note whose MDX goes further (imports and exports, other components,
// HTML, or expressions in braces) is marked `mdx`: the view previews it with
// the app's components (fileView.ts sends it the component files it needs).

/** A drawing or diagram a note embeds, by its project-relative path. */
export type EmbedRef = { kind: 'drawing' | 'diagram'; path: string }

/** What rendering found: the embeds in order, and whether any MDX showed as text or was left out. */
type Found = { embeds: EmbedRef[]; mdx: boolean; imageDefinitions: Map<string,string> }

/** The parts of an mdast node this module reads. */
type Node = {
  type: string
  name?: string
  value?: unknown
  alt?: unknown
  url?: string
  title?: string
  identifier?: string
  children?: Node[]
  data?: Record<string, unknown>
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** GFM pads each table row to the header width. References can also repeat a long URL on every use. */
function fitsExpansion(tree: Node, limit: number): boolean {
  const references = new Map<string, number>()
  const definitions = new Map<string, number>()
  function visit(node: Node): void {
    if (limit < 0) return
    if (node.type === 'table' && node.children) {
      limit -= 9 * node.children.length * (node.children[0]?.children?.length ?? 0) // <td></td>
    } else if (node.type === 'definition' && node.identifier && !definitions.has(node.identifier)) {
      const scheme = /^([^:/?#]*):/.exec(node.url ?? '')?.[1]
      const allowed = schema.protocols?.href
      const dropped = scheme !== undefined && allowed?.length && !allowed.includes(scheme)
      // Rehype removes this href. Keep its disallowed scheme marker short so converting each reference stays bounded.
      if (dropped) node.url = ':'
      definitions.set(node.identifier, (dropped ? 0 : (node.url?.length ?? 0)) + (node.title?.length ?? 0))
    } else if (node.type === 'projectImage') {
      const properties = node.data?.hProperties as { dataProjectImage: string }
      limit -= properties.dataProjectImage.length
    } else if (node.type === 'linkReference' && node.identifier) {
      references.set(node.identifier, (references.get(node.identifier) ?? 0) + 1)
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(tree)
  for (const [id, uses] of references) limit -= uses * (definitions.get(id) ?? 0)
  return limit >= 0
}

const EMBED_TAG = /^<(Drawing|Diagram)\s+src=(?:"([^"]{1,4096})"|'([^']{1,4096})')\s*\/>$/

/** The entities the app's literal editor writes, decoded once as JSX does. */
function decodeLiteral(raw: string): string {
  const entities: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#10': '\n', '#13': '\r',
  }
  return raw.replace(/&(amp|lt|gt|quot|apos|#39|#10|#13);/g, (_match, entity: string) => entities[entity])
}

/** The embed a whole tag is, or null for anything else. */
export function parseEmbedTag(tag: string): EmbedRef | null {
  const match = EMBED_TAG.exec(tag.trim())
  if (!match) return null
  const path = decodeLiteral(match[2] ?? match[3] ?? '')
  if (!path || path.startsWith('/') || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return null
  return { kind: match[1] === 'Diagram' ? 'diagram' : 'drawing', path }
}

/** The embeds an HTML node holds when it is nothing but embed tags, one per line. */
function embedsIn(value: string): EmbedRef[] | null {
  const whole = parseEmbedTag(value)
  if (whole) return [whole]
  const refs = value.split('\n').filter((line) => line.trim()).map(parseEmbedTag)
  return refs.length > 0 && refs.every((ref) => ref !== null) ? (refs as EmbedRef[]) : null
}

const isBlank = (node: Node) => node.type === 'text' && String(node.value ?? '').trim() === ''

function embedNode(index: number): Node {
  return { type: 'embed', data: { hName: 'figure', hProperties: { className: ['embed'], dataEmbed: String(index) } } }
}

const textOf = (node: Node): string =>
  node.type === 'text' ? String(node.value ?? '') : (node.children ?? []).map(textOf).join('')

/** MDX's import and export lines: code for the app, not part of what the note says. */
const isModuleSyntax = (node: Node) => node.type === 'paragraph' && /^(?:import\s+(?:['"{*]|[\w$]+\s*(?:,|from\b))|export\s+(?:[{}*]|(?:default|const|let|var|class|function|async)\b))/.test(textOf(node))

// A string prop: "x", 'x', {"x"} or {'x'}.
const CALLOUT = /^<Callout((?:\s+[A-Za-z][\w-]*=(?:"[^"]*"|'[^']*'|\{"[^"]*"\}|\{'[^']*'\}))*)\s*>([\s\S]*?)<\/Callout>$/
const ATTRIBUTE = /([A-Za-z][\w-]*)=(?:"([^"]*)"|'([^']*)'|\{"([^"]*)"\}|\{'([^']*)'\})/g
/** A block that opens a callout and does not close it: a blank line comes before its closing tag. */
const OPENS_CALLOUT = /^<Callout[\s>]/
/** Nodes whose children are blocks, where a callout can span several. */
const BLOCKS = new Set(['root', 'blockquote', 'listItem'])

/** The text with the indent its lines share taken off, as MDX reads a component's children. */
function dedent(text: string): string {
  const lines = text.replace(/^\n+|\s+$/g, '').split('\n')
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => /^[ \t]*/.exec(line)![0].length))
  return lines.map((line) => line.slice(Number.isFinite(indent) ? indent : 0)).join('\n')
}

/** A whole `<Callout ...>...</Callout>` as an aside around its Markdown, or null for anything else. */
function calloutNode(raw: string, found: Found): Node | null {
  const match = CALLOUT.exec(raw.trim())
  if (!match) return null
  const attributes = new Map(
    [...match[1].matchAll(ATTRIBUTE)].map((found) => [found[1], decodeLiteral(found[2] ?? found[3] ?? found[4] ?? found[5] ?? '')])
  )
  const tone = attributes.get('tone')
  const title = attributes.get('title')
  const body = dedent(match[2])
  const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as Node
  transform(tree, found, false, body)
  const heading: Node[] = title
    ? [{ type: 'paragraph', data: { hProperties: { className: ['callout-title'] } }, children: [{ type: 'text', value: title }] }]
    : []
  return {
    type: 'callout',
    data: { hName: 'aside', hProperties: { className: ['callout'], dataTone: tone === 'warn' || tone === 'error' ? tone : 'info' } },
    children: [...heading, ...(tree.children ?? [])],
  }
}

/** The note's text for a node, from where the parser found it. */
function sourceOf(node: Node, source: string): string {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  return start === undefined || end === undefined ? '' : source.slice(start, end)
}

/**
 * A callout with a blank line inside, which the parser splits into blocks:
 * from the one that opens it to the first that ends with its closing tag.
 * Returns the callout and how many blocks it took, or null.
 */
function spannedCallout(children: Node[], at: number, found: Found, source: string): [Node, number] | null {
  const opening = children[at]
  if (opening.type !== 'html' || !OPENS_CALLOUT.test(String(opening.value ?? '')) || String(opening.value).includes('</Callout>')) return null
  const end = children.findIndex((later, index) => index > at && /<\/Callout>\s*$/.test(sourceOf(later, source)))
  const from = opening.position?.start.offset
  const to = children[end]?.position?.end.offset
  if (end < 0 || from === undefined || to === undefined) return null
  const callout = calloutNode(source.slice(from, to), found)
  return callout ? [callout, end - at + 1] : null
}

function imageNode(src:string,alt:string):Node {
  return {type:'projectImage',data:{hName:'span',hProperties:{dataProjectImage:src}},children:[{type:'text',value:alt}]}
}
function transform(node: Node, found: Found, root: boolean, source: string): void {
  if(root) {
    const definitions=(part:Node)=>{ if(part.type==='definition' && part.identifier && part.url) found.imageDefinitions.set(part.identifier,part.url); for(const child of part.children??[]) definitions(child) };
    definitions(node);
  }
  const place = (refs: EmbedRef[]) =>
    refs.map((ref) => {
      found.embeds.push(ref)
      return embedNode(found.embeds.length - 1)
    })
  let skip = 0
  node.children = node.children?.flatMap((child, index, children): Node[] => {
    if (skip > 0) {
      skip--
      return []
    }
    if (root && isModuleSyntax(child)) {
      found.mdx = true
      return []
    }
    const spanned = BLOCKS.has(node.type) ? spannedCallout(children, index, found, source) : null
    if (spanned) {
      skip = spanned[1] - 1
      return [spanned[0]]
    }
    if(child.type==='mdxJsxFlowElement' && (child.name==='figure'||child.name==='figcaption')) {
      transform(child,found,false,source)
      return [{type:'imageFigure',data:{hName:child.name},children:child.children}]
    }
    if (child.type === 'html') {
      const literal=literalHtmlImage(String(child.value??''));
      if(literal) return [imageNode(literal.src,literal.alt)];
      const raw = String(child.value ?? '')
      const refs = embedsIn(raw)
      if (refs) return place(refs)
      const callout = calloutNode(String(child.value ?? ''), found)
      if (!callout) found.mdx = true
      return [callout ?? { type: 'text', value: String(child.value ?? '') }]
    }
    // A tag written over several lines, or a callout with its words on the
    // same line, parses as a paragraph of inline HTML.
    if (child.type === 'paragraph' && child.children?.some((part) => part.type === 'html')) {
      const parts = child.children.filter((part) => !isBlank(part))
      const refs = parts.map((part) => (part.type === 'html' ? parseEmbedTag(String(part.value ?? '')) : null))
      if (refs.every((ref) => ref !== null)) return place(refs as EmbedRef[])
      const callout = calloutNode(sourceOf(child, source), found)
      if (callout) return [callout]
    }
    // A tag with a JavaScript prop is not HTML to the parser, and an expression is text: both MDX all the same.
    if (child.type === 'text' && /<[A-Za-z]|\{/.test(String(child.value ?? ''))) found.mdx = true
    if (child.type === 'image' || child.type === 'imageReference') {
      const src=child.type==='image' ? child.url : found.imageDefinitions.get(child.identifier??'');
      return src ? [imageNode(src,typeof child.alt==='string'?child.alt:'')] : [{type:'text',value:typeof child.alt==='string'?child.alt:''}]
    }
    transform(child, found, false, source)
    return [child]
  })
}

/** GitHub's schema plus the empty embed figures and the callouts this module places. */
const schema: Schema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'figure', 'aside', 'figcaption'],
  attributes: {
    ...defaultSchema.attributes,
    figure: [['className', 'embed'], 'dataEmbed'],
    aside: [['className', 'callout'], ['dataTone', 'info', 'warn', 'error']],
    p: [...(defaultSchema.attributes?.p ?? []), ['className', 'callout-title']],
    span: [...(defaultSchema.attributes?.span ?? []), 'dataProjectImage'],
  },
}

/**
 * A note's sanitized HTML, the drawings and diagrams it embeds, in order,
 * and whether it has MDX the HTML shows as text or leaves out.
 */
type RenderedNote = { html: string; embeds: EmbedRef[]; mdx: boolean }
export function renderNote(source: string): RenderedNote
export function renderNote(source: string, maxHtmlChars: number): RenderedNote | null
export function renderNote(source: string, maxHtmlChars?: number): RenderedNote | null {
  const found: Found = { embeds: [], mdx: false, imageDefinitions:new Map() }
  const parser = unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ['yaml', 'toml'])
    .use(remarkGfm)
  let tree = parser.parse(source)
  // CommonMark takes the lines after an HTML tag up to a blank line as
  // raw HTML. End a standalone embed there and parse the whole note again:
  // a fence or a reference on the next line can span several blocks.
  const breaks: number[] = []
  function findEmbeds(node: Node) {
    for (const child of node.children ?? []) {
      if (child.type === 'html' && BLOCKS.has(node.type) && child.position?.start.offset !== undefined) {
        const lines = String(child.value).split(/\r?\n/)
        if (lines.length > 1 && parseEmbedTag(lines[0])) {
          let at = child.position.start.offset
          for (const line of lines.slice(0, -1)) {
            if (!parseEmbedTag(line)) break
            at = source.indexOf('\n', at) + 1
            if (!at) break
            breaks.push(at)
          }
        }
      } else findEmbeds(child)
    }
  }
  findEmbeds(tree as Node)
  if (breaks.length) {
    let start = 0
    source = breaks.map(at => {
      const part = source.slice(start, at)
      start = at
      return part + '\n'
    }).join('') + source.slice(start)
    tree = parser.parse(source)
  }
  normalizeImageFigures(tree)
  transform(tree as Node, found, true, source)
  if (maxHtmlChars !== undefined && !fitsExpansion(tree as Node, maxHtmlChars)) return null
  const processor = unified()
    .use(remarkRehype)
    .use(rehypeSanitize, schema)
    .use(rehypeStringify)
  const html = String(processor.stringify(processor.runSync(tree)))
  return { html, embeds: found.embeds, mdx: found.mdx }
}

/** Markdown source to sanitized HTML. */
export function renderMarkdown(source: string): string {
  return renderNote(source).html
}
