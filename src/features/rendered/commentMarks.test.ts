import { describe, expect, test } from "bun:test";
import { fluidRangeForSource, sectionCaret, sourceRangeForFluid } from "./commentMarks";
import { projectFluidSource } from "./fluidProjection";

const NOTE = "# Plan\n\nThe **first** paragraph says hello.\n\n## Steps\n\nOne step.\n";
const span = (part: string) => [NOTE.indexOf(part), NOTE.indexOf(part) + part.length] as const;

describe("commented text between the source and the rendered note", () => {
  test("a source range marks the same words in the document, without the syntax around them", async () => {
    const projection = await projectFluidSource(NOTE, "md");
    const text = (range: { from: number; to: number } | null) => (range ? projection.doc.textBetween(range.from, range.to) : null);
    expect(text(fluidRangeForSource(projection, ...span("says hello")))).toBe("says hello");
    expect(text(fluidRangeForSource(projection, ...span("**first** paragraph")))).toBe("first paragraph");
    // A section's heading line marks the heading's words.
    expect(text(fluidRangeForSource(projection, ...span("## Steps")))).toBe("Steps");
    // Syntax alone has no rendered text.
    expect(fluidRangeForSource(projection, ...span("## "))).toBeNull();
  });

  test("a quote excludes an adjacent link or emphasis at either boundary", async () => {
    const note = "See **left** and [right](https://example.org) now.\n";
    for (const format of ["md", "mdx"] as const) {
      const projection = await projectFluidSource(note, format);
      for (const words of ["See ", " and ", " now."]) {
        const from = 1 + projection.doc.textContent.indexOf(words);
        const range = sourceRangeForFluid(projection, from, from + words.length)!;
        expect(note.slice(range.from, range.to)).toBe(words);
      }
    }
  });

  test("a document selection maps back to the source it came from, and a caret to its offset", async () => {
    const projection = await projectFluidSource(NOTE, "md");
    // A selection from the start of bold words takes their opening `**` with them.
    const marked = fluidRangeForSource(projection, ...span("first** paragraph"))!;
    const back = sourceRangeForFluid(projection, marked.from, marked.to)!;
    expect(NOTE.slice(back.from, back.to)).toBe("**first** paragraph");
    const plain = fluidRangeForSource(projection, ...span("says hello"))!;
    const plainBack = sourceRangeForFluid(projection, plain.from, plain.to)!;
    expect(NOTE.slice(plainBack.from, plainBack.to)).toBe("says hello");
    const heading = fluidRangeForSource(projection, ...span("Steps"))!;
    expect(sourceRangeForFluid(projection, heading.from, heading.from)).toEqual({ from: NOTE.indexOf("Steps"), to: NOTE.indexOf("Steps") });
  });
});

test("a section menu needs a heading that can carry a source comment", async () => {
  for (const [note, pos, offered] of [
    ["# Welcome\n", 1, true],
    ["Welcome\n===\n", 1, true],
    ["> ## Welcome\n", 2, false],
    ["Two\nlines\n===\n", 1, false],
  ] as const) {
    expect(Boolean(sectionCaret(await projectFluidSource(note, "md"), pos))).toBe(offered);
  }
});

test("selecting only the link label quotes its words without the URL", async () => {
  for (const format of ["md", "mdx"] as const) {
    const note = "[Read](https://example.org/doc)";
    const projection = await projectFluidSource(note, format);
    const range = sourceRangeForFluid(projection, 1, 5)!;
    expect(note.slice(range.from, range.to)).toBe("Read");
  }
});

test("a section belongs to the hovered heading even if its first words are images", async () => {
  for (const format of ["md", "mdx"] as const) {
    const note = "# First\n\n# ![A](a.png)![B](b.png) Last\n";
    const caret = sectionCaret(await projectFluidSource(note, format), 8)!;
    expect(caret.from).toBeGreaterThanOrEqual(note.indexOf("# !"));
    expect(sectionCaret(await projectFluidSource("# " + "w".repeat(4999), format), 1)).toBeNull();
  }
});

test("a selection includes objects and hard breaks at its edges", async () => {
  for (const [note, from, to, quote] of [
    ["Text ![alt](a.png) after", 1, 7, "Text ![alt](a.png)"],
    ["Text ![alt](a.png) after", 6, 7, "![alt](a.png)"],
    ["one\n\n```js\nlet a\n```\n\ntwo", 4, 8, "```js\nlet a\n```\n\nt"],
    ["x  \nz", 1, 3, "x  \n"],
  ] as const) {
    const projection = await projectFluidSource(note, "md");
    const range = sourceRangeForFluid(projection, from, to)!;
    expect(note.slice(range.from, range.to)).toBe(quote);
  }
});
