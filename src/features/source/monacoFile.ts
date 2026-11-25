import * as monaco from "monaco-editor"
import { LineEndingHistory, lineEndings, restoreLineEndings } from "./fileLineEndings"
import type { SourcePatch } from "../document"
import { sourceReplacement } from "../../../shared/sourceText"
import { displayText, sourceOffset } from "./touchText"

const bom = "\uFEFF"
const encode = (raw: string) => lineEndings(raw) + (raw.startsWith(bom) ? "#" : "")

/**
 * Monaco represents every line in a model with a single EOL convention and holds
 * a BOM outside the model text. File offsets, comments, selections, and saves use
 * the original bytes. Most documents take the uniform-EOL fast path.
 */
export class MonacoFile {
  private raw: string
  private endings: LineEndingHistory
  private exact = true
  private lines: number[] | null = null
  private pending: string | null = null
  private version: number
  private listener: monaco.IDisposable

  constructor(private model: monaco.editor.ITextModel, initial: string) {
    this.raw = initial
    this.endings = new LineEndingHistory(encode(initial))
    this.version = model.getVersionId()
    this.exact = this.uniform()
    this.listener = model.onDidChangeContent(event => this.changed(event))
  }

  dispose() { this.listener.dispose() }
  getValue = () => this.raw
  setValue = (text: string) => this.withText(text, () => this.model.setValue(text))

  withText<T>(text: string, action: () => T) {
    this.pending = text
    try {
      const result = action()
      // An empty file can gain or lose just a BOM, with no visible model edit.
      if (this.raw !== text) this.model.setValue(text)
      return result
    } finally {
      this.pending = null
    }
  }

  projectPatches(patches: readonly SourcePatch[]) {
    let next = "", cursor = 0
    for (const patch of [...patches].sort((a,b) => a.from - b.from || a.to - b.to)) {
      next += this.raw.slice(cursor,patch.from) + patch.insert
      cursor = patch.to
    }
    next += this.raw.slice(cursor)
    const projectionBoundary = patches.some(({ from, to, insert }) =>
      (from === 0 && (this.raw.startsWith(bom) || insert.startsWith(bom)))
      || (this.raw[from - 1] === "\r" && (this.raw[from] === "\n" || insert.startsWith("\n") || (!insert && this.raw[to] === "\n")))
      || (this.raw[to] === "\n" && (this.raw[to - 1] === "\r" || insert.endsWith("\r"))))
    if (!projectionBoundary) return { next, edits: patches }
    // A hidden BOM or an offset between CR and LF has no direct model range.
    // Translate these unusual edits through the two visible LF projections.
    const prefix = Number(this.raw.startsWith(bom))
    const oldBody = this.raw.slice(prefix)
    const visible = displayText(oldBody)
    const after = displayText(next.slice(Number(next.startsWith(bom))))
    const change = sourceReplacement(visible, after)
    if (visible === after && next !== this.raw && visible.length) {
      // Keep a real Monaco history entry when only a break's spelling changed.
      change.from = 0
      const [first] = visible
      change.to = first.length
      change.insert = first
    }
    return { next, edits: [{ from: sourceOffset(oldBody,change.from) + prefix, to: sourceOffset(oldBody,change.to) + prefix, insert: change.insert }] }
  }

  private uniform(codes = this.endings.codes) {
    return !(this.model.getEOL() === "\n" ? /[|\r]/ : /[\r\n]/).test(codes)
  }

  private changed(event: monaco.editor.IModelContentChangedEvent) {
    const version = this.model.getAlternativeVersionId()
    let codes = this.endings.codes
    if (event.isFlush) {
      codes = encode(this.pending ?? this.model.getValue(undefined, true))
      this.endings = new LineEndingHistory(codes)
    } else if (event.isUndoing || event.isRedoing) {
      this.endings.move(version)
      codes = this.endings.codes
    } else if (this.pending !== null) {
      codes = encode(this.pending)
    } else if (event.isEolChange) {
      codes = lineEndings(this.model.getEOL()).repeat(this.model.getLineCount() - 1) + (codes.endsWith("#") ? "#" : "")
    } else {
      // Monaco's ranges describe the pre-edit document and arrive from end to start.
      for (const {range,text} of event.changes) {
        if (range.startLineNumber === range.endLineNumber && !/[\r\n]/.test(text)) continue
        codes = codes.slice(0,range.startLineNumber-1) + lineEndings(text) + codes.slice(range.endLineNumber-1)
      }
    }
    this.exact = this.uniform(codes)
    if (this.pending !== null) {
      this.raw = this.pending
    } else {
      const prefix = codes.endsWith("#") ? bom : ""
      if (this.exact) {
        this.raw = prefix + this.model.getValue()
      } else {
        const restored = restoreLineEndings(this.model.getValue(monaco.editor.EndOfLinePreference.LF), codes)
        this.raw = prefix + restored.text
        // Deleting text between a lone CR and LF can make an empty line.
        // Preserve the two model breaks and remember their exact spelling.
        if (restored.codes !== codes) codes = restored.codes + (prefix ? "#" : "")
      }
    }
    if (!event.isUndoing && !event.isRedoing) this.endings.edit(version, codes)
    this.lines = null
    this.version = this.model.getVersionId()
    if (this.endings.full) queueMicrotask(() => {
      if (!this.model.isDisposed() && this.endings.full) this.setValue(this.raw)
    })
  }

  private sourceLines(raw: string) {
    const starts = [raw.charCodeAt(0) === 0xfeff ? 1 : 0]
    for (const match of raw.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length)
    return starts
  }

  offsetAt(position: monaco.IPosition) {
    if (this.exact) return this.model.getOffsetAt(position) + Number(this.raw.charCodeAt(0) === 0xfeff)
    this.lines ??= this.sourceLines(this.raw)
    return this.lines[position.lineNumber-1] + position.column-1
  }

  positionAt(offset: number) {
    // Monaco asks where to put a rendered edit's cursor before its change event.
    const pending = this.pending !== null && this.model.getVersionId() !== this.version
    const raw = pending ? this.pending! : this.raw
    if (!pending && this.exact) return this.model.getPositionAt(offset - Number(raw.charCodeAt(0) === 0xfeff))
    const starts = pending ? this.sourceLines(raw) : (this.lines ??= this.sourceLines(raw))
    let low = 0, high = starts.length
    while (high-low > 1) {
      const mid = Math.floor((low + high) / 2)
      if (starts[mid] <= offset) low = mid
      else high = mid
    }
    return this.model.validatePosition({ lineNumber:low+1, column:Math.max(1,offset-starts[low]+1) })
  }
}
