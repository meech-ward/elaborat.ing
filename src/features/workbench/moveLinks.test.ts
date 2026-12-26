import { describe, expect, test } from "bun:test"
import { decodeString } from "micromark-util-decode-string"
import { planFolderMove, planMove, type FolderMoveRequest, type MoveRequest, type MoveSourceFile } from "./movePlan"
import { openedFile } from "./noteLinks"

// Links after a rename or move: each still opens the file a click on it opened before.

type Project = Record<string, string>
const foldersOf = (paths: string[]) => [...new Set(paths.flatMap((path) => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"))))]

function planned(project: Project, request: MoveRequest | FolderMoveRequest, folders: string[] = []) {
  const files = Object.entries(project).map(([path, saved]): MoveSourceFile => ({ path, saved, revision: `rev:${path}`, draft: null, conflict: false }))
  const all = [...new Set([...foldersOf(Object.keys(project)), ...folders])]
  return "path" in request ? planMove(files, all, request) : planFolderMove(files, all, folders, request)
}

/** The project after the move, with nothing in its way. */
function moved(project: Project, request: MoveRequest | FolderMoveRequest, folders?: string[]): Project {
  const plan = planned(project, request, folders)
  expect(plan.blockers).toEqual([])
  const after = { ...project }
  for (const change of plan.changes) if (change.kind === "move") delete after[change.from]
  for (const change of plan.changes) {
    if (change.kind === "move") after[change.to] = change.content ?? project[change.from]
    if (change.kind === "write") after[change.path] = change.content
  }
  // The dialog lists the files whose text changes, and no other.
  const from = new Map(plan.moves.map((move) => [move.to, move.from]))
  expect(plan.updates.map((update) => update.path).sort()).toEqual(Object.keys(after).filter((path) => after[path] !== project[from.get(path) ?? path]).map((path) => from.get(path) ?? path).sort())
  return after
}

/** The text of `note` after the move. */
const text = (project: Project, request: MoveRequest | FolderMoveRequest, note: string, folders?: string[]) => moved(project, request, folders)[note]

describe("a link in a note", () => {
  test("from the note's folder follows its file, renamed or moved to another folder", () => {
    const project = { "notes/a.md": "[x](plan.md)", "notes/plan.md": "" }
    expect(text(project, { path: "notes/plan.md", name: "goals.md" }, "notes/a.md")).toBe("[x](goals.md)")
    expect(text(project, { path: "notes/plan.md", folder: "old" }, "notes/a.md", ["old"])).toBe("[x](../old/plan.md)")
    expect(text(project, { path: "notes/plan.md", folder: "" }, "notes/a.md")).toBe("[x](plan.md)")
  })

  test("still opens its file when the note moves", () => {
    expect(text({ "notes/a.md": "[x](plan.md)", "notes/plan.md": "" }, { path: "notes/a.md", folder: "old" }, "old/a.md", ["old"])).toBe("[x](../notes/plan.md)")
    // From the project's root, where nothing nearer has the name, it opens the same file as it is.
    expect(text({ "a.md": "[x](plan.md)", "plan.md": "" }, { path: "a.md", folder: "old" }, "old/a.md", ["old"])).toBe("[x](plan.md)")
    expect(text({ "a.md": "[x](plan.md)", "plan.md": "", "old/plan.md": "" }, { path: "a.md", folder: "old" }, "old/a.md")).toBe("[x](../plan.md)")
    expect(text({ "a/b/n.md": "[x](../c/p.md) [y](../../top.md)", "a/c/p.md": "", "top.md": "" }, { path: "a/b/n.md", folder: "" }, "n.md")).toBe("[x](a/c/p.md) [y](top.md)")
  })

  test("from the root keeps its slash", () => {
    const project = { "notes/a.md": "[x](/plan.md)", "plan.md": "" }
    expect(text(project, { path: "plan.md", folder: "old" }, "notes/a.md", ["old"])).toBe("[x](/old/plan.md)")
    expect(text(project, { path: "notes/a.md", folder: "" }, "a.md")).toBe("[x](/plan.md)")
  })

  test("to a file in its own folder is not taken for one of that name elsewhere", () => {
    const project = { "notes/a.md": "[x](plan.md)", "notes/plan.md": "", "plan.md": "" }
    expect(text(project, { path: "plan.md", folder: "old" }, "notes/a.md", ["old"])).toBe("[x](plan.md)")
    expect(text(project, { path: "notes/plan.md", name: "goals.md" }, "notes/a.md")).toBe("[x](goals.md)")
  })

  test("with ./ and ../ follows too, and keeps ./ at or below its folder", () => {
    const project = { "notes/a.md": "[x](./plan.md) [y](../plan.md)", "notes/plan.md": "", "plan.md": "" }
    expect(text(project, { path: "notes/plan.md", name: "goals.md" }, "notes/a.md")).toBe("[x](./goals.md) [y](../plan.md)")
    expect(text(project, { path: "notes/plan.md", folder: "notes/deep" }, "notes/a.md", ["notes/deep"])).toBe("[x](./deep/plan.md) [y](../plan.md)")
    expect(text(project, { path: "notes/plan.md", folder: "old" }, "notes/a.md", ["old"])).toBe("[x](../old/plan.md) [y](../plan.md)")
    expect(text(project, { path: "notes/a.md", folder: "" }, "a.md")).toBe("[x](./notes/plan.md) [y](plan.md)")
  })

  test("by its path from the root stays one, with a slash where a nearer file has that path", () => {
    const project = { "notes/a.md": "[x](docs/plan.md)", "docs/plan.md": "" }
    expect(text(project, { path: "docs/plan.md", name: "goals.md" }, "notes/a.md")).toBe("[x](docs/goals.md)")
    expect(text({ ...project, "notes/docs/goals.md": "" }, { path: "docs/plan.md", name: "goals.md" }, "notes/a.md")).toBe("[x](/docs/goals.md)")
    // Another file arrives where the link would now find it first.
    expect(text({ "notes/a.md": "[x](plan.md)", "plan.md": "", "old/plan.md": "" }, { path: "old/plan.md", folder: "notes" }, "notes/a.md")).toBe("[x](/plan.md)")
  })

  test("without the extension stays so while it opens the same file", () => {
    const project = { "notes/a.md": "[x](plan) [y](/notes/plan#b)", "notes/plan.md": "" }
    expect(text(project, { path: "notes/plan.md", name: "goals.md" }, "notes/a.md")).toBe("[x](goals) [y](/notes/goals#b)")
    expect(text({ ...project, "notes/goals.mdx": "" }, { path: "notes/plan.md", name: "goals.md" }, "notes/a.md")).toBe("[x](goals.md) [y](/notes/goals.md#b)")
    expect(text(project, { path: "notes/plan.md", name: "v1.2.md" }, "notes/a.md")).toBe("[x](v1.2.md) [y](/notes/v1.2.md#b)")
    expect(text({ "a.md": "[x](plan)", "plan.md": "", "old.mdx": "" }, { path: "old.mdx", name: "plan.mdx" }, "a.md")).toBe("[x](plan.md)")
  })

  test("to its own note, by name, follows a rename", () => {
    expect(text({ "notes/a.md": "[x](a.md#later) [y](#later)" }, { path: "notes/a.md", name: "b.md" }, "notes/b.md")).toBe("[x](b.md#later) [y](#later)")
  })

  test("that opened nothing stays, and stops nothing", () => {
    const source = "[x](gone.md) [y](../../out.md) [z](./gone.md) <https://example.com/plan.md> [w](//plan.md) [v](mailto:plan.md)\n\n`[c](plan.md)` \\[e](plan.md)\n\n```\n[f](plan.md)\n```\n"
    expect(text({ "notes/a.md": source, "notes/plan.md": "" }, { path: "notes/plan.md", name: "goals.md" }, "notes/a.md")).toBe(source)
    expect(text({ "notes/a.md": source, "notes/plan.md": "" }, { path: "notes/a.md", folder: "" }, "a.md")).toBe(source)
  })
})

describe("a folder that moves", () => {
  const project = {
    "docs/a.md": "[in](plan.md) [deep](./art/b.md) [out](../top.md) [root](docs/plan.md) ![p](photo.png)",
    "docs/plan.md": "[a](a.md)",
    "docs/art/b.md": "[up](../plan.md) [side](../../other/c.md)",
    "docs/photo.png": "",
    "top.md": "[a](docs/a.md) [b](docs/art/b)",
    "other/c.md": "[a](../docs/a.md?q=1#h)",
  }

  test("changes no link between its own files, and every link in and out that needs it", () => {
    expect(moved(project, { folder: "docs", into: "archive" }, ["archive"])).toEqual({
      "archive/docs/a.md": "[in](plan.md) [deep](./art/b.md) [out](../../top.md) [root](archive/docs/plan.md) ![p](photo.png)",
      "archive/docs/plan.md": "[a](a.md)",
      "archive/docs/art/b.md": "[up](../plan.md) [side](../../../other/c.md)",
      "archive/docs/photo.png": "",
      "top.md": "[a](archive/docs/a.md) [b](archive/docs/art/b)",
      "other/c.md": "[a](../archive/docs/a.md?q=1#h)",
    })
    expect(moved(project, { folder: "docs", name: "notes" })["notes/art/b.md"]).toBe(project["docs/art/b.md"])
    expect(moved(project, { folder: "docs/art", into: "" })["art/b.md"]).toBe("[up](../docs/plan.md) [side](../other/c.md)")
  })
})

describe("what is around a link's path stays as written", () => {
  const rename = (source: string, note = "notes/a.md", name = "goals.md") => text({ [note]: source, "notes/my plan (1).md": "" }, { path: "notes/my plan (1).md", name }, note)

  test("titles, angle brackets, definitions, suffixes, line ends and a byte order mark", () => {
    for (const note of ["notes/a.md", "notes/a.mdx"]) for (const mark of ["", "\ufeff"]) {
      const source = (path: string, angle: string) => [
        `${mark}[x](${path} "A (title)") and [\`]\` y\\]](  <${angle}>  'more')`, "",
        `[ref] and [again][ref] and [z](${path}\\?q=1&#35;a&amp;b)`, "",
        `| [t](${path}) |`, "| --- |", "", `[ref]: <${angle}#a%20b> "kept"`, `[last]: ${path}`,
      ].join("\r\n")
      expect(rename(source("my%20plan%20%281%29.md", "my plan (1).md"), note)).toBe(source("goals.md", "goals.md"))
    }
  })

  test("names are encoded", () => {
    expect(text({ "a.md": "[x](p.md)", "p.md": "" }, { path: "p.md", folder: "100% (new) #2" }, "a.md", ["100% (new) #2"])).toBe("[x](100%25%20%28new%29%20%232/p.md)")
    expect(rename("[x](my%20plan%20%281%29.md#h)", undefined, "計画.md")).toBe(`[x](${encodeURIComponent("計画")}.md#h)`)
  })

  test("the address of an <a> in an MDX note, in its own quotes", () => {
    expect(rename(`\ufeffSee <a title="x" href='my%20plan%20%281%29.md?a=1&amp;b=2#c'>it</a>.`, "notes/a.mdx", "it's.md")).toBe(`\ufeffSee <a title="x" href='it&#39;s.md?a=1&amp;b=2#c'>it</a>.`)
    for (const source of ['<a {...props} href="my%20plan%20%281%29.md">x</a>', '<a href={"my%20plan%20%281%29.md"}>x</a>', 'export const A = () => <a href="my%20plan%20%281%29.md">x</a>']) {
      const files = { "notes/a.mdx": source, "notes/my plan (1).md": "" }
      expect(planned(files, { path: "notes/my plan (1).md", name: "b.md" }).blockers.map(({ path }) => path), source).toEqual(["notes/a.mdx"])
      // It opens the same file from the folder's new place.
      expect(planned(files, { folder: "notes", name: "ideas" }).blockers, source).toEqual([])
    }
  })

  test("a name that is an encoding of another's still stops the move", () => {
    const files = { "notes/a.md": "[x](a%20b.md)", "notes/a b.md": "", "notes/a%20b.md": "" }
    for (const path of ["notes/a b.md", "notes/a%20b.md"]) expect(planned(files, { path, name: "c.md" }).blockers[0]?.reason).toContain("Ambiguous")
    // Not an encoding of anything, and not a bare percent sign either: a click opens nothing.
    expect(planned({ "a.md": "[x](50%off.md)", "50%off.md": "" }, { path: "50%off.md", name: "c.md" }).blockers[0]?.reason).toContain("malformed percent")
  })

  test("a path on the next line, also of a quote", () => {
    const note = (path: string) => `[x](\n${path})\n\n> [x](\n> ${path})\n>\n> > [y]:\n> > ${path}\n> >\n> > [y]\n`
    expect(text({ "notes/a.md": note("plan.md"), "notes/plan.md": "" }, { path: "notes/plan.md", name: "goals.md" }, "notes/a.md")).toBe(note("goals.md"))
  })

  test("a bare percent sign is part of the name, as it is for a click, in a table and out of one", () => {
    const table = (path: string) => `[x](<${path}#h>)\n\n| t |\n| --- |\n| [cell](<${path}>) |\n`
    const project = { "notes/a.md": table("100% done.md"), "notes/100% done.md": "" }
    expect(text(project, { path: "notes/a.md", folder: "archive" }, "archive/a.md", ["archive"])).toBe(table("../notes/100%25%20done.md"))
    expect(text(project, { path: "notes/100% done.md", name: "goals.md" }, "notes/a.md")).toBe(table("goals.md"))
    expect(text(project, { folder: "notes", name: "ideas" }, "ideas/a.md")).toBe(table("100% done.md"))
  })
})

test("in random projects, every link opens the file it opened before a random move, and nothing else changes", () => {
  let seed = 20261226
  const below = (n: number) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0
    return ((seed ^ (seed >>> 13)) >>> 0) % n
  }
  const pick = <T,>(list: readonly T[]) => list[below(list.length)]
  const FOLDERS = ["", "a", "a/b", "b", "a/a", "my notes"], NAMES = ["p.md", "p.mdx", "q.md", "a.md", "b.mdx", "x (1).md", "50% #1.mdx", "v1.2.md", "d.d2", "i.png"]
  const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name)
  const encoded = (path: string) => path.split("/").map((part) => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29")).join("/")
  /** Each link's destination, between the text around them. */
  const SHAPES: Array<[string, string, boolean?]> = [["[x](", ")"], ["[x](<", "> 'p.md')"], ["[no](gone.md) [**x** `]`](", ' "t")'], ["[d]\n\n[d]: ", "\n\n"], ["`[c](p.md)` [x](", ")"], ['<a href="', '">x</a>', true]]
  let links = 0, changed = 0, made = 0
  for (let round = 0; round < 1000; round++) {
    const paths = [...new Set(Array.from({ length: 3 + below(6) }, () => join(pick(FOLDERS), pick(NAMES))))]
    const notes = new Map(paths.filter((path) => /\.mdx?$/.test(path)).map((path) => [path, Array.from({ length: 1 + below(4) }, () => {
      const target = below(8) ? pick(paths) : join(pick(FOLDERS), pick(NAMES))
      const up = path.split("/").slice(0, -1).map(() => "..")
      const shared = path.split("/").slice(0, -1).join("/")
      const near = shared && target.startsWith(`${shared}/`) ? target.slice(shared.length + 1) : [...up, target].join("/")
      const styled = encoded(pick([near, near, `./${near}`, target, `/${target}`, target.split("/").at(-1)!]))
      const bare = below(2) ? styled.replaceAll("%25", "%") : styled
      const [before, after, mdxOnly] = pick(SHAPES)
      const end = pick(["", "", "#h", "?q=p.md", "?a&amp;b#p%20q"])
      return mdxOnly && !path.endsWith(".mdx") ? { before: "[x](", dest: bare + end, after: ")" } : { before, dest: (below(4) ? bare : bare.replace(/\.mdx?$/, "")) + end, after }
    })]))
    const line = pick(["\n", "\r\n"]), start = pick(["", "\ufeff"])
    // Each definition its own name.
    const pieces = (path: string) => notes.get(path)!.map(({ before, after }, index) => [`${before.replaceAll("[d]", `[d${index}]`)}`, `${after}\n\n`].map((part) => part.replaceAll("\n", line)))
    const project: Project = Object.fromEntries(paths.map((path) => [path, notes.has(path) ? start + pieces(path).map(([before, after], index) => before + notes.get(path)![index].dest + after).join("") : ""]))
    const folders = [...new Set([...foldersOf(paths), "new"])]
    const file = pick(paths), folder = pick(folders.filter((entry) => entry !== "new").concat("new"))
    const request = pick<MoveRequest | FolderMoveRequest>([
      { path: file, folder: pick(["", ...folders]) }, { path: file, name: pick(NAMES.filter((name) => name.split(".").at(-1) === file.split(".").at(-1))) },
      { folder, into: pick(["", ...folders]) }, { folder, name: pick(["a", "b", "new name"]) },
    ])
    let plan
    try {
      plan = planned(project, request, ["new"])
    } catch {
      continue // A taken name, or a folder into itself.
    }
    expect(plan.blockers).toEqual([])
    made++
    const result = moved(project, request, ["new"])
    const to = new Map(plan.moves.map((move) => [move.from, move.to]))
    for (const [path, written] of notes) {
      const now = to.get(path) ?? path
      let rest = result[now]
      const take = (part: string) => {
        expect(rest.startsWith(part), JSON.stringify({ project, request, now: result[now] })).toBe(true)
        rest = rest.slice(part.length)
      }
      take(start)
      pieces(path).forEach(([before, after], index) => {
        take(before)
        const dest = rest.slice(0, rest.indexOf(after))
        take(dest + after)
        const was = written[index].dest, end = (href: string) => /[?#].*$/s.exec(href)?.[0] ?? ""
        const opens = (href: string, note: string, all: string[]) => openedFile(decodeString(href), note, (candidate) => all.includes(candidate))?.path
        const opened = opens(was, path, paths), said = JSON.stringify({ project, request, path, was, dest })
        const place = opened && (to.get(opened) ?? opened)
        links++
        if (!opened || opens(was, now, Object.keys(result)) === place) expect(dest, said).toBe(was)
        else {
          changed++
          expect(opens(dest, now, Object.keys(result)), said).toBe(place)
          expect(end(dest), said).toBe(end(was))
          expect(dest.startsWith("/"), said).toBe(was.startsWith("/") || (dest.startsWith("/") && opens(was, "", paths) === opened))
        }
      })
      expect(rest).toBe("")
    }
  }
  // Enough of each happened for this to mean something.
  expect(made).toBeGreaterThan(500)
  expect(links).toBeGreaterThan(1500)
  expect(changed).toBeGreaterThan(300)
}, 60_000)
