import { expect, test } from "bun:test";
import type { ConflictWith } from "@/features/project-storage/fileStore";
import { choiceWords, conflictChoices, conflictWords, documentConflict, missingWords } from "./conflictWords";
import type { WorkspaceFileRef } from "./workspaceStore";

const file = (path: string, conflictWith?: ConflictWith): WorkspaceFileRef =>
  ({ path, localId: path, revision: "1", draft: false, unsynced: false, conflict: Boolean(conflictWith), ...(conflictWith ? { conflictWith } : {}) }) as WorkspaceFileRef;

test("a document's conflict is that of its files, a taken name first", () => {
  const files = [file("flow.d2"), file("flow.excalidraw", "nothing"), file("flow.d2.json", "same"), file("a.md", "version"), file("b.md")];
  expect(documentConflict(files, "a.md")).toEqual({ with: "version", beside: false });
  expect(documentConflict(files, "b.md")).toBeNull();
  expect(documentConflict(files, "flow.d2")).toEqual({ with: "nothing", beside: true, file: "flow.excalidraw" });
  expect(documentConflict([file("flow.d2", "version"), file("flow.excalidraw", "path")], "flow.d2")).toEqual({ with: "path", beside: true, file: "flow.excalidraw" });
  expect(documentConflict([file("flow.d2", "path"), file("flow.excalidraw", "path")], "flow.d2")).toEqual({ with: "path", beside: false });
  // The code's own conflict is what the choice is about, not one of the files beside it.
  expect(documentConflict([file("flow.d2", "nothing"), file("flow.excalidraw", "created")], "flow.d2")).toEqual({ with: "nothing", beside: false });
  // A drawing is not part of a diagram it is listed without.
  expect(documentConflict([file("flow.excalidraw", "version")], "flow.excalidraw")).toEqual({ with: "version", beside: false });
});

test("only a name taken on the server leaves one choice", () => {
  for (const kind of ["version", "same", "created", "nothing", "moved", "gone"] as const) expect(conflictChoices({ with: kind, beside: false })).toEqual(["mine", "theirs", "both"]);
  expect(conflictChoices({ with: "path", beside: false })).toEqual(["both"]);
});

test("the words fit what happened, in plain language", () => {
  const words = (kind: ConflictWith, beside = false) => conflictWords("flow.d2", "diagram", { with: kind, beside, ...(beside ? { file: "flow.excalidraw" } : {}), ...(kind === "moved" ? { movedTo: beside ? "plan.excalidraw" : "plan.d2" } : {}) });
  expect(words("version")).toBe("flow.d2 was changed on another device too, so its sync stopped. Choose which version to keep. The other one stays in the project as a copy of this diagram.");
  expect(words("nothing")).toContain("flow.d2 was deleted on another device and changed here");
  expect(words("nothing", true)).toContain("The canvas or layout of flow.d2 was deleted");
  // Which came first is not known.
  expect(words("nothing")).not.toContain("after");
  expect(words("moved")).toContain("flow.d2 was renamed or moved to plan.d2 on another device");
  expect(words("moved")).not.toContain("deleted");
  expect(words("moved", true)).toContain("Keep mine keeps your version as flow.excalidraw, beside plan.excalidraw.");
  expect(words("gone")).toContain("was deleted, renamed or moved on another device");
  expect(words("path")).toContain("another file or folder with the name of flow.d2");
  // The project has no flow.d2 then, so the words name the file that has the taken name.
  expect(words("path", true)).toContain("kept in flow.excalidraw, and the project already has another file or folder with that name");
  expect(words("path", true)).not.toContain("the name of flow.d2");
  expect(words("created", true)).toContain("the name of this diagram's canvas or layout");
  expect(words("same")).not.toContain("copy");
  for (const kind of ["version", "same", "created", "nothing", "moved", "gone", "path"] as const) for (const beside of [false, true]) expect(words(kind, beside)).not.toContain("\u2014");
});

test("Compare says what became of the server's version", () => {
  expect(missingWords("a.md", { with: "nothing", beside: false })).toBe("a.md was deleted on another device. Your version is still on this device.");
  expect(missingWords("a.md", { with: "moved", beside: false, movedTo: "plans.md" })).toBe("On another device, a.md was renamed or moved to plans.md. Your version is still on this device.");
  expect(missingWords("a.md", { with: "gone", beside: false })).not.toContain("deleted");
});

test("after a choice, the words say where the other version is", () => {
  expect(choiceWords("mine", { retainedPaths: ["a (other copy).md"] })).toBe("Keeping your version. The other version is in a (other copy).md.");
  expect(choiceWords("mine", { retainedPaths: [], inHistory: true })).toContain("the other version is in this file's version history");
  expect(choiceWords("mine", { retainedPaths: [] })).toBe("Keeping your version.");
  expect(choiceWords("both", { retainedPaths: ["a (my copy).md"] })).toBe("Took the other version. Your version is in a (my copy).md.");
  expect(choiceWords("both", { retainedPaths: [], nowAt: "a.md" })).toBe("Your file is a.md now, its name on the server.");
  expect(choiceWords("theirs", undefined)).toBe("Took the other version.");
});
