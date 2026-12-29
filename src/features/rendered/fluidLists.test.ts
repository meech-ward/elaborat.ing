import { expect, test } from "bun:test";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { Fragment, Slice, type Node as PMNode } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { EditorState, TextSelection, type Command, type Selection, type Transaction } from "prosemirror-state";
import { ReplaceStep } from "prosemirror-transform";
import type { DocumentFormat } from "../document";
import { emptyListBackspace, keepingEmptyParagraphs, liftItem, listItemBackspace, headingFrom, lineBreakEnter, nestedStartEnter, quoteStartEnter } from "./fluidCommands";
import {
  fluidSourceOffsetForPosition,
  prepareFluidTransaction,
  projectFluidSource,
  type FluidProjection,
} from "./fluidProjection";
import { fluidSchema } from "./fluidSchema";
import { changeTo } from "./nearestForm";

// List edits in the rendered view, written into the note's source. Each edit
// runs the editor's own key commands (as fluidEditor.ts binds them) on the
// projected document and must be written exactly: the source it makes reads
// back as the document the edit made.

const nodes = fluidSchema.nodes;
const splitText: Command = chainCommands((state, dispatch) => {
  const { $from } = state.selection;
  const task = $from.depth > 1 && $from.node(-1).attrs.checked != null;
  return splitListItem(nodes.list_item, task ? { checked: false } : undefined)(state, dispatch);
}, baseKeymap.Enter);
const enter: Command = keepingEmptyParagraphs(chainCommands(quoteStartEnter, nestedStartEnter, lineBreakEnter(splitText), splitText));
// Backspace as the frame binds it, then the browser's own deletion of a
// character, which ProseMirror reads back as a step.
const backspace: Command = chainCommands(emptyListBackspace, listItemBackspace, baseKeymap.Backspace, (state, dispatch) => {
  const { from, to, empty } = state.selection;
  dispatch?.(state.tr.delete(empty ? from - 1 : from, to));
  return true;
});
const del = baseKeymap.Delete;
const tab = sinkListItem(nodes.list_item);
const untab = liftListItem(nodes.list_item);

type Note = { text: string; format: DocumentFormat; projection: FluidProjection; selection: Selection };

async function note(text: string, format: DocumentFormat = "mdx"): Promise<Note> {
  const projection = await projectFluidSource(text, format);
  return { text, format, projection, selection: TextSelection.atStart(projection.doc) };
}

/** The caret in the `nth` textblock whose text is `block`, `offset` into it (its end by default), or a selection to `to`. */
function caret(n: Note, block: string, offset?: number, to?: number, nth = 0): Note {
  const found: number[] = [];
  n.projection.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.textContent === block) found.push(pos + 1);
    return false;
  });
  if (found[nth] === undefined) throw new Error(`No textblock ${JSON.stringify(block)}`);
  const from = found[nth] + (offset ?? block.length);
  return { ...n, selection: TextSelection.create(n.projection.doc, from, to === undefined ? from : found[nth] + to) };
}

/** The caret at the end of the `nth` textblock. */
function end(n: Note, nth = 0): Note {
  const found: number[] = [];
  n.projection.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    found.push(pos + 1 + node.content.size);
    return false;
  });
  return { ...n, selection: TextSelection.create(n.projection.doc, found[nth]) };
}

async function write(n: Note, tr: Transaction): Promise<Note> {
  const next = await prepareFluidTransaction({ text: n.text, revision: 1, format: n.format }, n.projection, tr.steps.map((step) => step.toJSON()), tr.getMeta("fluidSyntax"));
  // Written exactly: the source reads back as the document the edit made.
  expect(next.nearest).toBeNull();
  expect(next.projection.doc.eq(tr.doc)).toBe(true);
  return { text: next.text, format: n.format, projection: next.projection, selection: TextSelection.create(next.projection.doc, tr.selection.anchor, tr.selection.head) };
}

async function press(n: Note, command: Command): Promise<Note> {
  const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
  let made: Transaction | undefined;
  expect(command(state, (tr) => (made = tr))).toBe(true);
  return write(n, made!);
}

async function type(n: Note, characters: string): Promise<Note> {
  for (const character of characters) {
    const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
    n = await write(n, state.tr.insertText(character));
  }
  return n;
}

async function refused(n: Note, command: Command, message: RegExp | string) {
  const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
  let made: Transaction | undefined;
  expect(command(state, (tr) => (made = tr))).toBe(true);
  await expect(prepareFluidTransaction({ text: n.text, revision: 1, format: n.format }, n.projection, made!.steps.map((step) => step.toJSON()))).rejects.toThrow(message);
}

const shape = (node: PMNode): string => {
  if (node.isText) return JSON.stringify(node.text);
  if (node.type === nodes.object || node.type === nodes.inline_object) return node.type.name;
  const children: string[] = [];
  node.forEach((child) => children.push(shape(child)));
  return `${node.type.name}(${children.join(", ")})`;
};
const islandSources = (n: Note) => n.projection.islands.map((island) => [island.id, n.text.slice(island.from, island.to)]);

for (const format of ["md", "mdx"] as const) {
  test(`${format}: an item that opens with a block, not text, is part of an editable list`, async () => {
    const shapes: Array<[string, string]> = [
      // Nothing after the marker: an empty paragraph there, then the item's blocks.
      ["- \n  - b", "bullet_list(list_item(paragraph(), bullet_list(list_item(paragraph(\"b\")))))"],
      ["-\n  - b", "bullet_list(list_item(paragraph(), bullet_list(list_item(paragraph(\"b\")))))"],
      ["1. \n   - b", "ordered_list(list_item(paragraph(), bullet_list(list_item(paragraph(\"b\")))))"],
      ["- \n  ```js\n  x()\n  ```\n- c", "bullet_list(list_item(paragraph(), object), list_item(paragraph(\"c\")))"],
      ["- \n  # Title\n- c", "bullet_list(list_item(paragraph(), heading(\"Title\")), list_item(paragraph(\"c\")))"],
      // A block on the marker's line: that block alone is an island.
      ["- ```js\n  x()\n  ```\n- b\n- c", "bullet_list(list_item(object), list_item(paragraph(\"b\")), list_item(paragraph(\"c\")))"],
      ["- a\n- # Title\n- c", "bullet_list(list_item(paragraph(\"a\")), list_item(object), list_item(paragraph(\"c\")))"],
      ["- - b\n- c", "bullet_list(list_item(object), list_item(paragraph(\"c\")))"],
      ["- > quoted\n- c", "bullet_list(list_item(object), list_item(paragraph(\"c\")))"],
    ];
    for (const [text, expected] of shapes) expect(shape((await projectFluidSource(text, format)).doc.firstChild!), text).toBe(expected);
    // Its other items take typing, Enter and Tab.
    const fenced = "- ```js\n  x()\n  ```\n- b\n- c";
    expect((await type(caret(await note(fenced, format), "b"), "x")).text).toBe("- ```js\n  x()\n  ```\n- bx\n- c");
    expect((await press(caret(await note(fenced, format), "b"), enter)).text).toBe("- ```js\n  x()\n  ```\n- b\n- \n- c");
    expect((await press(caret(await note(fenced, format), "b"), tab)).text).toBe("- ```js\n  x()\n  ```\n  - b\n- c");
    expect((await press(caret(await note("- # Title\n- b", format), "b", 0), backspace)).text).toBe("- # Title\n  b");
  });

  test(`${format}: Enter at the end of an item with a nested list starts an item that holds the nested list`, async () => {
    const entered = await press(caret(await note("- a\n  - b\n- c", format), "a"), enter);
    expect(entered.text).toBe("- a\n- \n  - b\n- c");
    expect((await type(entered, "x")).text).toBe("- a\n- x\n  - b\n- c");
    expect((await press(caret(await note("- alpha\n  - beta\n- gamma", format), "alpha"), enter)).text).toBe("- alpha\n- \n  - beta\n- gamma");
    expect((await press(caret(await note("1. a\n   - b", format), "a"), enter)).text).toBe("1. a\n2. \n   - b");
    expect((await press(caret(await note("- [ ] a\n  - b", format), "a"), enter)).text).toBe("- [ ] a\n- [ ] \n  - b");
    // A list with blank lines between its items keeps them, and the nested list stays in the new item.
    expect((await press(caret(await note("- a\n\n  - b\n\n- c", format), "a"), enter)).text).toBe("- a\n\n- \n  - b\n\n- c");
    // Deleting such an item's text, and Tab under an empty item.
    expect((await press(caret(await note("- alpha\n  - beta\n- gamma", format), "alpha", 0, 5), backspace)).text).toBe("- \n  - beta\n- gamma");
    expect((await press(caret(await note("- a\n  - b\n  - \n  - d", format), "d"), tab)).text).toBe("- a\n  - b\n  - \n    - d");
    // Typing after a bare marker writes the space the item needs.
    expect((await type(caret(await note("-\n  - b", format), "", 0), "x")).text).toBe("- x\n  - b");
    // In a quote.
    expect((await press(caret(await note("> - a\n>   - b\n> - c", format), "a"), enter)).text).toBe("> - a\n> - \n>   - b\n> - c");
    // Backspace on the new empty line takes the Enter back: the item above
    // has its nested list or code block again, and the caret is at its end.
    for (const list of [
      "- a\n  - b\n- c",
      "- a\n  - b\n  - bb\n- c",
      "1. a\n   1. b\n   2. bb\n2. c",
      "1. a\n   - b\n2. c\n3. d",
      "- [ ] a\n  - [ ] b\n- [ ] c",
      "> - a\n>   - b\n> - c",
      "- top\n  - a\n    - b\n  - c\n- d",
      "- a\n  * b",
      "- a\n  ```js\n  x\n  ```\n- c",
      "1. a\n   ```js\n   x\n   ```\n2. c",
    ]) {
      const back = await press(await press(caret(await note(list, format), "a"), enter), backspace);
      expect(back.text, list).toBe(list);
      expect(back.selection.$head.parent.textContent).toBe("a");
      expect(back.selection.$head.parentOffset).toBe(1);
    }
    // Under an item that ends in a nested list it leaves the list, as before:
    // joined there, the blocks would go a level deeper.
    expect((await press(caret(await note("- a\n  - x\n- \n  - b\n- c", format), "", 0), backspace)).text).toBe("- a\n  - x\n\n\n\n* b\n* c");
  });

  test(`${format}: a nested list an edit moves keeps its own blank lines and bullets, not those of an equal list elsewhere`, async () => {
    // Another item holds the same nested list, spaced or marked another way.
    const loose = "- p\n  - y\n\n  - z\n- a\n  - y\n  - z\n- c";
    const entered = await press(caret(await note(loose, format), "a"), enter);
    expect(entered.text).toBe("- p\n  - y\n\n  - z\n- a\n- \n  - y\n  - z\n- c");
    expect((await press(entered, backspace)).text).toBe(loose);
    expect((await press(caret(await note("- p\n  * y\n  * z\n- a\n  - y\n  - z\n- c", format), "a"), enter)).text).toBe("- p\n  * y\n  * z\n- a\n- \n  - y\n  - z\n- c");
    // Tab makes the nested list again; Shift+Tab sends its lift as one step, made again from the step.
    expect((await press(caret(await note("- q\n  - y\n\n  - z\n\nPara\n\n- a\n  - y\n- z", format), "z", undefined, undefined, 1), tab)).text).toBe("- q\n  - y\n\n  - z\n\nPara\n\n- a\n  - y\n  - z");
    expect((await press(caret(await note("- b\n\n- z\n\nPara\n\n- a\n  - b\n- c", format), "a"), liftItem)).text).toBe("- b\n\n- z\n\nPara\n\na\n\n- b\n- c");
  });

  test(`${format}: a nested list whose first item is empty is set off by a blank line until the item has text`, async () => {
    for (const [list, after, nested] of [
      ["- a\n- b", "- a\n- b\n\n  - ", "- a\n- b\n  - n"],
      ["* a\n* b", "* a\n* b\n\n  * ", "* a\n* b\n  * n"],
      ["+ a\n+ b", "+ a\n+ b\n\n  + ", "+ a\n+ b\n  + n"],
      ["1. a\n2. b", "1. a\n2. b\n\n   1. ", "1. a\n2. b\n   1. n"],
      ["1) a\n2) b", "1) a\n2) b\n\n   1) ", "1) a\n2) b\n   1) n"],
      ["- a\n  - b", "- a\n  - b\n\n    - ", "- a\n  - b\n    - n"],
      ["> - a\n> - b", "> - a\n> - b\n>\n>   - ", "> - a\n> - b\n>   - n"],
    ] as const) {
      // Enter, Tab, then typing: the standard way to start a nested item.
      const sunk = await press(await press(caret(await note(list, format), "b"), enter), tab);
      expect(sunk.text, list).toBe(after);
      expect((await type(sunk, "n")).text, list).toBe(nested);
    }
    // Emptying the first nested item, and typing in it again.
    const emptied = await press(caret(await note("- a\n  - b\n- c", format), "b"), backspace);
    expect(emptied.text).toBe("- a\n\n  - \n- c");
    expect((await type(emptied, "x")).text).toBe("- a\n  - x\n- c");
    expect((await press(emptied, backspace)).text).toBe("- a\n- \n- c");
    // Tab on an empty middle item, and Shift+Tab on an item before an empty one.
    expect((await press(caret(await note("- a\n- \n- c", format), "", 0), tab)).text).toBe("- a\n\n  - \n- c");
    expect((await press(caret(await note("- a\n  - b\n  - \n- c", format), "b"), untab)).text).toBe("- a\n- b\n\n  - \n- c");
    // A list spaced with blank lines keeps them, and a task's box needs none.
    expect((await type(await press(await press(caret(await note("- a\n\n- b", format), "b"), enter), tab), "n")).text).toBe("- a\n\n- b\n\n  - n");
    expect((await press(await press(caret(await note("- [ ] a\n- [ ] b", format), "b"), enter), tab)).text).toBe("- [ ] a\n- [ ] b\n  - [ ] ");
    // Nested lists spaced with blank lines keep them when the item gets text.
    expect((await type(caret(await note("- a\n\n  - \n\n  - c", format), "", 0), "x")).text).toBe("- a\n\n  - x\n\n  - c");
  });

  test(`${format}: an item moved into another list takes that list's marker and number`, async () => {
    for (const d of [".", ")"]) {
      const list = `1${d} a\n2${d} b\n3${d} c`;
      const nested = await press(caret(await note(list, format), "b"), tab);
      expect(nested.text).toBe(`1${d} a\n   1${d} b\n2${d} c`);
      // Shift+Tab brings it back as it was.
      expect((await press(caret(nested, "b"), untab)).text).toBe(list);
      expect((await press(caret(await note(list, format), "c"), tab)).text).toBe(`1${d} a\n2${d} b\n   1${d} c`);
      expect((await press(caret(await note(list, format), "a"), untab)).text).toBe(`a\n\n1${d} b\n2${d} c`);
      expect((await press(caret(await note(list, format), "b"), untab)).text).toBe(`1${d} a\n\nb\n\n1${d} c`);
    }
    expect((await press(caret(await note("3. a\n4. b", format), "b"), tab)).text).toBe("3. a\n   1. b");
    expect((await press(caret(await note("3. a\n4. b", format), "a"), untab)).text).toBe("a\n\n3. b");
    // Lifting an item with siblings after it is two steps; each is written.
    expect((await press(caret(await note("1. a\n   1. b\n   2. c\n2. d", format), "b"), untab)).text).toBe("1. a\n2. b\n   1. c\n3. d");
    // Between bullet and ordered lists, the item's later lines move with its marker.
    expect((await press(caret(await note("1. a\n   - b\n   - c\n2. d", format), "b"), untab)).text).toBe("1. a\n2. b\n   - c\n3. d");
    expect((await press(caret(await note("1. a\n   - b\n   - c\n2. d", format), "c"), untab)).text).toBe("1. a\n   - b\n2. c\n3. d");
    expect((await press(caret(await note("- a\n  1. x\n  2. y", format), "y"), tab)).text).toBe("- a\n  1. x\n     1. y");
    expect((await press(caret(await note("- a\n- b\n  - c\n    - d\n- e", format), "c"), untab)).text).toBe("- a\n- b\n- c\n  - d\n- e");
    // Joining two lists with different bullets makes one list with the first's.
    expect((await press(caret(await note("* a\n+ b", format), "b", 0), backspace)).text).toBe("* a\n* b");
    // In a quote.
    expect((await press(caret(await note("> 1. a\n> 2. b\n> 3. c", format), "b"), tab)).text).toBe("> 1. a\n>    1. b\n> 2. c");
  });

  test(`${format}: a list numbered 1, 2, 3 keeps counting; one numbered 1, 1, 1 or by no rule keeps its numbers`, async () => {
    const entered = await type(await press(caret(await note("1) a\n2) b", format), "a"), enter), "c");
    expect(entered.text).toBe("1) a\n2) c\n3) b");
    // Enter then Backspace gives the note back as it was.
    expect((await press(caret(entered, "c", 0), backspace)).text).toBe("1) ac\n2) b");
    expect((await press(caret(await note("1. a\n1. b", format), "a"), enter)).text).toBe("1. a\n1. \n1. b");
    expect((await press(caret(await note("1. a\n5. b\n3. c", format), "a"), enter)).text).toBe("1. a\n2. \n5. b\n3. c");
    // From 9 to 10 the item's later lines move one column with it.
    expect((await press(caret(await note("8. a\n9. b\n   - x\n10. c", format), "a"), enter)).text).toBe("8. a\n9. \n10. b\n    - x\n11. c");
    expect((await press(caret(await note("8. a\n9. b\n10. c\n11. d", format), "b", 0), backspace)).text).toBe("8. ab\n9. c\n10. d");
    // A selection across items, and Delete at an item's end.
    expect((await press(caret(await note("1. one\n2. two\n3. three\n4. four", format), "one", 2), (state, dispatch) => {
      const two = state.doc.resolve(state.selection.from).end() + 5;
      dispatch?.(state.tr.delete(state.selection.from, two));
      return true;
    })).text).toBe("1. onwo\n2. three\n3. four");
    // Delete at an item's end, as ProseMirror's joinForward makes it (b's paragraph moves into a).
    expect((await press(caret(await note("1. a\n2. b\n3. c", format), "a"), del)).text).toBe("1. a\n\n   b\n2. c");
    // The items that count on keep the gaps between them as written.
    expect((await press(caret(await note("1. a\n2. b\n\n3. c", format), "a"), enter)).text).toBe("1. a\n2. \n3. b\n\n4. c");
    expect((await press(caret(await note("1. a\n2. b\n\n3. c", format), "a"), del)).text).toBe("1. a\n\n   b\n\n2. c");
    expect((await press(caret(await note("1. a\n\n2. b\n3. c\n4. d", format), "a"), enter)).text).toBe("1. a\n\n2. \n\n3. b\n4. c\n5. d");
    expect((await press(caret(await note("1. a\n2. b\n3. c\n\n4. d", format), "b"), tab)).text).toBe("1. a\n   1. b\n2. c\n\n3. d");
    expect((await press(caret(await note("8. a\n9. b\n   - x\n\n10. c", format), "a"), enter)).text).toBe("8. a\n9. \n10. b\n    - x\n\n11. c");
    // An item set in further than the first keeps its own indent on its later lines.
    expect((await press(caret(await note("1. a\n2. b\n 3. c\n    - d", format), "a"), enter)).text).toBe("1. a\n2. \n3. b\n 4. c\n    - d");
    expect((await press(caret(await note("1. a\n 2. b\n    - x\n3. c", format), "a"), enter)).text).toBe("1. a\n 2. \n 3. b\n    - x\n4. c");
    // A byte order mark before the list takes no column.
    expect((await press(caret(await note("﻿1. a\n2. b\n   - x\n3. c", format), "a"), enter)).text).toBe("﻿1. a\n2. \n3. b\n   - x\n4. c");
    expect((await press(caret(await note("﻿- a\n- b\n- c", format), "b"), tab)).text).toBe("﻿- a\n  - b\n- c");
  });

  test(`${format}: "1. " typed at the start of a bullet item makes it a numbered list under the item before`, async () => {
    let n = caret(await note("- a\n- b", format), "b", 0);
    n = await type(n, "1.");
    const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
    // The frame's input rule (fluidEditor.ts): take out "1." and wrap the paragraph in a list.
    const tr = state.tr.delete(state.selection.from - 2, state.selection.from);
    wrapInList(nodes.ordered_list, { order: 1 })(state.apply(tr), (next) => {
      for (const step of next.steps) tr.step(step);
    });
    expect((await write(n, tr)).text).toBe("- a\n  1. b");
  });

  test(`${format}: a bullet typed at the start of a line marks only the list it makes`, async () => {
    // The frame's input rule: the bullet taken out, the paragraph wrapped in
    // a list, and the bullet sent as a hint for the list it makes.
    const bullet = async (n: Note, marker: "-" | "*" | "+") => {
      n = await type(n, marker);
      const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
      const tr = state.tr.delete(state.selection.from - 1, state.selection.from).setMeta("fluidSyntax", { marker });
      wrapInList(nodes.bullet_list)(state.apply(tr), (next) => {
        for (const step of next.steps) tr.step(step);
      });
      return write(n, tr);
    };
    // In an empty item: a nested list with the typed bullet, in a list that keeps its own.
    for (const list of ["* a\n* c", "+ a\n+ c", "- a\n- c"]) {
      const outer = list[0];
      const nested = await bullet(await press(caret(await note(list, format), "a"), enter), "-");
      expect(nested.text, list).toBe(`${outer} a\n\n  - \n${outer} c`);
    }
    expect((await bullet(caret(await note("* a\n* b", format), "b", 0), "-")).text).toBe("* a\n  - b");
    // Beside a list with the same bullet, the new list takes another, or the two would join.
    expect((await bullet(caret(await note("- a\n- b\n\nc", format), "c", 0), "-")).text).toBe("- a\n- b\n\n* c");
    expect((await bullet(caret(await note("- a\n\nc", format), "c", 0), "-")).text).toBe("- a\n\n* c");
    expect((await bullet(caret(await note("* a\n\nc", format), "c", 0), "*")).text).toBe("* a\n\n- c");
    expect((await bullet(caret(await note("Para\n\nc", format), "c", 0), "+")).text).toBe("Para\n\n+ c");
  });

  test(`${format}: a number typed with a bracket at the start of a line marks only the list it makes`, async () => {
    const number = async (n: Note, delimiter: "." | ")") => {
      n = await type(n, `3${delimiter}`);
      const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
      const tr = state.tr.delete(state.selection.from - 2, state.selection.from);
      if (delimiter === ")") tr.setMeta("fluidSyntax", { marker: ")" });
      wrapInList(nodes.ordered_list, { order: 3 })(state.apply(tr), (next) => {
        for (const step of next.steps) tr.step(step);
      });
      return (await write(n, tr)).text;
    };
    expect(await number(caret(await note("Para\n\nc", format), "c", 0), ")")).toBe("Para\n\n3) c");
    expect(await number(caret(await note("Para\n\nc", format), "c", 0), ".")).toBe("Para\n\n3. c");
    // Beside a numbered list, the new one takes the other mark. In an item it goes under the one above.
    expect(await number(caret(await note("1) a\n\nc", format), "c", 0), ")")).toBe("1) a\n\n3. c");
    expect(await number(caret(await note("1. a\n\nc", format), "c", 0), ")")).toBe("1. a\n\n3) c");
    expect(await number(caret(await note("- a\n- c", format), "c", 0), ")")).toBe("- a\n\n  3) c");
    // A bullet's mark is not a number's, nor the other way round.
    const n = await type(caret(await note("Para\n\nc", format), "c", 0), "-");
    const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
    const tr = state.tr.delete(state.selection.from - 1, state.selection.from).setMeta("fluidSyntax", { marker: ")" });
    wrapInList(nodes.bullet_list)(state.apply(tr), (next) => {
      for (const step of next.steps) tr.step(step);
    });
    expect((await write(n, tr)).text).toBe("Para\n\n- c");
  });

  test(`${format}: Enter or Shift+Tab on an empty middle item splits the list around an empty paragraph`, async () => {
    for (const [list, split] of [
      ["- a\n- \n- c", "- a\n\n\n\n* c"],
      ["* a\n* \n* c", "* a\n\n\n\n- c"],
      ["1. a\n2. \n3. c", "1. a\n\n\n\n1) c"],
      ["1) a\n2) \n3) c", "1) a\n\n\n\n1. c"],
      ["- [ ] a\n- [ ] \n- [ ] c", "- [ ] a\n\n\n\n* [ ] c"],
      ["- a\n\n- \n\n- c", "- a\n\n\n\n* c"],
    ] as const) {
      const entered = await press(caret(await note(list, format), "", 0), enter);
      expect(entered.text, list).toBe(split);
      expect((await press(caret(await note(list, format), "", 0), untab)).text, list).toBe(split);
    }
    // Backspace on the empty paragraph, or Delete at the end of the first
    // list, joins the lists again, with one bullet.
    const split = await press(caret(await note("- a\n- \n- c", format), "", 0), enter);
    expect((await press(caret(split, "", 0), backspace)).text).toBe("- a\n- \n- c");
    expect((await press(caret(split, "a"), del)).text).toBe("- a\n- \n- c");
    expect((await press(caret(await note("- a\n\n* c", format), "c", 0), backspace)).text).toBe("- a\n- c");
    // On the first item, the empty paragraph goes above the list.
    expect((await press(caret(await note("- \n- b\n- c", format), "", 0), enter)).text).toBe("\n\n\n\n- b\n- c");
    // Markdown has no empty paragraph inside a quote: there it is refused.
    await refused(caret(await note("> - a\n> - \n> - c", format), "", 0), enter, "Source projection differs");
  });

  test(`${format}: a block rewritten next to another on the line before or after it is set apart by a blank line`, async () => {
    expect((await press(caret(await note("* a\n+ b", format), "b"), untab)).text).toBe("* a\n\nb");
    expect((await press(caret(await note("para\n- a", format), "a"), untab)).text).toBe("para\n\na");
    expect((await press(caret(await note("para\n- a", format), "a", 0, 1), backspace)).text).toBe("para\n\n- ");
  });

  test(`${format}: text typed or deleted beside an image is written at the image's edge`, async () => {
    expect((await type(end(await note("Hello ![x](a.png)", format)), "z")).text).toBe("Hello ![x](a.png)z");
    expect((await type(await note("![x](a.png) there", format), "z")).text).toBe("z![x](a.png) there");
    expect((await type(end(await note("![x](a.png)", format)), "z")).text).toBe("![x](a.png)z");
    expect((await type(end(await note("- ![x](a.png)", format)), "z")).text).toBe("- ![x](a.png)z");
    // Inside the image's formatting.
    expect((await type(end(await note("**![x](a.png)**", format)), "z")).text).toBe("**![x](a.png)z**");
    // Between two images, after the first.
    const two = await note("![a](a.png)![b](b.png)", format);
    expect((await type({ ...two, selection: TextSelection.create(two.projection.doc, 2) }, "z")).text).toBe("![a](a.png)z![b](b.png)");
    // The space before an image, and Backspace joining an item to an image's item.
    expect((await press(caret(await note("Hello ![x](a.png)", format), "Hello ", 6), backspace)).text).toBe("Hello![x](a.png)");
    expect((await press(caret(await note("- ![x](a.png)\n- b", format), "b", 0), backspace)).text).toBe("- ![x](a.png)b");
    // The image's edges have source offsets, as text does.
    const image = await note("Hello ![x](a.png)", format);
    expect(fluidSourceOffsetForPosition(image.projection, 8)).toBe("Hello ![x](a.png)".length);
    // Text over a selection with an image in it takes the image's place. With
    // only the image selected, the frame types after it (`afterSelected`).
    const selected = { ...image, selection: TextSelection.create(image.projection.doc, 5, 8) };
    expect((await type(selected, "z")).text).toBe("Hellz");
  });

  test(`${format}: Enter, Tab and Shift+Tab around a code block in a list move it as written`, async () => {
    const fenced = "- a\n  ```js\n  x()\n  ```\n- b";
    const entered = await press(caret(await note(fenced, format), "a"), enter);
    expect(entered.text).toBe("- a\n- \n  ```js\n  x()\n  ```\n- b");
    expect(islandSources(entered)).toEqual(islandSources(await note(fenced, format)));
    expect((await press(caret(await note(fenced, format), "b"), tab)).text).toBe("- a\n  ```js\n  x()\n  ```\n  - b");
    expect((await press(caret(await note(fenced, format), "b"), untab)).text).toBe("- a\n  ```js\n  x()\n  ```\n\nb");
    expect((await press(caret(await note(fenced, format), "b", 0), backspace)).text).toBe("- a\n  ```js\n  x()\n  ```\n  b");
    // Out of the list the code block keeps its name, and its code is exactly as it was.
    const lifted = await press(caret(await note(fenced, format), "a"), untab);
    expect(lifted.text).toBe("a\n\n```js\nx()\n```\n\n- b");
    expect(lifted.projection.islands.map((island) => island.id)).toEqual((await note(fenced, format)).projection.islands.map((island) => island.id));
    // In an ordered list the code block moves one column with a wider number.
    expect((await press(caret(await note("8. a\n9. ```js\n   x\n   ```", format), "a"), enter)).text).toBe("8. a\n9. \n10. ```js\n    x\n    ```");
    // An image in a list.
    expect((await press(caret(await note("- ![x](a.png)\n- b", format), "b"), tab)).text).toBe("- ![x](a.png)\n  - b");
    expect((await press(caret(await note("- ![x](a.png)\n- b", format), "b"), untab)).text).toBe("- ![x](a.png)\n\nb");
    expect((await press(caret(await note("- ![x](a.png)\n- b", format), "b", 0), untab)).text).toBe("- ![x](a.png)\n\nb");
    // Joined items keep a tight list tight, where the next block can start on the next line.
    for (const [list, command, block, offset, joined] of [
      ["- a\n  ```js\n  x\n  ```\n- b\n- c", backspace, "b", 0, "- a\n  ```js\n  x\n  ```\n  b\n- c"],
      ["1. a\n   ```js\n   x\n   ```\n2. b\n3. c", backspace, "b", 0, "1. a\n   ```js\n   x\n   ```\n   b\n2. c"],
      ["- a\n- ```js\n  x()\n  ```\n- c", del, "a", undefined, "- a\n  ```js\n  x()\n  ```\n- c"],
      ["- a\n- ```js\n  x()\n  ```\n- c", backspace, "c", 0, "- a\n- ```js\n  x()\n  ```\n  c"],
      ["- a\n  # Title\n- b", del, "Title", undefined, "- a\n  # Title\n  b"],
      ["- # Title\n- b", backspace, "b", 0, "- # Title\n  b"],
      ["- a\n  > q\n- b", backspace, "b", 0, "- a\n  > qb"],
      // Not a paragraph after a quote, which would continue it, nor in a loose list.
      ["- a\n  > q\n- b", del, "q", undefined, "- a\n  > q\n\n  b"],
      ["- a\n  ```js\n  x\n  ```\n\n- b\n\n- c", backspace, "b", 0, "- a\n  ```js\n  x\n  ```\n\n  b\n\n- c"],
    ] as const)
      expect((await press(caret(await note(list, format), block, offset), command)).text, list).toBe(joined);
    // A fence its item's end closes would take in any line after it.
    await refused(caret(await note("- a\n  ```js\n  x\n- b", format), "b", 0), backspace, "Unsupported structural endpoint");
    // A delete from the one item's text to the end of the other's takes out the code block between.
    const across = await press(caret(await note(fenced, format), "a", 0, undefined, 0), (state, dispatch) => {
      const b = state.doc.content.size - 3;
      dispatch?.(state.tr.delete(state.selection.from, b));
      return true;
    });
    expect(across.text).toBe("- ");
  });
}

test("a code block set in further than its item's text keeps that indent, and its code, wherever it goes", async () => {
  const text = "- a\n\n   ```js\n   x()\n    y()\n   ```\n- b";
  const original = (await note(text)).projection.islands.map((island) => island.id);
  const kept = await press(caret(await note(text), "b"), tab);
  expect(kept.text).toBe("- a\n\n   ```js\n   x()\n    y()\n   ```\n  - b");
  const lifted = await press(caret(await note(text), "a"), untab);
  expect(lifted.text).toBe("a\n\n ```js\n x()\n  y()\n ```\n\n- b");
  for (const edited of [kept, lifted]) expect(edited.projection.islands.map((island) => island.id)).toEqual(original);
});

test("a code block in a quoted list is not moved out of its item", async () => {
  // Its lines carry the quote's markers: moved out of the item they would
  // change, and with them the island, so the edit is refused.
  await refused(caret(await note("> - a\n>   ```js\n>   x()\n>   ```\n> - b"), "a"), untab, "Source projection differs");
});

for (const format of ["md", "mdx"] as const) {
  test(`${format}: a list in a quote moves around a block on more than one line that stays where it is`, async () => {
    const fenced = "> - a\n> - b\n>\n> ```js\n> x\n> ```";
    const entered = await press(caret(await note(fenced, format), "a"), enter);
    expect(entered.text).toBe("> - a\n> - \n> - b\n>\n> ```js\n> x\n> ```");
    expect(islandSources(entered)).toEqual(islandSources(await note(fenced, format)));
    expect((await press(caret(await note(fenced, format), "b"), tab)).text).toBe("> - a\n>   - b\n>\n> ```js\n> x\n> ```");
    expect((await press(caret(await note("> ```js\n> x\n> ```\n>\n> - a\n> - b", format), "a"), enter)).text).toBe("> ```js\n> x\n> ```\n>\n> - a\n> - \n> - b");
    if (format === "mdx")
      expect((await press(caret(await note("> - a\n> - b\n>\n> <Counter\n>   initial={1}\n> />", format), "a"), enter)).text).toBe("> - a\n> - \n> - b\n>\n> <Counter\n>   initial={1}\n> />");
  });
}

for (const format of ["md", "mdx"] as const) {
  test(`${format}: an edit in a quote leaves the rest of the quote as it is written`, async () => {
    // Enter, Tab and Shift+Tab: the blank lines between items, and those of the quote's other blocks.
    for (const [text, block, command, expected] of [
      ["> 1. a\n> 2. b\n>\n> 3. c", "b", enter, "> 1. a\n> 2. b\n>\n> 3. \n>\n> 4. c"],
      ["> - a\n> - b\n> - c", "b", enter, "> - a\n> - b\n> - \n> - c"],
      ["> text\n>\n> - a\n>\n> - b\n>\n> after\n> it", "a", enter, "> text\n>\n> - a\n>\n> - \n>\n> - b\n>\n> after\n> it"],
      ["> - a\n>\n> - b\n>\n> - c", "b", tab, "> - a\n>\n>   - b\n>\n> - c"],
      ["> - a\n>   - b\n>\n> - c", "b", untab, "> - a\n>\n> - b\n>\n> - c"],
      ["> - a\n>   - b\n>\n>   - c\n> - d", "b", enter, "> - a\n>   - b\n>\n>   - \n>\n>   - c\n> - d"],
      // A quote in a quote, and one in a list's item, under the item's text with a blank line.
      [">> - a\n>> - b\n>\n> after", "b", enter, ">> - a\n>> - b\n>> - \n>\n> after"],
      ["- x\n\n  > - a\n  >\n  > - b\n- y", "a", enter, "- x\n\n  > - a\n  >\n  > - \n  >\n  > - b\n- y"],
      // A block of another kind, one taken out of a list, and a list's end.
      ["> # Top\n> text\n>\n> last\n> line", "text", headingFrom(2), "> # Top\n> ## text\n>\n> last\n> line"],
      ["> - a\n> - b\n>\n> last\n> line", "b", untab, "> - a\n>\n> b\n>\n> last\n> line"],
    ] as const)
      expect((await press(caret(await note(text, format), block), command)).text, text).toBe(expected);
  });

  test(`${format}: the items after one that leaves its list keep the blank lines between them`, async () => {
    for (const [text, block, command, expected] of [
      ["- a\n\n  - b\n\n- c", "a", liftItem, "a\n\n- b\n\n- c"],
      ["- a\n- b\n- c\n\n- d", "b", untab, "- a\n\nb\n\n- c\n\n- d"],
      ["- a\n\n- b\n\n- c\n- d", "b", untab, "- a\n\nb\n\n- c\n- d"],
      ["1. a\n2. b\n3. c\n\n4. d", "b", untab, "1. a\n\nb\n\n1. c\n\n2. d"],
      ["- a\n- \n- c\n\n- d", "", enter, "- a\n\n\n\n* c\n\n* d"],
    ] as const)
      expect((await press(caret(await note(text, format), block), command)).text, text).toBe(expected);
  });

  test(`${format}: Tab under an item that opens with a list gives the new nested list another bullet`, async () => {
    for (const [text, expected] of [
      ["- - b\n- c", "- - b\n  * c"],
      ["* * b\n* c\n* d", "* * b\n  - c\n* d"],
      ["1. 1. b\n2. c\n3. d", "1. 1. b\n   1) c\n2. d"],
      ["- - b\n\n- c", "- - b\n\n  * c"],
      // Of another kind already, or with a list of its own there.
      ["- 1. b\n- c", "- 1. b\n  - c"],
      ["- - b\n  * x\n- c", "- - b\n  * x\n  * c"],
    ] as const)
      expect((await press(caret(await note(text, format), "c"), tab)).text, text).toBe(expected);
  });
}

test("a note with Windows line ends keeps them, and its lists their spacing", async () => {
  const windows = (text: string) => text.replaceAll("\n", "\r\n");
  for (const [text, block, command, at] of [
    ["one\n\ntwo\nmore\n", "one", enter],
    ["- a\n- b\n- c\n", "b", enter],
    ["- a\n\n- b\n\n- c\n", "b", tab],
    ["- a\n\n- b\n\n- c\n", "a", untab],
    ["> - a\n>\n> - b\n", "b", tab],
    ["1. a\n2. b\n   more\n3. c\n", "a", enter],
    ["one\n\ntwo\n", "one", headingFrom(2)],
    ["one\n\ntwo\n", "one", wrapInList(nodes.bullet_list)],
    // In a quote, with a list inside a list, and with text under the list.
    ["> - a\n>\n>   - b\n>\n>   - c\n>\n> - d\n", "d", enter],
    ["> - a\n>\n>   - b\n>\n>   - c\n>\n> - d\n", "b", untab],
    ["> - a\n>\n>   - b\n>\n>   - c\n>\n> - d\n", "a", enter],
    ["> said\n>\n> - a\n> - b\n>\n> after\n", "said", backspace, 0],
    ["> said\n>\n> - a\n> - b\n>\n> after\n", "after", enter, 0],
  ] as Array<[string, string, Command, number?]>) {
    const plain = await press(caret(await note(text, "md"), block, at), command);
    expect((await press(caret(await note(windows(text), "md"), block, at), command)).text, text).toBe(windows(plain.text));
  }
  // The text typed on a new line, too.
  expect((await type(await press(caret(await note("one\r\n\r\ntwo\r\n", "md"), "one"), enter), "x")).text).toBe("one\r\n\r\nx\r\n\r\ntwo\r\n");
});

test("components in a list move with their items", async () => {
  const text = "- a\n  <Counter initial={1} />\n- b";
  expect((await press(caret(await note(text), "b"), tab)).text).toBe("- a\n  <Counter initial={1} />\n  - b");
  expect((await press(caret(await note(text), "a"), enter)).text).toBe("- a\n- \n  <Counter initial={1} />\n- b");
  expect((await type(end(await note("Hello <Counter />")), "z")).text).toBe("Hello <Counter />z");
  expect((await type(await note("<Counter /> there"), "z")).text).toBe("z<Counter /> there");
  expect((await press(caret(await note("- <Counter />\n- b"), "b"), tab)).text).toBe("- <Counter />\n  - b");
});

test("Shift+Tab on an item with a nested list and items after it, sent as one step with the lists joined, is written", async () => {
  // The frame joins the two lists liftListItem would leave side by side.
  for (const [text, lifted] of [
    ["- alpha\n  - b\n- c", "alpha\n\n- b\n- c"],
    ["1. alpha\n   1. b\n2. c", "alpha\n\n1. b\n2. c"],
  ] as const) {
    const n = caret(await note(text), "alpha");
    const state = EditorState.create({ doc: n.projection.doc, selection: n.selection });
    let made: Transaction | undefined;
    untab(state, (tr) => (made = tr));
    const blocks: PMNode[] = [];
    made!.doc.forEach((block) => {
      const last = blocks.at(-1);
      if (last && last.type === block.type && (block.type === nodes.bullet_list || block.type === nodes.ordered_list))
        blocks[blocks.length - 1] = last.copy(last.content.append(block.content));
      else blocks.push(block);
    });
    const joined = made!.doc.copy(Fragment.fromArray(blocks));
    const result = await prepareFluidTransaction({ text, revision: 1, format: "mdx" }, n.projection, changeTo(n.projection.doc, joined).steps.map((step) => step.toJSON()));
    expect(result.text).toBe(lifted);
    expect(result.projection.doc.eq(joined)).toBe(true);
  }
});

test("Enter at the start of an item's later text starts an item there, and of a heading in a quote opens a line above it", async () => {
  const entered = async (text: string, block: string) => {
    const next = await press(caret(await note(text), block, 0), enter);
    // The caret stays at the start of the text.
    expect(next.selection.$from.parent.textContent).toBe(block);
    expect(next.selection.$from.parentOffset).toBe(0);
    return next.text;
  };
  expect(await entered("- a\n\n  b\n- c\n", "b")).toMatch(/^- a\n+- b\n+- c\n$/);
  expect(await entered("- [x] a\n\n  b\n", "b")).toMatch(/^- \[x\] a\n+- \[ \] b\n$/);
  expect(await entered("> One.\n>\n> ## Two\n", "Two")).toBe("> One.\n\n\n\n> ## Two\n");
  // A quote in a quote has no place for the line, and an item no place for a heading first: nothing changes, and nothing is refused.
  for (const text of ["> > One.\n> >\n> > Two.\n", "- a\n\n  ## Two.\n"]) {
    const nested = caret(await note(text), "Two.", 0);
    let made: Transaction | undefined;
    expect(enter(EditorState.create({ doc: nested.projection.doc, selection: nested.selection }), (tr) => (made = tr))).toBe(true);
    expect(made).toBeUndefined();
  }
});

for (const format of ["md", "mdx"] as const)
  test(`${format}: Enter at the end of a line the source wraps, and spaces and deletes at either end`, async () => {
    for (const [text, written] of [
      ["one\ntwo\n", "one\n\ntwo\n"],
      ["one\r\ntwo\r\n", "one\n\ntwo\n"],
      ["one\\\ntwo\n", "one\n\ntwo\n"],
      ["> one\n> two\n", "> one\n>\n> two\n"],
      ["- one\n  two\n- c\n", "- one\n- two\n- c\n"],
    ])
      for (const side of ["before", "after"]) {
        const n = await note(text, format);
        const { $from } = TextSelection.atStart(n.projection.doc);
        const line = $from.parent.textBetween(0, $from.parent.content.size, undefined, "\n");
        const offset = side === "before" ? 3 : line.indexOf("two");
        const entered = await press({ ...n, selection: TextSelection.create(n.projection.doc, $from.start() + offset) }, enter);
        expect(entered.text.replaceAll("\r\n", "\n"), `${text} ${side}`).toBe(written);
        expect(entered.selection.$from.parentOffset).toBe(0);
        expect(entered.selection.$from.parent.textContent).toBe("two");
      }
    // Over text beside a line break, the break goes too.
    for (const [text, taken, written] of [
      ["one\ntwo three\n", "two ", "one\n\nthree\n"],
      ["one two\nthree\n", " two", "one\n\nthree\n"],
      ["one\ntwo\nthree\n", "two", "one\n\nthree\n"],
      ["one\\\ntwo three\n", "two ", "one\n\nthree\n"],
    ]) {
      const n = await note(text, format);
      const { $from } = TextSelection.atStart(n.projection.doc);
      const at = $from.start() + $from.parent.textBetween(0, $from.parent.content.size, undefined, "\n").indexOf(taken);
      const entered = await press({ ...n, selection: TextSelection.create(n.projection.doc, at, at + taken.length) }, enter);
      expect(entered.text, text).toBe(written);
      expect(entered.selection.$from.parentOffset).toBe(0);
    }
    // Enter with only a space after the caret is Enter at the end.
    const ended = await press(caret(await note("one \n\nend\n", format), "one ", 3), enter);
    expect((await type(ended, "new")).text).toBe("one\n\nnew\n\nend\n");
    // A space at a line's end is kept, and is plain again once a letter follows.
    const spaced = await type(caret(await note("one\ntwo\n", format), "one\ntwo", 3), " ");
    expect(spaced.text).toBe("one&#32;\ntwo\n");
    expect((await type(spaced, "more words")).text).toBe("one more words\ntwo\n");
    // Also where the source has a space nobody sees at that line's end, after formatting or a link too.
    for (const [text, held, written] of [
      ["one \ntwo\n", "one&#32;\ntwo\n", "one x\ntwo\n"],
      ["- one\t\n  two\n", "- one&#32;\n  two\n", "- one x\n  two\n"],
      ["> [one](a) \n> two\n", "> [one](a)&#32;\n> two\n", "> [one](a) x\n> two\n"],
      ["> **one**\n> two\n", "> **one&#32;**\n> two\n", "> **one x**\n> two\n"],
    ]) {
      const n = await note(text, format);
      const held1 = await type({ ...n, selection: TextSelection.create(n.projection.doc, TextSelection.atStart(n.projection.doc).$from.start() + 3) }, " ");
      expect(held1.text).toBe(held);
      expect((await type(held1, "x")).text).toBe(written);
    }
    // Typed fast, a few keys go as one edit.
    let burst = caret(await note("one\ntwo\n", format), "one\ntwo", 3);
    for (const keys of [" ", "more ", "  ", "words"])
      burst = await write(burst, EditorState.create({ doc: burst.projection.doc, selection: burst.selection }).tr.insertText(keys));
    expect(burst.text).toBe("one more   words\ntwo\n");
    // Deleting the first line's text leaves its break, plain again once there is text before it.
    for (const text of ["one\ntwo\n", "one\r\ntwo\r\n", "> one\n> two\n", "> - one\n>   two\n", "- [ ] one\n  two\n"]) {
      const n = await note(text, format);
      const { $from } = TextSelection.atStart(n.projection.doc);
      const gone = await press({ ...n, selection: TextSelection.create(n.projection.doc, $from.pos, $from.pos + 3) }, backspace);
      expect(gone.text).toBe(text.replace(/one\r?\n[> ]*/, "&#10;"));
      expect((await type(gone, "one")).text).toBe(text);
    }
    // Deleting the last word of a line leaves its space.
    const shorter = await note("one two\nthree\n", format);
    let made = caret(shorter, "one two\nthree", 7);
    for (let key = 0; key < 3; key++) made = await press(made, backspace);
    expect(made.text).toBe("one&#32;\nthree\n");
    expect((await type(made, "x")).text).toBe("one x\nthree\n");
  });

for (const format of ["md", "mdx"] as const)
  test(`${format}: a block written again in a list or a quote keeps the lines of its other text as they are`, async () => {
    const at = async (text: string, offset: number) => {
      const n = await note(text, format);
      return { ...n, selection: TextSelection.create(n.projection.doc, TextSelection.atStart(n.projection.doc).$from.start() + offset) };
    };
    for (const [prefix, later] of [["- ", "  "], ["1. ", "   "], ["- [ ] ", "  "], ["> ", "> "], ["> - ", ">   "], ["> > ", "> > "], ["- ", "\t"], ["- ", "      "]]) {
      const text = `${prefix}**one**\n${later}two **three**\n${later}four\n`;
      // Typing at the end of the bold text, a letter at a time.
      expect((await type(await at(text, 3), "xy")).text, text).toBe(text.replace("one", "onexy"));
    }
    // Enter in it.
    expect((await press(await at("> **one** a\n> two\n", 1), enter)).text).toBe("> **o**\n>\n> **ne** a\n> two\n");
    expect((await press(await at("- **one** a **b**\n  two\n", 1), enter)).text).toBe("- **o**\n- **ne** a **b**\n  two\n");
  });

test("a paragraph of several lines becomes a heading of one", async () => {
  // As one step, as the editor makes it of "## ".
  const heading = async (text: string) => {
    const n = await note(text);
    let made: Transaction | undefined;
    headingFrom(2)(EditorState.create({ doc: n.projection.doc, selection: n.selection }), (tr) => (made = tr));
    const step = changeTo(n.projection.doc, made!.doc);
    return (await prepareFluidTransaction({ text, revision: 1, format: "mdx" }, n.projection, step.steps.map((s) => s.toJSON()))).text;
  };
  expect(await heading("one\ntwo **a\nb**\\\nc\n")).toBe("## one two **a b** c\n");
  expect(await heading("one\n")).toBe("## one\n");
});

test("a step that moves, copies or formats an island in place of moving blocks around it is refused", async () => {
  const text = "- a\n  ```js\n  x()\n  ```\n- b ![i](i.png)";
  const projection = await projectFluidSource(text, "mdx");
  const object = projection.mapping.nodes.find((entry) => entry.node.type === nodes.object)!;
  const image = projection.mapping.nodes.find((entry) => entry.node.type === nodes.inline_object)!;
  // A second copy of the code block in a new item.
  const copy = nodes.list_item.create(null, [nodes.paragraph.create(), object.node]);
  const at = projection.doc.firstChild!.firstChild!.nodeSize + 1;
  // The image made bold by a block rewrite.
  const item = projection.doc.firstChild!.child(1);
  const bold = nodes.list_item.create(null, nodes.paragraph.create(null, [fluidSchema.text("b "), image.node.mark([fluidSchema.marks.strong.create()])]));
  for (const step of [
    new ReplaceStep(at, at, new Slice(Fragment.from(copy), 0, 0)),
    new ReplaceStep(at, at + item.nodeSize, new Slice(Fragment.from(bold), 0, 0)),
  ])
    await expect(prepareFluidTransaction({ text, revision: 1, format: "mdx" }, projection, [step.toJSON()])).rejects.toThrow("Selection crosses a protected object");
});
