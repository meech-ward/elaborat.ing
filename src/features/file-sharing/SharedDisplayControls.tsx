import { Button } from '@/components/ui/button'
import type { ReadingChoices, ReadingPreferences } from '@/features/appearance/reading'
import { ReadingControls } from '@/features/appearance/ReadingControls'
import { ColorModeToggle } from '@/features/design-system'

export interface SharedDisplayProps {
  reading: ReadingPreferences
  /** The page is one drawing or diagram, not a note. */
  drawing: boolean
  onChange: (change: ReadingChoices) => void
  onReset: () => void
}

/** What the Display button opens, in a chunk of its own (SharedDisplayMenu). */
export function SharedDisplayControls({reading, drawing, onChange, onReset}: SharedDisplayProps) {
  return <>
    <ReadingControls value={reading} onChange={onChange} drawing={drawing} />
    <div><Button variant="outline" size="sm" onClick={onReset}>Reset to how it was shared</Button></div>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-3"><span>Mode</span><ColorModeToggle /></div>
  </>
}
