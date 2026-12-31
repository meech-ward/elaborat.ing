import type { ComponentProps } from "react"
import { DialogNotLoaded } from "@/components/dialog-not-loaded"
import { moduleLoader, useModule } from "@/lib/moduleLoader"
import type { MembersDialog as MembersDialogComponent } from "./MembersDialog"

// The members dialog loads in its own chunk the first time it opens, so it
// stays out of the first paint of the home and project pages.
const membersDialog = moduleLoader(() => import("./MembersDialog"))

/** MembersDialog once its chunk has loaded: nothing until then, and Try again when it fails. */
export function LazyMembersDialog(props: ComponentProps<typeof MembersDialogComponent>) {
  const { module, error, retry } = useModule(membersDialog, true)
  if (module) {
    const { MembersDialog } = module
    return <MembersDialog {...props} />
  }
  return error ? <DialogNotLoaded title={`Members of ${props.title}`} onClose={props.onClose} onRetry={retry} /> : null
}
