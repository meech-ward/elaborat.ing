import type { DocumentSnapshot } from "../document";
import { getComponentDefinition, COMPONENT_CATALOG, type ComponentDefinition } from "../document/componentCatalog";
import type { StructuralResult } from "../document/structural";
import type { BlockBoundary } from "./blocks";
import { encodePropLiteral } from "./protocol";
import { imageMarkdown, relativeImagePath, safeImagePath } from '../images/paths';
import { imageFigureMarkdown } from '../images/captions';
import { blockFiles } from './blockOptions';

const ordinary: Record<string, string> = {
  Paragraph: "",
  Heading: "## ",
  "Bullet list": "- ",
  Quote: "> ",
  Divider: "---",
};

/** A block with its text to type: the caret goes in it, not after it. */
const TYPED = ["Heading", "Bullet list", "Quote"];

/**
 * The line breaks to put before and after a block at `offset`, so that a
 * blank line sets it apart there: only the ones the note does not have yet.
 * With `line`, an empty line follows the block, for the caret.
 */
function around(text: string, offset: number, newline: string, line: boolean): { before: string; after: string } {
  const breaks = (space: string) => space.match(/\r\n|\n|\r/g)?.length ?? 0;
  const before = text.slice(0, offset),
    after = text.slice(offset);
  const above = breaks(/\s*$/.exec(before)![0]),
    below = breaks(/^\s*/.exec(after)![0]);
  const wanted = (line ? 2 : 1) * (after.trim() ? 2 : 1);
  return {
    before: before.trim() ? newline.repeat(Math.max(0, 2 - above)) : "",
    after: newline.repeat(Math.max(0, wanted - below)),
  };
}

/** Trusted picker output at a parser-owned boundary; one source patch for all chosen images. */
export function insertImages(
  document: DocumentSnapshot,
  revision: number,
  boundaries: readonly BlockBoundary[],
  boundaryId: string,
  notePath: string,
  images: readonly {path:string;alt:string;caption?:string}[],
): StructuralResult {
  if (revision !== document.revision) throw new Error('Rejected stale image insertion.');
  const boundary = boundaries.find(entry => entry.id === boundaryId);
  if (!boundary) throw new Error('Choose a current document position for the image.');
  if (!images.length || images.length > 8 || images.some(image => !safeImagePath(image.path))) throw new Error('Choose up to eight project images.');
  const content = images.map(image => image.caption?.trim() ? imageFigureMarkdown(relativeImagePath(notePath,image.path),image.alt,image.caption.trim(),document.format) : imageMarkdown(relativeImagePath(notePath,image.path),image.alt,document.format)).join('\n\n');
  const newline = /\r\n|\n|\r/.exec(document.text)?.[0] ?? '\n';
  const {before,after} = around(document.text,boundary.offset,newline,true);
  const insert = before + content.replace(/\r\n|\r|\n/g,newline) + after;
  return {patch:{from:boundary.offset,to:boundary.offset,expected:'',insert},focus:boundary.offset + before.length + content.length + 2 * newline.length};
}

/**
 * What a component is written as: its catalog template, with the chosen
 * project file where it shows one. Refuses a component or a file the note's
 * own lists do not have.
 */
export function componentMarkup(
  format: DocumentSnapshot["format"],
  request: { element: string; path?: string },
  availablePaths: readonly string[],
  catalog: readonly ComponentDefinition[] = COMPONENT_CATALOG,
): string {
  if (format !== "mdx")
    throw new Error("Components can only be inserted in MDX.");
  const definition = getComponentDefinition(request.element, catalog);
  if (!definition) throw new Error("Unknown component.");
  const files = blockFiles(request.element, availablePaths);
  if (!files) return definition.template;
  const path = request.path ?? "";
  if (!files.includes(path))
    throw new Error("Choose an existing allowed workspace resource.");
  // Concrete catalog template owns syntax; only a validated literal path varies.
  return definition.template.replace(
    /src="[^"]*"/,
    () => `src=${encodePropLiteral("quoted-double", "string", path)}`,
  );
}

export function insertBlock(
  document: DocumentSnapshot,
  revision: number,
  boundaries: readonly BlockBoundary[],
  request: { boundary: string; element: string; path?: string },
  availablePaths: readonly string[],
  catalog: readonly ComponentDefinition[] = COMPONENT_CATALOG,
): StructuralResult {
  if (revision !== document.revision)
    throw new Error("Rejected stale block insertion.");
  const boundary = boundaries.find((entry) => entry.id === request.boundary);
  if (!boundary)
    throw new Error("Rejected insertion outside a parsed block boundary.");
  let content = Object.hasOwn(ordinary, request.element)
    ? ordinary[request.element]
    : componentMarkup(document.format, request, availablePaths, catalog);
  const from = boundary.offset;
  const newline = /\r\n|\n|\r/.exec(document.text)?.[0] ?? '\n';
  // At the start of a note "---" opens frontmatter, which hides the note up to the next "---".
  if (request.element === "Divider" && !document.text.slice(0, from).trim()) content = "***";
  content = content.replace(/\r\n|\r|\n/g,newline);
  const typed = TYPED.includes(request.element);
  const { before, after } = around(document.text, from, newline, !typed);
  const insert = before + content + after;
  const focus = from + before.length + content.length + (typed || request.element === "Paragraph" ? 0 : 2 * newline.length);
  return { patch: { from, to: from, expected: "", insert }, focus };
}
