/** Source belongs to the visible document. Files also works in the compact
 * explorer. Both yield to a workbench dialog or menu that owns input. */
export function observeMobileWorkspaceInput(surface: "source" | "files", changed: () => void) {
  const body = document.querySelector(".wb-body")
  const target = surface === "source" ? body : body?.parentElement
  function read() {
    return Boolean(target?.isConnected && !target.closest('[inert], [aria-hidden="true"]')
      && !document.querySelector('[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [role="menu"]:not([hidden]), dialog[open]'))
  }

  let available = read()
  const observer = new MutationObserver(() => {
    const next = read()
    if (next !== available) { available = next; changed() }
  })
  // The compact switch marks the body inert. Portals and loading panels
  // mount beside the workbench or its ancestors. No editor subtree is watched.
  for (let at = body; at; at = at.parentElement) {
    observer.observe(at, { childList: true, attributes: true, attributeFilter: ["inert", "aria-hidden", "data-base-ui-inert"] })
  }
  return {
    allows(checkNow = false) {
      // JS from the shell can run before the mutation observer delivers its callback.
      if (checkNow || observer.takeRecords().length) available = read()
      return available
    },
    dispose() { observer.disconnect() },
  }
}
