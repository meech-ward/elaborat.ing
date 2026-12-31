import { describe, expect, it } from "bun:test";
import { islandKeys } from "./islandKeys";

const keys = (shown: ReturnType<typeof islandKeys>) => shown.map(({ key }) => key);
const first = (...ids: string[]) => islandKeys([], ids, false);

describe("islandKeys", () => {
  it("keeps the key of each object whose source is unchanged, wherever it is now", () => {
    const shown = first("table:0", "code:0");
    expect(keys(shown)).toEqual(["table:0", "code:0"]);
    expect(keys(islandKeys(shown, ["code:0", "drawing:0", "table:0"], false))).toEqual(["code:0", "drawing:0", "table:0"]);
  });

  it("starts an object again when its source changed, unless it was typed in", () => {
    const shown = first("table:0", "code:0");
    expect(keys(islandKeys(shown, ["table:0", "code2:0"], false))).toEqual(["table:0", "code2:0"]);
    expect(keys(islandKeys(shown, ["table:0", "code2:0"], true))).toEqual(["table:0", "code:0"]);
  });

  it("keeps every object in its place while one is typed in and reads like another for a moment", () => {
    const shown = first("a:0", "b:0");
    const same = islandKeys(shown, ["b:0", "b:1"], true);
    expect(keys(same)).toEqual(["a:0", "b:0"]);
    expect(keys(islandKeys(same, ["c:0", "b:0"], true))).toEqual(["a:0", "b:0"]);
  });

  it("starts equal objects again when there are more or fewer of them", () => {
    const shown = first("a:0", "a:1");
    expect(keys(islandKeys(shown, ["a:0", "a:1", "b:0"], false))).toEqual([...keys(shown), "b:0"]);
    for (const key of keys(islandKeys(shown, ["a:0", "a:1", "a:2"], false))) expect(keys(shown)).not.toContain(key);
    for (const key of keys(islandKeys(shown, ["a:0"], false))) expect(keys(shown)).not.toContain(key);
  });

  it("never gives an object the key of another that is or was just on screen", () => {
    const typed = islandKeys(first("a:0", "b:0"), ["a2:0", "b:0"], true);
    // Undone, and with the typed one there too.
    for (const ids of [["a:0", "b:0"], ["a2:0", "a:0", "b:0"], ["a:0", "a2:0"]]) {
      const next = islandKeys(typed, ids, false);
      expect(new Set(keys(next)).size).toBe(ids.length);
      expect(keys(typed)).not.toContain(next[ids.indexOf("a:0")].key);
    }
  });

  it("goes by the objects' sources when their number changed", () => {
    const shown = first("a:0", "b:0");
    expect(keys(islandKeys(shown, ["b:0"], true))).toEqual(["b:0"]);
  });
});
