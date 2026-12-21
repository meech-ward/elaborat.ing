import { useLayoutEffect, useMemo, useRef } from "react"
import type { ChromeState } from "../../../shared/mobileChrome"
import type { MenuEntry } from "@/features/design-system"
import type { FileHeaderView } from "./FileHeader"
import { viewLabel } from "@/features/design-system"
import { observeMobileWorkspaceInput } from "./mobileWorkspaceInput"

export const nativeChrome = () => typeof document !== "undefined" && window === window.top && document.documentElement.dataset.nativeChrome === "1"

type Header = { path: string; active: boolean; view?: FileHeaderView; save: { disabled: boolean; onSave(): void } | null; actions: readonly MenuEntry[]; status: string; canInsert?: boolean; comments?(): void }
export function useNativeFileHeader(header: Header) {
  const native = nativeChrome()
  const bridge = typeof document !== "undefined" && window === window.top && (native || document.documentElement.dataset.nativeSurface === "1")
  const current = useRef(header)
  const previous = useRef("")
  const input = useRef<ReturnType<typeof observeMobileWorkspaceInput> | null>(null)
  const shape = JSON.stringify([header.path, header.actions.map(a => [a.id, a.label]), header.view?.views, Boolean(header.comments)])
  // A changed menu invalidates commands queued for its previous item indices.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scope = useMemo(() => crypto.randomUUID(), [shape])
  const publish = () => {
    const value = current.current
    const state: ChromeState | null = input.current?.allows() ? { scope, path: value.path, title: value.path.split("/").at(-1) ?? value.path,
      dirty: Boolean(value.save), saveEnabled: Boolean(value.save && !value.save.disabled),
      status: value.status,
      sourceInput: !value.view || value.view.value === "source",
      canInsert: Boolean(value.canInsert && value.view?.value === "rendered"),
      surface: value.view?.names === "canvas" && value.view.value !== "source" ? "canvas" : "document",
      actions: [
        ...(value.view?.views.map(mode => ({ id: `view:${mode}`, label: viewLabel(mode, value.view!.names), checked: mode === value.view!.value })) ?? []),
        ...(value.comments ? [{ id: "comments", label: "Comments" }] : []),
        { id: "files", label: "Manage files" },
        { id: "focus", label: "Full screen" },
        ...value.actions.map((a, i) => ({ id: `action:${i}`, label: a.label, role: a.id === "export-document" ? "export-document" as const : undefined, disabled: a.disabled, destructive: a.destructive, checked: a.checked })),
      ],
    } : null
    const serialized = JSON.stringify(state)
    if (serialized !== previous.current) {
      previous.current = serialized
      window.dispatchEvent(new CustomEvent("elaborating:chrome-state:v1", { detail: state }))
    }
  }
  useLayoutEffect(() => {
    current.current = header
    if (bridge && header.active) publish()
  })
  useLayoutEffect(() => {
    if (!bridge || !header.active) return
    const gate = observeMobileWorkspaceInput("source", () => publish())
    input.current = gate
    const command = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.scope !== scope || !gate.allows(true)) return
      const id: unknown = event.detail.id
      const value = current.current
      if (id === "save") { if (value.save && !value.save.disabled) value.save.onSave() }
      else if (id === "insert" && value.canInsert) window.dispatchEvent(new CustomEvent("elaborating:insert-block:v1", { detail: event.detail.pickBlock }))
      else if (id === "comments") value.comments?.()
      else if (id === "files") window.dispatchEvent(new Event("elaborating:show-files:v1"))
      else if (id === "focus") window.dispatchEvent(new Event("elaborating:toggle-focus:v1"))
      else if (typeof id === "string" && id.startsWith("view:")) {
        const mode = value.view?.views.find(v => v === id.slice(5))
        if (mode) value.view?.onChange(mode)
      } else if (typeof id === "string" && /^action:\d+$/.test(id)) {
        const action = value.actions[Number(id.slice(7))]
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
    // The current callback is read from the ref; the scope binds action identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, header.active, scope])
  // New shells also own canvas edge buttons; older shells retain the shared
  // floating header while keeping the same document destination.
  return native && (document.documentElement.dataset.nativeEdgeControls === "1" || !(header.view?.names === "canvas" && header.view.value !== "source"))
}
