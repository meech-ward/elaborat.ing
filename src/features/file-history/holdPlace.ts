/**
 * What was pressed stays where it is on the screen while newer versions come
 * into the list above it, until something else is pressed. Returns what ends it.
 */
export function holdPlace(pressed: Element, area: HTMLElement, list: Element): () => void {
  const place = () => pressed.getBoundingClientRect().top - area.getBoundingClientRect().top
  const below = (space: number) => { area.style.paddingBottom = `${space}px` }
  const padding = parseFloat(getComputedStyle(area).paddingBottom)
  let top = place(), at = area.scrollTop
  // It runs before the change is on the screen.
  const grew = new ResizeObserver(() => {
    const by = pressed.isConnected ? place() - top : 0
    // A list that ends on the screen has nothing to scroll by. It gets the space that this needs, and no more.
    if (by > 0) below(area.clientHeight + by)
    area.scrollTop += by
    if (by > 0) below(Math.max(padding, by + area.scrollTop + 2 * area.clientHeight - area.scrollHeight))
    at = area.scrollTop
  })
  const scrolled = () => {
    if (area.scrollTop === at) return
    top = place()
    at = area.scrollTop
  }
  // Pressed once more on the same spot, or with the same key, somebody still waits for it.
  const tapped = ({ clientX, clientY }: PointerEvent) => {
    const { left, right, top, bottom } = pressed.getBoundingClientRect()
    if (clientX < left || clientX > right || clientY < top || clientY > bottom) end()
  }
  const typed = ({ target, key }: KeyboardEvent) => {
    if (target !== pressed || (key !== "Enter" && key !== " ")) end()
  }
  const end = () => {
    grew.disconnect()
    area.removeEventListener("scroll", scrolled)
    area.removeEventListener("pointerdown", tapped, true)
    area.removeEventListener("keydown", typed, true)
    area.style.overflowAnchor = ""
  }
  grew.observe(list)
  area.addEventListener("scroll", scrolled)
  area.addEventListener("pointerdown", tapped, true)
  area.addEventListener("keydown", typed, true)
  // The browser's own way does nothing at the top of the list, and would do it twice elsewhere.
  area.style.overflowAnchor = "none"
  return end
}
