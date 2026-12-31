import type { ComponentProps } from "react";
import { DialogNotLoaded } from "@/components/dialog-not-loaded";
import { moduleLoader, useModule } from "@/lib/moduleLoader";
import type { MoveDialog as MoveDialogComponent } from "./MoveDialog";

// The move dialog, with the select it picks a folder in, loads in its own
// chunk the first time it opens, off the project page's first paint.
const moveDialog = moduleLoader(() => import("./MoveDialog"));

/** MoveDialog once its chunk has loaded: nothing until then, and Try again when it fails. */
export function LazyMoveDialog(props: ComponentProps<typeof MoveDialogComponent>) {
  const { module, error, retry } = useModule(moveDialog, true);
  if (module) {
    const { MoveDialog } = module;
    return <MoveDialog {...props} />;
  }
  return error ? <DialogNotLoaded title={props.kind === "folder" ? "Move folder" : "Move to folder"} onClose={props.onClose} onRetry={retry} /> : null;
}
