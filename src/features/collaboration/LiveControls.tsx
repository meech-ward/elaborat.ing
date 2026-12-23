import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowDownToLine, Check, ChevronDown, CloudCheck, CloudDownload, FileDiff, HardDrive, LockKeyhole, RefreshCw, WifiOff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DiffBlock, Hint, IconButton } from '../design-system'
import { cn } from '@/lib/utils'
import { syncModes, type SyncMode } from './mode'
import type { LiveSession } from './session'

const modeIcons = { live: CloudCheck, 'manual-live': CloudDownload, manual: HardDrive }
const modeNames = { live: 'Live', 'manual-live': 'Manual · live updates', manual: 'Manual · review updates' }
const modeDetails = {
  live: 'Save your edits and receive changes automatically.',
  'manual-live': 'Keep your draft private until Save. See incoming edits live.',
  manual: 'Save your draft and pull incoming edits when you’re ready.',
}

export function LiveControls({ session, readOnly, onError, presence }: { session: LiveSession; readOnly: boolean; onError: (message: string) => void; presence: ReactNode }) {
  const status = useSyncExternalStore(session.subscribe, session.snapshot)
  const [review, setReview] = useState<ReturnType<LiveSession['review']> | null>(null)
  const [draftComparison, setDraftComparison] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [confirmLive, setConfirmLive] = useState(false)
  const changeMode = async (mode: SyncMode, publish = false) => {
    setSwitching(true)
    try {
      await session.whenInputSettled()
      if (mode === 'live' && session.snapshot().pending && !publish) { setConfirmLive(true); return }
      await session.setMode(mode, publish); setConfirmLive(false)
    }
    catch (error) { onError(error instanceof Error ? error.message : String(error)) }
    finally { setSwitching(false) }
  }
  const run = (action: Promise<unknown>) => { void action.catch(error => onError(error instanceof Error ? error.message : String(error))) }
  const openReview = (draft = false) => {
    setReview(draft ? { before: session.serverText(), after: session.text(), activity: 'Only you can see these unpublished edits.' } : session.review())
    setDraftComparison(draft)
  }
  const saved = status.state === 'ended' ? 'Live session ended' : status.state === 'error' ? 'Saving paused'
    : status.state === 'offline' ? 'Offline · changes kept on this device'
    : status.queued ? 'Saving to server…'
    : status.pending ? status.durable ? 'Draft kept in this tab · not saved to server' : 'Keeping draft on this device…'
    : 'Saved to server'
  const privateDraft = status.pending && status.mode !== 'live'
  const sending = status.queued || (status.pending && status.mode === 'live')
  const offline = status.state === 'offline'
  const paused = status.state === 'error' || status.state === 'ended'
  const StatusIcon = offline ? WifiOff : paused ? HardDrive : sending ? RefreshCw : privateDraft ? LockKeyhole : Check
  const shortStatus = offline ? 'Offline' : paused ? 'Saving paused' : sending ? 'Saving…' : privateDraft ? 'Private draft' : 'Saved to server'
  const ModeIcon = modeIcons[status.mode]
  const reviewLabel = status.incoming ? 'Updates available · review' : status.unseen ? 'New changes · review' : 'Review changes'
  const hasChanges = status.incoming || status.unseen > 0
  const statusContent = <><StatusIcon aria-hidden="true" className={cn('size-3.5', sending && !offline && !paused && 'motion-safe:animate-spin')} /><span aria-hidden="true" className="hidden min-[800px]:inline">{shortStatus}</span><span aria-hidden="true" className="min-[800px]:hidden">{privateDraft && !sending && !offline && !paused ? 'Private' : shortStatus === 'Saved to server' ? 'Saved' : shortStatus}</span><span className="sr-only">{saved}</span></>
  return <>
    <div className="flex min-h-11 shrink-0 items-center gap-1.5 border-b border-border/70 bg-panel px-2.5 py-1.5 text-[12px] sm:gap-3 sm:px-4" aria-label="Document sync">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label="Document sync mode" aria-description={`${modeNames[status.mode]}. ${modeDetails[status.mode]}`} data-mode={status.mode} disabled={readOnly || switching}
          className={cn('min-w-0 shrink gap-1.5 px-2.5 text-[12px]', status.mode === 'live' ? 'bg-accent-soft/60 text-accent-soft-text' : 'bg-seg/70 text-foreground')} />}>
          <ModeIcon aria-hidden="true" className="size-3.5" /><span className="truncate max-sm:hidden">{modeNames[status.mode]}</span><span className="truncate sm:hidden">{status.mode === 'live' ? 'Live' : status.mode === 'manual-live' ? 'Manual · live' : 'Manual · pull'}</span><ChevronDown aria-hidden="true" className="size-3 opacity-60" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={8} className="w-[330px] p-2" aria-label="Document sync options">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="px-3 pt-2 pb-2">Document sync</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={status.mode} onValueChange={value => void changeMode(value as SyncMode)}>
              {syncModes.map(mode => {
                const Icon = modeIcons[mode.value]
                return <DropdownMenuRadioItem key={mode.value} value={mode.value} closeOnClick aria-label={mode.label}
                  className={cn('my-0.5 items-start gap-3 rounded-tile py-3 pr-9 pl-3', status.mode === mode.value && 'bg-accent-soft/60')}>
                  <Icon aria-hidden="true" className={cn('mt-0.5 size-4', status.mode === mode.value ? 'text-accent-soft-text' : 'text-muted-foreground')} />
                  <span className="min-w-0"><span className="block font-semibold">{mode.label}</span><span className="mt-1 block text-xs leading-[1.45] text-muted-foreground">{modeDetails[mode.value]}</span></span>
                </DropdownMenuRadioItem>
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Hint label={saved}>
        <span role="status" className={cn('inline-flex shrink-0 items-center gap-1.5 text-muted-foreground', paused && 'text-destructive')}>
          {privateDraft ? <Button variant="ghost" size="sm" aria-label="Review draft" className="gap-1.5 px-1.5 text-xs font-normal" onClick={() => openReview(true)}>{statusContent}</Button> : statusContent}
        </span>
      </Hint>
      <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
        {presence}
        <Hint label={reviewLabel}>
          <Button variant={hasChanges ? 'secondary' : 'ghost'} size="sm" aria-label={reviewLabel} onClick={() => openReview()}
            className={cn('relative gap-1.5 px-2 min-[800px]:px-2.5', hasChanges && 'bg-accent-soft text-accent-soft-text')}>
            <FileDiff aria-hidden="true" className="size-4" />
            <span className="hidden min-[800px]:inline">{hasChanges ? 'New changes' : 'Changes'}</span>
            {hasChanges && <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />}
          </Button>
        </Hint>
        {status.incoming && !review && <Hint label="Pull updates"><Button variant="secondary" size="sm" aria-label="Pull updates" className="gap-1.5 px-2 min-[800px]:px-2.5" onClick={() => run(session.pullIncoming())}>
          <ArrowDownToLine aria-hidden="true" className="size-4" /><span className="hidden min-[800px]:inline">Pull updates</span>
        </Button></Hint>}
      </div>
    </div>
    <Dialog open={confirmLive} onOpenChange={setConfirmLive}>
      <DialogContent showCloseButton={false}>
        <div className="flex size-10 items-center justify-center rounded-tile bg-accent-soft text-accent-soft-text"><CloudCheck aria-hidden="true" className="size-5" /></div>
        <DialogHeader><DialogTitle>Ready to go live?</DialogTitle><DialogDescription>Your private draft will be saved to the server. From then on, your edits and everyone else’s changes sync automatically.</DialogDescription></DialogHeader>
        <DialogFooter><Button variant="ghost" disabled={switching} onClick={() => setConfirmLive(false)}>Keep manual save</Button><Button disabled={switching} onClick={() => void changeMode('live', true)}>Publish draft and switch to Live</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(review)} onOpenChange={open => { if (!open) setReview(null) }}>
      {review && <DialogContent showCloseButton={false} className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <section aria-label="Remote changes" className="flex min-h-0 flex-col">
          <div className="flex shrink-0 items-start gap-3 border-b border-border px-5 py-4">
            <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-tile bg-seg text-muted-foreground">{draftComparison ? <LockKeyhole className="size-4" /> : <FileDiff className="size-4" />}</div>
            <DialogHeader className="min-w-0 flex-1 gap-1"><DialogTitle>{draftComparison ? 'Your private draft' : 'Document changes'}</DialogTitle><DialogDescription className="text-xs leading-5">{review.activity ?? 'Changes since your last review'}</DialogDescription></DialogHeader>
            <IconButton label="Refresh comparison" onClick={() => openReview(draftComparison)}><RefreshCw /></IconButton>
            <IconButton label="Close comparison" onClick={() => setReview(null)}><X /></IconButton>
          </div>
          {(status.incoming || privateDraft) && <div className="shrink-0 border-b border-border bg-seg/35 px-5 py-3 text-xs leading-5 text-muted-foreground">
            {status.incoming && <p>These updates have not been pulled into your draft. Reviewing does not apply them.</p>}
            {privateDraft && <p>Your private draft stays private when you pull updates.</p>}
          </div>}
          <div className="min-h-0 overflow-y-auto px-3 py-3 sm:px-5">
            {review.before === review.after ? <div className="flex h-48 flex-col items-center justify-center gap-2 text-muted-foreground"><Check aria-hidden="true" className="mb-1 size-7 text-primary" /><p className="font-semibold text-foreground">{draftComparison ? 'Your draft matches the server' : 'You’re all caught up'}</p><p className="text-xs">{draftComparison ? 'There are no unpublished text changes.' : 'No server text changes since your last review.'}</p></div> :
              <DiffBlock before={review.before} after={review.after} language="markdown" beforeLabel={draftComparison ? 'On the server' : 'Last reviewed'} afterLabel={draftComparison ? 'Your private draft' : 'On the server'} legend={draftComparison ? '− Server text · + Your private draft' : '− Last reviewed · + Latest server text'} className="h-[min(50dvh,440px)] overflow-hidden rounded-tile border border-border" />}
          </div>
          <DialogFooter className="shrink-0 border-t border-border px-5 py-3">
            <span className="mr-auto text-xs text-muted-foreground">{draftComparison ? 'Not shared until you save' : 'Reviewing keeps your document unchanged'}</span>
            {!draftComparison && <Button variant={status.incoming ? 'outline' : 'default'} onClick={() => { run(session.markReviewed(review.after)); setReview(null) }}>Mark reviewed</Button>}
            {status.incoming && <Button onClick={() => { run(session.pullIncoming()); setReview(null) }}><ArrowDownToLine />Pull updates</Button>}
          </DialogFooter>
        </section>
      </DialogContent>}
    </Dialog>
  </>
}
