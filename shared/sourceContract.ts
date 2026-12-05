/** Versions of this contract are named by the source-*:v1 events in the trusted workbench. */
export const SOURCE_TEXT_LIMIT = 256 * 1024
export const SOURCE_COMPLETION_LIMIT = 32

export type SourceMeta = {
  scope: string
  recoveryKey: string
  path: string
  revision: number
  editable: boolean
  dirty: boolean
  /** The workbench can open the touch-capable source view without a native sheet. */
  inline?: boolean
}
/** UIKit, JavaScript and the workbench all use UTF-16 offsets. */
export type SourceSelection = { start: number; end: number }
type SourceRequest = { scope: string; id: string; revision: number }
export type SourceCommand = SourceRequest & (
  | { action: "open" | "save" | "undo" | "redo" | "advanced" | "close" }
  | { action: "patch"; from: number; to: number; insert: string; before: SourceSelection; after: SourceSelection }
  | { action: "complete"; at: number }
)
export type SourceCompletion = { label: string; detail: string; from: number; to: number; insertText: string; snippet: boolean }
export type SourceResult =
  | { ok: true; revision: number; dirty: boolean; text?: string; selection?: SourceSelection; completions?: SourceCompletion[] }
  | { ok: false; code: "stale" | "blocked" | "failed"; error: string }
