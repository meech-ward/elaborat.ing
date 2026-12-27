import { ChangeSet } from "@codemirror/state"
import { applySourcePatches } from "@/features/document"
import { createDocumentStore, type StoreState } from "@/lib/documentStore"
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
 * A note's text on this device only, told change by change as live text is: for
 * a note that was live when live editing was switched off. Its editors go on as
 * they are, and saving is explicit again. Undo starts new here, and has only
 * this person's own edits. `others` is a change someone else made, for tests,
 * for a newer saved version and for suggestions. `own` hears each of this
 * person's changes first: when it throws, nothing changes here.
 */
export function createLocalTextStore(from: StoreState, saved: string, own: (changes: readonly TextChange[], before: string) => void = () => {}) {
  const store = createDocumentStore(saved, from.format, from)
  const listeners = new Set<(change: LiveChange) => void>()
  const undo: Steps = []
  let redo: Steps = []
  const anchors = new Set<{ at: number }>()

  const commit = (changes: readonly TextChange[], origin: LiveOrigin, rest: Pick<LiveChange, "view" | "selection"> = {}): StoreState => {
    const before = store.snapshot().text
    const set = setOf(changes, before.length)
    if (origin !== "remote") own(changes, before)
    const state = store.setText(applyChanges(before, changes))
    if (origin === "remote" || origin === "replace") {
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
    snapshot: store.snapshot,
    markSaved: store.markSaved,
    setText(text, patches, typed) {
      const { text: before } = store.snapshot()
      if (text === before) return store.snapshot()
      const told = patches && [...patches].sort((a, b) => a.from - b.from || a.to - b.to)
      return live.edit(told && applyChanges(before, told) === text ? told : textChanges(before, text), { origin: "source", ...typed })
    },
    applyPatches(revision, patches) {
      applySourcePatches(store.snapshot(), revision, patches)
      return live.edit(patches, { origin: "rendered" })
    },
    // Another saved version, in place: the editors stay, as with live text.
    replaceDocument(text) {
      commit(textChanges(store.snapshot().text, text), "replace")
      return store.markSaved(text)
    },
    restoreUnsaved(text, _format, savedText) {
      commit(textChanges(store.snapshot().text, text), "replace")
      return store.markSaved(savedText)
    },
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
      const steps = direction === "undo" ? undo : redo
      let step = newest(steps)
      // One that others took the text of shows nothing: the one before it is next.
      while (step?.inverse.empty) step = newest(steps)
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
  }
}
