import { describe, expect, test } from "bun:test";
import { COMPONENT_CATALOG } from "../features/document/componentCatalog";
import { typedComponent } from "../features/rendered/fluidCommands";
import { fluidSchema } from "../features/rendered/fluidSchema";
import { componentChoices } from "./componentPopup";

const paragraph = (text: string) => fluidSchema.node("paragraph", null, text ? [fluidSchema.text(text)] : []);
const paths = ["maps/city.excalidraw", "art/map.excalidraw", "flow.d2", "notes/a.mdx"];
const offered = (text: string, over: { md?: boolean; paths?: readonly string[]; loading?: boolean } = {}) => {
  const typed = typedComponent(paragraph(text));
  const found = typed && componentChoices(typed, {
    components: () => (over.md ? [] : COMPONENT_CATALOG),
    paths: () => over.paths ?? paths,
    loading: () => over.loading ?? false,
  });
  return found && { label: found.label, rows: found.choices.map((choice) => choice.path ?? choice.element) };
};

describe("the list a typed < opens", () => {
  test("reads a line that is only a component being typed, in plain text", () => {
    expect(typedComponent(paragraph("<Dra"))).toEqual({ name: "Dra", rest: null, closed: false });
    expect(typedComponent(paragraph("<Drawing "))).toEqual({ name: "Drawing", rest: "", closed: false });
    expect(typedComponent(paragraph("<Drawing map"))).toEqual({ name: "Drawing", rest: "map", closed: false });
    expect(typedComponent(paragraph("<Drawing />"))).toEqual({ name: "Drawing", rest: null, closed: true });
    expect(typedComponent(paragraph("<"))).toEqual({ name: "", rest: null, closed: false });
    for (const text of ["", "< ", "< b", "<>", "<3", "</Note", "a <Dra", " <Dra", "<Note>x"]) expect(typedComponent(paragraph(text))).toBeNull();
    const bold = fluidSchema.node("paragraph", null, [fluidSchema.text("<Dra", [fluidSchema.marks.strong.create()])]);
    expect(typedComponent(bold)).toBeNull();
    expect(typedComponent(fluidSchema.node("heading", { level: 1 }, [fluidSchema.text("<Dra")]))).toBeNull();
  });

  test("lists every component at the < alone, those that show a project file first", () => {
    const { rows } = offered("<")!;
    expect(rows.slice(0, 5)).toEqual(["Drawing", "Diagram", "Document", "Note", "Warning"]);
    expect(rows.toSorted()).toEqual(COMPONENT_CATALOG.map((entry) => entry.name).toSorted());
  });

  test("puts an exact name first, then names that start with the text, then names that hold it", () => {
    expect(offered("<dra")).toEqual({ label: "Components", rows: ["Drawing"] });
    expect(offered("<Note")?.rows[0]).toBe("Note");
    expect(offered("<ca")?.rows.slice(0, 2)).toEqual(["Callout", "Card"]);
    expect(offered("<chart")?.rows.slice(0, 2)).toEqual(["ChartContainer", "ChartLegend"]);
    expect(offered("<chart")?.rows).toContain("BarChart");
    // One letter is inside most names.
    expect(offered("<d")?.rows).toEqual(["Diagram", "Document", "Drawing"]);
    expect(offered("<Drwa")).toBeNull();
  });

  test("offers a whole tag's own component, and leaves HTML and other names as text", () => {
    expect(offered("<Note>")).toEqual({ label: "Components", rows: ["Note"] });
    expect(offered("<Drawing/>")?.rows).toEqual(["Drawing"]);
    for (const text of ["<note>", "<a>", "<br>", "<br />", "<button>", "<Notes>"]) expect(offered(text)).toBeNull();
  });

  test("offers the project's files for the components that show one, by any part of the path", () => {
    expect(offered("<Drawing ")).toEqual({ label: "Project drawings", rows: ["art/map.excalidraw", "maps/city.excalidraw"] });
    expect(offered("<Drawing city")?.rows).toEqual(["maps/city.excalidraw"]);
    expect(offered('<Drawing src="art/')?.rows).toEqual(["art/map.excalidraw"]);
    expect(offered('<Drawing src="art/map.excalidraw" />')?.rows).toEqual(["art/map.excalidraw"]);
    expect(offered("<Diagram ")).toEqual({ label: "Project diagrams", rows: ["flow.d2"] });
    expect(offered("<document ")).toEqual({ label: "Project documents", rows: ["notes/a.mdx"] });
    // None of that kind in the project is said; a name that matches none closes the list.
    expect(offered("<Drawing ", { paths: ["flow.d2"] })).toEqual({ label: "Project drawings", rows: [] });
    expect(offered("<Drawing zebra", { paths: ["flow.d2"] })).toBeNull();
    expect(offered("<Drawing zebra")).toBeNull();
    // Other components take no file.
    expect(offered("<Note to self")).toBeNull();
  });

  test("stays open for a file that may still be loading", () => {
    expect(offered("<Drawing ", { paths: [], loading: true })).toEqual({ label: "Project drawings", rows: [] });
    expect(offered("<Drawing zebra", { loading: true })).toEqual({ label: "Project drawings", rows: [] });
    expect(offered("<Drawing city", { loading: true })?.rows).toEqual(["maps/city.excalidraw"]);
    // Only a component's files load; its name is matched or not.
    expect(offered("<Drwa", { loading: true })).toBeNull();
  });

  test("offers nothing in plain Markdown", () => {
    expect(offered("<Dra", { md: true })).toBeNull();
    expect(offered("<Drawing ", { md: true })).toBeNull();
  });
});
