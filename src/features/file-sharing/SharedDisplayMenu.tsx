import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { moduleLoader, useModule } from '@/lib/moduleLoader'
import type { SharedDisplayProps } from './SharedDisplayControls'

// Nobody needs the controls to read the file, so they load when asked for.
const controls = moduleLoader(() => import('./SharedDisplayControls'))

/** How this reader sees shared files. Nothing here changes the file, the link or anyone else's view. */
export function SharedDisplayMenu({wanted, onWant, ...props}: SharedDisplayProps & {wanted: boolean; onWant: (wanted: boolean) => void}) {
  const {module, error, retry} = useModule(controls, wanted)
  // Opens once there is something to show: a panel that grows after it opened
  // hangs below the window until it is placed again.
  return <Popover open={wanted && (module !== null || error !== null)} onOpenChange={onWant}>
    <PopoverTrigger render={<Button variant="ghost" size="icon-lg" className="size-10" aria-label="Display" title="Display" onPointerEnter={controls.preload} onFocus={controls.preload}><SlidersHorizontal aria-hidden="true" /></Button>} />
    <PopoverContent align="end" side="top" sideOffset={8} className="max-h-(--available-height) w-88 gap-3 overflow-y-auto p-4">
      <div className="grid gap-0.5">
        <PopoverTitle>Display</PopoverTitle>
        <PopoverDescription className="text-xs">Only you see these changes. This device remembers them for every shared file you open, and light or dark for your own projects too.</PopoverDescription>
      </div>
      {module ? <module.SharedDisplayControls {...props} />
        : <div role="alert" className="grid justify-items-start gap-2"><p>This could not load. Check your connection and try again.</p><Button variant="outline" size="sm" onClick={retry}>Try again</Button></div>}
    </PopoverContent>
  </Popover>
}
