import { useCallback, useEffect } from "react"
import type { LiveNote } from "@/features/collaboration/useLiveNote"
import type { WorkspaceStore } from "./workspaceStore"

/** What a browser or a phone calls every picture that has no name of its own. Two people who paste at once would both make `image.png`. */
const NAMELESS = /^(image|original)$/i

/** The name for a picture put in a live note: one without a name of its own gets one that nobody else's picture has. */
export const liveImageName = (stem: string, id: string): string => (NAMELESS.test(stem) ? `${stem}-${id.replace(/[^a-z0-9]/gi, "").slice(0, 8)}` : stem)

/**
 * In Live, what is typed is with everyone at once, so a picture is stored as
 * soon as it is in the note: others never have a link to a picture that waits
 * here for Save. In the other modes it goes with Save, as the text does.
 * Returns what to call once a picture is in the text. Pictures left from
 * before (a page that closed, a note that waited for Save) go when the note is
 * live here.
 */
export function useLiveImages({ live: { shown }, client, images, stored }: {
  live: LiveNote
  client: WorkspaceStore
  /** The pictures in the note's text that are only on this device. */
  images: () => Promise<string[]>
  /** They are stored, or why they are not. Save tries again. */
  stored: (problem: string | null) => void
}): () => Promise<void> {
  const now = shown?.mode === "live" && !shown.fromBefore && !["view-only", "no-access", "archived", "off", "ended"].includes(shown.state)
  const store = useCallback(async () => {
    if (!now || !client.saveImages) return
    try {
      const paths = await images()
      if (!paths.length) return
      await client.saveImages(paths)
      stored(null)
    } catch (error) {
      stored(error instanceof Error ? error.message : String(error))
    }
  }, [client, images, now, stored])
  useEffect(() => {
    if (now) void store()
    // Once each time the note becomes live here, not for every new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, now])
  return store
}
