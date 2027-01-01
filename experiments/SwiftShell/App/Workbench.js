// The isolated document frame never gets a host channel. Only the top-level
// guest workbench publishes file names and command availability.
(() => {
  const project = "6c0ca1a0-0000-4000-8000-000000000001"
  if (window !== top || !location.pathname.startsWith("/projects/" + project)) return
  const emit = (event, data) => webkit.messageHandlers.workspace.postMessage(JSON.stringify({event, data}))
  function install() {
    Object.assign(document.documentElement.dataset, {
      nativeChrome: "1", nativeSurface: "1", nativeEdgeControls: "1", nativeProjectBrowser: "1",
    })
  }
  if (document.documentElement) install()
  else {
    const observer = new MutationObserver(() => {
      if (document.documentElement) { observer.disconnect(); install() }
    })
    observer.observe(document, {childList: true})
  }
  // This prototype loads a wide web workbench on iPad, where the desktop
  // explorer and tab strip would duplicate UIKit. Keep the editor, banners
  // and internal split panes. A shipping client needs an editor-only entry.
  function tabletLayout() {
    const style = document.createElement("style")
    style.textContent = `
      html[data-native-chrome="1"] .wb-app[data-compact="false"] {
        background: var(--panel);
        & > .wb-body { padding: 0; }
        & .wb-tabline, & .wb-horizontal-panels > :is(.wb-resize-handle, :has(> .wb-explorer-panel)) {
          display: none !important;
        }
        & .wb-horizontal-panels > :has(> .wb-main-panel) { flex: 1 1 100% !important; }
        & .wb-main-panel {
          border: 0;
          border-radius: 0;
          box-shadow: none;
        }
      }
    `
    document.head.append(style)
  }
  addEventListener("DOMContentLoaded", tabletLayout, {once: true})
  function files(input) {
    let answer = null
    dispatchEvent(new CustomEvent("elaborating:file-request:v1", {
      detail: {...input, reply(value) { answer = value }},
    }))
    return answer
  }
  const listen = (name, fn) => addEventListener("elaborating:" + name + ":v1", event => fn(event.detail))
  listen("file-availability", () => {
    const scope = files({action: "probe"})
    if (scope?.projectId === project) emit("catalog", {version: scope.version, canCreate: scope.canCreate})
  })
  listen("project-status", value => { if (value?.error) emit("failure", value.error) })
  listen("chrome-state", data => emit("editor", data))
  listen("chrome-scroll", hidden => emit("scroll", !!hidden))
  listen("chrome-focus", active => emit("focus", !!active))
  listen("canvas-overlay", data => emit("overlay", !!data?.open))
  window.shell = {
    async request(input) {
      const scope = files({action: "probe"})
      if (scope?.projectId !== project) return null
      const value = await files({...input, key: scope.key})
      if (input.action === "open") dispatchEvent(new Event("elaborating:chrome-probe:v1"))
      return value
    },
    command(scope, id) {
      dispatchEvent(new CustomEvent("elaborating:chrome-command:v1", {detail: {scope, id}}))
    },
    layout(box) {
      const style = document.documentElement.style
      for (const edge of ["top","bottom","left","right"]) {
        style.setProperty("--native-" + edge, box[edge] + "px")
        style.setProperty("--safe-" + edge, box.safe[edge] + "px")
      }
      style.setProperty("--native-text-scale", String(box.textScale))
      style.fontSize = (16 * box.textScale) + "px"
      window.__elaboratingGeometry = box
      dispatchEvent(new CustomEvent("elaborating:geometry:v1", {detail: box}))
    },
  }
})()
