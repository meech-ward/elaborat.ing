// Loaded only by the loopback guest's opening fixture. Hold delivery of the
// first read until UIKit cancels it, without keeping an IDB transaction open.
history.replaceState(null, "", "/")
let first
let release
let cancelled = false
const get = IDBObjectStore.prototype.get
addEventListener("elaborating:file-request:v1", function opening(event) {
  const input = event.detail
  if (input.action === "cancel-open" && first && input.request === first && release) {
    cancelled = true
    queueMicrotask(release)
  }
  if (input.action !== "open" || input.path !== "sketch.excalidraw" || !input.request) return
  if (first) {
    if (!cancelled) return
    removeEventListener("elaborating:file-request:v1", opening, true)
    event.stopImmediatePropagation()
    input.reply({ ok: false, error: "The drawing is temporarily unavailable." })
    return
  }
  first = input.request
  IDBObjectStore.prototype.get = function (key) {
    if (this.name === "files" && Array.isArray(key) && key.at(-1) === input.path) {
      IDBObjectStore.prototype.get = get
      this.transaction.addEventListener("complete", event => {
        event.stopImmediatePropagation()
        release = () => this.transaction.dispatchEvent(new Event("complete"))
      }, { capture: true, once: true })
    }
    return get.call(this, key)
  }
}, true)
