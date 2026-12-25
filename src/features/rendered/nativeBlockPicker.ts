import * as z from "zod/mini";
import type { ChildMessage } from "./protocol";
import { blockFiles, ordinary } from "./blockOptions";
import type { BlockBoundary } from "./blocks";
import type { AuthoringBlock } from "../document/structural";

type Component = { name: string; description: string };
type Item = { name: string; description?: string; files?: string[] };
type BlockText = Pick<AuthoringBlock, "after" | "value">;
type Options = { items: Item[]; count: number; position: number; labels: Record<number, string> };
type Position = Extract<ChildMessage, { kind: "insert-position" }>;
export type BlockRequest = {
  port: MessagePort;
  request: string;
  pick(options: Options): Promise<unknown>;
};

const index = z.int().check(z.nonnegative());
const selection = z.strictObject({ item: index, position: index, file: z.optional(index) });

// Parser-owned text only. Keep the payload bounded even for a book, and
// prefer the first line when multiple list items share an insertion point.
function positionLabels(boundaries: readonly BlockBoundary[], blocks: readonly BlockText[], position: number) {
  const first = Math.max(1, Math.min(position - 256, boundaries.length - 512));
  const indices = new Map(boundaries.slice(first, first + 512).map(({ offset }, i) => [offset, first + i]));
  const labels: Record<number, string> = {};
  for (const { after, value } of blocks) {
    const index = indices.get(after);
    if (index === undefined || labels[index] || !value) continue;
    const sample = Array.from(value.slice(0, 160).replace(/\s+/g, " ").trim());
    if (sample.length) {
      labels[index] = sample.slice(0, 48).join("").trimEnd() + (sample.length > 48 || value.length > 160 ? "…" : "");
    }
  }
  return labels;
}

/** The preview supplies only an initial position. The native sheet receives
 * display values, and can only choose indices in the original inventory. */
export async function pickBlock(
  pick: BlockRequest["pick"],
  start: Position,
  boundaries: readonly BlockBoundary[],
  components: readonly Component[],
  paths: readonly string[],
  blocks: readonly BlockText[] = [],
) {
  const position = boundaries.findIndex(entry => entry.id === start.boundary);
  if (position < 0) throw new Error("Choose a current block position.");
  const items: Item[] = ordinary.map(name => ({ name }));
  for (const { name, description } of components) {
    const files = blockFiles(name, paths);
    items.push(files ? { name, description, files } : { name, description });
  }
  const reply = await pick({ items, count: boundaries.length, position, labels: positionLabels(boundaries, blocks, position) });
  if (reply == null) return null;
  const result = selection.safeParse(reply);
  if (result.success) {
    const { item, position, file } = result.data;
    const entry = items[item];
    const boundary = boundaries[position]?.id;
    const path = file === undefined ? undefined : entry?.files?.[file];
    if (entry && boundary && (entry.files ? path !== undefined : file === undefined)) {
      const base = { session: start.session, revision: start.revision, boundary };
      if (entry.name === "Image") return { ...base, kind: "insert-image" } as const;
      return { ...base, kind: "insert-block", element: entry.name, path } as const;
    }
  }
  throw new Error("Choose a block and position from the current note.");
}
