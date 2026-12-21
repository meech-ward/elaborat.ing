import { expect, test } from "bun:test";
import { pickBlock } from "./nativeBlockPicker";

const start = {
  kind: "insert-position", session: "current-session", revision: 7,
  request: "e8f46a9b-c88d-4316-97ee-309966748819", boundary: "end",
} as const;
const positions = [{ id: "start" }, { id: "end" }];
const components = ["Drawing", "Document", "Diagram"].map(name => ({ name, description: name }));
const files = ["demo.excalidraw.md", "design.excalidraw", "other.mdx", "one.md", "flow.d2", "../bad.md"];

test("sheet choices map back to parent-owned positions and files", async () => {
  const message = await pickBlock(async options => {
    expect(options.position).toBe(1);
    expect(options.count).toBe(2);
    expect(options.items.slice(-3).map(item => item.files)).toEqual([
      ["demo.excalidraw.md", "design.excalidraw"], ["other.mdx", "one.md"], ["flow.d2"],
    ]);
    return { item: options.items.findIndex(item => item.name === "Document"), position: 0, file: 1 };
  }, start, positions, components, files);
  expect(message).toEqual({
    kind: "insert-block", session: start.session, revision: 7, element: "Document", boundary: "start", path: "one.md",
  });
});

test("plain markdown offers ordinary blocks and uses the existing image flow", async () => {
  const message = await pickBlock(async options => {
    expect(options.items.map(item => item.name)).toEqual(["Paragraph", "Heading", "Bullet list", "Quote", "Divider", "Image"]);
    return { item: 5, position: 1 };
  }, start, positions, [], files);
  expect(message).toEqual({ kind: "insert-image", session: start.session, revision: 7, boundary: "end" });
  expect(await pickBlock(async () => null, start, positions, [], files)).toBeNull();
});

test("a stale boundary, malformed reply or unavailable resource never becomes an edit", async () => {
  await expect(pickBlock(async () => null, start, [], [], files)).rejects.toThrow("position");
  for (const value of [
    { item: 0, position: -1 }, { item: 0, position: 2 }, { item: 1.5, position: 1 },
    { item: 9, position: 0 }, { item: 0, position: 0, file: 0 }, { item: 0, position: 0, path: "one.md" },
    { item: 6, position: 0 }, { item: 6, position: 0, file: 2 },
  ]) {
    await expect(pickBlock(async () => value, start, positions, components, files)).rejects.toThrow("block");
  }
});
