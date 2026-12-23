import { describe, expect, test } from "bun:test";
import { applySourcePatches } from "../document";
import { componentFromParagraph, fluidPositionForSourceOffset, projectFluidSource, type FluidProjection } from "./fluidProjection";
import { componentMarkup } from "./insertBlock";

const DRAWING = '<Drawing src="art/a.excalidraw" />';
const NOTE = "<Note>\n\nA useful detail.\n\n</Note>";
const typedAt = (projection: FluidProjection) => {
  const root = projection.mapping.roots.find(({ node }) => node.type.name === "paragraph" && node.textContent.startsWith("<Drawing"));
  return root!.pos;
};
const shape = (projection: FluidProjection) => {
  const blocks: string[] = [];
  projection.doc.forEach((node) => blocks.push(node.type.name === "object" ? "block" : node.textContent || "empty"));
  return blocks;
};

describe("a typed component becomes its block", () => {
  for (const [label, text, saved, blocks] of [
    ["between paragraphs", "First.\n\n\\<Drawing\n\nLast.\n", `First.\n\n${DRAWING}\n\n\n\nLast.\n`, ["First.", "block", "empty", "Last."]],
    ["with an empty line below", "First.\n\n\\<Drawing\n\n\n\nLast.\n", `First.\n\n${DRAWING}\n\n\n\nLast.\n`, ["First.", "block", "empty", "Last."]],
    ["at the end, as a new line there is written", "First.\n\n\n\\<Drawing", `First.\n\n${DRAWING}\n\n`, ["First.", "block", "empty"]],
    ["at the end, after two line breaks", "First.\n\n\\<Drawing\n", `First.\n\n${DRAWING}\n\n\n`, ["First.", "block", "empty"]],
    ["alone", "\\<Drawing", `${DRAWING}\n\n`, ["block", "empty"]],
    ["after front matter", "---\ntitle: x\n---\n\n\\<Drawing", `---\ntitle: x\n---\n\n${DRAWING}\n\n`, null],
    ["with Windows line breaks", "First.\r\n\r\n\r\n\\<Drawing", `First.\r\n\r\n${DRAWING}\r\n\r\n`, ["First.", "block", "empty"]],
    ["after a letter of the file's name", "First.\n\n\\<Drawing fl\n", `First.\n\n${DRAWING}\n\n\n`, ["First.", "block", "empty"]],
  ] as const) test(label, async () => {
    const before = await projectFluidSource(text, "mdx");
    const made = componentFromParagraph(before, typedAt(before), DRAWING)!;
    const next = applySourcePatches({ text, format: "mdx", revision: 1 }, 1, [made.patch]).text;
    expect(next).toBe(saved);
    const after = await projectFluidSource(next, "mdx");
    if (blocks) expect(shape(after)).toEqual([...blocks]);
    // The caret goes to the empty line under the block.
    const caret = after.doc.resolve(fluidPositionForSourceOffset(after, made.focus)!);
    expect(caret.parent.type.name).toBe("paragraph");
    expect(caret.parent.content.size).toBe(0);
    expect(after.doc.child(caret.index(0) - 1).type.name).toBe("object");
  });

  test("takes the note's line breaks inside the block too", async () => {
    const text = "First.\r\n\r\n\\<Drawing\r\n\r\nLast.\r\n";
    const before = await projectFluidSource(text, "mdx");
    const made = componentFromParagraph(before, typedAt(before), NOTE)!;
    expect(made.patch.insert.replaceAll("\r\n", "")).not.toContain("\n");
  });

  test("only a top-level paragraph that is just the typed component", async () => {
    const text = "Say \\<Drawing\n\n- \\<Drawing\n\n**\\<Drawing**\n\n> \\<Drawing\n\n# \\<Drawing\n";
    const projection = await projectFluidSource(text, "mdx");
    expect(projection.mapping.roots).toHaveLength(5);
    for (const root of projection.mapping.roots) expect(componentFromParagraph(projection, root.pos, DRAWING)).toBeNull();
  });
});

test("a component's markup takes only a file of its kind from the note's own list", () => {
  const paths = ["art/a.excalidraw", "flow.d2", 'notes/"b" & c.mdx'];
  expect(componentMarkup("mdx", { element: "Drawing", path: paths[0] }, paths)).toBe(DRAWING);
  expect(componentMarkup("mdx", { element: "Document", path: paths[2] }, paths)).toContain('src="notes/&quot;b&quot; &amp; c.mdx"');
  expect(componentMarkup("mdx", { element: "Note" }, paths)).toBe(NOTE);
  for (const path of [undefined, "art/b.excalidraw", "flow.d2", "../a.excalidraw"])
    expect(() => componentMarkup("mdx", { element: "Drawing", path }, paths)).toThrow("Choose an existing allowed workspace resource.");
  expect(() => componentMarkup("mdx", { element: "Nope" }, paths)).toThrow("Unknown component.");
  expect(() => componentMarkup("md", { element: "Note" }, paths)).toThrow("MDX");
});
