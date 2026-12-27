import { expect, test } from "bun:test"
import { headingFor, linkedId } from "./headingNames"
import { headingOffset } from "./noteHeadings"

test("a heading is found by GitHub's name for it", () => {
  const headings = ["Goals", "What's next? (soon)", "Deep & wide", "Goals", "goals-1", "Über snake_case", " Étape 2 "].map((textContent) => ({ textContent }))
  const at = (id: string) => headings.findIndex((heading) => heading === headingFor(headings, id))
  expect(["goals", "whats-next-soon", "deep--wide", "goals-1", "goals-1-1", "über-snake_case", "étape-2"].map(at)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(at("Goals")).toBe(0)
  expect(at("nowhere")).toBe(-1)
})

test("what a link names is after its #, decoded", () => {
  expect(["plan.md#goals", "#goals", "plan.md?x#caf%C3%A9 au lait", "plan.md#50%", "plan.md#", "plan.md", ""].map(linkedId)).toEqual(["goals", "goals", "café au lait", "50%", null, null, null])
})

test("a heading is found in a note's source by its words as shown", () => {
  const note = `---
title: Goals
---
Intro

## **Goals** for \`v2\` & [more](x.md)

\`\`\`md
# Not one
\`\`\`

Set *over*
two lines
===

- # In a list ![a picture](p.png)

> ## Goals ##

# Goals
`
  const line = (id: string, format: "md" | "mdx" = "mdx") => {
    const at = headingOffset(note, format, id)
    return at === null ? null : note.slice(at).split("\n")[0]
  }
  for (const format of ["md", "mdx"] as const) {
    expect(line("goals-for-v2--more", format)).toBe("## **Goals** for `v2` & [more](x.md)")
    expect(line("set-over-two-lines", format)).toBe("Set *over*")
    expect(line("in-a-list", format)).toBe("# In a list ![a picture](p.png)")
    expect(line("goals", format)).toBe("## Goals ##")
    expect(line("Goals-1", format)).toBe("# Goals")
    expect(line("not-one", format)).toBeNull()
    expect(line("title-goals", format)).toBeNull()
  }
})

test("a place named in MDX is found, and headings in MDX that does not compile", () => {
  const note = '# One\n\n<a id="here" />\n\nText <a name="there">x</a>.\n\n<Note title="here">\n\n## Inside\n\n</Note>\n'
  expect(headingOffset(note, "mdx", "here")).toBe(note.indexOf("<a id"))
  expect(headingOffset(note, "mdx", "there")).toBe(note.indexOf("<a name"))
  expect(headingOffset(note, "mdx", "inside")).toBe(note.indexOf("## Inside"))
  const broken = "# One\n\n{oops\n\n# Two\n"
  expect(headingOffset(broken, "mdx", "two")).toBe(broken.indexOf("# Two"))
})
