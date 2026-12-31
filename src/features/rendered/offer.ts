/**
 * An offer: newer text (`incoming.ts`) made ready for the rendered view that
 * shows older text. The page projects it, and the frame takes it in place of
 * its document once nothing of its own is under way (`fluid.over` in
 * protocol.ts). These say where things are in both texts.
 */
import type { TextChange } from "../../../shared/text-merge";
import { insertionRank } from "../../../shared/text-merge";
import type { FluidProjection } from "./fluidProjection";
import { MAX_OFFER_CHANGES } from "./protocol";
import type { SourcePatch } from "./types";

/** A change's range in the document on screen, and in the one that takes its place. */
export type Moved = [from: number, to: number, newFrom: number, newTo: number];

/** `changes` of `text` as no more than `most`: the closest ones are joined, with the text between them. */
export function fewerChanges(text: string, changes: readonly TextChange[], most = MAX_OFFER_CHANGES): readonly TextChange[] {
  if (changes.length <= most) return changes;
  const gaps = changes.slice(1).map((change, index) => ({ index: index + 1, size: change.from - changes[index].to }));
  const joined = new Set(
    gaps
      .sort((a, b) => a.size - b.size || a.index - b.index)
      .slice(0, changes.length - most)
      .map(({ index }) => index),
  );
  const result: TextChange[] = [];
  changes.forEach((change, index) => {
    const last = joined.has(index) ? result.pop() : undefined;
    result.push(last ? { from: last.from, to: change.to, insert: last.insert + text.slice(last.to, change.from) + change.insert } : change);
  });
  return result;
}

type Place = { position: number; exact: boolean };

/** The text of the document nearest each of `offsets` in its source, and whether it is right there. */
export function placesOf(projection: Pick<FluidProjection, "mapping">, offsets: readonly number[]): (Place | null)[] {
  const { leaves } = projection.mapping;
  return offsets.map((offset) => {
    let nearest: (typeof leaves)[number] | undefined;
    let distance = Infinity;
    for (const leaf of leaves) {
      const away = Math.max(leaf.from - offset, offset - leaf.to, 0);
      if (away >= distance) continue;
      distance = away;
      nearest = leaf;
      if (!away) break;
    }
    if (!nearest) return null;
    let place: { away: number; position: number } | null = null;
    nearest.boundaries.forEach((boundary, index) => {
      if (boundary === null) return;
      const away = Math.abs(boundary - offset);
      if (!place || away < place.away) place = { away, position: nearest!.pos + index };
    });
    const found = place as { away: number; position: number } | null;
    return found && { position: found.position, exact: found.away === 0 };
  });
}

/**
 * Where each change is in both documents, for a caret in a paragraph it
 * changed. Whole lines added above a line are left out: the line, and a caret
 * at its start, is found by what it says.
 */
export function movedPlaces(
  base: Pick<FluidProjection, "mapping" | "text">,
  next: Pick<FluidProjection, "mapping">,
  changes: readonly TextChange[],
): Moved[] {
  let shift = 0;
  const kept: { from: number; to: number; newFrom: number; newTo: number }[] = [];
  for (const { from, to, insert } of changes) {
    const newFrom = from + shift;
    shift += insert.length - (to - from);
    const lineStart = from === 0 || base.text[from - 1] === "\n";
    if (from === to && lineStart && insertionRank(insert, true) === 0) continue;
    kept.push({ from, to, newFrom, newTo: newFrom + insert.length });
  }
  const before = placesOf(base, kept.flatMap(({ from, to }) => [from, to]));
  const after = placesOf(next, kept.flatMap(({ newFrom, newTo }) => [newFrom, newTo]));
  return kept.flatMap((_, index): Moved[] => {
    const [from, to] = [before[index * 2], before[index * 2 + 1]];
    let [newFrom, newTo] = [after[index * 2], after[index * 2 + 1]];
    if (!from || !to || !newFrom || !newTo) return [];
    // One end is in the marks of a heading or a list, which the document does not show: the other says where the text is.
    if (!newFrom.exact && newTo.exact) newFrom = newTo;
    else if (!newTo.exact && newFrom.exact) newTo = newFrom;
    return [[from.position, Math.max(from.position, to.position), newFrom.position, Math.max(newFrom.position, newTo.position)]];
  });
}

/**
 * What in an MDX note may be code: its imports and exports, and everything
 * between braces. While it stays the same, newer text runs what the text
 * before it ran. More than there is counts too (a brace in a code block): the
 * newer text then waits for an environment of its own.
 */
export function codeOf(text: string): string {
  const imports = text.match(/^\uFEFF?[ \t]{0,3}(?:import|export)\b[^]*?(?=\r?\n[ \t]*(?:\r?\n|$)|$(?![^]))/gm) ?? [];
  let depth = 0;
  let inBraces = "";
  for (const [part] of text.matchAll(/[{}]|[^{}]+/g)) {
    if (part === "{") depth++;
    if (depth) inBraces += part;
    if (part === "}" && depth) depth--;
  }
  return JSON.stringify([imports, inBraces]);
}

/** A patch made for the text before `changes`, for the one after them. Null when they changed what it is about. */
export function followPatch(patch: SourcePatch, changes: readonly TextChange[]): SourcePatch | null {
  let shift = 0;
  for (const { from, to, insert } of changes) {
    if (to <= patch.from) shift += insert.length - (to - from);
    else if (from < patch.to) return null;
    else break;
  }
  return { ...patch, from: patch.from + shift, to: patch.to + shift };
}
