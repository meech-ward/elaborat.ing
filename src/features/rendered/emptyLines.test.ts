import { describe, expect, test } from "bun:test";
import { AllSelection, EditorState, NodeSelection, TextSelection, type Command, type Transaction } from "prosemirror-state";
import { baseKeymap, chainCommands, wrapIn } from "prosemirror-commands";
import { splitListItem, wrapInList } from "prosemirror-schema-list";
import type { Node as PMNode } from "prosemirror-model";
import { Transform, type Step } from "prosemirror-transform";
import { addsOnlyEmptyLines, awaitsText, emptyNestedItemEnter, headingBackspace, leftBreak, loneSpaces, removeEmptyLine, removeIsland, selectIsland, taskFrom } from "./fluidCommands";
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
/** An edit as the editor sends it: without a line break it leaves at the end of a paragraph, and the spaces after that. */
const sent = (tr: Transaction): { steps: readonly Step[]; doc: PMNode } => {
  const spaces = loneSpaces(tr.before, tr.doc);
  if (spaces) tr.delete(spaces.from, spaces.to);
  const left = leftBreak(tr.before, tr.doc);
  return left ? { steps: left.steps, doc: left.base } : tr;
};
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
      ["[ ]", taskFrom(false)],
      ["[x]", taskFrom(true)],
      [">", wrapIn(nodes.blockquote)],
    ];
    for (const above of names) for (const below of [...names, null]) for (const [mark, command] of forms) {
      const text = `${BLOCKS[above]}\n\n${mark === "1." ? "1\\." : `\\${mark}`}${below ? `\n\n${BLOCKS[below]}` : ""}\n`;
      const projection = await projectFluidSource(text, "mdx");
      const index = above === "image" || above === "text" ? 1 : [...projection.doc.children].findIndex((node) => node.textContent === mark);
      let at = 1;
      for (let i = 0; i < index; i++) at += projection.doc.child(i).nodeSize;
      const state = caret(projection.doc, at + mark.length);
      const made = run(state.apply(state.tr.delete(at, at + mark.length)), command);
      const written = await write(text, projection, changeTo(projection.doc, made.doc).steps, made.doc);
      if (mark.startsWith("[")) expect(written).toMatch(new RegExp(`^[-*+] \\[${mark[1]}\\]`, "m"));
    }
  });
});

test("a heading takes the level typed in front of its words", async () => {
  for (const [text, left] of [
    ["# ##Plan\n\nWords.\n", "## Plan\n\nWords.\n"],
    ["### #Plan *now* ###\n", "# Plan *now*\n"],
    ["##Plan\n===\n\nWords.\n", "## Plan\n\nWords.\n"],
    ["###Plan\n---\n", "### Plan\n"],
    ["> # ###Plan\n>\n> said\n", "> ### Plan\n>\n> said\n"],
    ["- one\n  # ##Plan\n- two\n", "- one\n  ## Plan\n- two\n"],
  ]) {
    const projection = await projectFluidSource(text, "mdx");
    let at = -1;
    projection.doc.descendants((node, pos) => { if (node.type === nodes.heading) at = pos; });
    const heading = projection.doc.nodeAt(at)!;
    const marks = /^#+/.exec(heading.textContent)![0].length;
    const next = new Transform(projection.doc).delete(at + 1, at + 1 + marks);
    next.setNodeMarkup(at, undefined, { ...heading.attrs, level: marks });
    expect(await write(text, projection, changeTo(projection.doc, next.doc).steps, next.doc), text).toBe(left);
  }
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

test("a space typed over the only word of a line goes where Markdown has no empty line, and the line waits for text", async () => {
  /** Whether the line waits for text once `put` is typed over "Alpha"; null when it goes to the note as it is. */
  const over = async (text: string, put = " ") => {
    const { doc } = await projectFluidSource(text, "mdx");
    let at = -1;
    doc.descendants((node, pos) => { if (node.text === "Alpha") at = pos; });
    const tr = caret(doc, at).tr.insertText(put, at, at + 5);
    const spaces = loneSpaces(tr.before, tr.doc);
    if (spaces) tr.delete(spaces.from, spaces.to);
    return spaces && awaitsText(tr);
  };
  for (const text of ["> Alpha\n>\n> more\n", "> more\n>\n> Alpha\n", "- top\n\n  Alpha\n- other\n", "- Alpha\n\n  more\n", `- ${BLOCKS.drawing}\n\n  Alpha\n`]) {
    expect(await over(text), text).toBe(true);
    expect(await over(text, "  "), text).toBe(true);
    expect(await over(text, " P"), text).toBeNull();
  }
  // Markdown has these empty, and formatted spaces.
  for (const text of ["Alpha\n", "## Alpha\n", "> Alpha\n", "- Alpha\n- other\n", "- top\n  - Alpha\n", "> **Alpha**\n>\n> more\n", "> `Alpha`\n>\n> more\n"])
    expect(await over(text), text).toBeNull();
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

test("Enter at the end of an item's second paragraph makes an item of what is under it", async () => {
  for (const [text, left] of [
    ["- one\n\n  second\n  - nested\n", "- one\n\n  second\n- \n  - nested\n"],
    ["1. one\n\n   second\n   - nested\n2. two\n", "1. one\n\n   second\n2. \n   - nested\n3. two\n"],
    ["- one\n\n  second\n\n  ```js\n  a\n  ```\n", "- one\n\n  second\n- \n  ```js\n  a\n  ```\n"],
  ]) {
    const projection = await projectFluidSource(text, "mdx");
    let at = -1;
    projection.doc.descendants((node, pos) => { if (node.isTextblock && node.textContent === "second") at = pos + 1 + node.content.size; });
    const made = run(caret(projection.doc, at), splitListItem(nodes.list_item, { checked: null }));
    expect(await write(text, projection, made.steps, made.doc)).toBe(left);
  }
});

test("what is written after the last line is a blank line below it, and the note's last line break stays its last", async () => {
  for (const above of ["Top\n\nEnd", "# End", "- one\n- two\n\nEnd"])
    for (const end of ["", "\n"]) {
      let text = above + end, projection = await projectFluidSource(text, "mdx"), at = projection.doc.content.size - 1;
      for (const key of ["Enter", "x", "Enter", "y"]) {
        const state = caret(projection.doc, at);
        const tr = key === "Enter" ? run(state, baseKeymap.Enter) : state.tr.insertText(key);
        text = await write(text, projection, tr.steps, tr.doc);
        projection = await projectFluidSource(text, "mdx");
        at = tr.selection.from;
      }
      expect(text).toBe(`${above}\n\nx\n\ny${end}`);
    }
});

test("the first block of a note that shows nothing keeps a blank line from the source above it", async () => {
  const { heading, bullet_list, list_item, paragraph } = nodes;
  const words = fluidSchema.text("x");
  const blocks = {
    "# x": heading.create({ level: 1 }, words),
    "# ": heading.create({ level: 1 }),
    "- x": bullet_list.create(null, list_item.create(null, paragraph.create(null, words))),
  };
  for (const above of ["---\ntitle: x\n---", "[1]: https://example.com", "export const a = 1", "{/* a comment */}"])
    for (const end of ["", "\n", "\n\n"])
      for (const [source, block] of Object.entries(blocks)) {
        const text = `${above}${end}`;
        const projection = await projectFluidSource(text, "mdx");
        const { steps, doc } = new Transform(projection.doc).replaceWith(0, projection.doc.content.size, block);
        expect(await write(text, projection, steps, doc)).toBe(`${above}\n\n${source}`);
      }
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
  test("a picture on a line of wrapped text goes, wherever it is on the line", async () => {
    for (const [note, left] of [
      ["One ![A](a.png)\ntwo.\n", "One&#32;\ntwo.\n"],
      ["One\n![A](a.png) two.\n", "One\n two.\n"],
      ["- One **![A](a.png)**\n  two.\n- three\n", "- One&#32;\n  two.\n- three\n"],
      // Alone on its line, as badges are, it leaves the line, or at the end none.
      ["![A](a.png)\n![B](b.png)\n", "&#10;![B](b.png)\n"],
      ["> One\n> ![A](a.png)\n> two.\n", "> One\n> &#10;two.\n"],
      ["One\n![A](a.png)\n", "One\n"],
      ["One\n![A](a.png) \n\nEnd.\n", "One\n\nEnd.\n"],
    ]) {
      const projection = await projectFluidSource(note, "mdx");
      const { steps } = sent(run(select(projection.doc), removeIsland));
      expect((await prepareFluidTransaction({ text: note, format: "mdx", revision: 0 }, projection, steps.map((step) => step.toJSON()))).text, note).toBe(left);
    }
  });
  test("one in a list or a quote goes, and the rest of it stays", async () => {
    for (const [note, left] of [
      ["> ```js\n> a\n> ```\n", "> \n"],
      ["> ![A](a.png)\n", "> \n"],
      ["> before\n>\n> ```js\n> a\n> ```\n>\n> after\n", "> before\n>\n> after\n"],
      ["> - one\n>\n>   ```js\n>   a\n>   ```\n> - two\n", "> - one\n> - two\n"],
      ["- one\n\n  ```js\n  a\n  ```\n\n  more\n- two\n", "- one\n\n  more\n- two\n"],
      ["1. one\n\n   ![A](a.png)\n\n   more\n2. two\n", "1. one\n\n   more\n2. two\n"],
      ["- [ ] one\n\n  | A |\n  | --- |\n  | x |\n- [x] two\n", "- [ ] one\n- [x] two\n"],
      // One that starts an item, right after its marker.
      ["- ```js\n  a\n  ```\n- two\n", "- \n- two\n"],
      ["- ```js\n  a\n  ```\n\n  text\n", "- text\n"],
      ["- ```js\n  a\n  ```\n  - in\n", "- \n  - in\n"],
    ])
      expect(await remove(note)).toBe(left);
  });
});

describe("a selection with drawings, tables, code or pictures in it", () => {
  const { object, inline_object } = nodes;
  const drawing = BLOCKS.drawing;
  const NOTES = {
    page: `# Plan\n\nIntro *text* here.\n\n${drawing}\n\nMiddle.\n\n${BLOCKS.table}\n\n- one\n- two\n\n${BLOCKS.code}\n\nEnd.\n`,
    list: "Top.\n\n- one\n\n  ```js\n  a\n  ```\n- two\n  - deep\n\n    ![A](a.png)\n\n    after\n- three\n\nEnd.\n",
    quote: "Top.\n\n> before\n>\n> ```js\n> a\n> ```\n>\n> after\n\nEnd.\n",
    pictures: "One ![A](a.png) two **bold ![B](b.png) more** end.\n\n![C](c.png)\n\nLast.\n",
    wrapped: "One ![A](a.png)\ntwo *it* ![B](b.png) more\nend.\n\n![C](c.png)\nLast\nline.\n",
    alike: `A\n\n${drawing}\n\nB\n\n${drawing}\n\nC\n\n${drawing}\n\nD\n`,
  };
  for (const [name, text] of Object.entries(NOTES))
    test(`is deleted, or typed over, and nothing else changes: ${name}`, async () => {
      const projection = await projectFluidSource(text, "mdx");
      const { doc, mapping } = projection;
      const at: number[] = [];
      // The start, a middle and the end of every line of text.
      doc.descendants((node, pos) => {
        if (node.isTextblock) for (const offset of new Set([0, node.content.size >> 1, node.content.size])) at.push(pos + 1 + offset);
      });
      const holds = (from: number, to: number) => {
        let found = false;
        doc.nodesBetween(from, to, (node) => { found ||= node.type === object || node.type === inline_object; });
        return found;
      };
      let made = 0;
      for (const selection of [new AllSelection(doc), ...at.flatMap((from) => at.filter((to) => to > from && holds(from, to)).map((to) => TextSelection.create(doc, from, to)))])
        for (const typed of ["", "x"]) {
          const { tr } = EditorState.create({ doc, selection });
          if (typed) tr.insertText(typed);
          else tr.deleteSelection();
          // The editor keeps an empty line Markdown has no form for to itself.
          if (awaitsText(tr)) continue;
          const { steps, doc: wanted } = sent(tr);
          const next = await prepareFluidTransaction({ text, format: "mdx", revision: 0 }, projection, steps.map((step) => step.toJSON()));
          const { $from, $to } = selection;
          const before = $from.depth ? text.slice(0, mapping.roots[$from.index(0)].from).trimEnd() : "";
          const after = $to.depth ? text.slice(mapping.roots[$to.index(0)].to).trimEnd() : "";
          expect(next.text.startsWith(before) && next.text.trimEnd().endsWith(after), `${JSON.stringify(typed)} over ${selection.from} to ${selection.to}: ${JSON.stringify(next.text)}`).toBe(true);
          // As in the editor, but for the names of islands alike after one that went, and spaces at the start of a line, which Markdown drops.
          const words = (doc: PMNode) => doc.textBetween(0, doc.content.size, "\n", "*").replace(/^[ \t]+/gm, "");
          expect(words(next.projection.doc)).toBe(words(wanted));
          made++;
        }
      expect(made).toBeGreaterThan(20);
    }, 30_000);
  test("the whole note goes but for its frontmatter", async () => {
    const text = `---\ntitle: x\n---\n\n# Plan\n\n${drawing}\n\n${BLOCKS.table}\n`;
    const projection = await projectFluidSource(text, "mdx");
    const over = async (typed: string) => {
      const { tr } = EditorState.create({ doc: projection.doc, selection: new AllSelection(projection.doc) });
      if (typed) tr.insertText(typed);
      else tr.deleteSelection();
      return (await prepareFluidTransaction({ text, format: "mdx", revision: 0 }, projection, tr.steps.map((step) => step.toJSON()))).text;
    };
    expect((await over("")).trimEnd()).toBe("---\ntitle: x\n---");
    expect(await over("x")).toBe("---\ntitle: x\n---\n\nx\n");
  });
  test("source between the blocks that the note does not show stops it", async () => {
    const text = `Top.\n\nexport const a = 1\n\n${drawing}\n\nEnd.\n`;
    const projection = await projectFluidSource(text, "mdx");
    const { tr } = EditorState.create({ doc: projection.doc, selection: new AllSelection(projection.doc) });
    await expect(prepareFluidTransaction({ text, format: "mdx", revision: 0 }, projection, tr.deleteSelection().steps.map((step) => step.toJSON()))).rejects.toThrow("unrendered source");
  });
});
