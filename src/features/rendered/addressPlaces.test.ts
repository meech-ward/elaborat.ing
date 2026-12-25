import { expect, test } from "bun:test";
import { projectFluidSource } from "./fluidProjection";

/** Each link's text, address and source, as the projection places it. */
async function links(text: string) {
  const projection = await projectFluidSource(text, "md");
  expect(projection.islands).toEqual([]);
  return projection.mapping.leaves.flatMap((leaf) => {
    const link = leaf.frames.find((frame) => frame.mark.type.name === "link");
    return link ? [[leaf.value, link.mark.attrs.href, text.slice(leaf.from, leaf.to)]] : [];
  });
}

// remark-gfm makes these links from text, after the parser has given every place.
test("a link made from text has the place of that text in the source", async () => {
  expect(await links("[see https://example.com/a here]\n")).toEqual([["https://example.com/a", "https://example.com/a", "https://example.com/a"]]);
  expect(await links("Go to www.\n")).toEqual([["www", "http://www", "www"]]);
  // Escapes and character references in the text before an address, and in it.
  expect(await links("\\* &amp; first\\_last@example.com, [https://example.com]\n")).toEqual([
    ["first_last@example.com", "mailto:first_last@example.com", "first\\_last@example.com"],
    ["https://example.com", "https://example.com", "https://example.com"],
  ]);
});

test("its place counts a byte order mark, Windows line breaks and what a quote or list puts before each line", async () => {
  const address = ["https://example.com", "https://example.com", "https://example.com"];
  expect(await links("\ufeff[https://example.com]\r\n")).toEqual([address]);
  expect(await links("> [one\r\n> two\r\n> https://example.com]\r\n")).toEqual([address]);
  expect(await links("- [**one**\n  https://example.com]\n")).toEqual([address]);
});
