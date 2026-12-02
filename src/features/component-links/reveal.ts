import {resolveComponentStep, type ComponentStep, type SourceRange} from './target'

type Island = SourceRange & {id: string}
export type ComponentSurface = {
  fileId: string
  text: string
  format: 'md' | 'mdx'
  islands: readonly Island[]
  current: () => boolean
  reveal: (island: Island, from: number, expand: boolean, focus: boolean, signal: AbortSignal, inside?: number) => Promise<{visible: boolean; child?: string; top: number}>
  child: (id: string) => Window | undefined
}
const renderers = new WeakMap<Window, () => ComponentSurface | null>()
export function registerComponentSurface(frame: Window, read: () => ComponentSurface | null) {
  renderers.set(frame, read)
  return () => { if (renderers.get(frame) === read) renderers.delete(frame) }
}
export const surfaceFor = (frame: Window | null | undefined) => frame && renderers.get(frame)?.()
const next = () => new Promise<void>(resolve => window.setTimeout(resolve, 45))

/** Each next frame must have attached through a checked literal Document reference. */
export async function revealComponentChain(
  root: () => ComponentSurface | null | undefined, steps: ComponentStep[], focus: boolean, signal: AbortSignal,
): Promise<'shown' | 'hidden' | 'missing'> {
  let read = root
  const parents: Array<{surface: ComponentSurface; island: Island; from: number}> = []
  for (let index = 0; index < steps.length; index++) {
    let surface: ComponentSurface | null | undefined
    while (!(surface = read())) {
      signal.throwIfAborted()
      if (parents.some(parent => !parent.surface.current())) return 'missing'
      await next()
    }
    const current = surface
    const expand = index + 1 < steps.length
    const ranges: readonly SourceRange[] = expand
      ? (await import('../document/documentReferences')).parseDocumentReferences(current.text, current.format)
      : current.islands
    const target = await resolveComponentStep(steps[index], current.fileId, current.text, ranges)
    signal.throwIfAborted()
    if (!current.current() || parents.some(parent => !parent.surface.current()) || !target) return 'missing'
    const island = current.islands.filter(item => item.from <= target.from && item.to >= target.to)
      .sort((a, b) => a.to - a.from - (b.to - b.from))[0]
    if (!island) return 'missing'
    const result = await current.reveal(island, target.from, expand, focus, signal)
    if (!result.visible) return 'hidden'
    if (!expand) {
      let top = result.top
      for (const parent of parents.reverse()) {
        signal.throwIfAborted()
        if (!parent.surface.current()) return 'missing'
        const placed = await parent.surface.reveal(parent.island, parent.from, true, false, signal, top)
        if (!placed.visible) return 'hidden'
        top = placed.top
      }
      return 'shown'
    }
    if (!result.child) return 'hidden'
    const child = result.child
    parents.push({surface: current, island, from: target.from})
    read = () => surfaceFor(current.child(child))
  }
  return 'missing'
}
