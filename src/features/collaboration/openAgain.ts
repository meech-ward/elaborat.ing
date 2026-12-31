import { leftTexts, mayKeepText, newestTexts } from "@/features/project-storage/openText"
import { kindForPath } from "@/features/workbench/session"
import { fileToOpen, type TabFile } from "@/features/workbench/tabs"
import type { WorkspaceFile, WorkspaceStore } from "@/features/workbench/workspaceStore"
import { loadClient } from "@/lib/supabase/client"
import { liveKnown } from "./enabled"
import { rememberedMode } from "./mode"
import { liveCode, openNotes } from "./openNotes"

/** Longer than reading this device takes, and short enough for a person who opens a file. */
const WAIT_MS = 1_000

/**
 * What a file opens with. A live note with text that is only on this device
 * opens with that text, on live text at once, instead of showing its saved
 * file first. When that cannot be known in time it goes live in place, as any
 * note does.
 */
export const openedFile = async (client: WorkspaceStore, path: string, file: WorkspaceFile): Promise<TabFile> =>
  (mayKeepText(client.persistenceKey) ? await openAgain(client, path, file) : null) ?? fileToOpen(path, file)

async function openAgain(client: WorkspaceStore, path: string, file: WorkspaceFile): Promise<TabFile | null> {
  const { persistenceKey: scope, projectId } = client,
    { server, revision, savedContent } = file
  if (!projectId || !server || revision === null || savedContent === null || file.draft || file.unsynced || file.conflict) return null
  if (kindForPath(path) !== "note") return null
  if (liveKnown(scope) !== true) return switchedOff(client, path)
  const open = async () => {
    if (!(await newestTexts(scope))?.(server.id, savedContent)?.unsaved) return null
    const key = JSON.stringify([scope, server.id])
    const [{ openLive }] = await Promise.all([liveCode.load(), loadClient()])
    const opening = openNotes.join(key, () =>
      openLive({
        scope,
        projectId,
        fileId: server.id,
        path,
        saved: { version: server.version, content: savedContent },
        mode: rememberedMode(scope, server.id),
        fromBefore: false,
        // Whoever typed this could change the note then. The server says when that is over.
        reads: false,
        // Rejects when the project left this device meanwhile.
        draft: async () => (await client.read(path), null),
        discard: () => Promise.resolve(),
      }),
    )
    // Its editor takes it over, within the time a closed note stays open.
    void opening.catch(() => {}).then(() => openNotes.leave(key))
    return (await opening).text()
  }
  const content = await Promise.race([open().catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS))])
  return content === null ? null : { path, content, revision, live: true }
}

/** Live editing was switched off since the note was open: what was typed in it goes on as unsaved text of the ordinary editor. */
async function switchedOff(client: WorkspaceStore, path: string): Promise<TabFile | null> {
  try {
    const { handOver } = await leftTexts.load()
    await handOver(client.persistenceKey, client)
    return fileToOpen(path, await client.read(path))
  } catch {
    // It is tried again in a minute, and the saved file is there to read.
    return null
  }
}
