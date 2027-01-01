/** Both renderers use this contract. The web editor retains the anchor and file revision. */
export type CommentSheetState = {
  scope: string
  /** Stable, account/file/thread-scoped key. Older hosts omit it. */
  draftKey?: string
  draft?: string
  mode: "compose" | "thread"
  fileName: string
  quote: string
  attached: boolean
  canWrite: boolean
  writeBlocked: string | null
  messages: { id: string; author: string; body: string }[]
  /** More actions opens the complete discussion when an open thread grows beyond the transfer limit. */
  moreMessages?: boolean
  canReveal: boolean
  canAttach?: boolean
}

/** Reuse the send ID and body when retrying an unacknowledged submission. */
export type CommentCommand =
  | { scope: string; id: string; action: "send"; body: string }
  | { scope: string; id: string; action: "close" | "web" | "reveal" | "attach"; draft?: string }

/** Only a refusal before contacting the store lets the composer change its text. */
export type CommentResult = { ok: true } | { ok: false; error: string; notSubmitted?: true; expired?: true }

/** Larger discussions remain available in the full web panel. */
export const COMMENT_SHEET_LIMIT = 256 * 1024

/** The database counts Unicode code points, including an emoji as one character. */
export const COMMENT_MAX_LENGTH = 100_000

export type CommentLength = { count: number; show: boolean; over: boolean; sendable: boolean }

export function commentLength(text: string, max = COMMENT_MAX_LENGTH): CommentLength {
  const count = Array.from(text).length
  const over = count > max
  return { count, show: count >= Math.ceil(max * 0.9), over, sendable: /\S/.test(text) && !over }
}
