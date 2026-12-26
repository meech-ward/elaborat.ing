/**
 * The live notes this page has open, for what reads saved files outside the
 * editor (a project's download). It loads with the project page, so nothing
 * here may load Yjs or the editor.
 */
type OpenNote = {
  /** `WorkspaceStore.persistenceKey`: account and project. */
  scope: string
  /** Makes a version of what has arrived, and in Live of what is typed here. Rejects when it cannot now. */
  version(): Promise<void>
  /** Something typed here is not on the server: a private draft, or text that could not be sent. */
  unsaved(): boolean
}
const notes = new Set<OpenNote>()

/** Returns what takes the note out again. */
export function addOpenNote(note: OpenNote): () => void {
  notes.add(note)
  return () => {
    notes.delete(note)
  }
}

/** Makes versions of the project's open live notes. `asked`: how many there are. `left`: how many still have text that is in no version. */
export async function versionOpenNotes(scope: string): Promise<{ asked: number; left: number }> {
  const open = [...notes].filter((note) => note.scope === scope)
  await Promise.allSettled(open.map((note) => note.version()))
  return { asked: open.length, left: open.filter((note) => note.unsaved()).length }
}
