import type { Processor } from "unified";
import { decodedBoundaries } from "./decodedBoundaries";

type Point = { line: number; column: number; offset?: number };
type Node = {
  type: string;
  value?: string;
  children?: Node[];
  position?: { start: Point; end: Point };
};
/** The text a node was made from, and the part of it the node holds. */
type Origin = { text: Node; from: number; to: number };

const shown = (node: Node): string =>
  node.children ? node.children.map(shown).join("") : (node.value ?? "").replace(/\r\n?/g, "\n");

/**
 * remark-gfm makes links of the addresses the tokenizer left as text (one in
 * square brackets, `www.` with nothing after it yet, an email address after an
 * escape) by putting new nodes in that text's place, without a position. A
 * paragraph with one could then only be shown as a single protected object.
 * This gives each of them its place, from the text it was made from. Use it
 * after remark-gfm, and after what corrects the parser's own offsets.
 */
export function addressPlacesPlugin(this: Processor) {
  const origins = new Map<Node, Origin>();
  const extensions = (this.data() as { fromMarkdownExtensions?: unknown[] }).fromMarkdownExtensions ?? [];
  for (const extension of extensions.flat() as Array<{ transforms?: Array<(tree: Node) => Node | undefined | void> }>)
    extension.transforms = extension.transforms?.map((transform) => (tree) => {
      const before = new Map<Node, Node[]>();
      const walk = (node: Node) => {
        if (node.children?.some((child) => child.type === "text")) before.set(node, [...node.children]);
        node.children?.forEach(walk);
      };
      walk(tree);
      const next = transform(tree) ?? tree;
      for (const [parent, children] of before) {
        const now = parent.children!;
        let i = 0;
        for (const child of children) {
          if (now[i] === child) i++;
          else {
            const length = shown(child).length;
            for (let from = 0; from < length && i < now.length; i++) {
              const to = from + shown(now[i]).length;
              origins.set(now[i], { text: child, from, to });
              from = to;
            }
          }
        }
      }
      return next;
    });
  return (_tree: unknown, file: { value: unknown }) => {
    const source = String(file.value);
    // The text is no longer in the tree, so nothing has moved it past a byte order mark.
    const shift = source.startsWith("\ufeff") ? 1 : 0;
    const read = new Map<Node, Array<number | null> | null>();
    const boundaries = (text: Node) => {
      const from = text.position!.start.offset! + shift, to = text.position!.end.offset! + shift;
      try {
        return decodedBoundaries(source.slice(from, to), shown(text), from, false);
      } catch {
        return null;
      }
    };
    for (const [node, { text, from, to }] of origins) {
      if (!text.position) continue;
      if (!read.has(text)) read.set(text, boundaries(text));
      const at = read.get(text);
      const start = at?.[from], end = at?.[to];
      if (start == null || end == null) continue;
      const point = (offset: number): Point => {
        const lines = source.slice(text.position!.start.offset! + shift, offset).split(/\r\n?|\n/);
        const last = lines.at(-1)!.length;
        return lines.length === 1
          ? { line: text.position!.start.line, column: text.position!.start.column + last, offset }
          : { line: text.position!.start.line + lines.length - 1, column: last + 1, offset };
      };
      const place = () => ({ start: point(start), end: point(end) });
      node.position = place();
      for (const child of node.children ?? []) child.position = place();
    }
  };
}
