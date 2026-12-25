import { expect, test } from "bun:test";
import { matching } from "./matching";

test("names that start with the typed text come first, then folders and file names that do, then the rest", () => {
  expect(matching(["DataTab", "Tabs", "Tab"], "tab")).toEqual(["Tab", "Tabs", "DataTab"]);
  expect(matching(["old/floor-plan.d2", "work/plan.d2", "Plan.d2", "plans/a.d2", "map.d2"], "plan")).toEqual([
    "Plan.d2", "plans/a.d2", "work/plan.d2", "old/floor-plan.d2",
  ]);
  expect(matching(["b", "a"], "")).toEqual(["a", "b"]);
  expect(matching(["a"], "z")).toEqual([]);
});
