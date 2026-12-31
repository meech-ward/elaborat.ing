import type { ComponentProps } from "react";
import { DialogNotLoaded } from "@/components/dialog-not-loaded";
import { moduleLoader, useModule } from "@/lib/moduleLoader";
import type { DeleteDialog as DeleteDialogComponent } from "./DeleteDialog";

// Loads the first time something is deleted, off the project page's first paint.
const deleteDialog = moduleLoader(() => import("./DeleteDialog"));

/** DeleteDialog once its chunk has loaded: nothing until then, and Try again when it fails. */
export function LazyDeleteDialog(props: ComponentProps<typeof DeleteDialogComponent>) {
  const { module, error, retry } = useModule(deleteDialog, true);
  if (module) {
    const { DeleteDialog } = module;
    return <DeleteDialog {...props} />;
  }
  const { request } = props;
  return error ? <DialogNotLoaded title={"folder" in request ? `Delete folder ${request.folder}` : `Delete ${request.path}`} onClose={props.onClose} onRetry={retry} /> : null;
}
