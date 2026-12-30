import { mapSelection, mapThroughText } from "../document/writeIn"

/** Retain an unchanged reading line even when one save edits both ends of a note. */
export function mapReadingOffset(before: string, after: string, offset: number): number {
  if (before === after) return offset
  const map = mapThroughText(before, after)
  const mapped = map(offset)
  const start = offset === 0 ? 0 : before.lastIndexOf("\n", offset - 1) + 1
  const end = before.indexOf("\n", offset)
  const stop = end < 0 ? before.length : end
  const line = before.slice(start, stop)
  if (!line.trim()) {
    // A whole-line selection ends at the start of the following blank line.
    // Keep the newline attached to the preceding line if it survived.
    if (offset === start && start > 0) {
      if (after[mapped - 1] === "\n" && (mapped === after.length || /^\r?\n/.test(after.slice(mapped, mapped + 2)))) return mapped
      const priorStart = before.lastIndexOf("\n", start - 2) + 1
      const prior = before.slice(priorStart, start)
      if (prior.trim()) {
        const at = mapReadingOffset(before, after, priorStart)
        if (after.startsWith(prior, at)) return at + prior.length
      }
    }
    return mapped
  }
  const prefix = before.slice(Math.max(0, start - 128), start)
  const suffix = before.slice(stop, stop + 128)
  const wholeLine = (source: string, at: number) => (at === 0 || source[at - 1] === "\n") &&
    (at + line.length === source.length || source[at + line.length] === "\n")
  const mappedStart = mapped - (offset - start)
  if (mappedStart >= 0 && map(start) === mappedStart && map(stop) === mappedStart + line.length && wholeLine(after, mappedStart) && after.startsWith(line, mappedStart)) return mapped
  let repeated = false
  for (let at = before.indexOf(line); at >= 0; at = before.indexOf(line, at + 1)) {
    if (at !== start && wholeLine(before, at)) { repeated = true; break }
  }
  const prior = prefix.split("\n").filter(value => value.trim()).at(-1)
  const next = suffix.split("\n").find(value => value.trim())
  let best: { offset: number; score: number } | null = null
  for (let at = after.indexOf(line); at >= 0; at = after.indexOf(line, at + 1)) {
    if (!wholeLine(after, at)) continue
    // If the selected line changed, an identical line elsewhere is not its
    // replacement. Repeated lines need surviving neighboring text to match.
    if (repeated && at + offset - start !== mapped) {
      const beforeCandidate = after.slice(Math.max(0, at - 128), at).split("\n").filter(value => value.trim()).at(-1)
      const afterCandidate = after.slice(at + line.length, at + line.length + 128).split("\n").find(value => value.trim())
      if (!(prior && beforeCandidate === prior) && !(next && afterCandidate === next)) continue
    }
    let leading = 0, trailing = 0
    while (leading < prefix.length && at - leading > 0 && prefix[prefix.length - 1 - leading] === after[at - 1 - leading]) leading++
    while (trailing < suffix.length && suffix[trailing] === after[at + line.length + trailing]) trailing++
    const candidate = { offset: at + offset - start, score: leading + trailing }
    if (!best || candidate.score > best.score || candidate.score === best.score && Math.abs(candidate.offset - mapped) < Math.abs(best.offset - mapped)) best = candidate
  }
  return best?.offset ?? mapped
}

export function mapSourceSelection(before: string, after: string, selection: { anchor: number; head: number }) {
  return mapSelection(selection, (at) => mapReadingOffset(before, after, at),
    (from, to, at) => after.startsWith(before.slice(from, to), at))
}
