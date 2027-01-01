// Installed at document start for the top frame. The sandboxed preview receives no script.
(() => {
  if (window !== top || location.origin !== "__WORKSPACE_ORIGIN__") return
  const receive = webkit.messageHandlers.workspace
  let compatible = false
  let searchEntry
  let nativeDestination
  let departure
  const send = (event, data) => receive.postMessage({ event, data: data ?? null, path: location.pathname })
  const listen = (event, callback) => addEventListener("elaborating:" + event + ":v1", e => callback(e.detail))
  const dispatch = (event, detail) => dispatchEvent(new CustomEvent("elaborating:" + event + ":v1", {detail, cancelable: true}))
  const forgetPrefix = "elaborating.mobile.forget.v1:"

  function install() {
    const root = document.documentElement
    compatible = document.querySelector('meta[name="elaborating-apple-workbench"]')?.content === "1"
    if (compatible) {
      Object.assign(root.dataset, {
        nativeCanvas: "1", nativeLibrary: "1", nativeChrome: "1", nativeSurface: "1", nativeEdgeControls: "1",
        nativeProjectBrowser: "1", nativeEditorLayout: "1", nativeExport: "1", nativePreferences: "1",
      })
      route()
    } else {
      // An older service worker can still be active on the first launch after
      // an upgrade. Leave that entire interface under the web app's control.
      send("web-only", true)
    }
    const appearance = () => send("appearance", root.dataset.appearanceMode || "system")
    new MutationObserver(appearance).observe(root, {attributes:true, attributeFilter:["data-appearance-mode"]})
    appearance()
  }
  // The head is complete at interactive, before the deferred module starts.
  if (document.readyState === "loading") {
    document.addEventListener("readystatechange", install, {once:true})
  } else install()

  // Route reports exclude queries and fragments, which can contain account callbacks.
  function route(previousPath) {
    if (!compatible) return
    document.documentElement.dataset.nativeAuthTitle =
      ["/sign-in", "/sign-up", "/update-password", "/forgot-password"].includes(location.pathname) ? "1" : "0"
    if (location.pathname === "/search") {
      const query = new URLSearchParams(location.search).get("q")
      searchEntry = {index: history.state?.__TSR_index, query}
    } else if (!location.pathname.startsWith("/projects/")) searchEntry = undefined
    // The workbench pushes an entry when following a note link. Sidebar changes
    // replace it. Incoming URLs also push, but have their own native hierarchy.
    const path = location.pathname
    const from = path !== nativeDestination && previousPath?.startsWith("/projects/") ? previousPath : null
    nativeDestination = undefined
    const request = path === "/" ? history.state?.nativeDeparture : undefined
    if (request && departure && request !== departure) return
    if (path === "/") departure = undefined
    receive.postMessage({event: "route", data: new URLSearchParams(location.search).has("category"), path, from})
    // React can publish the active document before the router commits its URL.
    // Re-read it after the commit even if the user reopened the very same tab.
    if (location.pathname.startsWith("/projects/")) {
      catalog()
      dispatch("chrome-probe")
    }
  }
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method]
    history[method] = function(...args) {
      const previous = method === "pushState" ? location.pathname : undefined
      const result = original.apply(this, args)
      route(previous)
      return result
    }
  }
  addEventListener("popstate", () => route())

  function files(input) {
    let answer = null
    dispatch("file-request", {...input, reply(value) { answer = value }})
    return answer
  }
  function catalog() { if (compatible) send("catalog", files({action:"probe"})) }
  listen("file-availability", catalog)
  listen("file-visit", request => {
    const preview = webkit.messageHandlers.linkPreview
    if (compatible && preview) request.waitFor(preview.postMessage(location.pathname).catch(() => {}))
  })
  listen("departure-refused", result => {
    if (!departure || result?.request !== departure) return
    departure = nativeDestination = undefined
    send("departure-refused", result)
  })
  listen("forget-account", () => { searchEntry = departure = undefined })
  listen("comment-supported", detail => { if (compatible) detail.accept() })
  listen("comment-state", state => { if (compatible) send("comment", state) })
  for (const name of ["canvas-tools", "file-saved", "chrome-state", "chrome-scroll", "chrome-focus", "canvas-overlay", "project-status",
                      "library-state", "display-state", "forget-account", "export-invalidated"]) listen(name, value => { if (compatible || name === "forget-account") send(name, value) })

  // Do not forward keystrokes to Swift. Only announce a change of the active document.
  let source = null
  listen("source-state", value => {
    if (!compatible) return
    const previous = source
    source = value
    if (value?.scope !== previous?.scope || value?.editable !== previous?.editable) send("source", value)
  })
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(forgetPrefix)) send("forget-account", key.slice(forgetPrefix.length))
    }
  } catch { /* The workbench will retry when the account store is available. */ }

  function command(kind, command) {
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve({
        ok: false, error: "No response from the workspace. Check the result before trying again.",
      }), 30000)
      dispatch(kind + "-command", {command, reply: result => {clearTimeout(timer); resolve(result)}})
    })
  }
  window.workspaceHost = {
    async run(operation, input) {
      switch (operation) {
        case "comment":
        case "library": return command(operation, input)
        case "source":
          if (input.scope !== source?.scope) return null
          return command(operation, {...input, revision: input.revision ?? source.revision})
        case "files": {
          const scope = files({action:"probe"})
          if (!scope || input.key !== scope.key) return null
          const result = await files(input)
          if (input.action === "open") {
            dispatch("chrome-probe")
            // A cached workbench acknowledges the tap before its read finishes.
            if (input.request && typeof result === "boolean") return {ok: result}
          }
          return result
        }
        case "canvas-tool":
          if (compatible && location.pathname === input.path) dispatch(operation, input)
          break
        case "editor": {
          const picker = webkit.messageHandlers.blockPicker
          if (compatible && input.id === "insert" && input.request && picker) {
            const {request, scope} = input
            dispatch("chrome-command", {scope, id: "insert",
              pickBlock: options => picker.postMessage({scope, request, ...options})})
          } else dispatch("chrome-command", input)
          break
        }
        case "canvas-back":
        case "exit-focus":
          if (compatible && location.pathname === input.path) dispatch(operation)
          break
        case "probe": catalog(); dispatch("chrome-probe"); dispatch("library-probe"); dispatch("project-status-probe"); break
        case "lifecycle": dispatch(input.active ? "foreground" : "background"); break
        case "forget": localStorage.removeItem(forgetPrefix + input.partition); break
        case "return-to-search": {
          if (!location.pathname.startsWith("/projects/")) return false
          const index = history.state?.__TSR_index
          if (Number.isSafeInteger(index) && Number.isSafeInteger(searchEntry?.index) &&
              searchEntry.index >= 0 && searchEntry.index < index) {
            history.go(searchEntry.index - index)
          } else {
            const suffix = searchEntry?.query ? "?" + new URLSearchParams({q: searchEntry.query}) : ""
            dispatch("navigate", {action:"open", url: location.origin + "/search" + suffix})
          }
          break
        }
        case "navigate":
          departure = input.request
          nativeDestination = input.action === "open" ? new URL(input.url).pathname : undefined
          if (!dispatch("navigate", input)) break
          nativeDestination = undefined
          if (compatible && location.pathname.startsWith("/projects/")) return false
          if (input.action === "reload") location.reload()
          else location.assign(input.url)
          break
        case "display": return !dispatch("display-command", input)
        case "transparency":
          document.documentElement.dataset.nativeReduceTransparency = input.reduced ? "1" : "0"
          break
        case "geometry": {
          const style = document.documentElement.style
          for (const edge of ["top", "bottom", "left", "right"]) {
            style.setProperty("--native-" + edge, input[edge] + "px")
            style.setProperty("--safe-" + edge, input.safe[edge] + "px")
          }
          style.setProperty("--native-text-scale", String(input.textScale))
          style.fontSize = (16 * input.textScale) + "px"
          window.__elaboratingGeometry = input
          dispatch("geometry", input)
          break
        }
        default: return false
      }
      return true
    }
  }
})()
