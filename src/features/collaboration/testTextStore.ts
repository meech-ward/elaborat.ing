import { ChangeSet } from "@codemirror/state"
import { createDocumentStore, type StoreState } from "@/lib/documentStore"
import type { DocumentSnapshot } from "@/features/document"
import type { SourceHistoryResult, SourceSelection } from "@/features/source/renderedHistory"
import { applyChanges, textChanges, type TextChange } from "../../../shared/text-merge"
import type { LiveChange, LiveEditOptions, LiveOrigin, LiveTextStore } from "./binding"

type Step = { inverse: ChangeSet; group?: string; before: SourceSelection; after: SourceSelection }
const through = ({ anchor, head }: SourceSelection, change: ChangeSet): SourceSelection => ({ anchor: change.mapPos(anchor, -1), head: change.mapPos(head, -1) })
/** This person's steps, the newest last, with what someone else changed between them. */
type Steps = (Step | ChangeSet)[]
/** The newest step, to undo in the text there is now: what others changed since goes below it. */
function newest(steps: Steps): Step | null {
  for (;;) {
    const step = steps.pop()
    if (!step) return null
    if (!(step instanceof ChangeSet)) return step
    const below = steps.pop()
    if (!below) return null
    if (below instanceof ChangeSet) steps.push(below.compose(step))
    else {
      const change = step.map(below.inverse, true)
      steps.push(change, { ...below, inverse: below.inverse.map(step), before: through(below.before, change), after: through(below.after, step) })
    }
  }
}
const setOf = (changes: readonly TextChange[], length: number) => ChangeSet.of(changes.map((change) => ({ ...change })), length, "\n")
const listed = (set: ChangeSet) => {
  const changes: TextChange[] = []
  set.iterChanges((from, to, _from, _to, insert) => changes.push({ from, to, insert: insert.toString() }))
  return changes
}

/**
 * A live note's text for tests: a string that this person and "someone else"
 * change, with Undo of this person's own edits. The app's own store keeps the
 * text in a live session instead.
 */
export function createTestTextStore(initial: string, format: DocumentSnapshot["format"]) {
  const store = createDocumentStore(initial, format)
  const listeners = new Set<(change: LiveChange) => void>()
  const undo: Steps = []
  let redo: Steps = []
  const anchors = new Set<{ at: number }>()

  const commit = (changes: readonly TextChange[], origin: LiveOrigin, rest: Pick<LiveChange, "view" | "selection"> = {}): StoreState => {
    const before = store.snapshot().text
    const set = setOf(changes, before.length)
    const state = store.setText(applyChanges(before, changes))
    if (origin === "remote") {
      undo.push(set)
      redo.push(set)
    }
    for (const anchor of anchors) anchor.at = set.mapPos(anchor.at, -1)
    for (const listener of [...listeners]) listener({ state, before, changes, origin, ...rest })
    return state
  }
  const inverseOf = (changes: readonly TextChange[]) => {
    const text = store.snapshot().text
    let shift = 0
    return setOf(
      changes.map(({ from, to, insert }) => {
        const at = from + shift
        shift += insert.length - (to - from)
        return { from: at, to: at + insert.length, insert: text.slice(from, to) }
      }),
      applyChanges(text, changes).length,
    )
  }

  const live: LiveTextStore = {
    ...store,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    edit(changes, { origin, view, group, before, after }: LiveEditOptions) {
      if (!changes.length) return store.snapshot()
      const inverse = inverseOf(changes)
      const last = newest(undo)
      const at = { anchor: changes[0].from, head: changes[0].from }
      const state = commit(changes, origin, { view })
      redo = []
      if (last && group !== undefined && last.group === group) undo.push({ ...last, inverse: inverse.compose(last.inverse), after: after ?? at })
      else undo.push(...(last ? [last] : []), { inverse, group, before: before ?? at, after: after ?? at })
      return state
    },
    history(direction): SourceHistoryResult {
      const step = newest(direction === "undo" ? undo : redo)
      const text = store.snapshot().text
      if (!step) return { text, selection: { anchor: 0, head: 0 } }
      const changes = listed(step.inverse)
      const length = applyChanges(text, changes).length
      const within = ({ anchor, head }: SourceSelection) => ({ anchor: Math.min(anchor, length), head: Math.min(head, length) })
      const selection = within(step.before)
      const back: Step = { inverse: inverseOf(changes), before: step.after, after: step.before }
      const state = commit(changes, "history", { selection })
      ;(direction === "undo" ? redo : undo).push(back)
      return { text: state.text, selection }
    },
    anchor(offset) {
      const anchor = { at: offset }
      anchors.add(anchor)
      return { offset: () => anchor.at }
    },
  }
  return {
    ...live,
    /** Someone else's change. */
    others: (changes: readonly TextChange[]) => commit(changes, "remote"),
    /** Someone else's new text, as the smallest changes that make it. */
    othersWrite: (text: string) => commit(textChanges(store.snapshot().text, text), "remote"),
  }
}
export type TestTextStore = ReturnType<typeof createTestTextStore>
