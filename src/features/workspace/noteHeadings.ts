import { createProcessor } from "@mdx-js/mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import type { DocumentFormat } from "../document/index.ts";
import { headingFor } from "./headingNames";

type Node = {
  type: string;
  name?: string;
  value?: unknown;
  children?: Node[];
  attributes?: Node[];
  position?: { start: { offset?: number } };
};

function parse(source: string, format: DocumentFormat): Node {
  const as = (format: DocumentFormat) => createProcessor({ format, remarkPlugins: [remarkGfm, remarkFrontmatter] }).parse(source) as Node;
  try {
    return as(format);
  } catch {
    return as("md"); // MDX that does not compile still has its headings.
  }
}

/** The words of a heading as the rendered note has them: without the text of its pictures and the marks around the rest. */
function words({ type, value, children }: Node): string {
  if (type === "text" || type === "inlineCode") return String(value).replace(/\s*\n\s*/g, " ");
  return (children ?? []).map(words).join("");
}

/**
 * Where a link to "#id" goes in a note, as an offset in its source: the
 * heading of that name, else the element with that id or name. This has the
 * MDX compiler, so it is loaded when such a link is opened.
 */
export function headingOffset(source: string, format: DocumentFormat, id: string): number | null {
  const headings: { node: Node; textContent: string }[] = [];
  const named: Node[] = [];
  const visit = (node: Node) => {
    if (node.type === "heading") headings.push({ node, textContent: words(node) });
    if (node.attributes?.some(({ name, value }) => (name === "id" || name === "name") && value === id)) named.push(node);
    node.children?.forEach(visit);
  };
  visit(parse(source, format));
  return (headingFor(headings, id)?.node ?? named[0])?.position?.start.offset ?? null;
}
