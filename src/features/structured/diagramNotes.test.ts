import { describe, expect, test } from "bun:test";
import { conflictNotes, diagramNotes, keptPlaces } from "./diagramNotes.ts";
import { emitNativeScene } from "./emitter.ts";
import { mergeRegeneration, recordForElement } from "./merge.ts";
import type { D2Diagram, GeneratedBaseline, MergeConflict } from "./types.ts";

const diagram = (types: Record<string, string>, connections: [string, string][] = []): D2Diagram => ({
  shapes: Object.entries(types).map(([id, type], index) => ({ id, type, pos: { x: index * 200, y: 0 }, width: 100, height: 60 })),
  connections: connections.map(([src, dst]) => ({ id: `(${src} -> ${dst})[0]`, src, dst, route: [{ x: 0, y: 0 }, { x: 90, y: 0 }] })),
});
const generated = (source: D2Diagram) => {
  const { elements } = emitNativeScene(source);
  const baseline: GeneratedBaseline = { language: "d2", sourceHash: "", elements: Object.fromEntries(elements.map((element) => [element.id, recordForElement(element)])) };
  return { elements, baseline };
};
/** What a person sees after the code changed from one diagram to another, having changed these on the canvas. */
function after(before: D2Diagram, now: D2Diagram, moved: Record<string, object> = {}) {
  const old = generated(before), fresh = generated(now);
  return mergeRegeneration({
    baseline: old.baseline,
    currentScene: { elements: old.elements.map((element) => ({ ...element, ...moved[element.id] })) },
    freshScene: { elements: fresh.elements },
    freshBaseline: fresh.baseline,
  });
}
const conflict = (elementId: string, kind: MergeConflict["kind"] = "moved"): MergeConflict => ({ elementId, kind, message: "" });

describe("what a diagram says about itself", () => {
  test("new code in place of the old says nothing about shapes nobody touched", () => {
    const { diagnostics, conflicts, scene } = after(diagram({ start: "rectangle", check: "diamond" }, [["start", "check"]]), diagram({ first: "rectangle", second: "rectangle" }));
    expect(scene.elements.map((element) => element.id).filter((id) => !id.endsWith(":label"))).toEqual(["d2:first", "d2:second"]);
    // The merge itself still says so, for agents.
    expect(diagnostics.map((entry) => entry.code)).toEqual(Array(3).fill("merge/removed-by-source"));
    expect(diagramNotes(diagnostics)).toEqual([]);
    expect(conflictNotes(conflicts)).toEqual([]);
  });

  test("nor about a shape the person deleted, or a table's rows", () => {
    const same = diagram({ start: "rectangle", users: "sql_table" });
    const { diagnostics } = after(same, same, { "d2:start": { isDeleted: true } });
    expect(diagnostics.some((entry) => entry.code === "merge/kept-deletion")).toBe(true);
    expect(diagramNotes([...diagnostics, ...emitNativeScene(same).diagnostics])).toEqual([]);
  });

  test("until the code asks for something new of what they deleted", () => {
    const labelled = (start: string, line: string) => {
      const made = diagram({ start: "rectangle", check: "rectangle", users: "sql_table" }, [["start", "check"]]);
      made.shapes![0].label = start;
      made.connections![0].label = line;
      return made;
    };
    const gone = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, { isDeleted: true }]));
    const notes = (now: D2Diagram, deleted: Record<string, object>) => diagramNotes(after(labelled("Start", "goes"), now, deleted).diagnostics.filter((entry) => entry.code === "merge/kept-deletion"));
    const shape = gone("d2:start", "d2:start:label"), arrow = gone("d2:(start -> check)[0]", "d2:(start -> check)[0]:label");
    expect(notes(labelled("Start", "went"), shape)).toEqual([]);
    expect(notes(labelled("Begin", "goes"), shape)).toEqual(['The code changed "start", but it was deleted on the canvas and is not drawn. Reset layout draws everything from the code again.']);
    expect(notes(labelled("Begin", "went"), { ...shape, ...arrow })).toEqual(['The code changed "start" and "start -> check", but they were deleted on the canvas and are not drawn. Reset layout draws everything from the code again.']);
    // Only the words of the arrow were deleted.
    expect(notes(labelled("Start", "went"), gone("d2:(start -> check)[0]:label"))[0]).toStartWith('The code changed the label of "start -> check", but it was deleted');
    // Another place for it, because of a shape beside it, is nothing new.
    const wider = labelled("Start", "goes");
    wider.shapes![0].pos.x = 40;
    expect(notes(wider, shape)).toEqual([]);
  });

  test("shapes the canvas does not have are one sentence, however many there are", () => {
    expect(diagramNotes(emitNativeScene(diagram({ db: "cylinder" })).diagnostics)).toEqual(['The canvas has no cylinder shape, so "db" is drawn as a simpler one.']);
    expect(diagramNotes(emitNativeScene(diagram({ db: "cylinder", ana: "person", old: "stored_data" })).diagnostics)).toEqual([
      'The canvas has no cylinder, person, or stored data shape, so "db", "ana", and "old" are drawn as simpler ones.',
    ]);
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`db${index + 1}`, "cylinder"]));
    expect(diagramNotes(emitNativeScene(diagram(many)).diagnostics)).toEqual(['The canvas has no cylinder shape, so "db1", "db2", "db3", "db4", "db5", and 4 more are drawn as simpler ones.']);
  });

  test("other warnings show once each, and only a few of them", () => {
    const warning = (message: string) => ({ severity: "warning" as const, code: "emit/any", message });
    expect(diagramNotes([warning("One."), warning("One."), warning("Two."), warning("Three.")])).toEqual(["One.", "Two.", "Three."]);
    expect(diagramNotes(Array.from({ length: 40 }, (_, index) => warning(`Note ${index + 1}.`)))).toEqual(["Note 1.", "Note 2.", "There are 38 more notes like these."]);
  });

  test("a curved connection is drawn as it is, with nothing to say", () => {
    const curved = diagram({ a: "rectangle", b: "rectangle" });
    curved.connections = [{ id: "(a -> b)[0]", src: "a", dst: "b", isCurve: true, route: [{ x: 0, y: 0 }, { x: 40, y: 60 }, { x: 80, y: 10 }, { x: 120, y: 70 }] }];
    const { diagnostics } = emitNativeScene(curved);
    expect(diagnostics.map((entry) => entry.code)).toContain("emit/non-elbow-route");
    expect(diagramNotes(diagnostics)).toEqual([]);
  });

  test("what the person changed is named as the code names it, once for a shape, its label and its rows", () => {
    const kept = [conflict("d2:check"), conflict("d2:check:label", "edited"), conflict("d2:users:col:id"), conflict("d2:infra.(web -> worker)[0]")];
    expect(keptPlaces(kept)).toBe(3);
    expect(conflictNotes(kept)).toEqual([
      'Your changes on the canvas to "check", "users", and "web -> worker" were kept. The code would now draw them differently.',
    ]);
    const { conflicts } = after(diagram({ start: "rectangle", check: "diamond" }), diagram({ start: "rectangle" }), { "d2:check": { x: 900 } });
    expect(conflictNotes(conflicts)).toEqual(['"check" is no longer in the code, and is still here because you changed it on the canvas. You can delete it.']);
  });

  test("a shape is not said to have left the code when only its label or a row of it did", () => {
    const gone = (...ids: string[]) => conflictNotes(ids.map((id) => conflict(id, "removed-by-source")));
    expect(gone("d2:(one -> two)[0]:label")).toEqual(['The label of "one -> two" is no longer in the code, and is still here because you changed it on the canvas. You can delete it.']);
    expect(gone("d2:users:col:email")).toEqual(['"email" in "users" is no longer in the code, and is still here because you changed it on the canvas. You can delete it.']);
    expect(gone("d2:users:col:email", "d2:check", "d2:check:label", "d2:(a -> check)[0]")).toEqual([
      '"check", "a -> check", and "email" in "users" are no longer in the code, and are still here because you changed them on the canvas. You can delete them.',
    ]);
    expect(conflictNotes([conflict("d2:users"), conflict("d2:users:col:email", "removed-by-source")])[0]).toBe('Your changes on the canvas to "users" were kept. The code would now draw it differently.');
  });

  test("nor to be still here when the person deleted it on the canvas", () => {
    const before = diagram({ start: "rectangle", check: "diamond" }, [["start", "check"]]);
    const { conflicts, diagnostics, scene } = after(before, diagram({ start: "rectangle" }), { "d2:check": { isDeleted: true }, "d2:(start -> check)[0]": { isDeleted: true } });
    expect(conflicts).toEqual([]);
    expect(diagramNotes(diagnostics)).toEqual([]);
    expect(scene.elements.filter((element) => !element.isDeleted).map((element) => element.id)).not.toContain("d2:check");
  });

  test("names are without the quotes D2 puts around them", () => {
    expect(conflictNotes([conflict('d2:"the user\'s"'), conflict('d2:box."Übersicht & mehr"')])).toEqual([
      'Your changes on the canvas to "the user\'s" and "box.Übersicht & mehr" were kept. The code would now draw them differently.',
    ]);
  });

  test("the lines under a sequence diagram's actors, and a table without rows, are as they should be", () => {
    const sequence = diagram({ alice: "rectangle", bob: "rectangle" }, [["alice", "bob"]]);
    sequence.connections!.push({ id: "(alice -- )[0]", src: "alice", dst: "alice-lifeline-end-3851299086", route: [{ x: 50, y: 60 }, { x: 50, y: 400 }] });
    const { elements, diagnostics } = emitNativeScene(sequence);
    expect(elements.map((element) => element.id)).toContain("d2:(alice -- )[0]");
    expect(diagramNotes(diagnostics)).toEqual([]);
    expect(conflictNotes([conflict("d2:(alice -- )[0]")])).toEqual(['Your changes on the canvas to "alice" were kept. The code would now draw it differently.']);
    const flat = diagram({ users: "sql_table" });
    flat.shapes![0].height = 20;
    expect(diagramNotes(emitNativeScene(flat).diagnostics)).toEqual([]);
    // What ends in nothing without D2 meaning it to is still said.
    expect(diagramNotes(emitNativeScene(diagram({ a: "rectangle" }, [["a", "nowhere"]])).diagnostics)).toEqual(['The connection "(a -> nowhere)[0]" is not attached to nowhere, which is not in the diagram.']);
  });
});
