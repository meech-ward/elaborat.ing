import { describe, expect, test } from "bun:test";
import type { DocumentFormat } from "../document";
import { copiedText } from "./copyMarkdown";
import { islandSources, projectFluidSource } from "./fluidProjection";

/** The text of a copy of `source`, from `from` to `to` in the rendered note (all of it when they are not given). */
async function copy(source: string, format: DocumentFormat = "mdx", from = 0, to?: number) {
  const projection = await projectFluidSource(source, format);
  const sources = islandSources(projection);
  return copiedText(projection.doc.slice(from, to ?? projection.doc.content.size).content, format, (id) => sources.get(id)!);
}

describe("the text of a copy", () => {
  test("a note is its Markdown, with drawings, tables, components and code as they are written", async () => {
    const note = [
      "# Plan",
      "Some **bold**, *slanted*, ~~gone~~ and `code` words with [a link](https://example.com/a_b).",
      "- one\n- two\n  - deep\n\n  More of two.\n- three",
      "3. third\n4. fourth",
      "- [ ] open\n- [x] done",
      "> Quoted\n>\n> - a\n> - b",
      "| a | b |\n|:--|--:|\n| 1 | 2 |",
      "```js\nlet a = 1;\n\nlet b;\n```",
      '<Drawing src="flows/a.excalidraw" />',
      "<Note title=\"Hi\">\n  Body with **bold**.\n</Note>",
      "---",
      "First line\nand its next.\\\nA line of its own.",
    ].join("\n\n");
    expect(await copy(note)).toBe(note);
  });

  test("from inside one paragraph, heading or item it is the words on screen", async () => {
    expect(await copy("Some **bold** words\\\nand *more*, 1 < 2 {braces}".replace("<", "\\<").replace("{", "\\{"))).toBe("Some bold words\nand more, 1 < 2 {braces}");
    expect(await copy("# A *big* title")).toBe("A big title");
    expect(await copy("- only `one`")).toBe("only one");
    expect(await copy("One\n\nTwo words", "mdx", 6, 9)).toBe("Two");
  });

  test("a different link around code separates two links to the same file", async () => {
    const note = "[left](a.md)[`middle`](b.md)[right](a.md)\n\nNext";
    expect(await copy(note)).toBe(note);
  });

  test("a picture among words is its Markdown", async () => {
    expect(await copy("See ![a cat](images/cat.png) here")).toBe("See ![a cat](images/cat.png) here");
  });

  test("a selection that ends at the start of the next line has none of it", async () => {
    expect(await copy("One\n\nTwo", "mdx", 0, 6)).toBe("One");
  });

  test("punctuation has a backslash only where Markdown could read more in it", async () => {
    const lines = ["snake_case_name and 2 * 3", "\\*not slanted\\*", "\\# not a title", "1\\. not a list", "a - b", "\\- not a list"];
    expect(await copy(lines.join("\n\n"))).toBe(lines.join("\n\n"));
  });

  test("lists of a kind side by side stay two, and a line of code in a list goes with its item", async () => {
    expect(await copy("- a\n\n* b")).toBe("- a\n\n* b");
    const list = "1. First:\n\n   ```sh\n   npm i\n\n   npm t\n   ```\n2. Then";
    expect(await copy(list)).toBe(list);
  });

  test("an address is not written as a link of itself", async () => {
    const note = "See https://example.com/a_b and me@example.com.\n\n[www.example.com](https://example.com)";
    expect(await copy(note)).toBe(note);
  });

  test("a URL immediately followed by linked code keeps a separate destination", async () => {
    const note = "[https://example.com](https://example.com)[`file`](doc.md)\n\nNext";
    for (const format of ["md", "mdx"] as const) expect(await copy(note, format)).toBe(note);
  });

  test("in MDX a paragraph can start with import", async () => {
    const text = await copy(" import taxes are due\n\nNext");
    expect((await projectFluidSource(text, "mdx")).doc.firstChild!.textContent).toBe("import taxes are due");
  });
});
