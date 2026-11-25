/** A single replacement in UTF-16 offsets, including both halves of changed surrogate pairs. */
export function sourceReplacement(before: string, after: string) {
  let from = 0
  let oldEnd = before.length
  let newEnd = after.length
  while (from < oldEnd && from < newEnd && before.charCodeAt(from) === after.charCodeAt(from)) from++
  if (splitsPair(before, from) || splitsPair(after, from)) from--
  while (oldEnd > from && newEnd > from && before.charCodeAt(oldEnd - 1) === after.charCodeAt(newEnd - 1)) {
    oldEnd--
    newEnd--
  }
  if (splitsPair(before, oldEnd) || splitsPair(after, newEnd)) { oldEnd++; newEnd++ }
  return { from, to: oldEnd, insert: after.slice(from, newEnd) }
}

export function splitsPair(text: string, at: number) {
  const first = text.charCodeAt(at - 1)
  const second = text.charCodeAt(at)
  return first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff
}
