import type { Diagnostic, MergeConflict } from "./types.ts";

// What a person is told about the picture made from their code, in plain
// words and few of them. The compiler's and the merge's own messages name
// every element by its id: they are for agents (agent-preview/render.ts).

const list = new Intl.ListFormat("en");
const FEW = 5;

const partOf = (elementId: string) => /^(.*?):(?:(label)|col:(.*))$/s.exec(elementId);
/**
 * A shape as the code names it; a label or a table's row is part of its shape,
 * a connection is its two ends, and the line under an actor of a sequence
 * diagram (`alice -- `) is the actor's.
 */
function nameOf(elementId: string): string {
  const id = (partOf(elementId)?.[1] ?? elementId).replace(/^d2:/, "");
  const name = (/\((.+)\)\[\d+\]$/s.exec(id)?.[1] ?? id).replace(/ -- $/, "");
  // D2 puts what it would not take bare in quotes of its own.
  return name.replace(/"((?:[^"\\]|\\.)*)"/gs, "$1");
}

const namesOf = (ids: readonly string[]) => [...new Set(ids.map(nameOf))];
/** "db" and "db -> api": in quotes, since a connection's name has spaces of its own. */
const quoted = (name: string) => `"${name}"`;
const listed = (all: readonly string[]) => list.format(all.length > FEW + 1 ? [...all.slice(0, FEW), `${all.length - FEW} more`] : all);

/** What the code dropped: shapes and connections, and by name a label or a row of one that is still there. */
function dropped(ids: readonly string[]): string[] {
  const whole = new Set(ids.filter((id) => !partOf(id)).map(nameOf));
  const parts = ids.flatMap((id) => {
    const part = partOf(id);
    if (!part || whole.has(nameOf(id))) return [];
    return [part[2] ? `the label of ${quoted(nameOf(id))}` : `${quoted(part[3])} in ${quoted(nameOf(id))}`];
  });
  return [...[...whole].map(quoted), ...parts];
}

/**
 * Where the canvas shows something else than the code asks for (`warning`).
 * That the code was followed (`info`) needs no words, and neither does a
 * deletion the person made, until the code asks for something new of what they
 * deleted. Somebody who can only look has no layout to reset.
 */
export function diagramNotes(diagnostics: readonly Diagnostic[], canReset = true): string[] {
  const all = diagnostics.filter((entry) => entry.severity === "warning");
  const deleted = dropped([...new Set(all.filter((entry) => entry.code === "merge/kept-deletion").map((entry) => entry.elementId!))]);
  const warnings = all.filter((entry) => entry.code !== "merge/kept-deletion");
  const simpler = warnings.filter((entry) => entry.shape !== undefined);
  const others = [...new Set(warnings.filter((entry) => entry.shape === undefined).map((entry) => entry.message))];
  const notes: string[] = [];
  if (simpler.length > 0) {
    const names = namesOf(simpler.flatMap((entry) => entry.elementId ?? []));
    const kinds = [...new Set(simpler.map((entry) => entry.shape!.replaceAll("_", " ")))];
    notes.push(`The canvas has no ${new Intl.ListFormat("en", { type: "disjunction" }).format(kinds)} shape, so ${listed(names.map(quoted))} ${names.length === 1 ? "is drawn as a simpler one" : "are drawn as simpler ones"}.`);
  }
  if (deleted.length > 0) {
    const [was, is] = deleted.length === 1 ? ["it was", "is"] : ["they were", "are"];
    notes.push(`The code changed ${listed(deleted)}, but ${was} deleted on the canvas and ${is} not drawn.${canReset ? " Reset layout draws everything from the code again." : ""}`);
  }
  if (others.length > 3) return [...notes, ...others.slice(0, 2), `There are ${others.length - 2} more notes like these.`];
  return [...notes, ...others];
}

/** In how many shapes and connections the person's version was kept: a label is part of its shape. */
export const keptPlaces = (conflicts: readonly MergeConflict[]) => namesOf(conflicts.map((conflict) => conflict.elementId)).length;

/** Where what the person did on the canvas was kept, though the code says something else by now. */
export function conflictNotes(conflicts: readonly MergeConflict[]): string[] {
  const gone = dropped(conflicts.filter((conflict) => conflict.kind === "removed-by-source").map((conflict) => conflict.elementId));
  const kept = namesOf(conflicts.filter((conflict) => conflict.kind !== "removed-by-source").map((conflict) => conflict.elementId)).map(quoted).filter((name) => !gone.includes(name));
  const notes: string[] = [];
  if (kept.length > 0) notes.push(`Your changes on the canvas to ${listed(kept)} were kept. The code would now draw ${kept.length === 1 ? "it" : "them"} differently.`);
  if (gone.length > 0) {
    const [are, them] = gone.length === 1 ? ["is", "it"] : ["are", "them"];
    const all = listed(gone);
    notes.push(`${all[0].toUpperCase()}${all.slice(1)} ${are} no longer in the code, and ${are} still here because you changed ${them} on the canvas. You can delete ${them}.`);
  }
  return notes;
}
