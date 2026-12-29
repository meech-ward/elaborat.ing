/**
 * The rendered note editor of the chat card (the MCP Apps view of show_file).
 *
 * It is the app's own rendered editor, run in one page: FluidEditor (the
 * preview frame's ProseMirror editor) edits the note, and each edit it sends
 * is checked here the way the app's RenderedEditor checks it, with
 * prepareFluidTransaction turning it into an exact source patch. So only the
 * edited text changes; every other byte of the note stays as it was. Embeds,
 * code, tables and other MDX are islands the editor cannot change: embeds show
 * the drawing the server drew, code blocks and tables show as the app's
 * rendered view shows them (readingMarkup.ts), and the rest shows as it is
 * written.
 *
 * ChatCard.tsx starts it when Edit is pressed; `bun run build:chat-card`
 * builds it into the card's script with the rest of the card (main.tsx).
 */
import { COMPONENT_CATALOG } from '../features/document/componentCatalog'
import {
  fluidSelectionForSourceOffset,
  fluidSourceSelection,
  prepareFluidTransaction,
  islandSources,
  projectFluidSource,
  type FluidProjection,
} from '../features/rendered/fluidProjection'
import { pasteClip, rememberCode } from '../features/rendered/paste'
import type { Clip } from '../features/rendered/protocol'
import type { DocumentFormat } from '../features/document'
import { clickToWrite } from '../preview/blankClick'
import { FluidEditor, SELECTION_REFUSED } from '../preview/fluidEditor'
import { readingTable } from './readingMarkup'
import { parseImageReferences, type ImageReference } from '../features/images/referenceParser.ts';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

/** A drawing or diagram a note embeds, as the server reads it (tools/markdown.ts). */
export type EmbedRef = { kind: 'drawing' | 'diagram'; path: string }

export type CardEditorOptions = {
  mount: HTMLElement
  text: string
  format: DocumentFormat
  path?: string
  image?: (reference: {key:string;alt:string}) => HTMLElement | null
  /** The drawn embed for a `<Drawing>` or `<Diagram>` tag, or null to show the tag as written. */
  embed: (ref: EmbedRef) => HTMLElement | null
  /** A fenced code block, from its code and language ('' for none). */
  code: (text: string, language: string) => HTMLElement
  /** A short message about the last edit, or null to clear it. */
  notice: (message: string | null) => void
  /** Called after each accepted edit, with whether the note differs from where it started. */
  change: (dirty: boolean) => void
}

export type CardEditor = {
  /** The note's source once every edit in flight is checked. */
  source(): Promise<string>
  destroy(): void
}

const EMBED_TAG = /^<(Drawing|Diagram)\s+src=(?:"([^"]{1,4096})"|'([^']{1,4096})')\s*\/>$/
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#10': '\n', '#13': '\r',
}

/** The embed a whole tag is, or null: the same rule as the server's parseEmbedTag. */
export function parseEmbedTag(tag: string): EmbedRef | null {
  const match = EMBED_TAG.exec(tag.trim())
  if (!match) return null
  const path = (match[2] ?? match[3] ?? '').replace(/&(amp|lt|gt|quot|apos|#39|#10|#13);/g, (_all, name: string) => ENTITIES[name])
  if (!path || path.startsWith('/') || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return null
  return { kind: match[1] === 'Diagram' ? 'diagram' : 'drawing', path }
}

type Ast = { type: string; value?: string; alt?: string | null; url?: string; children?: Ast[] }
const captionParser = unified().use(remarkParse).use(remarkGfm);

const textOf = (ast: Ast): string =>
  ast.type === 'text' || ast.type === 'inlineCode' ? (ast.value ?? '') : (ast.children ?? []).map(textOf).join('')

const PHRASING: Record<string, string> = { inlineCode: 'code', strong: 'strong', emphasis: 'em', delete: 'del', link: 'a' }

/** A table cell's words, with their inline code, emphasis and links (a link that goes nowhere: the cell cannot be edited). */
function phrasing(ast: Ast, links = false): Node[] {
  return (ast.children ?? []).map((child) => {
    if (child.type === 'break') return document.createElement('br');
    const tag = PHRASING[child.type]
    if (!tag) return document.createTextNode(textOf(child))
    const element = document.createElement(tag)
    if (child.type === 'inlineCode') element.textContent = child.value ?? ''
    else element.append(...phrasing(child,links))
    if (links && child.type === 'link' && child.url) {
      try {
        const url = new URL(child.url,location.href);
        if (['http:','https:','mailto:'].includes(url.protocol)) element.setAttribute('href',child.url);
      } catch { /* Keep malformed and non-web links as words. */ }
    }
    return element
  })
}

/** An island's content: its drawing, its code or table, or its source as written. */
function renderIsland(element: HTMLElement, ast: Ast | undefined, source: string, inline: boolean, { embed, code,image }: Pick<CardEditorOptions, 'embed' | 'code' | 'image'>, imageReference?:ImageReference) {
  const imageNode = imageReference && image?.(imageReference);
  if (imageNode) {
    if (imageReference.figure) {
      const figure = document.createElement('figure');
      const caption = document.createElement('figcaption');
      const tree = captionParser.parse(imageReference.figure.caption) as Ast;
      for (const block of tree.children ?? []) caption.append(...phrasing(block,true));
      figure.append(imageNode,caption);
      element.replaceChildren(figure);
    } else element.replaceChildren(imageNode);
    return;
  }
  const ref = parseEmbedTag(source)
  const drawn = ref ? embed(ref) : null
  if (drawn) {
    element.replaceChildren(drawn)
    return
  }
  // Compiling the note turns the island's code node into a component, so a
  // fenced block is found from its source.
  const fence = /^(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n?[ \t]*\1[`~]*[ \t]*$/.exec(source)
  if (fence) {
    element.replaceChildren(code(fence[3], fence[2].trim().split(/\s+/)[0]))
    return
  }
  if (ast?.type === 'table') {
    const table = document.createElement('table')
    const head = table.createTHead()
    const body = table.createTBody()
    for (const [index, row] of (ast.children ?? []).entries()) {
      const tr = (index === 0 ? head : body).insertRow()
      for (const cell of row.children ?? []) {
        const td = document.createElement(index === 0 ? 'th' : 'td')
        td.append(...phrasing(cell))
        tr.append(td)
      }
    }
    element.replaceChildren(readingTable(table))
    return
  }
  if (ast?.type === 'image') {
    element.textContent = ast.alt ?? ''
    return
  }
  const written = document.createElement(inline ? 'code' : 'pre')
  written.className = 'island-source not-prose'
  written.textContent = source
  element.replaceChildren(written)
}

type Selection = { anchor: number; head: number }
type Message =
  | { kind: 'fluid-pending'; pending: boolean }
  | {
      kind: 'fluid-transaction'
      epoch: number
      operation: number
      steps: unknown[]
      before: Selection
      after: Selection
      group: string
      syntax?: Parameters<typeof prepareFluidTransaction>[3]
    }
  | ({ kind: 'fluid-paste'; epoch: number; from: number; to: number; cut?: { from: number; to: number }; spaced?: true; before: Selection } & Clip)
  | { kind: 'fluid-history'; epoch: number; direction: 'undo' | 'redo' }
  | { kind: 'edit-rejected'; message: string }
  | { kind: 'rendered' }

/** A step to undo or redo: the note's text, and where the person was in it when the source has that place. */
type Point = { text: string; offset?: number }

/** The end of what is not the same in `now` as in `was`. */
const changedTo = (was: string, now: string): number => {
  let same = 0
  while (same < Math.min(was.length, now.length) && was.at(-1 - same) === now.at(-1 - same)) same++
  return now.length - same
}

const SESSION = 'chat-card'

/** Shows the note in `mount` as an editable rendered document. */
export async function startCardEditor(options: CardEditorOptions): Promise<CardEditor> {
  const { mount, format, embed, code, image,notice, change } = options
  const original = options.text
  const environment = { source: original, catalog: COMPONENT_CATALOG, modules: [], key: '', code: [] }
  let imageReferences:ImageReference[] = [];
  const findImages = async (text: string) => {
    imageReferences = await parseImageReferences(text,format,options.path ?? `note.${format}`);
  }
  const project = async (text: string) => {
    await findImages(text);
    return projectFluidSource(text, format, { ...environment, source: text });
  }
  let projection: FluidProjection = await project(original)
  /** The one the editor was last given. */
  let shown = projection
  let epoch = 0
  let operation = 0
  let revision = 0
  let group = ''
  let pending = false
  /** Steps in the history asked for and not taken yet. */
  let steps = 0
  let work: Promise<void> = Promise.resolve()
  const ownCode = new Set<string>()
  const undo: Point[] = []
  const redo: Point[] = []
  const idle: Array<() => void> = []

  const islandAst = () => {
    const byId = new Map<string, Ast>()
    for (const entry of projection.mapping.nodes) {
      if (entry.node.type.name === 'object' || entry.node.type.name === 'inline_object') byId.set(entry.node.attrs.id, entry.ast as Ast)
    }
    return byId
  }

  const fillIslands = () => {
    const asts = islandAst()
    for (const [id, element] of editor.islands) {
      if (element.dataset.filled === id) continue
      const island = projection.islands.find((entry) => entry.id === id)
      if (!island) continue
      element.dataset.filled = id
      const reference = imageReferences.find(reference => reference.from === island.from || (reference.figure?.from === island.from && reference.figure.to <= island.to));
      renderIsland(element, asts.get(id), projection.text.slice(island.from, island.to), island.inline, { embed, code,image },reference)
    }
  }

  const render = (reset: boolean, selection?: Selection, answer: { nearest?: boolean; answersPaste?: boolean } = {}) => {
    const sources = islandSources(projection)
    rememberCode(ownCode, projection)
    shown = projection
    editor.receive({
      kind: 'render',
      session: SESSION,
      revision,
      code: projection.code,
      slots: [],
      fluid: {
        epoch,
        operation,
        reset,
        runtimeKey: projection.runtimeKey,
        doc: projection.doc.toJSON(),
        selection,
        ...answer,
        islands: projection.islands.map(({ id, from }) => ({ id, from, source: sources.get(id) })),
      },
    })
    fillIslands()
    if (selection) editor.showCaret()
  }

  const settle = () => {
    if (pending) return
    while (idle.length) idle.shift()!()
  }

  // Undo and redo step through the note's source, like the app's Source history.
  const restore = async (from: Point[], to: Point[]) => {
    const point = from.pop()
    const was = projection.text
    if (point) {
      // Only the first of several steps starts from what the editor shows.
      const at = shown === projection ? fluidSourceSelection(projection, editor.view.state.selection)?.head : undefined
      to.push({ text: was, offset: at })
      projection = await project(point.text)
      revision++
    }
    // One answer to all the steps asked for, and with nothing to undo too:
    // the editor keeps what is typed until it hears back.
    if (--steps) return
    epoch++
    operation = 0
    group = ''
    render(true, point && (fluidSelectionForSourceOffset(projection, point.offset ?? changedTo(was, point.text)) ?? undefined))
    change(projection.text !== original)
  }

  const remember = (before: FluidProjection, selection: Selection) => {
    undo.push({ text: before.text, offset: fluidSourceSelection(before, selection)?.head })
    redo.length = 0
  }

  const accept = async (message: Extract<Message, { kind: 'fluid-transaction' }>) => {
    if (message.epoch !== epoch || message.operation !== operation + 1) return
    const before = projection
    try {
      const result = await prepareFluidTransaction(
        { text: before.text, revision, format },
        before,
        message.steps,
        message.syntax,
      )
      if (message.group !== group) {
        remember(before, message.before)
        group = message.group
      }
      projection = result.projection
      if (result.text !== before.text) revision++
      operation = message.operation
      // An edit taken in the nearest form Markdown can store: the editor takes that document.
      render(false, undefined, { nearest: result.nearest !== null })
      notice(null)
      change(projection.text !== original)
    } catch {
      epoch++
      operation = 0
      render(true, message.before)
      notice('That edit cannot be made here, so it was undone.')
    }
  }

  // A paste is one step to undo, with the caret after what came in.
  const paste = async (message: Extract<Message, { kind: 'fluid-paste' }>) => {
    // The editor pastes again in the document that came first.
    if (message.epoch !== epoch) return
    const before = projection
    let selection = message.before
    let refused: string | null = null
    try {
      const made = await pasteClip({ text: before.text, revision, format }, before, message, message, ownCode)
      if (made) {
        await findImages(made.text)
        remember(before, message.before)
        projection = made.projection
        selection = made.selection
        revision++
      }
    } catch {
      refused = 'That cannot be pasted here.'
    }
    epoch++
    operation = 0
    render(true, selection, { answersPaste: true })
    notice(refused)
    change(projection.text !== original)
  }

  const receive = (raw: object) => {
    const message = raw as Message
    switch (message.kind) {
      case 'fluid-pending':
        pending = message.pending
        return settle()
      case 'fluid-transaction':
        work = work.then(() => accept(message))
        return
      case 'fluid-paste':
        work = work.then(() => paste(message))
        return
      case 'fluid-history':
        steps++
        work = work.then(() => (message.direction === 'undo' ? restore(undo, redo) : restore(redo, undo)))
        return
      case 'edit-rejected':
        notice(
          message.message === SELECTION_REFUSED
            ? 'That selection includes an embed or other MDX. Change those in elaborat.ing.'
            : message.message,
        )
        return
    }
  }

  const editor = new FluidEditor(mount, () => queueMicrotask(fillIslands), receive, { format: () => format })
  const closed = new AbortController()
  clickToWrite(document, () => editor, { signal: closed.signal })
  render(true)

  return {
    async source() {
      // Wait until the editor has sent every edit and each one is checked.
      for (;;) {
        await work
        if (pending) await new Promise<void>((resolve) => idle.push(resolve))
        const current = work
        await current
        if (current === work && !pending) return projection.text
      }
    },
    destroy() {
      closed.abort()
      editor.destroy()
    },
  }
}
