import { Fragment, Slice, type Mark, type Node as PMNode, type ResolvedPos } from "prosemirror-model";
import { Selection } from "prosemirror-state";
import { ReplaceStep, Transform, type Step } from "prosemirror-transform";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { applySourcePatches, encodeProseText, type DocumentFormat, type DocumentSnapshot, type SourcePatch } from "../document";
import type { ComponentEnvironment } from "../document/componentModules";
import { detached, islandSources, plainStart, prepareFluidTransaction, projectFluidSource, structuralPatch, withLineEnds, type FluidProjection, type Writing } from "./fluidProjection";
import { fluidSchema } from "./fluidSchema";
import { changeTo, sameMarkdownForm } from "./nearestForm";

type Ast = {
  type: string;
  name?: string | null;
  value?: string;
  url?: string;
  identifier?: string;
  attributes?: Array<{ type: string; value?: unknown }>;
  data?: { estree?: unknown };
  children?: Ast[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
type Catalog = ComponentEnvironment["catalog"];
const { paragraph, object, inline_object, hard_break, list_item, bullet_list, ordered_list } = fluidSchema.nodes;
const { code, link } = fluidSchema.marks;
const isList = (node: PMNode) => node.type === bullet_list || node.type === ordered_list;

/** What was read last in each format. A paste looks at the same text a few times, and a long one takes a while to read. */
const lastRead = new Map<DocumentFormat, { source: string; tree: Ast }>();
const parse = (source: string, format: DocumentFormat): Ast => {
  const last = lastRead.get(format);
  if (last?.source === source) return last.tree;
  const parser = unified().use(remarkParse).use(remarkGfm);
  const tree = (format === "mdx" ? parser.use(remarkMdx) : parser).parse(source) as Ast;
  lastRead.set(format, { source, tree });
  return tree;
};
/** Visits `node` and what it holds, but not what is in a node for which `visit` gives false. */
const walk = (node: Ast, visit: (node: Ast, parent?: Ast) => boolean | void, parent?: Ast) => {
  if (visit(node, parent) !== false) node.children?.forEach((child) => walk(child, visit, node));
};
type Change = { from: number; to: number; insert: string };
const changed = (source: string, changes: Change[]) =>
  changes.sort((a, b) => b.from - a.from).reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), source);

/** `text` with `\n` line breaks, without the blank lines around it and the indentation all its lines share. */
function tidy(text: string): string {
  const lines = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+|\s+$/g, "").split("\n");
  const shared = Math.min(...lines.filter((line) => line.trim()).map((line) => /^ */.exec(line)![0].length));
  return lines.map((line) => line.slice(Math.min(shared, /^ */.exec(line)![0].length))).join("\n");
}

/** `text` as a code block. */
export function fenced(text: string, language = ""): string {
  const fence = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length + 1)));
  return `${fence}${language}\n${text}\n${fence}`;
}

/**
 * The text of a file as it stands inside a note: only the top of one can have
 * properties (`---`), so here they are code. Lines between two dividers that
 * are none stay as they are.
 */
function withoutProperties(source: string): string {
  const [all, properties = ""] = /^---[ \t]*\n(?:([^]*?)\n)?---[ \t]*(?=\n|$)/.exec(source) ?? [];
  if (all === undefined) return source;
  const rest = source.slice(all.length).trimStart();
  if (!properties.trim()) return rest;
  if (!properties.split("\n").every((line) => /^(?:\s|#|- |["']?[\w$][^:]*:(?:\s|$))|^$/.test(line))) return `***${source.slice(3)}`;
  return `${fenced(properties, "yaml")}\n\n${rest}`;
}

/** Names as code has them, which Markdown reads as bold: `__init__`. */
const isName = (strong: string) => /^__[a-z][a-z\d_]*__$/.test(strong);
/**
 * Whether text of unknown kind has more of Markdown in it than code and what a
 * terminal shows have too: names with underscores around them, stars in two
 * lines, tags no page has. Where a line is set in under the one before it,
 * which a paragraph of Markdown has no use for, dashes and spaces are none of it either.
 */
function isMarkdown(source: string, catalog: Catalog): boolean {
  const tree = parse(source, "md"), own = ({ position }: Ast) => source.slice(position!.start.offset, position!.end.offset);
  const laidOut = tree.children!.some((node) => node.type === "paragraph" && /\n(?: {2,}|\t)\S/.test(own(node)));
  let sure = false;
  walk(tree, (node) => {
    const text = own(node);
    if (/^(?:root|paragraph|text|break)$/.test(node.type)) return;
    if (node.type === "html") sure ||= text.includes("\n") || Array.from(text.matchAll(/<\/?([\w-]+)/g), ([, name]) => name).some((name) => PLAIN_TAGS.has(name) || catalog.some((component) => component.name === name));
    else if (node.type === "strong" && isName(text)) return false;
    else if (/^(?:emphasis|strong|delete)$/.test(node.type)) sure ||= !laidOut && !text.includes("\n");
    else if (/^(?:list|listItem|blockquote|thematicBreak)$/.test(node.type) || (node.type === "code" && !/^(?:`{3}|~{3})/.test(text))) sure ||= !laidOut;
    else sure = true;
  });
  return sure;
}
/** `source` with two dashes under a line, as over the name at the end of a mail, still two dashes, and not a heading's. */
function withDashes(source: string): string {
  const changes: Change[] = [];
  walk(parse(source, "md"), ({ type, position }) => {
    const from = position!.start.offset!, [, before] = /^([^#][^]*\n[ \t>]*)(?:--?|==?)[ \t]*$/.exec(source.slice(from, position!.end.offset)) ?? [];
    if (type === "heading" && before) changes.push({ from: from + before.length, to: from + before.length, insert: "\\" });
  });
  return changed(source, changes);
}

/** One line of text as a paragraph's source, with a backslash only where Markdown would read something else. */
function lineSource(line: string, format: DocumentFormat): string {
  const plain = plainStart(encodeProseText(line, format, undefined, true), format);
  try {
    const { children = [] } = parse(plain, format);
    let text = "", other = children.length !== 1;
    walk(children[0], ({ type, value, position }) => {
      if (type === "text") text += value;
      else if (type !== "paragraph" && (type !== "link" || /^[[<]/.test(plain.slice(position?.start.offset)))) other = true;
    });
    if (!other && text === line) return plain;
  } catch {
    // Not MDX without its escapes.
  }
  return plainStart(encodeProseText(line, format), format);
}

/** `source` with the address of each reference (`[docs][1]`) where it is used, and no definitions of them. */
function withoutReferences(source: string): string {
  const definitions = new Map<string, string>(), changes: Change[] = [];
  const tree = parse(source, "md");
  const place = (node: Ast) => ({ from: node.position!.start.offset!, to: node.position!.end.offset! });
  walk(tree, (node) => {
    if (node.type !== "definition") return;
    const { from, to } = place(node);
    const target = source.slice(from, to).replace(/^\[(?:\\[^]|[^\]\\])*\]:\s*/, "").replace(/\s*\n\s*/g, " ");
    if (!definitions.has(node.identifier!)) definitions.set(node.identifier!, target);
    changes.push({ from, to: to + /^[ \t]*(?:\n[ \t]*)*/.exec(source.slice(to))![0].length, insert: "" });
  });
  if (!changes.length) return source;
  walk(tree, (node) => {
    if (node.type !== "linkReference" && node.type !== "imageReference") return;
    const { from, to } = place(node);
    const label = node.children?.length
      ? source.slice(from, place(node.children.at(-1)!).to + 1)
      : /^!?\[(?:\\[^]|[^\]\\])*\]/.exec(source.slice(from, to))![0];
    changes.push({ from: from + label.length, to, insert: `(${definitions.get(node.identifier!)})` });
  });
  return changed(source, changes);
}

/**
 * `source` as it stands between other text: with no blank lines around it, one
 * where it has more between two blocks, which a note shows as an empty line,
 * and an end to a code block copied without its own.
 */
function onItsOwn(source: string, format: DocumentFormat): string {
  const tree = parse(source, format), { children = [] } = tree;
  const changes = children.slice(1).flatMap((next, i) => {
    const from = children[i].position!.end.offset!, to = source.lastIndexOf("\n", next.position!.start.offset! - 1) + 1;
    return /^\s*\n\s*\n\s*\n$/.test(source.slice(from, to)) ? [{ from, to, insert: "\n\n" }] : [];
  });
  walk(tree, ({ type, position }) => {
    if (type !== "code") return;
    const from = position!.start.offset!, to = position!.end.offset!;
    const [fence] = /^(?:`{3,}|~{3,})/.exec(source.slice(from, to)) ?? [];
    if (!fence || new RegExp(`\\n[ \\t>]*${fence}${fence[0]}*[ \\t]*$`).test(source.slice(from, to))) return;
    changes.push({ from: to, to, insert: `\n${source.slice(source.lastIndexOf("\n", from - 1) + 1, from).replace(/[^>\s]/g, " ")}${fence}` });
  });
  return changed(source, changes).replace(/^(?:[ \t]*\n)+|\s+$/g, "");
}

/** HTML that means the same in Markdown and in MDX. */
const PLAIN_TAGS = new Set(["br", "details", "summary", "kbd", "sub", "sup", "u", "mark", "small"]);
/** Whether an expression only says a value: nothing in it runs. */
function isValue(node: unknown): boolean {
  const { type, body, expression, elements, properties, value, argument, expressions, quasis } = (node ?? {}) as Record<string, never>;
  if (type === "Program") return (body as unknown[]).every(isValue);
  if (type === "ExpressionStatement") return isValue(expression);
  if (type === "ArrayExpression") return (elements as unknown[]).every((entry) => entry === null || isValue(entry));
  if (type === "ObjectExpression") return (properties as Array<Record<string, unknown>>).every((entry) => entry.type === "Property" && !entry.computed && isValue(entry.value));
  if (type === "UnaryExpression") return isValue(argument);
  if (type === "TemplateLiteral") return !(expressions as unknown[]).length && !!quasis;
  return type === "Literal" && !(value as unknown instanceof RegExp);
}
/** Whether MDX `source` holds only text, Markdown, HTML that is only formatting, and components the note knows, with values: nothing that runs. */
function isInert(source: string, catalog: Catalog): boolean {
  let inert = true;
  walk(parse(source, "mdx"), ({ type, name, attributes, data }) => {
    if (type === "mdxjsEsm") inert = false;
    if ((type === "mdxFlowExpression" || type === "mdxTextExpression") && !isValue(data?.estree)) inert = false;
    if (!type.startsWith("mdxJsx")) return;
    if (!PLAIN_TAGS.has(name ?? "") && !catalog.some((component) => component.name === name)) inert = false;
    for (const { type, value } of attributes ?? []) {
      const estree = (value as { data?: { estree?: unknown } } | null)?.data?.estree;
      if (type !== "mdxJsxAttribute" || (value !== null && typeof value !== "string" && !isValue(estree))) inert = false;
    }
  });
  return inert;
}

/**
 * Markdown `source` as MDX that reads the same: every brace is text, and so is
 * HTML, since a tag would be a component there (`tags`: but for `PLAIN_TAGS`).
 * What Markdown writes in a way MDX has not, an address in `<>` and code by
 * its indentation alone, is written in the way both have. A comment, which
 * nobody sees, goes.
 */
function markdownAsMdx(source: string, tags: boolean): string {
  const changes: Change[] = [];
  const escaped = (text: string) => text.replace(/\\[^]|[<{}]/g, (found) => (found.length > 1 ? found : `\\${found}`));
  walk(parse(source, "md"), (node, parent) => {
    const from = node.position?.start.offset, to = node.position?.end.offset;
    if (from === undefined || to === undefined) return;
    const own = source.slice(from, to);
    const write = (insert: string) => {
      if (insert !== own) changes.push({ from, to, insert });
      return false;
    };
    switch (node.type) {
      case "html": {
        const html = own.replace(/<!--[^]*?-->/g, "");
        const names = Array.from(html.matchAll(/<\/?([a-z][\w-]*)/gi), ([, name]) => name.toLowerCase());
        if (tags && names.length && names.every((name) => PLAIN_TAGS.has(name))) return write(html.replace(/<br\s*\/?>/gi, "<br />"));
        const lines = node.value!.replace(/<!--[^]*?-->/g, "").trim();
        return write(lines.includes("\n") && /^(?:root|blockquote|listItem)$/.test(parent!.type) ? htmlCode(lines, indentAt(source, from)) : escaped(html));
      }
      case "text":
        return write(escaped(own));
      case "image":
        return write(own.replace(/^!\[(?:\\[^]|[^\]\\])*\]/, escaped));
      case "link":
        return own.startsWith("<") ? write(`[${escaped(own.slice(1, -1))}](${node.url})`) : undefined;
      case "code": {
        if (/^(?:`{3}|~{3})/.test(own)) return;
        return write(fenced(node.value!).replaceAll("\n", `\n${indentAt(source, from).replace(/ {4}$/, "")}`));
      }
      case "paragraph":
        if (parent?.type === "root" && source[from - 1] !== " " && plainStart(own, "mdx") !== own) changes.push({ from, to: from, insert: " " });
    }
  });
  return changed(source, changes);
}

/** HTML with a line for each of its parts, which is somebody's code: as a code block. `indent` goes before its other lines. */
const htmlCode = (html: string, indent: string) => fenced(html, "html").replaceAll("\n", `\n${indent}`);
/** What stands before a block on its first line, as what stands before its other lines. */
const indentAt = (source: string, at: number) => source.slice(source.lastIndexOf("\n", at - 1) + 1, at).replace(/[^>]/g, " ");

/**
 * Markdown `source` with its HTML as a plain Markdown note can show it, which
 * shows none: a pair of tags around words stays, as they still show, and so
 * does a comment. Any other tag is text (`git clone <repo>`), and more than a
 * line of it code.
 */
function withHtmlShown(source: string): string {
  const changes: Change[] = [];
  walk(parse(source, "md"), (node, parent) => {
    if (node.type !== "html") return;
    const from = node.position!.start.offset!, to = node.position!.end.offset!, own = source.slice(from, to);
    const html = node.value!.replace(/<!--[^]*?-->/g, "").trim();
    if (!html || /^(?:<(?:br|hr|img|wbr)\b[^>]*>\s*)+$/.test(html)) return;
    const [, close, name] = /^<(\/?)([a-z][a-z\d]*)\b[^>]*>$/.exec(html) ?? [];
    const block = /^(?:root|blockquote|listItem)$/.test(parent!.type);
    if (!block && name && parent!.children!.some(({ type, value }) => type === "html" && new RegExp(`^<${close ? "" : "/"}${name}\\b`).test(value!))) return;
    changes.push({ from, to, insert: block && html.includes("\n") ? htmlCode(html, indentAt(source, from)) : own.replaceAll("<", "\\<") });
  });
  return changed(source, changes);
}

/** Pasted Markdown as a note of this format holds it, or null when it cannot be read there. */
function noteSource(source: string, format: DocumentFormat, catalog: Catalog): string | null {
  if (format === "md") return onItsOwn(withHtmlShown(withoutReferences(source)), format);
  // With a component in it, it is MDX already.
  const isMdx = catalog.some(({ name }) => source.includes(`<${name}`));
  for (const write of [...(isMdx ? [(text: string) => text] : []), (text: string) => markdownAsMdx(text, true), (text: string) => markdownAsMdx(text, false)])
    try {
      const mdx = write(withoutReferences(source));
      if (isInert(mdx, catalog)) return onItsOwn(mdx, format);
    } catch {
      // Not MDX as it is.
    }
  return null;
}
/**
 * The `source` of a drawing, table, component or code block copied from a note
 * as this note can have it, or null when it cannot. What may run comes back
 * only when it is in `code`, and a reference (`[docs][1]`, with the address
 * `href`) only to what this note has.
 */
export function objectSource(source: string, { text, format, components: { catalog } }: FluidProjection, code: ReadonlySet<string>, href?: string | null): string | null {
  const own = source.trim();
  try {
    if (format === "mdx" && /^[<{]/.test(own)) return code.has(own) || isInert(own, catalog) ? source : null;
    if (/^<[A-Z]/.test(own)) return null;
    if (!/^!?\[[^]*\]$/.test(own)) return noteSource(source, format, catalog);
    const tree = parse(`${own}\n\n${text}`, "md"), [reference] = tree.children![0].children ?? [];
    let to: string | undefined;
    walk(tree, ({ type, identifier, url }) => {
      if (/^(?:definition|footnoteDefinition)$/.test(type) && identifier === reference.identifier) to ??= url ?? "";
    });
    return /Reference$/.test(reference.type) && to !== undefined && (!href || to === href) ? source : null;
  } catch {
    return null;
  }
}

/** A link's text is its address: Markdown makes the link by itself. */
const isAddress = (text: string, { href }: Mark["attrs"]) => [text, `http://${text}`, `mailto:${text}`].includes(href);
/** `node` without the links Markdown makes of addresses, which are only for as long as nothing is written against them. */
function withoutAddresses(node: PMNode): PMNode {
  if (!node.isTextblock) return node.isLeaf ? node : node.copy(Fragment.from(node.children.map(withoutAddresses)));
  const texts = new Map<Mark, string>();
  let last: Mark | undefined;
  const marks = node.children.map((child) => {
    const mark = link.isInSet(child.marks);
    last = mark && last?.eq(mark) ? last : mark;
    if (last) texts.set(last, (texts.get(last) ?? "") + child.textContent);
    return last;
  });
  return node.copy(Fragment.from(node.children.map((child, i) => (marks[i] && isAddress(texts.get(marks[i])!, marks[i].attrs) ? child.mark(link.removeFromSet(child.marks)) : child))));
}

/** Whether `doc` is only lines of text, with nothing of Markdown's. */
function isPlain(doc: PMNode): boolean {
  let plain = true;
  withoutAddresses(doc).descendants((node) => {
    if ((node.type !== paragraph && !node.isText) || node.marks.length) plain = false;
  });
  return plain;
}

/** `doc` to compare: without the links of addresses, and with the source of its islands, by name in `holds`, in place of their names. */
function comparable(doc: PMNode, ...holds: Array<ReadonlyMap<string, string>>): PMNode {
  const sourceOf = (id: string) => holds.find((sources) => sources.has(id))?.get(id)?.replace(/\r\n?/g, "\n");
  const visit = (node: PMNode): PMNode =>
    node.attrs.id ? node.type.create({ id: sourceOf(node.attrs.id) }, null, node.marks) : node.isLeaf ? node : node.copy(Fragment.from(node.children.map(visit)));
  return visit(withoutAddresses(doc));
}
/** The blocks of text and the leaves of `doc`, in order, each with where it starts and what it is in. */
function blocksIn(doc: PMNode) {
  const blocks: Array<{ node: PMNode; pos: number; within: string }> = [];
  const visit = (node: PMNode, start: number, within: string) =>
    node.forEach((child, offset) => {
      const pos = start + offset;
      if (child.isTextblock || child.isLeaf) blocks.push({ node: child, pos, within });
      else visit(child, pos + 1, `${within}/${child.type.name}${child.attrs.checked ?? ""}`);
    });
  visit(doc, 0, "");
  return blocks;
}
/** The same blocks in the same places, but for spaces Markdown cannot hold and two lists side by side that it reads as one. */
function sameBlocks(a: PMNode, b: PMNode): boolean {
  const one = blocksIn(a), two = blocksIn(b);
  const alone = (node: PMNode) => fluidSchema.node("doc", null, [node]);
  return one.length === two.length && one.every(({ node, within }, i) => within === two[i].within && node.sameMarkup(two[i].node) && (node.isLeaf || sameMarkdownForm(alone(node), alone(two[i].node))));
}

/** Blocks as the note must read, and as they are written: what was copied as its own source (`object`s of `Paste.sources`). */
type Blocks = { read: PMNode[]; written: PMNode[] };
const same = (...nodes: PMNode[]): Blocks => ({ read: nodes, written: nodes });
const joined = (...parts: Blocks[]): Blocks => ({ read: parts.flatMap(({ read }) => read), written: parts.flatMap(({ written }) => written) });
const inside = (node: PMNode, { read, written }: Blocks): Blocks => ({ read: [node.copy(Fragment.from(read))], written: [node.copy(Fragment.from(written))] });

/** What was copied from a note: its blocks, the source of each of its objects by their names, and how it was there (`slice`), or only some `words` of a line. */
export type Copied = { doc: PMNode; sources: ReadonlyMap<string, string>; slice?: Slice; words?: boolean };

/** What was copied, read as a note's own, and which of it is written with its own source: the rest is as an edit in the note is. */
class Paste {
  readonly sources: Map<string, string>;
  readonly blocks: readonly PMNode[];
  /** `lead`, `trail`: the space between what was copied and the text it goes on in or before. With `spaced`, writing goes on before the last. */
  constructor({ doc, sources }: Copied, private readonly projection: FluidProjection | null, readonly lines: boolean, readonly raw: "all" | "blocks" | "none", readonly lead: string, readonly trail: string, readonly spaced: boolean) {
    this.blocks = doc.children;
    this.sources = new Map(sources);
  }
  private source(source: string, type = object): PMNode {
    const id = `pasted:${this.sources.size}`;
    this.sources.set(id, source);
    return type.create({ id });
  }
  /** The source of a block of text. A line of plain text that goes on in another needs nothing that only the start of one does. */
  private words(block: PMNode, after: boolean): string {
    return this.lines && after ? lineSource(`x${block.textContent}`, this.projection!.format).slice(1) : this.of(block);
  }
  private of(node: PMNode): string {
    const { text, mapping } = this.projection!;
    const { from, to } = mapping.nodes.find((entry) => entry.node === node)!;
    return detached(text, from, to);
  }
  /** The blocks from `first` to `last`, with all that stands between them, or in a list item each spaced as that item's are. */
  run(first: number, last: number, item = false): Blocks {
    if (first > last) return same();
    const read = this.blocks.slice(first, last + 1);
    if (this.raw === "none") return same(...read);
    const { text, mapping } = this.projection!;
    if (item) return { read, written: read.map((node) => this.block(node)) };
    const start = text.lastIndexOf("\n", mapping.roots[first].from - 1) + 1;
    return { read, written: [this.source(text.slice(start, mapping.roots[last].to))] };
  }
  /** A block of text `into` with the text of the pasted `block` between `before` and `after`. */
  text(into: PMNode, before: Fragment, block: PMNode, after: Fragment): Blocks {
    const put = (content: Fragment) => into.copy(before.append(content).append(after));
    return { read: [put(block.content)], written: [this.raw === "all" && block.content.size ? put(Fragment.from(this.source(this.words(block, before.size > 0), inline_object))) : put(block.content)] };
  }
  /** The items of the pasted lists, which go into a list as they are. */
  items(): Blocks {
    const read = this.blocks.flatMap((list) => list.children);
    return { read, written: this.raw === "none" ? read : read.map((item) => this.item(item)) };
  }
  private item = (item: PMNode): PMNode =>
    item.copy(Fragment.from(item.children.map((child, i) => (!i && child.type === paragraph ? this.text(child, Fragment.empty, child, Fragment.empty).written[0] : this.block(child)))));
  private block = (node: PMNode): PMNode => (isList(node) ? node.copy(Fragment.from(node.children.map(this.item))) : this.source(this.of(node)));
}

/** A note with the paste in it, and the block where writing goes on: from `offset` in its text, or with the block itself selected. */
type Proposal = { read: PMNode; written: PMNode; end: { node: PMNode; offset: number | null } };

/** Where writing goes on after `node`: at the end of its last text, or on it when it has none. */
function endOf(node: PMNode): Proposal["end"] {
  let last = node;
  while (!last.isTextblock && !last.isLeaf) last = last.lastChild!;
  return { node: last, offset: last.isTextblock ? last.content.size : null };
}

const spaces = (text: string) => (text ? Fragment.from(fluidSchema.text(text)) : Fragment.empty);
/** The character before `at` (`side` -1) or after it, or nothing at that end of its text. */
const beside = ({ parent, parentOffset }: ResolvedPos, side: -1 | 1) =>
  parent.isTextblock
    ? parent.textBetween(Math.max(0, parentOffset + Math.min(side, 0)), Math.min(parent.content.size, parentOffset + Math.max(side, 0)), null, (leaf) => (leaf.type === hard_break ? "\n" : "\ufffc"))
    : "";

/**
 * The note with the paste at `position`, as an editor puts it there: a
 * paragraph at its start or end goes on in the text there and every other
 * block stays whole, between the text before the caret and the text after it.
 * In a list, list items become items of that list, and so does each line of
 * plain text. Other blocks go into an item with text, and in place of an
 * empty one, with the list going on after them.
 */
function placed(doc: PMNode, position: number, paste: Paste): Proposal {
  const $at = doc.resolve(position);
  const own = $at.parent.isTextblock ? withoutAddresses($at.parent) : null;
  const { blocks } = paste;
  const lead = blocks[0].type === paragraph ? paste.lead : "", trail = blocks.at(-1)!.type === paragraph ? paste.trail : "", past = paste.spaced ? 0 : trail.length;
  const before = own ? own.content.cut(0, $at.parentOffset).append(spaces(lead)) : Fragment.empty,
    after = own ? spaces(trail).append(own.content.cut($at.parentOffset)) : Fragment.empty;
  const put = (from: number, to: number, { read, written }: Blocks, end: Proposal["end"]): Proposal => {
    const into = (nodes: PMNode[]) => new Transform(doc).replaceWith(from, to, nodes).doc;
    return { read: into(read), written: into(written), end };
  };

  const depth = $at.depth - 1;
  if (own && depth > 0 && $at.node(depth).type === list_item && !$at.index(depth)) {
    const item = $at.node(depth), list = $at.node(depth - 1), index = $at.index(depth - 1);
    const above = list.children.slice(0, index), below = list.children.slice(index + 1);
    const empty = !own.content.size && item.childCount === 1;
    const whole = (items: Blocks, end: Proposal["end"]) => put($at.before(depth - 1), $at.after(depth - 1), items, end);
    const rest = item.children.slice(1);
    if (paste.lines && blocks.length > 1) {
      const last = blocks.length - 1;
      const items = blocks.map((line, i) => {
        const text = paste.text(paragraph.create(), i ? Fragment.empty : before, line, i === last ? after : Fragment.empty);
        const attrs = i ? { checked: item.attrs.checked === null ? null : false } : item.attrs;
        return inside(list_item.create(attrs), i === last ? joined(text, same(...rest)) : text);
      });
      const end = { node: items[last].read[0].firstChild!, offset: blocks[last].content.size + past };
      return whole(inside(list, joined(same(...above), ...items, same(...below))), end);
    }
    if (blocks.every(isList)) {
      const items = paste.items();
      const around = empty ? [same(), same()] : !before.size ? [same(), same(item)] : !after.size ? [same(item), same()] : [same(item.copy(Fragment.from(own.copy(before)))), same(item.copy(Fragment.from([own.copy(after), ...rest])))];
      return whole(inside(list, joined(same(...above), around[0], items, around[1], same(...below))), endOf(items.read.at(-1)!));
    }
    if (!before.size && blocks[0].type !== paragraph) {
      const first = above.length ? same(list.copy(Fragment.from(above))) : same();
      const next = empty ? below : [item, ...below];
      const attrs = list.type === ordered_list ? { order: list.attrs.order + above.length } : null;
      const last = next.length ? same(list.type.create(attrs, next)) : same();
      return whole(joined(first, paste.run(0, blocks.length - 1, depth > 1 && $at.node(depth - 2).type === list_item), last), endOf(blocks.at(-1)!));
    }
  }

  if (!own) return put(position, position, paste.run(0, blocks.length - 1), endOf(blocks.at(-1)!));
  let first = 0, last = blocks.length - 1;
  const parts: Blocks[] = [];
  let end = endOf(blocks[last]);
  const goesOn = after.size > 0 && blocks[last].type === paragraph;
  if (blocks[0].type === paragraph && (before.size > 0 || own.type !== paragraph || (goesOn && !last))) {
    parts.push(paste.text(own, before, blocks[first++], last ? Fragment.empty : after));
    if (!last) end = { node: parts[0].read[0], offset: before.size + blocks[0].content.size + past };
  } else if (before.size) parts.push(same(own.copy(before)));
  const closing = goesOn && last > 0 ? paste.text(paragraph.create(), Fragment.empty, blocks[last--], after) : after.size && (last > 0 || !goesOn) ? same(own.copy(after)) : null;
  parts.push(paste.run(first, last, $at.node(depth).type === list_item));
  if (closing) {
    parts.push(closing);
    if (goesOn) end = { node: closing.read[0], offset: blocks.at(-1)!.content.size + past };
    else if (end.offset === null) end = { node: closing.read[0], offset: 0 };
  } else if (last === 0 && first === 1 && blocks.length > 1) end = endOf(parts[0].read[0]);
  return put($at.before(), $at.after(), joined(...parts), end);
}

/** What `slice` holds, when that is only from inside one block of text. */
function lineIn({ content, openStart, openEnd }: Slice): Fragment | null {
  let inside = content, depth = 0;
  for (; inside.childCount === 1 && depth < openStart && depth < openEnd; depth++) {
    const only = inside.firstChild!;
    inside = only.content;
    if (only.isTextblock) return inside;
  }
  return null;
}
/**
 * What was cut or copied out of a note's text in place of what is between
 * `from` and `to`, as the editor itself puts it there: at either end it goes on
 * in the text there. From inside one line it is only text in another, but an
 * empty line becomes what the whole of one was: a heading, or an item. `end`
 * is where writing goes on, after it.
 */
function fitted(doc: PMNode, from: number, to: number, slice: Slice, words = false, spaced = false): { doc: PMNode; steps: readonly Step[]; end: number } | null {
  const change = new Transform(doc), $from = doc.resolve(from), $to = doc.resolve(to), line = lineIn(slice);
  const into = $from.parent.type !== paragraph || $from.parentOffset > 0 || $to.parentOffset < $to.parent.content.size;
  change.replaceRange(from, to, line && $from.parent.isTextblock && (into || words) ? new Slice(line, 0, 0) : slice);
  if (!change.steps.length) return null;
  let end = 0;
  change.mapping.maps.at(-1)!.forEach((_from, _to, _start, to) => (end ||= to));
  end = Selection.near(change.doc.resolve(end), -1).head;
  if (spaced && /\S/.test(beside(change.doc.resolve(end), 1))) change.insert(end, spaces(" "));
  const $end = change.doc.resolve(end), list = $end.depth ? $end.node(1) : null;
  // A list at the end of it goes on with the one that comes next there, as the two would be read.
  if (!line && list && isList(list) && !($to.depth && isList($to.node(1))) && $end.index(1) === list.childCount - 1 && change.doc.nodeAt($end.after(1))?.type === list.type) {
    const joined = new Transform(change.doc).join($end.after(1)).doc;
    return { doc: joined, steps: changeTo(doc, joined).steps, end };
  }
  return { doc: change.doc, steps: change.steps, end };
}

/** The paste after the note's own block that `position` is in, where any Markdown can go. */
function following(doc: PMNode, position: number, paste: Paste): Proposal {
  const at = doc.resolve(position).after(1);
  const { read, written } = paste.run(0, paste.blocks.length - 1);
  return { read: new Transform(doc).insert(at, read).doc, written: new Transform(doc).insert(at, written).doc, end: endOf(paste.blocks.at(-1)!) };
}

/** The parts of `doc` that are more than paragraphs of text: kinds of blocks, and formatting. */
export function markdownIn(doc: PMNode, sources: ReadonlyMap<string, string>): Set<string> {
  const found = new Set<string>();
  withoutAddresses(doc).descendants((node) => {
    const source = node.attrs.id === undefined ? undefined : (sources.get(node.attrs.id) ?? "");
    if (source !== undefined) found.add(/^\s*\|/.test(source) ? "table" : /^\s*(?:`{3}|~{3})/.test(source) ? "code block" : "component");
    else if (node.type === list_item && node.attrs.checked !== null) found.add("task");
    else if (!node.isText && node.type !== paragraph && node.type !== list_item) found.add(node.type.name);
    for (const mark of node.marks) found.add(mark.type.name);
  });
  return found;
}

/** What `text` holds when it is read as Markdown a note of this format can have, or null when it cannot be. */
export async function readMarkdown(text: string, { format, components }: FluidProjection, project = projectFluidSource): Promise<{ doc: PMNode; found: Set<string> } | null> {
  const source = noteSource(tidy(text), format, components.catalog);
  if (!source) return null;
  try {
    const made = await project(source, format, components);
    return { doc: made.doc, found: markdownIn(made.doc, islandSources(made)) };
  } catch {
    return null;
  }
}

/** The ways to write the changed blocks, the likeliest first: with punctuation as it is, escaped, with the text there escaped again, or set apart by a blank line. */
const HINTS: Array<[Writing, boolean]> = [[{ plain: true }, false], [{}, false], [{ afresh: true, explicitLinks: true }, false], [{}, true]];

/** What a paste made of the note, and where writing goes on in it: at the end of what came in, or with its last block selected. */
export type Pasted = { patches: SourcePatch[]; text: string; projection: FluidProjection; selection: { anchor: number; head: number } };

/**
 * Markdown pasted into the rendered note, in place of what is between `from`
 * and `to`: headings, lists, tables, code and formatting come in as what they
 * are, with their source as it was copied. Text with no Markdown in it is a
 * paragraph for each line, unless it is known to be Markdown (`as`), and so is
 * text that is to stay as it is ("text"). What would run in an MDX note is
 * text there.
 *
 * A space at either end of what was copied (`copied`) keeps the words there
 * apart, and so does one that was after it (`spaced`), which it goes before.
 * What was copied from a note comes as its blocks, and stays as it was.
 *
 * Each way to write it is read back, and the first in which the rest of the
 * note and all that was pasted read as they should is taken.
 */
export async function pasteMarkdown(
  snapshot: DocumentSnapshot,
  projection: FluidProjection,
  { from, to }: { from: number; to: number },
  text: string | Copied,
  { as = "either", project = projectFluidSource, copied = typeof text === "string" ? text : "", spaced = false }: { as?: "markdown" | "text" | "either"; project?: typeof projectFluidSource; copied?: string; spaced?: boolean } = {},
): Promise<Pasted> {
  if (snapshot.text !== projection.text || snapshot.format !== projection.format) throw new Error("Stale source projection");
  const { format, components, doc } = projection;
  const readings = new Map<string, Promise<FluidProjection>>();
  const read = (source: string) => {
    if (!readings.has(source)) readings.set(source, project(source, format, components));
    return readings.get(source)!;
  };
  const $from = doc.resolve(from);
  const around = $from.parent.isTextblock ? $from.marks() : [];
  const lead = /^[ \t\xa0]+\S/.test(copied) && /\S/.test(beside($from, -1)) ? " " : "";
  const next = beside(doc.resolve(to), 1), trail = (spaced || /\S[ \t\xa0]+$/.test(copied)) && !/\s/.test(next) ? " " : "";
  let failure: unknown = new Error("Source projection differs from proposed editor transaction");

  /** Text in a line changes only that line, as typing does. */
  const inline = async (content: Fragment): Promise<Pasted> => {
    const step = new ReplaceStep(from, to, new Slice(content, 0, 0));
    const next = await prepareFluidTransaction(snapshot, projection, [step.toJSON()], undefined, project);
    const end = from + content.size - (spaced ? trail.length : 0), at = next.nearest?.(end) ?? end;
    return { patches: next.patches, text: next.text, projection: next.projection, selection: { anchor: at, head: at } };
  };

  /** The note as `patch` makes it, when it reads as what was proposed. */
  const written = async (planned: SourcePatch, proposal: Pick<Proposal, "read" | "end">, exact: boolean, sources: Copied["sources"]): Promise<Pasted | null> => {
    const patch = { ...planned, insert: withLineEnds(planned.insert, projection.text) };
    const next = applySourcePatches(snapshot, snapshot.revision, [patch]);
    const made = await read(next.text);
    const one = comparable(made.doc, islandSources(made)), two = comparable(proposal.read, islandSources(projection), sources);
    if (exact ? !one.eq(two) : !sameBlocks(one, two)) return null;
    const { node: last, offset } = proposal.end;
    const { node, pos } = blocksIn(made.doc)[blocksIn(proposal.read).findIndex(({ node }) => node === last)];
    const at = pos + 1 + Math.min(offset ?? 0, node.content.size);
    return { patches: [patch], text: next.text, projection: made, selection: offset === null ? { anchor: pos, head: pos + node.nodeSize } : { anchor: at, head: at } };
  };

  /** `origin`: the source it was read from, as which it can be written too. */
  const put = async (pasted: Copied, lines: boolean, origin: FluidProjection | null): Promise<Pasted | null> => {
    // Into a note with nothing in it, all of it goes as it is, with what only Source shows.
    if (origin && !projection.text.replace("\ufeff", "").trim()) {
      const start = projection.text.startsWith("\ufeff") ? 1 : 0;
      const patch = { from: start, to: projection.text.length, insert: `${origin.text}\n`, expected: projection.text.slice(start) };
      const result = await written(patch, { read: pasted.doc, end: endOf(pasted.doc) }, false, pasted.sources);
      if (result) return result;
    }
    const only = pasted.doc.childCount === 1 && pasted.doc.firstChild!.type === paragraph ? withoutAddresses(pasted.doc.firstChild!) : null;
    if (only && !pasted.sources.size && $from.parent.isTextblock)
      try {
        const line = spaces(lead).append(only.content).append(spaces(trail));
        return await inline(Fragment.from(line.content.map((node) => node.mark(around.reduce((marks, mark) => mark.addToSet(marks), node.marks)))));
      } catch {
        // With its line written again, below.
      }
    const base = new Transform(doc);
    if (from < to) base.deleteRange(from, to);
    // With all of the note selected, what is left is the empty line to paste on.
    const position = from < to && base.doc.childCount === 1 && base.doc.firstChild!.type === paragraph && !base.doc.firstChild!.content.size ? 1 : base.mapping.map(from);
    const sources = origin ? (["all", "blocks", "none"] as const) : (["none"] as const);
    // Lines of text are written as typed text is, or each with only the escapes it needs.
    const ways = lines
      ? HINTS.flatMap((hint) => (["none", "all", "blocks"] as const).map((raw) => ({ raw, hint })))
      : sources.flatMap((raw) => HINTS.map((hint) => ({ raw, hint })));
    for (const place of [placed, ...(base.doc.resolve(position).depth ? [following] : [])])
      for (const exact of [true, false])
        for (const { raw, hint: [hint, separate] } of ways)
          try {
            const paste = new Paste(pasted, origin, lines, raw, lead, next && trail, spaced);
            const proposal = place(base.doc, position, paste);
            const patch = structuralPatch({ ...projection, pasted: paste.sources }, proposal.written, hint, separate);
            const result = patch && (await written(patch, proposal, exact, pasted.sources));
            if (result) return result;
          } catch (error) {
            failure = error;
          }
    return null;
  };

  /** Text cut or copied out of a note, back in one. With nothing in it but text and formatting it is written as any edit is. */
  const putBack = async ({ sources, words }: Copied, slice: Slice): Promise<Pasted | null> => {
    const fit = fitted(doc, from, to, slice, words, spaced);
    if (!fit) return null;
    const $end = fit.doc.resolve(fit.end);
    if (!sources.size) {
      const next = await prepareFluidTransaction(snapshot, projection, fit.steps.map((step) => step.toJSON()), undefined, project);
      const at = next.nearest?.(fit.end) ?? fit.end;
      return { patches: next.patches, text: next.text, projection: next.projection, selection: { anchor: at, head: at } };
    }
    for (const exact of [true, false])
      for (const [hint, separate] of HINTS)
        try {
          const patch = structuralPatch({ ...projection, pasted: sources }, fit.doc, hint, separate);
          const result = patch && (await written(patch, { read: fit.doc, end: { node: $end.parent, offset: $end.parentOffset } }, exact, sources));
          if (result) return result;
        } catch (error) {
          failure = error;
        }
    return null;
  };

  if (typeof text !== "string") {
    const { slice } = text, inText = slice && slice.openStart > 0 && slice.openEnd > 0;
    const made = (inText && (await putBack(text, slice).catch(() => null))) || (await put(text, false, null));
    if (made) return made;
    throw failure;
  }
  const tidied = tidy(text);
  if (!tidied) throw new Error("Nothing to paste");
  // In code, all of it is code.
  if (code.isInSet(around)) return inline(Fragment.from(fluidSchema.text(tidied.replace(/\s*\n\s*/g, " "), around)));
  const putSource = async (source: string, lines: boolean) => {
    const pasted = await read(source);
    return lines || as === "markdown" || !isPlain(pasted.doc) ? put({ doc: pasted.doc, sources: islandSources(pasted) }, lines, pasted) : null;
  };
  // As Markdown, or as lines of text when it has none, or no way to write it here.
  let source: string | null = null;
  if (as !== "text") {
    source = projection.text.replace("\ufeff", "").trim() ? withoutProperties(tidied) : tidied;
    if (as === "either") source = isMarkdown(source, components.catalog) ? withDashes(source) : null;
    source &&= noteSource(source, format, components.catalog);
    lastRead.clear();
  }
  const made = source === null ? null : await putSource(source, false).catch(() => null);
  const result = made ?? (await putSource(tidied.split(/\s*\n\s*/).map((line) => lineSource(line.trim(), format)).join("\n\n"), true));
  if (!result) throw failure;
  return result;
}
