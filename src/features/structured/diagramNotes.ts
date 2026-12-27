import type { Diagnostic, MergeConflict } from "./types.ts";

// What a person is told about the picture made from their code, in plain
// words and few of them. The compiler's and the merge's own messages name
// every element by its id: they are for agents (agent-preview/render.ts).

const list = new Intl.ListFormat("en");
const FEW = 5;

/** A shape as the code names it; a label or a table's row is part of its shape, and a connection is its two ends. */
function nameOf(elementId: string): string {
  const id = elementId.replace(/^d2:/, "").replace(/:(label|col:.*)$/s, "");
  return /\((.+)\)\[\d+\]$/s.exec(id)?.[1] ?? id;
}

const namesOf = (ids: readonly string[]) => [...new Set(ids.map(nameOf))];
/** "db" and "db -> api": in quotes, since a connection's name has spaces of its own. */
function listed(names: readonly string[]): string {
  const quoted = names.map((name) => `"${name}"`);
  return list.format(quoted.length > FEW + 1 ? [...quoted.slice(0, FEW), `${quoted.length - FEW} more`] : quoted);
}

/**
 * Where the canvas shows something else than the code asks for (`warning`).
 * That the code was followed (`info`) needs no words, and neither does a
 * deletion the person made.
 */
export function diagramNotes(diagnostics: readonly Diagnostic[]): string[] {
  const warnings = diagnostics.filter((entry) => entry.severity === "warning");
  const simpler = warnings.filter((entry) => entry.shape !== undefined);
  const others = [...new Set(warnings.filter((entry) => entry.shape === undefined).map((entry) => entry.message))];
  const notes: string[] = [];
  if (simpler.length > 0) {
    const names = namesOf(simpler.flatMap((entry) => entry.elementId ?? []));
    const kinds = [...new Set(simpler.map((entry) => entry.shape!.replaceAll("_", " ")))];
    notes.push(`The canvas has no ${new Intl.ListFormat("en", { type: "disjunction" }).format(kinds)} shape, so ${listed(names)} ${names.length === 1 ? "is drawn as a simpler one" : "are drawn as simpler ones"}.`);
  }
  if (others.length > 3) return [...notes, ...others.slice(0, 2), `There are ${others.length - 2} more notes like these.`];
  return [...notes, ...others];
}

/** Where what the person did on the canvas was kept, though the code says something else by now. */
export function conflictNotes(conflicts: readonly MergeConflict[]): string[] {
  const gone = namesOf(conflicts.filter((conflict) => conflict.kind === "removed-by-source").map((conflict) => conflict.elementId));
  const kept = namesOf(conflicts.filter((conflict) => conflict.kind !== "removed-by-source").map((conflict) => conflict.elementId)).filter((name) => !gone.includes(name));
  const notes: string[] = [];
  if (kept.length > 0) notes.push(`Your changes on the canvas to ${listed(kept)} were kept. The code would now draw ${kept.length === 1 ? "it" : "them"} differently.`);
  if (gone.length > 0) {
    const [are, them] = gone.length === 1 ? ["is", "it"] : ["are", "them"];
    notes.push(`${listed(gone)} ${are} no longer in the code, and ${are} still here because you changed ${them} on the canvas.`);
  }
  return notes;
}
