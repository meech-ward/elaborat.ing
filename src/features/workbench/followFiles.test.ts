import { describe, expect, test } from "bun:test";
import { followNotice, followPlan } from "./followFiles";

const file = (path: string, localId: string, revision: string | null = "r") => ({ path, localId, revision });

describe("where open files are now", () => {
  test("a moved file is found by its identity, saved or not", () => {
    const known = new Map<string, string>();
    const open = [{ path: "plan.md", saved: true }, { path: "other.md", saved: true }];
    expect(followPlan(open, known, [file("plan.md", "1"), file("other.md", "2")])).toEqual({ moved: [], gone: [] });
    expect(followPlan(open, known, [file("roadmap.md", "1"), file("other.md", "2")])).toEqual({ moved: [{ from: "plan.md", to: "roadmap.md" }], gone: [] });
    // Typing at the old path left a draft there with an identity of its own.
    expect(followPlan(open, known, [file("roadmap.md", "1"), file("plan.md", "3", null), file("other.md", "2")]).moved).toEqual([{ from: "plan.md", to: "roadmap.md" }]);
  });
  test("two files that change places both follow", () => {
    const known = new Map<string, string>();
    const open = [{ path: "a.md", saved: true }, { path: "b.md", saved: true }];
    followPlan(open, known, [file("a.md", "1"), file("b.md", "2")]);
    expect(followPlan(open, known, [file("a.md", "2"), file("b.md", "1")]).moved).toEqual([{ from: "a.md", to: "b.md" }, { from: "b.md", to: "a.md" }]);
  });
  test("a deleted file is gone, with or without the edits kept here", () => {
    const known = new Map<string, string>();
    const open = [{ path: "plan.md", saved: true }];
    followPlan(open, known, [file("plan.md", "1")]);
    expect(followPlan(open, known, []).gone).toEqual(["plan.md"]);
    expect(followPlan(open, known, [file("plan.md", "1", null)]).gone).toEqual(["plan.md"]);
    expect(followPlan(open, known, [file("plan.md", "9", null)]).gone).toEqual(["plan.md"]);
  });
  test("a file replaced at its path, one never saved and one not listed yet stay", () => {
    const known = new Map<string, string>();
    const open = [{ path: "plan.md", saved: true }];
    followPlan(open, known, [file("plan.md", "1")]);
    expect(followPlan(open, known, [file("plan.md", "2")])).toEqual({ moved: [], gone: [] });
    expect(known.get("plan.md")).toBe("2");
    expect(followPlan([{ path: "new.md", saved: false }], known, [])).toEqual({ moved: [], gone: [] });
    expect(followPlan([{ path: "late.md", saved: true }], known, [])).toEqual({ moved: [], gone: [] });
    expect(known.has("plan.md")).toBe(false);
  });
  test("the notice names what happened to unsaved edits", () => {
    expect(followNotice({ moved: [{ from: "a.md", to: "b.md" }], gone: [] }, new Set())).toBe("a.md was moved to b.md.");
    expect(followNotice({ moved: [{ from: "a.md", to: "b.md" }], gone: [] }, new Set(["a.md"]))).toBe("a.md was moved to b.md. Your unsaved edits moved with it.");
    expect(followNotice({ moved: [], gone: ["a.md"] }, new Set(["a.md"]))).toBe("a.md was deleted. Your unsaved edits are kept here. Save to create it again.");
    // Another tab had the new path already, so the edits stayed under the old one.
    expect(followNotice({ moved: [], gone: [] }, new Set(["a.md"]), [{ from: "a.md", to: "b.md" }])).toBe("a.md was moved to b.md. Your unsaved edits are kept here. Save to create a.md again.");
    expect(followNotice({ moved: [], gone: [] }, new Set())).toBeNull();
  });
});
