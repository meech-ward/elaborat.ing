import type { SyncMode } from "./journal"
export type { SyncMode } from "./journal"
export const syncModes: readonly { value: SyncMode; label: string; description: string }[] = [
  { value: "live", label: "Live", description: "What you type is saved and shown to everyone as you type." },
  { value: "manual-live", label: "Save by hand", description: "What others write appears as they write. Yours is private until you save." },
  { value: "manual", label: "Save by hand, and take in changes by hand", description: "Nothing changes on your screen until you ask for it." },
]

type Kept = Pick<Storage, "getItem" | "setItem" | "removeItem">
/** How this person works on this note on this device. `scope` is `WorkspaceStore.persistenceKey`: account and project. */
const keyOf = (scope: string, fileId: string) => `live-mode:${JSON.stringify([scope, fileId])}`
/** How this account works on this device in every note without a choice of its own, whichever project it is in. */
function everyNote(scope: string): string {
  let account: unknown = scope
  try {
    account = (JSON.parse(scope) as unknown[])[0]
  } catch {
    // A scope that is no pair stands for itself.
  }
  return `live-mode:every:${String(account)}`
}
const known = (value: string | null) => syncModes.find((mode) => mode.value === value)?.value ?? null
function read(storage: Pick<Storage, "getItem">, key: string): SyncMode | null {
  try {
    return known(storage.getItem(key))
  } catch {
    return null
  }
}

/** The mode of notes that have no choice of their own. */
export function defaultMode(scope: string, storage: Pick<Storage, "getItem"> = localStorage): SyncMode {
  return read(storage, everyNote(scope)) ?? "live"
}
export function rememberedMode(scope: string, fileId: string, storage: Pick<Storage, "getItem"> = localStorage): SyncMode {
  return read(storage, keyOf(scope, fileId)) ?? defaultMode(scope, storage)
}
const listeners = new Set<() => void>()
/** Hears when `rememberedMode` can say something else: a choice was made for all notes, or in another tab of this browser. */
export function onModes(listener: () => void): () => void {
  const elsewhere = ({ key }: StorageEvent) => {
    if (key === null || key.startsWith("live-mode:")) listener()
  }
  listeners.add(listener)
  window.addEventListener("storage", elsewhere)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", elsewhere)
  }
}

/** A choice that is the default's is none of its own. Without browser storage it holds until the note closes. */
export function rememberMode(scope: string, fileId: string, mode: SyncMode, storage: Kept = localStorage): void {
  try {
    if (mode === defaultMode(scope, storage)) storage.removeItem(keyOf(scope, fileId))
    else storage.setItem(keyOf(scope, fileId), mode)
  } catch {
    // Said above.
  }
}
/** `mode` for every note without a choice of its own, this one with them, or Live again with `null`: then this note keeps `now`. */
export function rememberDefault(scope: string, fileId: string, mode: SyncMode | null, now: SyncMode, storage: Kept = localStorage): void {
  try {
    if (mode === null || mode === "live") storage.removeItem(everyNote(scope))
    else storage.setItem(everyNote(scope), mode)
  } catch {
    // Said above.
  }
  // Promoting this note's choice to the default must not erase the
  // choice itself. Another note may later turn off the default.
  if (mode === null) rememberMode(scope, fileId, now, storage)
  for (const listener of [...listeners]) listener()
}
