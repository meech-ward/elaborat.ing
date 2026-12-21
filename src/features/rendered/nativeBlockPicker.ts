import * as z from "zod/mini";
import type { ChildMessage } from "./protocol";
import { blockFiles, ordinary } from "./blockOptions";

type Component = { name: string; description: string };
type Item = { name: string; description?: string; files?: string[] };
type Options = { items: Item[]; count: number; position: number };
type Position = Extract<ChildMessage, { kind: "insert-position" }>;
export type BlockRequest = {
  port: MessagePort;
  request: string;
  pick(options: Options): Promise<unknown>;
};

const index = z.int().check(z.nonnegative());
const selection = z.strictObject({ item: index, position: index, file: z.optional(index) });

/** The preview supplies only an initial position. The native sheet receives
 * display values, and can only choose indices in the original inventory. */
export async function pickBlock(
  pick: BlockRequest["pick"],
  start: Position,
  boundaries: readonly { id: string }[],
  components: readonly Component[],
  paths: readonly string[],
) {
  const position = boundaries.findIndex(entry => entry.id === start.boundary);
  if (position < 0) throw new Error("Choose a current block position.");
  const items: Item[] = ordinary.map(name => ({ name }));
  for (const { name, description } of components) {
    const files = blockFiles(name, paths);
    items.push(files ? { name, description, files } : { name, description });
  }
  const reply = await pick({ items, count: boundaries.length, position });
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
