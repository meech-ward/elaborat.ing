import { parseSync } from 'vite'

const stringsOrRequests = /\beval\(|new Function\b|\bfetch\(|XMLHttpRequest/

type Range = { start: number; end: number }

function blankRanges(code: string, ranges: Range[]): string {
  const pieces: string[] = []
  let end = 0
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    pieces.push(code.slice(end, range.start), code.slice(range.start, range.end).replace(/[^\r\n]/g, ' '))
    end = range.end
  }
  pieces.push(code.slice(end))
  return pieces.join('')
}

/** What a parse keeps out of the scan: comments, string and regular expression
 * literals, and a template's text with its delimiters. The parser's spans
 * distinguish regex literals from division, and interpolated expressions stay
 * in place. */
function literalsAndComments(parsed: ReturnType<typeof parseSync>): Range[] {
  const ranges: Range[] = parsed.comments.map(({ start, end }) => ({ start, end }))
  const pending: unknown[] = [parsed.program]
  while (pending.length) {
    const value = pending.pop()
    if (typeof value !== 'object' || value === null) continue
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item)
      continue
    }
    const node = value as { type?: unknown; start: number; end: number; value?: unknown; regex?: unknown; tail?: unknown }
    if (node.type === 'Literal') {
      if (typeof node.value === 'string' || node.regex) ranges.push({ start: node.start, end: node.end })
    } else if (node.type === 'TemplateElement') {
      ranges.push({ start: node.start - 1, end: node.end + (node.tail ? 1 : 2) })
    } else {
      for (const child of Object.values(node)) pending.push(child)
    }
  }
  return ranges
}

/** Audit emitted JavaScript, not the grammar strings it carries. Keep the
 * existing API detection scope; the host's CSP is the runtime boundary. */
export function assertCardModulePolicy(fileName: string, code: string): void {
  // A file can read differently as a module and as a classic script: `<!--`
  // starts a comment only in a script, and `await /x/` holds a regular
  // expression only in a module. Scan every reading that parses, so neither
  // hides a call the other would run.
  const readings = (['module', 'script'] as const)
    .map(sourceType => parseSync('card.js', code, { lang: 'js', sourceType }))
    .filter(parsed => parsed.errors.length === 0)
  if (!readings.length) {
    throw new Error(`The chat card module ${fileName} is not valid JavaScript.`)
  }
  for (const parsed of readings) {
    if (stringsOrRequests.test(blankRanges(code, literalsAndComments(parsed)))) {
      throw new Error(`The chat card module ${fileName} evaluates strings or makes requests.`)
    }
  }
}
