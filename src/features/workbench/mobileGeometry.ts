import type { ChromeInsets, Insets, ReservedRegion } from "../../../shared/mobileChrome"

/** Optical padding is applied to the hit rectangle, not just the icon. */
export function cornerControls(geometry: ChromeInsets, size = 48, margin = 16) {
  const { width = 0, height = 0, regions, safe = geometry } = geometry
  const corners = { topLeft: margin, topRight: margin, bottomLeft: margin, bottomRight: margin }
  const left = Math.max(margin, safe.left), right = Math.max(margin, safe.right)
  if (!regions) {
    // Old shells report only safe-area insets. Keep their conservative fallback.
    corners.topLeft = corners.topRight = Math.max(margin, safe.top)
    return { ...corners, left, right }
  }
  const overlaps = (a: number, b: number, x: number, length: number) => a < x + length && b > x
  for (const region of regions) {
    if (region.kind !== "occlusion") continue
    const top = region.y < margin + size && region.y + region.height > 0
    const bottom = region.y + region.height > height - margin - size && region.y < height
    if (overlaps(left, left + size, region.x, region.width)) {
      if (top) corners.topLeft = Math.max(corners.topLeft, region.y + region.height + margin)
      if (bottom) corners.bottomLeft = Math.max(corners.bottomLeft, height - region.y + margin)
    }
    if (overlaps(width - right - size, width - right, region.x, region.width)) {
      if (top) corners.topRight = Math.max(corners.topRight, region.y + region.height + margin)
      if (bottom) corners.bottomRight = Math.max(corners.bottomRight, height - region.y + margin)
    }
  }
  return { ...corners, left, right }
}

/** A continuous document stays on one usable pane during a partial fold.
 * The same mounted editor expands again when the division becomes inactive. */
export function foldInsets(width: number, height: number, regions: readonly ReservedRegion[]): Insets {
  const result = { top: 0, bottom: 0, left: 0, right: 0 }
  for (const region of regions) {
    if (region.kind !== "division") continue
    if (region.height > region.width) {
      if (region.x >= width - region.x - region.width) result.right = Math.max(result.right, width - region.x)
      else result.left = Math.max(result.left, region.x + region.width)
    } else {
      if (region.y >= height - region.y - region.height) result.bottom = Math.max(result.bottom, height - region.y)
      else result.top = Math.max(result.top, region.y + region.height)
    }
  }
  return result
}

/** The first line clears fixed hardware even when the system bars are hidden.
 * The inset belongs inside the scrollable document, so later lines can pass
 * behind the bar. Wide layouts already reserve space outside normal content. */
export function documentTopInset(geometry: ChromeInsets | undefined, compact: boolean, focus: boolean, header?: number) {
  if (focus) {
    const occlusions = geometry?.regions?.filter(region => region.kind === "occlusion" && region.y < 100) ?? []
    const safe = Math.max(geometry?.safe?.top ?? 0, ...occlusions.map(region => region.y + region.height))
    return Math.ceil(safe) + 16
  }
  if (!compact) return 0
  return Math.ceil(header ?? Math.max(16, geometry?.safe?.top ?? geometry?.top ?? 0) + 60)
}
