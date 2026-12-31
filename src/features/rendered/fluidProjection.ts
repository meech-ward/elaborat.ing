import {
  applySourcePatches,
  blockMarkerIn,
  encodeProseText,
  type DocumentFormat,
  type DocumentSnapshot,
  type SourcePatch,
} from "../document";
import { Fragment, Mark, type Node as PMNode } from "prosemirror-model";
import {
  Step,
  StepMap,
  Transform,
  ReplaceAroundStep,
  ReplaceStep,
  AddMarkStep,
  RemoveMarkStep,
  type Mappable,
} from "prosemirror-transform";
import { z } from "zod/mini";
import { en } from "zod/locales";
import type { FluidSyntaxHint } from "./protocol";
import {
  compileProjection,
  type ComponentSlot,
  type Instrumentation,
} from "./instrumentation";
import { gapOffset, lastGap } from "./blocks";
import { decodedBoundaries } from "./decodedBoundaries";
import { fluidSchema } from "./fluidSchema";
import { codeFenceOpener, typedComponent } from "./fluidCommands";
import { changeTo, formatCode, heldBreaks, markdownForm, openingSpaces, rebaseSteps, sameMarkdownForm } from "./nearestForm";
import { prepareComponentEnvironment, type ComponentEnvironment } from '../document/componentModules';
import { COMPONENT_CATALOG } from '../document/componentCatalog';
export interface FluidIsland {
  id: string;
  from: number;
  to: number;
  inline: boolean;
}
type Ast = {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number;
  url?: string;
  name?: string;
  attributes?: Array<{type:string;name?:string;value?:unknown;position?:unknown}>;
  title?: string | null;
  /** A list item's task box, from remark-gfm. */
  checked?: boolean | null;
  /** For an empty task item's paragraph: what typing there writes first. */
  pad?: string;
  children?: Ast[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
type Frame = {
  mark: Mark;
  from: number;
  to: number;
  pos: number;
  end: number;
  open: string;
  close: string;
};
type MappedNode = {
  node: PMNode;
  ast: Ast;
  from: number;
  to: number;
  pos: number;
  end: number;
  root: number;
  /** An inline island's formatting, which text typed at its edges is written inside. */
  frames?: Frame[];
  /**
   * An island's source as written at the start of a line, without its
   * container's prefix on its later lines: what the serializer writes for it
   * in another place. Absent when that cannot be exact (`islandCopy`).
   */
  copy?: string;
};
type Leaf = {
  from: number;
  to: number;
  pos: number;
  end: number;
  value: string;
  boundaries: Array<number | null>;
  frames: Frame[];
  root: number;
  /** Source written before the first text typed into this empty leaf. */
  pad?: string;
};
export interface FluidProjection {
  components: ComponentEnvironment;
  text: string;
  format: DocumentFormat;
  doc: PMNode;
  code: string;
  slots: ComponentSlot[];
  islands: FluidIsland[];
  instrumentation: Instrumentation;
  runtimeKey: string;
  /**
   * The note's code outside its islands: format, workspace modules, ESM and
   * frontmatter. The frame keeps the islands an edit did not change while
   * this stays the same (preview-entry.tsx).
   */
  scopeKey: string;
  /** Parent-owned mapping; never accept this object from the child. */
  mapping: { leaves: Leaf[]; nodes: MappedNode[]; roots: MappedNode[] };
  /** Only while a paste is written (`pasteMarkdown.ts`): the source of each island it adds, by id. */
  pasted?: ReadonlyMap<string, string>;
}

const range = (node: Ast) => {
  const from = node.position?.start.offset,
    to = node.position?.end.offset;
  if (from == null || to == null)
    throw new Error("Projection node has no authoritative source range");
  return { from, to };
};

// GFM can create a bracketed autolink and its surrounding text without
// offsets. In that case render their positioned parent as one island.
const hasRange = (node: Ast) =>
  node.position?.start.offset != null && node.position?.end.offset != null;
/**
 * The column a list item's blocks start at, as CommonMark reads it: after
 * its marker and one to four spaces, or one past the marker when the line
 * has nothing else or more spaces follow. Null inside a quote or with a tab,
 * where the prefix is not plain spaces.
 */
function contentColumn(text: string, from: number): number | null {
  const start = text.lastIndexOf("\n", from - 1) + 1;
  const line = text.slice(from, (text.indexOf("\n", from) + 1 || text.length + 1) - 1);
  const marker = /^(?:[-+*]|\d{1,9}[.)])([ \t]*)/.exec(line);
  if (!marker || /[\t>]/.test(text.slice(start, from) + marker[1])) return null;
  const spaces = marker[1].length;
  const width = !line.slice(marker[0].length).trim() || spaces >= 5 ? 1 : spaces;
  return from - start + marker[0].length - marker[1].length + width;
}

/**
 * An island's source as its container holds it, at the start of a line: its
 * own indentation past the `column` its container's blocks start at, then
 * its lines without the `column` spaces the container puts before each.
 * Written into any container, the island holds exactly what it held.
 * Undefined when the container's prefix is not `column` spaces on every
 * line (a quote, a tab), or for an inline island on more than one line; an
 * island on one line is its source as it is.
 */
function islandCopy(text: string, from: number, to: number, column: number | null): string | undefined {
  const source = text.slice(from, to);
  if (!source.includes("\n")) return source;
  const own = from - (text.lastIndexOf("\n", from - 1) + 1) - (column ?? 0);
  if (column === null || own < 0 || /[^ ]/.test(text.slice(from - own, from))) return undefined;
  const indent = " ".repeat(column);
  const lines = source.split("\n");
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].startsWith(indent)) lines[i] = lines[i].slice(column);
    else if (/^ *\r?$/.test(lines[i])) lines[i] = lines[i].replace(/^ */, "");
    else return undefined;
  }
  return " ".repeat(own) + lines.join("\n");
}

/**
 * The source of a node from `from` to `to` as written at the start of a
 * line: each later line without the prefix (list indentation, quote markers)
 * that its first line has before the node, so a writer can put the node into
 * another container and add that container's own. A line without the prefix,
 * such as a paragraph's lazy line, keeps what it has.
 */
export function detached(text: string, from: number, to: number): string {
  return withoutPrefix(text, from, text.slice(from, to));
}
/** The source of each island of a note by its id, as written at the start of a line. */
export const islandSources = ({ text, mapping }: FluidProjection): Map<string, string> =>
  new Map(mapping.nodes.flatMap(({ node, copy, from, to }) => (node.attrs.id === undefined ? [] : [[node.attrs.id, copy ?? detached(text, from, to)]])));
/** What later lines of the node that starts at `from` have before it: a list marker takes up as many spaces. */
const linePrefix = (text: string, from: number) => text.slice(text.lastIndexOf("\n", from - 1) + 1, from).replace(/[^\s>]/g, " ");
/**
 * `source`, from the node that starts at `from` in `text`, without that node's
 * prefix on its later lines. In `prose`, a tab for the rest of it is only
 * indentation too.
 */
function withoutPrefix(text: string, from: number, source: string, prose = false): string {
  const prefix = linePrefix(text, from);
  if (!prefix) return source;
  return source
    .split("\n")
    .map((line, i) => {
      if (!i) return line;
      let at = 0;
      while (at < prefix.length && line[at] === prefix[at]) at++;
      if (prose && at < prefix.length && line[at] === "\t") at++;
      return line.slice(at);
    })
    .join("\n");
}

/**
 * A block's source to write in another place, with the plain line ends all that
 * is written here has until it goes into the note (`withLineEnds`). An empty
 * line would not be one otherwise.
 */
const keptSource = ({ text }: FluidProjection, { copy, from, to }: { copy?: string; from: number; to: number }) =>
  (copy ?? detached(text, from, to)).replace(/\r\n?/g, "\n");

const staticImageAttributes = new Set(['src','alt','title','width','height','loading','decoding']);
/** A complete parser-owned image island needs no document/module code. */
function staticImageIsland(ast: Ast): boolean {
  if (ast.type === 'image' || ast.type === 'imageReference') return true;
  if (!['mdxJsxFlowElement','mdxJsxTextElement'].includes(ast.type) || !['img','ProjectImage'].includes(ast.name ?? '') || ast.children?.length) return false;
  // The trusted preview transform has already appended its numeric source
  // marker here. Source-authored attributes retain parser positions and
  // cannot impersonate that generated marker.
  const attributes = (ast.attributes ?? []).filter(attribute => !(attribute.name === '__imageFrom' && attribute.position === undefined));
  return new Set(attributes.map(attribute => attribute.name)).size === attributes.length &&
    attributes.filter(attribute => attribute.type === 'mdxJsxAttribute' && attribute.name === 'src' && typeof attribute.value === 'string').length === 1 &&
    attributes.every(attribute => attribute.type === 'mdxJsxAttribute' && staticImageAttributes.has(attribute.name ?? '') && (typeof attribute.value === 'string' || attribute.value === null));
}

const inlinePlaceholder = (inline: boolean) => inline ? 'mdxJsxTextElement' : 'mdxJsxFlowElement';

function islandHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++)
    hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

/** A task item's box in its source: the list marker, spaces, then `[ ]` or `[x]`. */
const TASK_BOX = /^(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\]/;

/**
 * A list item's task box and the children to show under it. An item with
 * nothing after its box ("- [ ] ") is not a task item to the parser, which
 * keeps the box as text, so it shows as an empty task item: a task's text
 * can be cleared, and a new one started, without the box turning into text.
 */
function taskItem(
  ast: Ast,
  text: string,
): { checked: boolean | null; children: Ast[] } {
  const children = ast.children ?? [];
  const head = children[0];
  if (typeof ast.checked === "boolean") {
    // The parser starts the item's paragraph after its box, except when the
    // text opens with formatting ("- [ ] **Bold**"): start it there too.
    const from = head?.type === "paragraph" ? range(head).from : -1;
    const box = from < 0 ? null : /^\[[ xX]\][ \t]*/.exec(text.slice(from, range(head).to));
    if (!box) return { checked: ast.checked, children };
    const start = { offset: from + box[0].length };
    return {
      checked: ast.checked,
      children: [{ ...head, position: { start, end: head.position!.end } }, ...children.slice(1)],
    };
  }
  const only =
    head?.type === "paragraph" && head.children?.length === 1
      ? head.children[0]
      : undefined;
  if (!head || only?.type !== "text") return { checked: null, children };
  const box = /^\[([ xX])\]$/.exec(
    text.slice(range(only).from, range(only).to),
  );
  const end = range(head).to;
  if (!box || !/^[ \t]*$/.test(text.slice(range(only).to, end)))
    return { checked: null, children };
  const empty: Ast = {
    type: "paragraph",
    children: [],
    // Text typed after a box with no space after it needs one.
    pad: /[ \t]$/.test(text.slice(0, end)) ? undefined : " ",
    position: { start: { offset: end }, end: { offset: end } },
  };
  return { checked: box[1] !== " ", children: [empty, ...children.slice(1)] };
}

export async function projectFluidSource(
  text: string,
  format: DocumentFormat,
  environment?: ComponentEnvironment,
  deferred?: { label: string },
): Promise<FluidProjection> {
  // A provisional projection parses all source but emits no document code.
  const components = deferred ? {source:text,catalog:COMPONENT_CATALOG,modules:[],key:`deferred:${deferred.label}`,code:[]} : environment ?? (format === 'mdx' ? await prepareComponentEnvironment(text) : {source:text,catalog:COMPONENT_CATALOG,modules:[],key:'',code:[]});
  const leaves: Leaf[] = [],
    nodes: MappedNode[] = [],
    roots: MappedNode[] = [],
    islands: FluidIsland[] = [];
  const islandAsts: Ast[] = [],
    retained: Ast[] = [];
  const staticImages = new WeakSet<Ast>();
  const occurrences = new Map<string, number>();
  let doc: PMNode = fluidSchema.node("doc", null, [
    fluidSchema.node("paragraph"),
  ]);
  const island = (
    ast: Ast,
    inline: boolean,
    pos: number,
    root: number,
    frames: Frame[] = [],
    column: number | null = null,
  ): PMNode => {
    const { from, to } = range(ast);
    // An inline island on more than one line keeps its source in place.
    const copy = islandCopy(text, from, to, inline ? null : column);
    // Named by what it holds, so an island written into another container
    // (Shift+Tab on its item) keeps its name, and a change to what it holds
    // does not.
    const hash = islandHash(copy ?? text.slice(from, to));
    const count = occurrences.get(hash) ?? 0;
    occurrences.set(hash, count + 1);
    const id = `island:${hash}:${count}`;
    islands.push({ id, from, to, inline });
    islandAsts.push(ast);
    if (deferred && staticImageIsland(ast)) staticImages.add(ast);
    const node = fluidSchema.node(
      inline ? "inline_object" : "object",
      { id },
      undefined,
      Mark.setFrom(frames.map((frame) => frame.mark)),
    );
    nodes.push({
      node, ast, from, to, pos, end: pos + node.nodeSize, root,
      ...(inline ? { frames } : {}),
      ...(copy === undefined ? {} : { copy }),
    });
    return node;
  };
  const inline = (
    ast: Ast,
    pos: number,
    root: number,
    frames: Frame[] = [],
  ): PMNode[] => {
    const { from, to } = range(ast);
    if (ast.type === "text" || ast.type === "inlineCode") {
      // The parser keeps a line break's own characters in the value: the
      // editor shows it as "\n" in text and as a space in a code span, as
      // the source mapping below reads it.
      const value =
        ast.type === "inlineCode"
          ? (ast.value ?? "").replace(/\r\n?|\n/g, " ")
          : (ast.value ?? "").replace(/\r\n?/g, "\n");
      let innerFrom = from,
        innerTo = to,
        active = frames;
      if (ast.type === "inlineCode") {
        const ticks = /^`+/.exec(text.slice(from, to))?.[0];
        if (!ticks) throw new Error("Code span missing source delimiter");
        innerFrom += ticks.length;
        innerTo -= ticks.length;
        const normalized = text
          .slice(innerFrom, innerTo)
          .replace(/\r\n?|\n/g, " ");
        if (
          normalized.startsWith(" ") &&
          normalized.endsWith(" ") &&
          /[^ ]/.test(normalized)
        ) {
          innerFrom++;
          innerTo--;
        }
        active = [
          ...frames,
          {
            mark: fluidSchema.marks.code.create(),
            from,
            to,
            pos,
            end: pos + value.length,
            open: text.slice(from, innerFrom),
            close: text.slice(innerTo, to),
          },
        ];
      }
      leaves.push({
        from: innerFrom,
        to: innerTo,
        pos,
        end: pos + value.length,
        value,
        boundaries: decodedBoundaries(
          text.slice(innerFrom, innerTo),
          value,
          innerFrom,
          ast.type === "inlineCode",
        ),
        frames: active,
        root,
      });
      return value
        ? [
            fluidSchema.text(
              value,
              Mark.setFrom(active.map((frame) => frame.mark)),
            ),
          ]
        : [];
    }
    if (ast.type === "break") {
      const node = fluidSchema.node("hard_break");
      nodes.push({ node, ast, from, to, pos, end: pos + node.nodeSize, root });
      return [node];
    }
    const markName = (
      {
        strong: "strong",
        emphasis: "em",
        delete: "strike",
        link: "link",
      } as Record<string, string>
    )[ast.type];
    if (markName && ast.children?.length && ast.children.every(hasRange)) {
      const frame: Frame = {
        mark: fluidSchema.marks[markName].create(
          ast.type === "link"
            ? { href: ast.url, title: ast.title ?? null }
            : null,
        ),
        from,
        to,
        pos,
        end: pos,
        open: text.slice(from, range(ast.children[0]).from),
        close: text.slice(range(ast.children.at(-1)!).to, to),
      };
      const result: PMNode[] = [];
      for (const child of ast.children) {
        const parts = inline(child, pos, root, [...frames, frame]);
        result.push(...parts);
        pos += parts.reduce((sum, node) => sum + node.nodeSize, 0);
      }
      frame.end = pos;
      return result;
    }
    return [island(ast, true, pos, root, frames)];
  };
  const isContainer = (ast: Ast): boolean =>
    ["list", "listItem", "blockquote"].includes(ast.type);
  const isPlainBlock = (ast: Ast): boolean =>
    ast.type === "thematicBreak" ||
    ((ast.type === "paragraph" || ast.type === "heading") && (ast.children ?? []).every(hasRange));
  /** `column`: where its container's blocks start (`contentColumn`), null in a quote. */
  const block = (ast: Ast, pos: number, root: number, column: number | null = 0): PMNode => {
    const { from, to } = range(ast);
    let node: PMNode;
    if (ast.type === "thematicBreak") node = fluidSchema.node("horizontal_rule");
    else if (isPlainBlock(ast)) {
      const content: PMNode[] = [];
      let at = pos + 1;
      for (const child of ast.children ?? []) {
        const parts = inline(child, at, root);
        content.push(...parts);
        at += parts.reduce((sum, item) => sum + item.nodeSize, 0);
      }
      // CommonMark omits final horizontal whitespace from text children even
      // though it belongs to the paragraph's source range. Keep that editable
      // source text so an ordinary space keystroke remains representable.
      const lastChild = ast.children?.at(-1);
      const trailingFrom = lastChild ? range(lastChild).to : to;
      const trailing = text.slice(trailingFrom, to);
      if (/^[ \t]+$/.test(trailing)) {
        content.push(
          ...inline(
            {
              type: "text",
              value: trailing,
              position: {
                start: { offset: trailingFrom },
                end: { offset: to },
              },
            },
            at,
            root,
          ),
        );
      }
      node = fluidSchema.node(
        ast.type === "heading" ? "heading" : "paragraph",
        ast.type === "heading" ? { level: ast.depth } : null,
        content,
      );
      if (!content.length) {
        const prefix =
          ast.type === "heading"
            ? (/^#{1,6}[ \t]*/.exec(text.slice(from, to))?.[0].length ?? 0)
            : 0;
        leaves.push({
          from: from + prefix,
          to: from + prefix,
          pos: pos + 1,
          end: pos + 1,
          value: "",
          boundaries: [from + prefix],
          frames: [],
          root,
          ...(ast.pad ? { pad: ast.pad } : {}),
        });
      }
    } else if (isContainer(ast)) {
      // Mixed containers keep ordinary prose in the one ProseMirror host so
      // native selection stays continuous. Only genuinely complex children
      // (fences, tables, components) become islands inside the container; an
      // unrelated sibling code block no longer ejects the prose around it.
      // Any schema-invalid shape falls back to one island for the container.
      const snapshot = {
        leaves: leaves.length,
        nodes: nodes.length,
        islands: islands.length,
        islandAsts: islandAsts.length,
        occurrences: new Map(occurrences),
      };
      const rollback = () => {
        leaves.length = snapshot.leaves;
        nodes.length = snapshot.nodes;
        islands.length = snapshot.islands;
        islandAsts.length = snapshot.islandAsts;
        occurrences.clear();
        for (const [key, value] of snapshot.occurrences)
          occurrences.set(key, value);
      };
      const name =
        ast.type === "list"
          ? ast.ordered
            ? "ordered_list"
            : "bullet_list"
          : ast.type === "listItem"
            ? "list_item"
            : "blockquote";
      const task = ast.type === "listItem" ? taskItem(ast, text) : null;
      const content: PMNode[] = [];
      let at = pos + 1;
      // An empty paragraph right after the item's (or quote's) marker, where
      // typing writes its text. After a bare "-" that text needs a space.
      const emptyHead = () => {
        const marker = /^(?:[-+*]|\d{1,9}[.)]|>)[ \t]*/.exec(text.slice(from))?.[0] ?? "";
        const empty: Ast = {
          type: "paragraph",
          children: [],
          ...(ast.type === "listItem" && !/[ \t]$/.test(marker) ? { pad: " " } : {}),
          position: {
            start: { offset: from + marker.length },
            end: { offset: from + marker.length },
          },
        };
        const node = block(empty, at, root);
        content.push(node);
        at += node.nodeSize;
      };
      const children = task?.children ?? ast.children ?? [];
      // An item that does not open with a paragraph. With nothing else on its
      // marker's line, that line is an empty paragraph, so Enter at the end of
      // an item can move what follows into a new one ("- \n  - b"). A block
      // on the marker's line itself ("- ```js", "- - b") is shown as an
      // island, and the item's other blocks and its list stay editable.
      const head =
        ast.type === "listItem" && children[0]?.type !== "paragraph"
          ? children[0]
          : undefined;
      const headLine = head && !/\n/.test(text.slice(from, range(head).from));
      if (head && !headLine) emptyHead();
      const inner =
        ast.type === "listItem" ? contentColumn(text, from) : ast.type === "list" ? column : null;
      for (const child of children) {
        const next =
          (child !== head || !headLine) && (isPlainBlock(child) || isContainer(child))
            ? block(child, at, root, inner)
            : island(child, false, at, root, [], inner);
        content.push(next);
        at += next.nodeSize;
      }
      if (!content.length) emptyHead();
      // A list item opens with its paragraph or an island; a list holds only
      // items. Any other shape (prose directly under a list) keeps the
      // previous whole-container island instead of violating the schema.
      const shapeValid =
        (ast.type === "list" &&
          content.every((entry) => entry.type.name === "list_item")) ||
        (ast.type === "listItem" &&
          ["paragraph", "object"].includes(content[0]?.type.name ?? "")) ||
        ast.type === "blockquote";
      let built: PMNode | undefined;
      if (shapeValid) {
        try {
          built = fluidSchema.node(
            name,
            ast.type === "list" && ast.ordered
              ? { order: ast.start ?? 1 }
              : task
                ? { checked: task.checked }
                : null,
            content,
          );
        } catch {
          built = undefined;
        }
      }
      if (!built) {
        rollback();
        return island(ast, false, pos, root, [], column);
      }
      node = built;
    } else return island(ast, false, pos, root, [], column);
    // In a quote, the parser ends a list after the blank lines under it.
    const last = ast.type === "list" || ast.type === "listItem" ? nodes.at(-1)!.to : to;
    const ends = /^[ \t]*\r?\n[\s>]*$/.test(text.slice(last, to)) ? last : to;
    nodes.push({ node, ast, from, to: ends, pos, end: pos + node.nodeSize, root });
    return node;
  };
  // One parse: the instrumentation is read from the same compile, before its
  // preview markers.
  const { code, instrumentation } = await compileProjection(text, format, {
    before(tree, captured) {
      const content: PMNode[] = [];
      let pos = 0;
      const sourceChildren = (tree as Ast).children ?? [];
      const gaps = new Map(captured.blocks
        .filter((entry) => entry.kind === "gap")
        .map((entry) => [entry.from, entry.from]));
      const retainedBlock = (ast: Ast) =>
        ["mdxjsEsm", "yaml", "toml", "definition"].includes(ast.type) ||
        (ast.type === "mdxFlowExpression" && /^\s*\/\*/.test(ast.value ?? ""));
      const protectedBlock = (ast: Ast) => !retainedBlock(ast) && !isPlainBlock(ast) && !isContainer(ast);
      for (let index = 1; index < sourceChildren.length; index++) {
        const previous = sourceChildren[index - 1], next = sourceChildren[index];
        if (retainedBlock(previous) || retainedBlock(next)) continue;
        if (!protectedBlock(previous) && !protectedBlock(next)) continue;
        const end = range(previous).to, start = range(next).from;
        const gap = text.slice(end, start);
        // One extra Source newline beside a block island is a visible blank
        // line. Own its final newline so deleting it returns to the ordinary
        // two-newline separator, without touching either neighbouring block.
        if (/^\s*$/.test(gap) && (gap.match(/\n/g)?.length ?? 0) === 3) {
          const offset = end + gap.indexOf("\n", gap.indexOf("\n") + 1) + 1;
          gaps.set(offset, start);
        }
      }
      const lastSource = sourceChildren.at(-1);
      if (lastSource) {
        const tailFrom = range(lastSource).to;
        const tail = text.slice(tailFrom);
        // A four-newline terminal gap becomes an inter-block blank paragraph
        // plus the typed terminal paragraph. Project both before typing, too.
        if (/^\s*$/.test(tail) && (tail.match(/\n/g)?.length ?? 0) >= 4)
          gaps.set(gapOffset(text, tailFrom), gapOffset(text, tailFrom));
      }
      const entries = [
        ...sourceChildren,
        ...[...gaps].map(
          ([offset, end]) =>
            ({
              type: "paragraph",
              children: [],
              position: {
                start: { offset },
                end: { offset: end },
              },
            }) as Ast,
        ),
      ].sort((a, b) => range(a).from - range(b).from);
      for (const ast of entries) {
        if (
          retainedBlock(ast)
        ) {
          retained.push(ast);
          continue;
        }
        const root = roots.length,
          node = block(ast, pos, root);
        // block records children before their parent.
        roots.push(nodes[nodes.length - 1]);
        content.push(node);
        pos += node.nodeSize;
      }
      if (
        !content.length ||
        (/(?:\r?\n){2}[ \t]*$/.test(text) && roots.at(-1)?.from !== lastGap(text))
      ) {
        const offset = content.length ? lastGap(text) : text.length;
        const ast: Ast = {
          type: "paragraph",
          children: [],
          position: { start: { offset }, end: { offset } },
        };
        const node = block(ast, pos, roots.length);
        roots.push(nodes.at(-1)!);
        content.push(node);
      }
      doc = fluidSchema.node("doc", null, content);
    },
    after(tree) {
      // The original AST references have now received ordinary slot/prose
      // instrumentation. Compile only islands, retaining the document ESM scope.
      (tree as Ast).children = [
        ...retained.filter(ast => !deferred || !["mdxjsEsm", "mdxFlowExpression", "mdxTextExpression"].includes(ast.type)),
        ...islandAsts.map(
          (ast, index) => {
            const { id } = islands[index];
            // How many islands hold the same source: their ids number them
            // in order, so one more or one fewer of them before an island
            // gives it another's id.
            const equal = occurrences.get(id.slice("island:".length, id.lastIndexOf(":"))) ?? 1;
            return {
              type: "mdxJsxFlowElement",
              name: "FluidIsland",
              attributes: [
                {
                  type: "mdxJsxAttribute",
                  name: "id",
                  value: id,
                },
                // The compiler makes this React's key: an island keeps its
                // state while islands before it come and go. Equal islands
                // also say how many there are, so when their number changes
                // they all start again, rather than each taking the state of
                // the one before it.
                {
                  type: "mdxJsxAttribute",
                  name: "key",
                  value: equal > 1 ? `${id}/${equal}` : id,
                },
              ],
              // A static placeholder has no attributes, children or ESM
              // from the document. Even nested JSX and expression side effects
              // never reach the sandbox before the checked environment does.
              children: deferred && !staticImages.has(ast) ? [{
                type: inlinePlaceholder(islands[index].inline),
                name: islands[index].inline ? 'span' : 'div',
                attributes: [{type:'mdxJsxAttribute',name:'role',value:'status'}],
                children: [{type:'text',value:deferred.label}],
              }] : [ast],
            } as Ast;
          },
        ),
      ];
    },
  }, components.catalog);
  const runtimeKey = islandHash(
    JSON.stringify({
      format,
      modules: components.key,
      retained: retained.map((ast) => {
        const { from, to } = range(ast);
        return text.slice(from, to);
      }),
      islands: islands.map((entry) => ({
        id: entry.id,
        source: text.slice(entry.from, entry.to),
      })),
    }),
  );
  const scopeKey = islandHash(
    JSON.stringify({
      format,
      modules: components.key,
      scope: retained
        .filter((ast) => ["mdxjsEsm", "yaml", "toml"].includes(ast.type))
        .map((ast) => {
          const { from, to } = range(ast);
          return text.slice(from, to);
        }),
    }),
  );
  return {
    components,
    text,
    format,
    doc,
    code,
    slots: instrumentation.components,
    islands,
    instrumentation,
    runtimeKey,
    scopeKey,
    mapping: { leaves, nodes, roots },
  };
}

function leafAt(
  projection: FluidProjection,
  position: number,
  assoc: -1 | 1,
): Leaf | undefined {
  const candidates = projection.mapping.leaves.filter(
    (leaf) => position >= leaf.pos && position <= leaf.end,
  );
  return assoc === 1 ? candidates.at(-1) : candidates[0];
}
/**
 * Where text written at `position` goes when no text is there: at the edge of
 * the inline island (an image, a component) beside it, inside the island's
 * formatting. `side` says which island wins where two touch: "start" the one
 * after the position, "end" the one before it.
 */
function islandEdge(
  projection: FluidProjection,
  position: number,
  side: "start" | "end",
): { raw: number; frames: Frame[] } | undefined {
  const inline = projection.mapping.nodes.filter(
    (entry) => entry.node.type === fluidSchema.nodes.inline_object,
  );
  const after = inline.find((entry) => entry.pos === position),
    before = inline.find((entry) => entry.end === position);
  const edge =
    side === "start"
      ? after && { raw: after.from, frames: after.frames ?? [] }
      : before && { raw: before.to, frames: before.frames ?? [] };
  return (
    edge ??
    (side === "start"
      ? before && { raw: before.to, frames: before.frames ?? [] }
      : after && { raw: after.from, frames: after.frames ?? [] })
  );
}
export function fluidSourceOffsetForPosition(
  projection: FluidProjection,
  position: number,
  assoc: -1 | 1 = 1,
): number | null {
  const leaf = leafAt(projection, position, assoc);
  if (leaf) return leaf.boundaries[position - leaf.pos] ?? null;
  return islandEdge(projection, position, assoc === 1 ? "start" : "end")?.raw ?? null;
}
/**
 * A selection in the note's source: text, or a whole block that holds no
 * caret (a drawing, a table). Null where the source has no place for it, as
 * on a line the note does not have yet.
 */
export function fluidSourceSelection(
  projection: FluidProjection,
  { anchor, head }: { anchor: number; head: number },
): { anchor: number; head: number } | null {
  const pos = Math.min(anchor, head), end = Math.max(anchor, head);
  const block = projection.mapping.nodes.find((entry) => entry.node.isBlock && entry.node.isAtom && entry.pos === pos && entry.end === end);
  if (block) return { anchor: block.from, head: block.to };
  const from = fluidSourceOffsetForPosition(projection, anchor), to = fluidSourceOffsetForPosition(projection, head);
  return from === null || to === null ? null : { anchor: from, head: to };
}
/** The place in the note's text nearest to `offset` in its source, and how far from it. */
function nearestText(
  projection: FluidProjection,
  offset: number,
): { distance: number; position: number } | undefined {
  let nearest: { distance: number; position: number } | undefined;
  for (const leaf of projection.mapping.leaves) {
    for (let i = 0; i < leaf.boundaries.length; i++) {
      const boundary = leaf.boundaries[i];
      if (boundary == null) continue;
      const distance = Math.abs(boundary - offset);
      if (!nearest || distance < nearest.distance)
        nearest = { distance, position: leaf.pos + i };
    }
  }
  return nearest;
}
export function fluidPositionForSourceOffset(
  projection: FluidProjection,
  offset: number,
): number | null {
  return nearestText(projection, offset)?.position ?? null;
}
/**
 * What undo or redo of an edit at `offset` in the source selects: the caret in
 * the text there, or a block that holds none (a drawing, a table) when the
 * edit was in it or right beside it, rather than text somewhere else.
 */
export function fluidSelectionForSourceOffset(
  projection: FluidProjection,
  offset: number,
): { anchor: number; head: number } | null {
  const text = nearestText(projection, offset);
  let nearest = text && { distance: text.distance, anchor: text.position, head: text.position };
  for (const { node, from, to, pos, end } of projection.mapping.nodes) {
    if (!node.isBlock || !node.isAtom) continue;
    const distance = Math.max(from - offset, offset - to, 0);
    if (!nearest || distance < nearest.distance) nearest = { distance, anchor: pos, head: end };
  }
  return nearest ? { anchor: nearest.anchor, head: nearest.head } : null;
}

/**
 * Where the blocks start whose source starts at `offset` or later: the
 * position of the first of them, so every block from there on comes from
 * that source. Null when none does (the source there is inside a block that
 * starts before it, such as an open code fence).
 */
export function fluidBlockPositionFrom(
  projection: FluidProjection,
  offset: number,
): number | null {
  let first: number | null = null;
  for (const entry of projection.mapping.nodes) {
    if (entry.node.isInline || entry.from < offset) continue;
    if (first === null || entry.pos < first) first = entry.pos;
  }
  return first;
}

/**
 * How changed text is written: with the marks the person typed. `plain` leaves
 * punctuation as it is where Markdown may read it as itself. `afresh` writes
 * all of a changed block's text again with its escapes, and its delimiters
 * where Markdown reads them (`flanked`), for text the source had that would
 * read as something else now.
 */
export type Writing = { delimiter?: string; marker?: string; plain?: boolean; afresh?: boolean; explicitLinks?: boolean; formatting?: boolean };
function canonicalFrame(
  mark: Mark,
  hint?: Writing,
): Pick<Frame, "mark" | "open" | "close"> {
  const delimiter = hint?.delimiter;
  const syntax = (
    {
      strong: delimiter === "__" ? ["__", "__"] : ["**", "**"],
      em: delimiter === "_" ? ["_", "_"] : ["*", "*"],
      strike: ["~~", "~~"],
      code: ["`", "`"],
    } as Record<string, string[]>
  )[mark.type.name];
  if (syntax) return { mark, open: syntax[0], close: syntax[1] };
  if (mark.type.name === "link") {
    const href = encodedDestination(String(mark.attrs.href));
    const title =
      mark.attrs.title == null
        ? ""
        : ` "${String(mark.attrs.title).replace(/[\\"]/g, "\\$&")}"`;
    // Only an address with a space, a bracket or an escape in it needs the "<" and ">".
    return { mark, open: "[", close: `](${/^[^\s\p{Cc}()&]+$/u.test(href) ? href : `<${href}>`}${title})` };
  }
  throw new Error("Unsupported inline mark");
}
/** White space as references, which Markdown keeps where it would drop or change the characters themselves. */
const references = (space: string) => Array.from(space, (char) => `&#${char.codePointAt(0)};`).join("");
type SyntaxFrame = Pick<Frame, "mark" | "open" | "close">;
/** Where in the source `frame`'s link goes, inside its own `[…](…)`; null for a link written another way. */
function destinationIn({ to, open, close }: Frame): { from: number; to: number; angle: boolean } | null {
  const prefix = open === "[" ? /^\]\([\t\r\n ]*/.exec(close)?.[0] : undefined;
  if (!prefix) return null;
  const angle = close[prefix.length] === "<";
  const start = prefix.length + (angle ? 1 : 0);
  let end = start, depth = 0;
  for (; end < close.length; end++) {
    const char = close[end];
    if (char === "\\") { end++; continue; }
    if (angle ? char === ">" : depth === 0 && /[\s)]/.test(char)) break;
    if (!angle && char === "(") depth++;
    else if (!angle && char === ")") depth--;
  }
  return end < close.length ? { from: to - close.length + start, to: to - close.length + end, angle } : null;
}
/** A character reference is read in an address as anywhere else. */
const encodedDestination = (href: string) => href.replace(/[\\<>\r\n]/g, encodeURIComponent).replace(/&(?=#?\w+;)/g, "&amp;");
/** `href` as it is written where a link goes, between angle brackets there or not. */
function destinationSource(href: string, angle: boolean): string {
  const destination = encodedDestination(href);
  return angle ? destination : /\s/.test(destination) ? `<${destination}>` : destination.replace(/[()]/g, "\\$&");
}
/** The link the document shows from `from` to `to`, when it is all of one link in the source. */
const linkFrame = (projection: FluidProjection, from: number, to: number) =>
  projection.mapping.leaves.flatMap((leaf) => leaf.frames).find((frame) =>
    frame.mark.type === fluidSchema.marks.link && frame.pos === from && frame.end === to);
/** Another place for a link to go, with its text and its title kept as they are written. */
function linkDestinationPatch(projection: FluidProjection, { from, to, mark }: AddMarkStep): SourcePatch | null {
  if (mark.type !== fluidSchema.marks.link) return null;
  const frame = linkFrame(projection, from, to);
  const place = frame && frame.mark.attrs.title === mark.attrs.title ? destinationIn(frame) : null;
  if (!place) return null;
  return {
    from: place.from,
    to: place.to,
    expected: projection.text.slice(place.from, place.to),
    insert: destinationSource(String(mark.attrs.href), place.angle),
  };
}
/**
 * Another address for a link whose text is its address: both change. One that
 * Markdown makes of the address by itself has nothing else in the source, and
 * stays that way where the new one is such an address too. Where it is not
 * (a file's path), the link gets brackets, as any new link does (`inlinePatch`).
 */
function linkAddressPatch(projection: FluidProjection, step: ReplaceStep, hint: Writing): SourcePatch | null {
  const text = step.slice.content.childCount === 1 ? step.slice.content.firstChild! : null;
  const link = text?.isText ? text.marks.find((mark) => mark.type === fluidSchema.marks.link) : undefined;
  const frame = link && linkFrame(projection, step.from, step.to);
  if (!text || !frame || frame.mark.attrs.href === link.attrs.href) return null;
  const { format } = projection;
  const patch = (from: number, to: number, insert: string) => ({ from, to, insert, expected: projection.text.slice(from, to) });
  if (frame.open !== "[")
    return patch(frame.from, frame.to, encodeProseText(text.text!, format, text.marks.length > 1 ? "marks" : undefined, hint.plain));
  const place = destinationIn(frame);
  if (!place) return null;
  const label = frame.from + frame.open.length, end = frame.to - frame.close.length;
  return patch(label, place.to, encodeProseText(text.text!, format, "brackets", hint.plain) + projection.text.slice(end, place.from) + destinationSource(String(link.attrs.href), place.angle));
}
/** A delimiter `inlineSource` wrote: where in its output, and whether it opens a mark. */
type Delimiter = { at: number; text: string; opens: boolean };
function inlineSource(
  content: Fragment,
  format: DocumentFormat,
  start: SyntaxFrame[] = [],
  end: SyntaxFrame[] = [],
  preserve?: FluidProjection,
  hint?: Writing,
  delimiters?: Delimiter[],
  flank = false,
  leads?: (line: number) => string,
): string {
  let active = start,
    output = "",
    line = 0;
  /** Where the white space starts that ends the text written last. */
  let space: number | null = null;
  /** Lines after the first start with `leads`, or as the block's writer says. */
  const put = (text: string) => {
    output += leads ? text.replace(/\n/g, () => `\n${leads(line++)}`) : text;
  };
  const write = (text: string, opens: boolean) => {
    delimiters?.push({ at: output.length, text, opens });
    output += text;
  };
  const transition = (next: SyntaxFrame[]) => {
    let shared = 0;
    while (
      shared < active.length &&
      shared < next.length &&
      active[shared].mark.eq(next[shared].mark)
    )
      shared++;
    if (space !== null && active.length > shared) output = output.slice(0, space) + references(output.slice(space));
    space = null;
    for (let i = active.length - 1; i >= shared; i--) write(active[i].close, false);
    for (let i = shared; i < next.length; i++) write(next[i].open, true);
    active = [...active.slice(0, shared), ...next.slice(shared)];
    return next.length > shared;
  };
  /** The note's own text that `node` is, as it is written there. */
  const leafOf = (node: PMNode) =>
    node.isText
      ? preserve?.mapping.leaves.find((leaf) => leaf.value === node.text && preserve.doc.nodeAt(leaf.pos) === node) ??
        preserve?.mapping.leaves.find(
          (leaf) =>
            !hint?.formatting && leaf.value === node.text &&
            Mark.sameSet(
              Mark.setFrom(leaf.frames.map((frame) => frame.mark)),
              node.marks,
            ),
        )
      : undefined;
  /**
   * The marks of child `index`, outermost first: what is open stays open, and
   * of the rest the one that goes on longest is outside. So bold inside
   * italics is `*a **b** c*`, not italics closed and opened again around it.
   * Code is always innermost: nothing is formatting inside it.
   */
  const nested = (marks: readonly Mark[], index: number): Mark[] => {
    const isCode = (mark: Mark) => mark.type === fluidSchema.marks.code;
    const open = active.map((frame) => frame.mark).filter((mark) => mark.isInSet(marks) && !isCode(mark));
    const lasts = (mark: Mark) => {
      let to = index;
      while (to < content.childCount && mark.isInSet(content.child(to).marks)) to++;
      return to === content.childCount && end.some((frame) => frame.mark.eq(mark)) ? Infinity : to;
    };
    const opened = marks.filter((mark) => !mark.isInSet(open)).map((mark) => ({ mark, to: isCode(mark) ? -1 : lasts(mark) }));
    return [...open, ...opened.sort((a, b) => (a.to === b.to ? 0 : b.to - a.to)).map(({ mark }) => mark)];
  };
  content.forEach((node, _, index) => {
    if (node.type.name === "hard_break") {
      // Formatting and a link go on over a line break when the text after it has
      // them too: in one piece in the source, or not in it yet. Code is on one line.
      let after = index + 1;
      while (content.maybeChild(after)?.type === node.type) after++;
      const next = content.maybeChild(after);
      const kept = next ? leafOf(next)?.frames : undefined;
      const marks = next ? next.marks : end.map((frame) => frame.mark);
      const ends = active.findIndex((frame) => frame.mark.type.name === "code" || !(kept ? (kept as SyntaxFrame[]).includes(frame) : frame.mark.isInSet(marks)));
      transition(ends < 0 ? active : active.slice(0, ends));
      put("\\\n");
      return;
    }
    if (node.type === fluidSchema.nodes.inline_object && preserve) {
      // An island the note already has, as it is written there. Code holds none.
      const known = islandEntry(preserve, node);
      transition(
        Mark.sameSet(known.node.marks, node.marks) && known.frames
          ? known.frames
          : nested(fluidSchema.marks.code.removeFromSet(node.marks), index).map(
              (mark) =>
                [...active, ...start, ...end].find((frame) => frame.mark.eq(mark)) ??
                canonicalFrame(mark, hint),
            ),
      );
      output += islandSource(known);
      return;
    }
    if (!node.isText)
      throw new Error("Inline mutation touches a protected object");
    const kept = leafOf(node);
    // The same address can touch a word after a paste. Reusing its bare
    // spelling there would extend the address or drop the link.
    const original = hint?.explicitLinks && kept?.frames.some(frame =>
      frame.mark.type === fluidSchema.marks.link && !frame.open && !frame.close) ? undefined : kept;
    // Code is on one line.
    const code = node.marks.some((mark) => mark.type.name === "code") ? node.text!.replace(/\r\n?|\n/g, " ") : null;
    const frames =
      original?.frames ??
      nested(node.marks, index).map((mark) => {
        const known = [...active, ...start, ...end].find((frame) =>
          frame.mark.eq(mark),
        );
        if (known) return known;
        if (code !== null && mark.type.name === "code") {
          const ticks = "`".repeat(
            Math.max(
              0,
              ...Array.from(
                code.matchAll(/`+/g),
                (match) => match[0].length,
              ),
            ) + 1,
          );
          const padding =
            /^`|`$/.test(code) ||
            (/^ .* $/.test(code) && /[^ ]/.test(code))
              ? " "
              : "";
          return { mark, open: ticks + padding, close: padding + ticks };
        }
        return canonicalFrame(mark, hint);
      });
    const opened = transition(frames);
    let encoded = code !== null
      ? code
      : encodeProseText(
          node.text!,
          format,
          node.marks.some((mark) => mark.type.name === "link") ? "brackets" : flank ? "tight" : node.marks.length ? "marks" : undefined,
          hint?.plain,
        );
    // White space right after a delimiter that opens, or before one that closes
    // (`transition`), would keep it from doing so. Numeric references retain the
    // exact projected characters and marks instead of dropping a typed space or
    // silently removing its formatting.
    const guarded = preserve && node.marks.length && code === null;
    if (guarded && opened) encoded = encoded.replace(/^\s+/, references);
    const source = original && !hint?.afresh ? preserve!.text.slice(original.from, original.to) : null;
    // Code on more than one line goes on one: it keeps spaces at the start of
    // a line, and its list or quote may put others before each when written.
    if (source !== null && !(code !== null && /[\r\n]/.test(source))) {
      // Its later lines without what its list or quote puts before them: the writer adds that again.
      const block = source.includes("\n") && preserve!.mapping.nodes.find((entry) => entry.node.isTextblock && entry.from <= original!.from && original!.to <= entry.to);
      output += block ? withoutPrefix(preserve!.text, block.from, source, true) : source;
    } else {
      put(encoded);
      if (guarded) space = output.length - /\s*$/.exec(encoded)![0].length;
    }
  });
  transition(end);
  return output;
}
function endpoint(
  projection: FluidProjection,
  position: number,
  side: "start" | "end",
  expand: boolean,
) {
  const leaf = leafAt(projection, position, side === "start" ? 1 : -1);
  const edge = leaf ? undefined : islandEdge(projection, position, side);
  if (!leaf && !edge) throw new Error("Unsupported structural endpoint");
  let raw = leaf ? leaf.boundaries[position - leaf.pos] : edge!.raw;
  if (raw == null) throw new Error("Cannot split an encoded source character");
  let frames = leaf ? leaf.frames : edge!.frames;
  if (expand) {
    const removed = frames.filter((frame) =>
      side === "start" ? position === frame.pos : position === frame.end,
    );
    if (removed.length) {
      raw =
        side === "start"
          ? Math.min(raw, ...removed.map((frame) => frame.from))
          : Math.max(raw, ...removed.map((frame) => frame.to));
      frames = frames.filter((frame) => !removed.includes(frame));
    }
  }
  return { raw, frames, leaf };
}
/** The note's island `node` stands for: one with its name, which the editor cannot make up. */
function islandEntry(projection: FluidProjection, node: PMNode): MappedNode {
  const known = projection.mapping.nodes.find(
    (entry) => entry.node.type === node.type && entry.node.attrs.id === node.attrs.id,
  );
  if (known) return known;
  const copy = projection.pasted?.get(node.attrs.id);
  if (copy === undefined) throw new Error("Selection crosses a protected object");
  return { node, ast: { type: "pasted" }, from: 0, to: 0, pos: -1, end: -1, root: -1, copy };
}
/** An island's source to write in another place, when that is exact. */
function islandSource(entry: MappedNode): string {
  if (entry.copy === undefined) throw new Error("Selection crosses a protected object");
  return entry.copy;
}
const islandsOf = (doc: PMNode | Fragment) => {
  const found: PMNode[] = [];
  doc.descendants((node) => {
    if (node.type === fluidSchema.nodes.object || node.type === fluidSchema.nodes.inline_object)
      found.push(node);
  });
  return found;
};
/**
 * A change that moves blocks (Enter, Tab, joining items) may move islands
 * with them, which the serializer writes as they are, but keeps every one,
 * in the same order and with the same formatting: it never drops, copies,
 * makes, reorders or formats one. Only bold or another format over the text
 * around an island (`formatted`) is written around it too.
 */
function assertIslandsKept(before: PMNode, after: PMNode, formatted = false) {
  const kept = islandsOf(before),
    now = islandsOf(after);
  if (kept.length !== now.length || kept.some((node, i) => !(formatted ? node.hasMarkup(now[i].type, now[i].attrs, node.marks) : node.eq(now[i]))))
    throw new Error("Selection crosses a protected object");
}
/**
 * An island taken out of the note, alone in the step that does it (`removeIsland`
 * in fluidCommands.ts): the ways to write that, or null for any other step.
 * A block goes with the blank lines on one side of it.
 */
function removedIslandPatches(projection: FluidProjection, step: Step): SourcePatch[] | null {
  if (!(step instanceof ReplaceStep)) return null;
  const { object, inline_object, paragraph } = fluidSchema.nodes;
  const { roots, nodes } = projection.mapping;
  const { content } = step.slice;
  const cut = (from: number, to: number): SourcePatch => ({ from, to, insert: "", expected: projection.text.slice(from, to) });
  const index = roots.findIndex((root) => root.pos === step.from && root.end === step.to);
  if (index < 0) {
    const inline = nodes.find((entry) => entry.pos === step.from && entry.end === step.to && entry.node.type === inline_object);
    return inline && !step.slice.size ? [cut(inline.from, inline.to)] : null;
  }
  const { node, from, to } = roots[index];
  const alone = node.type === object || (node.type === paragraph && node.childCount === 1 && node.firstChild!.type === inline_object);
  // The only block leaves an empty line.
  const line = content.childCount === 1 && content.firstChild!.type === paragraph && !content.firstChild!.content.size;
  if (!alone || (step.slice.size && !(line && roots.length === 1))) return null;
  const next = roots[index + 1], previous = roots[index - 1];
  const blank = /^\s*/.exec(projection.text.slice(to))![0].length;
  const spans = [next && [from, next.from], !next && previous && [previous.to, to], [from, to + blank], [from, to]].filter((span) => !!span) as [number, number][];
  // Source the note does not show stays.
  return spans.filter((span) => !(projection.text.slice(span[0], from) + projection.text.slice(to, span[1])).trim()).map((span) => cut(...span));
}
/**
 * Whether `step` takes out islands that are all of them in what it replaces,
 * as when a selection with a drawing or a table in it is deleted or typed
 * over. What it puts there may hold some of them, in the order they had.
 */
function takesIslands(before: PMNode, step: Step): boolean {
  if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) return false;
  // What is in the gap of a step around it stays.
  const gap = step instanceof ReplaceAroundStep ? { from: step.gapFrom, to: step.gapTo } : null;
  const inside: PMNode[] = [];
  before.nodesBetween(step.from, step.to, (node, pos) => {
    if ((node.type === fluidSchema.nodes.object || node.type === fluidSchema.nodes.inline_object) && !(gap && pos >= gap.from && pos < gap.to)) inside.push(node);
  });
  const put = islandsOf(step.slice.content);
  let at = 0;
  return put.length < inside.length && put.every((node) => {
    while (at < inside.length && !inside[at].eq(node)) at++;
    return at++ < inside.length;
  });
}
/** `doc` with its islands numbered as its source would number them: one fewer of several alike gives those after it other names. */
function numberedIslands(doc: PMNode): PMNode {
  const counts = new Map<string, number>();
  const tr = new Transform(doc);
  doc.descendants((node, pos) => {
    if (node.type !== fluidSchema.nodes.object && node.type !== fluidSchema.nodes.inline_object) return;
    const id: string = node.attrs.id;
    const name = id.slice(0, id.lastIndexOf(":"));
    const count = counts.get(name) ?? 0;
    counts.set(name, count + 1);
    if (id !== `${name}:${count}`) tr.setNodeAttribute(pos, "id", `${name}:${count}`);
  });
  return tr.doc;
}
/** A source change that writes only part of an island's source would change the island. */
function assertIslandsWhole(projection: FluidProjection, patch: SourcePatch) {
  for (const island of projection.islands)
    if (
      patch.from < island.to &&
      patch.to > island.from &&
      (patch.from > island.from || patch.to < island.to)
    )
      throw new Error("Selection crosses a protected object");
}
function assertUnprotected(
  projection: FluidProjection,
  from: number,
  to: number,
  islands = ["object", "inline_object"],
) {
  for (const entry of projection.mapping.nodes) {
    if (
      islands.includes(entry.node.type.name) &&
      from < entry.end &&
      to > entry.pos
    )
      throw new Error("Selection crosses a protected object");
  }
  assertRenderedBetween(projection, from, to);
}
/** Source the note does not show (exports, comments) between the blocks from `from` to `to`. */
function assertRenderedBetween(
  projection: FluidProjection,
  from: number,
  to: number,
) {
  const crossed = projection.mapping.roots.filter(
    (root) => from < root.end && to > root.pos,
  );
  for (let i = 1; i < crossed.length; i++) {
    if (
      !/^\s*$/.test(projection.text.slice(crossed[i - 1].to, crossed[i].from))
    )
      throw new Error("Selection crosses protected unrendered source");
  }
}
/** What comes before the text on a line of the note: quote marks, list markers and task boxes. */
const LINE_START = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)*/;
/**
 * `patch`, which leaves spaces right before a line break, with those spaces as
 * references: Markdown drops plain ones there. Null when it leaves none. One
 * the source had there already, which nobody sees, goes: beside another it
 * would make a break of its own. After a link or formatting it is before the
 * place `patch` types at, where it looks like one that is `seen`.
 */
function holdingSpace(text: string, patch: SourcePatch, seen: boolean): SourcePatch | null {
  const unseen = /^[ \t]*(?=\r?\n)/.exec(text.slice(patch.to))?.[0].length;
  if (unseen === undefined) return null;
  const line = text.slice(text.lastIndexOf("\n", patch.from - 1) + 1, patch.from);
  const written = line + patch.insert;
  const kept = written.replace(/[ \t]+$/, "");
  if (kept === written || kept.length < LINE_START.exec(line)![0].length) return null;
  const from = Math.min(patch.from, patch.from - line.length + kept.length);
  const spaces = seen ? written.slice(kept.length) : /[ \t]*$/.exec(patch.insert)![0];
  const to = patch.to + unseen;
  return {
    ...patch,
    from,
    to,
    expected: text.slice(from, to),
    insert: kept.slice(line.length - (patch.from - from)) + references(spaces),
  };
}
const HELD_BREAK = "&#10;";
/**
 * `patch`, which takes out all the text before the first line break of a
 * paragraph, with that break as a reference: Markdown drops a plain one there.
 */
function holdingBreak(text: string, patch: SourcePatch): SourcePatch | null {
  const ended = /^\r?\n[ \t>]*/.exec(text.slice(patch.to));
  if (!ended || patch.insert) return null;
  const to = patch.to + ended[0].length;
  return { ...patch, to, expected: text.slice(patch.from, to), insert: HELD_BREAK };
}
/** `patch`, typing right before a line break held as a reference (`holdingBreak`), with that break plain again. Null when there is none. */
function beforeHeldBreak(text: string, patch: SourcePatch): SourcePatch | null {
  if (!text.startsWith(HELD_BREAK, patch.to) || !patch.insert.trim()) return null;
  // The next line starts as this one does, with spaces for a list's marker.
  const line = text.slice(text.lastIndexOf("\n", patch.from - 1) + 1, patch.from);
  const prefix = LINE_START.exec(line)![0].replace(/\[[ xX]\][ \t]+/, "").replace(/[^>\t]/g, " ");
  const to = patch.to + HELD_BREAK.length;
  return { ...patch, to, expected: text.slice(patch.from, to), insert: patch.insert + (text.includes("\r\n") ? "\r\n" : "\n") + prefix };
}
/** `patch`, typing right after spaces held as references (`holdingSpace`), with those spaces plain again. Null when there are none. */
function afterHeldSpace(text: string, patch: SourcePatch): SourcePatch | null {
  const held = /(?:&#32;)+$/.exec(text.slice(0, patch.from))?.[0];
  if (!held || !patch.insert.trim()) return null;
  return { ...patch, from: patch.from - held.length, expected: held + patch.expected, insert: " ".repeat(held.length / 5) + patch.insert };
}
/** `patch`, typing right after a mark a backslash holds as text at a line's start, as in `\\#` or `1\\.`, with the mark plain: `#tag` and `1.5` start no block. Null when there is none. */
function afterHeldMark(text: string, patch: SourcePatch): SourcePatch | null {
  const line = text.slice(text.lastIndexOf("\n", patch.from - 1) + 1, patch.from);
  const held = /^(?:\\(?:[-+]|#{1,6})|\d{1,9}\\[.)])$/.exec(line.slice(LINE_START.exec(line)![0].length))?.[0];
  if (!held || !/^\S/.test(patch.insert)) return null;
  return { ...patch, from: patch.from - held.length, expected: held + patch.expected, insert: held.replace("\\", "") + patch.insert };
}
/**
 * What later lines of text put in place of the source from `from` to `to`
 * start with (list indentation, quote markers): what the replaced lines do,
 * then what their block's first line has before it.
 */
function lineLeads({ text, mapping }: FluidProjection, from: number, to: number): (line: number) => string {
  const replaced = Array.from(text.slice(from, to).matchAll(/\n([ \t>]*)/g), ([, lead]) => lead);
  const block = mapping.nodes.find((entry) => entry.node.isTextblock && entry.from <= from && to <= entry.to);
  const own = block ? linePrefix(text, block.from) : "";
  return (line) => replaced[line] ?? own;
}
/** `insert` without what its last line starts with, when nothing comes after that: a line break cannot end a paragraph. */
const withoutBareLead = (insert: string, after: string) => (/^[ \t]*(?:\r?\n|$)/.test(after) ? insert.replace(/(\\\n)[ \t>]+$/, "$1") : insert);
/** Formatting written with `*`, `_` or `~` delimiters. */
const DELIMITED = ["em", "strong", "strike"];
/**
 * The source of `content` in place of the text from `from` to `to`, with
 * the formatting delimiters that takes. `flank` puts the delimiters it writes
 * where Markdown reads them (`flanked`).
 */
function inlinePatch(
  projection: FluidProjection,
  from: number,
  to: number,
  content: Fragment,
  split = false,
  hint?: Writing,
  flank = false,
): SourcePatch {
  // Text typed where formatting starts or ends goes in the place that has the
  // text's own: in what ends there or starts there, or outside either.
  const marks = from === to && !split ? content.firstChild?.marks : undefined;
  const start =
    (marks &&
      ([["start", false], ["end", false], ["start", true], ["end", true]] as const)
        .map(([side, outside]) => endpoint(projection, from, side, outside))
        .find(({ frames }) => Mark.sameSet(Mark.setFrom(frames.map((frame) => frame.mark)), marks))) ??
    endpoint(projection, from, "start", from !== to);
  const end = from === to ? start : endpoint(projection, to, "end", true);
  let insert: string;
  let sourceTo = end.raw;
  const delimiters: Delimiter[] = [];
  if (split) {
    insert =
      start.frames
        .slice()
        .reverse()
        .map((frame) => frame.close)
        .join("") +
      "\n\n" +
      start.frames.map((frame) => frame.open).join("");
    // Spaces or tabs right after the split would start the new paragraph,
    // where Markdown drops them (and after a reopened `*`, keep it from
    // opening): they leave the source too, the nearest form Markdown can
    // store. In a code span or a link's text they are kept, as written.
    if (start.frames.every((frame) => DELIMITED.includes(frame.mark.type.name)))
      sourceTo += /^[ \t]*/.exec(projection.text.slice(start.raw))![0].length;
    // What follows may start a list, a quote or a heading on a line of its own.
    const line = /^.*/.exec(projection.text.slice(sourceTo))![0];
    // A number, tag or signed value continues directly after the would-be
    // marker. Keep the general encoder conservative for table delimiters.
    const word = /^(?:[-+]|#{1,6}|\d{1,9}[.)])(?=[\p{L}\p{N}_])/u.test(line);
    const marker = hint?.plain || start.frames.length || word ? null : /^\*(?:[ \t]|$)/.test(line) ? 0 : blockMarkerIn(line);
    if (marker !== null) {
      insert += line.slice(0, marker) + "\\";
      sourceTo += marker;
    }
  } else
    insert = inlineSource(
      content,
      projection.format,
      start.frames,
      end.frames,
      undefined,
      hint,
      delimiters,
      flank,
      lineLeads(projection, start.raw, end.raw),
    );
  insert = withoutBareLead(insert, projection.text.slice(sourceTo));
  let lead = 0;
  if (start.leaf?.pad && insert && !split) {
    insert = start.leaf.pad + insert;
    lead = start.leaf.pad.length;
  }
  let sourceFrom = start.raw;
  const blank = insert && !split && from === to ? blankBeforeEmptyItem(projection, from) : null;
  if (blank) {
    const written = blank.insert + projection.text.slice(blank.to, start.raw);
    insert = written + insert;
    lead += written.length;
    sourceFrom = blank.from;
  }
  const emptyRoot = projection.mapping.roots.find(
    (root) => root.pos + 1 === from && root.node.type === fluidSchema.nodes.paragraph && !root.node.content.size,
  );
  if (emptyRoot && emptyRoot.to > emptyRoot.from && insert && !split && from === to) {
    // A three-newline island gap needs the following paragraph's separator
    // once this empty line has text. Replace only the gap's owned whitespace.
    sourceTo = emptyRoot.to;
    insert += "\n\n";
  }
  const before = projection.text.slice(0, start.raw);
  const top = emptyRoot && insert && !split ? blankTop(projection.text, start.raw) : null;
  if (top) {
    sourceFrom = top.from;
    sourceTo = Math.max(sourceTo, top.to);
    insert += top.end;
  } else if (emptyRoot && !/(?:\r?\n){2}[ \t]*$/.test(before)) {
    const space = before.replace("\ufeff", "") ? (/\n[ \t]*$/.test(before) ? "\n" : "\n\n") : "";
    insert = space + insert;
    lead += space.length;
  }
  const patch = {
    from: sourceFrom,
    to: sourceTo,
    insert,
    expected: projection.text.slice(sourceFrom, sourceTo),
  };
  return flank
    ? flanked(
        projection.text,
        patch,
        delimiters.map((delimiter) => ({ ...delimiter, at: delimiter.at + lead })),
      )
    : patch;
}

/**
 * Typing or a delete in bold, italic or struck text, or right beside some,
 * with all the formatted text there written again in the nearest form
 * Markdown can store (`markdownForm`): the delimiters around it were placed
 * for the text it had. Punctuation typed at the end of bold text that runs
 * straight into a letter leaves its `**` closing nothing (`**bold?**text`),
 * as does a letter typed right after such text, and a space at its edge
 * belongs outside it. `after` is the step's document.
 */
function formattedPatch(projection: FluidProjection, after: PMNode, from: number, to: number, hint?: Writing): SourcePatch | null {
  const $from = projection.doc.resolve(from), $to = projection.doc.resolve(to);
  const block = $from.parent;
  if (!block.isTextblock || !$from.sameParent($to)) return null;
  const formatted = (node: PMNode | null) => node?.isText && node.marks.some((mark) => DELIMITED.includes(mark.type.name));
  /** Out from `offset` in the block, over the formatted text there. */
  const edge = (offset: number, side: -1 | 1): number => {
    const { node, offset: start } = side < 0 ? block.childBefore(offset) : block.childAfter(offset);
    return formatted(node) ? edge(side < 0 ? start : start + node!.nodeSize, side) : offset;
  };
  const start = edge($from.parentOffset, -1), end = edge($to.parentOffset, 1);
  const form = markdownForm(after);
  const at = (position: number, side: -1 | 1) => form.mapping.map(position, side);
  const size = after.resolve($from.start()).parent.content.size;
  const content = form.doc.slice(at($from.start() + start, -1), at($from.start() + size - (block.content.size - end), 1)).content;
  return inlinePatch(projection, $from.start() + start, $from.start() + end, content, false, hint, true);
}

/**
 * The format changes from `index` on that are one change with the first, and
 * the range of text they change: those on the same text, or text next to it.
 * What the first few leave need not be a form Markdown has, as a web address
 * without its link is not before Code on it is there. `queue` gets them in a
 * row: a format change moves nothing, so others can wait.
 */
function formatChange(doc: PMNode, queue: Step[], index: number): { count: number; from: number; to: number } | null {
  const isFormat = (step: Step | undefined): step is AddMarkStep | RemoveMarkStep => step instanceof AddMarkStep || step instanceof RemoveMarkStep;
  const first = queue[index];
  if (!isFormat(first)) return null;
  let { from, to } = first;
  const alone = { count: 1, from, to };
  let last = index;
  while (isFormat(queue[last + 1])) last++;
  const run = queue.slice(index, last + 1) as Array<AddMarkStep | RemoveMarkStep>;
  const taken = new Set([first]);
  for (let size = 0; size !== taken.size; ) {
    size = taken.size;
    for (const step of run)
      if (!taken.has(step) && step.from <= to && step.to >= from) {
        taken.add(step);
        from = Math.min(from, step.from);
        to = Math.max(to, step.to);
      }
  }
  if (to > doc.content.size || !doc.resolve(from).sameParent(doc.resolve(to))) return alone;
  queue.splice(index, run.length, ...run.filter((step) => taken.has(step)), ...run.filter((step) => !taken.has(step)));
  return { count: taken.size, from, to };
}

/** A link Markdown makes of an address by itself (`https://example.com`, `<https://example.com>`), so it goes where its text says. */
type Address = Pick<Frame, "mark" | "pos" | "end">;
function addressesIn(projection: FluidProjection, inline: boolean): Address[] {
  const links = projection.mapping.leaves.flatMap((leaf) =>
    // Angle brackets delimit an explicit destination. A structural edit must
    // preserve it even where removing the brackets would leave the same text.
    leaf.frames.filter((frame) => frame.mark.type === fluidSchema.marks.link &&
      ((!frame.open && !frame.close) || (inline && frame.open === "<" && frame.close === ">"))),
  );
  return [...new Set(links)];
}
/** `doc` with the links of these addresses, in its order, taken off their text; `map` says where a step moved it. */
function withoutLinks(doc: PMNode, addresses: readonly Address[], map: Mappable = StepMap.empty): PMNode {
  let next = 0;
  // `start` is where the node's content starts.
  const bare = (node: PMNode, start: number): PMNode => {
    const size = node.content.size;
    const reached = () => next < addresses.length && map.map(addresses[next].pos, -1) < start + size;
    if (!reached()) return node;
    if (node.isTextblock) {
      const tr = new Transform(node);
      for (; reached(); next++) {
        const { mark, pos, end } = addresses[next];
        const from = Math.max(0, map.map(pos, -1) - start), to = map.map(end, 1) - start;
        if (from < to) tr.removeMark(from, Math.min(to, size), mark);
        // Split by the step: the rest is in the next block.
        if (to > size) break;
      }
      return tr.doc;
    }
    const children: PMNode[] = [];
    node.forEach((child, offset) => children.push(child.isLeaf ? child : bare(child, start + offset + 1)));
    return node.copy(Fragment.from(children));
  };
  return bare(doc, 0);
}
/** The end, before `position` or after it, of the word there: text without a space, a line break or an object. */
function wordEdge(doc: PMNode, position: number, side: -1 | 1): number {
  const at = doc.resolve(position);
  if (!at.parent.isTextblock) return position;
  const text = at.parent.textBetween(0, at.parent.content.size, undefined, "\ufffc");
  let edge = at.parentOffset;
  while (/[^\s\ufffc]/.test(text[side < 0 ? edge - 1 : edge] ?? " ")) edge += side;
  return at.start() + edge;
}
/**
 * Typing or a delete in a web address or beside one, with the whole word
 * written again: an address has no escapes, so a character is written one way
 * in it and another beside it. `after` is the step's document without the
 * word's own links, and `map` where the step moved the word.
 */
function addressPatch(
  projection: FluidProjection,
  after: PMNode,
  word: { from: number; to: number },
  map: Mappable,
  hint?: Writing,
  flank = false,
): SourcePatch | null {
  const from = map.map(word.from, -1), to = map.map(word.to, 1);
  const words = [projection.doc.textBetween(word.from, word.to), after.textBetween(from, to)];
  if (!words.some((text) => /:\/\/|www\./i.test(text))) return null;
  return inlinePatch(projection, word.from, word.to, after.slice(from, to).content, false, hint, flank);
}

/**
 * The blank line before a nested list whose first item is empty at
 * `position` (`requiredGap`), as the source to write in its place once that
 * item has text: the same line break without the blank line. Null when the
 * list spaces its nested lists with blank lines anyway, or the source there
 * is another shape.
 */
function blankBeforeEmptyItem(
  projection: FluidProjection,
  position: number,
): { from: number; to: number; insert: string } | null {
  const $pos = projection.doc.resolve(position);
  if ($pos.depth < 4 || $pos.parent.content.size || $pos.index(-1) !== 0 || $pos.index(-2) !== 0) return null;
  const item = $pos.node(-1),
    list = $pos.node(-2),
    parent = $pos.node(-3);
  if (item.type !== fluidSchema.nodes.list_item || parent.type !== fluidSchema.nodes.list_item || !isList(list)) return null;
  const index = $pos.index(-3);
  if (!index || requiredGap(parent, index) !== "\n\n") return null;
  if (list.type === fluidSchema.nodes.ordered_list && list.attrs.order !== 1) return null;
  const source = (node: PMNode) => projection.mapping.nodes.find((entry) => entry.node === node);
  const before = source(parent.child(index - 1)),
    after = source(list);
  if (!before || !after) return null;
  const gap = projection.text.slice(before.to, after.from);
  if (!blankLine(gap)) return null;
  // Spaced as the lists around it are, from the outermost in (listItemsPatch).
  let style = TIGHT;
  for (let depth = 1; depth < $pos.depth - 4; depth++) {
    const node = $pos.node(depth);
    if (!isList(node)) continue;
    const own = listStyle(projection, node, style);
    style = { ...own, loose: own.nested };
  }
  if (listStyle(projection, $pos.node(-4), style).nested) return null;
  const second = list.childCount > 1 ? source(list.child(1)) : undefined,
    first = source(item);
  if (second && first && blankLine(projection.text.slice(first.to, second.from))) return null;
  const lines = gap.split("\n");
  return { from: before.to, to: after.from, insert: `${lines[0]}\n${lines.at(-1)}` };
}

/**
 * How Markdown's parser sees a character next to `*`, `_` or `~` (micromark's
 * classifyCharacter). It reads half of an emoji there, which is no punctuation.
 */
function flankClass(char: string | undefined): "space" | "punctuation" | "other" {
  if (char === undefined || /\s/.test(char)) return "space";
  return char.length === 1 && /\p{P}|\p{S}/u.test(char) ? "punctuation" : "other";
}

/**
 * Whether a run of `*`, `_` or `~` between `before` and `after` can open
 * (and close) what it should: CommonMark's flanking rules, as micromark's
 * attention construct applies them. A closing `*` cannot follow a space, nor
 * follow punctuation and come before a letter; `_` cannot open or close inside
 * a word.
 */
function flanks(
  before: string | undefined,
  after: string | undefined,
  run: { opens: boolean; closes: boolean; char: string },
): boolean {
  const left = flankClass(before),
    right = flankClass(after);
  const open = right === "other" || (right === "punctuation" && left !== "other");
  const close = left === "other" || (left === "punctuation" && right !== "other");
  const inWords = run.char === "_";
  const opens = inWords ? open && (left !== "other" || !close) : open;
  const closes = inWords ? close && (right !== "other" || !open) : close;
  return (!run.opens || opens) && (!run.closes || closes);
}

/**
 * The patch with each emphasis, strong or strikethrough delimiter it writes
 * placed where Markdown reads it as one. Deleting from the start of a word
 * inside italics to plain text after them leaves the closing `*` between a
 * space and a letter, where it closes nothing (`*a *b`). The spaces go just
 * outside the italics (`*a* b`): Markdown cannot hold them inside, so this is
 * the edit's nearest form, which the editor takes in place of its own
 * (prepareFluidTransaction). Where punctuation, not a space, is beside the
 * letter (`*"*b`), the letter is written as a numeric reference, which the
 * parser reads as punctuation and the note shows as the same letter
 * (`*"*&#98;`), so the source keeps exactly the text and formatting shown.
 */
function flanked(
  text: string,
  patch: SourcePatch,
  delimiters: readonly Delimiter[],
): SourcePatch {
  let out = text.slice(0, patch.from) + patch.insert + text.slice(patch.to);
  // Delimiters that touch, and in them each run of one character, which the
  // parser reads by itself with the characters beside it.
  type Run = { length: number; char: string; opens: boolean; closes: boolean };
  const touching: Array<{ from: number; to: number; runs: Run[] }> = [];
  for (const delimiter of delimiters) {
    if (!/^[*_~]+$/.test(delimiter.text)) continue;
    const from = patch.from + delimiter.at,
      char = delimiter.text[0];
    let group = touching.at(-1);
    if (group?.to !== from) touching.push((group = { from, to: from, runs: [] }));
    let run = group.runs.at(-1);
    if (run?.char !== char) group.runs.push((run = { length: 0, char, opens: false, closes: false }));
    group.to += delimiter.text.length;
    run.length += delimiter.text.length;
    run.opens ||= delimiter.opens;
    run.closes ||= !delimiter.opens;
  }
  let changed = false;
  // Right to left, so a reference written or a space moved after one never moves another before it.
  for (const group of touching.reverse()) {
    const opens = group.runs.some((run) => run.opens),
      closes = group.runs.some((run) => run.closes);
    const before = () => Array.from(out.slice(Math.max(0, group.from - 2), group.from)).at(-1);
    const after = () => Array.from(out.slice(group.to, group.to + 2))[0];
    const read = () => {
      let at = group.from;
      return group.runs.every((run) => {
        const from = at;
        at += run.length;
        return flanks(from === group.from ? before() : out[from - 1], at === group.to ? after() : out[at], run);
      });
    };
    const encode = (side: "before" | "after") => {
      const char = side === "before" ? before() : after();
      if (char === undefined) return;
      const reference = `&#${char.codePointAt(0)};`;
      changed = true;
      if (side === "after") {
        out = out.slice(0, group.to) + reference + out.slice(group.to + char.length);
        return;
      }
      out = out.slice(0, group.from - char.length) + reference + out.slice(group.from);
      group.from += reference.length - char.length;
      group.to += reference.length - char.length;
    };
    if (read()) continue;
    // Spaces or tabs just inside delimiters that only close, or only open, go
    // just outside them, out of the formatting. One typed there was written as
    // a reference (inlineSource).
    if (closes !== opens) {
      const from = closes ? group.from - /(?:[ \t]|&#(?:32|9);)*$/.exec(out.slice(0, group.from))![0].length : group.from;
      const to = closes ? group.to : group.to + /^(?:[ \t]|&#(?:32|9);)*/.exec(out.slice(group.to))![0].length;
      const spaces = (out.slice(from, group.from) + out.slice(group.to, to)).replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
      if (spaces) {
        const written = out.slice(group.from, group.to);
        out = out.slice(0, from) + (closes ? written + spaces : spaces + written) + out.slice(to);
        group.from = closes ? from : from + spaces.length;
        group.to = group.from + written.length;
        changed = true;
      }
      if (read()) continue;
    }
    // A space or tab where delimiters that close and open may not have one:
    // written as a reference, it reads as punctuation.
    if (closes && /^[ \t]$/.test(before() ?? "")) encode("before");
    if (opens && /^[ \t]$/.test(after() ?? "")) encode("after");
    if (read()) continue;
    // Punctuation on one side and a letter on the other (or letters on both
    // sides of `_`): the letter as a reference, so both sides are punctuation.
    if (closes && flankClass(after()) === "other") encode("after");
    if (opens && flankClass(before()) === "other") encode("before");
  }
  if (!changed) return patch;
  // The patch is the change from the text to the result.
  let from = 0,
    oldTo = text.length,
    newTo = out.length;
  while (from < oldTo && from < newTo && text[from] === out[from]) from++;
  while (oldTo > from && newTo > from && text[oldTo - 1] === out[newTo - 1]) {
    oldTo--;
    newTo--;
  }
  return { from, to: oldTo, insert: out.slice(from, newTo), expected: text.slice(from, oldTo) };
}

/**
 * How a written list marks its items and spaces them: `delimiter` keeps an
 * ordered marker's dot or closing parenthesis, `loose` puts a blank line
 * between items, `nested` one between an item's text and its nested list.
 * `numbering` says how an ordered list counts: "sequential" (1, 2, 3), "same"
 * (every item 1.), or "kept" when its numbers follow no rule, so each item
 * keeps its own.
 */
type ListStyle = {
  marker: string;
  delimiter: string;
  loose: boolean;
  nested: boolean;
  numbering: "sequential" | "same" | "kept";
};
const TIGHT: ListStyle = { marker: "-", delimiter: ".", loose: false, nested: false, numbering: "sequential" };
const LIST_MARKER = /^(?:[-+*]|\d{1,9}[.)])/;
const isList = (node: PMNode) =>
  node.type === fluidSchema.nodes.bullet_list ||
  node.type === fluidSchema.nodes.ordered_list;
const blankLine = (source: string) => /\n[ \t>]*\r?\n/.test(source);

/**
 * How `list`, a list in the source, writes items: with its bullet, spaced
 * like `gap` (the source between two of its items, by default its first
 * two), and with nested lists set off as its own are, else like its items.
 * What the source does not show comes from `fallback`.
 */
function listStyle(
  projection: FluidProjection,
  list: PMNode,
  fallback: ListStyle,
  gap?: string,
): ListStyle {
  const text = projection.text;
  const source = (node: PMNode) =>
    projection.mapping.nodes.find((entry) => entry.node === node);
  const first = source(list.firstChild!),
    second = list.childCount > 1 ? source(list.child(1)) : undefined;
  if (gap === undefined && first && second)
    gap = text.slice(first.to, second.from);
  const loose = gap === undefined ? fallback.loose : blankLine(gap);
  let nested: boolean | undefined;
  for (const item of list.content.content)
    for (let i = 1; i < item.childCount && nested === undefined; i++) {
      const before = source(item.child(i - 1)),
        after = source(item.child(i));
      // A gap Markdown requires says nothing about the author's spacing.
      if (isList(item.child(i)) && before && after && requiredGap(item, i) === null)
        nested = blankLine(text.slice(before.to, after.from));
    }
  const numbers = list.content.content.map((item) => {
    const entry = source(item);
    return entry ? Number(/^\d+/.exec(text.slice(entry.from))?.[0]) : NaN;
  });
  return {
    marker: (first && /^[-+*]/.exec(text.slice(first.from))?.[0]) || fallback.marker,
    delimiter: (first && /^\d+([.)])/.exec(text.slice(first.from))?.[1]) || fallback.delimiter,
    loose,
    nested: nested ?? loose,
    numbering:
      list.type !== fluidSchema.nodes.ordered_list
        ? fallback.numbering
        : numbers.every((number, i) => number === numbers[0] + i)
          ? "sequential"
          : numbers.every((number) => number === numbers[0])
            ? "same"
            : "kept",
  };
}

/** How a list an edit makes from the source from `from` to `to` is marked: as the first of its kind there. */
function listStyleAt(projection: FluidProjection, from = 0, to = 0): ListStyle {
  const source = (type: string) => {
    const list = projection.mapping.nodes.find((entry) => entry.node.type.name === type && entry.from >= from && entry.to <= to);
    return list ? projection.text.slice(list.from, list.to) : "";
  };
  return {
    ...TIGHT,
    marker: /^[-+*]/.exec(source("bullet_list"))?.[0] ?? "-",
    delimiter: /^\d+([.)])/.exec(source("ordered_list"))?.[1] ?? ".",
  };
}

/**
 * The marker item `index` of `list` is written with: the list's bullet, or
 * its number and delimiter. The first item of an ordered list carries the
 * list's start, as Markdown reads it; the others count on from it, or keep
 * the list's one number, or (in a list whose numbers follow no rule) the
 * number `source`, the item's source, already has.
 */
function itemMarker(
  list: PMNode,
  index: number,
  style: ListStyle,
  source?: string,
): string {
  if (list.type !== fluidSchema.nodes.ordered_list) return style.marker;
  const kept = source && /^(\d{1,9})[.)]/.exec(source)?.[1];
  const number =
    index === 0 || style.numbering === "same"
      ? list.attrs.order
      : style.numbering === "kept" && kept
        ? Number(kept)
        : list.attrs.order + index;
  return `${number}${style.delimiter}`;
}

/**
 * An item's source with `marker` in place of the one it starts with. Its
 * later lines move by the change in width, so its blocks stay in the item;
 * the space after the marker stays as written.
 */
function withMarker(source: string, marker: string): string {
  const old = LIST_MARKER.exec(source)?.[0];
  if (old === undefined || old === marker) return source;
  const delta = marker.length - old.length;
  return source
    .split("\n")
    .map((line, i) =>
      !i
        ? marker + line.slice(old.length)
        : delta > 0
          ? line && " ".repeat(delta) + line
          : line.slice(Math.min(-delta, /^ */.exec(line)![0].length)),
    )
    .join("\n");
}

/**
 * The gap Markdown requires before block `index` of list item `item`, or
 * null when it may be tight or loose. With no text on the marker's line, the
 * item's blocks start on the next line: a blank line there would end the
 * item. After text, a nested list whose first item is empty, or an ordered
 * one not starting at 1, cannot interrupt the paragraph (a bare "-" under it
 * would make it a heading), so a blank line goes before it. An item with only
 * spaces typed in it is empty to Markdown.
 */
function requiredGap(item: PMNode, index: number): string | null {
  const before = item.child(index - 1),
    child = item.child(index);
  if (before.type !== fluidSchema.nodes.paragraph) return null;
  const box = index === 1 && item.attrs.checked !== null;
  if (!before.content.size && !box) return index === 1 ? "\n" : null;
  if (!isList(child)) return null;
  const first = child.firstChild!;
  return (child.type === fluidSchema.nodes.ordered_list && child.attrs.order !== 1) ||
    (first.attrs.checked === null && first.firstChild?.type === fluidSchema.nodes.paragraph && first.firstChild.children.every(({ text, marks }) => !marks.length && /^[ \t]+$/.test(text ?? "")))
    ? "\n\n"
    : null;
}

/**
 * Backspace or Delete that joins items of an ordered list numbered 1, 2, 3
 * (written in place, as typing is): the changes to the numbers of the items
 * after the join, so they count on as they do after Enter (listItemsPatch).
 * None where a number would change width in an item of more than one line,
 * whose lines would have to move.
 */
function countingOn(projection: FluidProjection, from: number, to: number): SourcePatch[] {
  const $from = projection.doc.resolve(from),
    $to = projection.doc.resolve(to);
  const depth = $from.sharedDepth(to);
  const list = $from.node(depth);
  const removed = $to.index(depth) - $from.index(depth);
  if (
    list.type !== fluidSchema.nodes.ordered_list ||
    removed < 1 ||
    listStyle(projection, list, TIGHT).numbering !== "sequential"
  )
    return [];
  const patches: SourcePatch[] = [];
  for (let i = $to.index(depth) + 1; i < list.childCount; i++) {
    const entry = projection.mapping.nodes.find((candidate) => candidate.node === list.child(i));
    const digits = entry && /^\d{1,9}/.exec(projection.text.slice(entry.from))?.[0];
    if (!entry || !digits) return [];
    const number = String(list.attrs.order + i - removed);
    if (number.length !== digits.length && projection.text.slice(entry.from, entry.to).includes("\n")) return [];
    patches.push({ from: entry.from, to: entry.from + digits.length, insert: number, expected: digits });
  }
  return patches;
}

/** Source changes that do not overlap, as one. */
function joined(text: string, patches: readonly SourcePatch[]): SourcePatch {
  const sorted = [...patches].sort((a, b) => a.from - b.from);
  let insert = "";
  for (const [i, patch] of sorted.entries())
    insert += (i ? text.slice(sorted[i - 1].to, patch.from) : "") + patch.insert;
  const from = sorted[0].from,
    to = sorted.at(-1)!.to;
  return { from, to, insert, expected: text.slice(from, to) };
}

/**
 * Where block `node` of an edit's document is in the note's source: the
 * block itself, where the edit kept it, else an equal block the edit took
 * out of its place (one a step moved and so made again). A block still in
 * the edited document (`stays`) is not where another came from: an equal
 * list elsewhere in the note can be spaced or marked another way, which the
 * document does not show.
 */
function sourceOf(projection: FluidProjection, node: PMNode, stays: ReadonlySet<PMNode>): MappedNode | undefined {
  return (
    projection.mapping.nodes.find((entry) => entry.node === node) ??
    projection.mapping.nodes.find((entry) => !stays.has(entry.node) && entry.node.eq(node))
  );
}

/** Every block of `doc`, to tell the blocks an edit kept from those it moved (`sourceOf`). */
function blocksOf(doc: PMNode): Set<PMNode> {
  const blocks = new Set<PMNode>();
  doc.descendants((node) => {
    blocks.add(node);
    return !node.isTextblock;
  });
  return blocks;
}

/**
 * The line breaks between two blocks where the source has them side by side
 * (one right after the other in the same container), so an item's blocks
 * stay as close as they were written: "\n" or "\n\n".
 */
function sourceGap(projection: FluidProjection, before: PMNode, after: PMNode, stays: ReadonlySet<PMNode>): string | undefined {
  const above = sourceOf(projection, before, stays),
    below = sourceOf(projection, after, stays);
  if (!above || !below || above.to > below.from) return undefined;
  const gap = projection.text.slice(above.to, below.from);
  if (!/^[ \t]*\r?\n[\s>]*$/.test(gap)) return undefined;
  // Text taken out of a quote would go on the line of the text above it.
  const { paragraph } = fluidSchema.nodes;
  return blankLine(gap) || (before.type === paragraph && after.type === paragraph) ? "\n\n" : "\n";
}

/**
 * Whether block `after` can start on the line right after block `before`,
 * so an item's blocks need no blank line between them (which would make its
 * list loose): a paragraph after a heading or a closed code fence, and a
 * heading, a quote or a code fence after a paragraph. A paragraph after a
 * quote or a list would continue it, and an unclosed fence would take it in.
 */
function followsTightly(projection: FluidProjection, before: PMNode, after: PMNode): boolean {
  const { paragraph, heading, blockquote, object } = fluidSchema.nodes;
  // An island is known by its source: a block opening with a fence is a
  // code block, and one opening with "#" and a space is a heading.
  const source = (node: PMNode) => {
    if (node.type !== object) return "";
    return keptSource(projection, islandEntry(projection, node));
  };
  const atx = (node: PMNode) => node.type === heading || /^ {0,3}#{1,6}(?:[ \t]|$)/.test(source(node));
  const fence = (node: PMNode) => {
    const code = source(node);
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(code)?.[1];
    if (!open) return null;
    const close = /\n {0,3}(`+|~+)[ \t]*$/.exec(code)?.[1];
    return close?.[0] === open[0] && close.length >= open.length ? "closed" : "open";
  };
  if (after.type === paragraph) return atx(before) || fence(before) === "closed";
  return before.type === paragraph && (atx(after) || after.type === blockquote || fence(after) !== null);
}

/** One item of `list`: an unchanged item exactly as written, or its marker, box and blocks. */
function itemSource(
  list: PMNode,
  index: number,
  projection: FluidProjection,
  hint: Writing | undefined,
  style: ListStyle,
  stays: ReadonlySet<PMNode>,
): string {
  const item = list.child(index);
  const unchanged = sourceOf(projection, item, stays);
  // An unchanged item as written, with the marker of the list it is in now
  // (Tab or Shift+Tab moves items between lists).
  if (unchanged) {
    const source = keptSource(projection, unchanged);
    return withMarker(source, itemMarker(list, index, style, source));
  }
  const marker = `${itemMarker(list, index, style)} `;
  const box =
    item.attrs.checked === null ? "" : item.attrs.checked ? "[x] " : "[ ] ";
  let body = "",
    above = "";
  item.forEach((child, _, i) => {
    // Two blocks the source has side by side keep the line breaks between
    // them. In a tight list, a nested list can start on the line after the
    // item's text, except an ordered one not starting at 1, which cannot
    // interrupt a paragraph, and so can other blocks that may (`followsTightly`).
    if (i)
      body +=
        requiredGap(item, i) ??
        sourceGap(projection, item.child(i - 1), child, stays) ??
        (!style.nested &&
        (child.type === fluidSchema.nodes.bullet_list ||
          (child.type === fluidSchema.nodes.ordered_list && child.attrs.order === 1) ||
          followsTightly(projection, item.child(i - 1), child))
          ? "\n"
          : "\n\n");
    // A list on the marker's line ("- - a") is an island: a nested list right
    // after it would join it, so an edit gives that one another bullet.
    const beside = i && isList(child) && item.child(i - 1).type === fluidSchema.nodes.object ? markerOf(above) : "",
      own = beside && sourceOf(projection, child, stays);
    const avoid = beside && !(own && markerOf(projection.text.slice(own.from)) !== beside) ? [beside] : [];
    above = blockSource(child, projection, stays, true, hint, isList(child) ? { ...style, loose: style.nested } : style, avoid);
    body += above;
  });
  return body
    .split("\n")
    .map((line, i) =>
      i === 0 ? marker + box + line : line && " ".repeat(marker.length) + line,
    )
    .join("\n");
}

/** Serialize only a changed, parser-owned ordinary subtree. Exact unchanged
 * sibling subtrees are reused; this never serializes the document. `stays`:
 * the edited document's blocks (`sourceOf`). `avoid`: bullets or delimiters
 * a list may not use, those of a list of its kind beside it. */
function blockSource(
  node: PMNode,
  projection: FluidProjection,
  stays: ReadonlySet<PMNode>,
  reuse = true,
  hint?: Writing,
  style: ListStyle = TIGHT,
  avoid: readonly string[] = [],
): string {
  if (node.type === fluidSchema.nodes.object) {
    // An island with no copy for another place (its lines carry a quote's
    // markers) is written as its quote holds it. Its name is that source, so
    // one moved where its lines would change is refused by the check.
    return keptSource(projection, islandEntry(projection, node));
  }
  const old = reuse && !avoid.length && !(hint?.afresh && node.isTextblock) ? sourceOf(projection, node, stays) : undefined;
  if (old) return keptSource(projection, old);
  // Markdown drops spaces and tabs at the start of a paragraph or heading, so
  // they are not written (the editor takes the document without them).
  const text = (content = node.content) => {
    const delimiters: Delimiter[] = [];
    const written = inlineSource(content, projection.format, [], [], projection, hint, delimiters, hint?.afresh);
    const source = hint?.afresh ? flanked("", { from: 0, to: 0, insert: written, expected: "" }, delimiters).insert : written;
    return source.replace(/^[ \t]+/, "");
  };
  switch (node.type.name) {
    case "paragraph":
      // Spaces right before a line break, and a break with no text before it, which would make a blank line (`holdingSpace`, `holdingBreak`).
      return text().replace(/[ \t]+(?=\n)|(?<=^|\n)\n+/g, references);
    case "heading": {
      // On one line, where a last "#" after a space would close it.
      const line = heldBreaks(fluidSchema.node("doc", null, [node])).doc.firstChild!;
      return "#".repeat(node.attrs.level) + " " + text(line.content).replace(/(?<=^|[ \t])#+(?=[ \t]*$)/, "\\$&");
    }
    case "horizontal_rule":
      return "---";
    case "blockquote":
      return quotedBlocks(node, projection, stays, hint, style)
        .join("\n\n")
        .split("\n")
        .map((line, _, lines) => (line || lines.length === 1 ? "> " + line : ">"))
        .join("\n");
    case "bullet_list":
    case "ordered_list": {
      // Spaced like the list its first kept item comes from.
      const kept = node.content.content
        .map((item) => sourceOf(projection, item, stays))
        .find(Boolean);
      const original =
        kept &&
        projection.mapping.nodes.find(
          (entry) => isList(entry.node) && entry.node.content.content.includes(kept.node),
        );
      const spaced = original ? listStyle(projection, original.node, style) : style;
      // A bullet or a number typed at the start of a line (`hint`) marks the
      // list it makes, whose items are all new; other lists keep their own.
      const made = !node.content.content.some((item) => projection.mapping.nodes.some((entry) => entry.node === item));
      const typed = made && hint?.marker;
      const numbered = node.type === fluidSchema.nodes.ordered_list;
      const marker = typed && typed !== ")" && !numbered ? typed : spaced.marker;
      const delimiter = typed === ")" && numbered ? typed : spaced.delimiter;
      // Beside a list of its kind, another bullet or delimiter keeps the two apart.
      const own = {
        ...spaced,
        marker: avoid.includes(marker)
          ? (["-", "*", "+"].find((bullet) => !avoid.includes(bullet)) ?? marker)
          : marker,
        delimiter: avoid.includes(delimiter)
          ? ([".", ")"].find((other) => !avoid.includes(other)) ?? delimiter)
          : delimiter,
      };
      /** What is between item `index` and the one before it: as it was, for two that were side by side in one list, or in one inside it. */
      const gap = (index: number) => {
        const [above, below] = [node.child(index - 1), node.child(index)].map((item) => sourceOf(projection, item, stays));
        const $above = above && projection.doc.resolve(above.pos);
        const kept = $above && below && isList($above.node($above.sharedDepth(below.pos))) && sourceGap(projection, above.node, below.node, stays);
        return kept || (own.loose ? "\n\n" : "\n");
      };
      let source = "";
      node.forEach((_, __, index) => {
        source += (index ? gap(index) : "") + itemSource(node, index, projection, hint, own, stays);
      });
      return source;
    }
    default:
      throw new Error("Unsupported structural serialization");
  }
}

/** The source of each block of `quote`, without the quote's own marks. */
function quotedBlocks(quote: PMNode, projection: FluidProjection, stays: ReadonlySet<PMNode>, hint?: Writing, style: ListStyle = TIGHT): string[] {
  const parts: string[] = [];
  const written = (child: PMNode) => {
    const entry = sourceOf(projection, child, stays);
    return entry && markerOf(projection.text.slice(entry.from));
  };
  /** The nearest block with text beside child `index` when it is a list of the same kind: its place. */
  const beside = (index: number, side: -1 | 1) => {
    let at = index + side;
    while (at >= 0 && at < quote.childCount && isBlank(quote.child(at))) at += side;
    return isList(quote.child(index)) && quote.maybeChild(at)?.type === quote.child(index).type ? at : null;
  };
  quote.forEach((child, _, index) => {
    // As between top-level blocks (`blockSources`): two lists of a kind stay two.
    const above = beside(index, -1),
      below = beside(index, 1);
    const avoid = [above === null ? undefined : markerOf(parts[above]), below === null ? undefined : written(quote.child(below))].filter((marker) => marker !== undefined);
    const own = written(child);
    parts.push(blockSource(child, projection, stays, true, hint, style, own !== undefined && !avoid.includes(own) ? [] : avoid));
  });
  return parts;
}

/** `source` with `prefix`, its container's own (indentation, quote marks), before each line after its first. */
const prefixed = (source: string, prefix: string) =>
  source
    .split("\n")
    .map((line, i) => (!i ? line : line ? prefix + line : prefix.trimEnd()))
    .join("\n");

/** What a block from `from` has before it on its line, as its later lines have it. A byte order mark takes no column. */
const containerPrefix = (text: string, from: number) => linePrefix(text, from).replace(/^\ufeff/, "");

/** The one block of `before` that `after` has another version of, when both hold blocks themselves: its place. */
function onlyChange(before: PMNode, after: PMNode): number | null {
  if (before.childCount !== after.childCount) return null;
  const changed = before.content.content.flatMap((child, i) => (child.eq(after.child(i)) ? [] : [i]));
  const child = changed.length === 1 ? before.child(changed[0]) : null;
  return child && !child.isTextblock && !child.isLeaf && child.sameMarkup(after.child(changed[0])) ? changed[0] : null;
}

/**
 * An edit inside a quote writes only the blocks it changed there, or the items
 * of a list in it (`listItemsPatch`), so the rest of the quote keeps its source
 * exactly. Null for any other edit, for one with empty paragraphs, which are
 * blank lines, and where the source has more between the blocks than the quote
 * shows.
 */
function quotePatch(projection: FluidProjection, next: PMNode, hint?: Writing): SourcePatch | null {
  // Down to the innermost quote that holds the whole change.
  let quote: PMNode | undefined,
    changed: PMNode | undefined;
  for (let before = projection.doc, after = next, at = onlyChange(before, after); at !== null; at = onlyChange(before, after)) {
    before = before.child(at);
    after = after.child(at);
    if (before.type === fluidSchema.nodes.blockquote) [quote, changed] = [before, after];
  }
  if (!quote || !changed) return null;
  let first = 0,
    oldEnd = quote.childCount,
    newEnd = changed.childCount;
  while (first < oldEnd && first < newEnd && quote.child(first).eq(changed.child(first))) first++;
  while (oldEnd > first && newEnd > first && quote.child(oldEnd - 1).eq(changed.child(newEnd - 1))) {
    oldEnd--;
    newEnd--;
  }
  if (first === oldEnd && first === newEnd) return null;
  const stays = blocksOf(next);
  const before = quote.maybeChild(first),
    after = changed.maybeChild(first);
  if (oldEnd === first + 1 && newEnd === first + 1 && isList(before!) && before!.sameMarkup(after!)) {
    const patch = listItemsPatch(projection, before!, after!, stays, hint);
    if (patch) return patch;
  }
  // The change with the blocks beside it.
  if ([...quote.content.content.slice(Math.max(0, first - 1), oldEnd + 1), ...changed.content.content.slice(first, newEnd)].some(isBlank)) return null;
  const blocks = quote.content.content.map((child) => projection.mapping.nodes.find((entry) => entry.node === child)!);
  if (blocks.some((block) => !block)) return null;
  const { text } = projection;
  /** What is between each block and the next. */
  const gaps = blocks.slice(1).map((block, i) => text.slice(blocks[i].to, block.from));
  if (gaps.slice(Math.max(0, first - 1), oldEnd).some((gap) => !/^[\s>]*$/.test(gap))) return null;
  const above = first > 0 ? blocks[first - 1] : undefined,
    below = oldEnd < blocks.length ? blocks[oldEnd] : undefined,
    own = blocks.slice(first, oldEnd);
  const prefix = containerPrefix(text, blocks[0].from);
  // One blank line, written as the nearest one in the quote is.
  const gap = [...gaps.slice(0, first).reverse(), ...gaps.slice(first)].find((source) => /^[ \t]*\r?\n[ \t>]*\r?\n[ \t>]*$/.test(source)) ?? `\n${prefix.trimEnd()}\n${prefix}`;
  const insert = quotedBlocks(changed, projection, stays, hint, listStyleAt(projection, own[0]?.from, own.at(-1)?.to))
    .slice(first, newEnd)
    .map((source) => prefixed(source, prefix))
    .join(gap);
  const patch = (from: number, to: number, insert: string) => ({ from, to, insert, expected: text.slice(from, to) });
  if (!own.length) return above ? patch(above.to, above.to, gap + insert) : patch(below!.from, below!.from, insert + gap);
  if (insert) return patch(own[0].from, own.at(-1)!.to, insert);
  // Blocks taken out take a gap with them.
  if (above) return patch(above.to, own.at(-1)!.to, "");
  return below ? patch(own[0].from, below.from, "") : null;
}

/**
 * An edit inside a list (Enter, Tab, Shift+Tab, joining items) writes only
 * the items it changed, in the innermost list holding them. The rest of the
 * list keeps its source exactly, and new items are spaced like their
 * neighbours, so a list with blank lines between its items keeps them and a
 * list without stays without. A changed item still cannot contain a
 * protected object. Null when the list's source cannot say where items go
 * (an item without a source range, or other source between items).
 */
function listItemsPatch(
  projection: FluidProjection,
  previous: PMNode,
  next: PMNode,
  stays: ReadonlySet<PMNode>,
  hint?: Writing,
): SourcePatch | null {
  const text = projection.text;
  let context = TIGHT;
  for (;;) {
    let first = 0,
      oldLast = previous.childCount,
      newLast = next.childCount;
    while (
      first < oldLast &&
      first < newLast &&
      previous.child(first).eq(next.child(first))
    )
      first++;
    while (
      oldLast > first &&
      newLast > first &&
      previous.child(oldLast - 1).eq(next.child(newLast - 1))
    ) {
      oldLast--;
      newLast--;
    }
    if (first === oldLast && first === newLast) return null;
    // One item changed only in its nested list: the edit is in that list.
    if (oldLast === first + 1 && newLast === first + 1) {
      const before = previous.child(first),
        after = next.child(first);
      let changed = -1;
      if (before.sameMarkup(after) && before.childCount === after.childCount)
        before.forEach((child, _, i) => {
          if (!child.eq(after.child(i))) changed = changed === -1 ? i : -2;
        });
      const gap = () => {
        const above = projection.mapping.nodes.find((entry) => entry.node === before.child(changed - 1)),
          list = projection.mapping.nodes.find((entry) => entry.node === before.child(changed));
        return above && list ? text.slice(above.to, list.from) : "";
      };
      if (
        changed >= 0 &&
        isList(before.child(changed)) &&
        before.child(changed).sameMarkup(after.child(changed)) &&
        (requiredGap(after, changed) !== "\n\n" || blankLine(gap()))
      ) {
        const parent = listStyle(projection, previous, context);
        context = { ...parent, loose: parent.nested };
        previous = before.child(changed);
        next = after.child(changed);
        continue;
      }
    }
    const items: MappedNode[] = [];
    for (const item of previous.content.content) {
      const mapped = projection.mapping.nodes.find((entry) => entry.node === item);
      if (!mapped) return null;
      items.push(mapped);
    }
    const gaps = items
      .slice(1)
      .map((item, i) => text.slice(items[i].to, item.from));
    // A nested list's lines start at its column ("- - a" opens one on its
    // parent's line, so the column is spaces), after the marks of its quote.
    const indent = containerPrefix(text, items[0].from);
    if (gaps.some((gap) => !(indent.includes(">") ? /^[\s>]*$/ : /^\s*$/).test(gap))) return null;
    // New items are spaced like the items next to the edit.
    const near: string | undefined =
      gaps[Math.min(Math.max(first - (oldLast > first ? 0 : 1), 0), gaps.length - 1)];
    const style = listStyle(projection, previous, context, near);
    const gap = near ?? `${style.loose ? `\n${indent.trimEnd()}` : ""}\n${indent}`;
    // In a list numbered 1, 2, 3, the items after the change count on: each
    // is written again on its own, changing only its number (and the indent
    // of its later lines when the number's width changes), so the gaps
    // between them, and the indent of its own line, stay as written.
    const counted: SourcePatch[] = [];
    if (next.type === fluidSchema.nodes.ordered_list && style.numbering === "sequential")
      for (let i = newLast; i < next.childCount; i++) {
        const entry = items[i - newLast + oldLast];
        if (Number(/^\d+/.exec(text.slice(entry.from))?.[0]) === next.attrs.order + i) continue;
        counted.push({
          from: entry.from,
          to: entry.to,
          insert: prefixed(itemSource(next, i, projection, hint, style, stays), containerPrefix(text, entry.from)),
          expected: text.slice(entry.from, entry.to),
        });
      }
    const written: string[] = [];
    for (let i = first; i < newLast; i++) {
      written.push(prefixed(itemSource(next, i, projection, hint, style, stays), indent));
    }
    let insert = written.join(gap),
      from: number,
      to: number;
    if (oldLast > first) {
      from = items[first].from;
      to = items[oldLast - 1].to;
      // Removed items take a gap with them.
      if (!written.length) {
        if (first > 0) from = items[first - 1].to;
        else if (oldLast < items.length) to = items[oldLast].from;
        else return null;
      }
    } else if (first > 0) {
      from = to = items[first - 1].to;
      insert = gap + insert;
    } else {
      from = to = items[0].from;
      insert += gap;
    }
    return joined(text, [{ from, to, insert, expected: text.slice(from, to) }, ...counted]);
  }
}

/**
 * The source of a block of the note's own. MDX reads a line that starts with
 * "import " or "export " as code, unless a space comes before it.
 */
export const plainStart = (source: string, format: DocumentFormat) => (format === "mdx" ? source.replace(/^(?=(?:import|export) )/, " ") : source);

/** The source of a note's first block. A divider there is "***": "---" opens frontmatter, which hides the note up to the next "---". */
const opening = (source: string) => source.replace(/^---$/, "***");

/** The marker a list's source starts with: its bullet, or its delimiter. */
const markerOf = (source: string) => {
  const marker = LIST_MARKER.exec(source)?.[0] ?? "";
  return /^\d/.test(marker) ? marker.slice(-1) : marker;
};

/** An empty paragraph: blank lines in the source. */
const isBlank = (node: PMNode) => node.type === fluidSchema.nodes.paragraph && !node.content.size;

/**
 * The source of each of the blocks `content` that an edit (making `next`)
 * puts in place of top-level blocks `first` to `end` of the note.
 */
function blockSources(
  projection: FluidProjection,
  next: PMNode,
  content: Fragment,
  first: number,
  end: number,
  style: ListStyle,
  hint?: Writing,
): string[] {
  const stays = blocksOf(next);
  const chunks: string[] = [];
  content.forEach((node, _, index) => {
    // A list beside one of its kind, with only empty paragraphs between,
    // would join it: Enter on an empty middle item leaves two lists.
    const avoid: string[] = [];
    if (isList(node)) {
      let j = index - 1;
      while (j >= 0 && isBlank(content.child(j))) j--;
      if (j >= 0) {
        if (content.child(j).type === node.type) avoid.push(markerOf(chunks[j]));
      } else {
        let root = first - 1;
        while (root >= 0 && isBlank(projection.doc.child(root))) root--;
        if (root >= 0 && projection.doc.child(root).type === node.type)
          avoid.push(markerOf(projection.text.slice(projection.mapping.roots[root].from)));
      }
      let k = index + 1;
      while (k < content.childCount && isBlank(content.child(k))) k++;
      if (k === content.childCount) {
        let root = end;
        while (root < projection.doc.childCount && isBlank(projection.doc.child(root))) root++;
        if (root < projection.doc.childCount && projection.doc.child(root).type === node.type)
          avoid.push(markerOf(projection.text.slice(projection.mapping.roots[root].from)));
      }
    }
    const source = blockSource(node, projection, stays, true, hint, style, avoid);
    chunks.push(node.type === fluidSchema.nodes.paragraph ? plainStart(source, projection.format) : source);
  });
  return chunks;
}

/**
 * The top-level blocks a step changed, written again. `separate` puts a
 * blank line between them and a block on the line next to them, where the
 * change would otherwise run into it (a paragraph would continue the list
 * before it, a bare "-" would underline the paragraph before it): null when
 * there is no such block.
 */
export function structuralPatch(
  projection: FluidProjection,
  next: PMNode,
  hint?: Writing,
  separate = false,
): SourcePatch | null {
  let prefix = 0;
  while (
    prefix < projection.doc.childCount &&
    prefix < next.childCount &&
    projection.doc.child(prefix).eq(next.child(prefix))
  )
    prefix++;
  let oldEnd = projection.doc.childCount,
    newEnd = next.childCount;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    projection.doc.child(oldEnd - 1).eq(next.child(newEnd - 1))
  ) {
    oldEnd--;
    newEnd--;
  }
  // Text between two lists of one kind that is gone but for its line: Markdown
  // reads one list over blank lines, so the list below is written again, and
  // gets another marker (`blockSources`).
  if (newEnd > prefix && next.content.content.slice(prefix, newEnd).every(isBlank)) {
    const below = next.content.content.findIndex((node, index) => index >= newEnd && !isBlank(node)),
      above = next.content.content.slice(0, prefix).findLast((node) => !isBlank(node));
    if (below > 0 && above && isList(above) && next.child(below).type === above.type) {
      oldEnd += below + 1 - newEnd;
      newEnd = below + 1;
    }
  }
  const affected = projection.mapping.roots.slice(prefix, oldEnd);
  const content = Fragment.fromArray(next.content.content.slice(prefix, newEnd));
  if (!affected.length) {
    if (separate || !content.childCount) return null;
    if (content.childCount === 1 && isBlank(content.firstChild!)) return blankParagraphPatch(projection, prefix);
    return insertedBlocksPatch(projection, prefix, blockSources(projection, next, content, prefix, oldEnd, TIGHT, hint));
  }
  const style = listStyleAt(projection, affected[0].from, affected.at(-1)!.to);
  const stays = blocksOf(next);
  const previous = affected[0].node,
    replacement = content.firstChild;
  if (
    !separate &&
    affected.length === 1 &&
    content.childCount === 1 &&
    replacement &&
    isList(previous) &&
    previous.sameMarkup(replacement)
  ) {
    const patch = listItemsPatch(projection, previous, replacement, stays, hint);
    if (patch) return patch;
  }
  assertRenderedBetween(projection, affected[0].pos, affected.at(-1)!.end);
  const chunks = blockSources(projection, next, content, prefix, oldEnd, style, hint);
  if (!projection.text.slice(0, affected[0].from).trim()) chunks[0] = opening(chunks[0]);
  const top = isBlank(affected[0].node) && content.firstChild && !isBlank(content.firstChild) ? blankTop(projection.text, affected[0].from) : null;
  const from = top?.from ?? affected[0].from,
    to = Math.max(affected.at(-1)!.to, top?.to ?? 0);
  // The space `plainStart` puts first is not put there again.
  if (/(?:^|\n) +$/.test(projection.text.slice(0, from))) chunks[0] = chunks[0].replace(/^ (?=(?:import|export) )/, "");
  let insert = chunks.join("\n\n");
  const breaks = (space: string) => space.split("\n").length - 1;
  const before = breaks(/\s*$/.exec(projection.text.slice(0, from))![0]),
    after = breaks(/^\s*/.exec(projection.text.slice(to))![0]),
    following = oldEnd < projection.doc.childCount;
  const first = content.firstChild,
    last = content.lastChild;
  // In a note that shows nothing yet, its frontmatter, exports or definitions
  // may be right above.
  if (!prefix && isBlank(previous) && first && !isBlank(first) && projection.text.slice(0, from).trim())
    insert = "\n".repeat(Math.max(0, 2 - before)) + insert;
  // An empty paragraph is blank lines, four line breaks between blocks
  // (blankParagraphPatch): at the start of the change, or at its end before
  // a block, the source around it gives the rest.
  if (content.childCount > 1 && isBlank(first!))
    insert = "\n".repeat(Math.max(0, 2 - before)) + insert;
  if (content.childCount > 1 && isBlank(last!) && following)
    insert += "\n".repeat(Math.max(0, 2 - after));
  if (separate) {
    const lead = !!first && prefix > 0 && before === 1 && !isBlank(first),
      trail = !!last && following && after === 1 && !isBlank(last);
    if (!lead && !trail) return null;
    insert = (lead ? "\n" : "") + insert + (trail ? "\n" : "");
  }
  return {
    from,
    to,
    insert: insert + (top?.end ?? ""),
    expected: projection.text.slice(from, to),
  };
}

/**
 * What a note's first text takes the place of when it goes in an empty line
 * at `at` with nothing above: the blank lines there, and in a note with
 * nothing else in it all of them, but for the last line's end (`end`).
 */
function blankTop(text: string, at: number): { from: number; to: number; end: string } | null {
  const from = text.startsWith("\ufeff") ? 1 : 0;
  if (text.slice(from, at).trim()) return null;
  return text.slice(at).trim() ? { from, to: at, end: "" } : { from, to: text.length, end: text.includes("\n") ? "\n" : "" };
}

/**
 * An empty paragraph added before top-level block `index` of the note, or
 * after the last: Enter at the start of a heading or of the note's first
 * paragraph, or on a selected table. Markdown has no empty paragraph, so it
 * is blank lines, as Enter at the end of a paragraph writes it: four line
 * breaks before the next block (a gap, which projects as an empty paragraph),
 * or two at the end of the note, and a third where it ends in one: that stays
 * its last once something is typed.
 */
function blankParagraphPatch(projection: FluidProjection, index: number): SourcePatch {
  const following = projection.mapping.roots[index];
  const at = following ? following.from : projection.text.length;
  const blank = /\s*$/.exec(projection.text.slice(0, at))![0];
  const breaks = blank.split("\n").length - 1;
  const insert = "\n".repeat(Math.max(0, (following ? 4 : breaks ? 3 : 2) - breaks));
  return { from: at, to: at, insert, expected: "" };
}

/**
 * Blocks added before top-level block `index` of the note, or after the
 * last: the line a click opened, with the text typed or pasted in it
 * (fluidEditor.ts). Only the blank lines Markdown needs around them are
 * added, and the note's last line break stays its last.
 */
function insertedBlocksPatch(projection: FluidProjection, index: number, sources: readonly string[]): SourcePatch {
  const { text } = projection;
  const following = projection.mapping.roots[index];
  // After the last block, the spaces at its end too, and after source under it the note does not show.
  const end = text.trimEnd().length;
  const at = following ? following.from : end && end + /^[ \t]*/.exec(text.slice(end))![0].length;
  const before = text.slice(0, at);
  const breaks = /\s*$/.exec(before)![0].split("\n").length - 1;
  const lead = before.trim() ? "\n".repeat(Math.max(0, 2 - breaks)) : "";
  const [first, ...rest] = sources;
  const insert = [before.trim() ? first : opening(first), ...rest].join("\n\n");
  return { from: at, to: at, insert: lead + insert + (following ? "\n\n" : ""), expected: "" };
}

/**
 * The blank lines between two blocks written again, for a change among the
 * note's empty paragraphs that its exact patch cannot write: text typed in
 * one, one made a heading or a list, or one or a block beside one taken out.
 * The note shows at most one empty paragraph between two blocks and two at
 * its end, however many blank lines the source has, so the change can leave
 * more of them than it shows. Only white space, and the source of blocks
 * taken out, is replaced: null when any other source would be. What the note
 * does not show above or below them (frontmatter, an export) is as a block
 * there.
 */
function blankLinesPatch(projection: FluidProjection, next: PMNode, hint?: Writing): SourcePatch | null {
  const { doc, text, mapping } = projection;
  let first = 0,
    oldEnd = doc.childCount,
    newEnd = next.childCount;
  while (first < oldEnd && first < newEnd && doc.child(first).eq(next.child(first))) first++;
  while (oldEnd > first && newEnd > first && doc.child(oldEnd - 1).eq(next.child(newEnd - 1))) {
    oldEnd--;
    newEnd--;
  }
  // The whole run of empty paragraphs around the change.
  while (first > 0 && isBlank(doc.child(first - 1))) first--;
  while (oldEnd < doc.childCount && isBlank(doc.child(oldEnd))) {
    oldEnd++;
    newEnd++;
  }
  const before = doc.content.content.slice(first, oldEnd),
    after = next.content.content.slice(first, newEnd);
  if (!before.every(isBlank) && !after.every(isBlank)) return null;
  let from = first ? mapping.roots[first - 1].to : text.startsWith("\ufeff") ? 1 : 0,
    to = oldEnd < doc.childCount ? mapping.roots[oldEnd].from : text.length;
  const above = text.slice(from, first < oldEnd ? mapping.roots[first].from : from).trimEnd(),
    under = text.slice(first < oldEnd ? mapping.roots[oldEnd - 1].to : to, to).trimStart();
  from += above.length;
  to -= under.length;
  const preceding = first > 0 || above !== "",
    following = oldEnd < doc.childCount || under !== "";
  let at = from;
  for (const root of [...mapping.roots.slice(first, oldEnd), { from: to, to }]) {
    if (text.slice(at, root.from).trim()) return null;
    at = root.to;
  }
  const lines = blockSources(projection, next, Fragment.fromArray(after), first, oldEnd, TIGHT, hint);
  // Before the first block, an empty paragraph is four line breaks.
  const lead = preceding || lines[0] === "" ? "\n\n" : "";
  const insert = lines.length
    ? lead + lines.join("\n\n") + (following ? "\n\n" : "")
    : preceding && following
      ? "\n\n"
      : !following && text.endsWith("\n")
        ? "\n"
        : "";
  return { from, to, insert, expected: text.slice(from, to) };
}

/** A heading shortcut changes only a source prefix. Keep inline islands as
 * exact source bytes, and require every projected child (including each atom's
 * identity, order and marks) to remain unchanged before bypassing range guards.
 * Multiline/nested rewrites still use the ordinary protected structural path. */
function protectedHeadingPatch(
  projection: FluidProjection,
  next: PMNode,
): SourcePatch | null {
  if (projection.doc.childCount !== next.childCount) return null;
  let changed = -1;
  for (let i = 0; i < next.childCount; i++) {
    if (projection.doc.child(i).eq(next.child(i))) continue;
    if (changed !== -1) return null;
    changed = i;
  }
  if (changed === -1) return null;
  const previous = projection.doc.child(changed), replacement = next.child(changed);
  const level: unknown = replacement.attrs.level;
  if (
    previous.type !== fluidSchema.nodes.paragraph ||
    replacement.type !== fluidSchema.nodes.heading ||
    typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6 ||
    !previous.content.eq(replacement.content) ||
    !Mark.sameSet(previous.marks, replacement.marks) ||
    !previous.content.content.some(node => node.type === fluidSchema.nodes.inline_object)
  ) return null;
  const root = projection.mapping.roots[changed];
  if (!root || !root.node.eq(previous) || /[\r\n]/.test(projection.text.slice(root.from, root.to))) return null;
  return { from: root.from, to: root.from, insert: "#".repeat(level) + " ", expected: "" };
}

/**
 * Ticking a task item's box changes only the character inside it, and giving
 * an item a box (typing `[ ] ` at its start) writes one before its text, so
 * the rest of the item stays as written. Null for any other change at `pos`.
 */
function taskBoxPatch(
  projection: FluidProjection,
  next: PMNode,
  pos: number,
): SourcePatch | null {
  const before = projection.doc.nodeAt(pos),
    after = next.nodeAt(pos);
  if (
    before?.type !== fluidSchema.nodes.list_item ||
    after?.type !== before.type ||
    !before.content.eq(after.content) ||
    typeof after.attrs.checked !== "boolean" ||
    before.attrs.checked === after.attrs.checked
  )
    return null;
  const find = (node: PMNode | null, at: number) =>
    projection.mapping.nodes.find((entry) => entry.pos === at && entry.node === node);
  if (before.attrs.checked === null) {
    const first = find(before.firstChild, pos + 1);
    if (!first) return null;
    const insert = after.attrs.checked ? "[x] " : "[ ] ";
    return { from: first.from, to: first.from, insert, expected: "" };
  }
  const item = find(before, pos);
  const box = item && TASK_BOX.exec(projection.text.slice(item.from, item.to));
  if (!item || !box) return null;
  const at = item.from + box[0].length - 2;
  return {
    from: at,
    to: at + 1,
    insert: after.attrs.checked ? "x" : " ",
    expected: projection.text.slice(at, at + 1),
  };
}

/** The line end a note is written with: its first one. */
const lineEnd = (text: string) => /\r\n|\n|\r/.exec(text)?.[0] ?? "\n";
/** `source` with the line ends `text`, the note it goes in, is written with. */
export const withLineEnds = (source: string, text: string) => {
  const end = lineEnd(text);
  return end === "\n" ? source : source.replace(/\r\n|\n|\r/g, end);
};

/**
 * Where the source of a typed line, `root`, starts for the block that takes its
 * place. A new line at the end of a note that ends with a line break is written
 * after three of them. Beside a block the third shows as an empty line, so it
 * goes, unless an empty line already shows there.
 */
function blockStart({ doc, text }: FluidProjection, root: MappedNode): number {
  const above = doc.resolve(root.pos).nodeBefore;
  const third = /(?:\r\n|\n|\r(?!\n)){2}(\r\n|\n|\r)$/.exec(text.slice(0, root.from))?.[1] ?? "";
  return root.from - (above && !isBlank(above) ? third.length : 0);
}

/**
 * A top-level paragraph that is only a typed code fence opening (```js)
 * becomes an empty code block: its source is replaced by the fence, and
 * `focus` is the offset inside it, where the code goes. Null for any other
 * node at `pos`.
 */
export function codeFenceFromParagraph(
  projection: FluidProjection,
  pos: number,
): { patch: SourcePatch; focus: number } | null {
  const root = projection.mapping.roots.find((entry) => entry.pos === pos);
  const opener = root ? codeFenceOpener(root.node) : null;
  if (!root || !opener) return null;
  const from = blockStart(projection, root);
  const open = opener.ticks + opener.info + lineEnd(projection.text);
  return {
    patch: { from, to: root.to, insert: open + opener.ticks, expected: projection.text.slice(from, root.to) },
    focus: from + open.length,
  };
}

/**
 * A top-level paragraph that is only a typed component (`<Drawing flow`)
 * becomes the block it names: its source is replaced by `markup`, and `focus`
 * is the offset of the empty line after it, where writing goes on. `typed` is
 * where the typed text ended, for undo. Null for any other node at `pos`.
 */
export function componentFromParagraph(
  projection: FluidProjection,
  pos: number,
  markup: string,
): { patch: SourcePatch; focus: number; typed: number } | null {
  const root = projection.mapping.roots.find((entry) => entry.pos === pos);
  if (!root || !typedComponent(root.node)) return null;
  const { text } = projection;
  const newline = lineEnd(text);
  const from = blockStart(projection, root);
  const block = withLineEnds(markup, text);
  // Then the caret's empty line, in place of the blank lines there: two line
  // breaks at the end of the note, or four, which show it before another
  // block and also show the two empty lines a note can end with. With any
  // other number beside a block, text typed there could not be written.
  const [tail] = /^(?:[ \t]*(?:\r\n|\n|\r))*/.exec(text.slice(root.to))!;
  const to = root.to + tail.length;
  const last = !text.slice(to).trim() && tail.split("\n").length <= 4;
  return {
    patch: { from, to, insert: block + newline.repeat(last ? 2 : 4), expected: text.slice(from, to) },
    focus: from + block.length + 2 * newline.length,
    typed: root.to,
  };
}

const stepShape = z.looseObject({
  stepType: z.enum(["replace", "replaceAround", "addMark", "removeMark"]),
  from: z.int().check(z.nonnegative()),
  to: z.int().check(z.nonnegative()),
});
/** Zod's English messages, which a refused step's error shows (zod/mini has none of its own). */
/** What makes `after` of `before`, as one change, or none when they are the same. */
export function changeOf(before: string, after: string): SourcePatch[] {
  let from = 0,
    oldTo = before.length,
    newTo = after.length;
  while (from < oldTo && from < newTo && before[from] === after[from]) from++;
  while (oldTo > from && newTo > from && before[oldTo - 1] === after[newTo - 1]) {
    oldTo--;
    newTo--;
  }
  return from === oldTo && from === newTo ? [] : [{ from, to: oldTo, insert: after.slice(from, newTo), expected: before.slice(from, oldTo) }];
}

/**
 * `step`, and when it is a delete that leaves spaces at the start of a line,
 * with those spaces: Markdown drops them there, or in formatting has them only
 * as references (`&#32;`). Code keeps them.
 */
function withOpeningSpaces(doc: PMNode, step: Step): Step {
  if (!(step instanceof ReplaceStep) || step.slice.size || step.from === step.to || step.to > doc.content.size || takesIslands(doc, step)) return step;
  const left = step.apply(doc).doc, spaces = left && openingSpaces(left, step.from);
  if (!spaces || spaces.content.some((node) => fluidSchema.marks.code.isInSet(node.marks))) return step;
  return new ReplaceStep(step.from, step.to + spaces.size, step.slice);
}

const english = { error: en().localeError };
/**
 * The editor's steps as one change of the note's source. Each step is written
 * the first way whose source reads back as exactly the document the step made,
 * so every edit Markdown can hold is written as it always was. When none does,
 * the step's nearest form is taken: a way whose document differs from the
 * step's only by whitespace Markdown cannot hold (nearestForm.ts), or no
 * change at all when that is all the step did (a space typed at the start of a
 * paragraph). `nearest` then says where a position in the editor's document
 * is in the one the source makes, which the editor takes in place of its own;
 * it is null when the two are the same.
 */
export async function prepareFluidTransaction(
  snapshot: DocumentSnapshot,
  projection: FluidProjection,
  steps: readonly unknown[],
  syntaxHint?: FluidSyntaxHint,
  project: typeof projectFluidSource = projectFluidSource,
): Promise<{
  patches: SourcePatch[];
  text: string;
  projection: FluidProjection;
  nearest: ((pos: number) => number) | null;
}> {
  const typed =
    syntaxHint === undefined
      ? {}
      : z
          .union([
            z.strictObject({ delimiter: z.enum(["*", "_", "**", "__"]) }),
            z.strictObject({ marker: z.enum(["-", "*", "+", ")"]) }),
          ])
          .parse(syntaxHint, english);
  if (
    snapshot.text !== projection.text ||
    snapshot.format !== projection.format
  )
    throw new Error("Stale source projection");
  if (!steps.length || steps.length > 256)
    throw new Error("Invalid transaction batch size");
  // The steps as the editor made them, one after another from the document shown.
  const proposed = steps.map((json) =>
    Step.fromJSON(fluidSchema, stepShape.parse(json, english)),
  );
  // The steps still to write, made on `candidate.doc`: the editor's own until
  // one is taken in its nearest form, then redone on that.
  let queue = [...proposed];
  let candidate = projection;
  let nearest = false;
  for (let index = 0, count = 1; index < queue.length; index += count) {
    const asked = queue[index];
    const step = (queue[index] = withOpeningSpaces(candidate.doc, asked));
    // Each text this step's attempts wrote, projected once. The format and the
    // component environment stay the same through the transaction, so the text
    // decides it. Kept for one step only: a transaction can have hundreds of
    // steps, and each projection holds the whole note.
    const projections = new Map<string, Promise<FluidProjection>>();
    const format = formatChange(candidate.doc, queue, index);
    count = format?.count ?? 1;
    const { from, to } = format ?? (step as unknown as { from: number; to: number });
    if (from > to || to > candidate.doc.content.size)
      throw new Error("Invalid projection step range");
    let result = queue[index].apply(candidate.doc);
    for (let next = index + 1; next < index + count && result.doc; next++) result = queue[next].apply(result.doc);
    if (result.failed || !result.doc)
      throw new Error(result.failed ?? "Invalid projection step");
    const formattedDoc = format ? formatCode(new Transform(result.doc), queue.slice(index, index + count)) : result.doc;
    const heading = protectedHeadingPatch(candidate, result.doc);
    // A task box patch touches only the box, so an item holding an island can be ticked too.
    const task = heading ? null : taskBoxPatch(candidate, result.doc, from);
    // A delete or typing: inline content in place of a range.
    const inline =
      step instanceof ReplaceStep &&
      step.slice.openStart === 0 &&
      step.slice.openEnd === 0 &&
      step.slice.content.content.every((node) => node.isInline)
        ? step.slice.content
        : null;
    const formatted = step instanceof AddMarkStep || step instanceof RemoveMarkStep;
    // An address keeps its link only for as long as Markdown reads one there,
    // so the links of addresses are no part of what must match. The words this
    // step changes are written without theirs. A format change says itself
    // which links it wants.
    const map = step.getMap();
    const addresses = formatted ? [] : addressesIn(candidate, inline !== null);
    const word = { from: wordEdge(candidate.doc, from, -1), to: wordEdge(candidate.doc, to, 1) };
    const written = withoutLinks(formattedDoc, addresses.filter((link) => link.pos <= word.to && link.end >= word.from), map);
    const removed = heading || task ? null : removedIslandPatches(candidate, step);
    // A change takes out the islands in what it replaces whole, and no other.
    // One that moves blocks, or formats a line around the islands in it,
    // writes them as they are, and must keep every one of them.
    const taken = !heading && !task && !removed && takesIslands(candidate.doc, step);
    if (!heading && !task && !removed) {
      if (inline && !taken) assertUnprotected(candidate, from, to);
      else {
        if (formatted) assertUnprotected(candidate, from, to, ["object"]);
        else assertRenderedBetween(candidate, from, to);
        if (!taken) assertIslandsKept(candidate.doc, result.doc, formatted);
      }
    }
    // The document its source reads as: without some of its islands, others alike have other names.
    const wanted = removed || taken ? numberedIslands(result.doc) : formattedDoc;
    // An attempt that does not apply to this step gives null. Each is made
    // with punctuation as it is first, and escaped when that reads differently.
    // When none will do, text the source had is escaped again as well.
    const attempts: Array<(hint: Writing) => SourcePatch | null> = [];
    if (step instanceof AddMarkStep) attempts.push(() => linkDestinationPatch(candidate, step));
    if (step instanceof ReplaceStep && inline) attempts.push((hint) => linkAddressPatch(candidate, step, hint));
    if (heading) attempts.push(() => heading);
    if (task) attempts.push(() => task);
    for (const patch of removed ?? []) attempts.push(() => patch);
    // Typing beside a space, line break or mark held as text: the two are plain text now.
    if (inline?.size && from === to)
      attempts.push((hint) => {
        const patch = inlinePatch(candidate, from, to, inline, false, hint);
        return afterHeldSpace(candidate.text, patch) ?? beforeHeldBreak(candidate.text, patch) ?? afterHeldMark(candidate.text, patch);
      });
    if (step instanceof ReplaceStep && !step.slice.size && result.doc.childCount === candidate.doc.childCount - 1) {
      const gap = candidate.mapping.roots.find((root) =>
        root.to > root.from && root.node.type === fluidSchema.nodes.paragraph && !root.node.content.size &&
        from <= root.pos + 1 && to >= root.pos + 1 &&
        candidate.doc.content.cut(0, root.pos).append(candidate.doc.content.cut(root.end)).eq(result.doc!.content));
      // Removing a compact gap takes only its owned newline. A normal inline
      // join could also remove a separator which its neighbouring island does
      // not require, needlessly changing the author's existing block spacing.
      if (gap) attempts.push(() => ({ from: gap.from, to: gap.to, expected: candidate.text.slice(gap.from, gap.to), insert: '' }));
    }
    if (step instanceof ReplaceStep) {
      const split =
        from === to &&
        step.slice.openStart === 1 &&
        step.slice.openEnd === 1 &&
        step.slice.content.childCount === 2 &&
        !step.slice.content.textBetween(0, step.slice.content.size);
      if (inline || split)
        attempts.push((hint) =>
          joined(candidate.text, [
            inlinePatch(candidate, from, to, step.slice.content, split, hint),
            ...countingOn(candidate, from, to),
          ]),
        );
      if (inline)
        attempts.push((hint) => {
          const patch = addressPatch(candidate, written, word, map, hint);
          return patch && joined(candidate.text, [patch, ...countingOn(candidate, from, to)]);
        });
    }
    // Bold, italics or another format added or taken off: the text with its new formatting.
    const marked = formatted ? wanted.slice(from, to).content : null;
    if (marked)
      attempts.push((hint) => inlinePatch(candidate, from, to, marked, false, hint));
    attempts.push((hint) => quotePatch(candidate, written, hint));
    attempts.push((hint) => structuralPatch(candidate, written, hint));
    // Then a delete, typing or format change that leaves a formatting
    // delimiter where Markdown would not read it as one, with the spaces
    // beside it moved out of the formatting or the letter a reference (`flanked`),
    // or an address right against it written so that it ends there.
    if (inline ?? marked)
      attempts.push((hint) =>
        joined(candidate.text, [
          (inline && addressPatch(candidate, written, word, map, hint, true)) ??
            inlinePatch(candidate, from, to, (inline ?? marked)!, false, hint, true),
          ...(inline ? countingOn(candidate, from, to) : []),
        ]),
      );
    // Last, the changed blocks set apart by a blank line from a block on the
    // line next to them, which they would otherwise run into.
    attempts.push((hint) => structuralPatch(candidate, written, hint, true));
    // Typing or a delete in formatted text or beside it, with all of that text
    // written again (`formattedPatch`).
    if (inline)
      attempts.push((hint) => {
        const patch = formattedPatch(candidate, written, from, to, hint);
        return patch && joined(candidate.text, [patch, ...countingOn(candidate, from, to)]);
      });
    // An edit that leaves a space at the end of a line the source wraps, or nothing before its break.
    if (inline)
      for (const seen of [true, false])
        attempts.push((hint) => {
          const patch = inlinePatch(candidate, from, to, inline, false, hint);
          return holdingSpace(candidate.text, afterHeldSpace(candidate.text, patch) ?? patch, seen) ?? holdingBreak(candidate.text, patch);
        });
    // Or a change among empty paragraphs, with the blank lines around it written again.
    attempts.push((hint) => blankLinesPatch(candidate, written, hint));
    let accepted: FluidProjection | undefined,
      near: FluidProjection | undefined,
      plain: PMNode | undefined,
      failure: unknown;
    const ways = [
      ...attempts.flatMap((attempt) => [{ attempt, plain: true }, { attempt }]),
      ...attempts.map((attempt) => ({ attempt, afresh: true })),
    ] as Array<{ attempt: (typeof attempts)[number]; plain?: boolean; afresh?: boolean }>;
    for (const { attempt, ...way } of ways) {
      if (way.afresh && near) break;
      try {
        // A replacement can put a pasted address next to a word. Formatting
        // alone must not rewrite a neighbouring link to make a mark fit.
        const patch = attempt({ ...typed, ...way, formatting: formatted, explicitLinks: way.afresh && step instanceof ReplaceStep });
        if (!patch) continue;
        assertIslandsWhole(candidate, patch);
        const updated = applySourcePatches(
          { ...snapshot, text: candidate.text },
          snapshot.revision,
          [{ ...patch, insert: withLineEnds(patch.insert, snapshot.text) }],
        );
        let projecting = projections.get(updated.text);
        if (!projecting) {
          projecting = project(
            updated.text,
            snapshot.format,
            candidate.components,
          );
          projections.set(updated.text, projecting);
        }
        const projected = await projecting;
        if (projected.doc.eq(wanted)) {
          accepted = projected;
          break;
        }
        // Only escapes can settle a near reading, as where an address ends.
        if (way.plain) continue;
        const read = formatted ? projected.doc : withoutLinks(projected.doc, addressesIn(projected, inline !== null));
        plain ??= withoutLinks(wanted, addresses, map);
        if (read.eq(plain)) {
          // Only the links Markdown makes of addresses differ, as they would in any other way of writing it.
          near = projected;
          break;
        }
        // A pasted address already carries its link. Compare the original
        // marks too, before stripping links formed from the earlier note.
        if (!near && (sameMarkdownForm(read, plain) || (!formatted && read !== projected.doc && sameMarkdownForm(projected.doc, wanted)))) near = projected;
        throw new Error(
          "Source projection differs from proposed editor transaction",
        );
      } catch (error) {
        failure = error;
      }
    }
    if (!accepted) {
      accepted = sameMarkdownForm(candidate.doc, result.doc) ? candidate : near;
      if (!accepted) throw failure ?? new Error("Unsupported source transaction");
    }
    const shown = step === asked ? result.doc : asked.apply(candidate.doc).doc!;
    if (!accepted.doc.eq(shown)) {
      nearest = true;
      // The editor made the steps after this one on its own document.
      const rest = rebaseSteps(queue.slice(index + count), shown, accepted.doc);
      if (!rest)
        throw new Error("Source projection differs from proposed editor transaction");
      queue = [...queue.slice(0, index + count), ...rest.steps];
    }
    candidate = accepted;
  }
  // Compose all temporary edits into one exact source change only after every
  // step has passed. No caller can observe a partially accepted transaction.
  const patches = changeOf(snapshot.text, candidate.text);
  let place: ((pos: number) => number) | null = null;
  if (nearest) {
    let editor = projection.doc;
    for (const step of proposed) {
      const next = step.apply(editor).doc;
      if (!next) throw new Error("Invalid projection step");
      editor = next;
    }
    if (!editor.eq(candidate.doc)) {
      const change = changeTo(editor, candidate.doc).mapping;
      place = (pos) => change.map(pos);
    }
  }
  return { patches, text: candidate.text, projection: candidate, nearest: place };
}
