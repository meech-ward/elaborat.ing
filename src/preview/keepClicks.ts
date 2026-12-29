import { isPlainPress, isStill } from "./blankClick";
import { samePlace } from "./fieldHistory";
import { onceSent, sourceDraftsBusy } from "./sourceDrafts";

const CONTROL = "button,[role=button],a,input[type=checkbox],input[type=radio]";
/** What a click on `target` is for: a button, a link, or a box to tick, also by its label. */
const clicked = (target: EventTarget | null): HTMLElement | null => {
  const control = target instanceof Element ? (target.closest<HTMLElement>(CONTROL) ?? target.closest("label")?.control) : null;
  return control?.matches(CONTROL) ? control : null;
};

/** Click `control`, or what is in its place once the note has what was typed. It has the keyboard at once, as after any click. */
function click(control: HTMLElement) {
  control.focus({ preventScroll: true });
  const now = samePlace(control);
  onceSent(() => now()?.click());
}

/**
 * A press on a component's button takes the keyboard out of the field that was
 * typed in. That sends its text, and the component is made anew with it: the
 * click is for the new one. A click that comes first waits for it, as what it
 * did would go with the old one, such as a counter's step. When the new one
 * came first, the browser makes no click, since what was pressed is gone.
 */
export function keepClicks(page: Document) {
  /** The object that a property's field was left in last. */
  let left: Element | null = null;
  let press: { x: number; y: number; on: HTMLElement; now: () => HTMLElement | null } | null = null;
  page.addEventListener("focusout", ({ target }) => {
    if (target instanceof HTMLInputElement && target.matches("[data-authoring-from]")) left = target.closest("[data-fluid-object]");
  }, true);
  page.addEventListener("mousedown", (event) => {
    const on = isPlainPress(event) ? clicked(event.target) : null;
    press = on && { x: event.clientX, y: event.clientY, on, now: samePlace(on) };
  }, true);
  page.addEventListener("mouseup", (event) => {
    const anew = press && !press.on.isConnected ? press.now() : null;
    // The editor takes the release first: on a box's words, it gets the keyboard.
    if (anew && (clicked(event.target) === anew || isStill(press!, event))) setTimeout(() => click(anew));
    press = null;
  }, true);
  page.addEventListener("click", (event) => {
    const on = event.isTrusted && sourceDraftsBusy() ? clicked(event.target) : null;
    if (!on || !left?.contains(on)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    click(on);
  }, true);
}
