import { expect, test } from "bun:test";
import { Transform } from "prosemirror-transform";
import type { DocumentFormat } from "../document";
import { fluidPositionForSourceOffset, fluidSourceOffsetForPosition, islandSources, prepareFluidTransaction, projectFluidSource } from "./fluidProjection";
import { pasteMarkdown, type Copied } from "./pasteMarkdown";

/** Pastes into `note` at its "|", or over what is between two of them. The result has "|" where writing goes on, or "¦" after the block that is selected. */
async function paste(note: string, text: string | Copied, format: DocumentFormat, as?: "markdown" | "text"): Promise<string> {
  const [before, over, after] = note.split("|");
  const source = after === undefined ? before + over : before + over + after;
  const projection = await projectFluidSource(source, format);
  const place = (offset: number) => fluidPositionForSourceOffset(projection, offset)!;
  const from = place(before.length), to = after === undefined ? from : place(before.length + over.length);
  const made = await pasteMarkdown({ text: source, format, revision: 1 }, projection, { from, to }, text, { as });
  const { anchor, head } = made.selection;
  const node = head > anchor && made.projection.doc.nodeAt(anchor);
  const at = node ? made.projection.mapping.nodes.find((entry) => entry.node === node)!.to : fluidSourceOffsetForPosition(made.projection, anchor)!;
  return `${made.text.slice(0, at)}${node ? "¦" : "|"}${made.text.slice(at)}`;
}

/** What a copy of what is between the two "|" in `note` brings, and the note it is from. */
async function copy(note: string, format: DocumentFormat) {
  const [before, text, after] = note.split("|");
  const projection = await projectFluidSource(before + text + after, format);
  const from = fluidPositionForSourceOffset(projection, before.length)!, to = fluidPositionForSourceOffset(projection, before.length + text.length)!;
  const slice = projection.doc.slice(from, to, true), $from = projection.doc.resolve(from), $to = projection.doc.resolve(to);
  const words = $from.sameParent($to) && ($from.parentOffset > 0 || $to.parentOffset < $to.parent.content.size);
  return { projection, from, to, copied: { doc: projection.doc.type.create(null, slice.content), sources: islandSources(projection), slice, words } };
}

const fence = "```";
const code = `${fence}ts\nconst a = { b: 1 };\n\n  a < 2;\n${fence}`;
const table = "| A | B |\n| :- | -: |\n| `x|y` | 2 |".replace("x|y", "x\\|y");
const everything = `# Title\n\nSome *bold* and \`code\`, see [the docs](https://a.com/a_b).\n\n* one\n* two\n    * deep\n\n${code}\n\n${table}\n\n> quoted\n\nLast`;

const both: Array<[string, string, string, string]> = [
  ["a document goes between the text around it, as it was copied", "Before.\n\nHello |world.\n", everything, `Before.\n\nHello \n\n${everything}|world.\n`],
  ["and into an empty note", "|", everything, `${everything}|\n`],
  ["its first paragraph goes on in the text there", "Hello| world\n", "one\n\n- a", "Helloone\n\n- a|\n\nworld\n"],
  ["Markdown in one line stays in the line", "Use | here\n", "**bold** and [x](https://a.com)", "Use **bold** and [x](https://a.com)| here\n"],
  ["an image too", "See |\n", "![A cat](images/cat.png)", "See ![A cat](images/cat.png)|\n"],
  ["a heading into an empty heading takes its place", "## |\n\nNext\n", "# Title\n\nText", "# Title\n\nText|\n\nNext\n"],
  ["text into an empty heading is the heading", "## |\n\nNext\n", "Title\nText", "## Title\n\nText|\n\nNext\n"],
  ["a table at the end is selected", "Text|\n", table, `Text\n\n${table}¦\n`],
  ["code before text puts the caret there", "Te|xt\n", code, `Te\n\n${code}\n\n|xt\n`],
  ["in place of what was selected", "One |two\n\n- three| four\n", "# T", "One \n\n# T|\n\nfour\n"],
  ["in place of code that was selected", `A|\n\n${code}\n\nB| c\n`, "- x\n- y", "A\n\n- x\n- y|\n\nc\n"],
  // Text with no Markdown in it.
  ["lines of text are paragraphs", "|\n", "One\ntwo_three_\n2. three\n\n\n#four\n", "One\n\ntwo_three_\n\n2\\. three\n\n#four|\n"],
  ["one line is only text", "Say | now\n", "snake_case & 2*3*4 [y] #1", "Say snake_case & 2*3*4 [y] #1| now\n"],
  // A space at either end of it.
  ["a space copied before a word keeps it apart", "Hello|\n", " and *more*", "Hello and *more|*\n"],
  ["so does one after it", "|Hello\n", "**Oh** ", "**Oh** |Hello\n"],
  ["also at the end of a line, for what is typed next", "Say|\n", " *x* ", "Say *x* |\n"],
  ["with more blocks", "## Hello|there\n", " and *more*\n\nnext ", "## Hello and *more*\n\nnext |there\n"],
  ["with lines of text", "- Hello|there\n", " and more\nnext ", "- Hello and more\n- next |there\n"],
  ["but none where one is already", "Hello | there|\n", " *a* ", "Hello *a* |\n"],
  ["nor before a list", "Hello|\n", " - a\n - b ", "Hello\n\n- a\n- b|\n"],
  ["an address stays one", "See |.\n", "https://a.com/a_b*c", "See https://a.com/a_b*c|.\n"],
  ["Windows line breaks and shared spaces go", "|\n", "\r\n    # T\r\n\r\n    text\r\n", "# T\n\ntext|\n"],
  // Lists.
  ["items join the list, after an item with text", "- a\n- b|\n- c\n", "* one\n* two\n  * deep", "- a\n- b\n- one\n- two\n  - deep|\n- c\n"],
  ["in place of an empty item", "- a\n- |\n- c\n", "1. one\n2. two", "- a\n- one\n- two|\n- c\n"],
  ["before the item the caret is at the start of", "- a\n- |b\n", "- one", "- a\n- one|\n- b\n"],
  ["between the parts of an item", "- a|b\n", "- one", "- a\n- one|\n- b\n"],
  ["a numbered list counts on", "1. a\n2. b|\n3. c\n", "- one\n- two", "1. a\n2. b\n3. one\n4. two|\n5. c\n"],
  ["lines of text are items in a list", "- a\n- b|\n- c\n", "one\ntwo", "- a\n- bone\n- two|\n- c\n"],
  ["and tasks in a list of tasks", "- [x] a\n- [ ] |\n", "one\ntwo", "- [x] a\n- [ ] one\n- [ ] two|\n"],
  ["code goes into an item with text", "1. a|\n2. b\n", `${fence}\nx\n\ny\n${fence}`, `1. a\n   ${fence}\n   x\n\n   y\n   ${fence}¦\n2. b\n`],
  ["and in place of an empty one, with the list going on", "1. a\n2. |\n3. b\n", code, `1. a\n\n${code}¦\n\n2. b\n`],
  ["a paragraph with a list under it goes into an empty item", "- a\n- |\n", "To buy:\n\n- x", "- a\n- To buy:\n  - x|\n"],
  ["a list stays its own under another", "- a\n- b\n\nText|\n", "- one", "- a\n- b\n\nText\n\n- one|\n"],
  ["in a quote all of it is quoted", "> a|\n\nb\n", `- one\n\n${fence}\nx\n${fence}`, `> a\n>\n> - one\n>\n> ${fence}\n> x\n> ${fence}¦\n\nb\n`],
  // What the copied text says elsewhere in it.
  ["a reference has its address where it is used", "|\n", "[Docs][1], [Site] and ![pic][P].\n\n[1]: https://a.com \"A title\"\n[site]: <https://b.com/a b>\n[p]: images/p.png", "[Docs](https://a.com \"A title\"), [Site](<https://b.com/a b>) and ![pic](images/p.png).|\n"],
  ["blank lines between blocks are one", "Text|\n", `a\n\n\n\n${fence}\nx\n\n\n\ny\n${fence}\n\n\n\n\nb`, `Texta\n\n${fence}\nx\n\n\n\ny\n${fence}\n\nb|\n`],
  ["code copied without its end gets one", "Te|xt\n", `a\n\n${fence}js\nx`, `Tea\n\n${fence}js\nx\n${fence}\n\n|xt\n`],
  ["in a list too", "Te|xt\n", `- a\n  ~~~~\n  x`, "Te\n\n- a\n  ~~~~\n  x\n  ~~~~\n\n|xt\n"],
  ["what only the text around it changes is written again", "Hello |world\n", "* a\n\n_By [me](https://a.com)._", "Hello \n\n* a\n\n*By [me](https://a.com).*|&#119;orld\n"],
  // Formatting around the caret.
  ["Markdown in bold text is bold", "**bo|ld**\n", "a *b* c", "**boa *b* c|ld**\n"],
  ["in code all of it is code", "`co|de`\n", "a_b *c*\n  d", "`coa_b *c* d|de`\n"],
];
for (const [name, note, text, result] of both)
  for (const format of ["md", "mdx"] as const) test(`${name} (${format})`, async () => expect(await paste(note, text, format)).toBe(result));

/** Text as an editor on Windows saves it. */
const windows = (text: string) => text.replaceAll("\n", "\r\n");
test.each(both.filter(([, note]) => note.includes("\n")))("in a note with Windows line ends all of it has them: %s", async (_, note, text, result) =>
  expect(await paste(windows(note), text, "mdx")).toBe(windows(result)));

test.each([
  ["what would run is text", "Set {value} and {fetch('/x')} <b onclick={go}>now</b>", "Set \\{value\\} and \\{fetch('/x')\\} \\<b onclick=\\{go\\}>now\\</b>|\n"],
  ["so is an import", "# T\n\nimport a from 'b'\n\nexport const c = 1", "# T\n\n import a from 'b'\n\n export const c = 1|\n"],
  ["on a line of its own too", "import a from 'b'", " import a from 'b'|\n"],
  ["components keep their values", "Text\n\n<Counter initial={2} label=\"x\" />", "Text\n\n<Counter initial={2} label=\"x\" />¦\n"],
  ["but none that run", "# T\n\n<Counter initial={go()} />", "# T\n\n\\<Counter initial=\\{go()\\} />|\n"],
  ["code by its indentation gets fences", "Text:\n\n    a < {b}\n\n    c", `Text:\n\n${fence}\na < {b}\n\nc\n${fence}¦\n`],
  ["HTML that is only formatting stays", "**Press** <kbd>A</kbd><br>now", "**Press** <kbd>A</kbd><br />now|\n"],
  ["other HTML is text, and a comment goes", "<!-- a -->\n\n# T\n\n<p align=\"center\">x</p>", "# T\n\n\\<p align=\"center\">x\\</p>|\n"],
  ["an address in angle brackets is a link", "**See** <https://a.com/x>", "**See** [https://a.com/x|](https://a.com/x)\n"],
])("in MDX, %s", async (_, text, result) => expect(await paste("|\n", text, "mdx")).toBe(result));

const cuts: Array<[string, string]> = [
  ["from one item into another", "- one t|wo\n- three\n- fo|ur\n- five\n"],
  ["from a heading into text", "Start\n\n## A he|ading\n\nSome *bo|ld* text\n"],
  ["from a heading's start into text", "Start\n\n## |A heading\n\nSome *bo|ld* text\n"],
  ["a word of a heading", "## A |heading| here\n\nText\n"],
  ["from text into a numbered list", "Text h|ere\n\n1. one\n2. tw|o\n3. three\n"],
  ["from a nested item out of it", "- one\n  - de|ep\n  - er\n- fo|ur\n"],
  ["whole items", "- |one\n- two|\n- three\n"],
  ["from a quote into the text after it", "> one t|wo\n>\n> three four\n\nend| it\n"],
  ["from the space after a word", "Intro| words and\n\nmore| text\n"],
  ["with a space at both ends", "Intro| words and |text\n"],
  ["wrapped lines", "Intro wor|ds\nand more\n\nnext l|ine\nhere\n"],
  ["tasks", "- [x] on|e\n- [ ] tw|o\n"],
  ["a table between two lines", "Intro w|ords\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nnext l|ine\n"],
];
for (const format of ["md", "mdx"] as const)
  test.each(cuts)(`what is cut goes back as it was: %s (${format})`, async (_, note) => {
    // The table's own lines are not where the cut starts or ends.
    const at = [note.indexOf("|"), note.lastIndexOf("|")];
    const whole = note.slice(0, at[0]) + note.slice(at[0] + 1, at[1]) + note.slice(at[1] + 1);
    const projection = await projectFluidSource(whole, format);
    const from = fluidPositionForSourceOffset(projection, at[0])!, to = fluidPositionForSourceOffset(projection, at[1] - 1)!;
    const slice = projection.doc.slice(from, to, true);
    const out = new Transform(projection.doc).deleteRange(from, to);
    const left = await prepareFluidTransaction({ text: whole, format, revision: 1 }, projection, out.steps.map((step) => step.toJSON()));
    expect(left.text).not.toBe(whole);
    const place = out.mapping.map(from), here = left.nearest?.(place) ?? place;
    const copied = { doc: projection.doc.type.create(null, slice.content), sources: islandSources(projection), slice };
    const back = await pasteMarkdown({ text: left.text, format, revision: 2 }, left.projection, { from: here, to: here }, copied);
    expect(back.text.replace(/^> $/gm, ">")).toBe(whole);
  });

const heading = "# A |big| title\n", items = "- a |big one\n- b| c\n";
const copies: Array<[string, string, string, string]> = [
  ["words of a heading are words in a sentence", heading, "One | two.\n", "One big| two.\n"],
  ["in an item", heading, "- one| two\n- b\n", "- onebig| two\n- b\n"],
  ["and on an empty line", heading, "Text\n\n|\n", "Text\n\nbig|\n"],
  ["all of a heading is one on an empty line", "# |A big title|\n", "Text\n\n|\n", "Text\n\n# A big title|\n"],
  ["and words in a sentence", "# |A big title|\n", "One | two.\n", "One A big title| two.\n"],
  ["words of an item are words", "- a |big| one\n- b\n", "One | two.\n", "One big| two.\n"],
  ["two items are two items of another list", items, "- x|\n- y\n", "- xbig one\n- b|\n- y\n"],
  ["and a line with a list after it in text", items, "One | two.\n", "One big one\n\n- b| two.\n"],
  ["above a list of its kind they are in that list", "|a\n\n- b\n- c|\n", "One|\n\n- d\n", "Onea\n\n- b\n- c|\n- d\n"],
  ["in place of a word", heading, "One |two| three\n", "One big| three\n"],
  ["in place of lines", items, "One |two\n\nthree| four\n", "One big one\n\n- b| four\n"],
];
for (const [name, from, note, result] of copies)
  for (const format of ["md", "mdx"] as const) test(`copied from a note, ${name} (${format})`, async () => expect(await paste(note, (await copy(from, format)).copied, format)).toBe(result));

test("a copy of a whole note goes on in the text there, and its items are items of a list", async () => {
  const whole = async (note: string) => {
    const projection = await projectFluidSource(note, "md");
    return { doc: projection.doc, sources: islandSources(projection), slice: projection.doc.slice(0, projection.doc.content.size) };
  };
  expect(await paste("One| two\n", await whole("hello **world**\n"), "md")).toBe("Onehello **world**| two\n");
  expect(await paste("One|\n", await whole("hello\n\n- world\n"), "md")).toBe("Onehello\n\n- world|\n");
  expect(await paste("- One| two\n", await whole("- world\n"), "md")).toBe("- One\n- world|\n- two\n");
});

test("after a space at the end of the note, blocks come in as what they are", async () => {
  for (const text of ["- a\n- b", "| a | b |\n| - | - |\n| 1 | 2 |", "# T", "```\nx\n```", "> q"])
    for (const note of ["Text |\n", "Text |", "- a\n\nText: |\n"])
      expect((await paste(note, text, "md")).replace(/[|¦](?=\n?$)/, "").trimEnd()).toBe(`${note.replace("|", "").trimEnd()} \n\n${text}`);
});

test.each([
  ["a terminal's", "$ ls -la\ntotal 8\n-rw-r--r--  1 sam  staff  12 Dec  1 a_b_c.txt\n$ echo *.md *.txt"],
  ["Python's", "class A:\n    def __init__(self, *args):\n        self.a = __name__\n        # not a heading\n        x = 2 ** 3 ** 4"],
  ["a stack trace's", "TypeError: x is not a function\n    at <anonymous>\n    at Object.<anonymous> (/a/b_c.js:1:2)"],
  ["YAML's", "name: Build # all\non:\n  push:\n    branches: [main]\njobs:\n  test:\n    steps:\n      - run: a *b* c"],
])("%s lines keep every character", async (_, text) => {
  for (const format of ["md", "mdx"] as const) {
    const projection = await projectFluidSource("", format);
    const made = await pasteMarkdown({ text: "", format, revision: 1 }, projection, { from: 1, to: 1 }, text);
    expect(made.projection.doc.children.map((line) => line.textContent)).toEqual(text.split("\n").map((line) => line.trim()));
  }
});

test("the two dashes over a name at the end of a mail are no heading", async () => {
  expect(await paste("|\n", "Hi *all*,\n\nSee you there.\n--\nAda", "md")).toBe("Hi *all*,\n\nSee you there.\n\\--\nAda|\n");
});

test("a plain Markdown note shows the tags that are pasted into it", async () => {
  expect(await paste("|\n", "Run git clone <repo> then", "md")).toBe("Run git clone \\<repo> then|\n");
  expect(await paste("a|\n", "**b** <foo>", "md")).toBe("a**b** \\<foo>|\n");
  expect(await paste("|\n", "Press <kbd>Esc</kbd> to **stop**", "md")).toBe("Press <kbd>Esc</kbd> to **stop|**\n");
  expect(await paste("A\n\n|\n", '<nav class="menu">\n  <a href="/">Home</a>\n</nav>', "md")).toBe('A\n\n```html\n<nav class="menu">\n  <a href="/">Home</a>\n</nav>\n```¦\n');
});

test("what is known to be Markdown is read as it even with none in it", async () => {
  expect(await paste("|\n", "one\ntwo \\* three", "mdx")).toBe("one\n\ntwo \\\\* three|\n");
  expect(await paste("|\n", "one\ntwo \\* three", "mdx", "markdown")).toBe("one\ntwo \\* three|\n");
});

test("frontmatter and code of the note stay, and those of the copied text are code unless the note is empty", async () => {
  const hidden = "---\ntitle: Mine\n---\n\nexport const x = 1;\n\n{/* keep */}\n\n";
  expect(await paste(`${hidden}Text| more\n`, "---\ntitle: Theirs\n---\n\n# T\n\nb", "mdx")).toBe(`${hidden}Text\n\n\`\`\`yaml\ntitle: Theirs\n\`\`\`\n\n# T\n\nb| more\n`);
  // Two dividers, with no properties between them.
  expect(await paste("Text|\n", "---\n\nWords\n\n---\n\n# T", "md")).toBe("Text\n\n***\n\nWords\n\n---\n\n# T|\n");
  expect(await paste("|", "---\ntitle: Theirs\n---\n\n# T", "md")).toBe("---\ntitle: Theirs\n---\n\n# T|\n");
});

test("nothing to paste is refused", async () => {
  expect(paste("a|\n", " \n\t\n", "md")).rejects.toThrow("Nothing to paste");
});

test("pasting a linked address with its paragraph break splits the destination", async () => {
  for (const format of ["md", "mdx"] as const) {
    const first = "Read https://example.org/page first.";
    const source = first + "\n\nNext.\n\nPlease continue.\n";
    const projection = await projectFluidSource(source, format);
    const { doc } = projection;
    // The clipboard keeps the trailing empty paragraph only in the open slice.
    const slice = doc.slice(1, doc.firstChild!.nodeSize + 1, true);
    const copied = { doc: doc.type.create(null, doc.firstChild!), sources: islandSources(projection), slice, words: false };
    const at = fluidPositionForSourceOffset(projection, source.indexOf(" continue"))!;
    const result = await pasteMarkdown({ text: source, format, revision: 1 }, projection, { from: at, to: at }, copied);
    expect(result.projection.doc.children.map(block => block.textContent)).toEqual([first, "Next.", "Please" + first, "continue."]);
  }
});

test("a copied paragraph starting with an address does not absorb the preceding word", async () => {
  for (const format of ["md", "mdx"] as const) for (const address of ["a@example.org", "https://example.org/page"]) {
    const first = address + " first.";
    const source = first + "\n\nNext.\n\nPlease continue.\n";
    const projection = await projectFluidSource(source, format);
    const { doc } = projection;
    const slice = doc.slice(1, doc.firstChild!.nodeSize + 1, true);
    const copied = { doc: doc.type.create(null, doc.firstChild!), sources: islandSources(projection), slice, words: false };
    const at = fluidPositionForSourceOffset(projection, source.indexOf(" continue"))!;
    const result = await pasteMarkdown({ text: source, format, revision: 1 }, projection, { from: at, to: at }, copied);
    const pasted = result.projection.doc;
    expect(pasted.children.map(block => block.textContent)).toEqual([first, "Next.", "Please" + first, "continue."]);
    expect(pasted.child(2).firstChild?.marks).toEqual([]);
    expect(pasted.child(2).child(1).marks).toEqual(doc.firstChild!.firstChild!.marks);
  }
});
