import type { Menu } from "@base-ui/react/menu"

// A menu gives the keyboard back to its button. For someone who was typing and
// opened it with the mouse that loses the words they go on with, or worse: a
// space opens the menu again and a letter chooses from it. What they typed in
// gets the keyboard back instead, and hears where a press closed the menu.

const TYPED_IN = 'iframe, input, textarea, [contenteditable="true"], [role="textbox"]'

/** What someone types in, while it has the keyboard: a note's frame, an editor or a field. */
export function typedIn(): HTMLElement | null {
  const at = document.activeElement
  return at instanceof HTMLElement && at.matches(TYPED_IN) ? at : null
}

export type Point = { x: number; y: number }
/** Sent to what gets the keyboard back when a press beside the menu closed it. An editor puts its caret there. */
const PRESSED = "elaborating:pressed:v1"
export function onPressed(target: HTMLElement, then: (at: Point) => void): () => void {
  const heard = (event: Event) => then((event as CustomEvent<Point>).detail)
  target.addEventListener(PRESSED, heard)
  return () => target.removeEventListener(PRESSED, heard)
}

type FinalFocus = Menu.Popup.Props["finalFocus"]
/** `finalFocus` for a menu that was opened from `from`. `pressed` is the press that closed it. */
export function backToTyping(from: HTMLElement | null, pressed: () => Point | null, finalFocus: FinalFocus): FinalFocus {
  if (!from) return finalFocus
  return (how) => {
    const to = typeof finalFocus === "function" ? finalFocus(how) : typeof finalFocus === "object" ? (finalFocus?.current ?? true) : (finalFocus ?? true)
    if ((to !== true && to !== null) || !from.isConnected) return to
    const at = document.activeElement
    // What was chosen may have the keyboard already, such as a dialog.
    if (at && at !== document.body && !at.closest('[role="menu"], [aria-haspopup="menu"]')) return false
    const press = pressed()
    queueMicrotask(() => {
      from.focus({ preventScroll: true })
      if (press) from.dispatchEvent(new CustomEvent<Point>(PRESSED, { bubbles: true, detail: press }))
    })
    return false
  }
}
