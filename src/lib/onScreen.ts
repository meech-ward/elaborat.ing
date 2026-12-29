const isOnScreen = (element: Element, area: Element) => {
  const { top, bottom } = element.getBoundingClientRect(),
    screen = area.getBoundingClientRect()
  return bottom > screen.top && top < screen.bottom
}

export type Hold = {
  /** Puts it back at once, for what looks at the screen before the next frame. */
  keep(): void
  end(): void
}
/**
 * What was pressed in a list stays where it is on the screen while the list
 * grows above it, until something else is pressed or it is scrolled away.
 */
export function holdOnScreen(pressed: Element, area: HTMLElement, list: Element): Hold {
  const place = () => pressed.getBoundingClientRect().top - area.getBoundingClientRect().top
  const below = (space: number) => {
    area.style.paddingBottom = `${space}px`
  }
  const padding = parseFloat(getComputedStyle(area).paddingBottom)
  let top = place(),
    at = area.scrollTop,
    over = false
  const keep = () => {
    if (over || !pressed.isConnected) return
    const by = place() - top
    // A list that ends on the screen has nothing to scroll by. It gets the space that this needs, and no more.
    if (by > 0) below(area.clientHeight + by)
    area.scrollTop += by
    if (by > 0) below(Math.max(padding, by + area.scrollTop + 2 * area.clientHeight - area.scrollHeight))
    at = area.scrollTop
  }
  // It hears of a change before that is on the screen.
  const grew = new ResizeObserver(keep)
  const scrolled = () => {
    if (area.scrollTop === at) return
    if (!isOnScreen(pressed, area)) return end()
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
    over = true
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
  return { keep, end }
}

/**
 * Brings what a button did onto the screen when the button is there: the words
 * come after it, and it can be at the end of a phone's. Whoever scrolled away
 * is not taken back.
 */
export function showWords(words: Element | null | undefined, area: Element | null | undefined): void {
  const button = words?.previousElementSibling
  if (words && button && area && isOnScreen(button, area)) words.scrollIntoView({ block: "nearest" })
}
