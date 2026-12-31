import { expect, test } from "bun:test";
import { AddMarkStep, RemoveMarkStep, ReplaceStep, Transform } from "prosemirror-transform";
import { Slice, Fragment, type Mark, type Node as PMNode } from "prosemirror-model";
import { fluidSchema } from "./fluidSchema";
import { codeFenceFromParagraph, projectFluidSource, prepareFluidTransaction } from "./fluidProjection";
import { applySourcePatches } from "../document";
import {
  fluidPositionForSourceOffset,
  fluidSelectionForSourceOffset,
  fluidSourceOffsetForPosition,
  fluidSourceSelection,
} from "./fluidProjection";
import {
  EditorState,
  TextSelection,
  type Command,
  type Transaction,
} from "prosemirror-state";
import {
  splitListItem,
  liftListItem,
  sinkListItem,
  wrapInList,
} from "prosemirror-schema-list";
import { awaitsText, emptyListBackspace, keepingEmptyParagraphs, quoteStartEnter } from "./fluidCommands";
import { changeTo, formatCode } from "./nearestForm";
import { baseKeymap, setBlockType, splitBlock, toggleMark } from "prosemirror-commands";

const guard = "export const preserved = 7;\n\n{/* keep  this comment */}\n\n";
const tail = "\n\n<Counter initial={preserved} />\n\nUntouched tail.";
const replace = (from: number, to: number, text: string) =>
  new ReplaceStep(
    from,
    to,
    new Slice(
      text ? Fragment.from(fluidSchema.text(text)) : Fragment.empty,
      0,
      0,
    ),
  ).toJSON();
const insert = (at: number, text: string) => replace(at, at, text);
/** Text typed at `at`, with the formatting the editor gives it there. */
const typed = ({ doc }: { doc: PMNode }, at: number, text: string) =>
  new ReplaceStep(at, at, new Slice(Fragment.from(fluidSchema.text(text, doc.resolve(at).marks())), 0, 0)).toJSON();
async function edit(text: string, steps: readonly unknown[]) {
  const projection = await projectFluidSource(text, "mdx");
  return prepareFluidTransaction(
    { text, revision: 3, format: "mdx" },
    projection,
    steps,
  );
}

test.each([
  ["", 1, "import taxes are high", " import taxes are high"],
  ["", 1, "export it", " export it"],
  ["One.\n\ntaxes\n\nTwo.\n", 7, "import ", "One.\n\n import taxes\n\nTwo.\n"],
  ["- a\n", 4, " import b", "- a import b\n"],
])("a paragraph of an MDX note can start with import or export: %p at %p, %p", async (text, at, words, result) => {
  let projection = await projectFluidSource(text, "mdx");
  for (const character of words) projection = (await prepareFluidTransaction({ text: projection.text, format: "mdx", revision: 0 }, projection, [insert(at++, character)])).projection;
  expect(projection.text).toBe(result);
  // Written again as another block and back, it has one space still.
  const { heading, paragraph } = fluidSchema.nodes;
  for (const type of [heading, paragraph, heading, paragraph]) {
    const state = EditorState.create({ doc: projection.doc });
    let steps: unknown[] = [];
    setBlockType(type)(state.apply(state.tr.setSelection(TextSelection.create(state.doc, Math.min(at, state.doc.content.size)))), (tr) => (steps = tr.steps.map((step) => step.toJSON())));
    if (steps.length) projection = (await prepareFluidTransaction({ text: projection.text, format: "mdx", revision: 0 }, projection, steps)).projection;
  }
  expect(projection.text).toBe(result);
});

test("a link's address is written plainly where it can be", async () => {
  for (const [href, written] of [["https://a.com/b_c?d=1#e", "https://a.com/b_c?d=1#e"], ["https://a.com/b_(c)", "<https://a.com/b_(c)>"], ["images/my cat.png", "<images/my cat.png>"], ["https://a.com/?a&copy", "<https://a.com/?a&copy>"]]) {
    const next = await edit("See this", [new AddMarkStep(5, 9, fluidSchema.marks.link.create({ href })).toJSON()]);
    expect(next.text).toBe(`See [this](${written})`);
  }
});

test("ordinary typing retains intermediate trailing spaces and following letters", async () => {
  let projection = await projectFluidSource("", "mdx");
  let expected = "";
  for (const character of "An empty document can begin.") {
    const position = 1 + expected.length;
    expected += character;
    const accepted = await prepareFluidTransaction(
      { text: projection.text, format: "mdx", revision: expected.length },
      projection,
      [replace(position, position, character)],
    );
    expect(accepted.text).toBe(expected);
    expect(accepted.projection.doc.textContent).toBe(expected);
    projection = accepted.projection;
  }
});

test("typing in a terminal picker paragraph preserves existing four-newline gap", async () => {
  const text = guard + "<Counter initial={preserved} />\n\n\n\n";
  let projection = await projectFluidSource(text, "mdx");
  let expected = text;
  for (const character of "After component.") {
    const position = fluidPositionForSourceOffset(projection, expected.length)!;
    expected += character;
    const accepted = await prepareFluidTransaction(
      { text: projection.text, format: "mdx", revision: expected.length },
      projection,
      [replace(position, position, character)],
    );
    expect(accepted.text).toBe(expected);
    projection = accepted.projection;
  }
});

test("decoded escapes/entities remain source-mapped and unrelated MDX stays exact", async () => {
  const text = guard + "A &amp; B \\*literal\\* and &#x1F642;." + tail;
  const projection = await projectFluidSource(text, "mdx");
  expect(projection.doc.firstChild!.textContent).toBe(
    "A & B *literal* and 🙂.",
  );
  const next = await prepareFluidTransaction(
    { text, revision: 3, format: "mdx" },
    projection,
    [replace(3, 4, "plus")],
  );
  expect(next.text).toBe(text.replace("&amp;", "plus"));
});

for (const format of ["md", "mdx"] as const) {
  test(`an address in brackets keeps its place in the source, so all of its paragraph can be edited, in ${format}`, async () => {
    const url = "https://example.com/page";
    const text = `> [Review here: ${url}]\n\n[See **${url}** here]\n\nOrdinary ${url}\n`;
    const projection = await projectFluidSource(text, format);
    expect(projection.islands).toEqual([]);
    expect(projection.doc.textBetween(0, projection.doc.content.size, "\n")).toBe(`[Review here: ${url}]\n[See ${url} here]\nOrdinary ${url}`);
    for (const word of ["Review", "here]", "page]", "page** here"]) {
      const pos = fluidPositionForSourceOffset(projection, text.indexOf(word))!;
      const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, [typed(projection, pos, "x")]);
      expect(next.text).toBe(text.replace(word, `x${word}`));
    }
  });

  // Each key is one edit, as at a person's pace.
  test(`punctuation is written as it is typed, and escaped only where Markdown would read it, in ${format}`, async () => {
    const keys = async (text: string, words: string, at?: (doc: PMNode) => number) => {
      let projection = await projectFluidSource(text, format);
      let pos = at ? at(projection.doc) : TextSelection.atEnd(projection.doc).from;
      for (const key of words) {
        const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, [typed(projection, pos++, key)]);
        expect(next.nearest).toBeNull();
        ({ text, projection } = next);
      }
      return text;
    };
    for (const words of [" a well-known R&D note!", " 2 + 2 = 4, 5 * 3 > 9", " C# and #tag, ~5 | snake_case", " [x] and [ ] and !", " - dash", " 1. one"])
      expect(await keys("Go\n", words)).toBe(`Go${words}\n`);
    for (const [text, words, written] of [
      ["Go\n", " _so_ *so*", "Go _so\\_ *so\\*\n"],
      ["Go\n", " &amp; <b", "Go &amp;amp; \\<b\n"],
      ["## C\n", " #", "## C \\#\n"],
    ])
      expect(await keys(text, words)).toBe(written);
    const start = () => 1;
    expect(await keys("x\n", "-", start)).toBe("-x\n");
    expect(await keys("x\n", "- ", start)).toBe("\\- x\n");
    expect(await keys("[a](b)\n", "!", start)).toBe("\\![a](b)\n");
    // A mark alone on its line is a list's or a heading's; with a letter right after it, it is text.
    for (const [line, words, written] of [
      ["\\+", "1 or 2", "+1 or 2"], ["\\-", "5", "-5"], ["\\#", "tag", "#tag"], ["\\##", "x", "##x"], ["1\\.", "5", "1.5"], ["2\\)", "a", "2)a"],
      ["- \\+", "1", "- +1"], ["> \\#", "a", "> #a"], ["\\+", " 1", "\\+ 1"], ["\\#", " a", "\\# a"], ["Go\n\\-", "-", "Go\n-\\-"], ["\\--", "-", "\\---"],
    ])
      expect(await keys(`${line}\n`, words)).toBe(`${written}\n`);
  });

  test(`text that reads as something else in its new place is escaped there, in ${format}`, async () => {
    const edited = async (text: string, change: (tr: Transform, doc: PMNode) => Transform) => {
      const projection = await projectFluidSource(text, format);
      const tr = change(new Transform(projection.doc), projection.doc);
      const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
      expect(next.projection.doc.eq(tr.doc)).toBe(true);
      return next.text;
    };
    const { bullet_list, list_item } = fluidSchema.nodes;
    expect(await edited("[ ] milk\n", (tr, doc) => tr.wrap(doc.resolve(1).blockRange()!, [{ type: bullet_list }, { type: list_item }]))).toBe("- \\[ \\] milk\n");
    for (const mark of ["- ", "> ", "+ ", "* ", "# ", "1. "]) {
      const escaped = mark.replace(/[-+*>#.]/, "\\$&");
      expect(await edited(`5 ${mark}2 **b**\n`, (tr) => tr.split(3))).toBe(`5 \n\n${escaped}2 **b**\n`);
    }
  });

  // The parser reads half of the emoji there, which is no punctuation to it.
  test(`an emoji beside bold text that ends or starts in punctuation is accepted in ${format}`, async () => {
    for (const [text, at, written] of [
      ["**Big news!** ok\n", 10, "**Big news!**&#127881; ok\n"],
      ["Go **!now**\n", 4, "Go &#127881;**!now**\n"],
      ["*wow*\n", 4, "*wow*🎉\n"],
    ] as const) {
      const projection = await projectFluidSource(text, format);
      const tr = new Transform(projection.doc).insert(at, fluidSchema.text("🎉"));
      const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
      expect(next.text).toBe(written);
      expect(next.projection.doc.eq(tr.doc)).toBe(true);
    }
  });

  test(`the empty line under a table, code or text that ends the note becomes a heading or a list in ${format}`, async () => {
    const { bullet_list, heading } = fluidSchema.nodes;
    for (const block of ["| a | b |\n| --- | --- |\n| c | d |", "```js\nx\n```", "Text"])
      for (const blank of ["\n\n", "\n\n\n", "\n\n\n\n"])
        for (const [command, marker] of [[setBlockType(heading, { level: 2 }), "## "], [wrapInList(bullet_list), "- "]] as const) {
          const text = block + blank;
          const projection = await projectFluidSource(text, format);
          const state = EditorState.create({ doc: projection.doc, selection: TextSelection.atEnd(projection.doc) });
          let tr!: Transaction;
          command(state, (made) => { tr = made; });
          const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
          expect(next.projection.doc.eq(tr.doc)).toBe(true);
          // An empty line takes two line breaks, and one more is the note's last.
          expect(next.text).toBe(`${block}${"\n".repeat(blank.length - (blank.length % 2))}${marker}${"\n".repeat(blank.length % 2)}`);
        }
  });

  // Bold and the others as the toolbar makes them. In what is selected, "/" is
  // a line break the note has a mark for and "@" an image.
  for (const [text, selected, written] of [
    ["a\\\nb c\n", "a/b", { strong: "**a\\\nb** c\n", em: "*a\\\nb* c\n", strike: "~~a\\\nb~~ c\n", code: "`a`\\\n`b` c\n" }],
    ["- a  \n  b\n", "a/b", { strong: "- **a\\\n  b**\n" }],
    // Code is on one line; the others keep the lines, and what a list or a quote has before them.
    ["One\ntwo x\n", "One\ntwo", { strong: "**One\ntwo** x\n", code: "`One two` x\n" }],
    ["- One\n  two x\n", "One\ntwo", { em: "- *One\n  two* x\n", code: "- `One two` x\n" }],
    ["> One\n> two x\n", "One\ntwo", { strike: "> ~~One\n> two~~ x\n", code: "> `One two` x\n" }],
    ["> One\ntwo x\n", "One\ntwo", { strong: "> **One\ntwo** x\n" }],
    // An address that is a link by itself, written out where it cannot stay one.
    ["See www.a.com now\n", "www.a.com", { strong: "See **[www.a.com](http://www.a.com)** now\n", code: "See `www.a.com` now\n" }],
    ["See www.a.com now\n", "www", { em: "See [*www*.a.com](http://www.a.com) now\n", code: "See `www`[.a.com](http://www.a.com) now\n" }],
    ["me@a.com ok\n", "me@a.com", { strike: "~~[me@a.com](mailto:me@a.com)~~ ok\n", code: "`me@a.com` ok\n" }],
    ["See [our site](https://a.com) now\n", "See our", { code: "`See our`[ site](https://a.com) now\n" }],
    // Beside bold text that a letter follows.
    ["a **b**c\n", "a b", { em: "*a **b***c\n", strike: "~~a **b**~~&#99;\n" }],
    ["Open [`file`](readme.md) ![icon](icon.png)\n", "@", { strong: "Open [`file`](readme.md) **![icon](icon.png)**\n" }],
    ["a [![photo](a.png)](details.md) z\n", "a @ z", { code: "`a `[![photo](a.png)](details.md)` z`\n" }],
    // An image keeps its source; code holds none.
    ["a ![i](i.png) b\n", "a @ b", { strong: "**a ![i](i.png) b**\n", code: "`a `![i](i.png)` b`\n" }],
    ["a ![i](i.png) b\n", "@", { em: "a *![i](i.png)* b\n", code: "a ![i](i.png) b\n" }],
    ["**a ![i](i.png) b**\n", "a @ b", { strong: "a ![i](i.png) b\n" }],
    ["- one ![i](i.png)\n  two\n", "one @\ntwo", { strong: "- **one ![i](i.png)\n  two**\n" }],
  ] as Array<[string, string, Partial<Record<"strong" | "em" | "strike" | "code", string>>]>)
    for (const [mark, source] of Object.entries(written))
      test(`${mark} over ${JSON.stringify(selected)} in ${JSON.stringify(text)} is written, in ${format}`, async () => {
        const projection = await projectFluidSource(text, format);
        projection.doc.check();
        let shown = "";
        const at: number[] = [];
        projection.doc.descendants((node, pos) => {
          const characters = node.text ?? (node.type.name === "hard_break" ? "/" : node.isInline ? "@" : "");
          for (let i = 0; i < characters.length; i++) at.push(pos + i);
          shown += characters;
        });
        const from = shown.indexOf(selected);
        const state = EditorState.create({ doc: projection.doc, selection: TextSelection.create(projection.doc, at[from], at[from + selected.length - 1] + 1) });
        let tr!: Transaction;
        expect(toggleMark(fluidSchema.marks[mark])(state, (made) => { tr = made; })).toBe(true);
        const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
        expect(next.text).toBe(source);
        // The same text shows, and what is written reads back as it is.
        expect(next.projection.doc.textContent).toBe(mark === "code" ? projection.doc.textContent.replace("\n", " ") : projection.doc.textContent);
        expect((await projectFluidSource(next.text, format)).doc.eq(next.projection.doc)).toBe(true);
      });

  test(`confirming Code on linked bold text leaves the caret inside it, in ${format}`, async () => {
    const text = "[**plan**](draft.md)";
    const projection = await projectFluidSource(text, format);
    const state = EditorState.create({ doc: projection.doc, selection: TextSelection.create(projection.doc, 1, 5) });
    let tr!: Transaction;
    toggleMark(fluidSchema.marks.code)(state, (made) => { tr = made; });
    formatCode(tr, tr.steps);
    const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
    expect(next.text).toBe("`plan`");
    expect(changeTo(tr.doc, next.projection.doc).mapping.map(3)).toBe(3);
    expect(tr.doc.eq(next.projection.doc)).toBe(true);
  });

  test(`Code agrees with the writer across all selected paragraphs, in ${format}`, async () => {
    const text = "[**plan**](draft.md)\n\nmore";
    const projection = await projectFluidSource(text, format);
    const state = EditorState.create({ doc: projection.doc, selection: TextSelection.create(projection.doc, 1, projection.doc.content.size - 1) });
    let tr!: Transaction;
    toggleMark(fluidSchema.marks.code)(state, (made) => { tr = made; });
    formatCode(tr);
    const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
    expect(changeTo(tr.doc, next.projection.doc).mapping.map(3)).toBe(3);
    expect(tr.doc.eq(next.projection.doc)).toBe(true);
  });

  test(`a line break in a link's text leaves one link, in ${format}`, async () => {
    const text = "See [**one** two](https://a.com) x\n";
    const projection = await projectFluidSource(text, format);
    const at = fluidPositionForSourceOffset(projection, text.indexOf("two"))!;
    const tr = new Transform(projection.doc).insert(at, fluidSchema.nodes.hard_break.create());
    const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
    expect(next.text).toBe("See [**one** \\\ntwo](https://a.com) x\n");
    expect(next.projection.doc.eq(tr.doc)).toBe(true);
  });

  test(`a paragraph with a line break becomes a heading on one line, in ${format}`, async () => {
    const text = "One\\\n**two**\n\nMore.\n";
    const projection = await projectFluidSource(text, format);
    const tr = new Transform(projection.doc).setBlockType(1, undefined, fluidSchema.nodes.heading, { level: 2 });
    const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
    expect(next.text).toBe("## One **two**\n\nMore.\n");
  });

  test(`text typed right before formatted text on a wrapped line leaves the lines as they are, in ${format}`, async () => {
    for (const [text, before, written] of [
      ["- one\n    two **bold** x\n", "bold", "- one\n    two x**bold** x\n"],
      ["> one\n> two `code` x\n", "code", "> one\n> two x`code` x\n"],
    ]) {
      const projection = await projectFluidSource(text, format);
      const at = fluidPositionForSourceOffset(projection, text.indexOf(before))!;
      const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, [new ReplaceStep(at, at, new Slice(Fragment.from(fluidSchema.text("x")), 0, 0)).toJSON()]);
      expect(next.text).toBe(written);
    }
  });

  // Markdown makes a link of an address by itself and has no escapes in it.
  // Each key is one edit, as at a person's pace; `address` is what is typed and what the source then holds.
  for (const [address, href, note = "Go.\n", written = address] of [
    ["https://my-site.com/a_b?c=1&d=2#e", "https://my-site.com/a_b?c=1&d=2#e"],
    ["http://localhost:3000/~me", "http://localhost:3000/~me"],
    ["www.example.com/a*b", "http://www.example.com/a*b"],
    ["me@example.com", "mailto:me@example.com"],
    ["https://example.com/a_b", "https://example.com/a_b", "- one\n- two **Go.** three\n"],
    ["<https://example.com>", "https://example.com", "Go.\n", "\\<https://example.com&gt;"],
    ["my_host.b_c https://a_b/c_d", null],
  ] as Array<[string, string | null, string?, string?]>)
    test(`every key of ${address} is written, in ${format}${note === "Go.\n" ? "" : ", in bold in a list"}`, async () => {
      let text = note, projection = await projectFluidSource(text, format);
      let caret = fluidPositionForSourceOffset(projection, text.indexOf("Go.") + 3)!;
      for (const key of ` ${address}`) {
        const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, [typed(projection, caret, key)]);
        // The caret stays right after the key, also when the editor takes the link.
        expect(next.nearest?.(caret + 1) ?? caret + 1).toBe(caret + 1);
        ({ text, projection } = next);
        caret++;
      }
      expect(text).toBe(note.replace("Go.", `Go. ${written}`));
      const links: unknown[] = [];
      projection.doc.descendants((node) => void node.marks.forEach((mark) => mark.type.name === "link" && links.push(mark.attrs.href)));
      expect(links).toEqual(href ? [href] : []);
    });

  test(`an address edited in its middle, or cut short, takes its link along, in ${format}`, async () => {
    const text = "Go to https://example.com/page now.\n";
    const projection = await projectFluidSource(text, format);
    const at = 1 + "Go to https://example".length;
    const more = await prepareFluidTransaction({ text, format, revision: 0 }, projection, [insert(at, "-2")]);
    expect(more.text).toBe("Go to https://example-2.com/page now.\n");
    expect(more.projection.doc.child(0).child(1).marks[0].attrs.href).toBe("https://example-2.com/page");
    const none = await prepareFluidTransaction({ text, format, revision: 0 }, projection, [new ReplaceStep(at - 7, at + 9, Slice.empty).toJSON()]);
    expect(none.text).toBe("Go to https:// now.\n");
    expect(none.projection.doc.child(0).childCount).toBe(1);
    // A link with words of its own keeps where it goes.
    const named = await projectFluidSource("[https://example.com](https://example.org)\n", format);
    const kept = await prepareFluidTransaction({ text: named.text, format, revision: 0 }, named, [typed(named, 9, "x")]);
    expect(kept.text).toBe("[https://xexample.com](https://example.org)\n");
  });

  // What stands around an address decides how it is written; the note always shows what was typed.
  for (const [where, note] of [
    ["bold text", "Go **now Go.** there\n"],
    ["a link's text", "[Go. on](https://example.org) there\n"],
    ["open brackets", "[Go. on] there\n"],
    ["front of bold text", "Go.**bold** there\n"],
    ["front of a link", "Go.[a link](https://example.org) there\n"],
  ] as const)
    test(`an address with marks in it, typed or pasted in ${where}, is written, in ${format}`, async () => {
      const words = " https://example.com/_a_";
      for (const parts of [[words], [...words]]) {
        let text: string = note, projection = await projectFluidSource(text, format);
        const shown = projection.doc.textContent;
        let caret = 1 + shown.indexOf("Go.") + 3;
        for (const part of parts) {
          ({ text, projection } = await prepareFluidTransaction({ text, format, revision: 0 }, projection, [typed(projection, caret, part)]));
          caret += part.length;
        }
        expect(projection.doc.textContent).toBe(shown.replace("Go.", `Go.${words}`));
      }
    });

  test(`pasted text with addresses is written whole, in ${format}`, async () => {
    const pasted = " See https://my-site.com/a_b?c=1&d=2 (or www.example.com/x*y), or write to first_last@example.com.";
    const next = await prepareFluidTransaction({ text: "Go.\n", format, revision: 0 }, await projectFluidSource("Go.\n", format), [insert(4, pasted)]);
    expect(next.projection.doc.textContent).toBe(`Go.${pasted}`);
    expect(next.text).toContain("https://my-site.com/a_b?c=1&d=2 (or www.example.com/x*y)");
  });
}

test("cross-format replacement retains the unselected portion and original neighboring delimiters", async () => {
  const text = guard + "Alpha __bold__ omega. __untouched__" + tail;
  const next = await edit(text, [replace(4, 9, "X")]);
  // Underscore strong cannot begin inside a word. Only the modified mark's
  // delimiters change to stars; unrelated underscore formatting stays exact.
  expect(next.text).toBe(guard + "AlpX**ld** omega. __untouched__" + tail);
});

test("ordinary headings, list items and quotes project as editable structure", async () => {
  const projection = await projectFluidSource(
    "# Title\n\n- first\n- **second**\n\n> Quote",
    "mdx",
  );
  expect(projection.doc.content.content.map((node) => node.type.name)).toEqual([
    "heading",
    "bullet_list",
    "blockquote",
  ]);
  expect(projection.doc.child(1).child(1).firstChild!.textContent).toBe(
    "second",
  );
});

test("explicit inline and bullet shortcut spellings survive source projection", async () => {
  const guarded = await projectFluidSource("word", "mdx");
  await expect(
    prepareFluidTransaction(
      { text: guarded.text, revision: 0, format: "mdx" },
      guarded,
      [replace(1, 1, "x")],
      { marker: "<Injected />" } as never,
    ),
  ).rejects.toThrow();
  expect(guarded.text).toBe("word");
  for (const [name, delimiter] of [
    ["strong", "__"],
    ["em", "_"],
  ] as const) {
    const projection = await projectFluidSource("word", "mdx");
    const transform = new Transform(projection.doc).addMark(
      1,
      5,
      fluidSchema.marks[name].create(),
    );
    const next = await prepareFluidTransaction(
      { text: projection.text, revision: 0, format: "mdx" },
      projection,
      transform.steps.map((step) => step.toJSON()),
      { delimiter },
    );
    expect(next.text).toBe(delimiter + "word" + delimiter);
  }
  for (const marker of ["*", "+"] as const) {
    const projection = await projectFluidSource("word", "mdx");
    const state = EditorState.create({
      doc: projection.doc,
      selection: TextSelection.create(projection.doc, 2),
    });
    let transaction: Transaction | undefined;
    expect(
      wrapInList(fluidSchema.nodes.bullet_list)(state, (tr) => {
        transaction = tr;
      }),
    ).toBe(true);
    const next = await prepareFluidTransaction(
      { text: projection.text, revision: 0, format: "mdx" },
      projection,
      transaction!.steps.map((step) => step.toJSON()),
      { marker },
    );
    expect(next.text).toBe(marker + " word");
  }
});

test("a later invalid step rejects the entire batch without mutating source/projection", async () => {
  const text = guard + "Alpha." + tail;
  const projection = await projectFluidSource(text, "mdx");
  const before = projection.doc.toJSON();
  await expect(
    prepareFluidTransaction({ text, revision: 3, format: "mdx" }, projection, [
      replace(2, 2, "X"),
      replace(9999, 10000, "bad"),
    ]),
  ).rejects.toThrow();
  expect(projection.text).toBe(text);
  expect(projection.doc.toJSON()).toEqual(before);
});

test("split/join and empty-document text insertion reproject to the proposed document", async () => {
  const text = "Alphabeta.";
  const projection = await projectFluidSource(text, "mdx");
  const split = new Transform(projection.doc).split(6);
  const next = await prepareFluidTransaction(
    { text, revision: 0, format: "mdx" },
    projection,
    split.steps.map((step) => step.toJSON()),
  );
  expect(next.text).toBe("Alpha\n\nbeta.");
  expect(next.projection.doc.eq(split.doc)).toBe(true);
  expect((await edit("", [replace(1, 1, "Hello")])).text).toBe("Hello");
  expect(
    (await edit("export const value = 1;", [replace(1, 1, "Hello")])).text,
  ).toBe("export const value = 1;\n\nHello");
});

test("source bookmarks skip delimiter bytes and reject inside a decoded surrogate token", async () => {
  const text = "A &#x1F642; and **bold**";
  const projection = await projectFluidSource(text, "mdx");
  expect(fluidSourceOffsetForPosition(projection, 4)).toBeNull();
  const source = text.indexOf("bold") + 2;
  const position = fluidPositionForSourceOffset(projection, source)!;
  expect(fluidSourceOffsetForPosition(projection, position)).toBe(source);
});

test("stable islands preserve ESM and literal control slots without treating inline custom output as prose", async () => {
  const text =
    guard +
    'Before <Counter initial={2} /> after.\n\n<Callout tone="info" title="Keep">Editable body</Callout>';
  const projection = await projectFluidSource(text, "mdx");
  expect(projection.doc.firstChild!.child(1).type.name).toBe("inline_object");
  expect(projection.islands.map((island) => island.inline)).toEqual([
    true,
    false,
  ]);
  expect(projection.slots.map((slot) => slot.element)).toEqual([
    "Counter",
    "Callout",
  ]);
  expect(projection.code).toContain("FluidIsland");
  expect(projection.code).toContain("__slot");
  expect(projection.code).toContain("SourceText");
  const next = await prepareFluidTransaction(
    { text, revision: 0, format: "mdx" },
    projection,
    [replace(2, 2, "more")],
  );
  expect(next.projection.runtimeKey).toBe(projection.runtimeKey);
  expect(next.projection.islands.map((island) => island.id)).toEqual(
    projection.islands.map((island) => island.id),
  );
  // Text over a selection with the counter in it takes its place, and nothing else goes.
  const over = await prepareFluidTransaction({ text, revision: 0, format: "mdx" }, projection, [replace(3, 10, "low")]);
  expect(over.text).toBe(text.replace("Before <Counter initial={2} /> after.", "Below" + "after."));
  expect(over.projection.islands.map((island) => island.id)).toEqual([projection.islands[1].id]);
  // An island that is not the note's own never gets in.
  const forged = new ReplaceStep(8, 9, new Slice(Fragment.from(fluidSchema.nodes.inline_object.create({ id: "forged" })), 0, 0));
  await expect(
    prepareFluidTransaction({ text, revision: 0, format: "mdx" }, projection, [forged.toJSON()]),
  ).rejects.toThrow(/protected/);
});

test("inline mark updates and heading changes preserve unrelated encoded text and source-only neighbors", async () => {
  const text = guard + "Alpha &amp; __keep__" + tail;
  const projection = await projectFluidSource(text, "mdx");
  const transform = new Transform(projection.doc)
    .addMark(1, 6, fluidSchema.marks.em.create())
    .setBlockType(0, 1, fluidSchema.nodes.heading, { level: 2 });
  const next = await prepareFluidTransaction(
    { text, revision: 0, format: "mdx" },
    projection,
    transform.steps.map((step) => step.toJSON()),
  );
  expect(next.text).toBe(guard + "## *Alpha* &amp; __keep__" + tail);
  expect(next.projection.doc.eq(transform.doc)).toBe(true);
  const marked = await projectFluidSource("**bold** and `code`", "mdx");
  const inserted = new Transform(marked.doc).insert(
    5,
    fluidSchema.text(" ", [fluidSchema.marks.strong.create()]),
  );
  const spaced = await prepareFluidTransaction(
    { text: marked.text, revision: 0, format: "mdx" },
    marked,
    inserted.steps.map((step) => step.toJSON()),
  );
  expect(spaced.projection.doc.eq(inserted.doc)).toBe(true);
  expect(spaced.text).toContain("**bold&#32;**");
});

test("native list split and empty-item exit stay source/projection equivalent", async () => {
  for (const text of ["- First", "* First", "+ First", "1. First", "3) First"]) {
    const projection = await projectFluidSource(text, "mdx");
    const position = fluidPositionForSourceOffset(projection, text.length)!;
    const state = EditorState.create({
      doc: projection.doc,
      selection: TextSelection.create(projection.doc, position),
    });
    let transaction: Transaction | undefined;
    expect(
      splitListItem(fluidSchema.nodes.list_item)(state, (tr) => {
        transaction = tr;
      }),
    ).toBe(true);
    const next = await prepareFluidTransaction(
      { text, revision: 0, format: "mdx" },
      projection,
      transaction!.steps.map((step) => step.toJSON()),
    );
    expect(next.projection.doc.eq(transaction!.doc)).toBe(true);
    if (/^[-+*]/.test(text))
      expect(next.text).toBe(text + "\n" + text[0] + " ");
    const empty = EditorState.create({
      doc: next.projection.doc,
      selection: transaction!.selection,
    });
    let exit: Transaction | undefined;
    expect(
      liftListItem(fluidSchema.nodes.list_item)(empty, (tr) => {
        exit = tr;
      }),
    ).toBe(true);
    const lifted = await prepareFluidTransaction(
      { text: next.text, revision: 1, format: "mdx" },
      next.projection,
      exit!.steps.map((step) => step.toJSON()),
    );
    expect(lifted.projection.doc.eq(exit!.doc)).toBe(true);
  }
});

for (const delimiter of [".", ")"]) {
  for (const nested of [false, true]) {
    for (const loose of [false, true]) {
      test(`ordered ${delimiter} splits keep counting, indentation and ${loose ? "loose" : "tight"} spacing ${nested ? "inside a bullet list" : "at the root"}`, async () => {
        const indent = nested ? "  " : "";
        const gap = (loose ? "\n\n" : "\n") + indent;
        const head = guard + (nested ? "- Parent\n\n  " : "");
        const list = (...items: string[]) => head + items.join(gap) + tail;
        const text = list(`12${delimiter} First`, `13${delimiter} Second`, `14${delimiter} Third`);
        const projection = await projectFluidSource(text, "mdx");
        for (const offset of [3, 6]) {
          const state = EditorState.create({
            doc: projection.doc,
            selection: TextSelection.create(projection.doc, fluidPositionForSourceOffset(projection, text.indexOf("Second") + offset)!),
          });
          let transaction: Transaction | undefined;
          expect(splitListItem(fluidSchema.nodes.list_item)(state, (tr) => { transaction = tr; })).toBe(true);
          const next = await prepareFluidTransaction(
            { text, revision: 0, format: "mdx" }, projection,
            transaction!.steps.map((step) => step.toJSON()),
          );
          // The new item takes the next number with the list's delimiter,
          // and the items after it count on; nothing else changes.
          expect(next.text).toBe(list(
            `12${delimiter} First`, `13${delimiter} ${"Second".slice(0, offset)}`,
            `14${delimiter} ${"Second".slice(offset)}`, `15${delimiter} Third`,
          ));
          expect(next.projection.doc.eq(transaction!.doc)).toBe(true);
          expect(next.nearest).toBeNull();
          expect(next.projection.islands.map((island) => island.id)).toEqual(projection.islands.map((island) => island.id));
        }
      });
    }
  }
}

test("wrap paragraph in a list and edit a decoded multiline quote without touching the next block", async () => {
  const text = "> A &amp; B\n> next\n\nTail";
  const projection = await projectFluidSource(text, "mdx");
  expect(projection.doc.firstChild!.textContent).toBe("A & B\nnext");
  const offset = fluidPositionForSourceOffset(
    projection,
    text.indexOf("next"),
  )!;
  const next = await prepareFluidTransaction(
    { text, revision: 0, format: "mdx" },
    projection,
    [replace(offset, offset + 4, "line")],
  );
  expect(next.text).toBe(text.replace("next", "line"));
  const plain = await projectFluidSource("A &amp; B", "mdx");
  const state = EditorState.create({
    doc: plain.doc,
    selection: TextSelection.create(plain.doc, 2),
  });
  let transaction: Transaction | undefined;
  expect(
    wrapInList(fluidSchema.nodes.bullet_list)(state, (tr) => {
      transaction = tr;
    }),
  ).toBe(true);
  const wrapped = await prepareFluidTransaction(
    { text: plain.text, revision: 0, format: "mdx" },
    plain,
    transaction!.steps.map((step) => step.toJSON()),
  );
  expect(wrapped.text).toBe("- A &amp; B");
});

test("backspace removing empty last bullet in three-item star list stays source/projection equivalent", async () => {
  const text = "* first\n* second\n* third";
  const projection = await projectFluidSource(text, "mdx");
  let target = -1;
  projection.doc.descendants((node, pos) => {
    if (node.isText && node.text === "third") target = pos;
  });
  expect(target).toBeGreaterThan(0);
  const emptied = await prepareFluidTransaction(
    { text, revision: 0, format: "mdx" },
    projection,
    [replace(target, target + 5, "")],
  );
  expect(emptied.projection.doc.child(0).childCount).toBe(3);
  expect(emptied.projection.doc.child(0).child(2).textContent).toBe("");
  let cursor = -1;
  emptied.projection.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.textContent === "")
      cursor = pos + 1;
  });
  expect(cursor).toBeGreaterThan(0);
  const state = EditorState.create({
    doc: emptied.projection.doc,
    selection: TextSelection.create(emptied.projection.doc, cursor),
  });
  let transaction: Transaction | undefined;
  expect(
    emptyListBackspace(state, (tr) => {
      transaction = tr;
    }),
  ).toBe(true);
  const next = await prepareFluidTransaction(
    { text: emptied.text, revision: 1, format: "mdx" },
    emptied.projection,
    transaction!.steps.map((step) => step.toJSON()),
  );
  expect(next.projection.doc.eq(transaction!.doc)).toBe(true);
  // Same safe representation as lift/Enter: two items plus an empty root paragraph.
  expect(next.projection.doc.childCount).toBe(2);
  expect(next.projection.doc.child(0).type.name).toBe("bullet_list");
  expect(next.projection.doc.child(0).childCount).toBe(2);
  expect(next.projection.doc.child(1).type.name).toBe("paragraph");
  expect(next.projection.doc.child(1).textContent).toBe("");
  expect(next.text).toBe("* first\n* second\n\n");
  // Guards: nonempty list text and ordinary paragraphs stay on the native chain.
  const nonempty = EditorState.create({
    doc: projection.doc,
    selection: TextSelection.create(projection.doc, target + 1),
  });
  expect(emptyListBackspace(nonempty, () => {})).toBe(false);
  const inlineObjectDoc = fluidSchema.node("doc", null, [
    fluidSchema.node("bullet_list", null, [
      fluidSchema.node("list_item", null, [
        fluidSchema.node("paragraph", null, [
          fluidSchema.node("inline_object", { id: "preserved-inline-object" }),
        ]),
      ]),
    ]),
  ]);
  const inlineObject = EditorState.create({
    doc: inlineObjectDoc,
    selection: TextSelection.create(inlineObjectDoc, 3),
  });
  expect(emptyListBackspace(inlineObject, () => {})).toBe(false);
  const plain = await projectFluidSource("ordinary", "mdx");
  const outside = EditorState.create({
    doc: plain.doc,
    selection: TextSelection.create(plain.doc, 2),
  });
  expect(emptyListBackspace(outside, () => {})).toBe(false);
});

test("ordered prose stays editable beside a fenced code sibling in the same item", async () => {
  const text = [
    "1. **Lead one** intro with `code-a`",
    "2. **Lead two** intro with `code-b`",
    "3. **Lead three** intro with `code-c`",
    "4. **Lead four** intro with `code-d`",
    "   ```sql",
    "   SELECT 1",
    "   ```",
    "",
  ].join("\n");
  const projection = await projectFluidSource(text, "mdx");
  expect(projection.doc.firstChild!.type.name).toBe("ordered_list");
  expect(projection.doc.firstChild!.textContent).toContain("Lead one");
  expect(projection.doc.firstChild!.textContent).toContain("Lead four");
  expect(projection.islands).toHaveLength(1);
  expect(projection.islands[0].inline).toBe(false);
  expect(
    text.slice(projection.islands[0].from, projection.islands[0].to),
  ).toContain("SELECT 1");
  const offset = text.indexOf("intro with");
  const position = fluidPositionForSourceOffset(projection, offset)!;
  expect(position).not.toBeNull();
  const next = await prepareFluidTransaction(
    { text, revision: 0, format: "mdx" },
    projection,
    [replace(position, position + "intro".length, "INTRO")],
  );
  expect(next.text).toContain("**Lead one** INTRO with `code-a`");
  expect(next.text).toContain("SELECT 1");
  expect(next.projection.doc.firstChild!.type.name).toBe("ordered_list");
  expect(next.projection.islands).toHaveLength(1);
});

test("partial-bold cross-item replacement keeps an unrelated fenced item exactly, counting on", async () => {
  for (const fence of ["", "\n   ```sql\n   SELECT 1\n   ```"]) {
    const sibling = "\n3. Keeper" + fence;
    const text = guard + "1. Alpha omega.\n2. __second__ tail." + sibling + tail;
    const projection = await projectFluidSource(text, "mdx");
    const from = fluidPositionForSourceOffset(projection, text.indexOf("Alpha") + 3)!;
    const to = fluidPositionForSourceOffset(projection, text.indexOf("second") + 2)!;
    expect([from, to]).toEqual([6, 21]);
    const state = EditorState.create({
      doc: projection.doc,
      selection: TextSelection.create(projection.doc, from, to),
    });
    const transaction = state.tr.insertText("X");
    const next = await prepareFluidTransaction(
      { text, revision: 0, format: "mdx" },
      projection,
      transaction.steps.map((step) => step.toJSON()),
    );
    // Two items are one now, so the next one's number counts on from it.
    expect(next.text).toBe(guard + "1. AlpX**cond** tail." + sibling.replace("3.", "2.") + tail);
    expect(next.projection.doc.eq(transaction.doc)).toBe(true);
    expect(next.projection.islands.map(({ id, from, to }) => [id, next.text.slice(from, to)])).toEqual(
      projection.islands.map(({ id, from, to }) => [id, text.slice(from, to)]),
    );
    expect(next.patches.every((patch) => patch.to <= text.indexOf(sibling) + "\n3".length)).toBe(true);
  }
});

test("a fenced island goes with a selection across it, or alone, and is never marked", async () => {
  const text = "1. Alpha omega.\n2. __second__ tail.\n3. Keeper\n   ```sql\n   SELECT 1\n   ```\n\nTail.";
  const projection = await projectFluidSource(text, "mdx");
  const before = projection.doc.toJSON();
  const island = projection.mapping.nodes.find((entry) => entry.node.type.name === "object")!;
  const from = fluidPositionForSourceOffset(projection, text.indexOf("Alpha") + 3)!;
  const to = fluidPositionForSourceOffset(projection, text.indexOf("Tail") + 2)!;
  const crossing = EditorState.create({
    doc: projection.doc,
    selection: TextSelection.create(projection.doc, from, to),
  }).tr.insertText("X");
  const written = async (steps: unknown[]) =>
    (await prepareFluidTransaction({ text, revision: 0, format: "mdx" }, projection, steps)).text;
  expect(await written(crossing.steps.map((step) => step.toJSON()))).toBe("1. AlpXil.");
  expect(await written([replace(island.pos, island.end, "")])).toBe("1. Alpha omega.\n2. __second__ tail.\n3. Keeper\n\nTail.");
  await expect(
    written([new AddMarkStep(from, to, fluidSchema.marks.strong.create()).toJSON()]),
  ).rejects.toThrow(/protected object/);
  expect(projection.text).toBe(text);
  expect(projection.doc.toJSON()).toEqual(before);
});

test("quote prose stays editable beside a fenced code sibling", async () => {
  const text = [
    "> quoted **bold** line",
    ">",
    "> ```js",
    "> const x = 1;",
    "> ```",
    "",
  ].join("\n");
  const projection = await projectFluidSource(text, "mdx");
  expect(projection.doc.firstChild!.type.name).toBe("blockquote");
  expect(projection.doc.firstChild!.textContent).toContain("quoted bold line");
  expect(projection.islands).toHaveLength(1);
  expect(projection.islands[0].inline).toBe(false);
  expect(
    text.slice(projection.islands[0].from, projection.islands[0].to),
  ).toContain("const x = 1;");
  const offset = text.indexOf("quoted");
  const position = fluidPositionForSourceOffset(projection, offset)!;
  expect(position).not.toBeNull();
  const next = await prepareFluidTransaction(
    { text, revision: 0, format: "mdx" },
    projection,
    [replace(position, position + "quoted".length, "QUOTED")],
  );
  expect(next.text).toContain("> QUOTED **bold** line");
  expect(next.text).toContain("const x = 1;");
  expect(next.projection.doc.firstChild!.type.name).toBe("blockquote");
});

for (const format of ["md", "mdx"] as const) {
  test(`${format}: a file saved with a byte order mark is edited in place and keeps the mark`, async () => {
    const text = "﻿# Café \u{1F600}\r\n\r\nFirst `code` here \u{1F389} end.\r\n";
    const projection = await projectFluidSource(text, format);
    expect(projection.doc.textContent).toBe("Café \u{1F600}First code here \u{1F389} end.");
    // Every mapped range is exactly the text it shows.
    for (const leaf of projection.mapping.leaves) expect(text.slice(leaf.from, leaf.to)).toBe(leaf.value);
    const offset = text.indexOf("here");
    const position = fluidPositionForSourceOffset(projection, offset)!;
    const next = await prepareFluidTransaction({ text, revision: 1, format }, projection, [replace(position, position, "right ")]);
    expect(next.text).toBe("﻿# Café \u{1F600}\r\n\r\nFirst `code` right here \u{1F389} end.\r\n");
    const heading = await prepareFluidTransaction({ text, revision: 1, format }, projection, [replace(1, 1, "A ")]);
    expect(heading.text).toBe("﻿# A Café \u{1F600}\r\n\r\nFirst `code` here \u{1F389} end.\r\n");
  });

  test(`${format}: a line break inside a paragraph or a code span shows with any line ending, and an edit keeps it`, async () => {
    for (const ending of ["\r\n", "\r", "\n"]) {
      const text = `First line${ending}second \`a${ending}b\` end.${ending}`;
      const projection = await projectFluidSource(text, format);
      expect(projection.doc.textContent).toBe("First line\nsecond a b end.");
      const position = fluidPositionForSourceOffset(projection, text.indexOf("end."))!;
      const next = await prepareFluidTransaction({ text, revision: 1, format }, projection, [replace(position, position, "the ")]);
      expect(next.text).toBe(`First line${ending}second \`a${ending}b\` the end.${ending}`);
    }
  });

  test(`${format}: a space or tab before a line break in a paragraph, which Markdown drops, keeps the note editable`, async () => {
    for (const [text, first] of [
      ["line one \nline two", "line one"],
      ["line one \t\nline two", "line one"],
      ["a\t\r\nb", "a"],
      ["- a \n  b", "a"],
      ["> a \n> b", "a"],
    ]) {
      const projection = await projectFluidSource(text, format);
      expect(projection.doc.textContent, text).toBe(`${first}\n${text.endsWith("line two") ? "line two" : "b"}`);
      // Typed at the end of the first line, text goes before the spaces; the line break joins the lines.
      const end = fluidPositionForSourceOffset(projection, text.indexOf(first) + first.length)!;
      const typed = await prepareFluidTransaction({ text, revision: 1, format }, projection, [replace(end, end, "x")]);
      expect(typed.text).toBe(text.replace(first, `${first}x`));
      const joined = await prepareFluidTransaction({ text, revision: 1, format }, projection, [replace(end, end + 1, "")]);
      expect(joined.projection.doc.textContent).toBe(projection.doc.textContent.replace("\n", ""));
    }
  });

  test(`${format}: typing into a file that holds only a byte order mark adds no blank lines`, async () => {
    const projection = await projectFluidSource("﻿", format);
    const next = await prepareFluidTransaction({ text: "﻿", revision: 1, format }, projection, [replace(1, 1, "S")]);
    expect(next.text).toBe("﻿S");
  });
}

for (const format of ["md", "mdx"] as const) {
  test(`${format}: a typed code fence opening becomes an empty code block, saved as a plain fence`, async () => {
    for (const [typed, fence] of [["```js", "```js\n```"], ["```", "```\n```"], ["``` ", "```\n```"], ["````ts ", "````ts\n````"]]) {
      // Typed into a paragraph, the backticks are saved escaped.
      let projection = await projectFluidSource("", format);
      for (const [index, character] of [...typed].entries()) {
        const accepted = await prepareFluidTransaction(
          { text: projection.text, format, revision: index },
          projection,
          [replace(1 + index, 1 + index, character)],
        );
        projection = accepted.projection;
      }
      expect(projection.text).not.toContain(fence.split("\n")[0]);
      const text = `Intro.\n\n${projection.text}\n\nAfter.\n`;
      const before = await projectFluidSource(text, format);
      const made = codeFenceFromParagraph(before, before.mapping.roots[1].pos)!;
      const saved = applySourcePatches({ text, format, revision: 1 }, 1, [made.patch]).text;
      expect(saved).toBe(`Intro.\n\n${fence}\n\nAfter.\n`);
      // The caret goes inside the fence, where the code goes.
      expect(saved.slice(0, made.focus)).toBe(`Intro.\n\n${fence.split("\n")[0]}\n`);
      const after = await projectFluidSource(saved, format);
      expect(after.doc.child(1).type.name).toBe("object");
      expect(after.islands.map(({ from, to }) => saved.slice(from, to))).toEqual([fence]);
    }
  });
}

test("a code block typed on a new line at the end of a note has one blank line above it", async () => {
  for (const [text, saved, open] of [
    // As Enter at the end of a note that ends with a line break leaves it, and one that does not.
    ["Intro.\n\n\n\\`\\`\\`js", "Intro.\n\n```js\n```", "Intro.\n\n```js\n"],
    ["Intro.\n\n\\`\\`\\`js", "Intro.\n\n```js\n```", "Intro.\n\n```js\n"],
    // An empty line that shows above it stays.
    ["Intro.\n\n\n\n\n\\`\\`\\`js", "Intro.\n\n\n\n\n```js\n```", "Intro.\n\n\n\n\n```js\n"],
    ["Intro.\r\n\r\n\r\n\\`\\`\\`js", "Intro.\r\n\r\n```js\r\n```", "Intro.\r\n\r\n```js\r\n"],
  ]) {
    const before = await projectFluidSource(text, "mdx");
    const made = codeFenceFromParagraph(before, before.mapping.roots.at(-1)!.pos)!;
    expect(applySourcePatches({ text, format: "mdx", revision: 1 }, 1, [made.patch]).text).toBe(saved);
    expect(saved.slice(0, made.focus)).toBe(open);
  }
});

test("only a top-level paragraph holding just a fence opening becomes a code block", async () => {
  const text = "Not a fence.\n\nSay \\`\\`\\`js\n\n\\`\\`js\n\n- \\`\\`\\`js\n\n\\`\\`\\`js \\`\n\n**\\`\\`\\`js**\n";
  const projection = await projectFluidSource(text, "md");
  for (const root of projection.mapping.roots)
    expect(codeFenceFromParagraph(projection, root.pos)).toBeNull();
  expect(projection.mapping.roots).toHaveLength(6);
});

/** Steps that set the task box of the list item at `pos`. */
const tick = (doc: ConstructorParameters<typeof Transform>[0], pos: number, checked: boolean | null) =>
  new Transform(doc).setNodeMarkup(pos, undefined, { checked }).steps.map((step) => step.toJSON());

test("ticking a task item's box changes only the character in it, even beside an island", async () => {
  const text = "# Today\n\n- [ ] **Buy** milk\n- [x] Call the bank\n\n  ```sh\n  echo hi\n  ```\n\nTail.\n";
  const projection = await projectFluidSource(text, "mdx");
  const list = projection.doc.child(1);
  expect([list.child(0).attrs.checked, list.child(1).attrs.checked]).toEqual([false, true]);
  expect(list.child(0).firstChild!.textContent).toBe("Buy milk");
  const first = projection.doc.child(0).nodeSize + 1;
  const ticked = await edit(text, tick(projection.doc, first, true));
  expect(ticked.text).toBe(text.replace("- [ ] **Buy**", "- [x] **Buy**"));
  expect(ticked.patches).toEqual([{ from: text.indexOf("[ ]") + 1, to: text.indexOf("[ ]") + 2, insert: "x", expected: " " }]);
  // The second item holds a code block, which the editor cannot change.
  const second = first + list.child(0).nodeSize;
  const cleared = await edit(text, tick(projection.doc, second, false));
  expect(cleared.text).toBe(text.replace("- [x] Call", "- [ ] Call"));
  expect(cleared.projection.doc.child(1).child(1).attrs.checked).toBe(false);
});

test("Enter in a task item makes another task; an empty one keeps its box; typed [ ] makes one", async () => {
  const text = "- [x] **Done**\n- Next";
  let projection = await projectFluidSource(text, "mdx");
  const split = async (offset: number) => {
    const state = EditorState.create({
      doc: projection.doc,
      selection: TextSelection.create(projection.doc, fluidPositionForSourceOffset(projection, offset)!),
    });
    let transaction: Transaction | undefined;
    splitListItem(fluidSchema.nodes.list_item, { checked: false })(state, (tr) => {
      transaction = tr;
    });
    return edit(projection.text, transaction!.steps.map((step) => step.toJSON()));
  };
  // In the middle, both halves keep the box; at the end the new task is not ticked yet.
  expect((await split(text.indexOf("ne"))).text).toBe("- [x] **Do**\n- [x] **ne**\n- Next");
  const ended = await split(text.indexOf("**\n"));
  expect(ended.text).toBe("- [x] **Done**\n- [ ] \n- Next");
  projection = ended.projection;
  expect(projection.doc.child(0).child(1).attrs.checked).toBe(false);
  // Typing in the empty task writes after its box.
  const empty = projection.doc.child(0).child(0).nodeSize + 3;
  const typed = await prepareFluidTransaction({ text: projection.text, revision: 1, format: "mdx" }, projection, [replace(empty, empty, "M")]);
  expect(typed.text).toBe("- [x] **Done**\n- [ ] M\n- Next");

  // "[ ]" typed before an item's text, then a space: the input rule's steps give it a box.
  const plain = await projectFluidSource("- [ ]Next", "mdx");
  const rule = new Transform(plain.doc).delete(3, 6).setNodeMarkup(1, undefined, { checked: false });
  const ruled = await edit("- [ ]Next", rule.steps.map((step) => step.toJSON()));
  expect(ruled.text).toBe("- [ ] Next");
  // "]" typed in an empty item, and a box with no space after it: typing adds one.
  const bare = await projectFluidSource("- [x", "mdx");
  const closed = await edit("- [x", new Transform(bare.doc).delete(3, 5).setNodeMarkup(1, undefined, { checked: true }).steps.map((step) => step.toJSON()));
  expect(closed.text).toBe("- [x] ");
  const tight = await projectFluidSource("- [ ]", "mdx");
  expect(tight.doc.child(0).child(0).attrs.checked).toBe(false);
  expect((await edit("- [ ]", [replace(3, 3, "a")])).text).toBe("- [ ] a");
});

test("Enter, Tab and Shift+Tab keep a loose list loose and a tight one tight, and the rest as written", async () => {
  const run = async (text: string, at: number, command: Command) => {
    const projection = await projectFluidSource(text, "mdx");
    const state = EditorState.create({
      doc: projection.doc,
      selection: TextSelection.create(projection.doc, fluidPositionForSourceOffset(projection, at)!),
    });
    let transaction: Transaction | undefined;
    expect(command(state, (tr) => (transaction = tr))).toBe(true);
    const next = await edit(text, transaction!.steps.map((step) => step.toJSON()));
    expect(next.projection.doc.eq(transaction!.doc)).toBe(true);
    return next;
  };
  const item = fluidSchema.nodes.list_item;
  const enter = splitListItem(item), tab = sinkListItem(item), untab = liftListItem(item);
  for (const gap of ["\n", "\n\n"]) {
    const list = (...items: string[]) => "Intro.\n\n" + items.join(gap) + "\n\nTail.\n";
    const text = list("- one", "- two", "- three");
    const end = (word: string) => text.indexOf(word) + word.length;
    // Enter at the end of an item, at the end of the list, and in the middle of an item.
    expect((await run(text, end("two"), enter)).text).toBe(list("- one", "- two", "- ", "- three"));
    expect((await run(text, end("three"), enter)).text).toBe(list("- one", "- two", "- three", "- "));
    expect((await run(text, end("tw"), enter)).text).toBe(list("- one", "- tw", "- o", "- three"));
    // Tab nests an item under the one before; Shift+Tab brings it back as it was.
    const nested = await run(text, end("two"), tab);
    expect(nested.text).toBe(list(`- one${gap}  - two`, "- three"));
    const position = text.indexOf("two");
    const back = await prepareFluidTransaction(
      { text: nested.text, revision: 4, format: "mdx" },
      nested.projection,
      (() => {
        const state = EditorState.create({
          doc: nested.projection.doc,
          selection: TextSelection.create(nested.projection.doc, fluidPositionForSourceOffset(nested.projection, position + 2)!),
        });
        let transaction: Transaction | undefined;
        untab(state, (tr) => (transaction = tr));
        return transaction!.steps.map((step) => step.toJSON());
      })(),
    );
    expect(back.text).toBe(text);
  }
  // Only the new item is written: an uneven gap elsewhere, and a nested
  // list's own spacing, stay byte for byte.
  const uneven = "- one\n\n\n- two\n  - a\n\n  - b\n- three";
  const added = await run(uneven, uneven.indexOf("a") + 1, enter);
  expect(added.text).toBe("- one\n\n\n- two\n  - a\n\n  - \n\n  - b\n- three");
  expect(added.patches).toMatchObject([{ insert: "\n\n  - ", expected: "" }]);
  // A list holding a code block takes a new item; the block is not rewritten.
  const fenced = "- one\n- two\n\n  ```sh\n  echo hi\n  ```\n- three";
  expect((await run(fenced, 5, enter)).patches).toMatchObject([{ insert: "\n- ", expected: "" }]);
});

test("a new list item holding a protected object is refused", async () => {
  // Not even a copy of a code block already in the list.
  const text = "- one\n- two\n\n  ```sh\n  echo hi\n  ```";
  const projection = await projectFluidSource(text, "mdx");
  const copy = fluidSchema.node("list_item", null, [
    fluidSchema.node("paragraph", null, [fluidSchema.text("x")]),
    fluidSchema.node("object", { id: projection.islands[0].id }),
  ]);
  const at = projection.doc.child(0).child(0).nodeSize + 1;
  const step = new ReplaceStep(at, at, new Slice(Fragment.from(copy), 0, 0)).toJSON();
  await expect(edit(text, [step])).rejects.toThrow("Selection crosses a protected object");
});

test("a delete from inside italics to plain text after them is written, wherever in the italics it starts", async () => {
  const text = '- First item.\n- *Ann (draft): "Those limits really make logins weaker."* The fair version to start from: these limits push you into weak logins.\n- Last item.\n';
  const projection = await projectFluidSource(text, "mdx");
  let at = -1;
  projection.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent.includes("fair version")) at = pos + 1;
  });
  const shown = projection.doc.resolve(at).parent.textContent;
  const remove = (from: number, to: number) => edit(text, [new ReplaceStep(at + from, at + to, Slice.empty).toJSON()]);
  // Every start in the italics, with the plain text after it starting with a
  // letter, a space, or the italics' own closing punctuation kept.
  for (let start = 1; start < shown.indexOf(" The fair"); start++)
    for (const end of [shown.indexOf("these"), shown.indexOf(" these"), shown.indexOf("The fair")])
      await remove(start, end);
  const removed = async (from: string, to: string) => (await remove(shown.indexOf(from), shown.indexOf(to))).text;
  // As written by hand where Markdown can close the italics there. After a
  // space it cannot: the space goes just outside the italics. After the quote,
  // before a letter, the letter is a reference, so the note shows exactly what
  // it showed.
  expect(await removed("ally", "these")).toBe(text.replace(/ally make .* from: /, "*"));
  expect(await removed("really", "these")).toBe(text.replace(/ really make .* from: /, "* "));
  expect(await removed("Those", "these")).toBe(text.replace(/Those .* from: t/, "*&#116;"));
});

test("a delete that leaves bold or italics ending in a space before a letter writes the space just outside them", async () => {
  const remove = async (text: string, from: string, to: string) => {
    const shown = (await projectFluidSource(text, "mdx")).doc.textContent;
    const next = await edit(text, [new ReplaceStep(1 + shown.indexOf(from), 1 + shown.indexOf(to), Slice.empty).toJSON()]);
    // The editor takes the document the source makes: the space is out of the formatting.
    return { text: next.text, nearest: next.nearest !== null, parts: next.projection.doc.firstChild!.content.content.map((node) => node.text) };
  };
  expect(await remove("Make **these words** count.", "words", "count")).toEqual({ text: "Make **these** count.", nearest: true, parts: ["Make ", "these", " count."] });
  expect(await remove("*Ann said: so true* and more.", "so", "more")).toEqual({ text: "*Ann said:* more.", nearest: true, parts: ["Ann said:", " more."] });
});

test("a delete from plain text into italics after it opens them where Markdown can", async () => {
  const text = "Some plain words *then italic words* end.";
  const projection = await projectFluidSource(text, "mdx");
  const shown = projection.doc.textContent;
  const remove = async (from: number, to: number) =>
    (await edit(text, [new ReplaceStep(1 + from, 1 + to, Slice.empty).toJSON()])).text;
  for (let start = 0; start < shown.indexOf("then"); start++)
    for (const end of [shown.indexOf("hen"), shown.indexOf(" italic"), shown.indexOf("italic"), shown.indexOf(" end.") - 1])
      await remove(start, end);
  expect(await remove(shown.indexOf("words"), shown.indexOf(" italic"))).toBe("Some plain *&#32;italic words* end.");
  expect(await remove(shown.indexOf("rds"), shown.indexOf("hen"))).toBe("Some plain wo*hen italic words* end.");
});

test("bold or italics added up to the space before a word, or taken off a word inside them, are written with the space outside them", async () => {
  const format = async (text: string, from: string, to: string, change: typeof AddMarkStep | typeof RemoveMarkStep, mark = fluidSchema.marks.strong) => {
    const shown = (await projectFluidSource(text, "mdx")).doc.textContent;
    const next = await edit(text, [new change(1 + shown.indexOf(from), 1 + shown.indexOf(to), mark.create()).toJSON()]);
    return { text: next.text, nearest: next.nearest !== null };
  };
  // A selection that ends in a space before a letter (a double-clicked word, in some browsers).
  expect(await format("one two three", "two", "three", AddMarkStep)).toEqual({ text: "one **two** three", nearest: true });
  expect(await format("one two three", "two", "three", AddMarkStep, fluidSchema.marks.em)).toEqual({ text: "one *two* three", nearest: true });
  // Bold taken off one word of a bold phrase, with the space after it or without.
  expect(await format("**one two three**", "two", "three", RemoveMarkStep)).toEqual({ text: "**one** two **three**", nearest: true });
  expect(await format("**one two three**", "two", " three", RemoveMarkStep)).toEqual({ text: "**one** two **three**", nearest: true });
  expect(await format("*one two three*", "two", " three", RemoveMarkStep, fluidSchema.marks.em)).toEqual({ text: "*one* two *three*", nearest: true });
  // Without a space to move, the letter after the closing `**` is a reference, which holds it exactly.
  expect(await format("one (two)three", "(two)", "three", AddMarkStep)).toEqual({ text: "one **(two)**&#116;hree", nearest: false });
});

test("punctuation typed at the edge of bold or italics that touch a letter is written, with that letter as a reference", async () => {
  /** Type `typed` in the text with `inside`'s formatting, at its end or its start. */
  const type = async (text: string, inside: string, side: "end" | "start", typed: string) => {
    const { doc } = await projectFluidSource(text, "mdx");
    const tr = new Transform(doc);
    doc.descendants((node, pos) => {
      if (node.text === inside) tr.insert(side === "end" ? pos + node.nodeSize : pos, fluidSchema.text(typed, node.marks));
    });
    expect(tr.steps).toHaveLength(1);
    const next = await edit(text, tr.steps.map((step) => step.toJSON()));
    if (next.nearest === null) expect((await projectFluidSource(next.text, "mdx")).doc.eq(tr.doc)).toBe(true);
    return next.text;
  };
  const text = "Some **bold words**here.";
  expect(await type(text, "bold words", "end", "?")).toBe("Some **bold words?**&#104;ere.");
  expect(await type(text, "bold words", "end", ",")).toBe("Some **bold words,**&#104;ere.");
  expect(await type(text, "bold words", "end", ")")).toBe("Some **bold words)**&#104;ere.");
  // A letter needs no help, and a space goes outside the bold.
  expect(await type(text, "bold words", "end", "s")).toBe("Some **bold wordss**here.");
  expect(await type(text, "bold words", "end", " ")).toBe("Some **bold words** here.");
  // Text typed after it goes on as before.
  expect(await type("Some **bold words?**&#104;ere.", "bold words?", "end", ",")).toBe("Some **bold words?,**&#104;ere.");
  expect(await type("*it*1", "it", "end", "?")).toBe("*it?*&#49;");
  expect(await type("- Some ~~old~~here", "old", "end", "?")).toBe("- Some ~~old?~~&#104;ere");
  expect(await type("Some **bold *in***here.", "in", "end", "?")).toBe("Some **bold *in?***&#104;ere.");
  expect(await type("Pre**bold**", "bold", "start", "(")).toBe("Pr&#101;**(bold**");
});

test("text typed right after bold or italics that end in punctuation or a space, and a space typed first in bold, are written", async () => {
  const { strong, em } = fluidSchema.marks;
  const type = async (text: string, typed: string, marks: Mark[] = []) => {
    const { doc } = await projectFluidSource(text, "mdx");
    const next = await edit(text, new Transform(doc).insert(doc.content.size - 1, fluidSchema.text(typed, marks)).steps.map((step) => step.toJSON()));
    return { text: next.text, nearest: next.nearest !== null };
  };
  expect(await type("Hi. **bold?**", "p")).toEqual({ text: "Hi. **bold?**&#112;", nearest: false });
  expect(await type("Hi. *(it)*", "plain")).toEqual({ text: "Hi. *(it)*&#112;lain", nearest: false });
  // The space goes outside the bold.
  expect(await type("Hi. **bold&#32;**", "p")).toEqual({ text: "Hi. **bold** p", nearest: true });
  expect(await type("Hello", " bold", [strong.create()])).toEqual({ text: "Hello **bold**", nearest: true });
  expect(await type("Hello", " it", [em.create()])).toEqual({ text: "Hello *it*", nearest: true });
});

test("bold inside italics is written inside them, and bold italic text typed a letter at a time is one span", async () => {
  const { strong, em } = fluidSchema.marks;
  const add = async (text: string, words: string) => {
    const shown = (await projectFluidSource(text, "mdx")).doc.textContent;
    const from = 1 + shown.indexOf(words);
    return (await edit(text, [new AddMarkStep(from, from + words.length, strong.create()).toJSON()])).text;
  };
  expect(await add("*Hello there you*", "there")).toBe("*Hello **there** you*");
  expect(await add("*Hello there you*", "ell")).toBe("*H**ell**o there you*");
  let text = "Hello";
  for (const [index, letter] of [..."abc"].entries())
    text = (await edit(text, [new ReplaceStep(1 + index, 1 + index, new Slice(Fragment.from(fluidSchema.text(letter, [em.create(), strong.create()])), 0, 0)).toJSON()])).text;
  expect(text).toBe("***abc***Hello");
});

test("a list typed under one of its kind in a quote stays a list of its own", async () => {
  const typed = async (text: string, list: "bullet_list" | "ordered_list") => {
    const { doc } = await projectFluidSource(text, "mdx");
    const item = fluidSchema.nodes.list_item.create(null, fluidSchema.nodes.paragraph.create(null, fluidSchema.text("two")));
    const quote = doc.firstChild!;
    const next = doc.copy(Fragment.from(quote.copy(quote.content.replaceChild(1, fluidSchema.nodes[list].create(null, item)))));
    return (await edit(text, changeTo(doc, next).steps.map((step) => step.toJSON()))).text;
  };
  expect(await typed("> - one\n>\n> x", "bullet_list")).toBe("> - one\n>\n> * two");
  expect(await typed("> 1. one\n>\n> x", "ordered_list")).toBe("> 1. one\n>\n> 1) two");
  // The list after it keeps its marker.
  expect(await typed("> - one\n>\n> x\n>\n> + three", "bullet_list")).toBe("> - one\n>\n> * two\n>\n> + three");
});

test("Enter right before a space splits there, and the new paragraph or heading starts with the next word", async () => {
  const enter = async (text: string, offset: number) => {
    const projection = await projectFluidSource(text, "mdx");
    const state = EditorState.create({
      doc: projection.doc,
      selection: TextSelection.create(projection.doc, fluidPositionForSourceOffset(projection, offset)!),
    });
    let transaction: Transaction | undefined;
    expect(splitBlock(state, (tr) => (transaction = tr))).toBe(true);
    const next = await edit(text, transaction!.steps.map((step) => step.toJSON()));
    // Where the editor's caret is in the document the source makes, which it takes.
    const caret = next.projection.doc.resolve(next.nearest ? next.nearest(transaction!.selection.head) : transaction!.selection.head);
    return { text: next.text, nearest: next.nearest !== null, caret: [caret.parent.textContent, caret.parentOffset] };
  };
  // Between two sentences, after the period: the space leaves the source too.
  expect(await enter("First sentence. Second sentence.\n", "First sentence.".length)).toEqual({
    text: "First sentence.\n\nSecond sentence.\n",
    nearest: true,
    caret: ["Second sentence.", 0],
  });
  // More than one space, two words of a heading, and a line in a quote.
  expect((await enter("One.   Two.", 4)).text).toBe("One.\n\nTwo.");
  expect(await enter("## Two words\n", "## Two".length)).toEqual({ text: "## Two\n\n## words\n", nearest: true, caret: ["words", 0] });
  expect((await enter("> Quoted. Line.\n", "> Quoted.".length)).text).toBe("> Quoted.\n>\n> Line.\n");
  // A split Markdown holds exactly is written as before: after the space, or in a code span.
  expect(await enter("First. Second.", "First. ".length)).toMatchObject({ text: "First. \n\nSecond.", nearest: false });
  expect(await enter("A `b c` d", "A `b".length)).toMatchObject({ text: "A `b`\n\n` c` d", nearest: false });
});

test("a list in a quote has one blank line under it, however often the quote is written again", async () => {
  for (const under of ["last", "# T", "```js\nlet a\n```", "| a | b |\n| - | - |\n| 1 | 2 |"]) {
    const quoted = (...more: string[]) => `${["p", "- a\n  - b\n- c", under, ...more].join("\n\n").replace(/^/gm, "> ")}\n\nAfter\n`;
    let text = quoted();
    for (const typed of [["one"], ["one", "two"]]) {
      const { doc } = await projectFluidSource(text, "mdx");
      const line = fluidSchema.nodes.paragraph.create(null, fluidSchema.text(typed.at(-1)!));
      const end = doc.firstChild!.nodeSize - 1;
      ({ text } = await edit(text, [new ReplaceStep(end, end, new Slice(Fragment.from(line), 0, 0)).toJSON()]));
      expect(text).toBe(quoted(...typed));
    }
  }
});

test("Enter at the start of a line in a quote puts an empty paragraph just outside the quote, above that line", async () => {
  const enter = async (text: string, offset: number) => {
    const projection = await projectFluidSource(text, "mdx");
    const state = EditorState.create({
      doc: projection.doc,
      selection: TextSelection.create(projection.doc, fluidPositionForSourceOffset(projection, offset)!),
    });
    let transaction: Transaction | undefined;
    if (!quoteStartEnter(state, (tr) => (transaction = tr))) return null;
    const next = await edit(text, transaction!.steps.map((step) => step.toJSON()));
    expect(next.projection.doc.eq(transaction!.doc)).toBe(true);
    // The caret stays at the start of the line.
    expect(next.projection.doc.resolve(transaction!.selection.head).parent.textContent).toBe(state.selection.$head.parent.textContent);
    return next.text;
  };
  const quote = "Intro.\n\n> A quoted line.\n\nMore text.\n";
  expect(await enter(quote, quote.indexOf("A quoted"))).toBe(quote.replace("> A", "\n\n> A"));
  expect(await enter("> First.\n", 2)).toBe("\n\n\n\n> First.\n");
  const lines = "> First line.\n>\n> Second line.\n\nMore.\n";
  expect(await enter(lines, lines.indexOf("Second"))).toBe("> First line.\n\n\n\n> Second line.\n\nMore.\n");
  // Below a paragraph of several lines too.
  expect(await enter("> one\n> two\n>\n> three", "> one\n> two\n>\n> ".length)).toBe("> one\n> two\n\n\n\n> three");
  // Only at the start of a line with text in it.
  expect(await enter(quote, quote.indexOf("quoted"))).toBeNull();
});

for (const format of ["md", "mdx"] as const)
  test(`text and code that a list or a quote wraps onto another line are read, and typed in where they show, in ${format}`, async () => {
    const { nodes, marks } = fluidSchema;
    const code = (text: string) => fluidSchema.text(text, [marks.code.create()]);
    const words = (...content: Array<string | PMNode>) => nodes.paragraph.create(null, content.map((part) => (typeof part === "string" ? fluidSchema.text(part) : part)));
    const quote = (...content: PMNode[]) => nodes.blockquote.create(null, content);
    const item = (...content: PMNode[]) => nodes.bullet_list.create(null, nodes.list_item.create(null, content));
    const notes: Array<[string, PMNode]> = [
      ["- Run `bun run\n  build` first\n", item(words("Run ", code("bun run build"), " first"))],
      ["> Run `bun\n> run\n> build` first\n", quote(words("Run ", code("bun run build"), " first"))],
      ["> - a ``b\n>   ` c`` d\n", quote(item(words("a ", code("b ` c"), " d")))],
      // An escaped ">" beside the quote's own mark, and on a line without it.
      ["> one\n> \\>two\n", quote(words("one\n>two"))],
      ["> one\n>\\> two\n", quote(words("one\n> two"))],
      ["> > one\n> &gt;two\n", quote(quote(words("one\n>two")))],
    ];
    // Too far in to start a quote, except in MDX, which has no indented code.
    if (format === "md") notes.push(["> one\n>     >two\n", quote(words("one\n>two"))], ["one\n    >two\n", words("one\n>two")]);
    for (const [text, block] of [...notes, ...notes.map(([text, block]) => [text.replaceAll("\n", "\r\n"), block] as [string, PMNode])]) {
      const projection = await projectFluidSource(text, format);
      expect(projection.doc.toString()).toBe(nodes.doc.create(null, block).toString());
      const { from, to } = { from: 1, to: projection.doc.content.size };
      for (let at = from; at < to; at++) {
        const $at = projection.doc.resolve(at);
        if (!$at.parent.isTextblock) continue;
        // Typed in the text, so with the formatting of what is before it.
        const tr = new Transform(projection.doc).insert(at, fluidSchema.text("x", $at.marks()));
        const next = await prepareFluidTransaction({ text, format, revision: 0 }, projection, tr.steps.map((step) => step.toJSON()));
        expect(next.projection.doc.eq(tr.doc)).toBe(true);
        expect(next.text.length).toBeLessThanOrEqual(text.length + 6);
      }
    }
  });

test("Enter that would leave two empty paragraphs side by side where Markdown keeps one holds the line for text, or does nothing", async () => {
  const enter = async (text: string, block: number) => {
    const projection = await projectFluidSource(text, "mdx");
    let pos = 1;
    for (let i = 0; i < block; i++) pos += projection.doc.child(i).nodeSize;
    const state = EditorState.create({ doc: projection.doc, selection: TextSelection.create(projection.doc, pos) });
    let transaction: Transaction | undefined;
    expect(keepingEmptyParagraphs(baseKeymap.Enter)(state, (tr) => (transaction = tr))).toBe(true);
    if (!transaction) return null;
    // A line the editor holds goes with the text typed on it, as one step.
    const steps = awaitsText(transaction) ? changeTo(projection.doc, transaction.insertText("x").doc).steps : transaction.steps;
    return (await edit(text, steps.map((step) => step.toJSON()))).text;
  };
  // On the empty line Enter made between two blocks, and on one before the
  // first block: one more line, for text.
  expect(await enter("A\n\n\n\nB", 1)).toBe("A\n\n\n\nx\n\nB");
  expect(await enter("\n\n\n\nA", 0)).toBe("\n\n\n\nx\n\nA");
  // At the start of the block after an empty line, and on the note's second
  // empty line at its end: nothing changes, and nothing is refused.
  expect(await enter("A\n\n\n\nB", 2)).toBeNull();
  expect(await enter("A\n\n\n\n", 2)).toBeNull();
  // The note's last empty line takes a second one after it, as before.
  expect(await enter("A\n\n", 1)).toBe("A\n\n\n\n");
  expect(await enter("A\n\nB", 0)).toBe("\n\n\n\nA\n\nB");
});

test("a step that only adds whitespace Markdown drops changes nothing, and an empty paragraph in a quote is still refused", async () => {
  // A space typed at the start of a paragraph.
  const typed = await edit("Hello.\n", [replace(1, 1, " ")]);
  expect(typed.text).toBe("Hello.\n");
  expect(typed.patches).toEqual([]);
  expect(typed.nearest!(2)).toBe(1);
  // Splitting a quote's line at its start leaves an empty paragraph in the
  // quote, which Markdown has no way to write: a real difference.
  const quote = "> A quoted line.\n";
  const split = new Transform((await projectFluidSource(quote, "mdx")).doc).split(2);
  await expect(edit(quote, split.steps.map((step) => step.toJSON()))).rejects.toThrow("Source projection differs");
});

test("a space typed over the only word of an item right under another's text leaves an empty item, and a word goes in it", async () => {
  for (const format of ["md", "mdx"] as const)
    for (const [text, empty, word] of [
      ["- top\n  - Alpha\n", "- top\n\n  - \n", "- top\n  - Plan\n"],
      ["- top\n  - Alpha\n  - more\n- other\n", "- top\n\n  - \n  - more\n- other\n", "- top\n  - Plan\n  - more\n- other\n"],
      ["1. top\n   1. Alpha\n2. other\n", "1. top\n\n   1. \n2. other\n", "1. top\n   1. Plan\n2. other\n"],
      ["> - top\n>   - Alpha\n", "> - top\n>\n>   - \n", "> - top\n>   - Plan\n"],
    ]) {
      const projection = await projectFluidSource(text, format);
      const from = fluidPositionForSourceOffset(projection, text.indexOf("Alpha"))!;
      const spaced = await prepareFluidTransaction({ text, revision: 3, format }, projection, [replace(from, from + 5, " ")]);
      expect(spaced.text).toBe(empty);
      // The space is not in the note, so the caret is at the item's start.
      expect(spaced.nearest!(from + 1)).toBe(from);
      expect((await prepareFluidTransaction({ text: empty, revision: 4, format }, spaced.projection, [insert(from, "Plan")])).text).toBe(word);
    }
});

test("an empty paragraph added before a heading, the note's first block or after its last is written as blank lines", async () => {
  const text = "## First heading\n\nSome text.\n\n## 2. Second heading\n\n| A |\n| --- |\n| x |\n";
  const projection = await projectFluidSource(text, "mdx");
  // Enter at the start of a heading, and on a selected table, add one empty paragraph.
  const add = async (index: number, text: string, { doc }: { doc: PMNode }) => {
    let pos = 0;
    for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
    const empty = new Slice(Fragment.from(fluidSchema.nodes.paragraph.create()), 0, 0);
    return edit(text, [new ReplaceStep(pos, pos, empty).toJSON()]);
  };
  expect((await add(2, text, projection)).text).toBe(text.replace("## 2.", "\n\n## 2."));
  expect((await add(0, text, projection)).text).toBe(`\n\n\n\n${text}`);
  // After the last block, the note's last line break stays its last under what is typed there, and a note without one gets none.
  for (const [note, blank, typed] of [
    [text, `${text}\n\n`, `${text}\nNew\n`],
    [text.trimEnd(), `${text}\n`, `${text}\nNew`],
    ["> Quoted\r\n", "> Quoted\r\n\r\n\r\n", "> Quoted\r\n\r\nNew\r\n"],
  ]) {
    const before = await projectFluidSource(note, "mdx");
    const line = await add(before.doc.childCount, note, before);
    expect(line.text).toBe(blank);
    const { doc } = line.projection;
    expect((await edit(line.text, new Transform(doc).insert(doc.content.size - 1, fluidSchema.text("New")).steps.map((step) => step.toJSON()))).text).toBe(typed);
  }
  // Enter at the start of the note's first paragraph splits it there.
  const first = "First paragraph.\n\nMore.\n";
  const split = new Transform((await projectFluidSource(first, "mdx")).doc).split(1);
  expect((await edit(first, split.steps.map((step) => step.toJSON()))).text).toBe(`\n\n\n\n${first}`);
});

test("an empty line beside source the note does not show is taken out, and text typed on it goes there", async () => {
  /** Enter at the start of block `index`, then `next` on the empty line it made. */
  const over = async (text: string, index: number, next: (doc: PMNode, at: number) => Transform) => {
    const { doc } = await projectFluidSource(text, "mdx");
    let at = 0;
    for (let i = 0; i < index; i++) at += doc.child(i).nodeSize;
    const line = await edit(text, new Transform(doc).split(at + 1).steps.map((step) => step.toJSON()));
    expect(line.projection.doc.child(index).content.size).toBe(0);
    return (await edit(line.text, next(line.projection.doc, at).steps.map((step) => step.toJSON()))).text;
  };
  const remove = (doc: PMNode, at: number) => new Transform(doc).delete(at, at + 2);
  const join = (doc: PMNode, at: number) => new Transform(doc).join(at + 2);
  const type = (doc: PMNode, at: number) => new Transform(doc).insert(at + 1, fluidSchema.text("New"));
  for (const hidden of ["---\ntitle: x\n---\n\n", "export const a = 1\n\n", "{/* note */}\n\n", "\ufeff---\ntitle: x\n---\n\n"]) {
    for (const [text, index] of [[`${hidden}First.\n\nMore.\n`, 0], [`Top.\n\n${hidden.startsWith("\ufeff") || hidden.startsWith("---") ? "" : hidden}First.\n`, 1]] as const) {
      expect(await over(text, index, remove)).toBe(text);
      expect(await over(text, index, join)).toBe(text);
      expect(await over(text, index, type)).toBe(text.replace("First.", "New\n\nFirst."));
    }
  }
  // A byte order mark stays, also on its own.
  const marked = "\ufeff\n\n\n\nA\n", line = await projectFluidSource(marked, "mdx");
  expect((await edit(marked, remove(line.doc, 0).steps.map((step) => step.toJSON()))).text).toBe("\ufeffA\n");
  // Hidden source under the empty line.
  const text = "Top.\n\n\n\nexport const a = 1\n\nEnd.\n";
  const { doc } = await projectFluidSource(text, "mdx");
  expect(doc.childCount).toBe(3);
  expect((await edit(text, new Transform(doc).delete(6, 8).steps.map((step) => step.toJSON()))).text).toBe("Top.\n\nexport const a = 1\n\nEnd.\n");
});

test("a note's first text takes the place of the blank lines above it", async () => {
  const { heading } = fluidSchema.nodes;
  for (const format of ["md", "mdx"] as const)
    for (const [text, words, title] of [
      ["\n\n\n\nA\n", "New\n\nA\n", "# New\n\nA\n"],
      ["\ufeff\n\n\n\nA\n", "\ufeffNew\n\nA\n", "\ufeff# New\n\nA\n"],
      ["\n\n\n\n", "New\n", "# New\n"],
      ["", "New", "# New"],
    ]) {
      const projection = await projectFluidSource(text, format);
      expect(projection.doc.firstChild!.content.size).toBe(0);
      const put = async (change: Transform) =>
        (await prepareFluidTransaction({ text, revision: 3, format }, projection, change.steps.map((step) => step.toJSON()))).text;
      expect(await put(new Transform(projection.doc).insert(1, fluidSchema.text("New")))).toBe(words);
      expect(await put(new Transform(projection.doc).replaceWith(0, 2, heading.create({ level: 1 }, fluidSchema.text("New"))))).toBe(title);
    }
});

test("a delete that leaves a space at the start of a line takes it from the source too", async () => {
  for (const format of ["md", "mdx"] as const)
    for (const [note, left] of [
      ["|Budget| review\n", "review\n"],
      ["## |Budget|  review\n", "## review\n"],
      ["- |Budget| review\n  - x\n", "- review\n  - x\n"],
      ["1. a\n2. |Budget| review\n   more\n", "1. a\n2. review\n   more\n"],
      ["> a\n> |Budget| review\n", "> a\n> review\n"],
      ["a\\\n|Budget| review\n", "a\\\nreview\n"],
      ["**|Budget| review** it\n", "**review** it\n"],
      ["[|Budget| review](https://a.com) it\n", "[review](https://a.com) it\n"],
      ["|One two\n\n- three| four\n", "- four\n"],
      // Code has it, and so has the middle of a line.
      ["`|Budget| review` it\n", "` review` it\n"],
      ["a |b| c\n", "a  c\n"],
    ]) {
      const [before, taken, after] = note.split("|"), text = before + taken + after;
      const projection = await projectFluidSource(text, format);
      const from = fluidPositionForSourceOffset(projection, before.length)!, to = fluidPositionForSourceOffset(projection, before.length + taken.length)!;
      const change = new Transform(projection.doc).deleteRange(from, to);
      const made = await prepareFluidTransaction({ text, revision: 3, format }, projection, change.steps.map((step) => step.toJSON()));
      expect(made.text).toBe(left);
      const caret = change.mapping.map(to);
      expect(made.nearest?.(caret) ?? caret).toBe(fluidPositionForSourceOffset(made.projection, left.search(/four|review| c| review`/))!);
    }
});

test("undo of an edit in or beside a table selects the table, and of one in text puts the caret there", async () => {
  const table = "| a |\n| - |\n| 1 |";
  const text = `# Kid\n\n${table}\n\nEnd\n`;
  const projection = await projectFluidSource(text, "mdx");
  const from = text.indexOf("|"), to = from + table.length, whole = { anchor: 5, head: 6 };
  expect(projection.doc.nodeAt(5)!.type).toBe(fluidSchema.nodes.object);
  for (const offset of [from, from + 4, to]) expect(fluidSelectionForSourceOffset(projection, offset)).toEqual(whole);
  expect(fluidSelectionForSourceOffset(projection, 2)).toEqual({ anchor: 1, head: 1 });
  expect(fluidSelectionForSourceOffset(projection, text.indexOf("End") + 3)).toEqual({ anchor: 10, head: 10 });
  // The table selected is its source, and text its own.
  expect(fluidSourceSelection(projection, whole)).toEqual({ anchor: from, head: to });
  expect(fluidSourceSelection(projection, { anchor: 4, head: 1 })).toEqual({ anchor: 5, head: 2 });
  expect(fluidSourceSelection(projection, { anchor: 5, head: 5 })).toBeNull();
});

test("formatting trailing punctuation cannot rewrite an existing bare link as a bracketed link", async () => {
  const note = "See www.example.com.\n\nMore text.\n";
  const period = note.indexOf(".\n") + 1;
  const step = new AddMarkStep(period, period + 1, fluidSchema.marks.strong.create());
  await expect(edit(note, [step.toJSON()])).rejects.toThrow("Source projection differs");
});

test.each(["Call <tel:+15551234>", "See <https://example.com>を参照", "<http://my_host/x>"])("indenting keeps the autolink in %s", async (line) => {
  const text = "- one\n- " + line + "\n";
  const projection = await projectFluidSource(text, "md");
  const state = EditorState.create({ doc: projection.doc, selection: TextSelection.create(projection.doc, projection.doc.content.size - 3) });
  let transaction: Transaction | undefined;
  expect(sinkListItem(fluidSchema.nodes.list_item)(state, (tr) => (transaction = tr))).toBe(true);
  const next = await prepareFluidTransaction({ text, revision: 3, format: "md" }, projection, transaction!.steps.map((step) => step.toJSON()));
  expect(next.text).toBe("- one\n  - " + line + "\n");
  expect(next.projection.doc.eq(transaction!.doc)).toBe(true);
});

test("a final heading keeps a literal hash followed by a space after typing and deletion", async () => {
  const text = "## Songs in";
  const { doc } = await projectFluidSource(text, "mdx");
  const at = doc.content.size - 1;
  const typed = new Transform(doc).insert(at, fluidSchema.text(" C # "));
  const next = await edit(text, typed.steps.map((step) => step.toJSON()));
  expect(next.projection.doc.textContent.trimEnd()).toBe("Songs in C #");
  const longer = await projectFluidSource(text + " C # m", "mdx");
  const end = longer.doc.content.size - 1;
  const deleted = new Transform(longer.doc).delete(end - 1, end);
  expect((await edit(longer.text, deleted.steps.map((step) => step.toJSON()))).text).toBe(next.text);
});

test.each(["1.5 kg", "-5", "#tag", "+plus", "1)word"])("splitting before %s does not quote a non-marker", async (word) => {
  const text = "Buy " + word + "\n";
  const { doc } = await projectFluidSource(text, "mdx");
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 4) });
  let transaction: Transaction | undefined;
  expect(splitBlock(state, (tr) => (transaction = tr))).toBe(true);
  expect((await edit(text, transaction!.steps.map((step) => step.toJSON()))).text).toBe("Buy\n\n" + word + "\n");
});

test("formatting one of two identical addresses uses that address's own link syntax", async () => {
  const text = "**www.example.com**\n\n[www.example.com](http://www.example.com)**/docs**\n";
  const strong = fluidSchema.marks.strong.create();
  expect((await edit(text, [new AddMarkStep(18, 33, strong).toJSON()])).text)
    .toBe("**www.example.com**\n\n**[www.example.com](http://www.example.com)/docs**\n");
  const punctuation = "See [www.example.com](http://www.example.com).\n\nSee www.example.com.\n\nMore text.\n";
  await expect(edit(punctuation, [new AddMarkStep(42, 43, strong).toJSON()])).rejects.toThrow("Source projection differs");
});

test("indenting a repeated address preserves its own delimiters", async () => {
  const line = "https://example.com <https://example.com>**/docs**";
  const text = "- one\n- " + line + "\n";
  const projection = await projectFluidSource(text, "md");
  const state = EditorState.create({ doc: projection.doc, selection: TextSelection.create(projection.doc, projection.doc.content.size - 3) });
  let transaction: Transaction | undefined;
  expect(sinkListItem(fluidSchema.nodes.list_item)(state, (tr) => (transaction = tr))).toBe(true);
  const next = await prepareFluidTransaction({ text, revision: 3, format: "md" }, projection, transaction!.steps.map((step) => step.toJSON()));
  expect(next.text).toBe("- one\n  - " + line + "\n");
});

test("deleting after a hyphen and colon cannot turn the paragraph into a table", async () => {
  const text = "Title\n---:x\n";
  const { doc } = await projectFluidSource(text, "mdx");
  const end = doc.content.size - 1;
  const next = await edit(text, new Transform(doc).delete(end - 1, end).steps.map((step) => step.toJSON()));
  expect(next.text).toBe("Title\n\\---:\n");
});
