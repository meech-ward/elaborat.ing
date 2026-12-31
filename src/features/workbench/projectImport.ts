import { parseDrawingFile } from "@/features/drawings/parse";
import { isValidProjectPath } from "@/features/project-storage/model";
import { readChosenFile } from "@/lib/fileAdapter";
import { kindForPath } from "./session";

type OpenTabs = readonly { path: string }[];

/** Both file pickers validate the path and drawing before saving anything. */
export function validateProjectImport(path: string, content: string, tabs: OpenTabs = []) {
  if (!isValidProjectPath(path)) throw new Error("That file name cannot be used in a project.");
  if (tabs.some(tab => tab.path === path))
    throw new Error("That file is already open. Close its tab before importing another copy.");
  if (kindForPath(path) === "drawing") parseDrawingFile(content, path);
}

export async function readProjectFile(file: File, tabs: OpenTabs) {
  const opened = await readChosenFile(file);
  validateProjectImport(opened.name, opened.text, tabs);
  return opened;
}
