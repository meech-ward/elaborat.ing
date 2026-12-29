import type { LiveBinding } from "@/features/collaboration/binding"
import { planMoveReferences, type MoveReferenceTarget } from "@/features/workspace/moveRefs"
import { textChanges, type TextChange } from "../../../shared/text-merge"
import type { NoteStore } from "./noteStore"

/**
 * After a move, the links to the moved files that are only in text typed here
 * and not sent (a private draft): the move itself rewrites the ones in the
 * shared text, for everyone, so only these are left. Small changes of `text`.
 */
export function privateLinkChanges(path: string, shared: string, text: string, moves: MoveReferenceTarget[]): TextChange[] {
  if (shared === text) return []
  const rewritten = planMoveReferences([{ path, content: text }], moves).updates[0]?.content
  if (rewritten === undefined) return []
  let shift = 0
  const mine = textChanges(shared, text).map(({ from, to, insert }) => {
    const at = from + shift
    shift += insert.length - (to - from)
    return { from: at, to: at + insert.length }
  })
  return textChanges(text, rewritten).filter((change) => mine.some(({ from, to }) => change.from >= from && change.to <= to))
}

export function followMoveInPrivateText(binding: LiveBinding, store: NoteStore, path: string, moves: MoveReferenceTarget[]): void {
  const changes = privateLinkChanges(path, binding.takenText(), store.snapshot().text, moves)
  if (changes.length) store.text().edit(changes, { origin: "replace" })
}
