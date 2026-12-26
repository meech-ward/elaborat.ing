import { describe, expect, test } from "bun:test";
import { EditorState, NodeSelection, TextSelection, type Command, type Transaction } from "prosemirror-state";
import { baseKeymap, chainCommands, wrapIn } from "prosemirror-commands";
import { wrapInList } from "prosemirror-schema-list";
import type { Node as PMNode } from "prosemirror-model";
import { Transform, type Step } from "prosemirror-transform";
import { addsOnlyEmptyLines, awaitsText, emptyNestedItemEnter, headingBackspace, removeEmptyLine, removeIsland, selectIsland } from "./fluidCommands";
import { prepareFluidTransaction, projectFluidSource, type FluidProjection } from "./fluidProjection";
import { fluidSchema } from "./fluidSchema";
import { changeTo } from "./nearestForm";

// Empty lines in the rendered view: typing on one, taking one out, and
// making one a heading or a list, beside every kind of block. Each edit must
// be written, and change nothing but blank lines and what was typed.

const BLOCKS = {
  text: "Words.",
  heading: "## Head",
  list: "- one\n- two",
  numbers: "1. one\n2. two",
  quote: "> said",
  divider: "***",
  code: "```js\nlet a = 1\n```",
  table: "| a |\n| - |\n| b |",
  drawing: '<Drawing src="a.excalidraw" />',
  image: "![A](a.png)",
};
type Name = keyof typeof BLOCKS;
const names = Object.keys(BLOCKS) as Name[];
/** The block `below` under `above`: a list under one of its kind has other markers, or Markdown reads the two as one. */
const under = (above: Name, below: Name) =>
  above !== below ? BLOCKS[below] : BLOCKS[below].replace(/^- /gm, "* ").replace(/^(\d)\./gm, "$1)");
const { nodes } = fluidSchema;
const isEmpty = (node: PMNode) => node.type === nodes.paragraph && !node.content.size;

/** Write `steps`: the note's source after them, once it reads back as exactly the document they make. */
async function write(text: string, projection: FluidProjection, steps: readonly Step[], doc: PMNode) {
  const result = await prepareFluidTransaction({ text, format: "mdx", revision: 0 }, projection, steps.map((step) => step.toJSON()));
  expect(result.projection.doc.eq(doc), `${JSON.stringify(text)} -> ${JSON.stringify(result.text)}`).toBe(true);
  return result.text;
}
const run = (state: EditorState, command: Command) => {
  let made: Transaction | undefined;
  expect(command(state, (tr) => { made = tr; })).toBe(true);
  return made!;
};
/** The first empty line of a document: the position in it. */
const emptyLine = (doc: PMNode) => {
  let at = -1;
  doc.forEach((node, offset) => { if (at < 0 && isEmpty(node)) at = offset + 1; });
  return at;
};
const caret = (doc: PMNode, at: number) => EditorState.create({ doc, selection: TextSelection.create(doc, at) });

describe("a new line with text in it", () => {
  const line = fluidSchema.nodes.paragraph.create(null, fluidSchema.text("New."));
  const at = (doc: PMNode, index: number) => { let pos = 0; for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize; return pos; };
  const added = async (text: string, index: number) => {
    const projection = await projectFluidSource(text, "mdx");
    const tr = new Transform(projection.doc).insert(at(projection.doc, index), line);
    return write(text, projection, tr.steps, tr.doc);
  };

  test("goes under, over and between any blocks, with only the blank lines it needs", async () => {
    for (const above of names) {
      const A = BLOCKS[above];
      expect(await added(A, 1)).toBe(`${A}\n\nNew.`);
      expect(await added(`${A}\n`, 1)).toBe(`${A}\n\nNew.\n`);
      expect(await added(`${A}\n`, 0)).toBe(`New.\n\n${A}\n`);
      for (const below of names) expect(await added(`${A}\n\n${under(above, below)}\n`, 1), `${above}, ${below}`).toBe(`${A}\n\nNew.\n\n${under(above, below)}\n`);
    }
  });

  test("goes after frontmatter, and after code the note does not show", async () => {
    expect(await added("---\ntitle: x\n---\n\n***\n", 0)).toBe("---\ntitle: x\n---\n\nNew.\n\n***\n");
    expect(await added('<Drawing src="a.excalidraw" />\n\n{/* a remark */}\n', 1)).toBe('<Drawing src="a.excalidraw" />\n\n{/* a remark */}\n\nNew.\n');
  });
});

describe("an empty line", () => {
  test("takes text whatever the number of blank lines there", async () => {
    for (const above of names) for (const below of ["text", "list", "drawing"] as const) for (let breaks = 4; breaks <= 8; breaks++) {
      const text = `${BLOCKS[above]}${"\n".repeat(breaks)}${under(above, below)}\n`;
      const projection = await projectFluidSource(text, "mdx");
      const typed = caret(projection.doc, emptyLine(projection.doc)).tr.insertText("New.");
      const written = await write(text, projection, typed.steps, typed.doc);
      expect(written.replace(/\s+/g, " ")).toBe(`${BLOCKS[above]} New. ${under(above, below)} `.replace(/\s+/g, " "));
    }
  });

  test("at the end of a note takes text whatever the number of line breaks there", async () => {
    for (const name of names) for (let breaks = 1; breaks <= 8; breaks++) for (const newline of ["\n", "\r\n"]) {
      const text = `${BLOCKS[name]}${"\n".repeat(breaks)}`.replaceAll("\n", newline);
      const projection = await projectFluidSource(text, "mdx");
      const last = projection.doc.lastChild!;
      // On the empty line there, or on a new one.
      const tr = isEmpty(last)
        ? caret(projection.doc, projection.doc.content.size - 1).tr.insertText("New.")
        : new Transform(projection.doc).insert(projection.doc.content.size, nodes.paragraph.create(null, fluidSchema.text("New.")));
      const written = (await write(text, projection, tr.steps, tr.doc)).replaceAll("\r\n", "\n");
      expect(written.startsWith(`${BLOCKS[name]}\n\n`) && written.trimEnd().endsWith("\nNew."), JSON.stringify([text, written])).toBe(true);
    }
  });

  test("is taken out by Backspace and Delete, which change nothing else", async () => {
    for (const above of names) for (const below of names) for (const direction of [-1, 1] as const) {
      const text = `${BLOCKS[above]}\n\n\n\n${under(above, below)}\n`;
      const projection = await projectFluidSource(text, "mdx");
      const made = run(caret(projection.doc, emptyLine(projection.doc)), removeEmptyLine(direction));
      expect(await write(text, projection, made.steps, made.doc), `${above}, ${below}, ${direction}`).toBe(`${BLOCKS[above]}\n\n${under(above, below)}\n`);
      // An object or a divider beside it is selected, never entered.
      const beside = made.doc.resolve(made.selection.from);
      expect(made.selection instanceof NodeSelection || beside.parent.isTextblock).toBe(true);
    }
  });

  test("becomes a heading, a list or a quote in one step", async () => {
    const forms: [string, Command][] = [
      ["#", (state, dispatch) => { dispatch?.(state.tr.setBlockType(state.selection.from, undefined, nodes.heading, { level: 1 })); return true; }],
      ["-", wrapInList(nodes.bullet_list)],
      ["1.", wrapInList(nodes.ordered_list)],
      [">", wrapIn(nodes.blockquote)],
    ];
    for (const above of names) for (const below of [...names, null]) for (const [mark, command] of forms) {
      const text = `${BLOCKS[above]}\n\n${mark === "#" ? "\\#" : mark === "-" ? "\\-" : mark === "1." ? "1\\." : "\\>"}${below ? `\n\n${BLOCKS[below]}` : ""}\n`;
      const projection = await projectFluidSource(text, "mdx");
      const index = above === "image" || above === "text" ? 1 : [...projection.doc.children].findIndex((node) => node.textContent === mark);
      let at = 1;
      for (let i = 0; i < index; i++) at += projection.doc.child(i).nodeSize;
      const state = caret(projection.doc, at + mark.length);
      const made = run(state.apply(state.tr.delete(at, at + mark.length)), command);
      await write(text, projection, changeTo(projection.doc, made.doc).steps, made.doc);
    }
  });
});

test("a paragraph emptied beside an empty line, or over a list, is written", async () => {
  for (const text of ["Gone.\n\n\n\nBelow.\n", "Above.\n\n\n\nGone.\n", "Gone.\n\n- one\n", "Above.\n\n\n\nGone.\n\n<Drawing src=\"a.excalidraw\" />\n"]) {
    const projection = await projectFluidSource(text, "mdx");
    let at = -1;
    projection.doc.forEach((node, offset) => { if (node.textContent === "Gone.") at = offset + 1; });
    const tr = new Transform(projection.doc).delete(at, at + 5);
    // Where Markdown has no room for both lines, the edit goes without the caret's.
    const { doc } = tr;
    const kept = awaitsText({ doc, selection: TextSelection.create(doc, at) }) ? new Transform(doc).delete(at - 1, at + 1).doc : doc;
    const written = await write(text, projection, changeTo(projection.doc, kept).steps, kept);
    expect(written).not.toContain("Gone.");
  }
});

test("a line waits for text where Markdown has no empty paragraph", async () => {
  const waits = async (text: string, make: (state: EditorState) => Transaction, at: number) => {
    const { doc } = await projectFluidSource(text, "mdx");
    const tr = make(caret(doc, at));
    return awaitsText(tr);
  };
  const enter = (state: EditorState) => run(state, baseKeymap.Enter);
  // At the end of a quote's paragraph, and of an item's second one.
  expect(await waits("> said\n", enter, 6)).toBe(true);
  expect(await waits("- one\n\n  two\n", enter, 11)).toBe(true);
  // A new item and a new last line are empty in Markdown too.
  expect(await waits("Words.\n", enter, 7)).toBe(false);
  expect(await waits("Words.\n\n\n\nMore.\n", (state) => run(state, baseKeymap.Enter), 9)).toBe(true);
});

test("only empty lines count as nothing added", async () => {
  const { doc } = await projectFluidSource("One.\n\n***\n", "mdx");
  const with_ = (node: PMNode, at: number) => new Transform(doc).insert(at, node).doc;
  const paragraph = (text?: string) => nodes.paragraph.create(null, text ? fluidSchema.text(text) : null);
  expect(addsOnlyEmptyLines(doc, doc)).toBe(true);
  expect(addsOnlyEmptyLines(doc, with_(paragraph(), 6))).toBe(true);
  expect(addsOnlyEmptyLines(doc, with_(paragraph("  "), doc.content.size))).toBe(true);
  expect(addsOnlyEmptyLines(doc, with_(paragraph("x"), 6))).toBe(false);
  expect(addsOnlyEmptyLines(doc, new Transform(doc).delete(0, 6).doc)).toBe(false);
});

test("Backspace after an object and Delete before one select it", async () => {
  const { doc } = await projectFluidSource("One.\n\n<Drawing src=\"a.excalidraw\" />\n\nTwo.\n", "mdx");
  const before = run(caret(doc, 5), selectIsland(1)).selection, after = run(caret(doc, 8), selectIsland(-1)).selection;
  for (const selection of [before, after]) {
    expect(selection).toBeInstanceOf(NodeSelection);
    expect(selection.from).toBe(6);
  }
  // Not from the middle of the words, nor beside other text.
  expect(selectIsland(1)(caret(doc, 3))).toBe(false);
  expect(selectIsland(-1)(caret(doc, 1))).toBe(false);
});

test("Backspace takes a first or an empty heading back to text", async () => {
  const back = async (text: string, at: number) => {
    const projection = await projectFluidSource(text, "mdx");
    const state = caret(projection.doc, at);
    if (!headingBackspace(state)) return null;
    const made = run(state, headingBackspace);
    return write(text, projection, made.steps, made.doc);
  };
  expect(await back("## Plan\n\nWords.\n", 1)).toBe("Plan\n\nWords.\n");
  expect(await back("Words.\n\n## \n", 9)).not.toBeNull();
  // Any other heading joins the block above, as before.
  expect(await back("Words.\n\n## Plan\n", 9)).toBeNull();
  expect(await back("## Plan\n", 3)).toBeNull();
});

test("Enter on an empty item in the middle of a nested list moves it out a level", async () => {
  const text = "- a\n  - b\n  - \n  - c\n- d\n";
  const projection = await projectFluidSource(text, "mdx");
  let at = -1;
  projection.doc.descendants((node, pos) => { if (isEmpty(node)) at = pos + 1; });
  const made = run(caret(projection.doc, at), chainCommands(emptyNestedItemEnter, baseKeymap.Enter));
  expect(await write(text, projection, made.steps, made.doc)).toBe("- a\n  - b\n- \n  - c\n- d\n");
});

describe("a selected drawing, table, component or picture is deleted", () => {
  const { object, inline_object } = nodes;
  const select = (doc: PMNode, nth = 0) => {
    const at: number[] = [];
    doc.descendants((node, pos) => { if (node.type === object || node.type === inline_object) at.push(pos); });
    return EditorState.create({ doc, selection: NodeSelection.create(doc, at[nth]) });
  };
  const remove = async (text: string, nth = 0) => {
    const projection = await projectFluidSource(text, "mdx");
    const made = run(select(projection.doc, nth), removeIsland);
    return (await prepareFluidTransaction({ text, format: "mdx", revision: 0 }, projection, made.steps.map((step) => step.toJSON()))).text;
  };
  const component = '<Alert title="Note">Careful.</Alert>';
  for (const island of [BLOCKS.drawing, BLOCKS.table, BLOCKS.code, BLOCKS.image, component])
    test(island.split("\n")[0], async () => {
      for (const above of names)
        for (const below of names) {
          const note = `${BLOCKS[above]}\n\n${island}\n\n${under(above, below)}\n`;
          // Blocks above it in the note may be islands too.
          const doc = (await projectFluidSource(BLOCKS[above], "mdx")).doc;
          let before = 0;
          doc.descendants((node) => { if (node.type === object || node.type === inline_object) before++; });
          expect(await remove(note, before), note).toBe(`${BLOCKS[above]}\n\n${under(above, below)}\n`);
        }
      expect(await remove(`Top\n\n${island}\n`)).toBe("Top\n");
      expect(await remove(`${island}\n\nEnd\n`)).toBe("End\n");
      expect((await remove(`${island}\n`)).trim()).toBe("");
      expect((await remove(island)).trim()).toBe("");
      // One of several alike.
      expect(await remove(`${island}\n\nWords.\n\n${island}\n`)).toBe(`Words.\n\n${island}\n`);
    });
  test("a picture among words leaves them, and source the note does not show stays", async () => {
    expect(await remove("One ![A](a.png) two.\n")).toBe("One  two.\n");
    expect(await remove(`Top\n\n${BLOCKS.drawing}\n\nexport const a = 1\n\nEnd\n`)).toContain("export const a = 1");
  });
  test("one in a list or a quote stays", async () => {
    for (const note of ["> ```js\n> a\n> ```\n", "- one\n\n  ```js\n  a\n  ```\n"])
      expect(removeIsland(select((await projectFluidSource(note, "mdx")).doc))).toBe(false);
  });
});
