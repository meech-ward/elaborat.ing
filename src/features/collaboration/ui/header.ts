/** What a note's header hands to the controls of a live note. Types only: the controls load once a note is live. */
import type { LiveNote } from "../useLiveNote"
import type { Kept } from "../kept"

export type LiveHeaderNote = {
  live: LiveNote
  /** `WorkspaceStore.persistenceKey`: account and project. */
  scope: string
  path: string
  /** Why this person can only read the project, or null. */
  reads: string | null
  /** They can comment and suggest changes, and not write in the note itself. */
  commenter: boolean
  /** What they type now is a suggestion: their editors show the note with everyone's suggestions in it. */
  suggesting: boolean
  /** Its tab is shown, or a note that has it in it. */
  onScreen: boolean
  text: () => string
  onSave: () => void
  /** Brings a passage of the text into view and marks it for a moment. */
  onShow: (place: { from: number; to: number }) => void
  /** Puts a passage that was left out into the note. False when its place cannot be told any more. */
  onUse: (passage: Kept) => boolean
  onNotice: (message: string) => void
  /** Asks the project what became of the note, and settles when it knows. */
  onGone: () => Promise<void>
}
/** Which of them is open. */
export type LiveOpen = "menu" | "people" | "changes" | null
/** `saves`: Save is beside them, which leaves less room. */
export type LiveControlProps = { note: LiveHeaderNote; saves: boolean; open: LiveOpen; setOpen: (open: LiveOpen) => void }
