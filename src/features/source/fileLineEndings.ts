import { sourceReplacement } from "../../../shared/sourceText"

/** One byte per line break; "|" encodes CRLF. The original file's characters never enter history. */
export const lineEndings = (text: string) => text.replace(/\r\n|[^\r\n]+/g, match => match === "\r\n" ? "|" : "")

/** Rebuild the exact file from Monaco's LF projection, preserving empty lines across CR/LF seams. */
export function restoreLineEndings(lf: string, codes: string) {
  let line = 0
  let repaired = false
  let last = -2
  let previous = ""
  const text = lf.replace(/\n/g, (_match, offset: number) => {
    const code = codes[line++]
    const seam = code === "\n" && previous === "\r" && offset === last + 1
    repaired ||= seam
    const ending = code === "|" || seam ? "\r\n" : code
    last = offset
    previous = ending
    return ending
  })
  return { text, codes: repaired ? lineEndings(text) : codes }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
// Owned short buffers keep a small slice from retaining a whole preceding file's EOL table.
type Delta = { version: number; from: number; removed: Uint8Array; inserted: Uint8Array }

/** Monaco may undo several edits together. Its alternative versions locate only the changed line-break ranges. */
export class LineEndingHistory {
  private deltas: Delta[] = []
  private cursor = 0
  private bytes = 0
  constructor(public codes: string) {}

  edit(version: number, next: string) {
    while (this.deltas.length > this.cursor) {
      const discarded = this.deltas.pop()!
      this.bytes -= discarded.removed.length + discarded.inserted.length
    }
    if (next === this.codes) return
    const change = sourceReplacement(this.codes, next)
    const removed = encoder.encode(this.codes.slice(change.from, change.to))
    const inserted = encoder.encode(change.insert)
    this.deltas.push({ version, from: change.from, removed, inserted })
    this.bytes += removed.length + inserted.length
    this.cursor++
    this.codes = next
  }

  move(version: number) {
    while (this.cursor && this.deltas[this.cursor - 1].version > version) {
      const { from, inserted, removed } = this.deltas[--this.cursor]
      this.codes = this.codes.slice(0,from) + decoder.decode(removed) + this.codes.slice(from + inserted.length)
    }
    while (this.cursor < this.deltas.length && this.deltas[this.cursor].version <= version) {
      const { from, inserted, removed } = this.deltas[this.cursor++]
      this.codes = this.codes.slice(0,from) + decoder.decode(inserted) + this.codes.slice(from + removed.length)
    }
  }

  /** A model reset releases both histories together, keeping the current exact bytes. */
  get full() { return this.deltas.length > 16_384 || this.bytes > 4 * 1024 * 1024 }
}
