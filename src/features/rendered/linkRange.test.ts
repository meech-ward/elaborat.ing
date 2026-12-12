import { expect, test } from "bun:test"
import { fluidSchema as schema } from "./fluidSchema"
import { linkRange } from "./linkRange"

test("editing a link includes its differently formatted pieces without touching neighbouring links", () => {
  const link = schema.marks.link.create({ href: "other.md" }), second = schema.marks.link.create({ href: "separate.md" })
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("Keep "), schema.text("my ", [link]), schema.text("linked", [link, schema.marks.strong.create()]), schema.text(" passage", [link]), schema.text(" else "), schema.text("next", [second])])])
  const range = linkRange(doc, 10)!
  expect(doc.textBetween(range.from, range.to)).toBe("my linked passage")
  expect(range.mark.attrs.href).toBe("other.md")
  expect(linkRange(doc, 1)).toBeNull()
})

const { projectFluidSource, prepareFluidTransaction } = await import("./fluidProjection")
const { AddMarkStep } = await import("prosemirror-transform")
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
