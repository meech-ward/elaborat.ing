import type { LucideIcon } from "lucide-react"
import { useId, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import type { FileKind } from "./KindBadge"

// No shadcn primitive fits: Button is one line of centred text, and this is a
// card with an icon, a name and a sentence that is a button as a whole.

/** The tile behind each kind's icon: the kind's colour, faint. */
const TILES: Record<"note" | "drawing" | "diagram", string> = {
  note: "bg-[color-mix(in_oklab,var(--note)_12%,transparent)] text-note",
  drawing: "bg-[color-mix(in_oklab,var(--drawing)_12%,transparent)] text-drawing",
  diagram: "bg-[color-mix(in_oklab,var(--diagram)_12%,transparent)] text-diagram",
}

/**
 * One thing to start with: a flat panel with the kind's icon in a tile of its
 * colour, the name at 600 13px (15px on phones) and a sentence on what it is
 * for. The name names the button and the sentence describes it.
 */
export function StartCard({
  kind,
  icon: Icon,
  name,
  children,
  onClick,
  className,
}: {
  kind: Exclude<FileKind, "image" | "text">
  icon: LucideIcon
  name: string
  /** What it is for, in a short sentence. */
  children: ReactNode
  onClick: () => void
  className?: string
}) {
  const id = useId()
  return (
    <button
      type="button"
      data-slot="start-card"
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-detail`}
      onClick={onClick}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-panel border border-border bg-panel p-3 text-left text-foreground transition-colors outline-none hover:bg-[color-mix(in_oklab,var(--seg)_45%,var(--panel))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid active:bg-seg @[30rem]/start:flex-col @[30rem]/start:items-start @[30rem]/start:p-4",
        className,
      )}
    >
      <span aria-hidden="true" className={cn("flex size-9 shrink-0 items-center justify-center rounded-tool", TILES[kind])}>
        <Icon className="size-[18px]" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-name`} className="text-[13px] font-semibold pointer-coarse:text-[15px]">
          {name}
        </span>
        <span id={`${id}-detail`} className="text-xs leading-normal text-pretty text-muted-foreground pointer-coarse:text-[13px]">
          {children}
        </span>
      </span>
    </button>
  )
}

/** The cards to start with: side by side where there is room for them, else one under the other. */
export function StartCards({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} data-slot="start-cards" className={cn("@container/start w-full", className)}>
      <div className="grid gap-2 @[30rem]/start:grid-cols-3 @[30rem]/start:gap-3">{children}</div>
    </div>
  )
}
