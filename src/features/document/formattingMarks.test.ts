import { expect, test } from "bun:test";
import { formattingAt, hasFormatting, opensFormatting } from "./formattingMarks";

test("an underscore inside a word is one of its letters, and marks in an address are its own", () => {
  for (const text of ["MY_ENV_VAR", "my_config_file.ts", "a__b__c", "https://example.com/a_b_c", "see www.example.com/*a*b", "_private_name", "5_6_7", "a_b_ c", "2 * 3 * 4", "\\*a\\*", "**", "``"])
    expect(hasFormatting(text), text).toBe(false);
  for (const text of ["_soft_", "**bold**", "a**b**c", "`x_y`", "~~old~~", "(_so_)", "say __it__.", "https://example.com and _so_"])
    expect(hasFormatting(text), text).toBe(true);
});

test("the formatting at a place is its mark and where it closes", () => {
  expect(formattingAt("a **b** c", 2)).toEqual({ mark: "**", end: 5 });
  expect(formattingAt("_a_b_", 0)).toEqual({ mark: "_", end: 4 });
  expect(formattingAt("a **b** c", 0)).toBeNull();
  expect(opensFormatting("a_", 1, "_")).toBe(false);
  expect(opensFormatting("a*", 1, "*")).toBe(true);
  expect(opensFormatting("https://e.com/`", 14, "`")).toBe(true);
});
