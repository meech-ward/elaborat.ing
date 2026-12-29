import { expect, test } from "bun:test";
import { blankAction, type BlockRow } from "./blankClick";

/** Blocks 20 px tall and 14 px apart from y = 30, in a column from x = 140 to 820. */
const rows = (...kinds: BlockRow["kind"][]): BlockRow[] =>
  kinds.map((kind, index) => ({ kind, top: 30 + index * 34, bottom: 50 + index * 34, left: 140, right: 820 }));
const beside = (index: number) => 40 + index * 34;
const under = (index: number, px = 7) => 50 + index * 34 + px;

test("under the last block a click opens a new line, unless it is a line of text or an empty one just above", () => {
  expect(blankAction(rows("object"), 400, under(0, 200))).toEqual({ line: 1 });
  expect(blankAction(rows("object"), 400, under(0, 2))).toEqual({ line: 1 });
  expect(blankAction(rows("text"), 400, under(0, 200))).toEqual({ line: 1 });
  // Close under words, the click is on them.
  expect(blankAction(rows("text"), 400, under(0, 13))).toEqual({ caret: 0 });
  expect(blankAction(rows("text"), 400, under(0, 14))).toEqual({ line: 1 });
  // One empty line at the end is enough, however far down the click.
  expect(blankAction(rows("object", "empty"), 400, under(1, 200))).toEqual({ caret: 1 });
});

test("above the first block a click opens a line over an object, and else goes to the start of the text", () => {
  expect(blankAction(rows("object", "text"), 400, 10)).toEqual({ line: 0 });
  expect(blankAction(rows("text"), 400, 10)).toEqual({ caret: 0 });
  expect(blankAction(rows("empty"), 400, 10)).toEqual({ caret: 0 });
});

test("between two blocks a click goes to an empty line, else to the nearer block's text, else opens a line", () => {
  expect(blankAction(rows("object", "object"), 400, under(0))).toEqual({ line: 1 });
  expect(blankAction(rows("text", "object"), 400, under(0, 3))).toEqual({ caret: 0 });
  expect(blankAction(rows("text", "object"), 400, under(0, 11))).toEqual({ line: 1 });
  expect(blankAction(rows("object", "text"), 400, under(0, 3))).toEqual({ line: 1 });
  expect(blankAction(rows("object", "text"), 400, under(0, 11))).toEqual({ caret: 1 });
  expect(blankAction(rows("text", "text"), 400, under(0))).toEqual({ caret: 0 });
  expect(blankAction(rows("object", "empty", "object"), 400, under(0, 1))).toEqual({ caret: 1 });
  expect(blankAction(rows("object", "empty", "object"), 400, under(1, 13))).toEqual({ caret: 1 });
});

test("in the margins a click goes to the line beside it, or selects the object beside it", () => {
  for (const x of [60, 900]) {
    expect(blankAction(rows("text", "object"), x, beside(0))).toEqual({ caret: 0 });
    expect(blankAction(rows("text", "empty"), x, beside(1))).toEqual({ caret: 1 });
    expect(blankAction(rows("text", "object"), x, beside(1))).toEqual({ select: 1 });
  }
  // Not beside it but on it: that click is the block's own.
  expect(blankAction(rows("object"), 400, beside(0))).toBeNull();
  expect(blankAction([], 400, 40)).toBeNull();
});

test("a click in the pixel that an object begins in is beside it or on its edge, not above it", () => {
  const blocks = rows("text", "object");
  blocks[1].top = 68.8;
  for (const x of [400, 900]) {
    expect(blankAction(blocks, x, 67)).toEqual({ line: 1 });
    expect(blankAction(blocks, x, 68)).toEqual({ select: 1 });
  }
  expect(blankAction(blocks, 400, 69)).toBeNull();
});
