import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Banner, BannerAction, DiffBlock } from "@/features/design-system";
import { countElementChanges } from "@/features/drawings/serialize.ts";
import { parseDrawingFile } from "@/features/drawings/parse.ts";
import { darkPicture } from "@/features/drawings/presentation.ts";
import { useAppearance } from "@/features/appearance";
import type { ConflictCopies } from "@/features/project-storage/fileStore";
import type { ConflictChoice, ConflictResolution } from "@/features/project-storage/sync";
import { drawingSvgForContent } from "./resources";
import type { WorkspaceStore } from "./workspaceStore";
import { choiceWords, conflictChoices, conflictWords, missingWords, type DocumentConflict } from "./conflictWords";
import { dialogError } from "./dialogMessages";
import "./conflict.css";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const CHOICES: Record<ConflictChoice, string> = { mine: "Keep mine", theirs: "Keep theirs", both: "Keep both" };

/** How to compare a conflicted file: its text in a diff (with a Monaco language id), or a drawing as two pictures. */
export type CompareAs = { kind: "text"; language: string } | { kind: "drawing" } | { kind: "custom"; description: string; render: (copies: ConflictCopies) => ReactNode };

/**
 * Sync stopped because a file changed on this device and elsewhere. The
 * banner offers the three choices, and Compare, which shows what differs
 * first, with the same choices beside it.
 */
export function ConflictBanner({ name, path, conflict, client, compareAs, orCompare, noun, hasUnsavedEdits, onResolveConflict, onNotice }: {
  /** The file as the message names it. */
  name: string;
  path: string;
  /** What the file met on the server. */
  conflict: DocumentConflict;
  client: Pick<WorkspaceStore, "readConflict">;
  compareAs: CompareAs;
  /** What to compare when the file itself is the same on both sides: a diagram's canvas. */
  orCompare?: { path: string; compareAs: CompareAs };
  /** What the message calls the file: "file", "image", "drawing" or "diagram". */
  noun: string;
  /** The editor holds unsaved edits, which Keep theirs and Keep both move to the copy. */
  hasUnsavedEdits: () => boolean;
  onResolveConflict: (choice: ConflictChoice) => Promise<ConflictResolution | void>;
  /** Say what happened in the editor's status line, or clear it. */
  onNotice: (text: string | null) => void;
}) {
  const [resolving, setResolving] = useState(false);
  // What Compare shows while it is open.
  const [comparing, setComparing] = useState<{ path: string; compareAs: CompareAs; copies: ConflictCopies } | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);

  /** Resolves once the choice is stored. Throws when it fails, with nothing changed. */
  const settle = async (choice: ConflictChoice) => {
    setResolving(true);
    onNotice(null);
    try {
      onNotice(choiceWords(choice, await onResolveConflict(choice)));
    } finally {
      setResolving(false);
    }
  };

  const resolve = async (choice: ConflictChoice) => {
    try {
      await settle(choice);
    } catch (error) {
      onNotice(`Could not resolve: ${message(error)}`);
    }
  };

  const compare = async () => {
    setCompareError(null);
    try {
      for (const part of orCompare ? [{ path, compareAs }, orCompare] : [{ path, compareAs }]) {
        const copies = await client.readConflict(part.path);
        if (copies) {
          setComparing({ ...part, copies });
          return;
        }
      }
      onNotice(`Both versions of this ${noun} look the same.`);
    } catch (error) {
      onNotice(`Could not compare: ${message(error)}`);
    }
  };

  const choose = async (choice: ConflictChoice) => {
    setCompareError(null);
    try {
      await settle(choice);
      setComparing(null);
    } catch (error) {
      setCompareError(`Could not resolve: ${message(error)}`);
    }
  };

  return (
    <Banner
      role="alert"
      className="mt-2"
      action={
        <span className="wb-conflict-actions inline-flex flex-wrap gap-x-3">
          {conflict.with === "path" ? null : <BannerAction disabled={resolving} onClick={() => void compare()}>Compare</BannerAction>}
          {conflictChoices(conflict).map((choice) => (
            <BannerAction key={choice} disabled={resolving} onClick={() => void resolve(choice)}>{CHOICES[choice]}</BannerAction>
          ))}
        </span>
      }
    >
      {conflictWords(name, noun, conflict)}
      {comparing ? (
        <CompareDialog
          name={name}
          path={comparing.path}
          // The canvas has a name of its own: the diagram's code can still be on the server.
          missing={missingWords(comparing.path === path ? name : comparing.path, conflict)}
          copies={comparing.copies}
          compareAs={comparing.compareAs}
          noun={noun}
          unsaved={hasUnsavedEdits()}
          resolving={resolving}
          error={compareError}
          onChoose={(choice) => void choose(choice)}
          onClose={() => setComparing(null)}
        />
      ) : null}
    </Banner>
  );
}

/** The server's copy and this device's side by side, with the choices. */
function CompareDialog({ name, path, missing, copies, compareAs, noun, unsaved, resolving, error, onChoose, onClose }: {
  name: string;
  path: string;
  /** What to say when the server has no version of it. */
  missing: string;
  copies: ConflictCopies;
  compareAs: CompareAs;
  noun: string;
  unsaved: boolean;
  resolving: boolean;
  error: string | null;
  onChoose: (choice: ConflictChoice) => void;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const { mine, theirs } = copies;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !resolving) onClose();
      }}
    >
      <DialogContent className="wb-compare" aria-busy={resolving} initialFocus={close} showCloseButton={false}>
        <DialogTitle>Compare {name}</DialogTitle>
        <DialogDescription>
          {theirs === null
            ? missing
            : mine === null
              ? `${name} was deleted on this device, and changed on the server.`
              : compareAs.kind === "text"
                ? "What changed on the server and on this device. Choose which version to keep."
                : compareAs.kind === "custom"
                  ? compareAs.description
                  : `The ${noun} on the server and on this device. Choose which version to keep.`}
        </DialogDescription>
        {compareAs.kind === "custom" ? compareAs.render(copies) : theirs !== null && mine !== null ? (
          compareAs.kind === "text" ? (
            <TextComparison theirs={theirs} mine={mine} language={compareAs.language} />
          ) : (
            <DrawingComparison theirs={theirs} mine={mine} path={path} />
          )
        ) : null}
        {unsaved ? <p className="wb-compare-note">Your unsaved edits are not shown here. Keep mine leaves them in this file. The other choices keep them in your copy.</p> : null}
        {error ? (
          <p role="alert" className={dialogError}>
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button ref={close} variant="outline" disabled={resolving} onClick={onClose}>
            Close
          </Button>
          <Button variant="secondary" disabled={resolving} onClick={() => onChoose("mine")}>
            Keep mine
          </Button>
          <Button variant="secondary" disabled={resolving} onClick={() => onChoose("theirs")}>
            Keep theirs
          </Button>
          <Button variant="secondary" disabled={resolving} onClick={() => onChoose("both")}>
            Keep both
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


type Picture = { svg: string } | { error: string };

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Both versions of a drawing as pictures (the SVG export embeds use), and how many elements differ. */
function DrawingComparison({ theirs, mine, path }: { theirs: string; mine: string; path: string }) {
  const [shown, setShown] = useState<{ theirs: Picture; mine: Picture; changes: ReturnType<typeof countElementChanges> | null } | null>(null);
  // In dark, each picture shows as Excalidraw's dark export draws it, with images in their own colours.
  const dark = useAppearance().appearance.scheme === "dark";

  useEffect(() => {
    let current = true;
    const picture = async (content: string): Promise<Picture> => {
      try {
        return { svg: await drawingSvgForContent(content, path) };
      } catch (error) {
        return { error: message(error) };
      }
    };
    let changes: ReturnType<typeof countElementChanges> | null = null;
    try {
      changes = countElementChanges(parseDrawingFile(theirs, path).scene, parseDrawingFile(mine, path).scene);
    } catch {
      // A copy that is not a valid drawing has nothing to count; its picture says why.
    }
    void Promise.all([picture(theirs), picture(mine)]).then(([server, device]) => {
      if (current) setShown({ theirs: server, mine: device, changes });
    });
    return () => {
      current = false;
    };
  }, [theirs, mine, path]);

  if (!shown) return <p role="status">Drawing both versions…</p>;
  const figure = (picture: Picture, caption: string, alt: string) => (
    <figure>
      <figcaption>{caption}</figcaption>
      {"svg" in picture ? (
        <img alt={alt} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(dark ? darkPicture(picture.svg) : picture.svg)}`} />
      ) : (
        <p className={dialogError}>This version could not be drawn: {picture.error}</p>
      )}
    </figure>
  );
  const { changes } = shown;
  return (
    <>
      {changes ? (
        <p>
          Compared with the server's copy, yours has {count(changes.added, "element")} added, {changes.removed} removed and {changes.changed} changed.
        </p>
      ) : null}
      <div className="wb-compare-pictures">
        {figure(shown.theirs, "On the server", "The drawing on the server")}
        {figure(shown.mine, "On this device", "The drawing on this device")}
      </div>
    </>
  );
}

/** The server's copy on the left and this device's on the right (Monaco's diff editor loads the first time one shows). */
function TextComparison({ theirs, mine, language }: { theirs: string; mine: string; language: string }) {
  return (
    <DiffBlock
      before={theirs}
      after={mine}
      language={language}
      beforeLabel="On the server"
      afterLabel="On this device"
      legend="Lines marked − are on the server, and lines marked + are on this device."
    />
  )
}
