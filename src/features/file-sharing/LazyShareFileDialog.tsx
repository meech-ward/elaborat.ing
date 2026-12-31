import type { ComponentProps } from "react"
import { DialogNotLoaded } from "@/components/dialog-not-loaded"
import { moduleLoader, useModule } from "@/lib/moduleLoader"
import type { ShareFileDialog as ShareFileDialogComponent } from "./ShareFileDialog"

const shareFileDialog = moduleLoader(() => import("./ShareFileDialog"))

/** File-link management stays out of the project page's first paint. */
export function LazyShareFileDialog(props: ComponentProps<typeof ShareFileDialogComponent>) {
  const { module, error, retry } = useModule(shareFileDialog, true)
  if (module) return <module.ShareFileDialog {...props} />
  return error ? <DialogNotLoaded title="Share file" onClose={props.onClose} onRetry={retry} /> : null
}
