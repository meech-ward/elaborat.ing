import { Fragment, Slice } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { applySourcePatches, type DocumentSnapshot, type SourcePatch } from "../document";
import { listsJoined } from "./fluidCommands";
import { changeOf, islandSources, prepareFluidTransaction, projectFluidSource, type FluidProjection } from "./fluidProjection";
import { fluidSchema } from "./fluidSchema";
import { changeTo } from "./nearestForm";
import { readHtml, type Rich } from "./pasteHtml";
import { fenced, markdownIn, pasteMarkdown, readMarkdown, type Copied, type Pasted } from "./pasteMarkdown";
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

/** Where the note is that a paste goes into, and where another was, by its session. */
export type Place = { path: string; noteOf: (session: string) => string | undefined };
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** A link in the note `from`, to a file by its path from there or to one of the note's own headings, as it is from the note `to`. */
export function relinked(href: string, from: string, to: string): string {
  const [, path, rest] = /^([^?#]*)(.*)$/s.exec(href)!;
  if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(path) || !href) return href;
  const at = to.split("/").slice(0, -1).map(encodeURIComponent), target = from.split("/").map(encodeURIComponent);
  if (path) target.pop();
  for (const part of path.split("/")) {
    if (part === "..") target.pop();
    else if (part && part !== ".") target.push(part);
  }
  let shared = 0;
  while (shared < at.length && shared < target.length - 1 && at[shared] === target[shared]) shared++;
  return [...at.slice(shared).map(() => ".."), ...target.slice(shared)].join("/") + rest;
}

/** A copy from another note, with its links as they are from this one, and in another folder its pictures' paths too, as when a note is moved. */
async function fromNote(copy: Rich, place?: Place): Promise<Copied> {
  const from = copy.note && place?.noteOf(copy.note);
  if (!from || !place || from === place.path) return copy;
  const { link } = fluidSchema.marks;
  const linked = (content: Fragment): Fragment =>
    Fragment.from(content.content.map((node) => {
      const to = link.isInSet(node.marks), own = to ? node.mark(link.create({ ...to.attrs, href: relinked(to.attrs.href, from, place.path) }).addToSet(node.marks)) : node;
      return own.isLeaf ? own : own.copy(linked(own.content));
    }));
  const { doc, slice } = copy;
  const here = { ...copy, doc: doc.copy(linked(doc.content)), ...(slice ? { slice: new Slice(linked(slice.content), slice.openStart, slice.openEnd) } : {}) };
  const pictured = (source: string) => /!\[|<img\b/i.test(source);
  if (folderOf(from) === folderOf(place.path) || ![...copy.sources.values()].some(pictured)) return here;
  const { planMoveReferences } = await import("../workspace/moveRefs");
  const moved = (content: string) => planMoveReferences([{ path: from, content }], [{ from, to: place.path }]).updates[0]?.content ?? content;
  return { ...here, sources: new Map([...copy.sources].map(([id, source]) => [id, pictured(source) ? moved(source) : source])) };
}

/** `first` and then `second`, made on the text `first` left, as changes of the text before both: what is between them stays as it is. */
function together(snapshot: DocumentSnapshot, first: SourcePatch[], second: SourcePatch[], text: string): SourcePatch[] {
  const changes = second.map((patch) => {
    const by = first.reduce((sum, { from, to, insert }) => sum + (patch.from >= from + insert.length ? to - from - insert.length : 0), 0);
    return { ...patch, from: patch.from + by, to: patch.to + by };
  });
  try {
    if (applySourcePatches(snapshot, snapshot.revision, [...first, ...changes]).text === text) return [...first, ...changes];
  } catch {
    // They touch.
  }
  return changeOf(snapshot.text, text);
}

/** Where a paste goes: in place of what is between `from` and `to`. What was dragged there from `cut` leaves that place. `spaced`: a space Markdown dropped was after it. */
export type Into = { from: number; to: number; cut?: { from: number; to: number }; spaced?: boolean };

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
  { cut, spaced, ...range }: Into,
  clip: Clip,
  code: ReadonlySet<string>,
  project: typeof projectFluidSource = projectFluidSource,
  place?: Place,
): Promise<Pasted | null> {
  if (cut) {
    const out = new Transform(projection.doc).deleteRange(cut.from, cut.to);
    // Two lists it stood between are one without it, in the same step: each is checked on its own.
    const lists = listsJoined(projection.doc, out.doc);
    const { steps } = lists ? changeTo(projection.doc, lists.doc) : out;
    const left = await prepareFluidTransaction(snapshot, projection, steps.map((step) => step.toJSON()), undefined, project);
    const gone = out.mapping.map(range.to), to = lists?.mapping.map(gone) ?? gone, at = left.nearest?.(to) ?? to;
    const own = new Set(code);
    rememberCode(own, projection);
    const made = await pasteClip({ ...snapshot, text: left.text }, left.projection, { from: at, to: at }, clip, own, project, place);
    const objects = (note: FluidProjection) => [...islandSources(note).values()].sort().join("\n");
    if (!made || objects(made.projection) !== objects(projection)) throw new Error("What was dragged cannot be written there");
    return { ...made, patches: together(snapshot, left.patches, made.patches, made.text) };
  }
  const { text, html, language, plain } = clip;
  const put = (source: string | Copied, as?: "markdown" | "text" | "either") => pasteMarkdown(snapshot, projection, range, source, { as, project, copied: typeof source === "string" ? text : "", spaced });
  const $from = projection.doc.resolve(range.from);
  const inCode = $from.parent.isTextblock && !!fluidSchema.marks.code.isInSet($from.marks());
  const copied = text.trim();
  if (copied && (plain || inCode)) return put(text, "text");
  if (copied && language && !["markdown", "mdx", "plaintext"].includes(language))
    return copied.includes("\n") ? put(fenced(text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, ""), language), "markdown") : put(text, "text");
  const rich = html && !language ? readHtml(html, await project("", projection.format, projection.components), projection, code) : null;
  if (!rich) return copied ? put(text, "either") : null;
  if (rich.own) return put(await fromNote(rich, place)).catch(() => put(text, copied ? "either" : "text"));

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
