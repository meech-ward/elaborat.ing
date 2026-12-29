/** How long a composition may go without a key before others' changes are let in again. */
export const COMPOSITION_PAUSE_MS = 5000

/**
 * Says when text is being composed in a source editor (Japanese, an accent, a
 * phone keyboard's word), so that nothing changes under it. Said again only
 * when it changes: `true` at once, `false` when the composition or the focus
 * ends, or `COMPOSITION_PAUSE_MS` after the last sign of it, because a phone
 * can keep a word open for as long as the caret is in it.
 *
 * `settle`: an editor reads the composed text a moment after its end.
 */
export function watchComposition(tell: (on: boolean) => void, settle = 0) {
  let composing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const release = () => {
    clearTimeout(timer)
    if (!composing) return
    composing = false
    tell(false)
  }
  return {
    /** A composition starts, or its text changes. */
    active() {
      clearTimeout(timer)
      timer = setTimeout(release, COMPOSITION_PAUSE_MS)
      if (composing) return
      composing = true
      tell(true)
    },
    /** The composition ended, or the editor lost the keyboard. */
    ended() {
      if (!composing) return
      clearTimeout(timer)
      timer = setTimeout(release, settle)
    },
    dispose: release,
  }
}
