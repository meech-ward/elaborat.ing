import { Fragment, type Mark, type Node as PMNode } from "prosemirror-model";
import { encodeProseText, type DocumentFormat } from "../document";
import { fluidSchema } from "./fluidSchema";

const { paragraph, heading, blockquote, bullet_list, ordered_list, horizontal_rule, hard_break } = fluidSchema.nodes;
const { strong, em, strike, code } = fluidSchema.marks;
const isList = (node: PMNode) => node.type === bullet_list || node.type === ordered_list;
const DELIMITERS = new Map([[strong, "**"], [em, "*"], [strike, "~~"]]);

/** Text whose punctuation Markdown could read as its own. An underscore inside a word is none of it. */
const maybeMarkdown = (text: string) => /([*_~`])[^]*\1|\]\(|!\[/.test(text.replace(/(?<=[\p{L}\p{N}])_+(?=[\p{L}\p{N}])/gu, ""));

/** `text` as inline code: between more backticks than it has in a row. */
function codeSpan(text: string): string {
  const fence = "`".repeat(Math.max(0, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length)) + 1);
  const space = /^`|`$|^ [^]*[^ ][^]* $/.test(text) ? " " : "";
  return fence + space + text + space + fence;
}

/** `alone`: nothing right after it that Markdown would take into an address. */
function linkSource(text: string, { href, title }: Mark["attrs"], alone: boolean): string {
  // Markdown makes the link of an address by itself.
  if (alone && (/^https?:\/\//i.test(text) ? href === text : /^www\./i.test(text) ? href === `http://${text}` : href === `mailto:${text}`)) return text;
  const to = /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, "\\$&")}>` : href;
  return `[${text}](${to}${title ? ` "${title.replace(/["\\]/g, "\\$&")}"` : ""})`;
}

/**
 * What was copied from a note as Markdown, which is the text that other apps
 * and the note's own Source get. Only the page's own parser can tell that it
 * reads back exactly, so a paste into a note takes the copy's HTML instead.
 * `sourceOf` has the source of each drawing, table, component or code block.
 */
export function copiedMarkdown(content: Fragment, format: DocumentFormat, sourceOf: (id: string) => string): string {
  const leaf = (node: PMNode, formatted: boolean): string => {
    if (node.type === hard_break) return "\\\n";
    if (!node.isText) return sourceOf(node.attrs.id);
    const text = node.text!;
    return code.isInSet(node.marks) ? codeSpan(text) : encodeProseText(text, format, undefined, !(maybeMarkdown(text) || (formatted && /[*_~]/.test(text))));
  };
  /** Text with its formatting: of the formatting that starts at a place, what goes on longest is outermost. */
  const inline = (nodes: readonly PMNode[], within: readonly Mark[] = []): string => {
    let source = "";
    for (let i = 0; i < nodes.length; ) {
      const runs = nodes[i].marks
        .filter((mark) => mark.type !== code && !mark.isInSet(within))
        .map((mark) => {
          // Code has no formatting of its own, so what is around it goes on through it.
          let end = i + 1;
          for (let at = end; at < nodes.length && (mark.isInSet(nodes[at].marks) || code.isInSet(nodes[at].marks)); at++) if (mark.isInSet(nodes[at].marks)) end = at + 1;
          return { mark, end };
        });
      if (!runs.length) {
        source += leaf(nodes[i++], within.length > 0);
        continue;
      }
      const { mark, end } = runs.reduce((longest, run) => (run.end > longest.end ? run : longest));
      const text = inline(nodes.slice(i, end), [...within, mark]);
      const delimiter = DELIMITERS.get(mark.type);
      // Markdown has no space or line break at either end of its formatting.
      const [, before, inner, after] = /^((?:\\\n|\s)*)([^]*?)((?:\\\n|\s)*)$/.exec(text)!;
      source += !delimiter ? linkSource(text, mark.attrs, nodes[end]?.type !== hard_break) : inner ? before + delimiter + inner + delimiter + after : text;
      i = end;
    }
    return source;
  };
  const prose = (node: PMNode) =>
    inline(node.children)
      .replace(/^[ \t]*(?:\\\n)*|(?:\\\n)+$/g, "")
      // The start of a line that would be a heading, a list, a quote or a divider.
      .replace(/^(\s{0,3})(?=(?:#{1,6}|[-+*])(?:\s|$)|>|[-=]+[ \t]*$)/gm, "$1\\")
      .replace(/^(\s{0,3}\d{1,9})(?=[.)](?:\s|$))/gm, "$1\\")
      .replace(/^(?=(?:import|export) )/, format === "mdx" ? " " : "");

  const list = (node: PMNode, other: boolean): string =>
    node.children
      .map((item, i) => {
        const marker = node.type === ordered_list ? `${node.attrs.order + i}${other ? ")" : "."} ` : other ? "* " : "- ";
        const box = item.attrs.checked === null ? "" : item.attrs.checked ? "[x] " : "[ ] ";
        const body = item.children
          .map((child, at) => (at ? (child.type === bullet_list || (child.type === ordered_list && child.attrs.order === 1) ? "\n" : "\n\n") : "") + block(child, item.maybeChild(at - 1)))
          .join("");
        return (marker + box + body).split("\n").map((line, at) => (at && line ? " ".repeat(marker.length) + line : line)).join("\n").trimEnd();
      })
      .join("\n");
  const block = (node: PMNode, before: PMNode | null): string => {
    if (node.type === heading) return `${"#".repeat(node.attrs.level)} ${prose(node)}`;
    if (node.isTextblock) return prose(node);
    if (node.type === horizontal_rule) return "---";
    if (node.type === blockquote) return blocks(node.content).split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
    // Two lists of a kind, one after the other, have different markers, or they would be one.
    if (isList(node)) return list(node, before?.type === node.type);
    return sourceOf(node.attrs.id);
  };
  const blocks = (content: Fragment) => content.content.map((node, i) => block(node, content.maybeChild(i - 1))).join("\n\n");
  return blocks(content);
}

/**
 * The text of a copy: as it is on screen from inside one paragraph, heading
 * or item, and Markdown when it is more than that.
 */
export function copiedText(content: Fragment, format: DocumentFormat, sourceOf: (id: string) => string): string {
  // A picture selected by itself.
  if (content.firstChild?.isInline) return copiedMarkdown(Fragment.from(paragraph.create(null, content)), format, sourceOf);
  // A selection that ends at the start of the next line has none of it.
  const last = content.lastChild;
  if (content.childCount > 1 && last!.isTextblock && !last!.content.size) return copiedText(content.cut(0, content.size - last!.nodeSize), format, sourceOf);
  let only = content;
  while (only.childCount === 1 && !only.firstChild!.isTextblock && !only.firstChild!.isLeaf) only = only.firstChild!.content;
  const line = only.childCount === 1 ? only.firstChild! : null;
  if (line?.isTextblock && line.children.every((node) => node.isText || node.type === hard_break)) return line.textBetween(0, line.content.size, null, "\n");
  // A space before the first word keeps it apart from the one it is pasted after.
  const apart = content.firstChild?.type === paragraph && /^\s/.test(content.firstChild.textContent) ? " " : "";
  return apart + copiedMarkdown(content, format, sourceOf);
}
