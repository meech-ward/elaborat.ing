import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import type { WorkspaceFile, WorkspaceStore } from "./workspaceStore";

/** A saved version, as a choice takes it. */
export type SavedVersion = WorkspaceFile & { revision: string; savedContent: string };

/** What a conflict choice asks of the editor the file is open in. Editing goes on all the while. */
export interface ChoosingEditor<Held> {
  /** Finish edits still on their way (an open code block, a label, a drawing beside its code), so the text has them. Keep mine can leave out what would take the keyboard: no copy is made from the text then. */
  finishEdits: () => Promise<void>;
  /** From now, edits are not kept on the device by themselves: they would go into the version being taken. */
  hold: () => void;
  /** Edits are kept again, and those made meanwhile now, unless the version taken replaced them (`shown`). */
  release: (shown: boolean) => void;
  /** Keep what the editor holds on this device, for the choice to read, and say what that was. */
  keep: () => Promise<Held>;
  /** Whether it holds exactly that still. */
  holds: (held: Held) => boolean;
  /** Show the version taken. */
  show: (saved: SavedVersion) => void;
  /** Something was typed after `keep`: it stays, as unsaved edits over the version taken (null: the file is gone, so it is a new one). */
  keepEdits: (saved: SavedVersion | null) => void;
  /** The version taken is a deletion: close the file. */
  close: () => void;
}

/**
 * Make a choice between two versions in the editor that shows one of them.
 *
 * The choice reads this device's version from storage, so what the editor
 * holds is stored first. That and the choice are local and short, and no edit
 * is refused meanwhile: one that came too late for the copy keeps the editor
 * as it is, and shows as unsaved edits over the version taken.
 */
export async function settleChoice<Held>(
  editor: ChoosingEditor<Held>,
  choice: ConflictChoice,
  client: Pick<WorkspaceStore, "read" | "listEntries">,
  path: string,
  resolve: () => Promise<ConflictResolution | void>,
): Promise<ConflictResolution | void> {
  await editor.finishEdits();
  editor.hold();
  let shown = false;
  let closed = false;
  try {
    const held = await editor.keep();
    const resolution = await resolve();
    if (choice !== "mine") {
      const saved = await savedVersion(client, path);
      await editor.finishEdits();
      if (!editor.holds(held)) editor.keepEdits(saved);
      else if (saved) {
        shown = true;
        editor.show(saved);
      }
      else {
        closed = true;
        editor.close();
      }
    }
    return resolution;
  } finally {
    // A closed file has nothing left to keep.
    if (!closed) editor.release(shown);
  }
}

async function savedVersion(client: Pick<WorkspaceStore, "read" | "listEntries">, path: string): Promise<SavedVersion | null> {
  // From the list first: reading a file this device does not have asks the server for it.
  const { files } = await client.listEntries();
  if (!files.some((file) => file.path === path && file.revision !== null)) return null;
  const read = await client.read(path);
  return read.revision === null || read.savedContent === null ? null : { ...read, revision: read.revision, savedContent: read.savedContent };
}

/** Finish a text being typed on a canvas (Excalidraw takes it when it loses the keyboard). */
export async function finishCanvasText(): Promise<void> {
  const typing = document.activeElement;
  if (!(typing instanceof HTMLTextAreaElement) || !typing.closest(".excalidraw")) return;
  typing.blur();
  // The canvas reports the text once it has rendered it.
  await new Promise((resolve) => setTimeout(resolve));
}
