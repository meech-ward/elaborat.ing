import { useModule } from "@/lib/moduleLoader";
import type { LiveShown, LiveState } from "@/features/collaboration/binding";
import type { LiveHeaderNote } from "@/features/collaboration/ui/header";
import { liveUi } from "./liveUi";

/** The header's word for a live note until its own controls are there, or undefined for the project's own. */
export function liveStatus({ state, fromBefore }: LiveShown): string | undefined {
  if (fromBefore) return "Unsaved";
  const words: Record<LiveState, string | undefined> = {
    saved: undefined, saving: "Saving", private: undefined, offline: "Offline", retrying: "Not saved", "not-kept": "Not saved", refused: "Not saved",
    "view-only": "View only", "no-access": "View only", archived: "View only", off: undefined, ended: undefined,
  };
  return words[state];
}

/** The word an embedded live note shows. It does not change while someone types. */
export function embeddedStatus(shown: LiveShown): string | undefined {
  if (shown.state === "saving") return shown.mode === "live" ? "Live" : undefined;
  if (shown.state === "private") return "Private draft";
  return liveStatus(shown) ?? (shown.mode === "live" ? "Live" : undefined);
}

/** Why the text of a live note cannot be changed now, or null. */
export function liveReadOnly(shown: LiveShown | null): string | null {
  if (shown?.state === "archived") return "This project is archived.";
  if (shown?.state === "view-only") return "You can view this note but not change it.";
  // Monaco keeps the last refusal in its screen-reader alert. A rejected edit
  // can also mean a role change. Let the banner explain once the project answers.
  if (shown?.state === "no-access") return "This note cannot be changed now.";
  return null;
}

/** What a live note says over its text when something stops the person. */
export function LiveNotice({ note }: { note: LiveHeaderNote }) {
  const { module } = useModule(liveUi, true);
  return module && <module.LiveNotice note={note} />;
}
