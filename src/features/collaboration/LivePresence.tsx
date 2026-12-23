import { useEffect, useState } from 'react'
import { Bot, UsersRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverDescription, PopoverTrigger } from '@/components/ui/popover'
import { initialFor } from '../design-system'
import { cn } from '@/lib/utils'
import type { LivePeer } from './remote'
import type { LiveSession } from './session'

/** Activity is independent of content, including while saving and receiving are manual. */
export function LivePresence({ session, active }: { session: LiveSession; active: boolean }) {
  const [peers, setPeers] = useState<LivePeer[]>([])
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    const remote = session.remote
    if (!remote.presence || !active) return
    const peer = session.writer
    let stopped = false, unloading = false, reading = false, again = false, lastEdit = 0, announced = 0
    let idle: ReturnType<typeof setTimeout> | undefined
    const remember = (next: LivePeer[]) => {
      if (stopped) return
      setAvailable(true)
      const others = next.filter(person => person.peer_id !== peer)
      setPeers(previous => JSON.stringify(previous) === JSON.stringify(others) ? previous : others)
    }
    const touch = (activity: 'viewing' | 'editing' | 'left') => {
      if (unloading || document.visibilityState !== 'visible') return
      void remote.presence!(session.sessionId, peer, activity).then(remember).catch(() => { if (!stopped) setAvailable(false) })
    }
    const read = async () => {
      if (unloading || stopped) return
      if (reading) { again = true; return }
      reading = true
      try {
        do { again = false; remember(await remote.presence!(session.sessionId, peer)) } while (again && !stopped)
      } catch { if (!stopped) setAvailable(false) }
      finally { reading = false }
    }
    const heartbeat = () => {
      if (document.visibilityState !== 'visible') return
      touch(Date.now() - lastEdit < 5000 ? 'editing' : 'viewing')
    }
    // Page exit cannot reliably complete a cross-origin request. Let the
    // server lease expire; a reload reuses the same authenticated peer id.
    const visibility = () => { if (document.visibilityState === 'visible') heartbeat() }
    const pagehide = () => { unloading = true; clearTimeout(idle) }
    const pageshow = () => { unloading = false; heartbeat() }
    const disconnect = remote.subscribePresence?.(() => void read())
    const unsubscribe = session.onText(event => {
      if (event.remote || document.visibilityState !== 'visible') return
      lastEdit = Date.now()
      if (lastEdit - announced >= 3000) { announced = lastEdit; touch('editing') }
      clearTimeout(idle)
      idle = setTimeout(() => touch('viewing'), 5000)
    })
    heartbeat()
    const pulse = setInterval(heartbeat, 15_000)
    const expiry = setInterval(() => setPeers(previous => {
      const now = Date.now()
      const next = previous.filter(person => Date.parse(person.expires_at) > now).map(person =>
        person.editing && Date.parse(person.editing_until) <= now ? { ...person, editing: false } : person)
      return JSON.stringify(next) === JSON.stringify(previous) ? previous : next
    }), 2000)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('online', heartbeat)
    window.addEventListener('pagehide', pagehide); window.addEventListener('pageshow', pageshow)
    return () => {
      stopped = true; clearInterval(pulse); clearInterval(expiry); clearTimeout(idle)
      disconnect?.(); unsubscribe()
      document.removeEventListener('visibilitychange', visibility); window.removeEventListener('online', heartbeat)
      window.removeEventListener('pagehide', pagehide); window.removeEventListener('pageshow', pageshow)
      if (session.snapshot().state !== 'ended') touch('left')
    }
  }, [session, active])
  // Several agent edits or tabs are one participant in the visible list.
  const participants = new Map<string, LivePeer>()
  for (const peer of peers) {
    const key = `${peer.actor_id}:${peer.via_agent}:${peer.name}`
    const previous = participants.get(key)
    participants.set(key, previous ? { ...peer, editing: previous.editing || peer.editing } : peer)
  }
  const people = [...participants.values()].sort((a, b) => Number(b.editing) - Number(a.editing))
  const description = !available ? 'Activity is temporarily unavailable' : !people.length ? 'Only you are here' : people.map(peer =>
    `${peer.via_agent ? 'Agent · ' : ''}${peer.name} · ${peer.editing ? 'editing now' : peer.via_agent ? 'active recently' : 'viewing'}`).join(', ')
  return <div aria-label="People and agents in this document" role="status" className="min-w-0 shrink-0">
    <span className="sr-only">{description}</span>
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" aria-label="View document activity" className="gap-2 px-1.5 text-xs font-normal" />}>
        {!people.length ? <><UsersRound aria-hidden="true" className="size-4 opacity-60" /><span aria-hidden="true" className="hidden min-[1000px]:inline">{available ? 'Only you' : 'Activity'}</span></> : <>
          <span aria-hidden="true" className="flex -space-x-1.5">
            {people.slice(0, 3).map((peer, index) => <span key={`${peer.actor_id}:${peer.name}`} className={cn('relative flex size-6 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent-soft-text ring-2 ring-panel', index > 0 && 'hidden min-[1000px]:flex')}>
              {peer.via_agent ? <Bot className="size-3.5" /> : initialFor(peer.name)}
              {peer.editing && <span className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-ok ring-2 ring-panel" />}
            </span>)}
          </span>
          <span aria-hidden="true" className="hidden min-w-0 min-[1000px]:block">
            <span className="block max-w-36 truncate text-[11px] font-medium leading-4 text-foreground">{people.length === 1 ? people[0].name : `${people.length} participants`}</span>
            <span className="block text-[10px] leading-3 text-muted-foreground">{people.some(peer => peer.editing) ? 'Editing now' : 'In this document'}</span>
          </span>
        </>}
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-72 gap-3 p-4">
        <PopoverHeader><PopoverTitle>In this document</PopoverTitle><PopoverDescription className="text-xs leading-5">People and agents here with you.</PopoverDescription></PopoverHeader>
        {!people.length ? <p className="rounded-tile bg-seg/60 px-3 py-3 text-xs text-muted-foreground">{available ? 'You have the document to yourself.' : 'Activity will reconnect automatically.'}</p> :
          <ul className="flex flex-col gap-3">{people.map(peer => <li key={`${peer.actor_id}:${peer.name}`} className="flex items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent-soft-text">{peer.via_agent ? <Bot className="size-4" /> : initialFor(peer.name)}</span>
            <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium">{peer.name}</span><span className="block text-xs text-muted-foreground">{peer.via_agent ? 'Agent · ' : ''}{peer.editing ? 'Editing now' : peer.via_agent ? 'Active recently' : 'Viewing'}</span></span>
            <span aria-hidden="true" className={cn('size-1.5 rounded-full', peer.editing ? 'bg-ok' : 'bg-dim/40')} />
          </li>)}</ul>}
      </PopoverContent>
    </Popover>
  </div>
}
