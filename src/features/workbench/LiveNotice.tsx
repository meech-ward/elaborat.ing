import { Banner, BannerAction } from "@/features/design-system";
import type { LiveShown, LiveState } from "@/features/collaboration/binding";
import type { LiveNote } from "@/features/collaboration/useLiveNote";
import type { Clash } from "../../../shared/text-merge";
import { downloadText } from "./download";

/** The header's word for a live note, or undefined for the project's own. */
export function liveStatus({ state, fromBefore }: LiveShown): string | undefined {
  if (fromBefore) return "Unsaved";
  const words: Record<LiveState, string | undefined> = {
    saved: undefined, saving: "Saving", private: undefined, offline: "Offline", retrying: "Not saved", "not-kept": "Not saved", refused: "Not saved",
    "view-only": "View only", "no-access": "View only", archived: "View only", off: undefined, ended: undefined,
  };
  return words[state];
}

/** Why the text of a live note cannot be changed now, or null. */
export function liveReadOnly(shown: LiveShown | null): string | null {
  if (shown?.state === "archived") return "This project is archived.";
  if (shown?.state === "view-only") return "You can view this note but not change it.";
  if (shown?.state === "no-access") return "This note was deleted, or you no longer have access to it.";
  return null;
}

const FACTS: Partial<Record<LiveState, string>> = {
  offline: "You are offline. Your changes are kept on this device and sent when you reconnect.",
  retrying: "Your changes are not saved yet. They are kept on this device and sent as soon as the server answers.",
  "not-kept": "This browser cannot keep your changes on this device. Leave this page open until they are saved.",
  refused: "This note is too large to save, so your last changes are only on this device. Shorten it, or copy your text.",
  "view-only": "You cannot change this note any more. What you typed is only on this device. It is sent if you can edit again.",
  "no-access": "This note was deleted, or you no longer have access to it. Its text is still here to copy.",
  archived: "This project was archived. What you typed last is only on this device.",
};

/** What a live note says above its text when something needs the person: until the note has a row of its own for it. */
export function LiveNotice({ live: { shown, binding, kept, settle }, path, text, onSave, onNotice }: {
  live: LiveNote;
  path: string;
  text: () => string;
  onSave: () => void;
  onNotice: (message: string) => void;
}) {
  const copy = (value: string, done: () => void = () => {}) => {
    navigator.clipboard.writeText(value).then(() => {
      onNotice("Copied.");
      done();
    }, () => onNotice("The text could not be copied. Select it and copy it yourself."));
  };
  const left = shown && binding && (shown.dirty || shown.state === "no-access" || shown.state === "not-kept");
  const fact = !left ? undefined : shown.fromBefore ? "Unsaved changes from before are only on this device." : FACTS[shown.state];
  const waits = shown?.state === "offline" || shown?.state === "retrying";
  return (
    <>
      {fact && (
        <Banner
          tone={shown?.fromBefore || waits ? "info" : "warn"}
          action={shown?.fromBefore ? <BannerAction onClick={onSave}>Save</BannerAction> : waits ? undefined : (
            <span className="inline-flex flex-wrap gap-x-3">
              <BannerAction onClick={() => copy(text())}>Copy text</BannerAction>
              <BannerAction onClick={() => downloadText(text(), path.split("/").pop()!, "text/markdown")}>Export</BannerAction>
            </span>
          )}
        >
          {fact}
        </Banner>
      )}
      {kept.map((passage, index) => <KeptPassage key={index} passage={passage} copy={copy} settle={settle} />)}
    </>
  );
}

function KeptPassage({ passage, copy, settle }: { passage: Clash; copy: (value: string, done: () => void) => void; settle: (passage: Clash) => void }) {
  return (
    <Banner
      tone="warn"
      action={
        <span className="inline-flex flex-wrap gap-x-3">
          <BannerAction onClick={() => copy(passage.mine, () => settle(passage))}>Copy my version</BannerAction>
          <BannerAction onClick={() => settle(passage)}>Dismiss</BannerAction>
        </span>
      }
    >
      Someone else changed a passage that you changed too. The note has their version. Yours is kept here until you copy or dismiss it.
    </Banner>
  );
}
