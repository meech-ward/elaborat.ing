/** Corner radius used by Excalidraw 0.18.1 for rounded shapes. */
export function cornerRadius(size: number, element: Record<string, unknown>): number {
  const roundness = element.roundness as { type?: number; value?: number } | null
  const proportional = size * 0.25
  if (roundness?.type === 1 || roundness?.type === 2) return proportional
  if (roundness?.type !== 3) return 0
  const fixed = roundness.value
  return Math.min(proportional, typeof fixed === 'number' && Number.isFinite(fixed) ? Math.max(0, fixed) : 32)
}
