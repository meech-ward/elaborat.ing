import { useLayoutEffect, useRef } from "react"
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import type { CanvasCommands } from "./CanvasControls"
import type { CanvasUiStore } from "./canvasView"

const tools = new Set(["hand", "selection", "rectangle", "ellipse", "diamond", "arrow", "line",
  "freedraw", "text", "image", "eraser", "frame", "laser", "embeddable"])

type Canvas = {
  api: () => ExcalidrawImperativeAPI | null
  commands: CanvasCommands
  ui: CanvasUiStore
  editable: boolean
  generated: boolean
  active: boolean
  immersive: boolean
}

function selection(api: ExcalidrawImperativeAPI) {
  const ids = api.getAppState().selectedElementIds
  return api.getSceneElements().filter(element => ids[element.id] && !element.locked)
}

export function styleChange(property: string, value: string) {
  switch (property) {
    case "strokeColor":
    case "backgroundColor":
      if (/^#[0-9a-f]{6}$/i.test(value) || property === "backgroundColor" && value === "transparent") return { [property]: value }
      break
    case "strokeWidth":
    case "roughness":
    case "opacity":
      if ((property === "strokeWidth" ? ["1", "2", "4"] : property === "roughness" ? ["0", "1", "2"] : ["25", "50", "75", "100"]).includes(value)) {
        return { [property]: Number(value) }
      }
  }
  return null
}

/** Only the active, top-level stage publishes. Excalidraw remains the sole undo owner. */
export function useAppleCanvas(canvas: Canvas) {
  const latest = useRef(canvas)
  useLayoutEffect(() => { latest.current = canvas })
  const { active, editable, generated, ui } = canvas
  useLayoutEffect(() => {
    if (!active) return
    const scope = crypto.randomUUID()
    const root = latest.current.commands.canvas()
    let previous = ""
    let selected = ""
    let token = crypto.randomUUID()
    let frame = 0
    const stage = root?.closest<HTMLElement>('[data-slot="drawing-canvas"]')
    const closeProperties = () => {
      if (stage?.dataset.properties) {
        delete stage.dataset.properties
        latest.current.api()?.updateScene({ appState: { openMenu: null }, captureUpdate: "NEVER" })
      }
    }
    const dismissProperties = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest(".App-bottom-bar, .App-menu__left, .popover, .Modal"))) closeProperties()
    }
    root?.addEventListener("pointerdown", dismissProperties, true)
    const announce = (detail: unknown) => window.dispatchEvent(new CustomEvent("elaborating:canvas-tools:v1", { detail }))
    const publish = () => {
      frame = 0
      const { api, commands } = latest.current
      const view = api()
      if (!view) return
      const items = ui.get().selected ? selection(view) : []
      if (!items.length) closeProperties()
      const identity = JSON.stringify(items.map(item => [item.id, item.version]))
      if (identity !== selected) { selected = identity; token = crypto.randomUUID() }
      const state = { scope, editable, generated, tool: ui.get().tool, ...commands.history(),
        selection: items.length ? token : null, types: [...new Set(items.map(item => item.type))] }
      const value = JSON.stringify(state)
      if (value !== previous) { previous = value; announce(state) }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(publish) }
    const stop = ui.subscribe(schedule)
    const changes = latest.current.api()?.onChange(schedule)
    // The vendor only exposes canUndo/canRedo on its own toolbar.
    const observer = new MutationObserver(schedule)
    if (root) observer.observe(root, { attributes: true, attributeFilter: ["disabled"], childList: true, subtree: true })
    const run = async (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.scope !== scope || latest.current.immersive || !latest.current.active) return
      const { commands, api } = latest.current
      const { id, value } = event.detail
      if (id === "fit") { commands.fit(); return }
      if (id === "zoom-in" || id === "zoom-out" || id === "zoom-reset") {
        commands.zoomTo(id === "zoom-reset" ? 1 : ui.get().zoom * (id === "zoom-in" ? 1.25 : 0.8))
        return
      }
      if (!editable || !latest.current.editable) return
      if (tools.has(id)) commands.pickTool(id)
      else if (id === "undo") commands.undo()
      else if (id === "redo") commands.redo()
      else if (id === "library") commands.toggleLibrary()
      else if (id === "lock") commands.toggleLock()
      else if (id === "mermaid") commands.openMermaid()
      else {
        const view = api()
        if (!view || token !== event.detail.selection || !ui.get().selected) return
        const items = selection(view)
        if (!items.length || JSON.stringify(items.map(item => [item.id, item.version])) !== selected) { schedule(); return }
        if (id === "properties" && stage) {
          stage.dataset.properties = "true"
          view.updateScene({ appState: { openMenu: "shape" }, captureUpdate: "NEVER" })
          return
        }
        if (id === "delete" || id === "duplicate") {
          const target = commands.canvas()
          if (!target) return
          target.focus({ preventScroll: true })
          // Use the editor's own actions to preserve groups, bindings and linked text.
          const duplicate = id === "duplicate"
          target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true,
            key: duplicate ? "d" : "Delete", code: duplicate ? "KeyD" : "Delete", metaKey: duplicate, ctrlKey: duplicate }))
        } else {
          const change = typeof value === "string" && styleChange(id, value)
          if (!change) return
          const { newElementWith } = await import("@excalidraw/excalidraw")
          if (latest.current.api() !== view || !latest.current.active || !latest.current.editable || token !== event.detail.selection) return
          if (JSON.stringify(selection(view).map(item => [item.id, item.version])) !== selected) { schedule(); return }
          const elements = view.getSceneElementsIncludingDeleted().map(item => items.some(old => old === item) ? newElementWith(item, change) : item)
          view.updateScene({ elements, captureUpdate: "IMMEDIATELY" })
        }
      }
      schedule()
    }
    window.addEventListener("elaborating:canvas-tool:v1", run)
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      root?.removeEventListener("pointerdown", dismissProperties, true)
      if (stage) delete stage.dataset.properties
      changes?.()
      stop()
      window.removeEventListener("elaborating:canvas-tool:v1", run)
      announce(null)
    }
  }, [active, editable, generated, ui])
}
