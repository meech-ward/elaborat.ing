import { expect, test } from "bun:test";
import type { MarkType, Node as PMNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { fluidSchema } from "./fluidSchema";
import { changeTo, lineBefore, openingSpaces, rebaseSteps, sameMarkdownForm } from "./nearestForm";

const { em, strong, link } = fluidSchema.marks;
const text = (value: string, ...marks: MarkType[]) =>
  fluidSchema.text(value, marks.map((mark) => (mark === link ? mark.create({ href: "u" }) : mark.create())));
const p = (...content: PMNode[]) => fluidSchema.node("paragraph", null, content);
const h = (...content: PMNode[]) => fluidSchema.node("heading", { level: 2 }, content);
const doc = (...blocks: PMNode[]) => fluidSchema.node("doc", null, blocks);

test("two documents have the same Markdown form only when they differ by whitespace Markdown cannot hold", () => {
  // Spaces or tabs at the start of a paragraph or heading.
  expect(sameMarkdownForm(doc(p(text("A.")), p(text(" \tWorld"))), doc(p(text("A.")), p(text("World"))))).toBe(true);
  expect(sameMarkdownForm(doc(h(text(" words"))), doc(h(text("words"))))).toBe(true);
  // A space at the edge of italics or bold, moved just outside them.
  expect(sameMarkdownForm(doc(p(text("a ", em), text("b"))), doc(p(text("a", em), text(" b"))))).toBe(true);
  expect(sameMarkdownForm(doc(p(text("one ", strong), text("two"), text(" three", strong))), doc(p(text("one", strong), text(" two "), text("three", strong))))).toBe(true);
  // Anything else differs: a letter, a space between words or ending a paragraph,
  // formatting on a letter, a link's spaces, a line break, an empty paragraph.
  expect(sameMarkdownForm(doc(p(text("World"))), doc(p(text("Word"))))).toBe(false);
  expect(sameMarkdownForm(doc(p(text("a  b"))), doc(p(text("a b"))))).toBe(false);
  expect(sameMarkdownForm(doc(p(text("a "))), doc(p(text("a"))))).toBe(false);
  expect(sameMarkdownForm(doc(p(text("ab", em))), doc(p(text("a", em), text("b"))))).toBe(false);
  expect(sameMarkdownForm(doc(p(text("a ", link), text("b"))), doc(p(text("a", link), text(" b"))))).toBe(false);
  expect(sameMarkdownForm(doc(p(text("a\n"))), doc(p(text("a"))))).toBe(false);
  expect(sameMarkdownForm(doc(p(), p()), doc(p()))).toBe(false);
});

test("edits made after one taken in its nearest form are redone on the document it took, where they were made", () => {
  // Enter before " World" made a paragraph starting with the space, which the
  // source drops; "New. " was typed at its start before that came back.
  const made = doc(p(text("Hello.")), p(text(" World")));
  const taken = doc(p(text("Hello.")), p(text("World")));
  const typed = new Transform(made);
  for (const [index, character] of [..."New. "].entries()) typed.insert(9 + index, fluidSchema.text(character));
  const redone = rebaseSteps(typed.steps, made, taken)!;
  expect(redone.docs.at(-1)!.eq(doc(p(text("Hello.")), p(text("New. World"))))).toBe(true);
  // The caret after the typing stays after it.
  expect(redone.mapping(typed.steps.length).map(14)).toBe(14);
  // The italics that kept a space in a delete are taken without it: a later edit's places move with no text.
  const deleted = doc(p(text("a ", em), text("b")));
  const kept = doc(p(text("a", em), text(" b")));
  const more = new Transform(deleted).insert(4, fluidSchema.text("c"));
  expect(rebaseSteps(more.steps, deleted, kept)!.docs.at(-1)!.eq(doc(p(text("a", em), text(" bc"))))).toBe(true);
});

test("a space the source drops at the start of a line is back when a word is put before it", () => {
  // The first word was deleted; what comes next was typed before the note was back without the space after it.
  const made = doc(p(text("A")), p(text(" b "), text("c", strong)));
  const taken = doc(p(text("A")), p(text("b "), text("c", strong)));
  const after = (change: (tr: Transform) => void) => {
    const typed = new Transform(made);
    change(typed);
    return { typed, redone: rebaseSteps(typed.steps, made, taken)! };
  };
  const type = (value: string, at = 4) => (tr: Transform) => void [...value].forEach((character, i) => tr.insert(at + i, fluidSchema.text(character)));
  for (const [value, line] of [["Plan", "Plan b "], ["Plan ", "Plan b "], ["Plan a", "Plan a b "], [" ", " b "]]) {
    const { typed, redone } = after(type(value));
    expect(redone.docs.at(-1)!.eq(doc(p(text("A")), p(text(line), text("c", strong))))).toBe(true);
    // The caret stays right after what was typed.
    expect(redone.mapping(typed.steps.length).map(4 + value.length)).toBe(4 + value.length);
  }
  expect(after(type("Plan")).redone.spaces).toMatchObject([{ pos: 8 }]);
  // An arrow can cross the space while the earlier deletion is being acknowledged.
  const restored = after(type("Plan")).redone;
  expect(restored.mapping(4).map(9)).toBe(9);
  expect(after((tr) => (type("Plan")(tr), type("!", 9)(tr))).redone.docs.at(-1)!.eq(doc(p(text("A")), p(text("Plan !b "), text("c", strong))))).toBe(true);
  expect(after(type("Plan ")).redone.spaces).toEqual([]);
  // The line above joined to it, a word typed elsewhere since, and one typed and taken back.
  expect(after((tr) => void tr.join(3)).redone.docs.at(-1)!.eq(doc(p(text("A b "), text("c", strong))))).toBe(true);
  expect(after((tr) => (type("Plan")(tr), type("x", 2)(tr))).redone.docs.at(-1)!.eq(doc(p(text("Ax")), p(text("Plan b "), text("c", strong))))).toBe(true);
  // Editing the other line first ends the replacement, even before the note answers.
  expect(after((tr) => (type("x", 2)(tr), type("s", 5)(tr))).redone.docs.at(-1)!.eq(doc(p(text("Ax")), p(text("sb "), text("c", strong))))).toBe(true);
  expect(after((tr) => (type("Pl")(tr), void tr.delete(4, 6))).redone.docs.at(-1)!.eq(taken)).toBe(true);
  expect(after(type("x", 6)).redone.docs.at(-1)!.eq(doc(p(text("A")), p(text("bx "), text("c", strong))))).toBe(true);
});

test("of several spaces the source drops at the start of a line, those after a word put between them are back", () => {
  const made = doc(p(text("A")), p(text("  b")));
  const taken = doc(p(text("A")), p(text("b")));
  // Typed before both, the word has them all after it.
  const first = new Transform(made).insert(4, text("Plan"));
  expect(rebaseSteps(first.steps, made, taken)!.docs.at(-1)!.eq(doc(p(text("A")), p(text("Plan  b"))))).toBe(true);
  // Once one space is typed in place of a word, the caret is between the two: that place is gone from the note.
  expect(rebaseSteps(new Transform(made).insert(5, text("P")).steps, made, taken)).toBeNull();
  expect([4, 5, 6].map((at) => openingSpaces(made, at)?.textBetween(0, openingSpaces(made, at)!.size) ?? null)).toEqual(["  ", " ", null]);
  expect(openingSpaces(doc(p(text("a  b"))), 3)).toBeNull();
});

test("the line before a place starts after the last break, and its opening spaces count as far as there", () => {
  const note = doc(p(text("  a b"), fluidSchema.node("hard_break"), text(" \tc\nd")));
  expect([1, 2, 3, 6].map((at) => lineBefore(note, at))).toEqual([{ start: 1, spaces: 0 }, { start: 1, spaces: 1 }, { start: 1, spaces: 2 }, { start: 1, spaces: 2 }]);
  expect([7, 8, 9, 10].map((at) => lineBefore(note, at))).toEqual([{ start: 7, spaces: 0 }, { start: 7, spaces: 1 }, { start: 7, spaces: 2 }, { start: 7, spaces: 2 }]);
  expect(lineBefore(note, 12)).toEqual({ start: 11, spaces: 0 });
});

test("taking the link of an address moves no position, so the caret in it stays put", () => {
  const typed = doc(p(text(" Go to example, "), text("now", strong)));
  const read = doc(p(text("Go to "), text("example", link), text(", "), text("now", strong)));
  const change = changeTo(typed, read);
  expect(change.doc.eq(read)).toBe(true);
  // Only the space at the start, which Markdown drops, moves anything.
  for (const position of [8, 11, 15, 18]) expect(change.mapping.map(position)).toBe(position - 1);
  // And the other way, when the text is no longer an address.
  const back = changeTo(read, doc(p(text("Go to example, "), text("now", strong))));
  expect([7, 10, 14].map((position) => back.mapping.map(position))).toEqual([7, 10, 14]);
});

test("letters typed on in an address take the link it has now, not the one it had when they were typed", () => {
  const at = (href: string) => link.create({ href });
  const address = (value: string, href: string) => doc(p(fluidSchema.text("Go to "), fluidSchema.text(value, [at(href)]), fluidSchema.text(" now")));
  // "-" typed after "exam", and then "two" while Markdown made the new link.
  const made = address("exam-ple", "exam");
  const typed = new Transform(made).insert(12, fluidSchema.text("two", [at("exam")]));
  const redone = rebaseSteps(typed.steps, made, address("exam-ple", "exam-ple"))!;
  expect(redone.docs.at(-1)!.eq(address("exam-twople", "exam-ple"))).toBe(true);
  // Where the address is no longer one, the letters are plain text too.
  const plain = doc(p(fluidSchema.text("Go to exam-ple now")));
  expect(rebaseSteps(typed.steps, made, plain)!.docs.at(-1)!.eq(doc(p(fluidSchema.text("Go to exam-twople now"))))).toBe(true);
  // A link pasted there is its own.
  const pasted = new Transform(made).insert(12, fluidSchema.text("two", [at("other.md")]));
  expect(rebaseSteps(pasted.steps, made, address("exam-ple", "exam-ple"))!.docs.at(-1)!.nodeAt(12)!.marks[0].attrs.href).toBe("other.md");
});

test("updating a link leaves the caret in place with a preserved bold space elsewhere", () => {
  const intro = p(text("bold ", strong));
  const url = "https://example.com/page";
  const before = doc(intro, p(text(url, link)));
  const after = doc(intro, p(fluidSchema.text(url, [link.create({ href: url })])));
  const change = changeTo(before, after);
  const at = intro.nodeSize + 1 + "https://exam".length;
  expect(change.doc.eq(after)).toBe(true);
  expect(change.mapping.map(at)).toBe(at);
});

test("deleting an old leading space does not split a word typed after it", () => {
  const before = doc(p(text(" able")));
  const typed = new Transform(before).insert(2, text(" un")).delete(1, 2);
  const redone = rebaseSteps(typed.steps, before, doc(p(text("able"))))!;
  expect(redone.docs.at(-1)!.textContent).toBe(" unable");
});

test("deleting one of the separators while the first word is pending removes just that one", () => {
  for (const gap of ["  ", "\t "]) {
    const before = doc(p(text(gap + "two")));
    const typed = new Transform(before).insert(1, text("Red")).delete(4, 5);
    const taken = doc(p(text("two")));
    expect(rebaseSteps(typed.steps, before, taken)!.docs.at(-1)!.textContent).toBe("Red two");
    typed.insert(4, text("!"));
    expect(rebaseSteps(typed.steps, before, taken)!.docs.at(-1)!.textContent).toBe("Red! two");
  }
});

test("removing the replacement and its space cannot bring the deleted word back", () => {
  const before = doc(p(text(" b")));
  const typed = new Transform(before).insert(1, text("x")).delete(1, 3).insert(1, text("x"));
  expect(rebaseSteps(typed.steps, before, doc(p(text("b"))))!.docs.at(-1)!.textContent).toBe("xb");
});

test("replacing part of a space run must not shift a later deletion", () => {
  const before = doc(p(text("  ab")));
  const typed = new Transform(before).insert(1, text(" ")).replaceWith(2, 3, text("X")).delete(5, 6);
  const redone = rebaseSteps(typed.steps, before, doc(p(text("ab"))))!;
  expect(redone.docs.at(-1)!.textContent).toBe(" X a");
});

test("typing on both sides of a dropped space keeps the order on screen", () => {
  const before = doc(p(text(" able")));
  const typed = new Transform(before).insert(2, text("R")).insert(1, text("u"));
  const taken = doc(p(text("able")));
  expect(rebaseSteps(typed.steps, before, taken)!.docs.at(-1)!.textContent).toBe("u Rable");
  typed.delete(2, 3);
  expect(rebaseSteps(typed.steps, before, taken)!.docs.at(-1)!.textContent).toBe("uRable");
});

test("typing on both sides and deleting the following word cannot bring it back", () => {
  const before = doc(p(text(" b")));
  const typed = new Transform(before).insert(2, text(" ")).insert(1, text("un")).delete(5, 6).delete(4, 5);
  expect(rebaseSteps(typed.steps, before, doc(p(text("b"))))!.docs.at(-1)!.textContent.trim()).toBe("un");
});

test("replacing across an already shortened gap does not leave its old text behind", () => {
  const before = doc(p(text("  a")));
  const typed = new Transform(before).insert(3, text(" ")).insert(1, text("X")).insert(5, text("P ")).replaceWith(2, 6, text("P "));
  expect(rebaseSteps(typed.steps, before, doc(p(text("a"))))!.docs.at(-1)!.textContent).toBe(typed.doc.textContent);
});

test("a space typed after the removed ones keeps its place on the far side", () => {
  const before = doc(p(text("\t a")));
  const typed = new Transform(before).insert(3, text(" ")).insert(1, text("  ")).insert(5, text(" Z")).insert(3, text("Y"));
  const result = rebaseSteps(typed.steps, before, doc(p(text("a"))))!;
  expect(result.docs.at(-1)!.textContent).toBe("  Y\t  Z a");
  expect(result.docs.at(-1)!.eq(typed.doc)).toBe(true);
});

test("editing another paragraph ends the first-word replacement while the reply is in flight", () => {
  const before = doc(p(text(" two")), p(text("End")));
  const typed = new Transform(before).insert(7, text("!")).insert(1, text("s"));
  const taken = doc(p(text("two")), p(text("End")));
  expect(rebaseSteps(typed.steps, before, taken)!.docs.at(-1)!.eq(doc(p(text("stwo")), p(text("!End"))))).toBe(true);
});

test("a space typed beyond the separator remains separate from the one being restored", () => {
  const before = doc(p(text(" b")));
  const typed = new Transform(before).insert(2, text(" ")).insert(1, text("Y"));
  const result = rebaseSteps(typed.steps, before, doc(p(text("b"))))!;
  expect(result.docs.at(-1)!.textContent).toBe("Y  b");
  // The space typed first is itself dropped by the next Markdown reply.
  const next = rebaseSteps(result.steps.slice(1), result.docs[1], doc(p(text("b"))))!;
  expect(next.docs.at(-1)!.textContent).toBe("Y  b");
  expect(next.mapping(1).map(2)).toBe(2);
});

test("deleting from the middle of a dropped gap leaves the space typed before it", () => {
  const before = doc(p(text("  a")));
  const typed = new Transform(before).insert(1, text(" ")).delete(3, 5).delete(2, 3);
  const result = rebaseSteps(typed.steps, before, doc(p(text("a"))));
  expect(result?.docs.at(-1)?.textContent).toBe(" ");
});
