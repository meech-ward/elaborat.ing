import { useLayoutEffect, useMemo, useRef } from "react"
import type { ChromeState } from "../../../shared/mobileChrome"
import type { MenuEntry } from "@/features/design-system"
import type { FileHeaderView } from "./FileHeader"
import { viewLabel } from "@/features/design-system"
import { observeMobileWorkspaceInput } from "./mobileWorkspaceInput"

export const nativeChrome = () => typeof document !== "undefined" && window === window.top && document.documentElement.dataset.nativeChrome === "1"

/** The last of the actions, once a note is live: the places of the others stay, and so do their commands. */
export const LIVE_ACTION = "live"

export function recordFileSave(path: string) {
  if (typeof document !== "undefined" && document.documentElement.dataset.nativeLibrary === "1") {
    window.dispatchEvent(new CustomEvent("elaborating:file-saved:v1", { detail: path }))
  }
}

type Header = { showHistory?(path: string, selected?: { fileId: string; version: number }): void; path: string; active: boolean; view?: FileHeaderView; save: { disabled: boolean; onSave(): void } | null; actions: readonly MenuEntry[]; status: string; statusDetail?: string; retrySync?(): void; manageAccess?(): void; canInsert?: boolean; loading?: boolean; filesDestination: boolean; comments?(): void }
export function useNativeFileHeader(header: Header) {
  const native = nativeChrome()
  const bridge = typeof document !== "undefined" && window === window.top && (native || document.documentElement.dataset.nativeSurface === "1")
  const previous = useRef("")
  const input = useRef<ReturnType<typeof observeMobileWorkspaceInput> | null>(null)
  // Loading suggestions changes menu positions while the same note stays open.
  // Expire those positions independently so a pending Source or Focus tap still works.
  // Folding removes Split, but does not change the open file. Commands
  // already sent by its wide header still check the current views below.
  const owner = JSON.stringify([header.active, header.path, header.view?.names, Boolean(header.comments)])
  const menu = JSON.stringify(header.actions.map(a => [a.id, a.label]))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scope = useMemo(() => crypto.randomUUID(), [owner])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const revision = useMemo(() => crypto.randomUUID(), [menu])
  const current = useRef({ header, revision })
  const publish = () => {
    const { header: value, revision } = current.current
    const state: ChromeState | null = input.current?.allows() ? { scope, path: value.path, title: value.path.split("/").at(-1) ?? value.path,
      dirty: Boolean(value.save), saveEnabled: Boolean(value.save && !value.save.disabled),
      status: value.status,
      statusDetail: value.statusDetail?.slice(0, 500),
      loading: value.loading || undefined,
      // Back may open a separate Files screen, never a permanent sidebar.
      filesDestination: value.filesDestination && !native || undefined,
      sourceInput: !value.view || value.view.value === "source",
      canInsert: Boolean(value.canInsert && value.view?.value === "rendered"),
      editingHistory: document.documentElement.dataset.nativeLibrary === "1" && value.canInsert && value.view?.value === "rendered" || undefined,
      surface: value.view?.names === "canvas" && value.view.value !== "source" ? "canvas" : "document",
      actions: [
        ...(value.view?.views.map(mode => ({ id: `view:${mode}`, label: viewLabel(mode, value.view!.names), checked: mode === value.view!.value })) ?? []),
        ...(value.comments ? [{ id: "comments", label: "Comments" }] : []),
        ...(document.documentElement.dataset.nativeLibrary === "1" && value.retrySync ? [{ id: "sync", label: "Sync now" }] : []),
        ...(document.documentElement.dataset.nativeLibrary === "1" && value.manageAccess ? [{ id: "access", label: "Manage access" }] : []),
        { id: "files", label: "Manage files" },
        { id: "focus", label: "Full screen" },
        ...value.actions.map((a, i) => ({ id: a.id === "versions" && document.documentElement.dataset.nativeLibrary === "1" ? "versions" : `action:${revision}:${i}`, label: a.label, role: a.id === "export-document" ? "export-document" as const : undefined, disabled: a.disabled, destructive: a.destructive, checked: a.checked })),
      ],
    } : null
    const serialized = JSON.stringify(state)
    if (serialized !== previous.current) {
      previous.current = serialized
      window.dispatchEvent(new CustomEvent("elaborating:chrome-state:v1", { detail: state }))
    }
  }
  useLayoutEffect(() => {
    current.current = { header, revision }
    if (bridge && header.active) publish()
  })
  useLayoutEffect(() => {
    if (!bridge || !header.active) return
    const gate = observeMobileWorkspaceInput("source", () => publish())
    input.current = gate
    const command = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.scope !== scope || !gate.allows(true)) return
      const id: unknown = event.detail.id
      const { header: value, revision } = current.current
      if (id === "save") { if (value.save && !value.save.disabled) value.save.onSave() }
      else if (id === "insert" && value.canInsert) window.dispatchEvent(new CustomEvent("elaborating:insert-block:v1", { detail: event.detail.pickBlock }))
      else if ((id === "undo" || id === "redo") && value.canInsert && value.view?.value === "rendered") {
        window.dispatchEvent(new CustomEvent("elaborating:editing-history:v1", { detail: id }))
      }
      else if (id === "sync") value.retrySync?.()
      else if (id === "access") value.manageAccess?.()
      else if (id === "versions" && value.showHistory) {
        const { fileId, version } = event.detail
        if (fileId === undefined && version === undefined) value.showHistory(value.path)
        else if (typeof fileId === "string" && Number.isSafeInteger(version) && version > 0) value.showHistory(value.path, { fileId, version })
      }
      else if (id === "comments") value.comments?.()
      else if (id === "files") window.dispatchEvent(new Event("elaborating:show-files:v1"))
      else if (id === "focus") window.dispatchEvent(new Event("elaborating:toggle-focus:v1"))
      else if (typeof id === "string" && id.startsWith("view:")) {
        const mode = value.view?.views.find(v => v === id.slice(5))
        if (mode) value.view?.onChange(mode)
      } else if (typeof id === "string" && id.startsWith("action:")) {
        const action = value.actions.find((_, i) => id === `action:${revision}:${i}`)
        if (action && !action.disabled) action.onSelect()
      }
    }
    const probe = () => { previous.current = ""; publish() }
    window.addEventListener("elaborating:chrome-command:v1", command)
    window.addEventListener("elaborating:chrome-probe:v1", probe)
    probe()
    return () => {
      gate.dispose()
      input.current = null
      window.removeEventListener("elaborating:chrome-command:v1", command)
      window.removeEventListener("elaborating:chrome-probe:v1", probe)
      previous.current = ""
      window.dispatchEvent(new CustomEvent("elaborating:chrome-state:v1", { detail: null }))
    }
    // Menu revisions and callbacks are read from the ref for this active document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, header.active, scope])
  // New shells also own canvas edge buttons; older shells retain the shared
  // floating header while keeping the same document destination.
  return native && (document.documentElement.dataset.nativeEdgeControls === "1" || !(header.view?.names === "canvas" && header.view.value !== "source"))
}
