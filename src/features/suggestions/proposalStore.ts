import type { LiveTextStore } from "@/features/collaboration/binding"
import { createLocalTextStore } from "@/features/collaboration/localTextStore"
import type { StoreState } from "@/lib/documentStore"
import { LIVE_SOURCE_LIMIT } from "../../../shared/live-note"
import { splitsPair } from "../../../shared/sourceText"
import { applyChanges, textChanges, type TextChange } from "../../../shared/text-merge"
import type { LiveReviewSession } from "./liveSession"
import { proposedRanges } from "./proposalPlaces"

/** Another document than the note itself, whose identities count up from 1. */
let documents = 0

/**
 * What one edit in Rendered did to a paragraph, as one change: a word made bold
 * gets marks on both sides, and each alone would be a suggestion that nobody
 * can judge. Another suggestion between two changes keeps them apart.
 */
function joined(changes: readonly TextChange[], text: string, taken: Iterable<{ from: number; to: number }>): TextChange[] {
  const others = [...taken],
    all: TextChange[] = []
  for (const change of [...changes].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = all.at(-1)
    if (last && !/\n[ \t]*\r?\n/.test(text.slice(last.to, change.from)) && !others.some(({ from, to }) => from <= change.from && last.to <= to))
      all[all.length - 1] = { from: last.from, to: change.to, insert: last.insert + text.slice(last.to, change.from) + change.insert }
    else all.push(change)
  }
  return all
}

/**
 * The text of a live note with its open suggestions in it, for the editors of
 * someone who suggests. What they type becomes a suggestion and never reaches
 * the note. What others type in the note, and suggest, comes in as changes in
 * place. Undo has this person's own typing here, and nothing else.
 */
export function createProposalStore(review: Pick<LiveReviewSession, "snapshot" | "subscribe" | "applyPatches">, format: StoreState["format"]): LiveTextStore & { dispose(): void } {
  const { proposed, revision } = review.snapshot()
  const text = createLocalTextStore({ text: proposed, docId: --documents, format, revision: revision + 1, dirty: false }, proposed, (changes, before) => {
    const added = changes.reduce((sum, { from, to, insert }) => sum + insert.length - (to - from), 0)
    // UTF-8 takes at most three bytes for each of these units.
    if (added > 0 && (before.length + added) * 3 > LIVE_SOURCE_LIMIT && new TextEncoder().encode(applyChanges(before, changes)).length > LIVE_SOURCE_LIMIT)
      throw new Error("This note is at its 2 MB limit, so this was not added.")
    // Half of a character is no place for a suggestion.
    const whole = changes.some(({ from, to }) => splitsPair(before, from) || splitsPair(before, to)) ? textChanges(before, applyChanges(before, changes)) : changes
    if (whole.some(({ insert }) => /[\0\p{Surrogate}]/u.test(insert)))
      throw new Error("This text has a character that a note cannot hold, so it was not added.")
    review.applyPatches(
      review.snapshot().revision,
      whole.map((change) => ({ ...change, expected: before.slice(change.from, change.to) })),
    )
  })
  const stop = review.subscribe((outside) => {
    if (outside.length) text.others(outside)
  })
  return {
    ...text,
    edit: (changes, options) =>
      text.edit(options.origin === "rendered" && changes.length > 1 ? joined(changes, text.snapshot().text, proposedRanges(review.snapshot().suggestions).values()) : changes, options),
    dispose: stop,
  }
}
