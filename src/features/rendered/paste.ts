import type { DocumentSnapshot } from "../document";
import { islandSources, projectFluidSource, type FluidProjection } from "./fluidProjection";
import { fluidSchema } from "./fluidSchema";
import { fenced, readHtml } from "./pasteHtml";
import { markdownIn, pasteMarkdown, readMarkdown, type Copied, type Pasted } from "./pasteMarkdown";
import type { Clip } from "./protocol";

/** What only Markdown would write this way, so that text in a page's `<pre>` is Markdown, not code. */
const SURELY_MARKDOWN = ["code block", "table", "link", "inline_object", "component"];

/**
 * Adds what may run in a note the person can edit to `code`: its components
 * and expressions, which a copy of them brings back.
 */
export function rememberCode(code: Set<string>, projection: FluidProjection) {
  if (projection.format !== "mdx") return;
  for (const source of islandSources(projection).values()) if (/^\s*[<{]/.test(source)) code.add(source.trim());
  for (const oldest of code) {
    if (code.size <= 1000) break;
    code.delete(oldest);
  }
}

/**
 * Puts what was pasted into the rendered note, in place of what is between
 * `from` and `to`, or null when it holds nothing a note can have.
 *
 * Many apps give the same content twice, as text and as HTML. The text is
 * taken as Markdown when it says all that the HTML does, as from an app that
 * copies Markdown beside what it shows. Otherwise the HTML is, with its
 * tables, code, links and formatting, and text alone is read as Markdown when
 * it has any. From a code editor, and in text that is code already, it is code.
 *
 * What was copied from a note comes in as it was there, and what may run in it
 * when it is in `code` (`rememberCode`).
 */
export async function pasteClip(
  snapshot: DocumentSnapshot,
  projection: FluidProjection,
  range: { from: number; to: number },
  { text, html, language, plain }: Clip,
  code: ReadonlySet<string>,
  project: typeof projectFluidSource = projectFluidSource,
): Promise<Pasted | null> {
  const put = (source: string | Copied, as?: "markdown" | "text" | "either") => pasteMarkdown(snapshot, projection, range, source, { as, project, copied: text });
  const $from = projection.doc.resolve(range.from);
  const inCode = $from.parent.isTextblock && !!fluidSchema.marks.code.isInSet($from.marks());
  const copied = text.trim();
  if (copied && (plain || inCode)) return put(text, "text");
  if (copied && language && !["markdown", "mdx", "plaintext"].includes(language))
    return copied.includes("\n") ? put(fenced(text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, ""), language), "markdown") : put(text, "text");
  const rich = html && !language ? readHtml(html, await project("", projection.format, projection.components), projection, code) : null;
  if (!rich) return copied ? put(text, "either") : null;
  if (rich.own) return put(rich).catch(() => put(text, copied ? "either" : "text"));

  const shown = markdownIn(rich.doc, rich.sources);
  const typed = copied ? await readMarkdown(text, projection, project) : null;
  const says = (all: Set<string>) => !!typed?.found.size && [...all].every((kind) => typed.found.has(kind));
  const onlyCode = rich.doc.childCount === 1 && shown.size === 1 && shown.has("code block");
  if (onlyCode ? SURELY_MARKDOWN.some((kind) => typed?.found.has(kind)) : says(shown)) return put(text, "markdown");
  if (!shown.size && copied) return put(text, "either");
  for (const source of rich.written)
    try {
      // As it is on the page: every word, in blocks of the same kinds.
      const read = await readMarkdown(source, projection, project);
      if (read?.doc.textContent === rich.doc.textContent && [...shown].every((kind) => read.found.has(kind))) return await put(source, "markdown");
    } catch {
      // The next way.
    }
  return put(copied ? text : rich.doc.textBetween(0, rich.doc.content.size, "\n"), "text");
}
