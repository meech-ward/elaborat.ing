import { describe, expect, test } from "bun:test";
import { emptyTabs, tabTransition } from "./tabs";
describe("independent file tabs", () => {
  test("reordering preserves active file, pending reads and exact session objects", () => {
    const tabs = ["a.md", "b.md", "c.md"].map(path => ({ path, content: path, revision: "r", dirty: true }));
    const state = { tabs, active: "b.md", sequence: 9 };
    const reordered = tabTransition(state, { type: "reorder", path: "c.md", target: "a.md", side: "before" });
    expect(reordered.tabs).toEqual([tabs[2], tabs[0], tabs[1]]);
    expect(reordered.tabs[0]).toBe(tabs[2]);
    expect(reordered.active).toBe(state.active);
    expect(reordered.sequence).toBe(9);
    expect(tabTransition(reordered, { type: "reorder", path: "c.md", target: "b.md", side: "after" }).tabs).toEqual(tabs);
    for (const [path, target] of [["a.md", "a.md"], ["missing", "a.md"], ["a.md", "missing"]]) {
      expect(tabTransition(state, { type: "reorder", path, target, side: "before" })).toBe(state);
    }
    expect(tabTransition(state, { type: "reorder", path: "a.md", target: "b.md", side: "before" })).toBe(state);
  });
  test("late reads cannot replace a newer selection and selecting retains session identity", () => {
    let state = tabTransition(emptyTabs, { type: "request", sequence: 1 });
    state = tabTransition(state, { type: "request", sequence: 2 });
    state = tabTransition(state, {
      type: "opened",
      sequence: 2,
      file: { path: "b.md", content: "B", revision: "b" },
    });
    const retained = state.tabs[0];
    state = tabTransition(state, {
      type: "opened",
      sequence: 1,
      file: { path: "a.md", content: "A", revision: "a" },
    });
    expect(state.active).toBe("b.md");
    expect(state.tabs).toEqual([retained]);
    state = tabTransition(state, { type: "request", sequence: 3 });
    state = tabTransition(state, {
      type: "opened",
      sequence: 3,
      file: { path: "c.md", content: "C", revision: "c" },
    });
    state = tabTransition(state, { type: "select", path: "b.md" });
    expect(state.tabs[0]).toBe(retained);
  });
  test("dirty close is refused without explicit discard and preserves other sessions", () => {
    let state = tabTransition(emptyTabs, {
      type: "opened",
      sequence: 0,
      file: { path: "note.md", content: "draft", revision: null },
    });
    state = tabTransition(state, {
      type: "dirty",
      path: "note.md",
      dirty: true,
    });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].dirty).toBe(true);
    expect(
      tabTransition(state, { type: "close", path: "note.md", discard: false }),
    ).toBe(state);
    expect(
      tabTransition(state, { type: "close", path: "note.md", discard: true })
        .tabs,
    ).toEqual([]);
  });
  test("successful rename moves a clean tab onto fresh post-rename bytes, never stale initial content", () => {
    let state = tabTransition(emptyTabs, {
      type: "opened",
      sequence: 0,
      file: { path: "notes/a.md", content: "A", revision: "ra" },
    });
    state = tabTransition(state, { type: "request", sequence: 1 });
    state = tabTransition(state, {
      type: "opened",
      sequence: 1,
      // TabFile holds INITIAL read values: the session may since have
      // saved newer bytes. The renamed action carries a fresh authoritative
      // read taken after the rename, and the reducer must install it, not
      // retain this.
      file: { path: "notes/b.md", content: "stale initial", revision: "rb-old" },
    });
    expect(state.active).toBe("notes/b.md");
    state = tabTransition(state, {
      type: "renamed",
      from: "notes/b.md",
      to: "notes/c.md",
      content: "latest saved",
      revision: "rb-new",
    });
    expect(state.tabs.map((tab) => tab.path)).toEqual(["notes/a.md", "notes/c.md"]);
    expect(state.tabs[1]).toEqual({
      path: "notes/c.md",
      content: "latest saved",
      revision: "rb-new",
      dirty: false,
    });
    expect(state.active).toBe("notes/c.md");
  });
  test("rename of a missing, dirty, draft, or colliding tab leaves state untouched", () => {
    let state = tabTransition(emptyTabs, {
      type: "opened",
      sequence: 0,
      file: { path: "notes/a.md", content: "A", revision: "ra" },
    });
    state = tabTransition(state, { type: "request", sequence: 1 });
    state = tabTransition(state, {
      type: "opened",
      sequence: 1,
      file: { path: "notes/b.md", content: "B", revision: "rb" },
    });
    state = tabTransition(state, { type: "dirty", path: "notes/a.md", dirty: true });
    // A clean draft whose buffer was never reconciled with a saved file
    // must never be relabelled onto fresh saved bytes: that would
    // silently discard the draft.
    const drafted = tabTransition(emptyTabs, {
      type: "opened",
      sequence: 0,
      file: { path: "notes/import.md", content: "imported buffer", revision: null },
    });
    expect(
      tabTransition(drafted, { type: "renamed", from: "notes/import.md", to: "notes/moved.md", content: "server bytes", revision: "r" }),
    ).toBe(drafted);
    expect(
      tabTransition(state, { type: "renamed", from: "notes/missing.md", to: "notes/z.md", content: "Z", revision: "r" }),
    ).toBe(state);
    expect(
      tabTransition(state, { type: "renamed", from: "notes/a.md", to: "notes/z.md", content: "Z", revision: "r" }),
    ).toBe(state);
    expect(
      tabTransition(state, { type: "renamed", from: "notes/b.md", to: "notes/a.md", content: "Z", revision: "r" }),
    ).toBe(state);
    expect(state.active).toBe("notes/b.md");
  });

  test("a new file that was never saved follows its rename with its text, still unsaved; saved or colliding tabs don't", () => {
    let state = tabTransition(emptyTabs, { type: "opened", sequence: 0, file: { path: "notes/untitled.md", content: "old text", revision: null } });
    state = tabTransition(state, { type: "dirty", path: "notes/untitled.md", dirty: true });
    const renamed = tabTransition(state, { type: "draft-renamed", from: "notes/untitled.md", to: "notes/ideas.md", content: "latest text" });
    expect(renamed.active).toBe("notes/ideas.md");
    expect(renamed.tabs).toEqual([{ path: "notes/ideas.md", content: "latest text", revision: null, dirty: true, generation: 1 }]);

    const saved = tabTransition(emptyTabs, { type: "opened", sequence: 0, file: { path: "a.md", content: "a", revision: "r" } });
    expect(tabTransition(saved, { type: "draft-renamed", from: "a.md", to: "b.md", content: "a" })).toBe(saved);
    const both = tabTransition(state, { type: "opened", sequence: 0, file: { path: "notes/ideas.md", content: "x", revision: "r" } });
    expect(tabTransition(both, { type: "draft-renamed", from: "notes/untitled.md", to: "notes/ideas.md", content: "y" })).toBe(both);
  });
  test("tabs follow files moved or deleted elsewhere, and the tab in front stays in front", () => {
    const tab = (path: string, dirty = false) => ({ path, content: path, revision: "r", savedContent: path, dirty });
    const read = (path: string, from: string) => ({ from, path, content: path, revision: "r2", savedContent: path });
    const state = { tabs: [tab("a.md"), tab("b.md", true), tab("c.md")], active: "b.md", sequence: 4 };
    // Moved: the tab in front goes to the new path, with its unsaved edits.
    const moved = tabTransition(state, { type: "followed", moved: [read("d.md", "b.md")], kept: [], closed: [] });
    expect([moved.tabs.map(({ path, dirty }) => [path, dirty]), moved.active]).toEqual([[["a.md", false], ["d.md", true], ["c.md", false]], "d.md"]);
    expect(moved.tabs[0]).toBe(state.tabs[0]);
    expect(moved.tabs[1].generation).toBe(1);
    // Deleted: one with unsaved edits stays as a file not saved yet, one without closes and its neighbour comes forward.
    const kept = tabTransition(state, { type: "followed", moved: [], kept: [{ path: "b.md", reopen: { path: "b.md", content: "mine", revision: null, savedContent: null } }], closed: ["a.md"] });
    expect([kept.tabs.map(({ path, revision, dirty }) => [path, revision, dirty]), kept.active]).toEqual([[["b.md", null, true], ["c.md", "r", false]], "b.md"]);
    expect(kept.tabs[0]).toMatchObject({ content: "mine", generation: 1 });
    // Or its editor goes on in place.
    const same = tabTransition(state, { type: "followed", moved: [], kept: [{ path: "b.md", reopen: null }], closed: [] });
    expect(same.tabs[1]).toEqual({ ...state.tabs[1], revision: null, savedContent: null });
    expect(tabTransition({ ...state, active: "c.md" }, { type: "followed", moved: [], kept: [], closed: ["c.md"] }).active).toBe("b.md");
    expect(tabTransition({ ...state, tabs: [tab("a.md")], active: "a.md" }, { type: "followed", moved: [], kept: [], closed: ["a.md"] })).toMatchObject({ tabs: [], active: null });
    // Two files that changed places.
    const swapped = tabTransition(state, { type: "followed", moved: [read("c.md", "b.md"), read("b.md", "c.md")], kept: [], closed: [] });
    expect([swapped.tabs.map(({ path }) => path), swapped.active]).toEqual([["a.md", "c.md", "b.md"], "c.md"]);
    // The new path is open in a tab already: that one stays, and comes forward.
    const met = tabTransition(state, { type: "followed", moved: [read("a.md", "b.md")], kept: [], closed: [] });
    expect([met.tabs.map(({ path }) => path), met.active, met.tabs[0]]).toEqual([["a.md", "c.md"], "a.md", state.tabs[0]]);
    // Nothing here was open.
    expect(tabTransition(state, { type: "followed", moved: [read("y.md", "x.md")], kept: [], closed: ["z.md"] })).toBe(state);
  });
});
