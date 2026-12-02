import { z } from 'zod/mini'

const fingerprint = z.string().check(z.regex(/^[A-Za-z0-9_-]{22}$/))
const offset = z.int().check(z.minimum(0), z.maximum(2 * 1024 * 1024))
const Step = z.tuple([z.uuid(), z.int().check(z.positive()), fingerprint, offset, offset, fingerprint, fingerprint, z.boolean()])
const Steps = z.array(Step).check(z.minLength(1), z.maxLength(5))
export type ComponentStep = z.infer<typeof Step>
export type SourceRange = { from: number; to: number }
const prefix = '#component=v1.'

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return base64url(new Uint8Array(bytes, 0, 16))
}

const contextOf = (text: string, from: number, to: number) => JSON.stringify([text.slice(Math.max(0, from - 32), from), text.slice(to, to + 32)])

/** The fragment contains only identities, offsets and bounded digests. */
export async function componentStep(file: { id: string; version: number }, source: string, range: SourceRange): Promise<ComponentStep> {
  const {from, to} = range
  if (from < 0 || from >= to || to > source.length) throw new Error('The component range is unavailable.')
  const raw = source.slice(from, to)
  const [document, snippet, context] = await Promise.all([digest(source), digest(raw), digest(contextOf(source, from, to))])
  const repeated = source.indexOf(raw) !== source.lastIndexOf(raw)
  return [file.id, file.version, document, from, to, snippet, context, repeated]
}

export function componentFragment(steps: ComponentStep[]): string {
  return prefix + base64url(new TextEncoder().encode(JSON.stringify(Steps.parse(steps))))
}

export function parseComponentFragment(hash: string): ComponentStep[] | null {
  if (!hash.startsWith(prefix) || hash.length > 1536) return null
  const payload = hash.slice(prefix.length)
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null
  try {
    const result = Steps.safeParse(JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))))
    return result.success && result.data.every(step => step[3] < step[4]) ? result.data : null
  } catch { return null }
}

/** Only source ranges from the authorized, current parser can be selected. */
export async function resolveComponentStep<T extends SourceRange>(
  step: ComponentStep, fileId: string, text: string, ranges: readonly T[],
): Promise<T | null> {
  const [id, , document, from, to, snippet, context, repeated] = step
  if (id !== fileId) return null
  if (await digest(text) === document) {
    const exact = ranges.find(range => range.from === from && range.to === to)
    return exact && await digest(text.slice(from, to)) === snippet ? exact : null
  }
  const matching: T[] = []
  for (const range of ranges) {
    if (range.to - range.from === to - from && await digest(text.slice(range.from, range.to)) === snippet) matching.push(range)
  }
  if (!repeated && matching.length === 1) return matching[0]
  const contextual: T[] = []
  for (const range of matching) if (await digest(contextOf(text, range.from, range.to)) === context) contextual.push(range)
  return contextual.length === 1 ? contextual[0] : null
}
