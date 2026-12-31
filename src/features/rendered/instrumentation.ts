/**
 * Source-offset instrumentation for the rendered editor.
 *
 * The renderer never re-serializes the document. Instead it parses the real
 * source with the official MDX compiler (or the same compiler in `md`
 * format for plain `.md`, so markdown stays literal markdown and braces
 * never evaluate as expressions), records byte offsets for editable prose
 * leaves and literal component props, and builds checked
 * `{ from, to, insert, expected }` patches. Unrelated bytes (imports,
 * comments, formatting, other content) are never touched.
 */
import { compile, type CompileOptions } from "@mdx-js/mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";
import {
  parseExpressionLiteral,
  type LiteralPropKind,
  type PropSyntax,
} from "./protocol";
import type { DocumentFormat } from "./types";
import { addressPlacesPlugin } from "./addressPlaces";
import { collectBlocks, type BlockMap } from "./blocks";
import { proseWithin, type ProseWithin } from "../document";
import { COMPONENT_CATALOG, type ComponentDefinition } from "../document/componentCatalog";
import { workspaceImportPlugin } from "../document/componentModules";
import { codeRegion, type CodeRegion } from './sourceRegions';
import { projectImagesPlugin } from '../images/compileImages';
import { literalHtmlImage } from '../images/references';
import { normalizeImageFigures } from '../images/figureNodes';
export { encodeTextLeaf } from './sourceRegions';

export type SourceRange = { from: number; to: number };

/** An editable run of prose with its exact source range. */
export type TextLeaf = SourceRange & { expected: string; literal?: boolean; tight?: boolean; code?: CodeRegion; within?: ProseWithin; around?: readonly [string, string] };

export type { LiteralPropKind };

export type LiteralProp = SourceRange & {
  name: string;
  kind: LiteralPropKind;
  /** Quoted (`title="..."`) or braced (`title={...}`) source context. */
  syntax: PropSyntax;
  expected: string;
  value: number | string | boolean;
};

export type ComponentSlot = SourceRange & {
  /** Stable index used as the `__slot` marker in preview compilation. */
  index: number;
  element: string;
  props: LiteralProp[];
  supported: boolean;
  /** Static invocation children can be editable even without literal prop controls. */
  editableChildren?: boolean;
  reason?: string;
};

export type Instrumentation = BlockMap & {
  leaves: TextLeaf[];
  tables: SourceRange[];
  components: ComponentSlot[];
};

type Positioned = {
  position?: {
    start: { offset?: number };
    end: { offset?: number };
  };
};

type MdxJsxAttribute =
  | { type: "mdxJsxExpressionAttribute"; value: string }
  | { type: "mdxJsxAttribute"; name: string; value: string | null | object }
  | { type: string; name?: string; value?: unknown };

type MdxJsxElement = Positioned & {
  type: string;
  name?: string;
  attributes?: MdxJsxAttribute[];
};

function offsets(node: Positioned): SourceRange | null {
  const from = node.position?.start.offset;
  const to = node.position?.end.offset;
  if (typeof from !== "number" || typeof to !== "number" || !(from < to))
    return null;
  return { from, to };
}

const SPACES_TO_LINE_END = /[ \t]*(?=\r?\n|$)/y;
/**
 * The spaces after `node`, the last text of a paragraph or heading, up to the
 * end of its line. Markdown leaves them out of the text, but someone typing
 * there has them before the next word.
 */
function spacesAfter(source: string, node: unknown, parent: unknown, to: number): string {
  const { type, children } = (parent ?? {}) as { type?: string; children?: unknown[] };
  if ((type !== "paragraph" && type !== "heading") || children?.at(-1) !== node) return "";
  SPACES_TO_LINE_END.lastIndex = to;
  return SPACES_TO_LINE_END.exec(source)?.[0] ?? "";
}

/** Literal source text for a new numeric prop value, e.g. `4`. */
export function numberLiteral(next: number): string {
  if (!Number.isFinite(next))
    throw new Error("Prop value must be a finite number.");
  return String(next);
}

/** Literal source text for a new braced string prop value, e.g. `"New title"`. */
export function stringLiteral(next: string): string {
  return JSON.stringify(next);
}

/** Literal source text for a new boolean prop value. */
export function booleanLiteral(next: boolean): string {
  return next ? "true" : "false";
}

function locateLiteral(
  source: string,
  attrFrom: number,
  attrTo: number,
): { inner: string; from: number; to: number; syntax: PropSyntax } | null {
  const slice = source.slice(attrFrom, attrTo);
  // Form: name="string" or name='string' or name={expression}.
  const quoted = /^[A-Za-z_$][\w$.-]*\s*=\s*("([^"]*)"|'([^']*)')/.exec(slice);
  if (quoted) {
    const full = quoted[1];
    const start = attrFrom + (quoted[0].length - full.length);
    return {
      inner: full,
      from: start,
      to: start + full.length,
      syntax: full.startsWith('"') ? "quoted-double" : "quoted-single",
    };
  }
  const braced = /^[A-Za-z_$][\w$.-]*\s*=\s*\{([\s\S]*)\}$/.exec(
    slice.trimEnd(),
  );
  if (braced) {
    const open = slice.indexOf("{");
    const close = slice.lastIndexOf("}");
    if (open === -1 || close === -1 || close <= open) return null;
    return {
      inner: slice.slice(open + 1, close),
      from: attrFrom + open + 1,
      to: attrFrom + close,
      syntax: "braced",
    };
  }
  return null;
}

/**
 * Extract literal props for one JSX element from source. Any attribute that
 * is not a plain number/string/boolean literal (spread, expression,
 * template, member access) makes the whole element unsupported: computed
 * output is identified, never silently rewritten.
 */
export function extractLiteralProps(
  source: string,
  element: string,
  attributes: MdxJsxAttribute[],
  attrRanges: SourceRange[],
): { props: LiteralProp[]; supported: boolean; reason?: string } {
  const props: LiteralProp[] = [];
  const names = new Set<string>();
  for (let i = 0; i < attributes.length; i++) {
    const attr = attributes[i];
    if (attr.type !== "mdxJsxAttribute" || typeof attr.name !== "string") {
      return {
        props: [],
        supported: false,
        reason: `<${element}> uses a spread or computed attribute; edit it in source.`,
      };
    }
    if (attr.name === "__slot") continue;
    if (names.has(attr.name)) return { props: [], supported: false, reason: `<${element}> repeats attribute ${attr.name}; edit it in source.` };
    names.add(attr.name);
    const range = attrRanges[i];
    if (!range) {
      return {
        props: [],
        supported: false,
        reason: `<${element}> has an attribute without source offsets; edit it in source.`,
      };
    }
    const located = locateLiteral(source, range.from, range.to);
    if (!located) {
      return {
        props: [],
        supported: false,
        reason: `<${element} ${attr.name}> is not a plain literal; edit it in source.`,
      };
    }
    const value = attr.value;
    if (typeof value === "string") {
      // Quoted string attribute: value excludes the quotes; the range keeps
      // them, so patches rewrite only this literal.
      props.push({
        name: attr.name,
        kind: "string",
        syntax: located.syntax,
        from: located.from,
        to: located.to,
        expected: located.inner,
        value,
      });
      continue;
    }
    if (value != null && typeof value === "object") {
      const literal = parseExpressionLiteral(located.inner);
      if (!literal) {
        return {
          props: [],
          supported: false,
          reason: `<${element} ${attr.name}> is a computed expression; edit it in source.`,
        };
      }
      props.push({
        name: attr.name,
        kind: literal.kind,
        syntax: located.syntax,
        from: located.from,
        to: located.to,
        expected: located.inner,
        value: literal.value,
      });
      continue;
    }
    return {
      props: [],
      supported: false,
      reason: `<${element} ${attr.name}> has no value literal; edit it in source.`,
    };
  }
  return { props, supported: true };
}

function collectMdx(tree: unknown, source: string, catalog: readonly ComponentDefinition[] = COMPONENT_CATALOG): Instrumentation {
  const elements: Array<MdxJsxElement & SourceRange> = [];
  const texts: Array<{ range: SourceRange; within?: ProseWithin; spaces?: string; afterMark?: boolean }> = [];
  const codes: TextLeaf[] = [];
  const tables: SourceRange[] = [];
  const around = new Map<unknown, ProseWithin | undefined>();

  visit(tree as never, (node: unknown, _index: unknown, parent: unknown) => {
    const typed = node as { type?: string; value?: unknown } & Positioned &
      MdxJsxElement;
    const within = around.get(parent);
    around.set(node, proseWithin(typed, source, within));
    if (
      typed.type === "mdxJsxFlowElement" ||
      typed.type === "mdxJsxTextElement"
    ) {
      const range = offsets(typed);
      if (range && typeof typed.name === "string") {
        elements.push({ ...(typed as MdxJsxElement), ...range });
      }
      return;
    }
    if (typed.type === "text" && typeof typed.value === "string") {
      if (typed.value.trim() === "") return;
      const range = offsets(typed);
      if (range) {
        const previous = typeof _index === "number" && _index > 0
          ? (parent as { children: { type: string }[] }).children[_index - 1] : undefined;
        texts.push({ range, within, spaces: spacesAfter(source, node, parent, range.to), afterMark: previous && FORMATTED.has(previous.type) });
      }
    }
    if (typed.type === "table") {
      const range = offsets(typed);
      if (range) tables.push(range);
      for (const { at } of openCells(source, typed)) texts.push({ range: { from: at, to: at }, within });
    }
    if (typed.type === 'code' && typeof typed.value === 'string') {
      const range = offsets(typed);
      if (range) {
        const code = codeRegion(source, range.from, range.to, typed.value, (typed as { lang?: string }).lang ?? '');
        if (code) codes.push({ ...range, expected: source.slice(range.from, range.to), code });
      }
    }
  });

  const components: ComponentSlot[] = elements.map((element, index) => {
    const attrRanges: SourceRange[] = [];
    for (const attr of element.attributes ?? []) {
      const range = offsets(attr as Positioned);
      attrRanges.push(range ?? { from: element.from, to: element.from });
    }
    const definition = catalog.find(entry => entry.name === element.name && entry.editableProps);
    if (!definition) {
      return {
        index,
        element: element.name ?? "unknown",
        from: element.from,
        to: element.to,
        props: [],
        supported: false,
        editableChildren: editableChildNames.has(element.name ?? ''),
        reason: `<${element.name}> is not a source-editable component; edit it in source.`,
      };
    }
    const extracted = extractLiteralProps(
      source,
      element.name ?? "",
      element.attributes ?? [],
      attrRanges,
    );
    return {
      index,
      element: element.name ?? "",
      from: element.from,
      to: element.to,
      props: extracted.props.filter(prop => definition.props.some(p => p.name === prop.name && p.type === prop.kind)),
      supported: extracted.supported,
      editableChildren: editableChildNames.has(element.name ?? ''),
      reason: extracted.reason,
    };
  });

  const insideUnsupported = (range: SourceRange): boolean =>
    components.some(
      (component) =>
        !component.supported && !component.editableChildren &&
        range.from >= component.from &&
        range.to <= component.to,
    );

  const leaves: TextLeaf[] = texts
    .filter(({ range }) => !insideUnsupported(range))
    .map(({ range, within, spaces = '', afterMark }) => {
      const literal = components.some(component => component.editableChildren && range.from >= component.from && range.to <= component.to);
      const to = range.to + (literal ? spaces.length : 0);
      return {
        from: range.from,
        to,
        expected: source.slice(range.from, to),
        ...(within ? { within } : {}),
        ...((range.from === range.to || afterMark) && CLOSES_TIGHTLY.test(source.slice(0, range.from)) ? { tight: true } : {}),
        ...(literal ? { literal: true } : {}),
      };
    });
  for (const component of components.filter(entry => entry.editableChildren)) {
    const empty = emptyContent(source, component);
    if (empty && !insideUnsupported(empty)) leaves.push({ ...empty, literal: true, around: aroundText(empty.expected) });
  }

  const blockMap = collectBlocks(tree, source);
  return {
    leaves: [
      ...leaves,
      ...codes.filter(region => !insideUnsupported(region)),
      ...blockMap.richLeaves
        .filter((leaf) => leaf.from === leaf.to)
        .map(({ from, to, expected }) => ({ from, to, expected })),
    ],
    components,
    tables,
    ...blockMap,
  };
}

function capturePlugin(collected: { tree: unknown | null }) {
  return (tree: unknown) => {
    collected.tree = tree;
  };
}

type PositionedTree = {
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: PositionedTree[];
  attributes?: PositionedTree[];
};

/**
 * The parser skips a byte order mark at the start of a file, so its offsets
 * count from the character after it. Every range here is an offset into the
 * source itself, so move them past the mark: a file saved with one is edited
 * in place and keeps it.
 */
function sourceOffsetsPlugin() {
  return (tree: unknown, file: { value: unknown }) => {
    if (!String(file.value).startsWith("﻿")) return;
    const moved = new WeakSet<object>();
    const move = (point: { offset?: number } | undefined) => {
      if (!point || typeof point.offset !== "number" || moved.has(point)) return;
      moved.add(point);
      point.offset += 1;
    };
    const walk = (node: PositionedTree) => {
      move(node.position?.start);
      move(node.position?.end);
      for (const child of node.children ?? []) walk(child);
      for (const attribute of node.attributes ?? []) walk(attribute);
    };
    walk(tree as PositionedTree);
  };
}

// The offsets plugin runs first, before any plugin reads a position.
const SHARED_REMARK_PLUGINS = [sourceOffsetsPlugin, remarkGfm, addressPlacesPlugin, remarkFrontmatter] as const;

// Only components whose implementations preserve their static children. Chart
// descriptors, resources and unknown JSX never acquire text-edit authority here.
const editableChildNames = new Set([
  'Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardContent', 'CardFooter',
  'Alert', 'AlertTitle', 'AlertDescription', 'Callout', 'Badge', 'Button', 'Columns',
  'Note', 'Warning', 'Important', 'ExampleCard', 'Instruction', 'Instruction.Action',
  'Instruction.Implementation', 'SideBySide', 'SideBySide.Block', 'SideBySideBlock', 'Tabs', 'Tab',
  'div', 'span', 'p', 'section', 'article', 'aside', 'header', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'b', 'i', 'u', 's', 'a',
  'ul', 'ol', 'li', 'blockquote', 'details', 'summary', 'figcaption', 'figure',
  'table', 'thead', 'tbody', 'tr', 'td', 'th',
]);

/** Text that ends in closing marks which a letter right after them would stop from closing. */
export const CLOSES_TIGHTLY = /(?:_|[^\p{L}\p{N}\s*~][*~]+)$/u;
const FORMATTED = new Set(['strong', 'emphasis', 'delete', 'inlineCode', 'link']);

/**
 * A table's cells with a place for text that no text is in yet, and where that
 * is. In an empty one, `| |`, it is where a cell's text starts in a table laid
 * out by Format, so a cell whose text was deleted is the same place, and keeps
 * the caret (SourceDraftStore.cell). In one that ends in formatted text it is
 * after that text, so writing goes on without the formatting.
 */
function openCells(source: string, table: unknown): { cell: { children: unknown[] }; at: number }[] {
  const { align, children: rows } = table as { align?: (string | null)[]; children: { children: ({ children: unknown[] } & Positioned)[] }[] };
  return rows.flatMap((row) => row.children.flatMap((cell, column) => {
    const last = cell.children.at(-1) as ({ type?: string } & Positioned) | undefined;
    if (last) {
      const at = FORMATTED.has(last.type ?? '') ? offsets(last) : null;
      // An address Markdown makes a link of goes on being typed.
      return at && (last.type !== 'link' || source[at.from] === '[') ? [{ cell, at: at.to }] : [];
    }
    const range = offsets(cell);
    if (!range) return [];
    const [, bar, space] = /^(\|?)([ \t]*)/.exec(source.slice(range.from, range.to))!;
    const before = align?.[column] === 'right' ? space.length - 1 : align?.[column] === 'center' ? Math.floor(space.length / 2) : 1;
    return [{ cell, at: range.from + bar.length + Math.max(0, Math.min(before, space.length)) }];
  }));
}

/** The space between the tags of a component with nothing in it, which its first text takes. */
function emptyContent(source: string, component: SourceRange): (SourceRange & { expected: string }) | undefined {
  const raw = source.slice(component.from, component.to);
  const close = /<\/[\w.:-]+\s*>$/.exec(raw);
  if (!close) return undefined;
  // A conservative first delimiter avoids mistaking a nested child's closing
  // tag for this element's opener. An attribute containing `>` simply does not
  // get a place for text (nonempty children still work).
  const opened = raw.indexOf('>') + 1, expected = raw.slice(opened, close.index);
  return opened && !expected.trim()
    ? { from: component.from + opened, to: component.from + close.index, expected }
    : undefined;
}

/**
 * What stands before and after a text written in `space`, all there is
 * between a component's tags. A closing tag on a line of its own ends the
 * component only below its text: the text takes the middle line between the
 * tags, where one that was deleted stood, or a new one, as far in as the
 * tag is.
 */
function aroundText(space: string): [string, string] {
  const lines = space.split(/(\r?\n)/), breaks = (lines.length - 1) / 2;
  if (!breaks) return ['', ''];
  const at = 2 * Math.max(1, Math.floor(breaks / 2)), last = lines.at(-1)!;
  const indent = lines[at].length < last.length ? last : lines[at];
  return [lines.slice(0, at).join('') + indent, lines.slice(at + 1).join('') || lines[1] + last];
}

/**
 * Instrument an MDX document: editable prose leaves plus Counter/Callout
 * literal-prop slots, all with byte offsets into `source`. Throws a
 * descriptive compile error for invalid MDX; the caller keeps the source
 * recoverable and shows the message.
 */
/**
 * A compile error's message, ending with the line and column the compiler
 * gave it when the message doesn't already name a place, so Source can
 * underline the error where it is (parseErrorPosition).
 */
function placedMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // JavaScriptCore puts its own throw site on ordinary errors. Only the
  // parser's place identifies a position inside the document.
  if (!("place" in error) || !error.place || typeof error.place !== "object") return error.message;
  const place = "start" in error.place ? error.place.start : error.place;
  if (!place || typeof place !== "object" || !("line" in place) || !("column" in place)) return error.message;
  const { line, column } = place;
  return typeof line === "number" && typeof column === "number" && !/\d+:\d+/.test(error.message)
    ? `${error.message} (${line}:${column})`
    : error.message;
}

export async function instrumentMdxSource(
  source: string,
  catalog: readonly ComponentDefinition[] = COMPONENT_CATALOG,
): Promise<Instrumentation> {
  const collected: { tree: unknown | null } = { tree: null };
  try {
    await compile(source, {
      outputFormat: "function-body",
      remarkPlugins: [
        ...SHARED_REMARK_PLUGINS,
        [capturePlugin, collected] as never,
      ],
    });
  } catch (error) {
    throw new Error(
      `Invalid MDX: ${placedMessage(error)}`,
    );
  }
  if (!collected.tree)
    throw new Error("Invalid MDX: the parser produced no document.");
  return collectMdx(collected.tree, source, catalog);
}

/**
 * Instrument a plain `.md` document through the same official compiler in
 * `md` format: markdown stays literal markdown (no JSX recognition, braces
 * never evaluate as expressions) and no JavaScript is ever evaluated for
 * this format. Leaves carry the same exact source slices as MDX.
 */
export async function instrumentMarkdownSource(
  source: string,
): Promise<Instrumentation> {
  const collected: { tree: unknown | null } = { tree: null };
  try {
    await compile(source, {
      outputFormat: "function-body",
      format: "md",
      remarkPlugins: [
        ...SHARED_REMARK_PLUGINS,
        () => normalizeImageFigures,
        [capturePlugin, collected] as never,
      ],
    });
  } catch (error) {
    throw new Error(
      `Invalid Markdown: ${placedMessage(error)}`,
    );
  }
  if (!collected.tree)
    throw new Error("Invalid Markdown: the parser produced no document.");
  return collectMdx(collected.tree, source);
}

const expressionLiteral = (raw: string): Record<string, unknown> => ({
  type: "mdxJsxExpressionAttribute",
  value: raw,
  data: {
    estree: {
      type: "Program",
      body: [
        {
          type: "ExpressionStatement",
          expression: { type: "Literal", value: Number(raw), raw },
        },
      ],
      sourceType: "module",
    },
  },
});

function markPlugin(
  source: string,
  // Read when the plugin runs: the projection's slots come from the same compile.
  readSlots: () => ComponentSlot[],
  authoring: boolean,
) {
  return () => (tree: unknown) => {
    const slots = readSlots();
    const unsupportedRanges = slots
      .filter((slot) => !slot.supported && !slot.editableChildren)
      .map((slot) => ({ from: slot.from, to: slot.to }));
    // Only authoring markers use the blocks, so only they walk the tree for them.
    const map = authoring ? collectBlocks(tree, source) : undefined;
    const blocks = map?.blocks ?? [];
    const blockNode = (block: (typeof blocks)[number]) => ({
      type: "mdxJsxTextElement",
      name: "SourceBlock",
      attributes: [
        { type: "mdxJsxAttribute", name: "blockId", value: block.id },
        { type: "mdxJsxAttribute", name: "value", value: block.value },
        {
          type: "mdxJsxAttribute",
          name: "from",
          value: expressionLiteral(String(block.contentFrom)),
        },
      ],
      children: [],
    });
    visit(tree as never, (node: unknown) => {
      const typed = node as {
        type: string;
        position?: { start: { offset?: number } };
        children?: unknown[];
      };
      const offset = typed.position?.start.offset;
      const block = blocks.find(
        (entry) =>
          entry.kind !== "gap" &&
          (entry.from === offset || entry.contentFrom === offset),
      );
      if (!block) return;
      if (typed.type === "paragraph" || typed.type === "heading")
        typed.children = [blockNode(block)];
      if (typed.type === "listItem" && !typed.children?.length)
        typed.children = [{ type: "paragraph", children: [blockNode(block)] }];
      if (typed.type === "blockquote" && !typed.children?.length)
        typed.children = [{ type: "paragraph", children: [blockNode(block)] }];
    });
    const root = tree as {
      children: Array<{ position?: { start: { offset?: number } } }>;
    };
    if (map)
      for (const leaf of map.richLeaves.filter(
        (entry) => entry.from === entry.to,
      )) {
        const node = root.children.find(
          (entry) => entry.position?.start.offset === leaf.blockFrom,
        ) as { children?: unknown[] } | undefined;
        node?.children?.push({
          type: "mdxJsxTextElement",
          name: "SourceText",
          attributes: [
            {
              type: "mdxJsxAttribute",
              name: "from",
              value: expressionLiteral(String(leaf.from)),
            },
            {
              type: "mdxJsxAttribute",
              name: "to",
              value: expressionLiteral(String(leaf.to)),
            },
            { type: "mdxJsxAttribute", name: "expected", value: "" },
          ],
          children: [],
        });
      }
    for (const block of blocks.filter((entry) => entry.kind === "gap")) {
      const index = root.children.findIndex(
        (node) => (node.position?.start.offset ?? Infinity) > block.from,
      );
      root.children.splice(index < 0 ? root.children.length : index, 0, {
        type: "paragraph",
        children: [blockNode(block)],
      } as never);
    }
    let slotCursor = 0;
    const slotByRange = new Map<string, number>();
    for (const slot of slots)
      slotByRange.set(`${slot.from}:${slot.to}`, slot.index);
    const insideUnsupported = (from: number, to: number): boolean =>
      unsupportedRanges.some((range) => from >= range.from && to <= range.to);
    // Markdown table rows stay one line even in a multiline component.
    let table: SourceRange | null = null;
    const isLiteral = (from: number, to: number): boolean =>
      !(table && from >= table.from && to <= table.to) &&
      slots.some((slot) => slot.editableChildren && from >= slot.from && to <= slot.to);
    // Ranges already wrapped: `visit` descends into the replacement children,
    // so without this the new child text node would wrap itself forever.
    const wrapped = new Set<string>();
    visit(tree as never, (node: unknown, _index: unknown, parent: unknown) => {
      const typed = node as Record<string, unknown>;
      if (typed.type === 'code') {
        const range = offsets(typed as Positioned);
        if (!range || insideUnsupported(range.from, range.to)) return;
        const code = codeRegion(source, range.from, range.to, String(typed.value ?? ''), String(typed.lang ?? ''));
        if (!code) return;
        typed.type = 'mdxJsxFlowElement';
        typed.name = 'SourceCode';
        typed.attributes = [
          { type: 'mdxJsxAttribute', name: 'from', value: expressionLiteral(String(range.from)) },
          { type: 'mdxJsxAttribute', name: 'to', value: expressionLiteral(String(range.to)) },
          { type: 'mdxJsxAttribute', name: 'expected', value: source.slice(range.from, range.to) },
          { type: 'mdxJsxAttribute', name: 'value', value: code.value },
          { type: 'mdxJsxAttribute', name: 'language', value: code.language },
        ];
        typed.children = [];
        return;
      }
      if (typed.type === 'table') {
        table = offsets(typed as Positioned);
        for (const { cell, at } of openCells(source, typed)) {
          if (insideUnsupported(at, at)) continue;
          cell.children = [...cell.children, { type: 'mdxJsxTextElement', name: 'SourceText', attributes: [
            { type: 'mdxJsxAttribute', name: 'from', value: expressionLiteral(String(at)) },
            { type: 'mdxJsxAttribute', name: 'to', value: expressionLiteral(String(at)) },
            { type: 'mdxJsxAttribute', name: 'expected', value: '' },
          ], children: [] }];
        }
      }
      if (typed["type"] === "text") {
        const value = typed["value"];
        if (typeof value !== "string" || value.trim() === "") return;
        const position = typed["position"] as
          { start: { offset?: number }; end: { offset?: number } } | undefined;
        const from = position?.start.offset;
        const to = position?.end.offset;
        if (
          typeof from !== "number" ||
          typeof to !== "number" ||
          wrapped.has(`${from}:${to}`) ||
          insideUnsupported(from, to)
        ) {
          return;
        }
        wrapped.add(`${from}:${to}`);
        const spaces = isLiteral(from, to) ? spacesAfter(source, node, parent, to) : "";
        // Wrap the leaf so the child can report source-range patches
        // without ever seeing the source. `expected` carries the exact
        // source slice (entities/escapes intact); the child element holds
        // the decoded text. The parent matches `expected` against its own
        // instrumentation before applying any patch.
        typed["type"] = "mdxJsxTextElement";
        typed["name"] = "SourceText";
        typed["attributes"] = [
          {
            type: "mdxJsxAttribute",
            name: "from",
            value: expressionLiteral(String(from)),
          },
          {
            type: "mdxJsxAttribute",
            name: "to",
            value: expressionLiteral(String(to + spaces.length)),
          },
          {
            type: "mdxJsxAttribute",
            name: "expected",
            value: source.slice(from, to + spaces.length),
          },
        ];
        if (isLiteral(from, to)) {
          (typed.attributes as unknown[]).push({ type: 'mdxJsxAttribute', name: 'literal', value: null });
        }
        typed["children"] = [
          { type: "text", value: value + spaces, position: typed["position"] },
        ];
        return;
      }
      if (
        (typed["type"] === "mdxJsxFlowElement" ||
          typed["type"] === "mdxJsxTextElement") &&
        typed["name"] !== "SourceText" &&
        typed["name"] !== "SourceCode" &&
        typed["name"] !== "SourceBlock"
      ) {
        const position = typed["position"] as
          { start: { offset?: number }; end: { offset?: number } } | undefined;
        const from = position?.start.offset;
        const to = position?.end.offset;
        const index =
          typeof from === "number" && typeof to === "number"
            ? (slotByRange.get(`${from}:${to}`) ?? slotCursor)
            : slotCursor;
        const slot = slots.find(entry => entry.index === index);
        const empty = slot?.editableChildren && !insideUnsupported(slot.from, slot.to) ? emptyContent(source, slot) : undefined;
        if (empty) {
          typed.children = [{ type: 'mdxJsxTextElement', name: 'SourceText', attributes: [
            { type: 'mdxJsxAttribute', name: 'from', value: expressionLiteral(String(empty.from)) },
            { type: 'mdxJsxAttribute', name: 'to', value: expressionLiteral(String(empty.to)) },
            { type: 'mdxJsxAttribute', name: 'expected', value: empty.expected },
            { type: 'mdxJsxAttribute', name: 'literal', value: null },
          ], children: [] }];
        }
        slotCursor += 1;
        const attributes = typed["attributes"] as
          Array<Record<string, unknown>> | undefined;
        attributes?.push({
          type: "mdxJsxAttribute",
          name: "__slot",
          value: {
            type: "mdxJsxExpressionAttribute",
            value: String(index),
            data: {
              estree: {
                type: "Program",
                body: [
                  {
                    type: "ExpressionStatement",
                    expression: {
                      type: "Literal",
                      value: index,
                      raw: String(index),
                    },
                  },
                ],
                sourceType: "module",
              },
            },
          },
        });
      }
    });
    return undefined;
  };
}

type Transform = (tree: unknown) => void;

/**
 * The preview compile's options. `capture` reads the parsed note where the
 * instrumentation compiles read theirs: after the shared plugins (and, for
 * `.md`, figure normalization), before a transform this file adds changes
 * it. `own` wraps each of those transforms, so their errors can be told from
 * the compiler's.
 */
function previewOptions(
  source: string,
  readSlots: () => ComponentSlot[],
  format: DocumentFormat,
  authoring: boolean,
  projectAst: { before: Transform; after: Transform } | undefined,
  catalog: readonly ComponentDefinition[],
  capture?: Transform,
  own: (transform: Transform) => Transform = (transform) => transform,
): CompileOptions {
  // The transforms this file adds, after the parser's own plugins.
  const added: Array<() => Transform> = [
    ...format === 'md' ? [(() => (tree: unknown) => {
      const convert = (node: Record<string,unknown>, parent?: Record<string,unknown>) => {
        if (node.type === 'html' && typeof node.value === 'string') {
          const image = literalHtmlImage(node.value);
          if (image) {
            node.type = parent?.type === 'paragraph' ? 'mdxJsxTextElement' : 'mdxJsxFlowElement';
            node.name = 'ProjectImage';
            node.attributes = [
              {type:'mdxJsxAttribute',name:'src',value:image.src},
              {type:'mdxJsxAttribute',name:'alt',value:image.alt},
            ];
            node.children = [];
            delete node.value;
          }
        }
        for (const child of (node.children as Record<string,unknown>[] | undefined) ?? []) convert(child,node);
      };
      convert(tree as Record<string,unknown>);
    })] : [],
    (() => (tree: unknown) => {
      visit(tree as never,(value:unknown) => {
        const figure = value as Record<string,unknown>;
        if (figure.name !== 'figure') return;
        const children = figure.children as Record<string,unknown>[] | undefined;
        const caption = children?.find(child => child.name === 'figcaption');
        const content = caption?.children as Array<{position?:{start:{offset?:number};end:{offset?:number}}}> | undefined;
        const from = content?.[0]?.position?.start.offset,to = content?.at(-1)?.position?.end.offset;
        if (from === undefined || to === undefined) return;
        const text = source.slice(from,to);
        visit(figure as never,(value:unknown) => {
          const image = value as Record<string,unknown>;
          if (image.type === 'image' || image.type === 'imageReference') {
            const data = (image.data ??= {}) as Record<string,unknown>;
            data.hProperties = {...data.hProperties as object,'data-image-caption':text};
          }
          if (image.name === 'img' || image.name === 'ProjectImage')
            (image.attributes as unknown[]).push({type:'mdxJsxAttribute',name:'__imageCaption',value:text});
        });
      });
      visit(tree as never,(value: unknown) => {
        const node = value as Record<string,unknown>;
        const position = node.position as {start:{offset?:number}} | undefined;
        const from = position?.start.offset;
        if (from === undefined) return;
        if ((node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') && node.name === 'Document') {
          node.attributes = (node.attributes as Array<{name?:string}>).filter(attribute => attribute.name !== '__documentFrom');
          (node.attributes as unknown[]).push({type:'mdxJsxAttribute',name:'__documentFrom',value:expressionLiteral(String(from))});
        }
        if (node.type === 'image' || node.type === 'imageReference') {
          const data = (node.data ??= {}) as Record<string,unknown>;
          data.hProperties = {...data.hProperties as object,'data-image-from':from};
        }
        if ((node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') && ['img','ProjectImage'].includes(String(node.name))) {
          (node.attributes as unknown[]).push({type:'mdxJsxAttribute',name:'__imageFrom',value:expressionLiteral(String(from))});
        }
      });
    }),
    ...(projectAst ? [() => projectAst.before] : []),
    markPlugin(source, readSlots, authoring),
    (() => (tree: unknown) => {
      const custom = new Set(catalog.filter(c => c.editableProps && !COMPONENT_CATALOG.some(b => b.name === c.name)).map(c => c.name));
      const wrapped = new WeakSet<object>();
      visit(tree as never, (value: unknown) => {
        const n = value as Record<string, unknown>;
        if (wrapped.has(n) || !custom.has(String(n.name))) return;
        const child = {...n};
        wrapped.add(child);
        const attributes = n.attributes as Array<{name?: string}>;
        n.name = 'CustomControls';
        n.attributes = attributes.filter(a => a.name === '__slot');
        if (n.type === 'mdxJsxTextElement') (n.attributes as unknown[]).push({type:'mdxJsxAttribute',name:'inline',value:null});
        n.children = [child];
      });
    }),
    ...(projectAst ? [() => projectAst.after] : []),
    workspaceImportPlugin,
  ];
  return {
    outputFormat: "function-body",
    format,
    recmaPlugins: [() => own(projectImagesPlugin())],
    remarkPlugins: [
      ...SHARED_REMARK_PLUGINS,
      ...format === 'md' ? [(() => normalizeImageFigures)] : [],
      ...capture ? [() => capture] : [],
      ...added.map((attach) => () => own(attach())),
    ],
  };
}

/**
 * Compile a document for the sandboxed preview. Parser and compiler run in
 * the parent; the emitted code is only ever evaluated inside the opaque-origin
 * child frame. Editable text leaves are wrapped in `<SourceText>` markers
 * (with exact-slice `expected` props) and supported components get a stable
 * `__slot` index so the child can report source-range patches without seeing
 * the source. `format` selects the MDX or plain-Markdown pipeline; remark-gfm
 * and frontmatter apply to both.
 */
export async function compileForPreview(
  source: string,
  slots: ComponentSlot[],
  format: DocumentFormat = "mdx",
  authoring = false,
  projectAst?: {
    before: (tree: unknown) => void;
    after: (tree: unknown) => void;
  },
  catalog: readonly ComponentDefinition[] = COMPONENT_CATALOG,
): Promise<string> {
  const file = await compile(
    source,
    previewOptions(source, () => slots, format, authoring, projectAst, catalog),
  );
  return String(file.value);
}

/**
 * The rendered editor's one compile of a note: its instrumentation and its
 * preview code from a single parse. The instrumentation is read where
 * instrumentMdxSource and instrumentMarkdownSource read theirs, so it is the
 * same, and `hooks.before` gets it with the tree; the slots come from it.
 * No authoring markers. The compiler's errors read as those functions' do
 * ("Invalid MDX: ... (line:column)"), so Source can underline them, while an
 * error from a transform this file adds (a projection that cannot map the
 * note) keeps its own message, as compileForPreview's always have. When the
 * compiler would refuse that note too, its error is the one given, as before.
 */
export async function compileProjection(
  source: string,
  format: DocumentFormat,
  hooks: {
    before: (tree: unknown, instrumentation: Instrumentation) => void;
    after: (tree: unknown) => void;
  },
  catalog: readonly ComponentDefinition[] = COMPONENT_CATALOG,
): Promise<{ code: string; instrumentation: Instrumentation }> {
  const invalid = format === "md" ? "Invalid Markdown" : "Invalid MDX";
  let instrumentation: Instrumentation | undefined;
  let ownError = false;
  const own = (transform: Transform): Transform => (tree) => {
    try {
      transform(tree);
    } catch (error) {
      ownError = true;
      throw error;
    }
  };
  const captured = (): Instrumentation => {
    if (!instrumentation)
      throw new Error(`${invalid}: the parser produced no document.`);
    return instrumentation;
  };
  // Plain Markdown has no components: its leaves read the built-in catalog,
  // as instrumentMarkdownSource's do.
  const capture = own((tree) => {
    instrumentation = collectMdx(tree, source, format === "md" ? COMPONENT_CATALOG : catalog);
  });
  let file: Awaited<ReturnType<typeof compile>>;
  try {
    file = await compile(
      source,
      previewOptions(
        source,
        () => captured().components,
        format,
        false,
        { before: (tree) => hooks.before(tree, captured()), after: hooks.after },
        catalog,
        capture,
        own,
      ),
    );
  } catch (error) {
    if (!ownError) throw new Error(`${invalid}: ${placedMessage(error)}`);
    // Before, the instrumentation had a compile of its own, which ran first,
    // so the compiler's error came first even from a later stage: look for one.
    await (format === "md" ? instrumentMarkdownSource(source) : instrumentMdxSource(source, catalog));
    throw error;
  }
  return { code: String(file.value), instrumentation: captured() };
}
