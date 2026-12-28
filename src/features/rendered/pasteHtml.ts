import { DOMParser as SchemaParser, Fragment, Slice, type Node as PMNode } from "prosemirror-model";
import { structuralPatch, type FluidProjection } from "./fluidProjection";
import { fluidSchema } from "./fluidSchema";
import { fenced, objectSource } from "./pasteMarkdown";

const { paragraph, heading, blockquote, bullet_list, ordered_list, list_item, hard_break, object } = fluidSchema.nodes;
const { strong, link } = fluidSchema.marks;
const HEADINGS = "h1,h2,h3,h4,h5,h6";

/** The addresses a pasted link may have. In what was copied from a note (`own`), a file of its project too. */
const linkTo = (own: boolean) => (element: HTMLElement) => {
  const href = element.getAttribute("href")!.trim();
  return /^(?:https?:|mailto:)/i.test(href) || (own && href && !/^[a-z][a-z\d+.-]*:/i.test(href)) ? { href, title: null } : false;
};
const isBold = (weight: string) => /^(?:bold|bolder|[6-9]\d\d|1000)$/.test(weight) && null;

/** Reads what pages and apps write: the editor's own elements, and formatting said in styles. The lines of a note's `own` text stay as they are wrapped. */
const parserFor = (own: boolean) =>
  new SchemaParser(fluidSchema, [
    { tag: "span[data-pasted]", node: "inline_object", getAttrs: (element) => ({ id: element.dataset.pasted }) },
    { tag: "[data-pasted]", node: "object", getAttrs: (element) => ({ id: element.dataset.pasted }) },
    { tag: "a[href]", mark: "link", getAttrs: linkTo(own) },
    // Google Docs puts all it copies in a `<b>` of normal weight.
    { style: "font-weight=normal", clearMark: (mark) => mark.type === strong },
    { style: "font-weight=400", clearMark: (mark) => mark.type === strong },
    { style: "font-weight", mark: "strong", getAttrs: isBold },
    { style: "font-style=italic", mark: "em" },
    { style: "text-decoration", mark: "strike", getAttrs: (value) => value.includes("line-through") && null },
    { style: "text-decoration-line", mark: "strike", getAttrs: (value) => value.includes("line-through") && null },
    { tag: "strike", mark: "strike" },
    ...SchemaParser.fromSchema(fluidSchema)
      .rules.filter((rule) => rule.tag !== "a[href]")
      .map((rule) => (own && "node" in rule && (rule.node === "paragraph" || rule.node === "heading") ? { ...rule, preserveWhitespace: "full" as const } : rule)),
  ]);

/** Whether an element lays out code: `<pre>`, or the text of a code editor. */
const isCode = ({ localName, style }: HTMLElement) =>
  localName === "pre" || (localName === "div" && /^pre\b/.test(style.whiteSpace) && /mono|courier|consolas|menlo/i.test(style.fontFamily));

/** The text of an element that lays out code, a line for each of its lines. A bar over its one `<code>`, with the language or a button, is none of it. */
function codeIn(element: HTMLElement): string {
  const [code, ...more] = element.querySelectorAll("code");
  if (code && !more.length) for (const beside of element.querySelectorAll("div,header,figcaption")) if (!beside.contains(code) && !code.contains(beside)) beside.remove();
  let text = "";
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
    else if (node.nodeName === "BR") text += "\n";
    else {
      const block = /^(?:DIV|P|LI|TR)$/.test(node.nodeName);
      if (block && text && !text.endsWith("\n")) text += "\n";
      node.childNodes.forEach(visit);
      if (block && !text.endsWith("\n")) text += "\n";
    }
  };
  element.childNodes.forEach(visit);
  return text.replace(/\r\n?/g, "\n").replaceAll("\u00a0", " ").replace(/^\n+|\s+$/g, "");
}

/** The language a page says its code is in, from its classes: `language-js`, `highlight-source-js`. */
function languageOf(element: HTMLElement): string {
  const named = [element.querySelector("code"), element, element.parentElement, element.parentElement?.parentElement];
  const [, language = ""] = named.map((one) => /(?:^|\s)(?:lang(?:uage)?|highlight-source|highlight-text)-([\w+#.-]+)/.exec(one?.className ?? "")).find(Boolean) ?? [];
  return /^(?:text|txt|plain|plaintext|none)$/i.test(language) ? "" : language.toLowerCase();
}

/** Word's lists, which are paragraphs that say their level and show their own marker, as lists. */
function readWordLists(body: HTMLElement) {
  const { ownerDocument: page } = body;
  const isItem = (element: Element | null): element is HTMLElement => /mso-list:\s*l\d/i.test(element?.getAttribute("style") ?? "");
  for (const first of body.querySelectorAll<HTMLElement>("[style*='mso-list']")) {
    if (!isItem(first) || !first.isConnected) continue;
    const lists: HTMLElement[] = [];
    let at: Element | null = first;
    const place = page.createComment("");
    first.before(place);
    while (isItem(at)) {
      const item: HTMLElement = at;
      at = item.nextElementSibling;
      const marker = Array.from(item.querySelectorAll<HTMLElement>("span")).find((span) => /mso-list:\s*ignore/i.test(span.getAttribute("style") ?? ""));
      const kind = /^[\s(]*(?:\d+|[a-z]{1,4})[.)]/i.test(marker?.textContent ?? "") ? "ol" : "ul";
      const level = Math.min(Number(/level(\d)/i.exec(item.getAttribute("style")!)?.[1] ?? 1), lists.length + 1);
      marker?.remove();
      lists.length = Math.min(lists.length, level);
      if (lists.length < level || lists[level - 1].localName !== kind) {
        const list = page.createElement(kind);
        const under = level > 1 ? lists[level - 2].lastElementChild : null;
        if (under) under.append(list);
        else place.before(list);
        lists[level - 1] = list;
      }
      const li = page.createElement("li");
      li.append(...item.childNodes);
      item.remove();
      lists[level - 1].append(li);
    }
    place.remove();
  }
}

/** What stands for its own Markdown: tables, code and a note's objects, by the id of their nodes. */
type Sources = Map<string, string>;

/** Writes text with its formatting as one line of Markdown. */
type WriteLine = (content: Fragment) => string;

/** The text of `node`, on one line. */
function lineOf(node: PMNode): Fragment {
  const parts: PMNode[] = [];
  node.descendants((child) => {
    if (!child.isTextblock) return true;
    if (parts.length) parts.push(fluidSchema.text(" "));
    child.forEach((inline) => parts.push(inline.type === hard_break ? fluidSchema.text(" ") : inline));
    return false;
  });
  return trimmed(spacedOutside(Fragment.from(parts)));
}

/** `content` without the spaces and line breaks at its ends. */
function trimmed(content: Fragment): Fragment {
  let nodes = [...content.content];
  const blank = (node?: PMNode) => !!node && (node.type === hard_break || (node.isText && !node.text!.trim()));
  while (blank(nodes[0])) nodes = nodes.slice(1);
  while (blank(nodes.at(-1))) nodes.pop();
  return Fragment.from(
    nodes.map((node, i) => {
      if (!node.isText) return node;
      const text = i ? node.text! : node.text!.trimStart();
      return fluidSchema.text(i === nodes.length - 1 ? text.trimEnd() : text, node.marks);
    }),
  );
}

/** `content` with the spaces at the ends of its formatting outside it, where Markdown has them. */
function spacedOutside(content: Fragment): Fragment {
  const { content: nodes } = content;
  return Fragment.from(
    nodes.flatMap((node, i) => {
      if (!node.isText || !node.marks.length) return [node];
      const [, start, text, end] = /^(\s*)([^]*?)(\s*)$/.exec(node.text!)!;
      const shared = (beside: PMNode | undefined) => node.marks.filter((mark) => beside?.isText && mark.isInSet(beside.marks));
      return [
        ...(start ? [fluidSchema.text(start, shared(nodes[i - 1]))] : []),
        ...(text ? [fluidSchema.text(text, node.marks)] : []),
        ...(end ? [fluidSchema.text(end, shared(nodes[i + 1]))] : []),
      ];
    }),
  );
}

/** Slack's lists, one after the other with their level in an attribute, each in the item it is under. */
function readSlackLists(body: HTMLElement) {
  const levelOf = (list: Element | null) => Number((list as HTMLElement | null)?.dataset.indent ?? NaN);
  for (const list of body.querySelectorAll<HTMLElement>("ul[data-indent],ol[data-indent]")) {
    let above = list.previousElementSibling;
    if (Number.isNaN(levelOf(above))) continue;
    for (let level = levelOf(above); level < levelOf(list); level++) {
      const item = above!.lastElementChild!, under = item.lastElementChild;
      if (!under?.matches("ul,ol")) {
        item.append(list);
        break;
      }
      above = under;
    }
    if (list.parentElement !== above!.lastElementChild) {
      if (above!.localName === list.localName) {
        above!.append(...list.children);
        list.remove();
      } else above!.after(list);
    }
  }
}

/** Text that is bold all through, as a page's headings are, without that. */
function plainWeight(content: Fragment): Fragment {
  const all = content.content.every((node) => strong.isInSet(node.marks) || (node.isText && !node.text!.trim()));
  return all ? Fragment.from(content.content.map((node) => node.mark(strong.removeFromSet(node.marks)))) : content;
}

/** A table's cells by row, with null where a wider or taller cell goes on. */
function cellsOf(table: HTMLTableElement): Array<Array<HTMLTableCellElement | null>> {
  const rows = Array.from(table.querySelectorAll("tr"));
  const grid: Array<Array<HTMLTableCellElement | null>> = rows.map(() => []);
  rows.forEach((row, y) => {
    let x = 0;
    for (const cell of row.cells) {
      while (grid[y][x] !== undefined) x++;
      for (let down = 0; down < Math.max(1, cell.rowSpan) && y + down < rows.length; down++)
        for (let across = 0; across < cell.colSpan; across++) grid[y + down][x + across] = down || across ? null : cell;
      x += cell.colSpan;
    }
  });
  return grid.map((row) => Array.from(row, (cell) => cell ?? null));
}

/** A table as Markdown, its first row the header; null for one of a single column, which only lays out what is in it. */
function tableSource(table: HTMLTableElement, read: (element: HTMLElement) => PMNode, write: WriteLine): string | null {
  const grid = cellsOf(table);
  const texts = grid.map((row) => row.map((cell) => {
    if (!cell) return "";
    const line = lineOf(read(cell));
    return write(cell.localName === "th" ? plainWeight(line) : line).replace(/\\?\|/g, "\\|");
  }));
  const rows = texts.map((row, y) => ({ row, y })).filter(({ row }) => row.some(Boolean));
  const width = Math.max(0, ...rows.map(({ row }) => row.findLastIndex(Boolean) + 1));
  if (width < 2) return null;
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, x) => cells[x] ?? "").join(" | ")} |`;
  const align = Array.from({ length: width }, (_, x) => {
    const cell = grid[rows[0].y][x];
    const side = cell?.style.textAlign || cell?.getAttribute("align");
    return side === "center" ? ":-:" : side === "right" ? "--:" : "---";
  });
  return [line(rows[0].row), line(align), ...rows.slice(1).map(({ row }) => line(row))].join("\n");
}

/**
 * `doc` with no empty blocks, a paragraph for each text that blank lines part,
 * and headings of plain weight. In a note's `own`, the empty lines between two
 * blocks stay, and so do its lines.
 */
function tidied(doc: PMNode, own: boolean): PMNode[] {
  const empty = (node?: PMNode) => node?.type === paragraph && !node.content.size;
  const blocks = (node: PMNode): PMNode[] =>
    node.children.flatMap((child) => {
      if (child.isLeaf || (own && node === doc && empty(child))) return [child];
      if (!child.isTextblock) {
        const content = blocks(child);
        if (!content.length) return [];
        if (child.type === list_item && content[0].type !== paragraph && content[0].type !== object) content.unshift(paragraph.create());
        return [child.copy(Fragment.from(content))];
      }
      // Two line breaks together are a blank line.
      const texts: PMNode[][] = [[]];
      child.forEach((inline, _, i) => {
        if (own || inline.type !== hard_break) texts.at(-1)!.push(inline);
        else if (child.maybeChild(i + 1)?.type === hard_break) texts.push([]);
        else if (texts.at(-1)!.length) texts.at(-1)!.push(inline);
      });
      return texts.flatMap((text) => {
        const content = trimmed(spacedOutside(Fragment.from(text)));
        return content.size ? [child.copy(child.type === heading ? plainWeight(content) : content)] : [];
      });
    });
  const all = blocks(doc);
  return all.slice(all.findIndex((node) => !empty(node)), all.findLastIndex((node) => !empty(node)) + 1);
}

/** What a page or another app put on the clipboard, or a note (`own`, with its session): as a document, and as the Markdown for it, the likeliest way to write it first. */
export type Rich = { doc: PMNode; sources: Sources; written: string[]; own: boolean; note?: string; slice?: Slice; words?: boolean };

/**
 * What was copied from a note as ProseMirror writes it: how many blocks go on
 * at either end of it, in the text it was cut out of, and then the blocks that
 * all of it was in.
 */
function sliceIn(body: HTMLElement, parser: SchemaParser, written: string): Slice {
  const read = parser.parseSlice(body, { preserveWhitespace: true });
  const [, start, end, around] = /^(\d+) (\d+)(?: -\d+)? (.*)/s.exec(written) ?? ["", "0", "0", "[]"];
  let { content } = read, openStart = Math.min(read.openStart, Number(start)), openEnd = Math.min(read.openEnd, Number(end));
  try {
    const outer = JSON.parse(around) as Array<string | { order?: unknown; checked?: unknown } | null>;
    for (let i = outer.length - 2; i >= 0; i -= 2, openStart++, openEnd++) {
      const type = fluidSchema.nodes[outer[i] as string], attrs = (outer[i + 1] ?? {}) as { order?: unknown; checked?: unknown };
      if (![blockquote, bullet_list, ordered_list, list_item].includes(type)) break;
      content = Fragment.from(type.create({ order: Number(attrs.order) || 1, checked: typeof attrs.checked === "boolean" ? attrs.checked : null }, content));
    }
  } catch {
    // From another editor.
  }
  return new Slice(content, openStart, openEnd);
}

/**
 * Reads the HTML of a paste: headings, lists and tasks, quotes, tables, code,
 * links and formatting, from web pages, Word, Google Docs, spreadsheets and
 * code editors. What Markdown has no form for is left out, and only its text
 * stays. `empty` is a projection of a note with nothing in it, to write with.
 *
 * A note's drawings, tables, components and code come with their source. One
 * that `into`, the note they go into, cannot have, or with something in it
 * that would run and is not in `code`, is what it shows, or its source when
 * that is nothing.
 */
export function readHtml(html: string, empty: FluidProjection, into: FluidProjection, code: ReadonlySet<string>): Rich | null {
  // A document of its own: nothing in it loads or runs.
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const all = (selector: string) => Array.from(body.querySelectorAll<HTMLElement>(selector));
  // What a note says of its copy, on the first element: one with a source of its own gives way to that below.
  const first = body.querySelector<HTMLElement>("[data-pm-slice]"), own = !!first;
  const { pmSlice = "", note, words } = { ...first?.dataset }, inLine = first?.localName === "span";
  const parser = parserFor(own);
  const read = (element: HTMLElement) => parser.parse(element);
  const sources: Sources = new Map();
  const write = (nodes: PMNode[], hint = {}) => structuralPatch({ ...empty, pasted: sources }, fluidSchema.node("doc", null, nodes), hint)?.insert ?? "";
  const writeLine: WriteLine = (content) => (content.size ? write([paragraph.create(null, content)], { plain: true }).trim().replace(/\s*\n\s*/g, " ") : "");
  const replace = (element: HTMLElement, source: string) => {
    const place = body.ownerDocument.createElement(element.localName === "span" ? "span" : "div");
    place.dataset.pasted = `pasted:${sources.size}`;
    sources.set(place.dataset.pasted, source);
    element.replaceWith(place);
  };

  for (const copy of own ? all("[data-markdown]") : []) {
    const copied = copy.dataset.markdown!, source = objectSource(copied, into, code, copy.querySelector("a")?.getAttribute("href"));
    if (source) replace(copy, source);
    else if (copy.textContent!.trim()) continue;
    else if (copy.localName === "div") replace(copy, fenced(copied.trim(), "jsx"));
    else copy.replaceWith(Object.assign(body.ownerDocument.createElement("code"), { textContent: copied }));
  }
  for (const box of all("input[type=checkbox]")) {
    const item = box.closest("li");
    if (item && item.dataset.checked === undefined) item.dataset.checked = String((box as HTMLInputElement).checked);
  }
  for (const item of all("li[role=checkbox]")) item.dataset.checked = String(item.getAttribute("aria-checked") === "true");
  for (const unseen of all("script,style,title,noscript,template,svg,annotation,button,input,select,textarea,[hidden],[aria-hidden=true]")) unseen.remove();
  readWordLists(body);
  readSlackLists(body);
  // A note shows only pictures of its project: another's is a link to it.
  for (const image of all("img")) {
    const alt = (image.getAttribute("alt") ?? "").trim(), src = image.getAttribute("src") ?? "";
    const small = [image.getAttribute("width"), image.getAttribute("height")].some((size) => size !== null && parseInt(size) <= 32);
    if (/^\p{Extended_Pictographic}|^:[\w+-]+:$/u.test(alt)) {
      // Slack's have their characters in the picture's name.
      const [, points] = /\/([\da-f]{2,6}(?:-[\da-f]{2,6})*)\.png$/i.exec(src) ?? [];
      image.replaceWith(alt.startsWith(":") && points ? String.fromCodePoint(...points.split("-").map((point) => Math.min(parseInt(point, 16), 0x10ffff))) : alt);
    }
    else if (!/^https?:/i.test(src) || (!alt && (small || image.closest("a")))) image.remove();
    else if (image.closest("a")) image.replaceWith(alt);
    else {
      const to = body.ownerDocument.createElement("a");
      to.href = src;
      to.textContent = alt || "Image";
      image.replaceWith(to);
    }
  }
  for (const element of all("pre,div")) {
    if (!element.isConnected || !isCode(element)) continue;
    const text = codeIn(element);
    if (text) replace(element, fenced(text, languageOf(element)));
    else element.remove();
  }
  // The outermost first: one that holds others only lays them out.
  for (let table = body.querySelector("table"); table; table = body.querySelector("table")) {
    const source = table.querySelector("table,[data-pasted]") ? null : tableSource(table, read, writeLine);
    if (source) replace(table, source);
    else {
      const parts = Array.from(table.querySelectorAll<HTMLElement>("caption,td,th")).filter((cell) => cell.closest("table") === table);
      table.replaceWith(...parts.map((cell) => {
        const part = body.ownerDocument.createElement("div");
        part.append(...cell.childNodes);
        return part;
      }));
    }
  }
  // An item opens with its text: a heading there is bold.
  for (const item of all("li")) {
    const first = item.firstElementChild;
    if (!first?.matches(HEADINGS) || item.firstChild !== first) continue;
    const line = body.ownerDocument.createElement("p"), text = body.ownerDocument.createElement("strong");
    text.append(...first.childNodes);
    line.append(text);
    first.replaceWith(line);
  }

  // A picture selected by itself is in no paragraph.
  const slice = !own ? undefined : inLine ? parser.parseSlice(body, { preserveWhitespace: true }) : sliceIn(body, parser, pmSlice);
  const nodes = tidied(read(body), own);
  if (!nodes.length && !slice?.size) return null;
  const doc = fluidSchema.node("doc", null, nodes.length ? nodes : [paragraph.create()]);
  const written: string[] = [];
  if (slice) return { doc, sources, written, own, note, slice, words: words !== undefined };
  // Without its formatting when Markdown cannot write that as it is.
  for (const attempt of [nodes, nodes.map(unmarked)])
    for (const hint of [{ plain: true }, {}, { afresh: true }])
      try {
        const source = write(attempt, hint).trim();
        if (source && !written.includes(source)) written.push(source);
      } catch {
        // The next way.
      }
  return { doc, sources, written, own };
}

/** `node` without formatting, but for its links. */
const unmarked = (node: PMNode): PMNode =>
  node.isLeaf ? node.mark(node.marks.filter((mark) => mark.type === link)) : node.copy(Fragment.from(node.children.map(unmarked)));
