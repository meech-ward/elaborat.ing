import type { SourcePatch } from "../document"

const PAUSE_MS = 1000
type Kind = "word" | "space" | "back" | "forward"

/**
 * The steps of Undo that typing in the code editor makes, for text whose
 * history is kept elsewhere. They are the steps the editor makes for its own:
 * one a word, a new one after a pause, and one for anything that is not a
 * letter typed or deleted (a paste, an accepted suggestion, Format).
 */
export function createTypingSteps() {
  let open: { kind: Kind; until: number; group: string } | null = null
  return {
    /** The person went elsewhere: what they type next is a new step. */
    stop() {
      open = null
    },
    /** The step an edit belongs to. `head` is where the caret was before it. */
    next(patches: readonly SourcePatch[], head: number, composing: boolean, now = performance.now()): string {
      const kind = composing ? "word" : kindOf(patches, head)
      const goesOn =
        open !== null &&
        kind !== null &&
        now < open.until &&
        (kind === open.kind || composing || (open.kind === "space" && kind === "word"))
      const group = goesOn ? open!.group : crypto.randomUUID()
      open = kind === null ? null : { kind: kind === "line" ? "word" : kind, until: now + PAUSE_MS, group }
      return group
    },
  }
}

function kindOf(patches: readonly SourcePatch[], head: number): Kind | "line" | null {
  const [{ insert, to, expected }] = patches
  if (patches.some((patch) => patch.insert !== insert)) return null
  // Enter, with the indent of the line above.
  if (/^\r?\n[ \t]*$/.test(insert)) return "line"
  if ([...insert].length > 1) return null
  if (insert) return /\s/.test(insert) ? "space" : "word"
  if (patches.some((patch) => [...patch.expected].length > 1 && !/^\r\n$/.test(patch.expected))) return null
  return patches.length > 1 || head === to ? "back" : expected ? "forward" : null
}
