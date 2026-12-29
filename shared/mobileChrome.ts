/** Optional native chrome. Older shells continue to render the shared header. */
export type ChromeAction = { id: string; label: string; role?: "export-document"; disabled?: boolean; destructive?: boolean; checked?: boolean }
export type ChromeState = { scope: string; path: string; title: string; dirty: boolean; saveEnabled: boolean; actions: ChromeAction[]; surface?: "document" | "canvas"; status?: string; statusDetail?: string; sourceInput?: boolean; canInsert?: boolean; editingHistory?: boolean; loading?: boolean; filesDestination?: boolean }
export type Insets = { top: number; bottom: number; left: number; right: number }
export type ReservedRegion = { x: number; y: number; width: number; height: number; kind: "occlusion" | "division" }
export type ChromeInsets = Insets & {
  /** Physical safe areas, separate from the visible navigation bar. */
  safe?: Insets;
  /** Top of the resting document, independent of scroll-driven bar visibility. */
  restingTop?: number;
  /** UIKit keeps navigation visible while the rendered editor is typing. */
  renderedKeyboard?: boolean;
  /** Coordinates are local window points, never display pixels. */
  regions?: ReservedRegion[];
  width?: number;
  height?: number;
  /** Current platform text scaling, independent of drawing/window coordinates. */
  textScale?: number;
}
