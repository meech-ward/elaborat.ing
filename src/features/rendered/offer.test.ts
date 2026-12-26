import { describe, expect, test } from "bun:test";
import { applyChanges, textChanges } from "../../../shared/text-merge";
import { besideChange } from "../../preview/fluidEditor";
import { projectFluidSource } from "./fluidProjection";
import { codeOf, fewerChanges, followPatch, movedPlaces } from "./offer";

describe("where changes are in both documents", () => {
  /** The caret `|` of `before` in the document of `after`, as the text around it there. */
  const moved = async (before: string, after: string) => {
    const at = before.indexOf("|");
    const text = before.replace("|", "");
    const base = await projectFluidSource(text, "md");
    const next = await projectFluidSource(after, "md");
    const leaf = base.mapping.leaves.find(({ from, to }) => at >= from && at <= to)!;
    const position = leaf.pos + leaf.boundaries.indexOf(at);
    const found = besideChange(base.doc, next.doc, movedPlaces(base, next, textChanges(text, after)), position);
    if (found === null) return null;
    const $at = next.doc.resolve(found);
    return `${$at.parent.textContent.slice(0, $at.parentOffset)}|${$at.parent.textContent.slice($at.parentOffset)}`;
  };

  const cases: [string, string, string, string | null][] = [
    ["words before the caret", "One two| three\n", "One and two three\n", "One and two| three"],
    ["words after it", "One two| three\n", "One two three four\n", "One two| three four"],
    ["words on both sides", "One two| three\n", "Zero One two three four\n", "Zero One two| three four"],
    ["words taken out around it", "One two| three\n", "One three\n", "One |three"],
    ["a paragraph that became a heading", "One two| three\n", "# One two three\n", "One two| three"],
    ["bold put on words before it", "One two| three\n", "**One** two three\n", "One two| three"],
    ["another paragraph changed", "First\n\nOne two| three\n", "First more\n\nOne two three\n", null],
    ["a paragraph added above", "One two| three\n", "New\n\nOne two three\n", null],
  ];
  for (const [name, before, after, result] of cases) test(name, async () => expect(await moved(before, after)).toBe(result));
});

test("many changes are joined, and still make the same text", () => {
  const text = "a b c d e f g h i j k l ".repeat(50);
  const changes = [...text.matchAll(/ /g)].map(({ index }) => ({ from: index, to: index + 1, insert: "-" }));
  const fewer = fewerChanges(text, changes, 40);
  expect(fewer).toHaveLength(40);
  expect(applyChanges(text, fewer)).toBe(applyChanges(text, changes));
  expect(fewerChanges(text, changes.slice(0, 40), 40)).toHaveLength(40);
});

test("a picture chosen while others typed goes where it was to go", () => {
  const patch = { from: 10, to: 12, expected: "ab", insert: "cd" };
  expect(followPatch(patch, [{ from: 0, to: 2, insert: "12345" }, { from: 20, to: 21, insert: "" }])).toEqual({ ...patch, from: 13, to: 15 });
  expect(followPatch(patch, [{ from: 11, to: 11, insert: "x" }])).toBeNull();
  expect(followPatch(patch, [{ from: 5, to: 11, insert: "x" }])).toBeNull();
});

describe("what of a note may be code", () => {
  const note = "import { Chart } from './a.mdx'\n\nexport const x = 1\n\nText {x + 1} here.\n\n<Note title={x}>Words</Note>\n";
  test("words change none of it", () => {
    expect(codeOf(note.replace("Text", "New text").replace("Words", "More words"))).toBe(codeOf(note));
    expect(codeOf("One\n")).toBe(codeOf("Two\n\nThree\n"));
  });
  test("an import, an export, an expression or a property's value does", () => {
    for (const [from, to] of [["./a.mdx", "./b.mdx"], ["x = 1", "x = 2"], ["{x + 1}", "{x + 2}"], ["title={x}", "title={y}"]])
      expect(codeOf(note.replace(from, to))).not.toBe(codeOf(note));
    expect(codeOf(`Text\n\n${note}`)).toBe(codeOf(note));
    expect(codeOf(`Text\n\nexport function f() {\n\n  return fetch('x')\n}\n`)).not.toBe(codeOf("Text\n"));
  });
});
