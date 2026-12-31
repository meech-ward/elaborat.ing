import { expect, test } from "bun:test"
import { AddMarkStep, RemoveMarkStep, Transform } from "prosemirror-transform"
import { prepareFluidTransaction, projectFluidSource, type FluidProjection } from "./fluidProjection"
import { fluidSchema as schema } from "./fluidSchema"
import { addressHref, isAddress, linkableWords, linkRange, typedDestination } from "./linkRange"

const link = (href: string, title: string | null = null) => schema.marks.link.create({ href, title })
const paragraph = (...content: ReturnType<typeof schema.node>[]) => schema.node("doc", null, [schema.node("paragraph", null, content)])

test("a link is found whole across its formatting, and without the link beside it", () => {
  const doc = paragraph(
    schema.text("Keep "), schema.text("my ", [link("other.md")]), schema.text("linked", [link("other.md"), schema.marks.strong.create()]),
    schema.text(" passage", [link("other.md")]), schema.text("next", [link("separate.md")]),
  )
  for (const at of [6, 10, 15, 22]) {
    const range = linkRange(doc, at)!
    expect(doc.textBetween(range.from, range.to)).toBe("my linked passage")
    expect(range.mark.attrs.href).toBe("other.md")
    expect(range.address).toBe(false)
  }
  const beside = linkRange(doc, 23)!
  expect(doc.textBetween(beside.from, beside.to)).toBe("next")
  expect(linkRange(doc, 1)).toBeNull()
})

test("a link that goes on past what could be changed here is not found: code, a line break or a picture in its words", () => {
  const mark = link("other.md")
  const code = paragraph(schema.text("the ", [mark]), schema.text("code", [schema.marks.code.create()]), schema.text(" page", [mark]))
  expect(linkRange(code, 2)).toBeNull()
  expect(linkRange(code, 11)).toBeNull()
  const linkedCode = paragraph(schema.text("code", [mark, schema.marks.code.create()]), schema.text("next", [mark]))
  expect(linkRange(linkedCode, 7)).toBeNull()
  const broken = paragraph(schema.text("two", [mark]), schema.node("hard_break"), schema.text("lines", [mark]))
  expect(linkRange(broken, 2)).toBeNull()
  expect(linkRange(broken, 6)).toBeNull()
  const pictured = paragraph(schema.text("see ", [mark]), schema.node("inline_object", { id: "a" }, undefined, [mark]))
  expect(linkRange(pictured, 2)).toBeNull()
  // A line break after a link, before other words, is not in it.
  expect(linkRange(paragraph(schema.text("two", [mark]), schema.node("hard_break"), schema.text("lines")), 2)).not.toBeNull()
})

test("the words that can become one link: in one block, without the spaces at their ends, and with no code, picture or line break", () => {
  const strong = schema.marks.strong.create()
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("Read "), schema.text("the plan", [strong]), schema.text(" today "), schema.text("npm", [schema.marks.code.create()]), schema.node("hard_break"), schema.text("now")]),
    schema.node("paragraph", null, [schema.text("Below")]),
  ])
  const words = (from: number, to: number) => linkableWords(doc, from, to)
  expect(words(5, 20)).toEqual({ from: 6, to: 20, text: "the plan today" })
  expect(words(6, 21)).toEqual({ from: 6, to: 20, text: "the plan today" })
  expect(words(10, 12)).toEqual({ from: 10, to: 12, text: "pl" })
  expect(words(6, 6)).toBeNull()
  expect(words(20, 21)).toBeNull() // A space.
  expect(words(6, 23)).toBeNull() // Some of the code.
  expect(words(25, 28)).toEqual({ from: 25, to: 28, text: "now" })
  expect(words(24, 28)).toBeNull() // The line break.
  expect(words(6, doc.content.size - 1)).toBeNull() // Two paragraphs.
})

test("an address pasted over words is a link for them, and other text is not", () => {
  for (const address of ["https://example.com/a?b=(c)#d", "http://localhost:3000", "www.example.com", "mailto:me@example.com"]) expect(isAddress(address)).toBe(true)
  for (const text of ["", "https://", "see https://example.com", "https://example.com and more", "example.com", "me@example.com", "notes/plan.md", "javascript:alert(1)"]) expect(isAddress(text)).toBe(false)
})

test.each([
  ["See the plan here.\n", "the plan", "See [the plan](x.md) here.\n"],
  ["# My plan today\n", "plan", "# My [plan](x.md) today\n"],
  ["- one\n- two words\n", "two words", "- one\n- [two words](x.md)\n"],
  ["> - [ ] do this thing\n", "this thing", "> - [ ] do [this thing](x.md)\n"],
  ["Some **bold** words here.\n", "bold words", "Some [**bold** words](x.md) here.\n"],
  ["Some **bold words** here.\n", "words", "Some **bold [words](x.md)** here.\n"],
  ["An [x] or a ]b here.\n", "[x] or a ]b", "An [\\[x\\] or a \\]b](x.md) here.\n"],
  ["One line\nand the next one.\n", "line\nand", "One [line\nand](x.md) the next one.\n"],
  // Over links there are: one link for all the words, and a whole link's title stays.
  ["A [link](y.md) and more.\n", "link and more", "A [link and more](x.md).\n"],
  ['A [link](y.md "T") and more.\n', "link", 'A [link](x.md "T") and more.\n'],
  ["A [long link](y.md) and more.\n", "long", "A [long](x.md)[ link](y.md) and more.\n"],
])("words of %j become a link, and only they change", async (text, words, expected) => {
  for (const format of ["md", "mdx"] as const) {
    const projection = await projectFluidSource(text, format)
    let from = -1
    projection.doc.descendants((node, pos) => {
      if (from < 0 && node.isTextblock && node.textContent.includes(words)) from = pos + 1 + node.textContent.indexOf(words)
    })
    const range = linkableWords(projection.doc, from, from + words.length)!
    const there = linkRange(projection.doc, range.from + 1)
    const step = new AddMarkStep(range.from, range.to, link("x.md", there?.to === range.to ? there.mark.attrs.title : null))
    expect((await prepareFluidTransaction({ text, format, revision: 0 }, projection, [step.toJSON()])).text).toBe(expected)
  }
})

test("a link taken off leaves its words with their formatting", async () => {
  const text = 'A [some **bold** link](x.md "T") and [more](y.md).\n'
  const projection = await projectFluidSource(text, "mdx")
  const { from, to, mark } = linkRange(projection.doc, 5)!
  const written = await prepareFluidTransaction({ text, format: "mdx", revision: 0 }, projection, [new RemoveMarkStep(from, to, mark).toJSON()])
  expect(written.text).toBe("A some **bold** link and [more](y.md).\n")
})

test("an address goes where Markdown takes it", () => {
  expect(addressHref("https://example.com/a")).toBe("https://example.com/a")
  expect(addressHref("www.example.com")).toBe("http://www.example.com")
  expect(addressHref("me@example.com")).toBe("mailto:me@example.com")
  expect(addressHref("me@example.com,you@example.org?subject=a/b")).toBe("mailto:me@example.com,you@example.org?subject=a/b")
  expect(addressHref("notes/me@example.md")).toBe("notes/me@example.md")
  expect(addressHref("notes/plan.md")).toBe("notes/plan.md")
})

test("an email address typed for a link is one, with or without mailto: before it", () => {
  for (const [typed, text] of [
    ["you@example.org", "you@example.org"],
    ["MAILTO:you@example.org", "you@example.org"],
    ["mailto:a@b.org?subject=Hi there", "a@b.org?subject=Hi%20there"],
    ["a@b.org?subject=a/b", "a@b.org?subject=a/b"],
    ["c@d.org,e@f.org", "c@d.org,e@f.org"],
    ["mailto:c@d.org; e@f.org", "c@d.org,e@f.org"],
    // As mail apps copy them, and with what an address needs a code for.
    ["Sam Smith <s@m.org>", "s@m.org"],
    ['mailto:"Smith, Sam" <s@m.org>, Ann <a@b.org>; c@d.org', "s@m.org,a@b.org,c@d.org"],
    ["<s@m.org>", "s@m.org"],
    ["c@d.org?subject=50% off #1", "c@d.org?subject=50%25%20off%20%231"],
    ["c@d.org?subject=a%20b", "c@d.org?subject=a%20b"],
  ])
    expect(typedDestination(typed)).toEqual({ href: `mailto:${text}`, text })
  expect(typedDestination("mailto:?subject=Hi there")).toEqual({ href: "mailto:?subject=Hi%20there", text: "mailto:?subject=Hi%20there" })
  for (const typed of ["mailto:", "mailto:me", "mailto:Sam a@b.org", "mailto:a@b.org,c", "c@d.org, not one", "a@b.org and c.md"]) expect(typedDestination(typed)).toBeNull()
  // All else is a web address, a heading or a file's path.
  for (const typed of ["notes/me@example.md", "./me@example.md", "me @ home.md", "logo@2x.png", "logo@2x copy.png", "#goals", "https://me@example.com/x y", "?a=b", "a new place.md"])
    expect(typedDestination(typed)).toEqual({ href: typed, text: typed })
  expect(typedDestination("a<b>.md")).toEqual({ href: "a%3Cb%3E.md", text: "a%3Cb%3E.md" })
  expect(typedDestination("www.example.org")).toEqual({ href: "http://www.example.org", text: "www.example.org" })
})

test("editing a project file address keeps its name and fragment", () => {
  for (const name of ["setup.py", "main.go", "styles.scss", "server.log", "notes.markdown", "photo.HEIC"]) {
    for (const typed of [name, `${name}#next`])
      expect(typedDestination(typed)).toEqual({ href: typed, text: typed })
  }
  for (const site of ["example.com.py", "example.com.py/noticias", "example.py/page"])
    expect(typedDestination(site)?.href).toBe(`https://${site}`)
  expect(typedDestination("https://setup.py")?.href).toBe("https://setup.py")
})

test("a web address typed without https:// is one, and a file's name is not", () => {
  for (const typed of ["google.com", "google.com/maps?q=a#b", "en.wikipedia.org/wiki/Link.md", "example.com:8080", "elaborat.ing", "münchen.de"])
    expect(typedDestination(typed)).toEqual({ href: `https://${typed}`, text: `https://${typed}` })
  for (const typed of ["plan.md", "plan.md#goals", "my.plan.mdx", "photo.png", "Chart.tsx", "data.json", "notes/example.com", "./example.com", "../a.md", "v1.2", "v1.2/plan.md", "README", "a b.com", ".com", "a..b"])
    expect(typedDestination(typed)).toEqual({ href: typed, text: typed })
})

const firstLink = (projection: FluidProjection) => {
  let at = 0
  projection.doc.descendants((node, pos) => {
    if (!at && node.isText && node.marks.some((mark) => mark.type === schema.marks.link)) at = pos
  })
  return linkRange(projection.doc, at)!
}

for (const format of ["md", "mdx"] as const)
  for (const [written, next, becomes] of [
    ["other.md", "changed.md", "changed.md"],
    ["<other.md>", "changed.md", "<changed.md>"],
    ["folder/a(b).md", "changed.md", "changed.md"],
    ["other.md", "a new place.md", "<a new place.md>"],
    ["other.md", "https://example.com/wiki/A_(b)?x=1&copy;=2", "https://example.com/wiki/A_\\(b\\)?x=1&amp;copy;=2"],
  ])
    test(`a new destination leaves the link's words, title and all around it as written (${format}): ${written} to ${next}`, async () => {
      const source = `# Heading\r\n\r\nKeep [my **linked** passage](${written} 'Untouched title') and __this__, https://example.com/a_b.\r\n`
      const projection = await projectFluidSource(source, format)
      const { from, to, mark } = firstLink(projection)
      const step = new AddMarkStep(from, to, link(next, mark.attrs.title))
      const result = await prepareFluidTransaction({ text: source, revision: 1, format }, projection, [step.toJSON()])
      expect(result.text).toBe(source.replace(written, () => becomes))
      expect(result.nearest).toBeNull()
    })

/** Give the first link in `source`, whose text is its address, another address, as typed. */
async function readdress(source: string, format: "md" | "mdx", address: string) {
  const projection = await projectFluidSource(source, format)
  const range = firstLink(projection)
  expect(range.address).toBe(true)
  const { href, text } = typedDestination(address)!
  const marks = link(href, range.mark.attrs.title).addToSet(projection.doc.nodeAt(range.from)!.marks)
  const { steps, doc } = new Transform(projection.doc).replaceWith(range.from, range.to, schema.text(text, marks))
  const result = await prepareFluidTransaction({ text: source, revision: 1, format }, projection, steps.map((step) => step.toJSON()))
  expect(result.projection.doc.eq(doc)).toBe(true)
  return result.text
}

test("a new address for a link Markdown makes by itself is written as one, with nothing around it", async () => {
  for (const format of ["md", "mdx"] as const) {
    expect(await readdress("Go to https://example.com/page now.\n", format, "https://example.org/a_b?c=1&d=2")).toBe("Go to https://example.org/a_b?c=1&d=2 now.\n")
    expect(await readdress("Go to https://example.com.\n", format, "www.example.org")).toBe("Go to www.example.org.\n")
    expect(await readdress("Ask me@example.com, please.\n", format, "you@example.org")).toBe("Ask you@example.org, please.\n")
    expect(await readdress("- **https://example.com** and more\n", format, "https://example.org/x")).toBe("- **https://example.org/x** and more\n")
  }
  expect(await readdress("Go to <https://example.com/page> now.\n", "md", "https://example.org")).toBe("Go to https://example.org now.\n")
})

test("where the new address is not one Markdown links by itself, the link gets brackets", async () => {
  expect(await readdress("Go to https://example.com now.\n", "md", "notes/plan.md")).toBe("Go to [notes/plan.md](notes/plan.md) now.\n")
  // Markdown leaves the full stop out of an address.
  expect(await readdress("Go to https://example.com now.\n", "mdx", "https://example.org/a.")).toMatch(/^Go to \[https:.*a\.\]\(https:\/\/example\.org\/a\.\) now\.\n$/)
})

test("two email addresses, or one with a subject, get brackets where they go beside their text", async () => {
  for (const format of ["md", "mdx"] as const) {
    expect(await readdress("Ask a@b.org now.\n", format, "mailto:a@b.org?subject=Hi there")).toBe("Ask [a@b.org?subject=Hi%20there](mailto:a@b.org?subject=Hi%20there) now.\n")
    expect(await readdress("Ask a@b.org now.\n", format, "c@d.org, e@f.org")).toBe("Ask [c@d.org,e@f.org](mailto:c@d.org,e@f.org) now.\n")
  }
})

test("a link written with its address as its words keeps its brackets and title", async () => {
  expect(await readdress('Go to [https://example.com](https://example.com "Home") now.\n', "md", "https://example.org/b")).toMatch(/^Go to \[https:\/\/example\.org\/b\]\(https:\/\/example\.org\/b "Home"\) now\.\n$/)
})

test("editing a link includes its differently formatted pieces without touching neighbouring links", () => {
  const link = schema.marks.link.create({ href: "other.md" }), second = schema.marks.link.create({ href: "separate.md" })
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("Keep "), schema.text("my ", [link]), schema.text("linked", [link, schema.marks.strong.create()]), schema.text(" passage", [link]), schema.text(" else "), schema.text("next", [second])])])
  const range = linkRange(doc, 10)!
  expect(doc.textBetween(range.from, range.to)).toBe("my linked passage")
  expect(range.mark.attrs.href).toBe("other.md")
  expect(linkRange(doc, 1)).toBeNull()
})

for (const destination of ["other.md", "<other.md>", "folder/a(b).md"]) {
  test(`link destination edits retain mixed formatting, title and surrounding source: ${destination}`, async () => {
    const source = `# Heading\r\n\r\nKeep [my **linked** passage](${destination} 'Untouched title') and __this__.\r\n`
    const projection = await projectFluidSource(source, "md")
    let at = 0
    projection.doc.descendants((node, pos) => { if (!at && node.isText && node.marks.some(mark => mark.type === schema.marks.link)) at = pos })
    const range = linkRange(projection.doc, at)!
    const steps = [new AddMarkStep(range.from, range.to, schema.marks.link.create({ href: "changed.md", title: range.mark.attrs.title }))]
    const result = await prepareFluidTransaction({ text: source, revision: 1, format: "md" }, projection, steps.map(step => step.toJSON()))
    expect(result.text).toBe(source.replace(destination, destination.startsWith("<") ? "<changed.md>" : "changed.md"))
  })
}
