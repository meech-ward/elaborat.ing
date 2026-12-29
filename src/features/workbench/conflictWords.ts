import type { ConflictWith } from "@/features/project-storage/fileStore";
import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import { documentFiles } from "./fileStatus";
import type { WorkspaceFileRef } from "./workspaceStore";

/** What an open document's sync conflict is with. */
export interface DocumentConflict {
  with: ConflictWith;
  /** It is about a diagram's canvas or layout, not its code. */
  beside: boolean;
  /** With `beside`: that file. */
  file?: string;
  /** With "moved": the name the file has on the server now. */
  movedTo?: string;
}

// A diagram's files can differ in what they met. A taken name comes first, since it leaves one choice. Then
// the code's own conflict says what the choice is about, and then the first of these that a file beside it has.
const FIRST: ConflictWith[] = ["path", "version", "created", "moved", "gone", "nothing", "same"];

/** The conflict of the document one tab stands for, or null. */
export function documentConflict(files: readonly WorkspaceFileRef[], path: string): DocumentConflict | null {
  const rank = (file: WorkspaceFileRef) => {
    const kind = file.conflictWith ?? "version";
    return kind === "path" ? -1 : file.path === path && kind !== "same" ? 0 : FIRST.indexOf(kind);
  };
  // Of equals, the document's own file is first.
  const about = documentFiles(files, path).filter((file) => file.conflict).sort((a, b) => rank(a) - rank(b))[0];
  if (!about) return null;
  const beside = about.path !== path;
  return { with: about.conflictWith ?? "version", beside, ...(beside ? { file: about.path } : {}), ...(about.movedTo ? { movedTo: about.movedTo } : {}) };
}

/** What the conflict banner says of a file (`noun`: "file", "image", "drawing" or "diagram"). */
export function conflictWords(name: string, noun: string, conflict: DocumentConflict): string {
  const choose = `Choose which version to keep. The other one stays in the project as a copy of this ${noun}.`;
  // A person sees a diagram, not its canvas and layout files.
  const what = conflict.beside ? `The canvas or layout of ${name}` : name;
  const keeps = conflict.beside ? `The other choices keep your version of this ${noun} as a copy.` : "The other choices delete it here too, and keep your version as a copy.";
  switch (conflict.with) {
    case "path":
      return conflict.beside
        ? `Part of this ${noun} is kept in ${conflict.file}, and the project already has another file or folder with that name, or with the name of a folder it is in. So this ${noun} can't sync under that name. Keep both keeps it under another name.`
        : `The project already has another file or folder with the name of ${name}, or of a folder it is in, so this ${noun} can't sync under that name. Keep both keeps it under another name.`;
    case "created":
      return conflict.beside
        ? `Another device made a file with the name of this ${noun}'s canvas or layout, so its sync stopped. Choose which to keep. The other one stays in the project as a copy.`
        : `${name} was made on another device too, so its sync stopped. ${choose}`;
    case "nothing":
      return `${what} was deleted on another device and changed here, so its sync stopped. Keep mine puts it back. ${keeps}`;
    case "moved":
      return `${what} was renamed or moved to ${conflict.movedTo} on another device and changed here, so its sync stopped. Keep mine keeps your version as ${conflict.file ?? name}, beside ${conflict.movedTo}. The other choices keep ${conflict.movedTo}, and a copy of your version if it differs.`;
    case "gone":
      return `${what} was deleted, renamed or moved on another device and changed here, so its sync stopped. Keep mine puts it back. The other choices keep your version as a copy.`;
    case "same":
      return `${name} was changed on another device too, so its sync stopped. Both versions are the same, so any choice keeps it.`;
    case "version":
      return `${name} was changed on another device too, so its sync stopped. ${choose}`;
  }
}

/** What Compare says of a file the server has no version of under its name. */
export function missingWords(name: string, conflict: DocumentConflict): string {
  const what = conflict.with === "nothing" ? `${name} was deleted on another device.`
    : conflict.with === "moved" ? `On another device, ${conflict.file ?? name} was renamed or moved to ${conflict.movedTo}.`
    : `The server no longer has a file named ${name}.`;
  return `${what} Your version is still on this device.`;
}

/** The choices that can settle it. A name taken on the server leaves only another name. */
export const conflictChoices = (conflict: DocumentConflict): ConflictChoice[] => (conflict.with === "path" ? ["both"] : ["mine", "theirs", "both"]);

/** After a choice that replaced the note while a code block, table cell or field of it was being typed in. */
export const TYPING_STOPPED = "The text you were typing in was closed. Open it again to type on.";

/** After a choice that gave the file the name it has on the server. */
export const nowAtWords = (path: string) => `Your file is ${path} now, its name on the server.`;

/** What a choice did, for the editor's status line. */
export function choiceWords(choice: ConflictChoice, resolution: ConflictResolution | void): string {
  const copy = resolution?.retainedPaths[0];
  if (resolution?.nowAt && !copy) return nowAtWords(resolution.nowAt);
  if (choice !== "mine") return copy ? `Took the other version. Your version is in ${copy}.` : "Took the other version.";
  if (resolution?.inHistory) return `Keeping your version. ${NO_ROOM}`;
  return copy ? `Keeping your version. The other version is in ${copy}.` : "Keeping your version.";
}

export const NO_ROOM = "This project has no room for a copy, so the other version is in this file's version history.";
