import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/** In place of a dialog whose own code did not load (useModule): what it was for, and Try again. */
export function DialogNotLoaded({ title, onClose, onRetry }: { title: string; onClose: () => void; onRetry: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>This could not load. Check your connection and try again.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={onRetry}>
            Try again
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
