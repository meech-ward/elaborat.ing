import { linkRange } from "../features/rendered/linkRange"
import type { FluidEditor } from "./fluidEditor"
import { AddMarkStep } from "prosemirror-transform"

let dismiss: (() => void) | undefined

/** Link taps place the caret. Opening and changing the destination are explicit. */
export function showLinkActions(editor: FluidEditor, link: HTMLAnchorElement, open: (href: string) => void) {
  dismiss?.()
  const view = editor.view, before = view.state.doc
  const range = linkRange(before, view.posAtDOM(link, 0))
  if (!range) return
  const { from, to } = range
  const href = link.getAttribute("href") ?? ""
  const panel = document.createElement("div")
  panel.className = "document-link-actions"
  panel.setAttribute("role", "group")
  panel.setAttribute("aria-label", "Link actions")
  const button = (label: string, action: () => void) => {
    const control = document.createElement("button")
    control.type = "button"; control.textContent = label
    control.addEventListener("mousedown", event => event.preventDefault())
    control.addEventListener("click", action)
    panel.append(control)
  }
  const close = () => { panel.remove(); document.removeEventListener("pointerdown", outside); document.removeEventListener("beforeinput", close); if (dismiss === close) dismiss = undefined }
  const outside = (event: Event) => { if (event.target instanceof Node && !panel.contains(event.target) && !link.contains(event.target)) close() }
  button("Open link", () => { close(); open(href) })
  button("Edit link", () => {
    close()
    const dialog = document.createElement("dialog")
    dialog.className = "document-link-editor"
    dialog.setAttribute("aria-label", "Edit link")
    const form = document.createElement("form"), label = document.createElement("label"), input = document.createElement("input")
    label.textContent = "Link destination"; input.value = href; input.maxLength = 2048; input.autocomplete = "off"
    label.append(input); form.append(label)
    const error = document.createElement("p"); error.setAttribute("role", "alert"); form.append(error)
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel"; cancel.onclick = () => dialog.close(); form.append(cancel)
    const apply = document.createElement("button"); apply.type = "submit"; apply.textContent = "Apply link"; form.append(apply)
    form.onsubmit = event => {
      event.preventDefault()
      if (!view.editable || !view.state.doc.eq(before)) { error.textContent = "The document changed. Close this dialog and select the link again."; return }
      const next = input.value.trim()
      try {
        if (!next || /[\u0000-\u001f\u007f]/.test(next) || !["http:", "https:", "mailto:"].includes(new URL(next, "https://local.invalid/").protocol)) throw new Error("invalid")
      } catch { error.textContent = "Enter a file path, heading, email link or web address."; return }
      const mark = view.state.schema.marks.link
      // addMark replaces the existing link atomically. Removing it first
      // would discard the original Markdown delimiters before updating its URL.
      view.dispatch(view.state.tr.step(new AddMarkStep(from, to, mark.create({ href: next, title: range.mark.attrs.title }))))
      dialog.close()
    }
    dialog.append(form); document.body.append(dialog)
    dialog.addEventListener("close", () => { dialog.remove(); view.focus() }, { once: true })
    dialog.showModal(); input.focus(); input.select()
  })
  button("Dismiss", close)
  document.body.append(panel)
  const box = link.getBoundingClientRect(), viewport = window.visualViewport
  const width = viewport?.width ?? innerWidth, height = viewport?.height ?? innerHeight
  panel.style.left = `${Math.max(8, Math.min(box.left, width - panel.offsetWidth - 8))}px`
  panel.style.top = `${Math.max(8, Math.min(box.bottom + 8, height - panel.offsetHeight - 8))}px`
  document.addEventListener("pointerdown", outside)
  document.addEventListener("beforeinput", close, { once: true })
  dismiss = close
}
