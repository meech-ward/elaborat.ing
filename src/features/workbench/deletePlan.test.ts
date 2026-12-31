import { describe, expect, test } from "bun:test"
import { DeleteRefusedError, planDelete } from "./deletePlan"
import type { MoveSourceFile } from "./movePlan"

const file = (path: string, saved: string, extra: Partial<MoveSourceFile> = {}): MoveSourceFile => ({
  path,
  revision: `rev:${path}`,
  saved,
  draft: null,
  conflict: false,
  ...extra,
})

const refusal = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(DeleteRefusedError)
    return (error as Error).message
  }
  throw new Error("expected the delete to be refused")
}

const scene = '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}\n'

describe("deleting a file", () => {
  test("waits for what another tab is still sending", () => {
    expect(planDelete([file("plan.md", "# Plan\n", { typing: true })], [], [], { path: "plan.md" }).blockers).toEqual([{ path: "plan.md", reason: "It has unsaved edits in another tab. Wait until they are saved there before deleting it." }])
  })
  test('lists embedded documents as dependencies without rewriting the parent', () => {
    const tag = '<Document src="details.md" title="Details" defaultCollapsed />';
    const plan = planDelete([file('details.md','# Details\n'),file('parent.mdx',tag)], [], [], {path:'details.md'});
    expect(plan.references).toEqual([{path:'parent.mdx',references:[{to:'details.md',line:1}]}]);
    expect(plan.changes).toEqual([{kind:'delete',path:'details.md',expectedRevision:'rev:details.md'}]);
  });
  test("deletes it, and lists the files that still refer to it without changing them", () => {
    const files = [file("plan.md", "# Plan\n"), file("index.mdx", "Intro.\n\nSee [the plan](plan.md).\n"), file("other.md", "Unrelated.\n")]
    expect(planDelete(files, [], [], { path: "plan.md" })).toEqual({
      files: ["plan.md"],
      folders: [],
      references: [{ path: "index.mdx", references: [{ to: "plan.md", line: 3 }] }],
      blockers: [],
      changes: [{ kind: "delete", path: "plan.md", expectedRevision: "rev:plan.md" }],
    })
  })

  test("lists what a click on each link opens, from the note's folder or else the project's root", () => {
    const files = [
      file("plan.md", "# Top\n"),
      file("notes/plan.md", "# Plan\n"),
      file("notes/a.md", "[near](plan.md)\n[same](./plan)\n\n[top](../plan.md) and [top](/plan.md)\n"),
      file("notes/b.mdx", '<a href="plan.md">near</a>\n\n<Card href="./plan.md" />\n'),
      file("other/c.md", "[by its path from the root](notes/plan.md)\n[top](plan.md)\n"),
    ]
    const lines = (path: string) => planDelete(files, [], [], { path }).references.map((entry) => [entry.path, ...entry.references.map(({ line }) => line)])
    expect(lines("notes/plan.md")).toEqual([["notes/a.md", 1, 2], ["notes/b.mdx", 1, 3], ["other/c.md", 1]])
    expect(lines("plan.md")).toEqual([["notes/a.md", 4, 4], ["other/c.md", 2]])
    const percent = [file("notes/100% done.md", ""), file("notes/a.md", "| t |\n| --- |\n| [cell](<100% done.md>) |\n")]
    expect(planDelete(percent, [], [], { path: "notes/100% done.md" }).references).toEqual([{ path: "notes/a.md", references: [{ to: "notes/100% done.md", line: 3 }] }])
  })

  test("a diagram's generated files go with it, and cannot go on their own", () => {
    const files = [
      file("flow.d2", "a -> b\n"),
      file("flow.excalidraw", scene),
      file("flow.d2.json", '{"layout":"elk"}\n'),
      file("page.mdx", '# Page\n\n<Diagram src="flow.d2" />\n'),
    ]
    const plan = planDelete(files, [], [], { path: "flow.d2" })
    expect(plan.files).toEqual(["flow.d2", "flow.excalidraw", "flow.d2.json"])
    expect(plan.changes.map((change) => change.kind)).toEqual(["delete", "delete", "delete"])
    expect(plan.references).toEqual([{ path: "page.mdx", references: [{ to: "flow.d2", line: 3 }] }])
    expect(refusal(() => planDelete(files, [], [], { path: "flow.excalidraw" }))).toBe(
      "flow.excalidraw is generated from flow.d2. Delete flow.d2 instead, and its generated files go with it.",
    )
  })

  test("a file of a kind the app does not edit can be deleted", () => {
    expect(planDelete([file("agent/output.txt", "hello\n")], ["agent"], [], { path: "agent/output.txt" }).changes).toEqual([
      { kind: "delete", path: "agent/output.txt", expectedRevision: "rev:agent/output.txt" },
    ])
  })

  test("a missing file is refused", () => {
    expect(refusal(() => planDelete([], [], [], { path: "gone.md" }))).toBe("gone.md is not in this project.")
  })
})

describe("deleting a folder", () => {
  const files = [
    file("docs/a.mdx", '# A\n\n<Drawing src="docs/deep/sketch.excalidraw" />\n'),
    file("docs/deep/sketch.excalidraw", scene),
    file("docs/output.txt", "from an agent\n"),
    file("docs-old/kept.md", "Not in the folder.\n"),
    file("index.md", "[A](docs/a.mdx) and [kept](docs-old/kept.md)\n"),
  ]
  const folders = ["docs", "docs-old", "docs/deep", "docs/empty"]
  const explicit = ["docs", "docs/empty"]

  test("takes every file and stored folder under it, in one save, and lists references from outside", () => {
    const plan = planDelete(files, folders, explicit, { folder: "docs" })
    expect(plan.files).toEqual(["docs/a.mdx", "docs/deep/sketch.excalidraw", "docs/output.txt"])
    // Every folder that goes is listed, though only the stored ones need removing.
    expect(plan.folders).toEqual(["docs", "docs/deep", "docs/empty"])
    // The embed inside the folder goes with it, so only the link from outside is listed.
    expect(plan.references).toEqual([{ path: "index.md", references: [{ to: "docs/a.mdx", line: 1 }] }])
    expect(plan.blockers).toEqual([])
    expect(plan.changes).toEqual([
      { kind: "delete", path: "docs/a.mdx", expectedRevision: "rev:docs/a.mdx" },
      { kind: "delete", path: "docs/deep/sketch.excalidraw", expectedRevision: "rev:docs/deep/sketch.excalidraw" },
      { kind: "delete", path: "docs/output.txt", expectedRevision: "rev:docs/output.txt" },
      { kind: "rmdir", path: "docs/empty" },
      { kind: "rmdir", path: "docs" },
    ])
  })

  test("an empty stored folder goes on its own, and a folder that only holds files goes with them", () => {
    expect(planDelete(files, folders, explicit, { folder: "docs/empty" }).changes).toEqual([{ kind: "rmdir", path: "docs/empty" }])
    const deep = planDelete(files, folders, explicit, { folder: "docs/deep" })
    expect(deep.folders).toEqual(["docs/deep"])
    expect(deep.changes).toEqual([{ kind: "delete", path: "docs/deep/sketch.excalidraw", expectedRevision: "rev:docs/deep/sketch.excalidraw" }])
  })

  test("a missing folder, or more changes than one save holds, is refused", () => {
    expect(refusal(() => planDelete(files, folders, explicit, { folder: "missing" }))).toBe("There is no folder missing.")
    const many = Array.from({ length: 4096 }, (_, index) => file(`big/n${index}.md`, "x\n"))
    expect(refusal(() => planDelete(many, ["big"], ["big"], { folder: "big" }))).toBe(
      "Deleting big takes 4097 changes, more than the 4096 one save can hold. Delete some of what is in it first.",
    )
  })
})

describe("unsaved edits and conflicts block what goes", () => {
  test("a file with unsaved edits or a sync conflict, or one never saved", () => {
    expect(planDelete([file("plan.md", "# Plan\n", { draft: "# Plan, edited\n" })], [], [], { path: "plan.md" }).blockers).toEqual([
      { path: "plan.md", reason: "It has unsaved edits. Save or discard them before deleting it." },
    ])
    expect(planDelete([file("plan.md", "# Plan\n", { conflict: true })], [], [], { path: "plan.md" }).blockers).toEqual([
      { path: "plan.md", reason: "It has a sync conflict. Resolve it before deleting it." },
    ])
    const draftOnly = file("docs/new.md", "", { revision: "", saved: null, draft: "a new note" })
    expect(planDelete([draftOnly], ["docs"], [], { folder: "docs" }).blockers).toEqual([
      { path: "docs/new.md", reason: "It has unsaved edits. Save or discard them before deleting its folder." },
    ])
  })

  test("unsaved edits in a file that stays are left alone", () => {
    const files = [file("plan.md", "# Plan\n"), file("index.md", "[plan](plan.md)\n", { draft: "[plan](plan.md), edited\n" })]
    const plan = planDelete(files, [], [], { path: "plan.md" })
    expect(plan.blockers).toEqual([])
    expect(plan.references).toEqual([{ path: "index.md", references: [{ to: "plan.md", line: 1 }] }])
  })
})
