import { expect, test } from "bun:test";
import type { DocumentFormat } from "../document";
import { fluidPositionForSourceOffset, fluidSourceOffsetForPosition, projectFluidSource } from "./fluidProjection";
import { pasteMarkdown } from "./pasteMarkdown";

/** Pastes into `note` at its "|", or over what is between two of them. The result has "|" where writing goes on, or "¦" after the block that is selected. */
async function paste(note: string, text: string, format: DocumentFormat, as?: "markdown" | "text"): Promise<string> {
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
  ["in a quote all of it is quoted", "> a|\n\nb\n", `- one\n\n${fence}\nx\n${fence}`, `> a\n> \n> - one\n> \n> ${fence}\n> x\n> ${fence}¦\n\nb\n`],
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

test("what is known to be Markdown is read as it even with none in it", async () => {
  expect(await paste("|\n", "one\ntwo \\* three", "mdx")).toBe("one\n\ntwo \\\\* three|\n");
  expect(await paste("|\n", "one\ntwo \\* three", "mdx", "markdown")).toBe("one\ntwo \\* three|\n");
});

test("frontmatter and code of the note stay, and those of the copied text come only into an empty note", async () => {
  const hidden = "---\ntitle: Mine\n---\n\nexport const x = 1;\n\n{/* keep */}\n\n";
  expect(await paste(`${hidden}Text| more\n`, "---\ntitle: Theirs\n---\n\n# T\n\nb", "mdx")).toBe(`${hidden}Text\n\n# T\n\nb| more\n`);
  expect(await paste("|", "---\ntitle: Theirs\n---\n\n# T", "md")).toBe("---\ntitle: Theirs\n---\n\n# T|\n");
});

test("nothing to paste is refused", async () => {
  expect(paste("a|\n", " \n\t\n", "md")).rejects.toThrow("Nothing to paste");
});
