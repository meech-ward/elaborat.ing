import type { SyncMode } from "./journal"
export type { SyncMode } from "./journal"
export const syncModes: { value: SyncMode; label: string; description: string }[] = [
  { value: "live", label: "Live", description: "Your edits save to the server automatically. Other edits appear live." },
  { value: "manual-live", label: "Manual save · live updates", description: "Your draft stays on this device until Save. Other edits appear live." },
  {
    value: "manual",
    label: "Manual save · manual updates",
    description: "Your draft stays on this device until Save. Review and pull other edits when ready.",
  },
]

/** How this person works on this note on this device. `scope` is `WorkspaceStore.persistenceKey`: account and project. */
const keyOf = (scope: string, fileId: string) => `live-mode:${JSON.stringify([scope, fileId])}`
export function rememberedMode(scope: string, fileId: string, storage: Pick<Storage, "getItem"> = localStorage): SyncMode {
  const kept = storage.getItem(keyOf(scope, fileId))
  return syncModes.find(({ value }) => value === kept)?.value ?? "live"
}
export function rememberMode(scope: string, fileId: string, mode: SyncMode, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  if (mode === "live") storage.removeItem(keyOf(scope, fileId))
  else storage.setItem(keyOf(scope, fileId), mode)
}
