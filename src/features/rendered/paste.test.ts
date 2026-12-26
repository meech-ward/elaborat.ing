import { expect, test } from "bun:test";
import { relinked } from "./paste";

test.each([
  ["plan.mdx", "notes/a.mdx", "other/deep/b.mdx", "../../notes/plan.mdx"],
  ["../b.mdx#later", "notes/a.mdx", "other/b.mdx", "../b.mdx#later"],
  ["x/plan.mdx", "a.mdx", "x/b.mdx", "plan.mdx"],
  ["./plan.mdx", "notes/a.mdx", "b.mdx", "notes/plan.mdx"],
  ["plan.mdx", "a.mdx", "b.mdx", "plan.mdx"],
  // A heading of the note it is copied from is in another file here.
  ["#later", "notes/a b.mdx", "notes/b.mdx", "a%20b.mdx#later"],
  ["my%20plan.mdx?x=1", "my notes/a.mdx", "my notes/deep/b.mdx", "../my%20plan.mdx?x=1"],
  // From the project's root, and anywhere else, it is the same everywhere.
  ["/plan.mdx", "notes/a.mdx", "b.mdx", "/plan.mdx"],
  ["https://example.com/a", "notes/a.mdx", "b.mdx", "https://example.com/a"],
  ["mailto:ada@example.com", "notes/a.mdx", "b.mdx", "mailto:ada@example.com"],
])("the link %s in %s is, in %s, %s", (href, from, to, result) => expect(relinked(href, from, to)).toBe(result));
