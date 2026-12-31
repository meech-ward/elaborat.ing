import { moduleLoader } from "@/lib/moduleLoader"

/** What a live note shows of itself. Only a note that is live loads it. */
export const liveUi = moduleLoader(() => import("@/features/collaboration/ui/LiveControls"))
