import type { ConflictWith } from "@/features/project-storage/fileStore";
import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import { documentFiles } from "./fileStatus";
import type { WorkspaceFileRef } from "./workspaceStore";

/** What an open document's sync conflict is with. `beside`: only a diagram's canvas or layout is in conflict, not its code. */
export interface DocumentConflict {
  with: ConflictWith;
  beside: boolean;
}

// A diagram's files can differ in what they met. The first of these says what the choice is about.
const FIRST: ConflictWith[] = ["path", "version", "created", "nothing", "same"];

/** The conflict of the document one tab stands for, or null. */
export function documentConflict(files: readonly WorkspaceFileRef[], path: string): DocumentConflict | null {
  const conflicted = documentFiles(files, path).filter((file) => file.conflict);
  if (conflicted.length === 0) return null;
  const found = new Set(conflicted.map((file) => file.conflictWith ?? "version"));
  return { with: FIRST.find((kind) => found.has(kind))!, beside: conflicted.every((file) => file.path !== path) };
}

/** What the conflict banner says of a file (`noun`: "file", "image", "drawing" or "diagram"). */
export function conflictWords(name: string, noun: string, conflict: DocumentConflict): string {
  const choose = `Choose which version to keep. The other one stays in the project as a copy of this ${noun}.`;
  switch (conflict.with) {
    case "path":
      return `The project already has another file or folder with the name of ${name}, or of a folder it is in, so this ${noun} can't sync under that name. Keep both keeps it under another name.`;
    case "created":
      return conflict.beside
        ? `Another device made a file with the name of this ${noun}'s canvas or layout, so its sync stopped. Choose which to keep. The other one stays in the project as a copy.`
        : `${name} was made on another device too, so its sync stopped. ${choose}`;
    case "nothing":
      return conflict.beside
        ? `The canvas of ${name} was deleted on another device after it was changed here, so its sync stopped. Keep mine puts it back. The other choices keep your version of this ${noun} as a copy.`
        : `${name} was deleted on another device after it was changed here, so its sync stopped. Keep mine puts it back. The other choices delete it here too, and keep your version as a copy.`;
    case "same":
      return `${name} was changed on another device too, so its sync stopped. Both versions are the same, so any choice keeps it.`;
    case "version":
      return `${name} was changed on another device too, so its sync stopped. ${choose}`;
  }
}

/** The choices that can settle it. A name taken on the server leaves only another name. */
export const conflictChoices = (conflict: DocumentConflict): ConflictChoice[] => (conflict.with === "path" ? ["both"] : ["mine", "theirs", "both"]);

/** What a choice did, for the editor's status line. */
export function choiceWords(choice: ConflictChoice, resolution: ConflictResolution | void): string {
  const copy = resolution?.retainedPaths[0];
  if (choice !== "mine") return copy ? `Took the other version. Your version is in ${copy}.` : "Took the other version.";
  if (resolution?.inHistory) return `Keeping your version. ${NO_ROOM}`;
  return copy ? `Keeping your version. The other version is in ${copy}.` : "Keeping your version.";
}

export const NO_ROOM = "This project has no room for a copy, so the other version is in this file's version history.";
